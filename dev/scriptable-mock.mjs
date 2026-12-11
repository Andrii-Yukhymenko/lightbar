// Minimal Scriptable API mock for Node: records widget tree, renders it to SVG.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import opentype from 'opentype.js';

const loadFont = (f) => { const b = fs.readFileSync(f); return opentype.parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
// Шрифти лежать у репозиторії (dev/fonts), щоб вимірювання і рендер були однаковими на будь-якій машині
export const FONT_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), 'fonts');
export const FONT_FILES = ['LiberationSans-Regular.ttf', 'LiberationSans-Bold.ttf'].map((f) => path.join(FONT_DIR, f));
const FONT_R = loadFont(FONT_FILES[0]);
const FONT_B = loadFont(FONT_FILES[1]);
const SF_FACTOR = 1.06; // SF Pro трохи ширший за Arial/Liberation
export function measure(text, size, bold) {
  const f = bold ? FONT_B : FONT_R;
  let w = 0;
  for (const ch of text) {
    if (/\p{Extended_Pictographic}/u.test(ch)) { w += size * 1.1; continue; }
    w += f.getAdvanceWidth(ch, size);
  }
  return w * SF_FACTOR;
}

export const state = {
  dark: false,
  requests: [],          // log of urls
  routes: null,          // fn(url) -> {status, body} | throws ; null = real network
  keychain: new Map(),
  alerts: [],            // scripted answers: fn(alert) -> index | {index, fields}
  alertLog: [],
  presented: null,
  setWidget: null,
  logs: [],
  warnings: [],
  language: 'uk',
  libDir: fs.mkdtempSync(path.join(os.tmpdir(), 'sc-lib-')),
  docDir: fs.mkdtempSync(path.join(os.tmpdir(), 'scriptable-docs-')),
};

export class Color {
  constructor(hex, alpha = 1) { this.hex = hex.startsWith('#') ? hex : '#' + hex; this.alpha = alpha; }
  static dynamic(light, dark) { const c = new Color('#000'); c.light = light; c.dark = dark; return c; }
  resolve() { return this.light ? (state.dark ? this.dark : this.light) : this; }
  css() { const c = this.resolve(); return { fill: c.hex, op: c.alpha }; }
}
export class Font {
  constructor(size, bold) { this.size = size; this.bold = bold; }
  static systemFont(s) { return new Font(s, false); }
  static mediumSystemFont(s) { return new Font(s, false); }
  static semiboldSystemFont(s) { return new Font(s, true); }
  static boldSystemFont(s) { return new Font(s, true); }
}
export class Size { constructor(w, h) { this.width = w; this.height = h; } }
export class Point { constructor(x, y) { this.x = x; this.y = y; } }
export class Rect { constructor(x, y, w, h) { Object.assign(this, { x, y, width: w, height: h }); } }

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const FAMILY = "Liberation Sans, Noto Color Emoji";

