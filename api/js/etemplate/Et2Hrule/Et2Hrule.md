## Examples

### Basic

A line between two parts of a template.

```html:preview
<et2-description value="Above"></et2-description>
<et2-hrule></et2-hrule>
<et2-description value="Below"></et2-description>
```

### Label

A `label` sits in the middle of the line, naming the part that follows.

```html:preview
<et2-hrule label="Address"></et2-hrule>
```

### Styling

The line's color, thickness and spacing are CSS custom properties.

```html:preview
<et2-hrule style="--color: var(--sl-color-primary-600); --width: 0.2em; --spacing: 1em;"></et2-hrule>
```
