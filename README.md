# Film Negative Inverter

Turn scans of film negatives into positives, right in your browser:
**https://qblax21.github.io/Film-Negative-Inverter/**

Nothing is uploaded. All processing happens on your device.

## How to use

1. **Open scans**: one frame or a whole roll. JPEG, PNG, or TIFF (8 or 16-bit; uncompressed, LZW, Deflate or PackBits).
2. **Crop** to the picture, so the film border and sprocket holes don't throw off the colour analysis.
3. **Pick film base** (optional, best colour): click the clear orange border between frames.
4. **Pick grey** (optional): click something that should be neutral.
5. Adjust Exposure, Contrast, and the other sliders. Hold **Original** (or `\`) to compare with the scan.
6. **Copy to all** applies your settings to the whole roll. Tick **Lock colour analysis** so every frame uses the same colour analysis.
7. **Export** or **Export all**, as JPEG, PNG, or 16-bit TIFF at full resolution.

Shortcuts: ← → change frames · R rotates · C crops · Esc cancels a tool · double-click a slider to reset it.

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
- `tools/synthetic-test.js`: accuracy test (`node tools/synthetic-test.js`)
- `tools/make-test-negative.js`: makes a simulated negative scan for testing