class Image { constructor(svg, size) { this.svg = svg; this.size = size; } }
export class Path {
  constructor() { this.d = []; }
  move(p) { this.d.push(`M${p.x} ${p.y}`); }
  addLine(p) { this.d.push(`L${p.x} ${p.y}`); }
  closeSubpath() { this.d.push('Z'); }
  addRect(r) { this.d.push(`M${r.x} ${r.y}h${r.width}v${r.height}h${-r.width}Z`); }
  addRoundedRect(r, cw, ch) {
    for (const v of [r.x, r.y, r.width, r.height, cw]) if (!Number.isFinite(v)) throw new Error('addRoundedRect NaN ' + JSON.stringify(r));
    const k = Math.min(cw, r.width / 2, r.height / 2);
    const { x, y, width: w, height: h } = r;
    this.d.push(`M${x + k} ${y}H${x + w - k}A${k} ${k} 0 0 1 ${x + w} ${y + k}V${y + h - k}A${k} ${k} 0 0 1 ${x + w - k} ${y + h}H${x + k}A${k} ${k} 0 0 1 ${x} ${y + h - k}V${y + k}A${k} ${k} 0 0 1 ${x + k} ${y}Z`);
  }
}
export class DrawContext {
  constructor() { this.ops = []; this.font = Font.systemFont(12); this.textColor = new Color('#000'); this.fill = new Color('#000'); this.stroke = new Color('#000'); this.lineWidth = 1; this.align = 'left'; this.path = null; }
  setStrokeColor(c) { this.stroke = c; }
  setLineWidth(w) { this.lineWidth = w; }
  addPath(p) { this.path = p.d.join(''); }
  fillPath() { const d = this.path, c = this.fill; this.ops.push(() => { const { fill, op } = c.css(); return `<path d="${d}" fill="${fill}" fill-opacity="${op}"/>`; }); }
  strokePath() { const d = this.path, c = this.stroke, lw = this.lineWidth; this.ops.push(() => { const { fill, op } = c.css(); return `<path d="${d}" fill="none" stroke="${fill}" stroke-opacity="${op}" stroke-width="${lw}" stroke-linecap="butt"/>`; }); }
  fillEllipse(r) { const c = this.fill; this.ops.push(() => { const { fill, op } = c.css(); return `<ellipse cx="${r.x + r.width / 2}" cy="${r.y + r.height / 2}" rx="${r.width / 2}" ry="${r.height / 2}" fill="${fill}" fill-opacity="${op}"/>`; }); }
  setFillColor(c) { this.fill = c; }
  setFont(f) { this.font = f; }
  setTextColor(c) { this.textColor = c; }
  setTextAlignedCenter() { this.align = 'center'; }
  setTextAlignedLeft() { this.align = 'left'; }
  setTextAlignedRight() { this.align = 'right'; }
  fillRect(r) {
    for (const v of [r.x, r.y, r.width, r.height]) if (!Number.isFinite(v)) throw new Error('fillRect NaN ' + JSON.stringify(r));
    const c = this.fill; this.ops.push(() => { const { fill, op } = c.css(); return `<rect x="${r.x}" y="${r.y}" width="${r.width}" height="${r.height}" fill="${fill}" fill-opacity="${op}"/>`; });
  }
  drawTextInRect(t, r) {
    const f = this.font, c = this.textColor, a = this.align;
    const tw = measure(t, f.size, f.bold);
    if (tw > r.width + 0.5) state.warnings.push(`DrawContext text overflow: "${t}" ${tw.toFixed(1)} > ${r.width}`);
    this.ops.push(() => {
      const { fill, op } = c.css();
      const x = a === 'center' ? r.x + r.width / 2 : a === 'right' ? r.x + r.width : r.x;
      const anchor = a === 'center' ? 'middle' : a === 'right' ? 'end' : 'start';
      return `<text x="${x}" y="${r.y + f.size * 0.95}" font-family="${FAMILY}" font-size="${f.size}" font-weight="${f.bold ? 700 : 400}" fill="${fill}" fill-opacity="${op}" text-anchor="${anchor}">${esc(t)}</text>`;
    });
  }
  getImage() {
    if (!this.size) throw new Error('DrawContext.size not set');
    const ops = this.ops.slice();
    return new Image(() => ops.map((o) => o()).join(''), this.size);
  }
}

// ── widget tree ──
class El { constructor(kind) { this.kind = kind; } }
class WText extends El {
  constructor(t) { super('text'); this.text = String(t); this.font = Font.systemFont(17); this.textColor = null; this.lineLimit = 0; this.minimumScaleFactor = 1; }
}
class WDate extends WText {
  constructor(d) { super(''); this.kind = 'date'; this.date = d; this.style = 'date'; }
  applyRelativeStyle() { this.style = 'relative'; }
  applyTimerStyle() { this.style = 'timer'; }
  displayText(now) {
    if (this.style === 'relative') {
      const m = Math.round(Math.abs(this.date - now) / 60000); const h = Math.floor(m / 60);
      return h ? `${h} год ${m % 60} хв` : `${m} хв`;
    }
    return this.date.toISOString();
  }
}
class WImage extends El { constructor(img) { super('image'); this.image = img; this.imageSize = img.size; } }
class WSpacer extends El { constructor(len) { super('spacer'); this.length = len; } }
class Stack extends El {
  constructor() { super('stack'); this.children = []; this.dir = 'h'; this.spacing = 0; this.pad = [0, 0, 0, 0]; this.align = 'top'; }
  layoutHorizontally() { this.dir = 'h'; }
  layoutVertically() { this.dir = 'v'; }
  centerAlignContent() { this.align = 'center'; }
  topAlignContent() { this.align = 'top'; }
  bottomAlignContent() { this.align = 'bottom'; }
  setPadding(t, l, b, r) { this.pad = [t, l, b, r]; }
  addText(t) { const e = new WText(t); this.children.push(e); return e; }
  addDate(d) { const e = new WDate(d); this.children.push(e); return e; }
  addImage(i) { const e = new WImage(i); this.children.push(e); return e; }
  addSpacer(l) { const e = new WSpacer(l); this.children.push(e); return e; }
  addStack() { const e = new Stack(); this.children.push(e); return e; }
}
export class ListWidget extends Stack {
  constructor() { super(); this.kind = 'widget'; this.dir = 'v'; this.pad = [16, 16, 16, 16]; this.backgroundColor = new Color('#FFFFFF'); }
  async presentMedium() { state.presented = this; }
  async presentSmall() { state.presented = this; }
  async presentLarge() { state.presented = this; }
}

