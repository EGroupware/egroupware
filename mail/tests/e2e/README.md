# Mail end-to-end tests

Every sample email in `samples/` is opened by a real browser against a real Stalwart mail server,
over **JMAP** (mostly client-side) and over **IMAP** (through EGroupware's server-side JMAP layer),
and checked the way a user sees it:

- **preview pane** and **popup**: From, To, Cc, Bcc, subject, date, body (HTML or plain text,
  inline images), every attachment with name and MIME type, *Download* returns exactly the
  expected bytes, an attached message opens and shows what it must, and **no attachment is ever
  an undecoded `winmail.dat`** (TNEF)
- **View > Source** shows the message as stored
- **Reply, Reply All, Forward inline, Forward as attachment**: compose has the expected
  recipients, subject, attachments and quoted body; the test sends it to the test mailbox and
  checks the received mail exactly like the sample (preview, popup, source)

What a reply or forward must show is derived from the sample (`derive.ts`), so the tests can go
any number of levels deep: `E2E_DEPTH=2` also replies to and forwards each of those results
(`forwardasattach > reply`, ...). Pull requests run depth 1, the nightly run depth 2.

## Add a suspect email

```bash
mail/tests/e2e/add-sample.mts ~/suspect.eml                        # samples/alternative-tnef-1att-4f1c.eml
mail/tests/e2e/add-sample.mts ~/suspect.eml tnef-calendar-invite   # samples/tnef-calendar-invite.eml
```

This **anonymises** the message into `samples/<name>.eml` and writes a draft `samples/<name>.json`
(needs Node 22.18+ and `npm ci`). Without a name, one is made up from the message's structure (body
type, TNEF, attached message, calendar, inline images, attachment count, charset, a short hash),
never from the file name or content, which can be personal. Samples are public, so every
address, name, word, URL, file name and attachment content is replaced, also inside attached
messages and winmail.dat archives; the MIME structure, charsets, encodings, HTML and CSS are kept
(details at the top of `anonymize.mts`).

The test of a new sample has to **fail**, that is why it was added. If it passes, anonymising
removed what triggers the bug: add it again (`--force`) keeping that part unchanged, with
`--keep-subject`, `--keep-body`, `--keep-attachments` or `--unchanged`, and check by hand that what
you keep holds nothing personal.

An email is only added once: each sample records a hash of the email it was made from, and adding
the same email again stops with the sample's name. `--force` replaces that sample instead.

**Review the draft**: it becomes the definition of "displayed correctly" (see the top of
`add-sample.mts` for every field). It is drafted with
[postal-mime](https://www.npmjs.com/package/postal-mime) and its own TNEF reader (`tnef.mts`), on
purpose neither the parser EGroupware uses for IMAP (Horde) nor Stalwart's for JMAP, so the
expectations do not share the bugs of what they check. `make-synthetic-samples.mts` writes the
samples made up for a case (a TNEF archive, addresses).

Something broken today? Add it anyway, with
`"knownFailures": {"imap/preview": "ticket #12345"}` (or `*/popup`, `jmap/*`,
`*/forwardasattach > reply`): it still runs, and turns red once it starts to pass, so the entry
gets removed with the fix.

## Run locally

Needs Docker, about 2 GB of images, and a JS build (`npm ci && mkdir -p chunks && npm run build && npm run css`; without the CSS build the
widgets render unstyled and layout-dependent checks are meaningless).

```bash
mail/tests/e2e/ci.sh all                     # up install stalwart users seed test
mail/tests/e2e/ci.sh seed test -g tnef       # after adding a sample: re-import, run just that one
E2E_DEPTH=2 mail/tests/e2e/ci.sh test        # as the nightly run
mail/tests/e2e/ci.sh down
```

The install makes the checkout's `header.inc.php` a symlink to the e2e install's own, so `ci.sh` refuses to
run in a checkout that has a `header.inc.php` of another install, eg. the one a development install runs from:
use a git worktree for that. The containers mount the checkout as `/var/www`, so in a git worktree everything they read has to
be inside it, not symlinked out of it: `vendor/` (`composer install`, or `cp -al` from another
checkout) and the `status` app (without it every page shows an error toast, which covers menus and
makes tests time out). `node_modules` too: the browser container gets it mounted
(`EGW_CI_NODE_MODULES`), but nginx and PHP read it through the checkout (icons, CSS), so a symlink
out of the worktree breaks every page. Add apps before `ci.sh up`: `install` disables `swoolepush`, the stack has
no push server. The stack is the test instance of `doc/docker/ci/instance.sh` with a Stalwart mail server added:
its containers are named `egwmail-*` (`COMPOSE_PROJECT_NAME`), its data is in `doc/docker/ci/run/egwmail`, and it
runs beside other test instances. PHP edits take effect on the next request, a JS change needs
`ci.sh build` (or `npm run build`).

`ci.sh` is also what `.github/workflows/mail-e2e.yml` runs. Failed runs keep a Playwright trace
per test in `test-results/mail-e2e/` (`npx playwright show-trace <trace.zip>`).
