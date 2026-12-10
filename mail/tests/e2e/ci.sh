#!/usr/bin/env bash
#
# Mail end-to-end tests: test instance with a Stalwart mail server, provision, seed the sample emails, run Playwright
#
# The same script drives .github/workflows/mail-e2e.yml and a local run, so both do exactly the same. It adds its
# own steps to doc/docker/ci/instance.sh, whose steps (build, up, install, config, browser, logs, down) it runs too.
#
# Usage: mail/tests/e2e/ci.sh <step>... [<step with arguments> <argument>...]
#   build up install logs down  as instance.sh (a step with arguments has to be the last one); "up" also starts
#              Stalwart, "logs" adds its warnings and errors
#   stalwart   configure Stalwart (plain IMAP/submission listeners, domain, mail user) and restart it
#   users      create the EGroupware test users, one per protocol, and their mail accounts
#   seed       (re)import every mail/tests/e2e/samples/*.eml into the mail user's INBOX
#   test [arg...]  run the Playwright specs in the browser container (arguments are passed on)
#   all [arg...]   up install stalwart users seed test
#
# Environment: as instance.sh, with other defaults: COMPOSE_PROJECT_NAME egwmail, EGW_CI_OVERLAYS the browser
# and the mail overlay (doc/docker/ci/docker-compose.mail-e2e.yml), EGW_CI_SERVICES stalwart. Passed on to
# Playwright: E2E_DEPTH, E2E_GLOBAL_TIMEOUT.
#
# Passwords are generated per run and kept in the instance's state file, nothing is stored in git.
set -euo pipefail

E2E_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
export COMPOSE_PROJECT_NAME="${COMPOSE_PROJECT_NAME:-egwmail}"
# also when set but empty, as .github/actions/egw-instance leaves them for a job that names no overlays
export EGW_CI_OVERLAYS="${EGW_CI_OVERLAYS:-doc/docker/ci/docker-compose.browser.yml doc/docker/ci/docker-compose.mail-e2e.yml}"
export EGW_CI_SERVICES="${EGW_CI_SERVICES:-stalwart}"
# before sourcing: instance.sh prints its own usage when called without a step
if [ $# -eq 0 ]; then sed -n '3,22p' "$E2E_DIR/ci.sh"; exit 1; fi
. "$E2E_DIR/../../../doc/docker/ci/instance.sh"
INSTANCE_ARG_STEPS+=(test all)

# Stalwart's admin, the EGroupware test users' and the mailbox's password: the compose file needs the first for
# every command, so they are made up here, not in a step
e2e_passwords() {
	local name
	for name in STALWART_ADMIN_PASSWORD E2E_PASSWORD E2E_MAIL_PASSWORD; do
		[ -n "${!name:-}" ] || printf -v "$name" '%s' "$(genpw)"
		# also after "down" earlier in the same call removed the state file, the containers started since use them
		grep -q "^$name=" "$STATE" 2>/dev/null || save "$name" "${!name}"
	done
}
e2e_passwords
# the Stalwart mailbox both test users read, and the two EGroupware users (one per protocol)
export E2E_MAIL_USER="${E2E_MAIL_USER:-e2email@example.org}"
export E2E_USER_PREFIX="${E2E_USER_PREFIX:-e2e}"

# JMAP call against Stalwart as its admin, from inside the egroupware container
stalwart_admin() { # json-request
	"${COMPOSE[@]}" exec -T egroupware curl -sS --fail-with-body -m 30 -u "admin:$STALWART_ADMIN_PASSWORD" \
		-H 'Content-Type: application/json' http://stalwart:8080/jmap/ --data-binary "$1"
	echo
}
step_stalwart() {
	e2e_passwords
	wait_for "Stalwart" 60 "${COMPOSE[@]}" exec -T egroupware curl -sf -m 5 -o /dev/null -u "admin:$STALWART_ADMIN_PASSWORD" http://stalwart:8080/jmap/session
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

step_test() { # [playwright argument...]
	EGW_CI_BROWSER_ENV="$EGW_CI_BROWSER_ENV E2E_USER_PREFIX E2E_PASSWORD E2E_MAIL_USER E2E_MAIL_PASSWORD E2E_DEPTH E2E_GLOBAL_TIMEOUT"
	step_browser npx playwright test -c mail/tests/e2e/playwright.config.ts "$@"
}

# Stalwart only logs warnings and errors (see step_stalwart): all of them from the whole run, but the one about
# having no TLS certificate, which comes every 30 seconds
instance_logs_extra() {
	echo "::group::Stalwart warnings and errors of the whole run"
	"${COMPOSE[@]}" logs --no-color stalwart 2>/dev/null | grep -v -e 'STALWART_RECOVERY_ADMIN' -e 'tls.no-certificates-available' || echo "none"
	echo "::endgroup::"
}

step_all() { # [playwright argument...]
	step_up; step_install; step_stalwart; step_users; step_seed; step_test "$@"
}

instance_main "$@"
