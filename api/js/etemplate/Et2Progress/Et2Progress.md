## Examples

### Basic

The value is a percentage; the tooltip shows it.

```html:preview
<et2-progress value="40"></et2-progress>
```

### In a list

The typical use is a completion column of a list, eg. `value="$row_cont[info_percent]"` in a row
template. A trailing "%" in the value is ignored.

```html:preview
<et2-progress value="75%" style="width: 6em"></et2-progress>
```

### Label

Without a visible text of its own, the `label` becomes the tooltip, eg. for a mail quota.

```html:preview
<et2-progress value="25" label="1 GB of 4 GB used"></et2-progress>
```

### Link

With an `href` the bar opens the link on click.

```html:preview
<et2-progress value="60" href="https://www.egroupware.org/" extraLinkTarget="_blank"></et2-progress>
```

### Height

`--height` sets the bar's height.

```html:preview
<et2-progress value="30" style="--height: 1.5em"></et2-progress>
```
