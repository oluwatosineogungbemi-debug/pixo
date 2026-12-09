"use strict";

const byId = id => document.getElementById(id);
// Lucide icons, ISC license. https://lucide.dev/license
const icons = {
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4m4-3 5 5 5-5m-5 5V3"/>',
  shuffle: '<path d="m18 14 4 4-4 4M18 2l4 4-4 4M2 18h2.5c6 0 5-12 12-12H22M2 6h2.5c2 0 3 1 4 3m6 6c1 2 2 3 5 3H22"/>',
  plus: '<path d="M5 12h14M12 5v14"/>',
  pencil: '<path d="m16 3 5 5M4 20l4-1L21 6l-3-3L5 16z"/>',
  pipette: '<path d="m2 22 1-4 9-9m3 3-9 9-4 1m9-13 4 4m-1-8 2-2a3 3 0 0 1 4 4l-2 2m-5-5 6 6"/>',
  x: '<path d="m18 6-12 12M6 6l12 12"/>'
};
const icon = name => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + icons[name] + '</svg>';
document.querySelectorAll("[data-icon]").forEach(node => { node.innerHTML = icon(node.dataset.icon); });

const sizes = { "1:1": [1080, 1080], "4:5": [1080, 1350], "9:16": [1080, 1920], "16:9": [1920, 1080] };
const titleStyle = globalThis.getComputedStyle?.(byId("workspace-title"));
const titleFamily = titleStyle?.fontFamily || "system-ui, sans-serif";
const titleWeight = titleStyle?.fontWeight || "400";
const defaults = { ratio: "16:9", gap: 0, radius: 0, canvasRadius: 0, background: "grain", gradient: "linear", color: "#e9e1cf", color2: "#c3d58d", canvasName: "Your Canvas", title: "", phrase2: "", photos: [], order: [], weights: {}, slots: null };
const fields = ["canvasRadius", "gap", "radius", "title", "phrase2"];
const stage = byId("stage");
const preview = byId("preview");
const tiles = byId("tiles");
const motion = matchMedia("(prefers-reduced-motion: reduce)");
const pictures = new Map();
const photoColours = new Map();
let dominantColours;
let state = structuredClone(defaults);
let db, statusTimer, frame, inputFrame, saveTimer, selected, drag;
let current = [];
let previewWidth = 0;
let importQueue = Promise.resolve();
let pendingImports = 0;
let resetting = false;
let exporting = false;

function notify(message) {
  byId("status").textContent = message;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { byId("status").textContent = ""; }, 5000);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("bento-editor", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("projects");
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error("Browser storage is blocked"));
    };
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  });
}

function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushSave, 250);
}

function flushSave() {
  if (saveTimer === undefined) return;
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!db) return;
  return writeProject(state).catch(() => notify("Browser storage is full or unavailable. Download your grid to keep a copy."));
}

const storedPhotoBytes = new WeakMap();
let usePhotoBytes = false;
let saveRevision = 0;

function putProject(project) {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("projects", "readwrite");
    transaction.objectStore("projects").put(project, "current");
    transaction.oncomplete = resolve;
    transaction.onabort = () => reject(transaction.error);
  });
}

async function writeProject(project) {
  const revision = ++saveRevision;
  const sources = project.photos.map(photo => photo.blob);
  const snapshot = structuredClone(project);
  if (!usePhotoBytes || !snapshot.photos.length) {
    try {
      await putProject(snapshot);
      return;
    } catch (error) {
      if (!snapshot.photos.length || !["UnknownError", "DataCloneError"].includes(error?.name)) throw error;
      usePhotoBytes = true;
    }
  }

  // Some WebKit storage configurations reject Blob and File values.
  const photos = snapshot.photos.map(({ id, name, blob }, index) => {
    const source = sources[index];
    let bytes = storedPhotoBytes.get(source);
    if (!bytes) {
      bytes = source.arrayBuffer().then(buffer => {
        storedPhotoBytes.set(source, buffer);
        return buffer;
      }).catch(error => {
        storedPhotoBytes.delete(source);
        throw error;
      });
      storedPhotoBytes.set(source, bytes);
    }
    const serialize = buffer => ({ id, name, type: blob.type, bytes: buffer });
    return bytes instanceof ArrayBuffer ? serialize(bytes) : bytes.then(serialize);
  });

  const storedPhotos = photos.some(photo => photo instanceof Promise) ? await Promise.all(photos) : photos;
  if (revision === saveRevision) await putProject({ ...snapshot, photos: storedPhotos });
}

globalThis.addEventListener("pagehide", flushSave);
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") flushSave();
});

