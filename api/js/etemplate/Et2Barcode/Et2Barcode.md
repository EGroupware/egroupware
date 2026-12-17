## Examples

### Basic

Without a `codeType` the value becomes a Data Matrix, which holds any text.

```html:preview
<et2-barcode value="https://www.egroupware.org/"></et2-barcode>
```

### QR code

`codeType="qr"` makes a QR code, drawn by Shoelace's QR code. `size` is its width and height in
pixels, `errorCorrection` how much of it may be damaged and still read: `L` (7%), `M` (15%), `Q`
(25%) or `H` (30%, the default). Its colours come from `bgColor` and `barColor` only, not from the
CSS properties.

```html:preview
<et2-barcode value="https://www.egroupware.org/" codeType="qr" size="120"></et2-barcode>
<et2-barcode value="https://www.egroupware.org/" codeType="qr" size="120" errorCorrection="L" noText></et2-barcode>
```

### Linear barcodes

`codeType` picks the kind of barcode. `barWidth` is the width of the narrowest bar and `barHeight`
the height, both in pixels. Types with a check digit add it, and show it in the text below.

```html:preview
<et2-barcode value="400638133393" codeType="ean13" barWidth="2"></et2-barcode>
<br/>
<et2-barcode value="EGroupware 26" codeType="code128" barHeight="30"></et2-barcode>
```

### Data Matrix size

`moduleSize` is the size of one cell, `rectangular` makes a short text into a wide symbol.

```html:preview
<et2-barcode value="12345678" moduleSize="3"></et2-barcode>
<et2-barcode value="12345678" moduleSize="3" rectangular></et2-barcode>
```

### Colours and text

`bgColor` and `barColor` (or the `--background-color` and `--bar-color` CSS properties) change the
colours, `noText` hides the text. Keep the contrast high, or scanners can not read it.

```html:preview
<et2-barcode value="A-1234-B" codeType="code39" bgColor="#ffffe0" barColor="#003366" noText></et2-barcode>
```

### In a template

The value usually comes from the content, by the widget's id:

```xml
<et2-barcode id="asset_number" codeType="code128" barHeight="40"></et2-barcode>
```
