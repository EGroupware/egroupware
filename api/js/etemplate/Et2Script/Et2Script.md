`Et2Script` runs JavaScript once: the script in its text content, and the file named by
`src`. It is meant for customisations, for example a customer's version of an edit
template, not for regular EGroupware code.

## Examples

### Register a function

A real HTML `<script>` element would break the Content-Security-Policy, so the code runs through
`new Function()` with `window` as `this`. Anything meant to be global must be assigned to
`window`:

```xml
<et2-script>
	window.my_customisation = function(event, widget)
	{
		widget.egw().message("Changed");
	};
</et2-script>
```

A plain `function my_customisation() {...}` stays local to the script.

### React to the template being loaded

The text runs while the template is being built, before the widgets after it exist. The
script gets this element as `widget`; its template's `load` event fires once every widget,
in every tab, exists:

```xml
<et2-script>
	const et2 = widget.getInstanceManager();
	et2.DOMContainer.addEventListener("load", (event) => {
		// A nested template's load event bubbles up here too
		if(event.detail !== et2) return;
		const contact = et2.widgetContainer.getWidgetById("info_contact");
		if(contact) contact.readonly = true;
	});
</et2-script>
```

### React to a tab being shown

Every tab is built before the `load` event, whether it is shown or not. To do something when
the user opens a tab, listen for the tabbox's `sl-tab-show` event; its `detail.name` is the
tab's id:

```xml
<et2-script>
	const et2 = widget.getInstanceManager();
	et2.DOMContainer.addEventListener("load", (event) => {
		if(event.detail !== et2) return;
		et2.widgetContainer.getWidgetById("tabs")?.addEventListener("sl-tab-show", (event) => {
			if(event.detail.name === "history") {
				widget.egw().message("Showing the history");
			}
		});
	});
</et2-script>
```

### Load a file from the VFS

Customisations usually keep their code in a file in the VFS, so it can be changed without
touching the template. `src` loads and runs it:

```xml
<et2-script src="/webdav.php/etemplates/infolog/js/custom.js"/>
```

The file runs once the template has loaded, so it doesn't need a `load` listener: every
widget already exists. Like the text, it gets the `et2-script` as `widget`:

```js
// custom.js
const contact = widget.getInstanceManager().widgetContainer.getWidgetById("info_contact");
if(contact) contact.readonly = true;
```

A path starting with `/` is relative to the EGroupware root; any other path is relative to
the template.

## Notes

- The script runs once per element: the text while the template is being built, the `src`
  file once the template has loaded.
- Only a template runs it. An `et2-script` that reaches the page as HTML, for example
  through `innerHTML` or an HTML field, never runs, so injected HTML can't use it to run code.
- `src` only runs files from EGroupware's own server; a redirect to another server fails.
- The text is XML inside a `.xet` file: write `&amp;&amp;` and `&lt;`, or avoid them. A
  file from `src` is plain JavaScript.
- An error in the script is logged and does not stop the template.
