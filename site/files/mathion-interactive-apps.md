# Writing interactive apps for Mathion

This file is for an AI assistant that writes an interactive app for a course in Mathion, an open-source platform for online courses. The person who gives you this file will also describe the app they want. Read the whole file before you write code.

## What an app is and where it runs

An interactive app is **one JavaScript file**. A course admin uploads it to an "interactive app" item in a lesson. Mathion then runs it in two places: on the student's page, and in the preview inside the course editor.

Mathion puts the file into a page of its own, inside a sandboxed frame. That page is this, with your file's text in place of `YOUR CODE` (the security policy is shortened here):

```html
<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; ...">
<style>html,body{margin:0;height:100%}#app-root{width:100%;height:100%}</style>
</head>
<body>
<div id="app-root"></div>
<script>YOUR CODE</script>
</body>
</html>
```

What follows from this:

- The file runs as a **classic script**, not as a module, at the end of `<body>`. `#app-root` already exists when it runs.
- The frame is sandboxed with scripts allowed and nothing else. The app has no access to Mathion, the student's account or the rest of the page. `localStorage`, `sessionStorage` and cookies are not available (using them throws an error), and neither are `alert`, `confirm`, `prompt`, pop-up windows, downloads, form submission and web workers.
- The app starts fresh every time the page opens. It cannot save anything.

## The rules

### 1. One file

Everything the app needs is inside the one `.js` file: code, styles, data, pictures (as `data:` URLs) and fonts (as `data:` URLs, or use the system font). Do not use `import` or `export`. If you use a library or framework, bundle it into a single classic script (an IIFE), for example with esbuild `--bundle --format=iife` or Vite's library mode with `formats: ['iife']`.

Keep the file small: a site accepts files up to a size it sets (20 MB unless its superuser changed it), so bundle only what the app uses.

The editor warns about a file that contains the words `import` or `export` anywhere, even in a comment or a string, so avoid them.

### 2. Mount into #app-root

The page gives the app an empty `<div id="app-root">` that already fills the frame. Put everything inside it. Do not write to `document.body` directly and do not replace `<body>`.

### 3. Fill it

Use 100% of `#app-root`'s width and height, and lay out from the size you get: with CSS flex or grid, or by reading the size and redrawing when it changes (`ResizeObserver` on `#app-root`). Never give the whole app a fixed pixel size. A canvas is sized from the box it sits in, multiplied by `devicePixelRatio` so it stays sharp. Place the canvas absolutely inside that box (as in the example below): a canvas that sets the size of its own box makes the box grow every time it is redrawn.

### 4. Design for 16:9

The frame is always 16:9. On the student's page it is never smaller than about 800 × 450 pixels and grows with the window's height. The preview in the course editor can be smaller. The app should look right at 800 × 450 and still work at 1600 × 900; in the smaller editor preview it must not break, even if it is cramped.

### 5. No network

The sandbox blocks every request: no `fetch`, no `XMLHttpRequest`, no WebSocket, no scripts, styles, fonts or pictures from other sites (no CDN). Data the app needs is written into the file. If the data is large, put it in the file in a compact form.

### 6. Background

The frame is white where the app paints nothing. If the app needs another background, paint it on `#app-root`.

## Narrow screens

Where the lesson is narrower than 800 pixels (on phones and in small windows), students do not get the app at all. They see a note asking them to open the page on a laptop or desktop computer, and the item counts as done only once they open it on a larger screen. So do not spend effort on a phone layout; spend it on 800 × 450 and up.

## A complete small example

This app shows the normal distribution's density curve with two sliders, for the mean and the standard deviation. It follows all six rules: one file, mounts into `#app-root`, fills it and redraws on resize, works at 16:9, uses no network, paints its own background.

