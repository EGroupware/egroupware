#!/usr/bin/env bash
#
# Test instance: the checked-out EGroupware installed in Docker, for tests and scans that need a running instance
#
# The same script drives CI (.github/actions/egw-instance) and a local run, so both do exactly the same.
#
# Usage: doc/docker/ci/instance.sh <step>... [<step with arguments> <argument>...]
#   build                  build JS and CSS from the checkout as it is now, in a Node container (npm ci first when
#                          node_modules is missing or older than package-lock.json). Run it once every app is in the
#                          tree and after any change to JS, CSS or the apps: the bundles are not in git
#   up                     start db, egroupware, nginx and $EGW_CI_SERVICES, wait for the install, keep its credentials
#   install                point the install at the checked-out sources, update all apps, set the hostname, disable push
#   user <name> [<app>...] create or update a test user with password $EGW_CI_PASSWORD and run rights for the apps;
#                          default (also the word "default" in the list): every installed app but admin
#   config <name=value>... set configuration values (setup-cli --config)
#   browser <command>...   run a command in the browser container (doc/docker/ci/docker-compose.browser.yml) as the invoking user
#   logs                   dump container logs and every PHP error of the run (for a failed CI run)
#   down                   remove containers, volumes, the install's data and the state file
# A step with arguments has to be the last one: it gets all the remaining arguments.
#
# Environment:
#   COMPOSE_PROJECT_NAME  compose project, also the prefix of the container names (default: egwci)
#   EGW_CI_ROOT        checkout to test (default: the checkout this script is in)
#   EGW_CI_DOCKER_DIR  the run's own directory: data/, sessions/, push-config/, nginx.conf (made by "up" from
#                      doc/docker/nginx.conf, see nginx_config) and the state file instance.env
#                      (default: doc/docker/ci/run/$COMPOSE_PROJECT_NAME in the checkout)
#   EGW_CI_OVERLAYS    compose files layered on top of the instance's, separated by spaces, relative to EGW_CI_ROOT
#                      or absolute, eg. "doc/docker/ci/docker-compose.browser.yml"
#   EGW_CI_SERVICES    services of the overlays "up" starts besides db, egroupware and nginx, separated by spaces
#   EGW_CI_HOSTNAME    hostname EGroupware uses for its own URLs (default: nginx, the browser container's name for it)
#   EGW_CI_PUSH        1 keeps the push app (swoolepush) enabled, it needs a push server overlay (default: 0)
#   EGW_CI_PULL        0 skips pulling images in "up" (default: 1)
#   EGW_CI_INSTALL_LOG 1 shows setup-cli's output per app in "install" (default: only failures)
#   EGW_CI_NODE_IMAGE  image "build" runs npm in (default: node:22)
#   EGW_CI_NPM_CACHE   npm's download cache "build" uses and fills (default: ~/.npm)
#   EGW_CI_NODE_MODULES  node_modules to mount into the browser container (default: $EGW_CI_ROOT/node_modules)
#   EGW_CI_BROWSER_ENV names of further variables "browser" passes into the container, separated by spaces
#
# State file $EGW_CI_DOCKER_DIR/instance.env, shared between the steps and runs of the script: SYSOP_USER and
# SYSOP_PASS (the install's admin user), EGW_CONFIG_USER and EGW_CONFIG_PASSWD (setup), EGW_CI_PASSWORD (the
# test users' password, generated per run), EGW_CI_USER (the user created last) and EGW_CI_USERS (all of them).
# Nothing is stored in git, no password is printed (in GitHub Actions they are masked and go into $GITHUB_ENV).
#
# Sourcing: a consumer script with steps of its own sets the variables above (overlays, services), sources this
# script and calls instance_main "$@": that runs its own step_<name> functions too. Its steps can use egw_compose
# (docker compose with the instance's files), egw_php (PHP in the checkout in the egroupware container) and the
# state file's variables. Steps taking arguments are named in INSTANCE_ARG_STEPS, a function instance_logs_extra
# is called at the end of "logs". Sourcing sets "set -euo pipefail" and changes the directory to $EGW_CI_DOCKER_DIR.
set -euo pipefail

