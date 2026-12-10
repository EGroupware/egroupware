## Examples

### Basic

The value is the number of seconds left.

```html:preview
<et2-countdown value="3725"></et2-countdown>
```

### Format

`format="l"` writes the units out, `showEmpties` keeps the leading units that are zero.

```html:preview
<et2-countdown value="125" format="l" showEmpties></et2-countdown>
```

### Precision

`precision` limits how many units are shown, eg. only days and hours while days are left.

```html:preview
<et2-countdown value="273600" precision="2"></et2-countdown>
```

### Finish and alarm

`onFinish` runs when the countdown reaches zero, `onAlarm` when the seconds left reach an `alarm`.
In a template both are code like any other event handler, eg.
`<countdown id="timer" alarm="@warn_at" onAlarm="app.myapp.warn" onFinish="app.myapp.finished(widget)"/>`.

```html:preview
<et2-countdown id="countdown-finish-example"></et2-countdown>
<et2-description id="countdown-finish-status" value="Counting down"></et2-description>
<script>
    const countdown = document.getElementById("countdown-finish-example");
    const status = document.getElementById("countdown-finish-status");
    countdown.alarm = 3;
    countdown.onAlarm = () => status.value = "Only 3 seconds left";
    countdown.onFinish = () => status.value = "Finished";
    countdown.value = 6;
</script>
```
