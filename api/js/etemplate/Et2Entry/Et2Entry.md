Shows one field of an entry, usually of another entry than the one being edited: eg. the email of the
contact an InfoLog entry links to, or the full name of who last modified it.

Templates use one of the tags below, the server serves each with an `et2-` prefix. They differ only in
which application the server reads the entry from:

| Tag                | Entry                                                                 |
|--------------------|-----------------------------------------------------------------------|
| `contact-value`    | a contact, by its id or `addressbook:<id>`                            |
| `contact-account`  | the contact of an account, by its account id                          |
| `contact-template` | as `contact-account`, but shows a whole template chosen by the field  |
| `infolog-value`    | an InfoLog entry                                                      |
| `tracker-value`    | a tracker ticket                                                      |
| `records-value`    | a record                                                              |
| `entry`            | only on the client, with an entry already in the content as `~<id>`   |

## How it works

The server reads the entry named by the content of `value`, or else of `id`, and puts it into the
content as `~<id>`, so it does not overwrite the widget that edits `id`. It also tells which widget
shows the field, as a modification of `~<id>[<field>]`: a contact's birthday is shown as a date, its
owner as an account, its categories as categories, anything else as a label. The element creates
that widget, readonly, as its child.

`field` may also name a custom field, `#<name>`, or a field of an entry a custom field links to,
eg. `#tracker/#gender`; the server resolves them like the merge placeholders.

## Examples

### A field of a linked contact

```xml
<contact-value id="info_contact_email" value="info_contact" field="email" label="Email:"/>
```

### Compare

With `compare` an "X" is shown if the field equals it, nothing otherwise:

```xml
<tracker-value id="#tracker" field="#gender" compare="Male" label="Male:"/>
```

### Alternate fields and sums

`alternate_fields` is a colon separated list of fields of the current content. The first non-empty
one is shown. With `field="sum"` they are added up instead, a field prefixed with `-` is subtracted,
and the sum is shown with `precision` decimals (default 2) and the user's decimal separator:

```xml
<infolog-value id="info_id" alternate_fields="#chrgs1:#chrgs2" label="First non-empty:"/>
<infolog-value id="info_id" field="sum" alternate_fields="#chrgs1:-#chrgs2" precision="1" label="Difference:"/>
```

### Modify the value

`regex` and `regex_replace` modify the value on the server, with PHP's `preg_replace()`:

```xml
<infolog-value id="date" value="info_id" field="#date" regex="/(\d{4})-(\d{2})-(\d{2})/" regex_replace="\3.\2.\1"/>
```

### A template chosen by a field

`contact-template` shows a template, the `label` is its name with a `%s` for the field:

```xml
<contact-template id="town" value="info_modifier" field="adr_one_locality" label="infolog.town.%s"/>
```

### Legacy options

The legacy `options="field,compare,alternate_fields"` still works, the server converts it to these
attributes.

### Label

A `%s` in the label places the field inside it: `label="Due in %s days"`.
