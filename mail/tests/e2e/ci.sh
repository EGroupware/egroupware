#!/usr/bin/env bash
#
# Mail end-to-end tests: bring up EGroupware + Stalwart, provision, seed the sample emails, run Playwright
#
# The same script drives .github/workflows/mail-e2e.yml and a local run, so both do exactly the same.
#
# Usage: mail/tests/e2e/ci.sh <step>...
#   up         start db, egroupware, nginx and stalwart, wait for the EGroupware install
#   install    point the install at the checked-out sources and update all apps
#   stalwart   configure Stalwart (plain IMAP/submission listeners, domain, mail user) and restart it
#   users      create the EGroupware test users, one per protocol, and their mail accounts
#   seed       (re)import every mail/tests/e2e/samples/*.eml into the mail user's INBOX
#   test       run the Playwright specs in the playwright container (extra args are passed on)
#   logs       dump container logs (for a failed CI run)
#   down       remove containers, volumes and the install's data
#   all        up install stalwart users seed test
#
# Environment:
#   EGW_CI_ROOT        checkout to test (default: the checkout this script is in)
#   EGW_CI_DOCKER_DIR  where data/, sessions/ and the run's state file live (default: doc/docker)
#   EGW_CI_NODE_MODULES  node_modules to mount into the playwright container (default: $EGW_CI_ROOT/node_modules)
#   COMPOSE_PROJECT_NAME  default "egwci"
#
# Passwords are generated per run and kept in $EGW_CI_DOCKER_DIR/mail-e2e.env, nothing is stored in git.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export EGW_CI_ROOT="${EGW_CI_ROOT:-$(cd "$SCRIPT_DIR/../../.." && pwd)}"
export EGW_CI_DOCKER_DIR="${EGW_CI_DOCKER_DIR:-$EGW_CI_ROOT/doc/docker}"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-egwci}"
export EGW_DB_ROOT_PW="${EGW_DB_ROOT_PW:-ciroot}"
EGW_SRC_DIR=/var/www
STATE="$EGW_CI_DOCKER_DIR/mail-e2e.env"

# The install step makes $EGW_CI_ROOT/header.inc.php a symlink to /var/lib/egroupware/header.inc.php (resolved in
# the container, so to the e2e install's own header). A checkout another EGroupware runs from, eg. a development
# install, has its own header.inc.php there: replacing it takes that install down. Refuse before starting anything,
# unless it is the symlink a previous run made.
for step in "$@"; do
	case "$step" in all|up|install)
		header="$EGW_CI_ROOT/header.inc.php"
		if [ -e "$header" -o -L "$header" ] && [ "$(readlink "$header" || true)" != /var/lib/egroupware/header.inc.php ]; then
			echo "::error::$header belongs to another install, the install step would replace it." \
				"Run the e2e tests from a git worktree or another checkout (see mail/tests/e2e/README.md)." >&2
			exit 1
		fi
		break;;
	esac
done

# docker-compose.yml binds a few things relative to $PWD (push-config, ...): keep them out of the checkout
mkdir -p "$EGW_CI_DOCKER_DIR/data" "$EGW_CI_DOCKER_DIR/sessions"
cd "$EGW_CI_DOCKER_DIR"

COMPOSE=(docker compose --project-directory "$EGW_CI_ROOT"
	-f "$EGW_CI_ROOT/doc/docker/docker-compose.yml"
	-f "$EGW_CI_ROOT/doc/docker/docker-compose.ci.yml"
	-f "$EGW_CI_ROOT/doc/docker/docker-compose.mail-e2e.yml")

