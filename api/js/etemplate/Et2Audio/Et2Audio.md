## Examples

### Basic

`src` is the audio to play, the browser's own controls play it.

```html:preview
<et2-audio src="https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3"></et2-audio>
```

### Autohide

`autohide` shows only a play button, and the whole control bar while hovering.

```html:preview
<et2-audio autohide src="https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3"></et2-audio>
```

### From code

play(), pause(), currentTime() and seek() control the playback.

```html:preview
<et2-audio id="audio-code-example" noControls src="https://interactive-examples.mdn.mozilla.net/media/cc0-audio/t-rex-roar.mp3"></et2-audio>
<button id="audio-code-play" type="button">Play from the start</button>
<script>
    const audio = document.getElementById("audio-code-example");
    document.getElementById("audio-code-play").addEventListener("click", () =>
    {
        audio.seek(0);
        audio.play();
    });
</script>
```
