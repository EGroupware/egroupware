import {assert, fixture, html} from "@open-wc/testing";
import * as sinon from "sinon";
import '../EgwFrameworkMessage';
import {EgwFrameworkMessage} from '../EgwFrameworkMessage';

/**
 * These cover the type / auto-close-duration contract of <egw-message>.
 *
 * The element has to resolve an empty type itself: egw.message()'s _type defaults to "",
 * and its no-framework fallback path passes that straight through.  An empty type is not
 * one of the declared values, so render() would skip the 5s success default and emit an
 * sl-alert with no duration at all - a toast that never auto-closes.
 */
describe('EgwFrameworkMessage type & duration', () =>
{
	const alertOf = (el : EgwFrameworkMessage) => el.shadowRoot.querySelector('sl-alert');

	it('resolves an empty type to success, and auto-closes after 5s', async() =>
	{
		const el : EgwFrameworkMessage = await fixture(html`
            <egw-message .message=${"InfoLog entry saved"} .type=${""}></egw-message>`);

		assert.equal(el.type, 'success', 'empty type resolved to success');
		assert.equal(alertOf(el).getAttribute('duration'), '5000', 'gets the success auto-close');
	});

	it('resolves an empty type on a failure message to error, which does NOT auto-close', async() =>
	{
		const el : EgwFrameworkMessage = await fixture(html`
            <egw-message .message=${"Error: could not save"} .type=${""}></egw-message>`);

		assert.equal(el.type, 'error');
		assert.isFalse(alertOf(el).hasAttribute('duration'), 'errors wait for the user');
	});

	it('leaves an explicitly given type alone', async() =>
	{
		const el : EgwFrameworkMessage = await fixture(html`
            <egw-message .message=${"Something to look at"} .type=${"warning"}></egw-message>`);

		assert.equal(el.type, 'warning', 'not re-sniffed as success');
		assert.isFalse(alertOf(el).hasAttribute('duration'), 'warnings wait for the user');
	});

	it('keeps an explicit duration on a success message', async() =>
	{
		const el : EgwFrameworkMessage = await fixture(html`
            <egw-message .message=${"Saved"} .type=${"success"} .duration=${30}></egw-message>`);

		assert.equal(alertOf(el).getAttribute('duration'), '30');
	});

	it('detectType() only treats error-ish text as an error', () =>
	{
		assert.equal(EgwFrameworkMessage.detectType('InfoLog entry saved'), 'success');
		assert.equal(EgwFrameworkMessage.detectType('Permission denied!'), 'success');
		assert.equal(EgwFrameworkMessage.detectType('An error occurred'), 'error');
		assert.equal(EgwFrameworkMessage.detectType(''), 'success');
		assert.equal(EgwFrameworkMessage.detectType(undefined), 'success');
	});

	describe('restartAutoHide()', () =>
	{
		// sl-alert is not upgraded in this environment, so drive the delegation through a
		// stand-in for the inner alert rather than Shoelace's own (private) method
		const withFakeAlert = (el : EgwFrameworkMessage, fake : any) =>
			Object.defineProperty(el, 'alert', {get: () => fake, configurable: true});

		it('re-arms the underlying sl-alert', async() =>
		{
			const el : EgwFrameworkMessage = await fixture(html`
                <egw-message .message=${"Saved"} .type=${"success"}></egw-message>`);
			const restartAutoHide = sinon.stub();
			withFakeAlert(el, {restartAutoHide});

			el.restartAutoHide();

			assert.isTrue(restartAutoHide.calledOnce);
		});

		it('does nothing rather than throwing when the alert cannot be re-armed', async() =>
		{
			const el : EgwFrameworkMessage = await fixture(html`
                <egw-message .message=${"Saved"} .type=${"success"}></egw-message>`);

			withFakeAlert(el, undefined);
			assert.doesNotThrow(() => el.restartAutoHide(), 'no alert at all');

			// eg. a Shoelace release that renames it
			withFakeAlert(el, {});
			assert.doesNotThrow(() => el.restartAutoHide(), 'alert without the method');
		});
	});
});

/**
 * Messages arrive with HTML entities (translations stored as character references, server text
 * passed through htmlspecialchars()), which are decoded to plain text before rendering.
 */
