## Opening the dialog

`et2-placeholder-select` shows nothing itself. Create it with your template as parent, so the
dialog uses your application's translations, listen for `et2-insert`, then call `show()`:

```js
const selector = loadWebComponent("et2-placeholder-select", {}, this.et2);
selector.addEventListener("et2-insert", (event) => this.insert_text(event.detail.text));
selector.show();
```

:::warning
There is no live example: the placeholders and the preview come from the server, which this
documentation site does not have.
:::

`event.detail.text` is the text to insert: the placeholder, eg. `{{n_fn}}`, or the placeholder
merged with an entry. The event does not bubble, so listen on the element itself. The element
does not have to be in the document.

## Fewer placeholders

### Some applications

`apps` limits the dialog to the placeholders of some applications, comma-separated in the
attribute. The current user's placeholders are `user`, the general ones (dates, links and so on)
`general`:

```js
const selector = loadWebComponent("et2-placeholder-select", {apps: "addressbook,user"}, this.et2);
```

### Only the placeholder

`no-merged-text` leaves out the "Insert merged text" button, for a caller that wants the
placeholder itself, eg. to keep it in a template of its own:

```js
const selector = loadWebComponent("et2-placeholder-select", {"no-merged-text": true}, this.et2);
selector.addEventListener("et2-insert", (event) => this.add_to_template(event.detail.text));
```

## Previewing with an entry

`preview-entry` chooses the entry the dialog previews with, while the placeholders of its
application are shown:

```js
selector.previewEntry = {app: "addressbook", id: "5"};
```

## The dialog

- The placeholders are a tree of application (with its icon), group and placeholder. A closed
  group gets its placeholders when it is opened, so a long list stays quick. The search above it
  filters the tree once the user stops typing, showing a spinner until it's done: every word has
  to be in the placeholder, its label or its groups.
- The chosen placeholder can be edited. Below it the dialog says where it comes from, "Custom"
  once it was changed, or "Empty".
- The ? button in the placeholder rewrites it with a command, eg. `{{NELF role}}`, or, for date
  and number fields, with a format, eg. `{{info_startdate:d.m.Y}}` or `{{total:2,.}}`. It also
  links to the full instructions for placeholders.
- Picking an entry shows the placeholder merged with it, and "Insert merged text" inserts that.
- The dialog stays open after inserting, so several placeholders can be inserted in a row.

The placeholders are loaded once, from
`EGroupware\Api\Etemplate\Widget\Placeholder::ajax_get_placeholders`, and kept for every later
dialog. Placeholders of date and number fields carry a `type` of `date` or `number`, which
decides the formats the ? button offers.