INSTANCE_SCRIPT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)/$(basename "${BASH_SOURCE[0]}")"
# called without a step: only the usage, before anything below creates directories or the state file
if [ "${BASH_SOURCE[0]}" = "$0" ] && [ $# -eq 0 ]; then sed -n '3,48p' "$INSTANCE_SCRIPT"; exit 1; fi
# physical paths: they are compared with the paths Docker reports for running containers
export EGW_CI_ROOT="$(cd "${EGW_CI_ROOT:-$(dirname "$INSTANCE_SCRIPT")/../../..}" && pwd -P)"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-egwci}"
export EGW_CI_DOCKER_DIR="${EGW_CI_DOCKER_DIR:-$EGW_CI_ROOT/doc/docker/ci/run/$COMPOSE_PROJECT_NAME}"
export EGW_DB_ROOT_PW="${EGW_DB_ROOT_PW:-ciroot}"
export EGW_CI_HOSTNAME="${EGW_CI_HOSTNAME:-nginx}"
# the browser container runs as the invoking user, so what it writes into the checkout is not owned by root
export EGW_CI_UID="${EGW_CI_UID:-$(id -u)}" EGW_CI_GID="${EGW_CI_GID:-$(id -g)}"
EGW_CI_OVERLAYS="${EGW_CI_OVERLAYS:-}"
EGW_CI_SERVICES="${EGW_CI_SERVICES:-}"
EGW_CI_PUSH="${EGW_CI_PUSH:-0}"
EGW_CI_PULL="${EGW_CI_PULL:-1}"
EGW_CI_INSTALL_LOG="${EGW_CI_INSTALL_LOG:-0}"
EGW_CI_BROWSER_ENV="${EGW_CI_BROWSER_ENV:-}"
INSTANCE_ARG_STEPS=(user config browser)
EGW_SRC_DIR=/var/www

# The run's directory belongs to one compose project: "down" wipes its data/ from inside a container, so it must
# never be another install's directory (eg. doc/docker of a checkout a development stack or another test run uses).
# A new or empty directory is claimed with a marker file naming the project, anything else needs that marker.
mkdir -p "$EGW_CI_DOCKER_DIR"
EGW_CI_DOCKER_DIR="$(cd "$EGW_CI_DOCKER_DIR" && pwd -P)"
INSTANCE_MARKER="$EGW_CI_DOCKER_DIR/.egw-ci-instance"
if [ ! -f "$INSTANCE_MARKER" ] && [ -z "$(ls -A "$EGW_CI_DOCKER_DIR")" ]; then
	echo "$COMPOSE_PROJECT_NAME" > "$INSTANCE_MARKER"
fi
if [ "$(cat "$INSTANCE_MARKER" 2>/dev/null || true)" != "$COMPOSE_PROJECT_NAME" ]; then
	echo "::error::$EGW_CI_DOCKER_DIR is not the run directory of compose project $COMPOSE_PROJECT_NAME" \
		"(no $INSTANCE_MARKER naming it): set EGW_CI_DOCKER_DIR to a new directory or the one of that project." >&2
	exit 1
fi
mkdir -p "$EGW_CI_DOCKER_DIR/data" "$EGW_CI_DOCKER_DIR/sessions" "$EGW_CI_DOCKER_DIR/push-config"
# docker-compose.yml binds push-config relative to $PWD: keep it in the run's directory
cd "$EGW_CI_DOCKER_DIR"

COMPOSE=(docker compose --project-directory "$EGW_CI_ROOT"
	-f "$EGW_CI_ROOT/doc/docker/docker-compose.yml"
	-f "$EGW_CI_ROOT/doc/docker/docker-compose.ci.yml"
	-f "$EGW_CI_ROOT/doc/docker/ci/docker-compose.instance.yml")
