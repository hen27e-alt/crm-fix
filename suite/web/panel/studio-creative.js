/**
 * studio-creative.js — canvas work for the studio: crop/resize of uploaded media and the simple
 * image composer that renders a creative (background + Hebrew headline + subtitle + logo + CTA)
 * and exports it as a PNG at the chosen size.
 *
 * No external image service, no network: everything happens in the browser on a <canvas>.
 * RTL text is drawn right-to-left, wrapped by words, and shrunk to fit — it can never overflow the
 * canvas or cross the safe margins.
 */
import { CREATIVE_SIZES, cleanText } from './studio-networks.js';

export const FONT_TEXT = "'Heebo', system-ui, sans-serif";
export const FONT_DISPLAY = "'Space Grotesk', 'Heebo', system-ui, sans-serif";

/** Tasteful presets. `bg` is used only when no photo is chosen; `ink` is always the text colour. */
export const PRESETS = Object.freeze({
  calm: {
    id: 'calm',
    label: 'רגוע',
    bg: { type: 'gradient', from: '#eef3ff', to: '#dbe7ff', angle: 160 },
    ink: '#101a2e',
    sub: '#2c3c5c',
    accent: '#2f6df6',
    accentInk: '#ffffff',
    align: 'bottom',
  },
  night: {
    id: 'night',
    label: 'לילה',
    bg: { type: 'gradient', from: '#131a2b', to: '#2b1c4a', angle: 200 },
    ink: '#f4f7ff',
    sub: '#c3cde6',
    accent: '#7f9cff',
    accentInk: '#0b1020',
    align: 'bottom',
  },
  warm: {
    id: 'warm',
    label: 'חמים',
    bg: { type: 'gradient', from: '#fff1e2', to: '#ffd9c0', angle: 140 },
    ink: '#3a1f0c',
    sub: '#6b3f1d',
    accent: '#c2561a',
    accentInk: '#ffffff',
    align: 'center',
  },
  clean: {
    id: 'clean',
    label: 'נקי',
    bg: { type: 'color', color: '#ffffff' },
    ink: '#14181f',
    sub: '#4a5361',
    accent: '#0f7b4f',
    accentInk: '#ffffff',
    align: 'top',
  },
});
export const PRESET_IDS = Object.freeze(Object.keys(PRESETS));

/** Waits for the site's fonts so the canvas does not render in a fallback face. */
export async function fontsReady() {
  try {
    if (typeof document !== 'undefined' && document.fonts && document.fonts.ready) await document.fonts.ready;
  } catch (_) {
    /* a browser without the Font Loading API just renders with what it has */
  }
}

export function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('לא ניתן לטעון את התמונה.'));
    img.src = src;
  });
}

export function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    loadImage(url).then(
      (img) => {
        resolve({ img, url });
      },
      (err) => {
        URL.revokeObjectURL(url);
        reject(err);
      }
    );
  });
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Cover-fit source rectangle: the largest centred crop of w×h that matches the target ratio. */
export function coverRect(sw, sh, tw, th, { zoom = 1, offsetX = 0, offsetY = 0 } = {}) {
  const tr = tw / th;
  let cw = sw;
  let ch = sw / tr;
  if (ch > sh) {
    ch = sh;
    cw = sh * tr;
  }
  cw /= clamp(zoom, 1, 4);
  ch /= clamp(zoom, 1, 4);
  const maxX = sw - cw;
  const maxY = sh - ch;
  const x = clamp(maxX / 2 + offsetX * maxX, 0, Math.max(0, maxX));
  const y = clamp(maxY / 2 + offsetY * maxY, 0, Math.max(0, maxY));
  return { x, y, w: cw, h: ch };
}

/** Crops an image to one of the supported aspect ratios and resizes it to that size. */
export function cropToAspect(img, aspectId, opts = {}) {
  const size = CREATIVE_SIZES[aspectId] || CREATIVE_SIZES['1:1'];
  const maxW = Math.min(size.width, opts.maxWidth || size.width);
  const w = maxW;
  const h = Math.round((maxW * size.height) / size.width);
  const canvas = opts.canvas || document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.clearRect(0, 0, w, h);
  const r = coverRect(img.naturalWidth || img.width, img.naturalHeight || img.height, w, h, opts);
  ctx.drawImage(img, r.x, r.y, r.w, r.h, 0, 0, w, h);
  return canvas;
}

export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('הייצוא נכשל.'))), type, quality);
  });
}

/**
 * Word-wraps `text` into `maxWidth` and shrinks the font until the whole block fits `maxHeight`.
 * Returns {lines, size, lineHeight, height}. A single word longer than the line is broken by
 * characters, so nothing can ever overflow.
 */
