#!/usr/bin/env bash
#
# PHPUnit: the whole suite (doc/phpunit.xml) against a test instance of the checked-out EGroupware
#
# The same script drives the phpunit job of .github/workflows/testing.yml and a local run, so both do exactly the
# same. It adds its own steps to doc/docker/ci/instance.sh, whose steps (up, config, logs, down) it runs too.
#
# Usage: doc/docker/ci/phpunit.sh <step>... [<step with arguments> <argument>...]
#   up logs down           as instance.sh (a step with arguments has to be the last one)
#   setup                  install the checkout's apps and the fixture app of api/tests, check the apps the run needs
#                          are installed, create the test user of doc/phpunit.xml, share the tree cache between
#                          PHPUnit and the test webserver
#   collabora              start the Collabora backend and configure it, so a share of an editable file opens in
#                          the editor (tests then require the editor, see EGW_TEST_COLLABORA)
#   phpunit [arg...]       run PHPUnit in the egroupware container, with a PHP built-in webserver beside it for the
#                          tests making HTTP requests. Arguments are passed on to phpunit, eg. --filter SharingACLTest
#   all [arg...]           up setup phpunit
#
# Environment: as instance.sh, with other defaults: COMPOSE_PROJECT_NAME egwphpunit, EGW_CI_HOSTNAME localhost
# (the test webserver runs in the egroupware container, share links have to resolve there). And:
#   EGW_EXTRA_APP_DIRS  apps put into the checkout for this run, separated by spaces: "setup" fails when one of
#                       them is not installed and warns about their dependencies that are not
#   TEST_SCOPE          "all" (default) runs doc/phpunit.xml, "extra-apps" only the tests of $EGW_TEST_APP_DIRS
#   EGW_TEST_APP_DIRS   apps whose tests an "extra-apps" run runs (default: $EGW_EXTRA_APP_DIRS)
#   EGW_TEST_ALSO       further test files or directories of an "extra-apps" run, relative to the checkout: tests
#                       the apps' own tests depend on, PHPUnit skips a test whose dependency did not run
#   EGW_TEST_COLLABORA  1 once "collabora" ran: tests require the editor for a share of an editable file
set -euo pipefail

