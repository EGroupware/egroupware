#!/usr/bin/env bash
#
# Browser leak and error scan: test instance, seed data, scan in a real browser, report
#
# The same script drives .github/workflows/weekly-scan.yml and a local run, so both do exactly the same. It adds
# its own steps to doc/docker/ci/instance.sh, whose steps (up, install, user, config, browser, logs, down) it runs too.
#
# Usage: api/tests/scan/ci.sh <step>... [<step with arguments> <argument>...]
#   build up install logs down  as instance.sh (a step with arguments has to be the last one)
#   users                  create the test user $SCAN_USER (default "scan") with every installed app but admin
#   seed                   rows for every app's list and the scan's preferences, as the test user (seed.php)
#   scan <browser> [arg...]  run the scan in the browser container (run.mts, arguments passed on, eg. --apps
#                          addressbook), then judge it with the PHP errors of the same time (report.mts); exits 1 if
#                          the report has new failures or errors. Results in $SCAN_OUT (default test-results/scan):
#                          <browser>.json, <browser>.md (also appended to $GITHUB_STEP_SUMMARY), <browser>-php.log
#   all [browser...]       build up install users seed, then scan each browser (default: firefox chromium)
#
# Environment: as instance.sh, with other defaults: COMPOSE_PROJECT_NAME egwscan, EGW_CI_OVERLAYS the browser
# overlay. Passed on to the scan: SCAN_APPS, SCAN_SCENARIOS, SCAN_SWITCH_TO (see run.mts), SCAN_SEED_ROWS (seed.php).
set -euo pipefail

SCAN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-egwscan}"
export EGW_CI_OVERLAYS="${EGW_CI_OVERLAYS:-doc/docker/ci/docker-compose.browser.yml}"
# before sourcing: instance.sh prints its own usage when called without a step
if [ $# -eq 0 ]; then sed -n '3,20p' "$SCAN_DIR/ci.sh"; exit 1; fi
. "$SCAN_DIR/../../../doc/docker/ci/instance.sh"
INSTANCE_ARG_STEPS+=(scan all)
SCAN_USER="${SCAN_USER:-scan}"
SCAN_OUT="${SCAN_OUT:-test-results/scan}"

step_users() {
	step_user "$SCAN_USER" default
}

step_seed() {
	"${COMPOSE[@]}" exec -T -w "$EGW_SRC_DIR" -e EGW_CI_USER="$SCAN_USER" -e EGW_CI_PASSWORD -e SCAN_SEED_ROWS \
		egroupware php api/tests/scan/seed.php
}

# the instance's on-shutdown.log (beside its files directory, only there once PHP logged into it), empty without one
shutdown_log() {
	"${COMPOSE[@]}" exec -T egroupware sh -c 'cat /var/lib/egroupware/*/on-shutdown.log 2>/dev/null' || true
}

step_scan() { # browser [run.mts argument...]
	[ $# -gt 0 ] || { echo "::error::scan needs a browser: firefox or chromium" >&2; exit 1; }
	local browser="$1" status=0 since commit shutdown_size; shift
	mkdir -p "$EGW_CI_ROOT/$SCAN_OUT"
	since="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
	commit="$(git -C "$EGW_CI_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"
	[ -z "$(git -C "$EGW_CI_ROOT" status --porcelain --untracked-files=no 2>/dev/null)" ] || commit="$commit (with local changes)"
	export SCAN_COMMIT="$commit" EGW_CI_USER="$SCAN_USER"
	shutdown_size="$(shutdown_log | wc -c)"
	EGW_CI_BROWSER_ENV="$EGW_CI_BROWSER_ENV SCAN_COMMIT SCAN_APPS SCAN_SCENARIOS SCAN_SWITCH_TO"
	step_browser node --no-warnings api/tests/scan/run.mts "$browser" --out "$SCAN_OUT" "$@" || status=$?
	# PHP errors are in the egroupware container's log: what it logged during the scan, for the report ...
	"${COMPOSE[@]}" logs --no-color --no-log-prefix --timestamps --since "$since" egroupware \
		> "$EGW_CI_ROOT/$SCAN_OUT/$browser-php.log" 2>&1 || true
	# ... and in on-shutdown.log, for what PHP logs once the response is sent: what the scan added to it
	shutdown_log | tail -c "+$((shutdown_size + 1))" > "$EGW_CI_ROOT/$SCAN_OUT/$browser-shutdown.log" || true
	if [ -f "$EGW_CI_ROOT/$SCAN_OUT/$browser.raw.json" ]; then
		step_browser node --no-warnings api/tests/scan/report.mts "$SCAN_OUT/$browser.raw.json" \
			--php-log "$SCAN_OUT/$browser-php.log" --shutdown-log "$SCAN_OUT/$browser-shutdown.log" || status=$?
		if [ -n "${GITHUB_STEP_SUMMARY:-}" ]; then cat "$EGW_CI_ROOT/$SCAN_OUT/$browser.md" >> "$GITHUB_STEP_SUMMARY"; fi
	else
		echo "::error::the $browser scan wrote no results"
		status=1
	fi
	return "$status"
}

step_all() { # [browser...]
	[ $# -gt 0 ] || set -- firefox chromium
	local status=0 browser
	step_build; step_up; step_install; step_users; step_seed
	for browser in "$@"; do step_scan "$browser" || status=1; done
	return "$status"
}

instance_main "$@"
