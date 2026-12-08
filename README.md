# Film Negative Inverter

Turn scans of film negatives into positives, right in your browser:
**https://qblax21.github.io/Film-Negative-Inverter/**

Nothing is uploaded. All processing happens on your device.

## How to use

Open your scans (**+**, or the box icon for PhotoVault), then **Export → Save all**. Everything else is automatic:

- **Film type**: colour negative, B&W negative or slide, worked out from the scan.
- **Crop**: the picture is found inside the scan, and the film border, sprocket holes and holder are cut off.
- **Whole strips**: a photo of 35 mm strips on a light box (or a scan of a strip) is split into its frames. The sprocket holes give each strip's position, angle and scale, so every whole frame is found even when it is dark at the edges. Frames cut off by the edge of the photo are left out.
- **Orange mask**: the film base is found in the border between frames and removes the mask exactly.
- **Whole roll**: frames of the same film share their film base and dye contrasts, so colour stays consistent across the roll. Frames scanned without a border borrow the base from the others.
- **White balance**: found from the parts of the picture that are nearly grey.
- **Exposure**: dark frames are brightened, and highlights roll off softly instead of clipping.

Open a whole roll at once and include some film border in the scans for the most accurate colour. JPEG, PNG and TIFF (8 or 16-bit; uncompressed, LZW, Deflate or PackBits) are supported. Export is JPEG, PNG or 16-bit TIFF at full resolution.

The screen works like a phone photo editor: the picture on top, a strip of all your pictures (or swipe left and right), and tool tabs at the bottom (**Auto, Crop, Light, Colour, Film, Export**). Tap a tab to open its tools and tap it again to hide them. On a wide screen the tools stay open on the right.

Everything can be overridden, and the Auto tab has an **auto** link for each item to go back. In **Crop**, drag the corners or edges, or drag inside the box to move it. You can also lock the shape (3:2, 5:4, 1:1), rotate or mirror. **Auto crop** (or a double-tap) goes back to the automatic crop. If the automatic crop got it wrong, tap **Draw box** and drag a rough box around the right frame (anywhere, even over the old box): auto crop runs again inside your box. **Pick film base** (Film tab) and **Pick something grey** (Colour tab) are there too. The sliders adjust on top of the automatic result. **Copy to all** copies them to every picture, and **Reset picture** goes back to fully automatic. Hold the compare button (or `\`) to see the scan.

**PhotoVault**: the box icon opens negatives straight from PhotoVault (the home photo backup, over Tailscale), and **Export → To vault** saves the positives back into the chosen person's photos. Enter your own vault address at the bottom of the picker; none is built in.

Under tungsten light, colour film renders scenes warm. When the film base is known, the app keeps that look, as film does; use Temperature or **Pick grey** to neutralise it.

Shortcuts: ← → change pictures · R rotates · C crops · Esc closes a tool · double-click (or double-tap) a slider to reset it.

## How the inversion works

The app works in optical density, the way film itself does, rather than just flipping the colours:

- Each pixel is converted from scanned brightness to density per channel (`D = −log10 T`).
- Each dye layer in colour film has its own contrast. Changes in light and shade are neutral, so the app compares how red and blue density change against green density across the picture's detail. The ratio between them gives each layer's contrast, and the three layers are equalised. This removes colour casts that shift between shadows and highlights.
- The orange mask is a constant density in each channel. It is removed either from the film base you picked or from the deepest shadows.
- The result is turned back into scene light with one shared contrast, then given an optional gentle print-like curve.

On a simulated colour negative (orange mask, three different dye contrasts), it measures the dye contrasts within 0.3% from a 16-bit TIFF. With the film base picked, grey patches come out neutral to ±1/255. For the best results, scan to 16-bit TIFF. JPEG scans work, but compression costs some colour accuracy.

**Linear (RAW) scan**: tick this if your scanner saved linear data (for example VueScan "raw" TIFFs). Leave it off for normal scans and camera JPEGs.

## Development

Plain HTML/CSS/JS, no build step. Serve the folder with any static server, e.g. `py -m http.server`.

- `js/pipeline.js`: the inversion maths
- `js/tiff.js`: TIFF decoder and 16-bit TIFF writer
- `js/app.js`: the interface
- `tools/synthetic-test.js`: inversion accuracy test (`node tools/synthetic-test.js`)
- `tools/auto-test.js`: tests the fully automatic pipeline on varied simulated scans: border/no border, tungsten, dim, B&W, slide, and a shared roll
- `tools/make-test-negative.js`, `tools/make-test-roll.js`, `tools/make-test-strips.js`: make simulated film scans for testing (strips: a phone photo of strips on a light box, tilted, with a finger in the way)