PHPUNIT_SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-egwphpunit}"
export EGW_CI_HOSTNAME="${EGW_CI_HOSTNAME:-localhost}"
# before sourcing: instance.sh prints its own usage when called without a step
if [ $# -eq 0 ]; then sed -n '3,28p' "$PHPUNIT_SCRIPT_DIR/phpunit.sh"; exit 1; fi
. "$PHPUNIT_SCRIPT_DIR/instance.sh"
INSTANCE_ARG_STEPS+=(phpunit all)
EGW_EXTRA_APP_DIRS="${EGW_EXTRA_APP_DIRS:-}"
EGW_TEST_APP_DIRS="${EGW_TEST_APP_DIRS:-$EGW_EXTRA_APP_DIRS}"
EGW_TEST_ALSO="${EGW_TEST_ALSO:-}"
TEST_SCOPE="${TEST_SCOPE:-all}"

# What the command line changed (apps, config) is still in the instance cache of later command line calls, which
# is a file cache: php-fpm's is emptied by its reload
flush_cli_cache() { # "Class::name"...: instance cache entries as class and name
	egw_php -r '
		require "api/src/loader/common.php";
		foreach(array_slice($argv, 1) as $entry)
		{
			list($class, $name) = explode("::", $entry);
			\EGroupware\Api\Cache::unsetInstance($class, $name);
		}
	' -- "$@"
}

step_setup() {
	# The fixture app api/tests use lives outside the app directories: linked into place, so the install finds it
	# like any other app
	"${COMPOSE[@]}" exec -T -w "$EGW_SRC_DIR" egroupware sh -c \
		'if [ -d api/tests/fixtures/apps/test ]; then ln -sfn api/tests/fixtures/apps/test test; fi'
	EGW_CI_INSTALL_LOG=1 step_install
	flush_cli_cache 'EGroupware\Api\Egw\Applications::apps' 'EGroupware\Api\Hooks::locations'

	local installed app
	installed="$(egw_sql "SELECT app_name FROM egw_applications" | tr -d '\r')"
	echo "Installed apps: $(echo $installed)"
	# webauthn (not in the image's own install) and every app put into the checkout for this run have to be there,
	# or the suite skips or fails on a missing schema instead of this saying so
	for app in webauthn $EGW_EXTRA_APP_DIRS; do
		grep -qx "$app" <<<"$installed" || { echo "::error::app '$app' missing from egw_applications after install"; exit 1; }
	done
	# only a warning: a checkout without api/tests/fixtures has no fixture app
	grep -qx test <<<"$installed" || echo "::warning::fixture app 'test' not installed, some tests will be skipped"

	# A dependency an added app declares and that is not installed makes its tests fail with nothing pointing at
	# the cause. Only a warning: "depends" is not enforced at install time, and apps declare dependencies of the
	# product bundle their code runs fine without. setup.inc.php names the app, not its repository, so adding it
	# to the run is up to the caller.
	if [ -n "$EGW_EXTRA_APP_DIRS" ]; then
		"${COMPOSE[@]}" exec -T -e EGW_EXTRA_APP_DIRS="$EGW_EXTRA_APP_DIRS" -e EGW_INSTALLED_APPS="$installed" \
			-w "$EGW_SRC_DIR" egroupware php -r '
				// A setup.inc.php may call into classes of its app while building $setup_info: with the autoloader
				// those resolve, and whatever an app not installed yet throws is caught, this check only warns
				require "api/src/autoload.php";
				$installed = preg_split("/\s+/", trim(getenv("EGW_INSTALLED_APPS")), -1, PREG_SPLIT_NO_EMPTY);
				$missing = 0;
				foreach (preg_split("/\s+/", trim(getenv("EGW_EXTRA_APP_DIRS")), -1, PREG_SPLIT_NO_EMPTY) as $app)
				{
					$file = "$app/setup/setup.inc.php";
					if (!file_exists($file)) continue;
					$setup_info = [];
					try {
						include $file;
					}
					catch (\Throwable $e) {
						fwrite(STDERR, "::warning::could not read $file to check its dependencies: ".$e->getMessage()."\n");
						continue;
					}
					foreach ($setup_info[$app]["depends"] ?? [] as $dep)
					{
						$name = $dep["appname"];
						if (!in_array($name, $installed, true))
						{
							fwrite(STDERR, "::warning::$app declares a dependency on $name, which is not installed - if its tests fail unexpectedly, add $name to the extra-apps input\n");
							$missing++;
						}
					}
				}
				if ($missing) fwrite(STDERR, "$missing declared dependency/ies not installed\n");
			'
	fi

	# The test user of doc/phpunit.xml. The admin the tests use is the install's own (SYSOP_USER, SYSOP_PASS)
	local user pass
	user="$(sed -n 's/.*<env name="EGW_NONADMIN_USER" value="\([^"]*\)".*/\1/p' "$EGW_CI_ROOT/doc/phpunit.xml")"
	pass="$(sed -n 's/.*<env name="EGW_NONADMIN_PASSWORD" value="\([^"]*\)".*/\1/p' "$EGW_CI_ROOT/doc/phpunit.xml")"
	[ -n "$user" ] && [ -n "$pass" ] || { echo "::error::no EGW_NONADMIN_USER and EGW_NONADMIN_PASSWORD in doc/phpunit.xml"; exit 1; }
	egw_php admin/admin-cli.php --edit-user "$SYSOP_USER,$SYSOP_PASS,$user,Test,User,$pass,$user@example.invalid"
	egw_php admin/admin-cli.php --allow-app "$SYSOP_USER,$SYSOP_PASS,$user,projectmanager"

	# PHPUnit and the test webserver share the tree cache. Every process reads the key of its instance cache from
	# the tree cache with each request, so Api\Cache::generate_instance_key() is how a test tells the webserver to
	# drop its instance cache, eg. after creating a Vfs mount (the webserver would serve its cached vfs_fstab for
	# its whole life). Without the setting the tree cache is the instance cache's provider, and those differ:
	# files for PHPUnit (cli), APCu for the webserver (cli-server). Inserted after page_start_time, the first
	# statement after a block header.inc.php.template comments out; in both files, the one in the document root
	# is normally a symlink to the other, but may be a file of its own.
	"${COMPOSE[@]}" exec -T -e HDR="$EGW_SRC_DIR/header.inc.php" egroupware sh -c '
		printf "%s\n" "\$GLOBALS[\"egw_info\"][\"server\"][\"cache_provider_tree\"] = array(\"EGroupware\\\\Api\\\\Cache\\\\Files\");" > /tmp/tree-cache.inc
		for f in /var/lib/egroupware/header.inc.php "$HDR"; do
			[ -e "$f" ] || continue
			grep -q cache_provider_tree "$f" || sed -i "/page_start_time/r /tmp/tree-cache.inc" "$f"
		done
		grep -q cache_provider_tree "$HDR"' ||
		{ echo "::error::cache_provider_tree could not be set in header.inc.php"; exit 1; }
}

# collabora-init fills the config volume collabora-key reads, without it coolwsd has no coolwsd.xml. Its command in
# docker-compose.yml is taken as arguments by the image's entrypoint, so the entrypoint is bypassed here; as root,
# the image's own user can not write the config directory. SSL is switched off: the tests talk to the container
# directly, in plain HTTP.
step_collabora() {
	local discovery='exit(@file_get_contents("http://collabora-key:9980/hosting/discovery") === false ? 1 : 0);'
	"${COMPOSE[@]}" run --rm --no-deps --user root --entrypoint /bin/bash collabora-init -c '
		test -f /tmp/coolwsd/coolwsd.xml ||
			(cp -p /etc/coolwsd/* /tmp/coolwsd/ && cd /tmp/coolwsd && ln -sf coolwsd.xml loolwsd.xml && chown -R 33:33 /tmp/coolwsd)
		sed -i "/<ssl /,\\#</ssl>#s#>true</enable>#>false</enable>#" /tmp/coolwsd/coolwsd.xml
		grep -m1 -A2 "<ssl " /tmp/coolwsd/coolwsd.xml'
	"${COMPOSE[@]}" up -d --scale collabora-key=1 collabora-key

	# nothing sets the server during an install, and without it a share is served as the file
	egw_sql "REPLACE INTO egw_config (config_app, config_name, config_value) VALUES ('collabora', 'server', 'http://collabora-key:9980')"
	flush_cli_cache 'EGroupware\Api\Config::configs'
	reload_fpm

	# Collabora takes a while to answer, and the first failed discovery is what the tests would see
	wait_for "Collabora discovery" 180 "${COMPOSE[@]}" exec -T egroupware php -r "$discovery" || {
		"${COMPOSE[@]}" logs --no-color --tail 60 collabora-key || true
		exit 1
	}
	save EGW_TEST_COLLABORA 1
}

step_phpunit() { # [phpunit argument...]
	local config=doc/phpunit.xml
	# An "extra-apps" run gets a config with a single testsuite: phpunit takes only one path as argument, and the
	# settings and the bootstrap of doc/phpunit.xml are needed either way. Paths in a config are relative to it.
	if [ "$TEST_SCOPE" = extra-apps ]; then
		[ -n "$EGW_TEST_APP_DIRS" ] || { echo "::error::test scope is 'extra-apps' but no apps were given (EGW_TEST_APP_DIRS)"; exit 1; }
		config=doc/phpunit-extra-apps.xml
		"${COMPOSE[@]}" exec -T -e EGW_TEST_APP_DIRS="$EGW_TEST_APP_DIRS" -e EGW_TEST_ALSO="$EGW_TEST_ALSO" \
			-w "$EGW_SRC_DIR" egroupware php -r '
				$doc = new DOMDocument();
				$doc->preserveWhiteSpace = false;
				$doc->formatOutput = true;
				$doc->load("doc/phpunit.xml");
				$suites = $doc->getElementsByTagName("testsuites")->item(0);
				while ($suites->firstChild) $suites->removeChild($suites->firstChild);
				$suite = $doc->createElement("testsuite");
				$suite->setAttribute("name", "ExtraApps");
				$found = 0;
				foreach (preg_split("/\s+/", trim(getenv("EGW_TEST_APP_DIRS")), -1, PREG_SPLIT_NO_EMPTY) as $app)
				{
					if (!is_dir("$app/tests")) { fwrite(STDERR, "no tests/ in $app, skipped\n"); continue; }
					$suite->appendChild($doc->createElement("directory", "../$app/tests/"));
					$found++;
				}
				if (!$found) { fwrite(STDERR, "none of the extra apps has a tests/ directory\n"); exit(3); }
				foreach (preg_split("/\s+/", trim((string)getenv("EGW_TEST_ALSO")), -1, PREG_SPLIT_NO_EMPTY) as $also)
				{
					if (!file_exists($also)) { fwrite(STDERR, "test-also path $also does not exist\n"); exit(4); }
					$suite->appendChild($doc->createElement(is_dir($also) ? "directory" : "file", "../$also"));
					fwrite(STDERR, "also running $also\n");
				}
				$suites->appendChild($suite);
				$doc->save("doc/phpunit-extra-apps.xml");
				fwrite(STDERR, "generated doc/phpunit-extra-apps.xml with $found app(s)\n");
			'
	fi

	# The webserver's log is the only place a server-side error of a request lands: PHP sends it to stderr, and
	# the built-in server writes that into its log. Shown after the run: fatal errors wherever they are (a request
	# that dies gets no line with its status), every 5xx with the lines before it (the error text is written as it
	# happens, the request's line once the response is finished), and the end of the log, all without the push
	# polling and the lines per connection, which are most of it.
	"${COMPOSE[@]}" exec -T \
		-e PHPUNIT_CONFIG="$config" \
		-e HTTP_HOST=127.0.0.1:8081 \
		-e HTTP_X_FORWARDED_PROTO=http \
		-e EGW_URL=http://127.0.0.1:8081 \
		-e EGW_CONFIG_USER -e EGW_CONFIG_PASSWD \
		-e EGW_ADMIN_PASSWORD="$SYSOP_PASS" \
		-e EGW_TEST_COLLABORA="${EGW_TEST_COLLABORA:-}" \
		-w "$EGW_SRC_DIR" egroupware bash -lc '
			set -euo pipefail
			php -S 127.0.0.1:8081 -t "$PWD" "$PWD/.github/ci-router.php" > /tmp/egw-phpunit-http.log 2>&1 &
			server_pid=$!
			trap "kill $server_pid 2>/dev/null || true" EXIT
			for i in $(seq 1 20); do
				php -r "\$fp = @fsockopen(\"127.0.0.1\", 8081, \$errno, \$errstr, 0.2); exit(\$fp ? 0 : 1);" && break
				sleep 1
			done

			rc=0
			php vendor/bin/phpunit --configuration "$PHPUNIT_CONFIG" "$@" || rc=$?
			noise="(POST /egroupware/push|:[0-9]+ (Accepted|Closing)$)"
			echo "=== php built-in server log: fatal errors ==="
			grep -nE "Fatal error|Uncaught|Segmentation|Allowed memory size|Parse error|core dumped" \
				/tmp/egw-phpunit-http.log | tail -n 60 || true
			echo "=== php built-in server log: 5xx with preceding context ==="
			grep -E -B 40 "\[5[0-9][0-9]\]: " /tmp/egw-phpunit-http.log | grep -vE "$noise" | tail -n 400 || true
			echo "=== php built-in server log (last 300 lines, push polling filtered) ==="
			grep -vE "$noise" /tmp/egw-phpunit-http.log | tail -n 300 || true
			exit $rc
		' phpunit "$@"
}

step_all() { # [phpunit argument...]
	step_up; step_setup; step_phpunit "$@"
}

instance_main "$@"