async function withPhoto(photo, use) {
  const image = new Image();
  const url = URL.createObjectURL(photo.blob);
  try {
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("Image has no pixels");
    return use(image);
  } finally {
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

function scaledPhoto(image, limit) {
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  const scale = Math.min(1, limit / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(width * scale));
  canvas.height = Math.max(1, Math.round(height * scale));
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas;
}

function decode(photo) {
  return withPhoto(photo, image => {
    const previewImage = scaledPhoto(image, 1280);
    const thumbnail = scaledPhoto(previewImage, 96);
    const thumbnailUrl = thumbnail.toDataURL();
    photoColours.set(photo.id, samplePhotoColours(previewImage));
    dominantColours = undefined;
    return { image: previewImage, thumbnailUrl, ratio: image.naturalWidth / image.naturalHeight };
  });
}

function activeTiles() {
  const ids = state.photos.map(photo => photo.id);
  if (state.title.trim()) ids.push("title");
  if (state.phrase2.trim()) ids.push("stat");
  return ids;
}

function tileRatio(id) {
  const image = pictures.get(id);
  return image ? Math.max(.32, Math.min(3.2, image.ratio)) : 1.2;
}

// Partition the canvas recursively. Each cut follows the proportions of its
// children, so a portrait and a landscape naturally receive different shapes.
function layout() {
  const [width, height] = sizes[state.ratio];
  const ids = activeTiles();
  const active = new Set(ids);
  state.order = [...new Set(state.order.filter(id => active.has(id)))];
  const ordered = new Set(state.order);
  for (const id of ids) if (!ordered.has(id)) state.order.push(id);
  if (state.slots?.length !== ids.length) state.slots = null;
  const orderedRatios = state.slots || state.order.map(tileRatio);
  const padding = state.gap;
  const cells = [];
  const gap = Math.min(state.gap, Math.min(width, height) / (2 * Math.ceil(Math.sqrt(ids.length || 1))));

  function split(start, end, x, y, w, h) {
    if (end - start === 1) {
      cells.push({ id: state.order[start], x, y, w, h });
      return;
    }
    if (end === start) return;
    const count = end - start;
    const middle = start + Math.ceil(count / 2);
    const first = orderedRatios.slice(start, middle);
    const second = orderedRatios.slice(middle, end);
    const average = list => list.reduce((sum, ratio) => sum + Math.log(ratio), 0) / list.length;
    const firstRatio = average(first);
    const secondRatio = average(second);
    const target = Math.exp((firstRatio * first.length + secondRatio * second.length) / count);
    const across = w / h > target;
    const strength = across ? .65 : -.65;
    const a = first.length * Math.exp(firstRatio * strength);
    const b = second.length * Math.exp(secondRatio * strength);
    const bias = state.weights[start + ":" + end] || 1;
    const portion = Math.max(.2, Math.min(.8, a * bias / (a * bias + b)));
    const spacing = Math.min(gap, (across ? w : h) / 5);
    if (across) {
      const left = (w - spacing) * portion;
      split(start, middle, x, y, left, h);
      split(middle, end, x + left + spacing, y, w - left - spacing, h);
    } else {
      const top = (h - spacing) * portion;
      split(start, middle, x, y, w, top);
      split(middle, end, x, y + top + spacing, w, h - top - spacing);
    }
  }

  split(0, ids.length, padding, padding, width - 2 * padding, height - 2 * padding);
  return cells;
}

const grain = document.createElement("canvas");
grain.width = grain.height = 128;
const grainContext = grain.getContext("2d");
const noise = grainContext.createImageData(128, 128);
let seed = 3419;
for (let i = 0; i < noise.data.length; i += 4) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  const shade = seed & 128 ? 255 : 0;
  noise.data.set([shade, shade, shade, 12 + ((seed >>> 14) & 15)], i);
}
grainContext.putImageData(noise, 0, 0);

const colourSampler = document.createElement("canvas");
colourSampler.width = colourSampler.height = 32;
const sampleContext = colourSampler.getContext("2d", { willReadFrequently: true });

function samplePhotoColours(image) {
  sampleContext.clearRect(0, 0, 32, 32);
  sampleContext.drawImage(image, 0, 0, 32, 32);
  const pixels = sampleContext.getImageData(0, 0, 32, 32).data;
  const groups = new Map();
  for (let i = 0; i < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    const r = pixels[i];
    const g = pixels[i + 1];
    const b = pixels[i + 2];
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const group = groups.get(key) || [0, 0, 0, 0];
    group[0] += r;
    group[1] += g;
    group[2] += b;
    group[3]++;
    groups.set(key, group);
  }
  return groups;
}

function getDominantColours() {
  if (dominantColours) return dominantColours;
  const totals = new Map();
  for (const { id } of state.photos) {
    const groups = photoColours.get(id);
    if (!groups) continue;
    for (const [key, group] of groups) {
      const total = totals.get(key) || [0, 0, 0, 0];
      for (let i = 0; i < 4; i++) total[i] += group[i];
      totals.set(key, total);
    }
  }
  const ranked = [...totals.values()].sort((a, b) => b[3] - a[3]);
  const colours = ranked.map(([r, g, b, count]) => ({
    rgb: [r, g, b].map(channel => Math.round(channel / count)),
    count
  }));
  const [first, ...rest] = colours;
  if (!first) return (dominantColours = []);

  const distinct = rest.filter(({ rgb }) =>
    Math.hypot(...rgb.map((channel, i) => channel - first.rgb[i])) >= 60
  );
  const accent = distinct.find(({ rgb, count }) =>
    isAccentColour(rgb) && count >= Math.max(3, first.count * .02)
  );
  const second = accent || distinct.find(({ count }) => count >= first.count * .05);
  dominantColours = second ? [first.rgb, second.rgb] : [first.rgb];
  return dominantColours;
}

function isAccentColour(rgb) {
  return Math.max(...rgb) - Math.min(...rgb) >= 48;
}

function luminance(rgb) {
  const [r, g, b] = rgb.map(channel => {
    const value = channel / 255;
    return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4;
  });
  return .2126 * r + .7152 * g + .0722 * b;
}

function contrast(a, b) {
  return (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
}

const black = [0, 0, 0];
const white = [255, 255, 255];

function contrastingInk(background) {
  return contrast(background, 0) >= contrast(background, 1) ? black : white;
}

const gradientSampler = document.createElement("canvas");
gradientSampler.width = gradientSampler.height = 32;
const gradientContext = gradientSampler.getContext("2d", { willReadFrequently: true });
let sampledGradient, gradientPixels;

function backgroundLightness(x, y, width, height) {
  if (state.background !== "gradient") return luminance(hexChannels(state.color));
  const key = [state.gradient, state.color, state.color2, width, height].join(":");
  if (key !== sampledGradient) {
    gradientContext.setTransform(32 / width, 0, 0, 32 / height, 0, 0);
    drawGradient(gradientContext, width, height, state.gradient);
    gradientPixels = gradientContext.getImageData(0, 0, 32, 32).data;
    sampledGradient = key;
  }
  const column = Math.max(0, Math.min(31, Math.floor(x / width * 32)));
  const row = Math.max(0, Math.min(31, Math.floor(y / height * 32)));
  const offset = (row * 32 + column) * 4;
  return luminance(Array.from(gradientPixels.subarray(offset, offset + 3)));
}

const graphemes = typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null;

function textCharacters(text) {
  return graphemes ? Array.from(graphemes.segment(text), item => item.segment) : Array.from(text);
}

function measureLine(ctx, text, size, font, tracking = 0) {
  ctx.font = font(size);
  // Keep complex scripts and emoji together so the browser can shape the run.
  const letters = tracking && /^[\x20-\x7E]+$/.test(text) ? Array.from(text) : [text];
  const spacing = Math.max(tracking, -size * .12);
  const metrics = letters.map(letter => ctx.measureText(letter));
  return {
    letters, metrics, spacing, font: ctx.font, size,
    width: metrics.reduce((sum, item) => sum + item.width, 0) + spacing * (letters.length - 1),
    ascent: Math.max(...metrics.map(item => item.actualBoundingBoxAscent ?? size * .75)),
    descent: Math.max(...metrics.map(item => item.actualBoundingBoxDescent ?? size * .25))
  };
}

function wrapPhrase(text, fits) {
  const lines = [];
  let line = "";
  for (const word of text.split(/\s+/u)) {
    const combined = line ? line + " " + word : word;
    if (fits(combined)) {
      line = combined;
      continue;
    }
    if (line) lines.push(line);
    line = "";
    for (const letter of textCharacters(word)) {
      if (line && !fits(line + letter)) {
        lines.push(line);
        line = "";
      }
      line += letter;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function fitPhrase(ctx, phrase, tileHeight, width, height) {
  const font = size => `${titleWeight} ${size}px ${titleFamily}`;
  const leading = phrase.match(/^([+−-]?\p{Nd}+(?:[.,]\p{Nd}+)*%?)(.*)$/u);
  const caption = leading ? leading[2].trim() : phrase;
  const wrap = phrase.length >= 60;
  const numberSize = wrap
    ? Math.max(48, Math.min(64, tileHeight * .3))
    : Math.max(96, Math.min(192, tileHeight * .35));
  const baseSize = leading ? numberSize / 2 : Math.min(tileHeight * .32, 108);

  function layoutAt(scale) {
    const size = baseSize * scale;
    const gap = Math.min(16, size * .5);
    const measured = new Map();
    const measure = text => {
      if (!measured.has(text)) measured.set(text, measureLine(ctx, text, size, font, -4));
      return measured.get(text);
    };
    const lines = [];
    if (leading) lines.push(measureLine(ctx, leading[1], size * 2, font));
    if (caption) {
      const parts = wrap ? wrapPhrase(caption, text => measure(text).width <= width) : [caption];
      for (const part of parts) lines.push(measure(part));
    }
    const blockHeight = lines.reduce((sum, line) => sum + line.ascent + line.descent, 0) + gap * Math.max(0, lines.length - 1);
    return { lines, gap, height: blockHeight, fits: blockHeight <= height && lines.every(line => line.width <= width) };
  }

  const initial = layoutAt(1);
  if (initial.fits) return initial;
  let low = 0;
  let high = 1;
  let best = null;
  for (let i = 0; i < 12; i++) {
    const scale = (low + high) / 2;
    const candidate = layoutAt(scale);
    if (candidate.fits) {
      low = scale;
      best = candidate;
    } else high = scale;
  }
  return best;
}

function drawTextTile(ctx, cell, width, height, fills) {
  const { id, x, y, w, h } = cell;
  const center = x + w / 2;
  const middle = y + h / 2;
  const isTitle = id === "title";
  const fill = fills[isTitle ? 0 : 1];
  if (fill) {
    ctx.fillStyle = toHex(fill);
    ctx.fillRect(x, y, w, h);
  }
  const background = fill ? luminance(fill) : backgroundLightness(center, middle, width, height);
  ctx.fillStyle = toHex(contrastingInk(background));
  ctx.textBaseline = "alphabetic";
  const shortSide = Math.min(w, h);
  const inset = Math.max(shortSide * .11, Math.min(state.radius, shortSide / 2) * .3);
  const innerWidth = w - inset * 2;
  const innerHeight = h - inset * 2;
  const phrase = (isTitle ? state.title : state.phrase2).trim();
  if (!phrase || innerWidth < 1 || innerHeight < 1) return;
  const layout = fitPhrase(ctx, phrase, h, innerWidth, innerHeight);
  if (!layout) return;
  const { lines, gap } = layout;
  let top = middle - layout.height / 2;
  for (const line of lines) {
    let left = center - line.width / 2;
    ctx.font = line.font;
    line.letters.forEach((letter, i) => {
      ctx.fillText(letter, left, top + line.ascent);
      left += line.metrics[i].width + line.spacing;
    });
    top += line.ascent + line.descent + gap;
  }
}

function drawGradient(ctx, width, height, type) {
  const x = width / 2;
  const y = height / 2;
  const radius = Math.hypot(x, y);
  let gradient;
  if (type === "conical" && ctx.createConicGradient) {
    gradient = ctx.createConicGradient(-Math.PI / 2, x, y);
  } else if (type === "radial") {
    gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
  } else {
    gradient = ctx.createLinearGradient(0, 0, width, height);
  }
  gradient.addColorStop(0, state.color);
  if (type === "conical" && ctx.createConicGradient) {
    gradient.addColorStop(.5, state.color2);
    gradient.addColorStop(1, state.color);
  } else {
    gradient.addColorStop(1, state.color2);
  }
  ctx.fillStyle = gradient;
  ctx.fillRect(0, 0, width, height);
}

function clipRounded(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  if (ctx.roundRect) {
    ctx.roundRect(x, y, width, height, radius);
  } else if (radius) {
    ctx.moveTo(x + radius, y);
    ctx.arcTo(x + width, y, x + width, y + height, radius);
    ctx.arcTo(x + width, y + height, x, y + height, radius);
    ctx.arcTo(x, y + height, x, y, radius);
    ctx.arcTo(x, y, x + width, y, radius);
    ctx.closePath();
  } else ctx.rect(x, y, width, height);
  ctx.clip();
}

function drawPhoto(ctx, image, { x, y, w, h }) {
  const iw = image.naturalWidth || image.width;
  const ih = image.naturalHeight || image.height;
  const cover = Math.max(w / iw, h / ih);
  const sw = Math.min(iw, w / cover);
  const sh = Math.min(ih, h / cover);
  ctx.drawImage(image, (iw - sw) / 2, (ih - sh) / 2, sw, sh, x, y, w, h);
}

const grainPatterns = new WeakMap();

function draw(canvas, cells, scale, includePhotos = true) {
  const [width, height] = sizes[state.ratio];
  if (canvas.width !== Math.round(width * scale)) canvas.width = Math.round(width * scale);
  if (canvas.height !== Math.round(height * scale)) canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
  ctx.clearRect(0, 0, width, height);
  ctx.save();
  if (state.canvasRadius > 0) {
    clipRounded(ctx, 0, 0, width, height, state.canvasRadius);
  }
  if (state.background === "gradient") drawGradient(ctx, width, height, state.gradient);
  else {
    ctx.fillStyle = state.color;
    ctx.fillRect(0, 0, width, height);
  }
  if (state.background === "grain") {
    if (!grainPatterns.has(ctx)) grainPatterns.set(ctx, ctx.createPattern(grain, "repeat"));
    ctx.fillStyle = grainPatterns.get(ctx);
    ctx.fillRect(0, 0, width, height);
  }
  const fills = [];
  if (state.photos.length && cells.some(cell => cell.id === "title" || cell.id === "stat")) {
    const background = backgroundLightness(width / 2, height / 2, width, height);
    const palette = getDominantColours().slice();
    if (palette.length === 2 && isAccentColour(palette[0]) === isAccentColour(palette[1])) {
      palette.sort((a, b) => contrast(background, luminance(b)) - contrast(background, luminance(a)));
    }
    fills.push(...palette);
    if (!fills.length) fills.push(contrastingInk(background));
    if (fills.length === 1) {
      const fallback = contrastingInk(background);
      fills.push(toHex(fallback) === toHex(fills[0]) ? (fallback === black ? white : black) : fallback);
    }
  }
  for (const cell of cells) {
    const { id, x, y, w, h, alpha = 1 } = cell;
    const photo = pictures.get(id);
    if ((photo && !includePhotos) || alpha === 0) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    clipRounded(ctx, x, y, w, h, Math.min(state.radius, w / 2, h / 2));
    if (photo) drawPhoto(ctx, photo.image, cell);
    else drawTextTile(ctx, cell, width, height, fills);
    ctx.restore();
  }
  ctx.restore();
}

function syncTiles(cells) {
  const hint = byId("hint");
  const message = selected ? "Select another tile to swap" : "Drag a tile or select two tiles to swap them.";
  if (hint.textContent !== message) hint.textContent = message;
  const [width, height] = sizes[state.ratio];
  const nodes = new Map([...tiles.children].map(node => [node.dataset.id, node]));
  for (const { id, x, y, w, h } of cells) {
    let node = nodes.get(id);
    if (!node) {
      node = document.createElement("button");
      node.type = "button";
      node.className = "tile";
      node.dataset.id = id;
      node.setAttribute("aria-label", state.photos.find(photo => photo.id === id)?.name || (id === "title" ? "Catch Phrase 1 tile" : "Catch Phrase 2 tile"));
      tiles.append(node);
    }
    node.setAttribute("aria-pressed", selected === id);
    Object.assign(node.style, {
      left: x / width * 100 + "%", top: y / height * 100 + "%",
      width: w / width * 100 + "%", height: h / height * 100 + "%",
      borderRadius: Math.min(state.radius, w / 2, h / 2) / w * 100 + "% / " + Math.min(state.radius, w / 2, h / 2) / h * 100 + "%"
    });
    nodes.delete(id);
  }
  for (const node of nodes.values()) node.remove();
}

function paint(cells) {
  current = cells;
  const [width, height] = sizes[state.ratio];
  const radius = state.canvasRadius;
  stage.style.setProperty("--canvas-rounding", `${radius / width * 100}% / ${radius / height * 100}%`);
  const scale = Math.max(.1, Math.min(
    previewWidth * Math.min(devicePixelRatio, 1.5) / width,
    1600 / Math.max(width, height)
  ));
  if (cells.length) draw(preview, cells, scale);
  else if (preview.width !== 1 || preview.height !== 1) preview.width = preview.height = 1;
  syncTiles(cells);
}

function render(animate = false) {
  cancelAnimationFrame(inputFrame);
  inputFrame = undefined;
  cancelAnimationFrame(frame);
  const cells = layout();
  const [w, h] = sizes[state.ratio];
  stage.style.setProperty("--aspect", w / h);
  stage.toggleAttribute("data-empty", !cells.length);
  stage.toggleAttribute("data-wide", state.ratio === "16:9");
  previewWidth = stage.clientWidth;
  byId("empty").hidden = !!cells.length;
  byId("hint").hidden = cells.length < 2;
  byId("dimensions").textContent = state.ratio + "  ·  " + w * 2 + " × " + h * 2 + " PNG";
  byId("export").disabled = exporting || !cells.length;
  byId("shuffle").disabled = cells.length < 2;
  document.querySelectorAll("[data-ratio], [data-background]").forEach(button => {
    button.setAttribute("aria-pressed", button.dataset.ratio === state.ratio || button.dataset.background === state.background);
  });
  syncBackgroundControls();
  if (!animate || motion.matches || !cells.length) {
    paint(cells);
    return;
  }
  const before = new Map(current.map(cell => [cell.id, cell]));
  const duration = cells.reduce((longest, cell, index) =>
    Math.max(longest, before.has(cell.id) ? 220 : 220 + Math.min(index * 22, 110)), 0);
  const start = performance.now();

  function step(now) {
    const elapsed = now - start;
    paint(cells.map((cell, index) => {
      const origin = before.get(cell.id);
      const delay = origin ? 0 : Math.min(index * 22, 110);
      const progress = Math.max(0, Math.min(1, (elapsed - delay) / 220));
      const t = 1 - (1 - progress) ** 3;
      const next = { id: cell.id };
      for (const key of ["x", "y", "w", "h"]) {
        const from = origin?.[key] ?? cell[key] + (key === "y" ? 24 : 0);
        next[key] = from + (cell[key] - from) * t;
      }
      next.alpha = origin ? 1 : t;
      return next;
    }));
    if (elapsed < duration) frame = requestAnimationFrame(step);
  }

  frame = requestAnimationFrame(step);
}

function renderPhotos() {
  const container = byId("photos");
  const count = state.photos.length;
  byId("image-count").textContent = count ? count + (count === 1 ? " image" : " images") : "No images added";
  container.replaceChildren(...state.photos.map(photo => {
    const button = document.createElement("button");
    button.className = "photo";
    button.title = "Remove " + photo.name;
    button.setAttribute("aria-label", button.title);
    const thumb = document.createElement("img");
    thumb.alt = "";
    thumb.decoding = "async";
    thumb.src = pictures.get(photo.id).thumbnailUrl;
    button.append(thumb);
    button.insertAdjacentHTML("beforeend", "<i>" + icon("x") + "</i>");
    button.onclick = () => {
      state.photos = state.photos.filter(item => item.id !== photo.id);
      deletePhoto(photo.id);
      if (selected === photo.id) selected = null;
      renderPhotos();
      render(true);
      save();
    };
    return button;
  }));
}

function deletePhoto(id) {
  pictures.delete(id);
  photoColours.delete(id);
  dominantColours = undefined;
}

let photoIndex = 0;
function addPhotos(files) {
  if (resetting || !files.length) return;
  pendingImports++;
  byId("samples").disabled = true;
  notify("Adding images…");
  importQueue = importQueue.then(async () => {
    let skipped = 0;
    try {
      for (const blob of files) {
        const id = globalThis.crypto?.randomUUID?.() ?? "photo-" + Date.now() + "-" + photoIndex++;
        const photo = { id, name: blob.name || "Image", blob };
        try {
          pictures.set(id, await decode(photo));
          state.photos.push(photo);
        } catch {
          skipped++;
        }
      }
      renderPhotos();
      render(true);
      save();
      notify(skipped ? skipped + (skipped === 1 ? " image could" : " images could") + " not be opened." : "");
    } finally {
      pendingImports--;
      byId("samples").disabled = pendingImports > 0;
    }
  }).catch(() => notify("Could not add those images."));
  return importQueue;
}

function sampleBlob(index) {
  const sampleSizes = [[720, 940], [1080, 710], [750, 820], [860, 560], [580, 880]];
  const palettes = [
    ["#ef8f64", "#852e29", "#ffd96f"],
    ["#a9b478", "#3d5134", "#e1e29e"],
    ["#d6aec7", "#673e66", "#f9dfbd"],
    ["#ecd1a0", "#75442f", "#c96245"],
    ["#8797ae", "#263a59", "#f5a77e"]
  ];
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = sampleSizes[index];
  const ctx = canvas.getContext("2d");
  const [base, dark, light] = palettes[index];
  const w = canvas.width;
  const h = canvas.height;
  const glow = ctx.createLinearGradient(0, 0, w, h);
  glow.addColorStop(0, light);
  glow.addColorStop(.65, base);
  glow.addColorStop(1, dark);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate((index - 2) * .18);
  const unit = Math.min(w, h) / 12;
  for (let n = 0; n < 12; n++) {
    ctx.strokeStyle = n % 2 ? light : dark;
    ctx.lineWidth = unit * .16;
    ctx.beginPath();
    ctx.ellipse((n - 5) * unit * .53, Math.sin(n * .5) * unit, unit * (.85 + n * .12), unit * (2.4 + n * .17), n * .12, 0, 2 * Math.PI);
    ctx.stroke();
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => {
    if (blob) resolve(new File([blob], "Study " + (index + 1) + ".png", { type: "image/png" }));
    else reject(new Error("Could not draw sample"));
  }, "image/png"));
}

function swap(first, second) {
  const a = state.order.indexOf(first);
  const b = state.order.indexOf(second);
  if (a < 0 || b < 0 || a === b) return;
  state.slots ??= state.order.map(tileRatio);
  [state.order[a], state.order[b]] = [state.order[b], state.order[a]];
  selected = null;
  render(true);
  save();
}

tiles.addEventListener("click", event => {
  const id = event.target.closest(".tile")?.dataset.id;
  if (!id || event.detail) return;
  selectTile(id);
});

function selectTile(id) {
  if (selected && selected !== id) swap(selected, id);
  else {
    selected = selected === id ? null : id;
    syncTiles(current);
  }
}

tiles.addEventListener("pointerdown", event => {
  const tile = event.target.closest(".tile");
  if (!tile || event.button !== 0 || drag) return;
  drag = { id: tile.dataset.id, x: event.clientX, y: event.clientY, pointer: event.pointerId };
  tiles.setPointerCapture(event.pointerId);
});
tiles.addEventListener("pointerup", event => {
  if (drag?.pointer !== event.pointerId) return;
  const { id, x, y } = drag;
  drag = null;
  if (Math.hypot(event.clientX - x, event.clientY - y) < 8) {
    selectTile(id);
    return;
  }
  const target = document.elementFromPoint(event.clientX, event.clientY)?.closest(".tile")?.dataset.id;
  if (target) swap(id, target);
});
for (const type of ["pointercancel", "lostpointercapture"]) {
  tiles.addEventListener(type, event => {
    if (drag?.pointer === event.pointerId) drag = null;
  });
}

byId("shuffle").onclick = () => {
  const previous = state.order.join(",");
  const order = state.order;
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  if (order.join(",") === previous) order.push(order.shift());
  state.slots = null;
  state.weights = {};
  function vary(a, b) {
    if (b - a < 2) return;
    state.weights[a + ":" + b] = .7 + Math.random() * .6;
    const middle = a + Math.ceil((b - a) / 2);
    vary(a, middle);
    vary(middle, b);
  }
  vary(0, order.length);
  selected = null;
  render(true);
  save();
};

function syncRange(control, output) {
  output.textContent = control.value + " px";
  control.style.setProperty("--range-fill", Number(control.value) / Number(control.max) * 100 + "%");
}

function scheduleEdit() {
  if (inputFrame === undefined) {
    inputFrame = requestAnimationFrame(() => {
      const ids = activeTiles();
      const membershipChanged = ids.length !== current.length || current.some(cell => !ids.includes(cell.id));
      if (membershipChanged) {
        if (!ids.includes(selected)) selected = null;
        render(true);
      } else {
        inputFrame = undefined;
        cancelAnimationFrame(frame);
        syncBackgroundControls();
        paint(layout());
      }
    });
  }
  save();
}

const phraseLimit = 100;
const monthName = new Intl.DateTimeFormat("en", { month: "long" });
const placeholderInterval = 3 * 60 * 60 * 1000;
const phraseIdeas = [
  "Little Moments", "Life Lately", "Camera Roll", "The Good Days", "Just Because",
  "Bits & Pieces", "Recent Things", "Picture This", "In Between", "Dear Diary",
  "Main Character", "No Context", "Plot Twist", "Currently Obsessed", "Out & About",
  "Core Memories", "Happy Accidents", "Random Access", "The Usual Chaos", "Good Things Only"
];
let placeholderSlot;
let placeholderMonth;

function syncPhrasePlaceholders(date = new Date()) {
  const slot = Math.floor(date.getTime() / placeholderInterval);
  const previousMonth = new Date(date.getFullYear(), date.getMonth(), 0);
  const month = `${previousMonth.getFullYear()}-${previousMonth.getMonth()}`;
  const monthChanged = placeholderMonth !== month;
  if (placeholderSlot === slot && !monthChanged) return;
  const fields = [byId("title"), byId("phrase2")];

  const examples = [
    `e.g. ${monthName.format(previousMonth)} Dump`,
    `e.g. ${previousMonth.getDate()} days of enjoyment`
  ];
  if (monthChanged || (slot % 8 === 0 && fields[0].placeholder !== examples[0])) {
    fields.forEach((field, i) => { field.placeholder = examples[i]; });
  } else {
    const previous = new Set(fields.map(field => field.placeholder));
    for (const field of fields) {
      const choices = phraseIdeas.map(idea => "e.g. " + idea).filter(idea => !previous.has(idea));
      field.placeholder = choices[Math.floor(Math.random() * choices.length)];
      previous.add(field.placeholder);
    }
  }
  placeholderSlot = slot;
  placeholderMonth = month;
}

function schedulePlaceholderRefresh() {
  syncPhrasePlaceholders();
  setTimeout(schedulePlaceholderRefresh, placeholderInterval - Date.now() % placeholderInterval);
}

function limitPhrase(value) {
  return value.slice(0, phraseLimit).replace(/[\uD800-\uDBFF]$/u, "");
}

function syncPhraseCounter(field) {
  byId(field + "-count").textContent = `${state[field].length} / ${phraseLimit}`;
}

for (const field of ["title", "phrase2"]) {
  byId(field).addEventListener("focus", () => syncPhrasePlaceholders());
}
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") syncPhrasePlaceholders();
});

for (const field of fields) {
  const control = byId(field);
  const output = byId(field + "-value");
  control.addEventListener("input", event => {
    const value = event.target.value;
    state[field] = output ? Number(value) : limitPhrase(value);
    if (output) syncRange(event.target, output);
    else {
      if (state[field] !== value) control.value = state[field];
      syncPhraseCounter(field);
    }
    scheduleEdit();
  });
  control.addEventListener("change", flushSave);
}

const gradientButtons = [...document.querySelectorAll("[data-gradient]")];
const colourButtons = [...document.querySelectorAll("[data-colour]")];
let gradientSwatches;

function syncBackgroundControls() {
  const isGradient = state.background === "gradient";
  byId("base-colour-label").textContent = isGradient ? "BG Colour 1" : "BG Colour";
  byId("second-color").hidden = !isGradient;
  byId("gradient-options").hidden = !isGradient;
  for (const button of colourButtons) {
    button.style.setProperty("--swatch", state[button.dataset.colour]);
  }
  if (!isGradient) return;
  for (const button of gradientButtons) {
    const type = button.dataset.gradient;
    button.setAttribute("aria-pressed", type === state.gradient);
    if (gradientSwatches !== state.color + state.color2) {
      const canvas = button.querySelector("canvas");
      drawGradient(canvas.getContext("2d"), canvas.width, canvas.height, type);
    }
  }
  gradientSwatches = state.color + state.color2;
}

for (const button of gradientButtons) {
  button.onclick = () => {
    state.gradient = button.dataset.gradient;
    render();
    save();
  };
}

const picker = byId("colour-picker");
const plane = byId("colour-plane");
const hueInput = byId("colour-hue");
const toneInput = byId("colour-tone");
const hexInput = byId("colour-hex");
const rgbInputs = ["red", "green", "blue"].map(channel => byId("colour-" + channel));
const eyedropper = byId("eyedropper");
let colourField;
let pickerAnchor;
let hsv = [0, 0, 0];
let toneSaturation = 0;
let planePointer = null;

const clampUnit = value => Math.max(0, Math.min(1, value));
const hexChannels = hex => [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));
const toHex = channels => "#" + channels.map(channel => Math.round(channel).toString(16).padStart(2, "0")).join("");

function colourFromHsv([h, s, v]) {
  const chroma = s * v;
  const x = chroma * (1 - Math.abs(h / 60 % 2 - 1));
  const channels = [[chroma, x, 0], [x, chroma, 0], [0, chroma, x], [0, x, chroma], [x, 0, chroma], [chroma, 0, x]];
  return toHex(channels[Math.floor(h / 60)].map(channel => (channel + v - chroma) * 255));
}

function hsvFromColour(hex, previousHue = 0) {
  const [r, g, b] = hexChannels(hex).map(channel => channel / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const chroma = max - min;
  let hue = previousHue;
  if (chroma) {
    if (max === r) hue = (g - b) / chroma;
    else if (max === g) hue = 2 + (b - r) / chroma;
    else hue = 4 + (r - g) / chroma;
    hue = (hue * 60 + 360) % 360;
  }
  return [hue, max ? chroma / max : 0, max];
}

function lightness([, s, v]) {
  return v * (1 - s / 2);
}

function updateToneSaturation() {
  const [, s, v] = hsv;
  const light = lightness(hsv);
  toneSaturation = light > 0 && light < 1 ? Math.min(1, (v - light) / Math.min(light, 1 - light)) : 0;
}

function paintPicker(hex, activeField) {
  const [h, s, v] = hsv;
  plane.style.setProperty("--hue", h);
  plane.style.setProperty("--saturation", s * 100 + "%");
  plane.style.setProperty("--brightness", (1 - v) * 100 + "%");
  picker.style.setProperty("--picked", hex);
  picker.style.setProperty("--tone-mid", `hsl(${h} ${toneSaturation * 100}% 50%)`);
  hueInput.value = Math.min(359, Math.round(h));
  toneInput.value = lightness(hsv) * 100;
  if (activeField !== hexInput) hexInput.value = hex.toUpperCase();
  hexChannels(hex).forEach((channel, i) => {
    if (activeField !== rgbInputs[i]) rgbInputs[i].value = channel;
  });
}

function applyPickerColour(hex, activeField) {
  paintPicker(hex, activeField);
  if (state[colourField] === hex) return;
  state[colourField] = hex;
  scheduleEdit();
}

function setPickerColour(hex, activeField) {
  hsv = hsvFromColour(hex, hsv[0]);
  updateToneSaturation();
  applyPickerColour(hex, activeField);
}

function pickerPosition(anchor, sidebar, viewport, width, height) {
  const gap = 12;
  const minX = viewport.left + gap;
  const maxX = viewport.right - gap - width;
  const minY = viewport.top + gap;
  const maxY = viewport.bottom - gap - height;
  const beside = sidebar.left - gap - width;
  const canOpenBeside = beside >= minX;
  const below = anchor.bottom + gap;
  const above = anchor.top - gap - height;
  const top = canOpenBeside ? anchor.top : below <= maxY ? below : above;
  return {
    left: Math.max(minX, Math.min(maxX, canOpenBeside ? beside : anchor.right - width)),
    top: Math.max(minY, Math.min(maxY, top))
  };
}

function positionPicker() {
  if (!picker.open || !pickerAnchor) return;
  const sidebar = byId("settings").getBoundingClientRect();
  const visual = globalThis.visualViewport;
  const left = visual?.offsetLeft ?? 0;
  const top = visual?.offsetTop ?? 0;
  const width = visual?.width ?? document.documentElement.clientWidth;
  const height = visual?.height ?? globalThis.innerHeight;
  const viewport = { left, top, right: left + width, bottom: top + height };
  picker.style.width = Math.min(296, sidebar.width - 24, width - 24) + "px";
  picker.style.maxHeight = Math.max(0, height - 24) + "px";
  const bounds = picker.getBoundingClientRect();
  const position = pickerPosition(pickerAnchor.getBoundingClientRect(), sidebar, viewport, bounds.width, bounds.height);
  picker.style.left = position.left + "px";
  picker.style.top = position.top + "px";
}

for (const button of colourButtons) {
  button.onclick = () => {
    colourField = button.dataset.colour;
    byId("picker-title").textContent = button.textContent.trim();
    hsv = hsvFromColour(state[colourField]);
    updateToneSaturation();
    paintPicker(state[colourField]);
    pickerAnchor = button;
    picker.showModal();
    positionPicker();
  };
}

function changePlane(saturation, brightness) {
  hsv[1] = clampUnit(saturation);
  hsv[2] = clampUnit(brightness);
  updateToneSaturation();
  applyPickerColour(colourFromHsv(hsv));
}

function readPlanePointer(event) {
  const bounds = plane.getBoundingClientRect();
  changePlane((event.clientX - bounds.left) / bounds.width, 1 - (event.clientY - bounds.top) / bounds.height);
}

plane.addEventListener("pointerdown", event => {
  if (event.button !== 0 || planePointer !== null) return;
  planePointer = event.pointerId;
  plane.setPointerCapture(planePointer);
  readPlanePointer(event);
});
plane.addEventListener("pointermove", event => {
  if (event.pointerId === planePointer) readPlanePointer(event);
});
plane.addEventListener("lostpointercapture", () => { planePointer = null; });
plane.addEventListener("keydown", event => {
  const changes = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowDown: [0, -1], ArrowUp: [0, 1] };
  if (!changes[event.key]) return;
  event.preventDefault();
  const [s, v] = changes[event.key];
  const step = event.shiftKey ? .1 : .01;
  changePlane(hsv[1] + s * step, hsv[2] + v * step);
});

hueInput.addEventListener("input", () => {
  hsv[0] = Number(hueInput.value);
  applyPickerColour(colourFromHsv(hsv));
});
toneInput.addEventListener("input", () => {
  const light = Number(toneInput.value) / 100;
  const v = light + toneSaturation * Math.min(light, 1 - light);
  hsv[1] = v ? 2 * (v - light) / v : 0;
  hsv[2] = v;
  applyPickerColour(colourFromHsv(hsv));
});

for (const input of rgbInputs) {
  input.addEventListener("input", () => {
    if (rgbInputs.every(field => /^\d{1,3}$/.test(field.value) && Number(field.value) <= 255)) {
      setPickerColour(toHex(rgbInputs.map(field => Number(field.value))), input);
    }
  });
}
hexInput.addEventListener("input", () => {
  const value = hexInput.value.trim().replace(/^#/, "");
  if (/^[\da-f]{6}$/i.test(value)) setPickerColour("#" + value.toLowerCase(), hexInput);
});
for (const input of [...rgbInputs, hexInput]) {
  input.addEventListener("blur", () => paintPicker(state[colourField]));
}
byId("colour-format").addEventListener("change", event => {
  const isHex = event.target.value === "hex";
  byId("rgb-values").hidden = isHex;
  byId("hex-value").hidden = !isHex;
});
picker.addEventListener("close", () => {
  pickerAnchor = null;
  flushSave();
});
picker.addEventListener("click", event => {
  if (event.target !== picker) return;
  const bounds = picker.getBoundingClientRect();
  if (event.clientX < bounds.left || event.clientX > bounds.right ||
      event.clientY < bounds.top || event.clientY > bounds.bottom) picker.close();
});
globalThis.addEventListener("resize", positionPicker);
globalThis.addEventListener("scroll", positionPicker, { passive: true });
globalThis.visualViewport?.addEventListener("resize", positionPicker);
globalThis.visualViewport?.addEventListener("scroll", positionPicker);

eyedropper.hidden = typeof EyeDropper !== "function";
eyedropper.onclick = async () => {
  try {
    const { sRGBHex } = await new EyeDropper().open();
    if (picker.open) setPickerColour(sRGBHex.toLowerCase());
  } catch (error) {
    if (error.name !== "AbortError") eyedropper.focus();
  }
};

const renameCanvas = byId("rename-canvas");
const nameInput = byId("canvas-name-input");
const canvasName = byId("canvas-name");
const workspaceTitle = byId("workspace-title");

function syncCanvasName() {
  canvasName.textContent = state.canvasName;
  workspaceTitle.setAttribute("aria-label", state.canvasName);
}

renameCanvas.onclick = () => {
  nameInput.value = state.canvasName;
  nameInput.hidden = false;
  renameCanvas.hidden = true;
  nameInput.focus();
  nameInput.select();
};

function finishRename(commit, returnFocus) {
  if (nameInput.hidden) return;
  const name = nameInput.value.trim() || defaults.canvasName;
  if (commit && state.canvasName !== name) {
    state.canvasName = name;
    syncCanvasName();
    save();
    flushSave();
  }
  nameInput.hidden = true;
  renameCanvas.hidden = false;
  if (returnFocus) renameCanvas.focus();
}

nameInput.addEventListener("blur", () => finishRename(true, false));
nameInput.addEventListener("keydown", event => {
  if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
  event.preventDefault();
  finishRename(event.key === "Enter", true);
});

document.querySelectorAll("[data-ratio], [data-background]").forEach(button => {
  button.onclick = () => {
    const [key, value] = Object.entries(button.dataset)[0];
    state[key] = value;
    render();
    save();
  };
});
document.querySelectorAll(".add").forEach(button => { button.onclick = () => byId("files").click(); });
byId("files").onchange = event => {
  addPhotos([...event.target.files]);
  event.target.value = "";
};
byId("samples").onclick = async () => {
  byId("samples").disabled = true;
  try {
    await addPhotos(await Promise.all([0, 1, 2, 3, 4].map(sampleBlob)));
  } catch {
    notify("Could not create the sample images.");
  } finally {
    byId("samples").disabled = pendingImports > 0;
  }
};

stage.ondragover = event => {
  if (!event.dataTransfer.types.includes("Files")) return;
  event.preventDefault();
  stage.classList.add("drop");
};
stage.ondragleave = event => {
  if (!(event.relatedTarget instanceof Node) || !stage.contains(event.relatedTarget)) {
    stage.classList.remove("drop");
  }
};
stage.ondrop = event => {
  event.preventDefault();
  stage.classList.remove("drop");
  addPhotos([...event.dataTransfer.files]);
};

for (const type of ["dragover", "drop"]) {
  globalThis.addEventListener(type, event => {
    if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
  });
}

byId("export").onclick = async () => {
  if (exporting) return;
  exporting = true;
  byId("export").disabled = true;
  notify("Preparing PNG…");
  const canvas = document.createElement("canvas");

  try {
    const cells = layout();
    const photos = new Map(state.photos.map(photo => [photo.id, photo]));
    const [width, height] = sizes[state.ratio];
    const { radius, canvasRadius } = state;
    const filename = "bento-" + state.ratio.replace(":", "x") + ".png";
    draw(canvas, cells, 2, false);
    const ctx = canvas.getContext("2d");
    ctx.imageSmoothingQuality = "high";
    if (canvasRadius) clipRounded(ctx, 0, 0, width, height, canvasRadius);
    for (const cell of cells) {
      const photo = photos.get(cell.id);
      if (!photo) continue;
      await withPhoto(photo, image => {
        const { x, y, w, h } = cell;
        ctx.save();
        clipRounded(ctx, x, y, w, h, Math.min(radius, w / 2, h / 2));
        drawPhoto(ctx, image, cell);
        ctx.restore();
      });
    }
    const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("PNG encoding failed");
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    notify("PNG ready for download.");
  } catch {
    notify("Could not create the PNG. Try downloading again.");
  } finally {
    canvas.width = canvas.height = 1;
    exporting = false;
    byId("export").disabled = !activeTiles().length;
  }
};

const observer = new ResizeObserver(([entry]) => {
  const width = entry.contentRect.width;
  if (width === previewWidth) return;
  previewWidth = width;
  paint(current);
});
motion.addEventListener("change", () => render());

async function initialize() {
  try {
    db = await openDatabase();
    const saved = await new Promise((resolve, reject) => {
      const request = db.transaction("projects").objectStore("projects").get("current");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    if (saved) {
      const { number, label, ...project } = saved;
      state = { ...defaults, ...project, photos: [] };
      state.title = limitPhrase(state.title);
      state.phrase2 = limitPhrase(project.phrase2 ?? [number, label].filter(Boolean).join(" "));
      if (state.gradient === "star") state.gradient = defaults.gradient;
      for (const { id, name, blob, bytes, type } of saved.photos) {
        try {
          const photo = { id, name, blob: blob ?? new Blob([bytes], { type }) };
          if (bytes instanceof ArrayBuffer) {
            usePhotoBytes = true;
            storedPhotoBytes.set(photo.blob, bytes);
          }
          pictures.set(id, await decode(photo));
          state.photos.push(photo);
        } catch {
          notify("Some saved images could not be opened.");
        }
      }
    }
  } catch {
    notify("Browser storage is unavailable. Download your grid before closing Bento.");
  }
  syncCanvasName();
  syncPhrasePlaceholders();
  syncPhraseCounter("title");
  syncPhraseCounter("phrase2");
  for (const key of fields) byId(key).value = state[key];
  for (const key of ["canvasRadius", "gap", "radius"]) syncRange(byId(key), byId(key + "-value"));
  renderPhotos();
  render(true);
  observer.observe(stage);
}

const main = document.querySelector("main");
const headerActions = document.querySelector(".header-actions");
main.inert = true;
headerActions.inert = true;
schedulePlaceholderRefresh();
const ready = initialize().finally(() => {
  main.inert = resetting;
  headerActions.inert = resetting;
});

byId("reset-project").onclick = async event => {
  event.preventDefault();
  if (resetting) return;
  resetting = true;
  main.inert = true;
  headerActions.inert = true;
  try {
    await ready;
    await importQueue;
    clearTimeout(saveTimer);
    saveTimer = undefined;
    if (db) await writeProject(structuredClone(defaults));
    globalThis.location.reload();
  } catch {
    resetting = false;
    main.inert = false;
    headerActions.inert = false;
    notify("Could not start a new canvas. Your current project is still open.");
  }
};