for overlay in $EGW_CI_OVERLAYS; do
	case "$overlay" in /*) ;; *) overlay="$EGW_CI_ROOT/$overlay";; esac
	COMPOSE+=(-f "$overlay")
done

# Run state: generated passwords and the install's credentials, shared between the steps
STATE="$EGW_CI_DOCKER_DIR/instance.env"
# exported: the steps pass them on to containers (docker compose -e NAME)
if [ -f "$STATE" ]; then set -a; . "$STATE"; set +a; fi
save() { # name value
	printf -v "$1" '%s' "$2"; export "$1"
	# readable by the invoking user only, it holds passwords
	( umask 077; { grep -v "^$1=" "$STATE" 2>/dev/null || true; printf '%s=%q\n' "$1" "$2"; } > "$STATE.new" ) && mv "$STATE.new" "$STATE"
	# make later GitHub Actions steps see it too, masked in the log if it is a secret
	if [ -n "${GITHUB_ENV:-}" ]; then
		case "$1" in *PASS*|*PASSWD*|*PASSWORD*) echo "::add-mask::$2";; esac
		echo "$1=$2" >> "$GITHUB_ENV"
	fi
}
genpw() { echo "Ci-$(head -c 24 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"; }
[ -n "${EGW_CI_PASSWORD:-}" ] || save EGW_CI_PASSWORD "$(genpw)"
export SYSOP_USER="${SYSOP_USER:-}" SYSOP_PASS="${SYSOP_PASS:-}" EGW_CONFIG_USER="${EGW_CONFIG_USER:-}" \
	EGW_CONFIG_PASSWD="${EGW_CONFIG_PASSWD:-}" EGW_CI_USER="${EGW_CI_USER:-}" EGW_CI_USERS="${EGW_CI_USERS:-}"

egw_compose() { "${COMPOSE[@]}" "$@"; }
egw_php() { "${COMPOSE[@]}" exec -T -w "$EGW_SRC_DIR" egroupware php "$@"; }
egw_sql() { # sql: run against the instance's database, prints tab-separated rows without a header
	"${COMPOSE[@]}" exec -T db mariadb -N -B -u root -p"$EGW_DB_ROOT_PW" -D egroupware -e "$1"
}
# PHP's instance cache (APCu) keeps what php-fpm read before a change made on the command line (apps, config,
# accounts), and the CLI can not flush it, APCu is off there: a graceful php-fpm reload starts with an empty one
reload_fpm() {
	"${COMPOSE[@]}" exec -T egroupware kill -USR2 1
	wait_for "php-fpm" 30 "${COMPOSE[@]}" exec -T egroupware sh -c 'pgrep -f "pool www" >/dev/null'
}
# nginx's config for the instance, made from the one EGroupware ships (doc/docker/nginx.conf), so the instance
# serves what an installation serves. Two things differ: the sources are the checkout ($EGW_SRC_DIR) instead of
# the image's /usr/share/egroupware, and a location proxying to a service this instance does not run is left out
# (nginx does not start with a proxy_pass to a host it can not resolve). An overlay adds locations of its own as
# /etc/nginx/egw-ci.d/*.conf, included at the end of the server; what belongs into the http block (map, upstream)
# goes into another file in /etc/nginx/conf.d/.
nginx_config() { # service...: the services "up" starts
	local src="$EGW_CI_ROOT/doc/docker/nginx.conf" out="$EGW_CI_DOCKER_DIR/nginx.conf"
	{
		echo "# Generated by doc/docker/ci/instance.sh from doc/docker/nginx.conf, see nginx_config() there: do not edit"
		awk -v services=" $* " -v src_dir="$EGW_SRC_DIR" '
			# opening minus closing braces of a line, comments aside
			function braces(line) { sub(/#.*/, "", line); return gsub(/\{/, "", line) - gsub(/\}/, "", line) }
			{
				paths += gsub(/\/usr\/share\/egroupware/, src_dir)
				d = braces($0)
				# a location directly in the server is collected whole, to keep or leave out
				if (!in_block && in_server && depth == 1 && $0 ~ /^[ \t]*location[ \t]/) {
					in_block = 1; block = ""; missing = ""; first = $0
				}
				if (in_block) {
					block = block $0 "\n"
					line = $0; sub(/#.*/, "", line)
					if (match(line, /proxy_pass[ \t]+https?:\/\/[^:\/; \t]+/)) {
						host = substr(line, RSTART, RLENGTH); sub(/.*\/\//, "", host)
						if (!index(services, " " host " ")) missing = host
					}
					depth += d
					if (depth == 1) {
						in_block = 0
						if (missing == "") printf "%s", block
						else {
							sub(/^[ \t]*/, "", first); sub(/[ \t]*\{.*/, "", first)
							print "\t# no " missing " in this instance: " first " is left out"
							print first " (proxy to " missing ")" > "/dev/stderr"
						}
					}
					next
				}
				if (depth == 0 && $0 ~ /^[ \t]*server[ \t]*\{/) in_server = 1
				if (in_server && depth == 1 && d == -1) {
					print "\tinclude /etc/nginx/egw-ci.d/*.conf;"
					in_server = 0; included++
				}
				depth += d
				print
			}
			END { if (!paths || included != 1 || depth != 0) exit 1 }
		' "$src"
	} > "$out.new" 2> "$out.left-out" || {
		echo "::error::Could not make the instance's nginx config from $src: it is expected to hold one server {} with" \
			"its locations directly inside, and the sources at /usr/share/egroupware." >&2
		rm -f "$out.new" "$out.left-out"; exit 1
	}
	# the same file is rewritten, a container has it mounted by inode
	cat "$out.new" > "$out"; rm -f "$out.new"
	if [ -s "$out.left-out" ]; then echo "nginx: left out of doc/docker/nginx.conf: $(paste -sd, "$out.left-out" | sed 's/,/, /g')"; fi
	rm -f "$out.left-out"
}
wait_for() { # description seconds command...
	local what="$1" max="$2"; shift 2
	for ((i = 0; i < max; i += 2)); do "$@" >/dev/null 2>&1 && return 0; sleep 2; done
	echo "::error::Timed out waiting for $what"; return 1
}

# The install step makes $EGW_CI_ROOT/header.inc.php a symlink to /var/lib/egroupware/header.inc.php (resolved in
# the container, so to the test install's own header). A checkout another EGroupware runs from, eg. a development
# install, has its own header.inc.php there: replacing it takes that install down. Refuse before starting anything,
# unless it is the symlink a previous run made.
check_header() {
	local header="$EGW_CI_ROOT/header.inc.php"
	if [ -e "$header" -o -L "$header" ] && [ "$(readlink "$header" || true)" != /var/lib/egroupware/header.inc.php ]; then
		echo "::error::$header belongs to another install, the install step would replace it." \
			"Run from a git worktree or another checkout." >&2
		exit 1
	fi
}

# "up --force-recreate" and "down" act on every container of the compose project, whichever checkout started
# them: refuse when the project's containers belong to another checkout or another run directory.
check_project() {
	local c dir data
	for c in $(docker ps -aq --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"); do
		dir="$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$c")"
		data="$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/var/lib/egroupware"}}{{.Source}}{{end}}{{end}}' "$c")"
		if [ "$dir" != "$EGW_CI_ROOT" ] || { [ -n "$data" ] && [ "$data" != "$EGW_CI_DOCKER_DIR/data" ]; }; then
			echo "::error::Compose project $COMPOSE_PROJECT_NAME is running from ${dir:-?} with data ${data:-?}," \
				"not from $EGW_CI_ROOT with $EGW_CI_DOCKER_DIR/data: use another COMPOSE_PROJECT_NAME." >&2
			exit 1
		fi
	done
}

