## Opening the dialog

`et2-placeholder-snippet` inserts a contact's address. It is used like
[et2-placeholder-select](/components/et2-placeholder-select):

```js
const selector = loadWebComponent("et2-placeholder-snippet", {}, this.et2);
selector.addEventListener("et2-insert", (event) => this.insert_text(event.detail.text));
selector.show();
```

:::warning
There is no live example: the addresses are merged on the server, which this documentation
site does not have.
:::

`event.detail.text` is the merged address, not its placeholders. The event does not bubble, so
listen on the element itself.

## Choosing the address

The user picks a contact first. The dialog then shows the address in each format: business
address, home address, and name, email and phone. The user picks the one to insert, or
double-clicks it to insert it right away.

- Blank lines are left out, so a contact without eg. a company or a phone number gets no empty
  line in its address.
- A format with no data for the contact is disabled. If the chosen format is one of them, the
  first format with data is chosen instead.
- Once the contact's addresses are merged, the chosen format gets the focus. The arrow keys move
  between the formats, and Enter inserts the chosen one. The formats are a single stop for Tab.
- The format the user chose last is remembered in the browser and chosen the next time.

## Own formats

The round + button next to the formats opens an editor for a format of the user's own: a name,
and the text with its placeholders.

- "Insert placeholder" opens [et2-placeholder-select](/components/et2-placeholder-select) beside
  the address dialog, with only addressbook's placeholders and previewing with the chosen
  contact. The placeholder the user inserts goes where the cursor is.
- The preview below the text shows the format merged with the chosen contact.
- While the editor is open, the dialog's buttons are Save and Cancel. Enter saves; Cancel and
  Escape close the editor and go back to the formats, not the dialog.

Own formats come after the built-in ones and work the same way. Their cards have an edit and a
delete button. They are kept in addressbook's preference `placeholder_snippets`, so they go
with the user to any device.
