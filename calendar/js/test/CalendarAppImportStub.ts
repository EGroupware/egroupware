/**
 * Globals that have to exist BEFORE calendar/js/app.ts (and the api/ import chain it pulls in) is
 * evaluated - import this module ahead of "../app", ESM evaluates imports in declaration order.
 *
 * Mirrors mail/js/test/MailAppImportStub.ts - the requirements are not calendar-specific, they
 * come from egw.js's bootstrap and the etemplate2/Et2* import chain every app.ts pulls in:
 * - `app.classes`: app.ts registers itself with `app.classes.calendar = CalendarApp` at module scope.
 * - `framework`: without one, egw.js's bootstrap appends "cd=yes" to window.location.search to go
 *   get a framework, reloading the page out from under the test runner. setSidebox() gets called
 *   during that same bootstrap.
 * - `egw.prefsOnly`: the switch egw_core.ts wants to see to build the REAL egw object around the
 *   test runner's own stub (which it keeps, merged in) instead of leaving the stub as-is - without
 *   it there is no egw.extend() for the api/ modules to register themselves on.
 * - `egw.registerJSONPlugin`: called at etemplate2.ts module scope.
 * - `egw.user`: the calendar views ask for the current user's account id as soon as they get an
 *   owner, eg. when a test sets one.
 */
const globals : any = window;

globals.app = globals.app || {classes: {}};
globals.app.classes = globals.app.classes || {};
globals.framework = globals.framework || {setSidebox: () => {}};

if(globals.egw)
{
	globals.egw.prefsOnly = true;
	globals.egw.registerJSONPlugin = globals.egw.registerJSONPlugin ?? (() => {});
	globals.egw.user = globals.egw.user ?? ((_field : string) => _field === 'account_id' ? 1 : null);
}

export {};