step_build() {
	local cache="${EGW_CI_NPM_CACHE:-$HOME/.npm}"
	mkdir -p "$cache"
	# as the invoking user, so node_modules and the bundles in the checkout are not owned by root
	docker run --rm --user "$EGW_CI_UID:$EGW_CI_GID" -e HOME=/tmp -e npm_config_cache=/npm-cache \
		-v "$cache":/npm-cache -v "$EGW_CI_ROOT":/app -w /app "${EGW_CI_NODE_IMAGE:-node:22}" sh -euc '
			if [ ! -f node_modules/.package-lock.json ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
				npm ci --no-audit --no-fund
			fi
			# rollup.config.mjs scans chunks/, which a fresh checkout does not have yet
			mkdir -p chunks
			npm run build
			# the minified theme CSS: without it EGroupware serves the developer CSS, which does not include
			# the theme of Shoelace, and every widget renders unstyled
			npm run css'
}

step_up() {
	check_header
	check_project
	# "down" earlier in the same call removed the saved settings, the test users' password in use with them: save
	# it again, or the next call would make up another one than the users get
	grep -q '^EGW_CI_PASSWORD=' "$STATE" 2>/dev/null || save EGW_CI_PASSWORD "$EGW_CI_PASSWORD"
	# The image installs EGroupware only into an empty data directory, otherwise "up" would wait in vain for the
	# install's log lines (and its credentials)
	if [ -n "$(ls -A "$EGW_CI_DOCKER_DIR/data")" ]; then
		echo "::error::$EGW_CI_DOCKER_DIR/data holds a previous install: run \"down\" first." >&2
		exit 1
	fi
	local services=(db egroupware nginx $EGW_CI_SERVICES)
	nginx_config "${services[@]}"
	[ "$EGW_CI_PULL" = 0 ] || "${COMPOSE[@]}" pull -q "${services[@]}"
	# images of the overlays' own services (eg. the browser), from the layer cache when nothing changed
	"${COMPOSE[@]}" build -q
	# --no-deps: nginx depends on push, collabora and rocketchat, which the instance does not run
	"${COMPOSE[@]}" up -d --force-recreate --no-deps --pull never "${services[@]}"
	wait_for "nginx" 20 "${COMPOSE[@]}" exec -T nginx nginx -t || {
		echo "::error::nginx does not run with $EGW_CI_DOCKER_DIR/nginx.conf, made from doc/docker/nginx.conf" >&2
		"${COMPOSE[@]}" logs --no-color --tail 20 nginx >&2 || true
		exit 1
	}

	wait_for "EGroupware install" 240 bash -c "$(printf '%q ' "${COMPOSE[@]}") logs egroupware | grep -q 'EGroupware successful installed'"
	local log; log="$("${COMPOSE[@]}" logs egroupware)"
	save SYSOP_USER sysop
	save SYSOP_PASS "$(awk '/EGroupware username: sysop/ {f=1; next} f && /password:/ {sub(/^[^:]*:[[:space:]]*/, ""); print; exit}' <<<"$log")"
	save EGW_CONFIG_USER "$(awk '/Setup username:/ {sub(/.*Setup username:[[:space:]]*/, ""); print; exit}' <<<"$log")"
	save EGW_CONFIG_PASSWD "$(awk '/Setup username:/ {f=1; next} f && /password:/ {sub(/^[^:]*:[[:space:]]*/, ""); print; exit}' <<<"$log")"
	for v in SYSOP_PASS EGW_CONFIG_USER EGW_CONFIG_PASSWD; do
		[ -n "${!v}" ] || { echo "::error::$v not found in the install log"; exit 1; }
	done
}

step_install() {
	check_header
	# the install ran against the image's baked-in copy, from here on everything runs the checkout
	"${COMPOSE[@]}" exec -T egroupware sed -i "s#/usr/share/egroupware#$EGW_SRC_DIR#g" /var/lib/egroupware/header.inc.php
	"${COMPOSE[@]}" exec -T egroupware ln -sf /var/lib/egroupware/header.inc.php "$EGW_SRC_DIR/header.inc.php"
	local apps; apps="$("${COMPOSE[@]}" exec -T -w "$EGW_SRC_DIR" egroupware sh -c \
		'for d in */setup/setup.inc.php; do [ -e "$d" ] && echo "${d%%/*}"; done' | tr -d '\r')"
	for app in $apps; do
		if [ "$EGW_CI_INSTALL_LOG" = 1 ]; then
			echo "::group::setup-cli --update $app"
			egw_php setup/setup-cli.php --update "default,$EGW_CONFIG_USER,$EGW_CONFIG_PASSWD,no,$app" ||
				echo "::warning::setup-cli --update $app failed"
			echo "::endgroup::"
		else
			egw_php setup/setup-cli.php --update "default,$EGW_CONFIG_USER,$EGW_CONFIG_PASSWD,no,$app" >/dev/null 2>&1 ||
				echo "::warning::setup-cli --update $app failed"
		fi
	done
	# The install ran from the image's copy, so it also installed the apps the image bundles. One the checkout does
	# not have (eg. a composer-installed app missing from a local worktree) would stay in the navbar without its
	# code: mark it not installed (-1), the same as the push app when there is no push server in the stack.
	local image_apps off=() app
	image_apps="$("${COMPOSE[@]}" exec -T -w /usr/share/egroupware egroupware sh -c \
		'for d in */setup/setup.inc.php; do [ -e "$d" ] && echo "${d%%/*}"; done' | tr -d '\r')"
	for app in $image_apps; do
		grep -qx "$app" <<<"$apps" || off+=("$app")
	done
	[ "$EGW_CI_PUSH" = 1 ] || [[ " ${off[*]} " == *" swoolepush "* ]] || off+=(swoolepush)
	# An app marked not installed by an earlier run, which the checkout has by now (eg. an app repository checked
	# out since): installed again, as a normal app with a tab (1)
	local in_apps; in_apps="$(printf "'%s'," $apps | sed 's/,$//')"
	egw_sql "UPDATE egw_applications SET app_enabled=1 WHERE app_enabled=-1 AND app_name IN ($in_apps)"
	if [ ${#off[@]} -gt 0 ]; then
		echo "Not installed: ${off[*]}"
		local in_off; in_off="$(printf "'%s'," "${off[@]}" | sed 's/,$//')"
		egw_sql "UPDATE egw_applications SET app_enabled=-1 WHERE app_name IN ($in_off)"
		# Their async jobs (eg. rag's embedding, registration's purge) would fail every run of asyncservices.php, the
		# code is not there: remove them. A job's method is "<app>.<class>.<method>" or "EGroupware\<App>\<Class>::<method>"
		# (LIKE is case-insensitive, "_" stands for the backslash)
		egw_sql "DELETE FROM egw_async WHERE EXISTS (SELECT 1 FROM egw_applications WHERE app_name IN ($in_off) AND
			(async_method LIKE CONCAT(app_name, '.%') OR async_method LIKE CONCAT('EGroupware_', app_name, '_%')))"
	fi
	step_config "hostname=$EGW_CI_HOSTNAME" webserver_url=/egroupware
}

step_config() { # name=value...
	[ $# -gt 0 ] || { echo "::error::config needs at least one name=value" >&2; exit 1; }
	local IFS=,
	egw_php setup/setup-cli.php --config "default,$EGW_CONFIG_USER,$EGW_CONFIG_PASSWD,$*" >/dev/null
	reload_fpm
}

step_user() { # name [app...]
	[ $# -gt 0 ] || { echo "::error::user needs a name" >&2; exit 1; }
	local user="$1" apps=() app; shift
	[ $# -gt 0 ] || set -- default
	for app in "$@"; do
		if [ "$app" = default ]; then
			# every installed app, visible in the navbar (1), not (2) or running in the background (5, eg. status),
			# but admin: a test user is no admin
			apps+=($(egw_sql "SELECT app_name FROM egw_applications WHERE app_enabled IN (1,2,5) AND app_name<>'admin' ORDER BY app_order" | tr -d '\r'))
		else
			apps+=("$app")
		fi
	done
	egw_php admin/admin-cli.php --edit-user \
		"$SYSOP_USER,$SYSOP_PASS,$user,CI,$user,$EGW_CI_PASSWORD,$user@example.invalid" >/dev/null
	local IFS=,
	egw_php admin/admin-cli.php --allow-app "$SYSOP_USER,$SYSOP_PASS,$user,${apps[*]}" >/dev/null
	unset IFS
	reload_fpm
	echo "User $user may run: ${apps[*]}"
	save EGW_CI_USER "$user"
	grep -qw "$user" <<<"$EGW_CI_USERS" || save EGW_CI_USERS "${EGW_CI_USERS:+$EGW_CI_USERS }$user"
}

step_browser() { # command...
	[ $# -gt 0 ] || { echo "::error::browser needs a command" >&2; exit 1; }
	local envs=() v
	for v in EGW_CI_USER EGW_CI_USERS EGW_CI_PASSWORD $EGW_CI_BROWSER_ENV; do envs+=(-e "$v"); done
	"${COMPOSE[@]}" run --rm --no-deps "${envs[@]}" browser "$@"
}

step_logs() {
	"${COMPOSE[@]}" logs --no-color --tail 300 egroupware nginx $EGW_CI_SERVICES || true
	# every PHP error of the whole run, with its stack trace (the tail above is mostly php-fpm noise)
	echo "::group::EGroupware errors of the whole run"
	"${COMPOSE[@]}" logs --no-color --timestamps egroupware 2>/dev/null |
		grep -A8 'An error happened' | grep -v 'pool www' || echo "none"
	echo "::endgroup::"
	# What PHP logs after a request's response was sent (work deferred past fastcgi_finish_request(), destructors)
	# goes to on-shutdown.log beside the instance's files directory, not to the container's log
	echo "::group::EGroupware on-shutdown.log"
	"${COMPOSE[@]}" exec -T egroupware sh -c \
		'f=$(find /var/lib/egroupware -maxdepth 2 -name on-shutdown.log); [ -n "$f" ] && cat $f || echo "none"' || true
	echo "::endgroup::"
	# a consumer script's own logs, eg. of a service of its overlay
	if declare -F instance_logs_extra >/dev/null; then instance_logs_extra; fi
}

step_down() {
	check_project
	# The install's data and sessions are bind mounts into the run's directory, not volumes: "down -v" keeps them,
	# and the next "up" would find the old header.inc.php with the old database password. They are owned by the
	# container's users, so remove them from inside a container.
	"${COMPOSE[@]}" run --rm --no-deps -T --entrypoint sh egroupware -c \
		'rm -rf /var/lib/egroupware/* /var/lib/egroupware/.[!.]* /var/lib/php/sessions/* /var/lib/egroupware-push/*' || true
	"${COMPOSE[@]}" down -v --remove-orphans
	rm -f "$STATE"
}

instance_main() {
	[ $# -gt 0 ] || { echo '::error::no step given' >&2; exit 1; }
	local step
	while [ $# -gt 0 ]; do
		step="$1"; shift
		declare -F "step_$step" >/dev/null || { echo "::error::unknown step: $step" >&2; exit 1; }
		if [[ " ${INSTANCE_ARG_STEPS[*]} " == *" $step "* ]]; then
			"step_$step" "$@"
			return
		fi
		"step_$step"
	done
}

# run as a command, not sourced by a consumer script
if [ "${BASH_SOURCE[0]}" = "$0" ]; then
	instance_main "$@"
fi