describe('EgwFrameworkMessage entity decoding', () =>
{
	it('decodes character references and the common named entities', () =>
	{
		assert.equal(EgwFrameworkMessage.decodeEntities('Ti&#7871;ng Vi&#x1EC7;t'), 'Tiếng Việt');
		assert.equal(EgwFrameworkMessage.decodeEntities('&lt;b&gt; &amp; &quot;x&quot; &apos;y&apos; a&nbsp;b'),
			'<b> & "x" \'y\' a b');
		assert.equal(EgwFrameworkMessage.decodeEntities('&#x1F600;'), '\u{1F600}');
	});

	it('leaves other text as it is', () =>
	{
		for(const s of ['R&D', 'a & b', '&unknown;', '&Amp;', '<a href="x">y</a>', ''])
		{
			assert.equal(EgwFrameworkMessage.decodeEntities(s), s);
		}
	});

	it('replaces invalid code points with U+FFFD', () =>
	{
		assert.equal(EgwFrameworkMessage.decodeEntities('&#0;&#xD800;&#1114112;'), '���');
	});

	it('shows markup in the message as text, decoded entities included', async() =>
	{
		const el : EgwFrameworkMessage = await fixture(html`
            <egw-message .message=${'Saved &lt;img src=x&gt; <b>x</b> &amp; more'} .type=${"info"}></egw-message>`);
		const alert = el.shadowRoot.querySelector('sl-alert');

		assert.equal(el.message, 'Saved <img src=x> <b>x</b> & more');
		assert.isNull(alert.querySelector('img'));
		assert.isNull(alert.querySelector('b'));
		assert.include(alert.textContent, 'Saved <img src=x> <b>x</b> & more');
	});
});

/**
 * Only an anchor in the message whose href is http:, https:, mailto: or relative (resolving to the
 * page's own scheme) is rendered as a link; any other anchor is shown as plain text.
 *
 * Setup: isAllowedHref() is checked directly for a list of hrefs, then messages containing an
 * anchor - plain and entity-encoded, as a value echoed into a translated message arrives - are
 * rendered and the alert's content inspected.
 * Pass: allowed hrefs give exactly one <a> with that href, refused ones give no <a> at all and the
 * anchor markup appears as text.
 */
describe('EgwFrameworkMessage links', () =>
{
	const alertOf = (el : EgwFrameworkMessage) => el.shadowRoot.querySelector('sl-alert');

	it('isAllowedHref() allows http:, https:, mailto: and relative hrefs', () =>
	{
		for(const href of [
			'https://www.egroupware.org/',
			'http://example.org/path?x=1',
			'HTTPS://example.org',
			'mailto:info@example.org',
			'index.php?menuaction=addressbook.addressbook_ui.index',
			'/egroupware/index.php',
			'../somewhere',
			'#anchor',
			'//example.org/path',	// protocol-relative: the page's own scheme
		])
		{
			assert.isTrue(EgwFrameworkMessage.isAllowedHref(href), href);
		}
	});

	it('isAllowedHref() refuses every other scheme, however it is written', () =>
	{
		for(const href of [
			'javascript:alert(1)',
			'JavaScript:alert(1)',
			' javascript:alert(1)',
			'\tjava\nscript:alert(1)',
			'\u0001javascript:alert(1)',
			'vbscript:msgbox(1)',
			'data:text/html,<b>x</b>',
			'blob:https://example.org/1234',
			'file:///etc/passwd',
			'ftp://example.org/file',
			'about:blank',
			'tel:+49123',
		])
		{
			assert.isFalse(EgwFrameworkMessage.isAllowedHref(href), JSON.stringify(href));
		}
	});

	it('renders an allowed anchor as a link', async() =>
	{
		for(const href of ['https://www.egroupware.org/', 'mailto:info@example.org', 'index.php?menuaction=x.y.z'])
		{
			const el : EgwFrameworkMessage = await fixture(html`
                <egw-message .message=${`See <a href="${href}">here</a> for more`} .type=${"info"}></egw-message>`);
			const links = alertOf(el).querySelectorAll('a');

			assert.equal(links.length, 1, href);
			assert.equal(links[0].getAttribute('href'), href);
			assert.equal(links[0].textContent, 'here');
		}
	});

	it('shows an anchor with any other scheme as text, entity-encoded or not', async() =>
	{
		for(const message of [
			'Renamed &lt;a href=&quot;javascript:alert(1)&quot;&gt;x.txt&lt;/a&gt; to y.txt',
			'Renamed &lt;a href=&quot;javascript&#58;alert(1)&quot;&gt;x.txt&lt;/a&gt; to y.txt',
			'Renamed <a href="data:text/html,x">x.txt</a> to y.txt',
			'Renamed <a href=" JaVaScRiPt:alert(1)">x.txt</a> to y.txt',
		])
		{
			const el : EgwFrameworkMessage = await fixture(html`
                <egw-message .message=${message} .type=${"info"}></egw-message>`);
			const alert = alertOf(el);

			// a count, not the node: chai hangs describing a DOM node in a failure message
			assert.equal(alert.querySelectorAll('a').length, 0, message);
			assert.include(alert.textContent, '>x.txt</a> to y.txt', message);
		}
	});
});