// ── layout & render ──
// medium widget on iPhone 12 mini (375×812 pt screen): 329×155 pt
export const MEDIUM = { w: 329, h: 155 };

function textOf(e, now) { return e.kind === 'date' ? e.displayText(now) : e.text; }

function intrinsic(e, now) {
  if (e.kind === 'text' || e.kind === 'date') {
    const s = e.font.size; return { w: measure(textOf(e, now), s, e.font.bold), h: s * 1.2 };
  }
  if (e.kind === 'image') return { w: e.imageSize.width, h: e.imageSize.height };
  if (e.kind === 'spacer') return { w: e.length ?? 0, h: e.length ?? 0, flex: e.length == null };
  // stack
  const kids = e.children.map((c) => intrinsic(c, now));
  const [t, l, b, r] = e.pad;
  if (e.dir === 'h') return { w: kids.reduce((a, k) => a + k.w, 0) + l + r, h: Math.max(0, ...kids.filter((k, i) => e.children[i].kind !== 'spacer').map((k) => k.h)) + t + b };
  return { w: Math.max(0, ...kids.filter((k, i) => e.children[i].kind !== 'spacer').map((k) => k.w)) + l + r, h: kids.reduce((a, k) => a + k.h, 0) + t + b };
}

function render(e, x, y, w, h, now, out, issues) {
  if (e.kind === 'text' || e.kind === 'date') {
    let size = e.font.size;
    let t = textOf(e, now);
    let tw = measure(t, size, e.font.bold);
    if (tw > w + 0.5) {
      const scale = Math.max(e.minimumScaleFactor || 1, w / tw);
      size *= scale; tw = measure(t, size, e.font.bold);
      if (tw > w + 0.5) {
        issues.push(`TRUNCATED: "${t}" needs ${tw.toFixed(0)}pt, has ${w.toFixed(0)}pt`);
        while (t.length > 1 && measure(t + '…', size, e.font.bold) > w) t = t.slice(0, -1);
        t += '…';
      } else if (scale < 1) issues.push(`SCALED ${(scale * 100).toFixed(0)}%: "${textOf(e, now)}"`);
    }
    const c = (e.textColor || Color.dynamic(new Color('#000'), new Color('#FFF'))).css();
    out.push(`<text x="${x}" y="${y + size * 0.95}" font-family="${FAMILY}" font-size="${size}" font-weight="${e.font.bold ? 700 : 400}" fill="${c.fill}" fill-opacity="${c.op}">${esc(t)}</text>`);
    return;
  }
  if (e.kind === 'image') {
    const iw = e.imageSize.width, ih = e.imageSize.height;
    if (iw > w + 0.5) issues.push(`IMAGE too wide: ${iw} > ${w.toFixed(0)}`);
    const sx = iw / e.image.size.width, sy = ih / e.image.size.height;
    out.push(`<g transform="translate(${x},${y}) scale(${sx},${sy})">${e.image.svg()}</g>`);
    return;
  }
  if (e.kind === 'spacer') return;
  const [t, l, b, r] = e.pad;
  const ix = x + l, iy = y + t, iw = w - l - r, ih = h - t - b;
  const kids = e.children.map((c) => intrinsic(c, now));
  const main = e.dir === 'h' ? 'w' : 'h';
  const used = kids.reduce((a, k) => a + (k.flex ? 0 : k[main]), 0);
  const flexN = kids.filter((k) => k.flex).length;
  const avail = (e.dir === 'h' ? iw : ih) - used;
  if (avail < -0.5) issues.push(`OVERFLOW ${e.kind} ${e.dir}: content ${used.toFixed(0)} > ${(e.dir === 'h' ? iw : ih).toFixed(0)}`);
  const flexLen = flexN ? Math.max(0, avail) / flexN : 0;
  // без гнучких спейсерів контент центрується (як у WidgetKit)
  let pos = flexN ? 0 : Math.max(0, avail) / 2;
  e.children.forEach((c, i) => {
    const k = kids[i];
    let len = k.flex ? flexLen : k[main];
    if (e.dir === 'h') {
      // текст у горизонтальному стеку стискається, якщо не влазить
      const remainingFixed = kids.slice(i + 1).reduce((a, kk) => a + (kk.flex ? 0 : kk.w), 0);
      if (c.kind === 'text' || c.kind === 'date') len = Math.min(len, Math.max(0, iw - pos - remainingFixed));
      const cy = e.align === 'center' ? iy + (ih - k.h) / 2 : e.align === 'bottom' ? iy + ih - k.h : iy;
      render(c, ix + pos, cy, len, k.h, now, out, issues);
    } else {
      // ListWidget / вертикальний стек: вирівнювання по лівому краю; стеки — на всю ширину
      const cw = c.kind === 'stack' ? iw : Math.min(k.w, iw);
      render(c, ix, iy + pos, cw, len, now, out, issues);
    }
    pos += len;
  });
}