export function fitText(ctx, text, { maxWidth, maxHeight, maxSize, minSize = 14, weight = 600, family = FONT_TEXT, lineRatio = 1.25, maxLines = 6 }) {
  const words = cleanText(text).split(/\s+/).filter(Boolean);
  if (!words.length) return { lines: [], size: minSize, lineHeight: minSize * lineRatio, height: 0 };
  for (let size = Math.round(maxSize); size >= minSize; size -= Math.max(1, Math.round(size * 0.06))) {
    ctx.font = `${weight} ${size}px ${family}`;
    const lines = [];
    let line = '';
    let tooWide = false;
    for (const word of words) {
      const candidate = line ? `${line} ${word}` : word;
      if (ctx.measureText(candidate).width <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      if (ctx.measureText(word).width > maxWidth) {
        // break a very long word by characters
        let chunk = '';
        for (const ch of word) {
          if (ctx.measureText(chunk + ch).width > maxWidth) {
            if (!chunk) {
              tooWide = true;
              break;
            }
            lines.push(chunk);
            chunk = ch;
          } else chunk += ch;
        }
        line = chunk;
      } else line = word;
      if (tooWide) break;
    }
    if (line) lines.push(line);
    const lineHeight = size * lineRatio;
    if (!tooWide && lines.length <= maxLines && lines.length * lineHeight <= maxHeight) {
      return { lines, size, lineHeight, height: lines.length * lineHeight };
    }
  }
  // the floor: hard-truncate so the block still fits
  const size = minSize;
  ctx.font = `${weight} ${size}px ${family}`;
  const lineHeight = size * lineRatio;
  const rows = Math.max(1, Math.floor(maxHeight / lineHeight));
  const lines = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) line = candidate;
    else {
      if (line) lines.push(line);
      line = word;
    }
    if (lines.length >= rows) break;
  }
  if (line && lines.length < rows) lines.push(line);
  const last = lines.length - 1;
  if (last >= 0) {
    while (lines[last] && ctx.measureText(`${lines[last]}…`).width > maxWidth) lines[last] = lines[last].slice(0, -1);
    if (words.join(' ') !== lines.join(' ')) lines[last] = `${lines[last]}…`;
  }
  return { lines, size, lineHeight, height: lines.length * lineHeight };
}