# Run state: generated passwords and the install's credentials, shared between the steps
[ -f "$STATE" ] && . "$STATE"
save() { # name value
	printf -v "$1" '%s' "$2"; export "$1"
	{ grep -v "^$1=" "$STATE" 2>/dev/null || true; printf '%s=%q\n' "$1" "$2"; } > "$STATE.new" && mv "$STATE.new" "$STATE"
	# make later GitHub Actions steps see it too, masked in the log
	if [ -n "${GITHUB_ENV:-}" ]; then echo "::add-mask::$2"; echo "$1=$2" >> "$GITHUB_ENV"; fi
}
genpw() { echo "E2e-$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9')"; }
[ -n "${STALWART_ADMIN_PASSWORD:-}" ] || save STALWART_ADMIN_PASSWORD "$(genpw)"
[ -n "${E2E_PASSWORD:-}" ] || save E2E_PASSWORD "$(genpw)"
[ -n "${E2E_MAIL_PASSWORD:-}" ] || save E2E_MAIL_PASSWORD "$(genpw)"
export STALWART_ADMIN_PASSWORD E2E_PASSWORD E2E_MAIL_PASSWORD
# the Stalwart mailbox both test users read, and the two EGroupware users (one per protocol)
export E2E_MAIL_USER="${E2E_MAIL_USER:-e2email@example.org}"
export E2E_USER_PREFIX="${E2E_USER_PREFIX:-e2e}"

egw_php() { "${COMPOSE[@]}" exec -T -w "$EGW_SRC_DIR" egroupware php "$@"; }

# JMAP call against Stalwart as its admin, from inside the egroupware container
stalwart_admin() { # json-request
	"${COMPOSE[@]}" exec -T egroupware curl -sS --fail-with-body -m 30 -u "admin:$STALWART_ADMIN_PASSWORD" \
		-H 'Content-Type: application/json' http://stalwart:8080/jmap/ --data-binary "$1"
	echo
}
wait_for() { # description seconds command...
	local what="$1" max="$2"; shift 2
	for ((i = 0; i < max; i += 2)); do "$@" >/dev/null 2>&1 && return 0; sleep 2; done
	echo "::error::Timed out waiting for $what"; return 1
}

step_up() {
	# --no-deps: nginx depends on push, collabora and rocketchat, which this job does not need
	"${COMPOSE[@]}" pull -q db egroupware nginx stalwart
	"${COMPOSE[@]}" up -d --force-recreate --no-deps --pull never db egroupware nginx stalwart

	wait_for "EGroupware install" 240 bash -c "$(printf '%q ' "${COMPOSE[@]}") logs egroupware | grep -q 'EGroupware successful installed'"
	local log; log="$("${COMPOSE[@]}" logs egroupware)"
	save SYSOP_USER sysop
	save SYSOP_PASS "$(awk '/EGroupware username: sysop/ {f=1; next} f && /password:/ {sub(/^[^:]*:[[:space:]]*/, ""); print; exit}' <<<"$log")"
	save EGW_CONFIG_USER "$(awk '/Setup username:/ {sub(/.*Setup username:[[:space:]]*/, ""); print; exit}' <<<"$log")"
	save EGW_CONFIG_PASSWD "$(awk '/Setup username:/ {f=1; next} f && /password:/ {sub(/^[^:]*:[[:space:]]*/, ""); print; exit}' <<<"$log")"
	for v in SYSOP_PASS EGW_CONFIG_USER EGW_CONFIG_PASSWD; do
		[ -n "${!v}" ] || { echo "::error::$v not found in the install log"; exit 1; }
	done
	wait_for "Stalwart" 60 "${COMPOSE[@]}" exec -T egroupware curl -sf -m 5 -o /dev/null -u "admin:$STALWART_ADMIN_PASSWORD" http://stalwart:8080/jmap/session
}