export function widgetToSVG(widget, now, { dark = false, size = MEDIUM } = {}) {
  const prev = state.dark; state.dark = dark;
  const out = []; const issues = [];
  // стек із гнучким спейсером займає всю ширину
  render(widget, 0, 0, size.w, size.h, now, out, issues);
  const bg = widget.backgroundColor.css();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size.w}" height="${size.h}" viewBox="0 0 ${size.w} ${size.h}">` +
    `<clipPath id="c"><rect width="${size.w}" height="${size.h}" rx="22"/></clipPath><g clip-path="url(#c)">` +
    `<rect width="${size.w}" height="${size.h}" fill="${bg.fill}"/>${out.join('')}</g></svg>`;
  state.dark = prev;
  return { svg, issues };
}

// ── other APIs ──
export class Request {
  constructor(url) { this.url = url; this.headers = {}; this.timeoutInterval = 60; this.response = null; }
  async loadJSON() {
    state.requests.push(this.url);
    if (state.routes) {
      const r = await state.routes(this.url);
      this.response = { statusCode: r.status ?? 200 };
      if (typeof r.body === 'string') return JSON.parse(r.body);
      return structuredClone(r.body);
    }
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), this.timeoutInterval * 1000);
    try {
      const res = await fetch(this.url, { headers: this.headers, signal: ctl.signal });
      this.response = { statusCode: res.status };
      const txt = await res.text();
      return JSON.parse(txt);
    } finally { clearTimeout(t); }
  }
  async loadString() {
    state.requests.push(this.url);
    if (!state.routes) throw new Error('loadString needs routes');
    const r = await state.routes(this.url);
    this.response = { statusCode: r.status ?? 200 };
    return typeof r.body === 'string' ? r.body : JSON.stringify(r.body);
  }
}

const fmInstance = {
  documentsDirectory: () => state.docDir,
  libraryDirectory: () => state.libDir,
  createDirectory: (p, deep) => fs.mkdirSync(p, { recursive: !!deep }),
  remove: (p) => fs.rmSync(p, { recursive: true, force: true }),
  joinPath: (a, b) => path.join(a, b),
  fileExists: (p) => fs.existsSync(p),
  readString: (p) => fs.readFileSync(p, 'utf8'),
  writeString: (p, s) => fs.writeFileSync(p, s),
};
export const FileManager = { local: () => fmInstance, iCloud: () => fmInstance };

export const Keychain = {
  contains: (k) => state.keychain.has(k),
  get: (k) => { if (!state.keychain.has(k)) throw new Error('no key'); return state.keychain.get(k); },
  set: (k, v) => state.keychain.set(k, String(v)),
  remove: (k) => state.keychain.delete(k),
};

export class Alert {
  constructor() { this.actions = []; this.fields = []; this.cancel = null; }
  addAction(t) { this.actions.push(t); }
  addDestructiveAction(t) { this.actions.push(t); }
  addCancelAction(t) { this.cancel = t; }
  addTextField(ph, v = '') { this.fields.push({ ph, v }); }
  textFieldValue(i) { return this.fields[i].v; }
  async present() { return this._answer(); }
  async presentAlert() { return this._answer(); }
  async presentSheet() { return this._answer(); }
  _answer() {
    const fn = state.alerts.shift();
    state.alertLog.push({ title: this.title, message: this.message, actions: this.actions.slice() });
    if (!fn) throw new Error(`Unexpected alert: ${this.title}`);
    const a = fn(this);
    if (typeof a === 'object') { (a.fields || []).forEach((v, i) => { this.fields[i].v = v; }); return a.index; }
    return a;
  }
}

export function install(g = globalThis, { runsInWidget = true, widgetParameter = null } = {}) {
  Object.assign(g, { Color, Font, Size, Point, Rect, Path, DrawContext, ListWidget, Request, FileManager, Keychain, Alert });
  g.Device = { language: () => state.language, locale: () => state.language + '_UA' };
  g.config = { runsInWidget, runsInApp: !runsInWidget, widgetFamily: runsInWidget ? 'medium' : null };
  g.args = { widgetParameter };
  g.Script = { setWidget: (w) => { state.setWidget = w; }, complete: () => {} };
  g.console = Object.assign(Object.create(console), { log: (...a) => state.logs.push(a.join(' ')), warn: (...a) => state.logs.push('WARN ' + a.join(' ')) });
}