function paintBackground(ctx, w, h, preset, image, opts) {
  if (image) {
    const r = coverRect(image.naturalWidth || image.width, image.naturalHeight || image.height, w, h, opts);
    ctx.drawImage(image, r.x, r.y, r.w, r.h, 0, 0, w, h);
    // a scrim so Hebrew text stays readable on any photo
    const g = ctx.createLinearGradient(0, h, 0, 0);
    g.addColorStop(0, 'rgba(6,9,16,0.78)');
    g.addColorStop(0.55, 'rgba(6,9,16,0.32)');
    g.addColorStop(1, 'rgba(6,9,16,0.08)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    return;
  }
  const bg = preset.bg;
  if (bg.type === 'gradient') {
    const a = ((bg.angle || 180) * Math.PI) / 180;
    const cx = w / 2;
    const cy = h / 2;
    const len = Math.max(w, h);
    const g = ctx.createLinearGradient(cx - (Math.cos(a) * len) / 2, cy - (Math.sin(a) * len) / 2, cx + (Math.cos(a) * len) / 2, cy + (Math.sin(a) * len) / 2);
    g.addColorStop(0, bg.from);
    g.addColorStop(1, bg.to);
    ctx.fillStyle = g;
  } else {
    ctx.fillStyle = bg.color || '#ffffff';
  }
  ctx.fillRect(0, 0, w, h);
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, h / 2, w / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * Renders a creative. `spec`:
 *   {size:'1:1'|'4:5'|'9:16'|'16:9', preset:'calm', headline, subtitle, cta, image?, logo?,
 *    zoom?, offsetX?, offsetY?, scale?}
 * Returns the canvas. Safe margins are 6% of the short edge; nothing is ever drawn outside them.
 */
export function renderCreative(canvas, spec = {}) {
  const size = CREATIVE_SIZES[spec.size] || CREATIVE_SIZES['1:1'];
  const preset = PRESETS[spec.preset] || PRESETS.calm;
  const scale = clamp(Number(spec.scale) || 1, 0.1, 1);
  const w = Math.round(size.width * scale);
  const h = Math.round(size.height * scale);
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  paintBackground(ctx, w, h, preset, spec.image || null, spec);

  const pad = Math.round(Math.min(w, h) * 0.06);
  const boxW = w - pad * 2;
  const onPhoto = !!spec.image;
  const ink = onPhoto ? '#ffffff' : preset.ink;
  const sub = onPhoto ? 'rgba(255,255,255,0.88)' : preset.sub;

  ctx.direction = 'rtl';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'top';

  // logo, inside the safe margin, opposite corner to the text block
  if (spec.logo) {
    const lw = Math.round(Math.min(w, h) * 0.16);
    const ratio = (spec.logo.naturalWidth || spec.logo.width || 1) / (spec.logo.naturalHeight || spec.logo.height || 1);
    const lh = Math.round(lw / (ratio || 1));
    ctx.globalAlpha = 0.97;
    ctx.drawImage(spec.logo, w - pad - lw, pad, lw, lh);
    ctx.globalAlpha = 1;
  }

  const headline = cleanText(spec.headline, 80);
  const subtitle = cleanText(spec.subtitle, 300);
  const cta = cleanText(spec.cta, 40);

  const ctaH = cta ? Math.round(Math.min(w, h) * 0.085) : 0;
  const blockMax = h - pad * 2 - (spec.logo ? Math.round(Math.min(w, h) * 0.2) : 0) - (ctaH ? ctaH + pad * 0.6 : 0);

  const head = fitText(ctx, headline, {
    maxWidth: boxW,
    maxHeight: blockMax * 0.6,
    maxSize: Math.round(Math.min(w, h) * 0.12),
    minSize: Math.round(Math.min(w, h) * 0.045),
    weight: 700,
    family: FONT_DISPLAY,
    lineRatio: 1.18,
    maxLines: 4,
  });
  const subFit = fitText(ctx, subtitle, {
    maxWidth: boxW,
    maxHeight: Math.max(0, blockMax - head.height - pad * 0.4),
    maxSize: Math.round(Math.min(w, h) * 0.052),
    minSize: Math.round(Math.min(w, h) * 0.028),
    weight: 400,
    family: FONT_TEXT,
    lineRatio: 1.35,
    maxLines: 4,
  });

  const blockH = head.height + (subFit.height ? pad * 0.4 + subFit.height : 0) + (ctaH ? pad * 0.6 + ctaH : 0);
  let y;
  if (preset.align === 'top') y = pad + (spec.logo ? Math.round(Math.min(w, h) * 0.2) : 0);
  else if (preset.align === 'center') y = Math.max(pad, (h - blockH) / 2);
  else y = h - pad - blockH;
  y = clamp(y, pad, Math.max(pad, h - pad - blockH));

  const right = w - pad;
  if (onPhoto) {
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = Math.round(Math.min(w, h) * 0.012);
  }
  ctx.fillStyle = ink;
  ctx.font = `700 ${head.size}px ${FONT_DISPLAY}`;
  for (const line of head.lines) {
    ctx.fillText(line, right, y, boxW);
    y += head.lineHeight;
  }
  if (subFit.lines.length) {
    y += pad * 0.4;
    ctx.fillStyle = sub;
    ctx.font = `400 ${subFit.size}px ${FONT_TEXT}`;
    for (const line of subFit.lines) {
      ctx.fillText(line, right, y, boxW);
      y += subFit.lineHeight;
    }
  }
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;

  if (cta) {
    y += pad * 0.6;
    const fs = Math.round(ctaH * 0.44);
    ctx.font = `600 ${fs}px ${FONT_TEXT}`;
    const tw = Math.min(ctx.measureText(cta).width, boxW - ctaH);
    const bw = Math.min(boxW, tw + ctaH);
    const bx = right - bw;
    roundRect(ctx, bx, y, bw, ctaH, ctaH / 2);
    ctx.fillStyle = onPhoto ? '#ffffff' : preset.accent;
    ctx.fill();
    ctx.fillStyle = onPhoto ? '#101a2e' : preset.accentInk;
    ctx.textBaseline = 'middle';
    ctx.fillText(cta, right - ctaH / 2, y + ctaH / 2, bw - ctaH / 2);
    ctx.textBaseline = 'top';
  }
  ctx.restore();
  return canvas;
}

/** Renders at full size and returns a PNG blob plus its pixel size. */
export async function exportCreative(spec) {
  await fontsReady();
  const canvas = renderCreative(document.createElement('canvas'), { ...spec, scale: 1 });
  const blob = await canvasToBlob(canvas, 'image/png');
  return { blob, width: canvas.width, height: canvas.height };
}

export default { PRESETS, renderCreative, exportCreative, cropToAspect, fitText, coverRect, loadImage, canvasToBlob, fontsReady };