step_install() {
	# the install ran against the image's baked-in copy, from here on everything runs the checkout
	"${COMPOSE[@]}" exec -T egroupware sed -i "s#/usr/share/egroupware#$EGW_SRC_DIR#g" /var/lib/egroupware/header.inc.php
	"${COMPOSE[@]}" exec -T egroupware ln -sf /var/lib/egroupware/header.inc.php "$EGW_SRC_DIR/header.inc.php"
	local apps; apps="$("${COMPOSE[@]}" exec -T -w "$EGW_SRC_DIR" egroupware sh -c \
		'for d in */setup/setup.inc.php; do [ -e "$d" ] && echo "${d%%/*}"; done' | tr -d '\r')"
	for app in $apps; do
		egw_php setup/setup-cli.php --update "default,$EGW_CONFIG_USER,$EGW_CONFIG_PASSWD,no,$app" >/dev/null 2>&1 ||
			echo "::warning::setup-cli --update $app failed"
	done
	egw_php setup/setup-cli.php --config "default,$EGW_CONFIG_USER,$EGW_CONFIG_PASSWD,hostname=nginx,webserver_url=/egroupware" >/dev/null
	# no push server in this stack
	"${COMPOSE[@]}" exec -T db mariadb -u root -p"$EGW_DB_ROOT_PW" -D egroupware -e \
		"UPDATE egw_applications SET app_enabled=-1 WHERE app_name='swoolepush';"
	egw_php -r 'require "api/src/loader/common.php"; \EGroupware\Api\Cache::flush(\EGroupware\Api\Cache::INSTANCE);'
}

step_stalwart() {
	# Stalwart's defaults are TLS-only: add plain IMAP/submission listeners and allow plain-text
	# logins on them (no certificates in CI): IMAP LOGIN, and SMTP AUTH on every port but 25, plus
	# the domain and the mailbox the samples go into. Listener changes need a restart. Creating
	# something that already exists just reports it, so the step can be repeated.
	stalwart_admin '{"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"],"methodCalls":[
		["x:NetworkListener/set",{"create":{
			"imap":{"name":"imap","protocol":"imap","bind":{"[::]:143":true},"implicitTls":false},
			"submission":{"name":"submission","protocol":"smtp","bind":{"[::]:587":true},"implicitTls":false}}},"l"],
		["x:Imap/set",{"update":{"singleton":{"allowPlainTextAuth":true,
			"maxConcurrentConnections":256,"rateLimit":{"count":100000,"period":60000}}}},"i"],
		["x:MtaStageAuth/set",{"update":{"singleton":{"saslMechanisms":
			{"match":{"0":{"if":"local_port != 25","then":"[plain, login]"}},"else":"false"}}}},"s"],
		["x:Domain/set",{"create":{"d":{"name":"'"${E2E_MAIL_USER#*@}"'"}}},"d"]]}'
	local domain_id
	domain_id="$(stalwart_admin '{"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"],"methodCalls":[
		["x:Domain/query",{"filter":{"name":"'"${E2E_MAIL_USER#*@}"'"}},"q"]]}' | jq -r '.methodResponses[0][1].ids[0]')"
	[ -n "$domain_id" ] && [ "$domain_id" != null ] || { echo "::error::Stalwart domain not created"; exit 1; }
	# The tests send dozens of mails from and to the same mailbox within minutes, more than the
	# default inbound throttles allow (25 per sender domain and recipient an hour), and the parallel
	# test users share one IMAP login, more than its default 16 connections / 2000 requests a minute.
	local throttles
	throttles="$(stalwart_admin '{"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"],"methodCalls":[
		["x:MtaInboundThrottle/query",{},"q"]]}' | jq -c '.methodResponses[0][1].ids | map({(.): {"enable": false}}) | add // {}')"
	stalwart_admin '{"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"],"methodCalls":[
		["x:MtaInboundThrottle/set",{"update":'"$throttles"'},"t"]]}'
	stalwart_admin '{"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"],"methodCalls":[
		["x:Account/set",{"create":{"u":{"@type":"User","name":"'"${E2E_MAIL_USER%@*}"'","domainId":"'"$domain_id"'",
			"credentials":{"0":{"@type":"Password","secret":"'"$E2E_MAIL_PASSWORD"'"}}}}},"a"]]}'
	# Stalwart logs into files under /var/log/stalwart, which its image does not have, so nothing at
	# all: log warnings and errors to stdout instead, where "ci.sh logs" finds them
	local tracers
	tracers="$(stalwart_admin '{"using":["urn:ietf:params:jmap:core","urn:stalwart:jmap"],"methodCalls":[
		["x:Tracer/get",{},"g"]]}' | jq -c '.methodResponses[0][1].list')"
	stalwart_admin "$(jq -c '{using: ["urn:ietf:params:jmap:core","urn:stalwart:jmap"], methodCalls: [["x:Tracer/set", {
		update: (map(select(."@type" == "Log") | {(.id): {enable: false}}) | add // {})
	} + if any(."@type" == "Stdout") then {} else {create: {stdout: {"@type": "Stdout", level: "warn", enable: true}}} end,
	"t"]]}' <<<"$tracers")"
	"${COMPOSE[@]}" restart stalwart
	wait_for "Stalwart IMAP login" 60 "${COMPOSE[@]}" exec -T egroupware curl -sf -m 5 \
		--url imap://stalwart:143/ -u "$E2E_MAIL_USER:$E2E_MAIL_PASSWORD" -X 'LIST "" INBOX'
}

step_users() {
	for proto in jmap imap; do
		local user="$E2E_USER_PREFIX$proto"
		egw_php admin/admin-cli.php --edit-user \
			"$SYSOP_USER,$SYSOP_PASS,$user,E2E,${proto^^},$E2E_PASSWORD,$user@example.invalid"
		egw_php admin/admin-cli.php --allow-app "$SYSOP_USER,$SYSOP_PASS,$user,mail"
	done
	"${COMPOSE[@]}" exec -T -w "$EGW_SRC_DIR" -e E2E_USER_PREFIX -e E2E_MAIL_USER -e E2E_MAIL_PASSWORD \
		egroupware php mail/tests/e2e/setup-accounts.php
}

step_seed() {
	"${COMPOSE[@]}" exec -T -w "$EGW_SRC_DIR" -e E2E_MAIL_USER -e E2E_MAIL_PASSWORD \
		egroupware php mail/tests/e2e/seed.php
}

step_test() {
	# as the invoking user, so test-results/ is not left owned by root
	"${COMPOSE[@]}" --profile e2e run --rm --no-deps \
		--user "$(id -u):$(id -g)" -e HOME=/tmp \
		-e E2E_USER_PREFIX -e E2E_PASSWORD -e E2E_MAIL_USER -e E2E_MAIL_PASSWORD -e E2E_DEPTH -e E2E_GLOBAL_TIMEOUT \
		playwright npx playwright test -c mail/tests/e2e/playwright.config.ts "$@"
}

step_logs() {
	"${COMPOSE[@]}" logs --no-color --tail 300 egroupware nginx || true
	# every PHP error of the whole run, with its stack trace (the tail above is mostly php-fpm noise)
	echo "::group::EGroupware errors of the whole run"
	"${COMPOSE[@]}" logs --no-color --timestamps egroupware 2>/dev/null |
		grep -A8 'An error happened' | grep -v 'pool www' || echo "none"
	echo "::endgroup::"
	# what runs after the response went out (eg. the IMAP shim's Sent copy and Draft removal after a
	# send) logs into <files_dir>/../on-shutdown.log instead, which PHP creates on its first error
	echo "::group::EGroupware errors after a response (on-shutdown.log)"
	"${COMPOSE[@]}" exec -T egroupware sh -c 'cat /var/lib/egroupware/*/on-shutdown.log 2>/dev/null' || echo "none"
	echo "::endgroup::"
	# Stalwart only logs warnings and errors (see step_stalwart): all of them from the whole run, but
	# the one about having no TLS certificate, which comes every 30 seconds
	echo "::group::Stalwart warnings and errors of the whole run"
	"${COMPOSE[@]}" logs --no-color stalwart 2>/dev/null | grep -v -e 'STALWART_RECOVERY_ADMIN' -e 'tls.no-certificates-available' || echo "none"
	echo "::endgroup::"
}

step_down() {
	# the install's data and sessions are bind mounts, not volumes: "down -v" keeps them, and the
	# next "up" would find the old header.inc.php with the old database password. They are owned by
	# the container's users, so remove them from inside a container.
	"${COMPOSE[@]}" run --rm --no-deps -T --entrypoint sh egroupware -c \
		'rm -rf /var/lib/egroupware/* /var/lib/egroupware/.[!.]* /var/lib/php/sessions/*' || true
	"${COMPOSE[@]}" --profile e2e down -v --remove-orphans
	rm -f "$STATE"
}

[ $# -gt 0 ] || { sed -n '3,25p' "$0"; exit 1; }
if [ "$1" = all ]; then set -- up install stalwart users seed test; fi
if [ "$1" = test ]; then shift; step_test "$@"; exit; fi
for s in "$@"; do "step_$s"; done
