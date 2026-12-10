# Browser image for tests and scans that drive EGroupware in a real browser (doc/docker/ci/docker-compose.browser.yml)
#
# Playwright's image brings Node and Playwright's own Chromium, Firefox and WebKit builds. Stock Firefox from
# Mozilla's apt repository is added on top: Playwright's patched Firefox opens no Marionette port, so the
# privileged memory reporter, which is what the leak scan reads in Firefox, is only reachable in the Firefox
# customers run. Ubuntu's own "firefox" package is only a wrapper around the snap, hence Mozilla's repository,
# pinned above Ubuntu's.
#
# The tag must match the "playwright" version in package-lock.json: the browsers Playwright drives are baked in
# and only work with the matching Playwright release.
FROM mcr.microsoft.com/playwright:v1.56.1-noble

RUN install -d -m 0755 /etc/apt/keyrings \
 && curl -fsSL https://packages.mozilla.org/apt/repo-signing-key.gpg -o /etc/apt/keyrings/packages.mozilla.org.asc \
 && echo "deb [signed-by=/etc/apt/keyrings/packages.mozilla.org.asc] https://packages.mozilla.org/apt mozilla main" > /etc/apt/sources.list.d/mozilla.list \
 && printf 'Package: *\nPin: origin packages.mozilla.org\nPin-Priority: 1000\n' > /etc/apt/preferences.d/mozilla \
 && apt-get update -qq && apt-get install -y -qq --no-install-recommends firefox && rm -rf /var/lib/apt/lists/*