```js
(function () {
  'use strict';
  const root = document.getElementById('app-root');

  const style = document.createElement('style');
  style.textContent = `
    #app-root { display: grid; grid-template-columns: minmax(0, 1fr) 260px; grid-template-rows: minmax(0, 1fr);
      gap: 16px; box-sizing: border-box; padding: 16px; background: #fafafa;
      font: 15px system-ui, sans-serif; color: #222; }
    #app-root .plot { position: relative; }
    #app-root canvas { position: absolute; inset: 0; width: 100%; height: 100%; }
    #app-root .side { display: flex; flex-direction: column; gap: 18px; }
    #app-root label { display: flex; flex-direction: column; gap: 6px; }
    #app-root output { font-variant-numeric: tabular-nums; }
  `;
  root.append(style);

  const plot = document.createElement('div');
  plot.className = 'plot';
  const canvas = document.createElement('canvas');
  plot.append(canvas);
  const side = document.createElement('div');
  side.className = 'side';
  root.append(plot, side);

  function slider(name, min, max, step, value) {
    const label = document.createElement('label');
    const title = document.createElement('span');
    const input = Object.assign(document.createElement('input'), { type: 'range', min, max, step, value });
    const out = document.createElement('output');
    label.append(title, input, out);
    side.append(label);
    const show = () => { title.textContent = name; out.textContent = Number(input.value).toFixed(1); };
    input.addEventListener('input', () => { show(); draw(); });
    show();
    return input;
  }
  const mean = slider('Mean μ', -3, 3, 0.1, 0);
  const sd = slider('Standard deviation σ', 0.3, 3, 0.1, 1);

  const density = (x, m, s) => Math.exp(-0.5 * ((x - m) / s) ** 2) / (s * Math.sqrt(2 * Math.PI));

  function draw() {
    const w = plot.clientWidth, h = plot.clientHeight, r = window.devicePixelRatio || 1;
    if (!w || !h) return;
    canvas.width = Math.round(w * r);
    canvas.height = Math.round(h * r);
    const g = canvas.getContext('2d');
    g.setTransform(r, 0, 0, r, 0, 0);
    g.fillStyle = '#fff';
    g.fillRect(0, 0, w, h);

    const pad = 36, xmin = -8, xmax = 8, ymax = 1.4;
    const px = (x) => pad + ((x - xmin) / (xmax - xmin)) * (w - 2 * pad);
    const py = (y) => h - pad - (y / ymax) * (h - 2 * pad);

    g.strokeStyle = '#999';
    g.beginPath(); g.moveTo(pad, py(0)); g.lineTo(w - pad, py(0)); g.stroke();
    g.fillStyle = '#555';
    g.font = '13px system-ui, sans-serif';
    g.textAlign = 'center';
    for (let x = xmin; x <= xmax; x += 2) g.fillText(String(x), px(x), py(0) + 18);

    const m = Number(mean.value), s = Number(sd.value);
    g.strokeStyle = '#3F5C77';
    g.lineWidth = 2.5;
    g.beginPath();
    for (let i = 0; i <= 400; i++) {
      const x = xmin + (i / 400) * (xmax - xmin);
      const y = py(Math.min(density(x, m, s), ymax));
      if (i === 0) g.moveTo(px(x), y); else g.lineTo(px(x), y);
    }
    g.stroke();
  }

  new ResizeObserver(draw).observe(root);
  draw();
})();
```

## How the person should describe the app

If the person's description leaves out something below that changes what you build, ask before writing the app. A good description says:

- **Who it is for and what they should learn**, for example "first-year students, to see how the sample size changes the spread of sample means".
- **What is shown**: plots, tables, numbers, text, and where each goes.
- **What the student can change**: sliders, buttons, fields, dragging points; with ranges and starting values.
- **The data**: where it comes from, and the numbers themselves if they are fixed.
- **The language** of all labels and texts, and any notation the course uses (for example `x̄` or `\bar{x}`, a comma or a point for decimals).
- **The look**, if it matters: colours, fonts, how dense.

## Checklist before you answer

Go through every line before you give the person the file:

1. It is one `.js` file, a classic script with no `import` or `export` (not even the words in comments).
2. Everything is placed inside `#app-root`; nothing is written to `document.body`.
3. The layout uses the full width and height of `#app-root` and redraws when its size changes; no fixed pixel size for the whole app.
4. It looks right at 800 × 450 and at 1600 × 900, and does not break in a smaller preview.
5. There are no requests of any kind: no `fetch`, no `XMLHttpRequest`, no WebSocket, no `EventSource`, no `sendBeacon`, no `import(`, no scripts, styles, fonts or pictures from other sites. The file contains no `http://` or `https://` text at all, not even in a label or comment, because the editor warns about any (except the standard SVG and XHTML namespace addresses).
6. It does not use `localStorage`, `sessionStorage`, cookies, `alert`, `confirm`, `prompt`, pop-ups, downloads or workers.
7. It paints its own background if it needs anything other than white.
8. Each canvas is placed absolutely inside its box, sized from that box and multiplied by `devicePixelRatio`; redrawing never changes the layout.
9. Every label and text is in the language the person asked for.
10. Tell the person to save the code as a file named with lowercase letters, digits and hyphens, ending in `.js` (for example `sample-means.js`), and to upload it in the app item's **App script** field.
