// Variables used by Scriptable.
// These must be at the top of the file. Do not edit.
// icon-color: yellow; icon-glyph: bolt;
/*LIGHTBAR_CORE*/

/*
 * Lightbar — віджет графіка відключень світла в Києві для Scriptable (розмір Medium, 2×1).
 *
 * Дані: графіки ДТЕК Київські електромережі (ті самі, що в «Київ Цифровому»).
 *   1) Yasno API (app.yasno.ua): офіційний публічний API групи ДТЕК, без авторизації.
 *   2) Резерв: дзеркало сайту ДТЕК на GitHub (Baskerville42/outage-data-ua), оновлюється щогодини.
 *   3) Без мережі: останній збережений графік із кешу на телефоні.
 *
 * Налаштування: запустіть скрипт у Scriptable → «Знайти групу за адресою».
 * Або в параметрі віджета (Edit Widget → Parameter) вкажіть номер групи, напр. 20.1.
 */

const CFG = {
  version: '1.0.0',
  regionId: 25, // Київ
  dsoId: 902,   // ДТЕК Київські електромережі
  yasnoBase: 'https://app.yasno.ua/api/blackout-service/public/shutdowns',
  dtekMirrorUrl: 'https://raw.githubusercontent.com/Baskerville42/outage-data-ua/main/data/kyiv.json',
  tapUrl: 'https://www.dtek-kem.com.ua/ua/shutdowns',
  keychainKey: 'lightbar_group',
  legacyKeychainKey: 'kyiv_svitlo_group',
  cacheFile: 'lightbar-cache.json',
  timeoutSec: 8,
  refreshMin: 15,
};

const COLORS = {
  bg: '#1C1C1E',
  text: '#FFFFFF',
  muted: '#8E8E93',
  on: '#30D158',
  off: '#FF453A',
  maybe: '#FF9F0A',
  unknown: '#8E8E93',
  track: '#2C2C2E',
  hatch: '#48484A',
  warn: '#FF9F0A',
};

const MIN = 60 * 1000;
const DAY_MIN = 24 * 60;

// ───────────────────────── утиліти ─────────────────────────

function pad2(n) { return String(n).padStart(2, '0'); }

function dateKey(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function addDaysKey(key, days) {
  const [y, m, d] = key.split('-').map(Number);
  return dateKey(new Date(y, m - 1, d + days));
}

// Хвилини від початку доби (київський час) → Date за годинником телефону, з урахуванням переходу на літній час.
function wallTime(key, minutes) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d, 0, minutes);
}

function fmtTime(d) { return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }

function fmtDur(ms) {
  const total = Math.max(0, Math.round(ms / MIN));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h} год ${m} хв`;
  if (h) return `${h} год`;
  return `${m} хв`;
}

// «завтра » / «13.12 » / «» для моменту початку
function dayPrefix(date, now) {
  const k = dateKey(date);
  if (k === dateKey(now)) return '';
  if (k === addDaysKey(dateKey(now), 1)) return 'завтра ';
  return `${pad2(date.getDate())}.${pad2(date.getMonth() + 1)} `;
}

// Для моменту закінчення: 00:00 наступної доби — це ще «сьогодні о 00:00».
function endPrefix(date, now) { return dayPrefix(new Date(date.getTime() - 1), now); }

function normalizeGroup(raw) {
  if (raw == null) return null;
  const s = String(raw).trim().toUpperCase().replace(/^GPV/, '').replace(',', '.');
  const m = s.match(/^(\d{1,2})(?:\.(\d))?$/);
  if (!m) return null;
  return `${Number(m[1])}.${m[2] || '1'}`;
}

function earliest(a, b) { return a < b ? a : b; }

// ───────────────────────── нормалізація даних ─────────────────────────
// Внутрішній формат:
// { source, group, fetchedAt, updatedAt, days: [{ date:'YYYY-MM-DD', status, slots:[{start,end,type:'off'|'maybe'}] }] }
// status: ScheduleApplies | NoOutages | WaitingForSchedule | EmergencyShutdowns

class GroupNotFoundError extends Error {}

function mergeSlots(slots) {
  const sorted = slots.slice().sort((a, b) => a.start - b.start);
  const out = [];
  for (const s of sorted) {
    const last = out[out.length - 1];
    if (last && last.type === s.type && s.start <= last.end) last.end = Math.max(last.end, s.end);
    else out.push({ ...s });
  }
  return out;
}

function normalizeYasno(json, group) {
  if (!json || typeof json !== 'object' || Array.isArray(json)) throw new Error('Yasno: неочікуваний формат');
  const g = json[group];
  if (!g) {
    if (Object.keys(json).length > 0) throw new GroupNotFoundError(`Групу ${group} не знайдено`);
    throw new Error('Yasno: порожня відповідь');
  }
  const days = [];
  for (const key of ['today', 'tomorrow']) {
    const d = g[key];
    if (!d || typeof d.date !== 'string') continue;
    const slots = (d.slots || [])
      .filter((s) => s && s.type !== 'NotPlanned')
      .map((s) => ({ start: Number(s.start), end: Number(s.end), type: s.type === 'Definite' ? 'off' : 'maybe' }))
      .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start);
    days.push({ date: d.date.slice(0, 10), status: d.status || 'ScheduleApplies', slots: mergeSlots(slots) });
  }
  if (!days.length) throw new Error('Yasno: немає днів у графіку');
  return { source: 'Yasno', group, updatedAt: g.updatedOn || null, days };
}

const DTEK_HALVES = {
  yes: ['on', 'on'],
  no: ['off', 'off'],
  first: ['off', 'on'],
  second: ['on', 'off'],
  maybe: ['maybe', 'maybe'],
  mfirst: ['maybe', 'on'],
  msecond: ['on', 'maybe'],
};

function normalizeDtek(json, group) {
  const data = json && json.fact && json.fact.data;
  if (!data || typeof data !== 'object') throw new Error('ДТЕК: неочікуваний формат');
  const days = [];
  for (const ts of Object.keys(data).sort()) {
    const hours = data[ts] && data[ts][`GPV${group}`];
    if (!hours) continue;
    // ts — північ за Києвом (UTC+2/UTC+3); +3 год дає ту саму календарну дату в UTC
    const date = new Date((Number(ts) + 3 * 3600) * 1000).toISOString().slice(0, 10);
    const slots = [];
    for (let h = 1; h <= 24; h++) {
      const halves = DTEK_HALVES[hours[String(h)]] || ['on', 'on'];
      halves.forEach((t, i) => {
        if (t === 'on') return;
        const start = (h - 1) * 60 + i * 30;
        slots.push({ start, end: start + 30, type: t });
      });
    }
    days.push({ date, status: 'ScheduleApplies', slots: mergeSlots(slots) });
  }
  if (!days.length) throw new GroupNotFoundError(`Групу ${group} не знайдено`);
  return { source: 'ДТЕК', group, updatedAt: json.lastUpdated || null, days };
}

// ───────────────────────── розрахунок стану ─────────────────────────

const KNOWN = new Set(['ScheduleApplies', 'NoOutages']);

// Абсолютні інтервали відключень від сьогодні, поки графік відомий; horizonEnd — кінець відомого графіка.
function buildIntervals(model, todayKey) {
  const byDate = Object.fromEntries(model.days.map((d) => [d.date, d]));
  const intervals = [];
  let key = todayKey;
  let horizonEnd = null;
  for (let i = 0; i < 3; i++) {
    const day = byDate[key];
    if (!day || !KNOWN.has(day.status)) break;
    if (day.status === 'ScheduleApplies') {
      for (const s of day.slots) intervals.push({ start: wallTime(key, s.start), end: wallTime(key, s.end), type: s.type });
    }
    horizonEnd = wallTime(key, DAY_MIN);
    key = addDaysKey(key, 1);
  }
  intervals.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && last.type === iv.type && iv.start <= last.end) {
      if (iv.end > last.end) last.end = iv.end;
    } else merged.push({ ...iv });
  }
  return { intervals: merged, horizonEnd };
}

// Періоди від «зараз» до кінця відомого графіка: [{type:'on'|'off'|'maybe', start, end, open}]
// open = період доходить до кінця відомого графіка, тож його справжній кінець ще невідомий.
function buildPeriods(intervals, horizonEnd, now) {
  const periods = [];
  let t = now;
  for (const iv of intervals) {
    if (iv.end <= now) continue;
    if (iv.start > t) periods.push({ type: 'on', start: t, end: iv.start });
    periods.push({ type: iv.type, start: iv.start, end: iv.end });
    t = iv.end;
  }
  if (t < horizonEnd) periods.push({ type: 'on', start: t, end: horizonEnd });
  periods.forEach((p) => { p.open = p.end >= horizonEnd; });
  return periods;
}

function computeState(model, now) {
  const todayKey = dateKey(now);
  const today = model.days.find((d) => d.date === todayKey);
  if (!today) return { state: 'unknown', reason: 'nodata' };
  if (today.status === 'EmergencyShutdowns') return { state: 'emergency' };
  if (today.status === 'WaitingForSchedule') return { state: 'unknown', reason: 'waiting' };
  if (!KNOWN.has(today.status)) return { state: 'unknown', reason: 'status', status: today.status };

  const { intervals, horizonEnd } = buildIntervals(model, todayKey);
  const periods = buildPeriods(intervals, horizonEnd, now);
  const knowsTomorrow = horizonEnd > wallTime(todayKey, DAY_MIN);
  const current = periods[0];
  return { state: current.type, current, next: periods[1] || null, horizonEnd, knowsTomorrow };
}

// ───────────────────────── модель відображення ─────────────────────────

const TYPE_UI = {
  on: { title: 'Світло є', color: COLORS.on, next: 'Далі світло' },
  off: { title: 'Світла немає', color: COLORS.off, next: 'Далі без світла' },
  maybe: { title: 'Можливо вимкнуть', color: COLORS.maybe, next: 'Далі можуть вимкнути' },
};

function statusBar(model, key) {
  const d = model && model.days.find((x) => x.date === key);
  if (!d) return { status: 'missing', slots: [] };
  return { status: d.status, slots: d.slots };
}

function nextRow(p, now) {
  const ui = TYPE_UI[p.type];
  let detail;
  if (p.open) {
    detail = `з ${dayPrefix(p.start, now)}${fmtTime(p.start)} · ${p.type === 'on' ? 'відключень не заплановано' : 'кінець ще невідомий'}`;
  } else {
    detail = `${dayPrefix(p.start, now)}${fmtTime(p.start)}–${fmtTime(p.end)} · ${fmtDur(p.end - p.start)}`;
  }
  return { color: ui.color, label: ui.next, detail };
}

// Вигляд віджета:
// {kind, group, title, titleColor, until, left:{text}|{countdownTo}, next:{color,label,detail}|null, meta, warn, bars, refreshAt}
function makeView(ctx) {
  const { model, now, group, offline, error } = ctx;
  const v = {
    kind: 'unknown',
    group,
    title: '',
    titleColor: COLORS.unknown,
    until: '',
    left: null,
    next: null,
    meta: '',
    warn: false,
    bars: null,
    refreshAt: new Date(now.getTime() + CFG.refreshMin * MIN),
  };

  if (!group) {
    v.kind = 'setup';
    v.title = 'Оберіть адресу';
    v.left = { text: 'Відкрийте Lightbar у застосунку Scriptable' };
    v.next = { color: COLORS.muted, label: 'або', detail: 'вкажіть групу в параметрі віджета, напр. 20.1' };
    return v;
  }
  if (!model) {
    v.kind = 'error';
    v.title = 'Немає даних';
    v.left = { text: error || 'Не вдалося завантажити графік' };
    v.next = { color: COLORS.muted, label: 'Спробую ще раз', detail: 'за кілька хвилин' };
    v.refreshAt = new Date(now.getTime() + 5 * MIN);
    return v;
  }

  const todayKey = dateKey(now);
  v.bars = [
    { label: 'Сьогодні', ...statusBar(model, todayKey), isToday: true },
    { label: 'Завтра', ...statusBar(model, addDaysKey(todayKey, 1)), isToday: false },
  ];
  const fetched = model.fetchedAt ? fmtTime(new Date(model.fetchedAt)) : '';
  v.warn = !!offline;
  v.meta = offline ? `офлайн · ${fetched}` : `${model.source}${fetched ? ' · ' + fetched : ''}`;

  const st = computeState(model, now);
  v.st = st;

  if (st.state === 'on' || st.state === 'off' || st.state === 'maybe') {
    const cur = st.current;
    const ui = TYPE_UI[cur.type];
    v.kind = cur.type;
    v.title = ui.title;
    v.titleColor = ui.color;
    if (cur.open) {
      if (cur.type === 'on') {
        v.until = '';
        v.left = { text: st.knowsTomorrow ? 'відключень більше не заплановано' : 'сьогодні відключень більше немає' };
        if (!st.knowsTomorrow) v.next = { color: COLORS.muted, label: 'Завтра', detail: 'графік ще не опубліковано' };
      } else {
        v.until = `з ${dayPrefix(cur.start, now)}${fmtTime(cur.start)}`;
        v.left = { text: 'кінець ще невідомий' };
        if (!st.knowsTomorrow) v.next = { color: COLORS.muted, label: 'Завтра', detail: 'графік ще не опубліковано' };
      }
    } else {
      v.until = `до ${endPrefix(cur.end, now)}${fmtTime(cur.end)}`;
      v.left = { countdownTo: cur.end, text: `ще ${fmtDur(cur.end - now)}` };
      if (st.next) v.next = nextRow(st.next, now);
      v.refreshAt = earliest(v.refreshAt, new Date(cur.end.getTime() + MIN));
    }
  } else if (st.state === 'emergency') {
    v.kind = 'emergency';
    v.title = 'Аварійні відключення';
    v.titleColor = COLORS.off;
    v.left = { text: 'графік зараз не діє' };
    v.next = { color: COLORS.off, label: 'Світло можуть вимкнути', detail: 'будь-коли' };
  } else {
    v.kind = 'unknown';
    v.title = st.reason === 'waiting' ? 'Графіка ще немає' : 'Немає даних';
    v.left = { text: st.reason === 'waiting' ? 'чекаємо графік на сьогодні' : st.reason === 'status' ? `статус: ${st.status}` : 'дані застарілі, оновлю пізніше' };
  }
  return v;
}

// ───────────────────────── мережа і кеш ─────────────────────────

async function httpJSON(url) {
  const r = new Request(url);
  r.timeoutInterval = CFG.timeoutSec;
  r.headers = { Accept: 'application/json' };
  const json = await r.loadJSON();
  const code = r.response && r.response.statusCode;
  if (code && code >= 400) throw new Error(`HTTP ${code}`);
  return json;
}

function cachePath() {
  const fm = FileManager.local();
  return fm.joinPath(fm.documentsDirectory(), CFG.cacheFile);
}

function readCache(group) {
  try {
    const fm = FileManager.local();
    const p = cachePath();
    if (!fm.fileExists(p)) return null;
    const all = JSON.parse(fm.readString(p));
    const m = all && all[group];
    return m && Array.isArray(m.days) ? m : null;
  } catch (e) {
    return null;
  }
}

function writeCache(model) {
  try {
    const fm = FileManager.local();
    const p = cachePath();
    let all = {};
    if (fm.fileExists(p)) {
      try { all = JSON.parse(fm.readString(p)) || {}; } catch (e) { all = {}; }
    }
    all[model.group] = model;
    fm.writeString(p, JSON.stringify(all));
  } catch (e) {
    console.warn(`Кеш не записано: ${e}`);
  }
}

// Повертає { model, offline, error }
async function loadSchedule(group, now) {
  const errors = [];
  const sources = [
    { name: 'Yasno', url: `${CFG.yasnoBase}/regions/${CFG.regionId}/dsos/${CFG.dsoId}/planned-outages`, parse: normalizeYasno },
    { name: 'ДТЕК', url: CFG.dtekMirrorUrl, parse: normalizeDtek },
  ];
  let notFound = null;
  for (const src of sources) {
    try {
      const json = await httpJSON(src.url);
      const model = src.parse(json, group);
      model.fetchedAt = now.toISOString();
      if (!model.days.some((d) => d.date === dateKey(now))) throw new Error(`${src.name}: немає графіка на сьогодні`);
      writeCache(model);
      return { model, offline: false };
    } catch (e) {
      if (e instanceof GroupNotFoundError) notFound = e;
      errors.push(`${src.name}: ${e.message || e}`);
      console.warn(`${src.name} не відповів: ${e.message || e}`);
    }
  }
  const cached = readCache(group);
  if (cached) return { model: cached, offline: true, error: errors.join('; ') };
  return { model: null, offline: true, error: notFound ? notFound.message : 'Немає зʼєднання з сервером' };
}

// ───────────────────────── малювання ─────────────────────────

function roundedRect(ctx, x, y, w, h, r) {
  const p = new Path();
  p.addRoundedRect(new Rect(x, y, w, h), r, r);
  ctx.addPath(p);
  ctx.fillPath();
}

function newCtx(w, h) {
  const ctx = new DrawContext();
  ctx.size = new Size(w, h);
  ctx.opaque = false;
  ctx.respectScreenScale = true;
  return ctx;
}

// Блискавка (перекреслена, коли світла немає)
function iconImage(color, slashed) {
  const s = 24;
  const ctx = newCtx(s, s);
  const p = new Path();
  const pts = [[13, 2], [4, 14], [11, 14], [10, 22], [19, 10], [12, 10]];
  p.move(new Point(pts[0][0], pts[0][1]));
  pts.slice(1).forEach(([x, y]) => p.addLine(new Point(x, y)));
  p.closeSubpath();
  ctx.addPath(p);
  ctx.setFillColor(new Color(color));
  ctx.fillPath();
  if (slashed) {
    const l = new Path();
    l.move(new Point(3, 3));
    l.addLine(new Point(21, 21));
    ctx.addPath(l);
    ctx.setStrokeColor(new Color(COLORS.bg));
    ctx.setLineWidth(5);
    ctx.strokePath();
    ctx.addPath(l);
    ctx.setStrokeColor(new Color(color));
    ctx.setLineWidth(2.5);
    ctx.strokePath();
  }
  return ctx.getImage();
}

function dotImage(color) {
  const ctx = newCtx(8, 8);
  ctx.setFillColor(new Color(color));
  ctx.fillEllipse(new Rect(0.5, 0.5, 7, 7));
  return ctx.getImage();
}

// Діагональне штрихування в межах [x1, x2] (графіка ще немає)
function drawHatch(ctx, x, y, w, h, base, stripe) {
  ctx.setFillColor(new Color(base));
  roundedRect(ctx, x, y, w, h, 3);
  const p = new Path();
  const lo = x + 1.5;
  const hi = x + w - 1.5;
  for (let sx = x - h; sx < x + w; sx += 5.5) {
    // лінія з (sx, y+h) у (sx+h, y), обрізана по [lo, hi]
    let ax = sx; let ay = y + h; let bx = sx + h; let by = y;
    if (ax < lo) { ay -= lo - ax; ax = lo; }
    if (bx > hi) { by += bx - hi; bx = hi; }
    if (bx <= ax) continue;
    p.move(new Point(ax, ay));
    p.addLine(new Point(bx, by));
  }
  ctx.addPath(p);
  ctx.setStrokeColor(new Color(stripe));
  ctx.setLineWidth(1.5);
  ctx.strokePath();
}

// Сегменти смужки з проміжками 2pt між періодами
function drawBar(ctx, bar, x, y, w, h) {
  const xAt = (min) => x + (w * Math.min(Math.max(min, 0), DAY_MIN)) / DAY_MIN;
  if (bar.status === 'ScheduleApplies' || bar.status === 'NoOutages') {
    const raw = [];
    let t = 0;
    const slots = bar.status === 'ScheduleApplies' ? bar.slots : [];
    for (const s of slots) {
      if (s.start > t) raw.push({ a: t, b: s.start, c: COLORS.on });
      raw.push({ a: s.start, b: s.end, c: s.type === 'off' ? COLORS.off : COLORS.maybe });
      t = s.end;
    }
    if (t < DAY_MIN) raw.push({ a: t, b: DAY_MIN, c: COLORS.on });
    raw.forEach((s, i) => {
      const x1 = xAt(s.a) + (i > 0 ? 1 : 0);
      const x2 = xAt(s.b) - (i < raw.length - 1 ? 1 : 0);
      if (x2 - x1 < 0.5) return;
      ctx.setFillColor(new Color(s.c));
      roundedRect(ctx, x1, y, x2 - x1, h, Math.min(3, (x2 - x1) / 2));
    });
  } else if (bar.status === 'EmergencyShutdowns') {
    drawHatch(ctx, x, y, w, h, '#3A1A18', '#7A2A25');
  } else {
    drawHatch(ctx, x, y, w, h, COLORS.track, COLORS.hatch);
  }
}

function drawTimeline(view, now, width) {
  const H = 56;
  const labelW = 50;
  const barX = labelW;
  const barW = width - labelW;
  const rows = [{ y: 10, h: 12 }, { y: 28, h: 12 }];
  const ctx = newCtx(width, H);

  view.bars.forEach((bar, i) => {
    const { y, h } = rows[i];
    ctx.setFont(bar.isToday ? Font.semiboldSystemFont(10) : Font.mediumSystemFont(10));
    ctx.setTextColor(new Color(bar.isToday ? COLORS.text : COLORS.muted));
    ctx.setTextAlignedLeft();
    ctx.drawTextInRect(bar.label, new Rect(0, y + h / 2 - 7, labelW - 2, 14));
    drawBar(ctx, bar, barX, y, barW, h);

    if (bar.isToday) {
      const nx = barX + (barW * (now.getHours() * 60 + now.getMinutes())) / DAY_MIN;
      // минуле затемнене
      ctx.setFillColor(new Color(COLORS.bg, 0.62));
      ctx.fillRect(new Rect(barX, y, Math.max(0, nx - barX), h));
      // маркер «зараз»: риска з кружечком зверху
      const bx1 = Math.max(barX, nx - 3);
      ctx.setFillColor(new Color(COLORS.bg));
      ctx.fillRect(new Rect(bx1, y - 3, Math.min(width, nx + 3) - bx1, h + 6));
      ctx.setFillColor(new Color(COLORS.text));
      roundedRect(ctx, nx - 1.25, y - 3, 2.5, h + 6, 1.25);
      ctx.setFillColor(new Color(COLORS.bg));
      ctx.fillEllipse(new Rect(nx - 6, y - 10, 12, 12));
      ctx.setFillColor(new Color(COLORS.text));
      ctx.fillEllipse(new Rect(nx - 4, y - 8, 8, 8));
    }
  });

  ctx.setFont(Font.mediumSystemFont(9));
  ctx.setTextColor(new Color(COLORS.muted));
  const ly = rows[1].y + rows[1].h + 4;
  ['00', '06', '12', '18', '24'].forEach((t, i) => {
    const w = 16;
    const cx = barX + (barW * i) / 4;
    if (i === 0) { ctx.setTextAlignedLeft(); ctx.drawTextInRect(t, new Rect(barX, ly, w, 11)); }
    else if (i === 4) { ctx.setTextAlignedRight(); ctx.drawTextInRect(t, new Rect(width - w, ly, w, 11)); }
    else { ctx.setTextAlignedCenter(); ctx.drawTextInRect(t, new Rect(cx - w / 2, ly, w, 11)); }
  });
  return ctx.getImage();
}

function useLiveCountdown() {
  try { return String(Device.language()).toLowerCase().startsWith('uk'); } catch (e) { return false; }
}

function addText(stack, text, font, color, opts = {}) {
  const t = stack.addText(text);
  t.font = font;
  t.textColor = new Color(color);
  t.lineLimit = 1;
  if (opts.scale) t.minimumScaleFactor = opts.scale;
  return t;
}

function buildWidget(view, now) {
  const w = new ListWidget();
  w.backgroundColor = new Color(COLORS.bg);
  w.setPadding(12, 15, 10, 15);
  w.url = CFG.tapUrl;
  w.refreshAfterDate = view.refreshAt;

  // Рядок 1: блискавка · група … джерело й час оновлення
  const head = w.addStack();
  head.layoutHorizontally();
  head.centerAlignContent();
  const ic = head.addImage(iconImage(view.titleColor, view.kind === 'off' || view.kind === 'emergency'));
  ic.imageSize = new Size(12, 12);
  head.addSpacer(5);
  addText(head, view.group ? `Група ${view.group}` : 'Lightbar', Font.semiboldSystemFont(12), COLORS.muted);
  head.addSpacer();
  if (view.meta) addText(head, view.meta, Font.mediumSystemFont(10), view.warn ? COLORS.warn : COLORS.muted);

  w.addSpacer(3);

  // Рядок 2: стан + до коли
  const titleRow = w.addStack();
  titleRow.layoutHorizontally();
  titleRow.bottomAlignContent();
  addText(titleRow, view.title, Font.boldSystemFont(22), view.titleColor, { scale: 0.7 });
  if (view.until) {
    titleRow.addSpacer(8);
    const u = addText(titleRow, view.until, Font.semiboldSystemFont(14), COLORS.text);
    u.minimumScaleFactor = 0.8;
  }
  titleRow.addSpacer();

  // Рядок 3: скільки лишилось
  if (view.left) {
    const leftRow = w.addStack();
    leftRow.layoutHorizontally();
    if (view.left.countdownTo && useLiveCountdown()) {
      addText(leftRow, 'ще ', Font.mediumSystemFont(12), COLORS.muted);
      const d = leftRow.addDate(view.left.countdownTo);
      d.applyRelativeStyle();
      d.font = Font.mediumSystemFont(12);
      d.textColor = new Color(COLORS.muted);
      d.lineLimit = 1;
    } else {
      addText(leftRow, view.left.text, Font.mediumSystemFont(12), COLORS.muted, { scale: 0.85 });
    }
    leftRow.addSpacer();
  }

  // Рядок 4: що далі
  if (view.next) {
    w.addSpacer(4);
    const nr = w.addStack();
    nr.layoutHorizontally();
    nr.centerAlignContent();
    const dot = nr.addImage(dotImage(view.next.color));
    dot.imageSize = new Size(7, 7);
    nr.addSpacer(6);
    addText(nr, view.next.label, Font.semiboldSystemFont(11), COLORS.text);
    nr.addSpacer(5);
    addText(nr, view.next.detail, Font.mediumSystemFont(11), COLORS.muted, { scale: 0.8 });
    nr.addSpacer();
  }

  w.addSpacer();

  if (view.bars) {
    const img = w.addImage(drawTimeline(view, now, 299));
    img.imageSize = new Size(299, 56);
  }
  return w;
}

// ───────────────────────── налаштування в застосунку ─────────────────────────

async function pick(title, message, options, cancel = 'Скасувати') {
  const a = new Alert();
  a.title = title;
  if (message) a.message = message;
  options.forEach((o) => a.addAction(o));
  a.addCancelAction(cancel);
  const i = await a.presentSheet();
  return i < 0 ? -1 : i;
}

async function ask(title, message, placeholder, value = '') {
  const a = new Alert();
  a.title = title;
  if (message) a.message = message;
  a.addTextField(placeholder, value);
  a.addAction('OK');
  a.addCancelAction('Скасувати');
  const i = await a.presentAlert();
  if (i < 0) return null;
  return a.textFieldValue(0).trim();
}

async function info(title, message) {
  const a = new Alert();
  a.title = title;
  a.message = message;
  a.addAction('OK');
  await a.presentAlert();
}

function q(params) {
  return Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
}

async function findGroupByAddress() {
  const base = { regionId: CFG.regionId, dsoId: CFG.dsoId };
  let street = null;
  while (!street) {
    const s = await ask('Вулиця', 'Введіть частину назви вулиці (без «вул.»)', 'напр. Хрещатик');
    if (s == null) return null;
    if (s.length < 2) continue;
    let list = [];
    try {
      list = await httpJSON(`${CFG.yasnoBase}/addresses/v2/streets?${q({ ...base, query: s })}`);
    } catch (e) {
      await info('Немає зʼєднання', String(e.message || e));
      return null;
    }
    if (!Array.isArray(list) || !list.length) { await info('Нічого не знайдено', `За запитом «${s}» вулиць немає. Спробуйте інакше.`); continue; }
    const shown = list.slice(0, 30);
    const i = await pick('Оберіть вулицю', list.length > 30 ? `Показано 30 з ${list.length}. Уточніть запит, якщо потрібної немає.` : '', shown.map((x) => x.value), 'Інший запит');
    if (i >= 0) street = shown[i];
  }

  let house = null;
  while (!house) {
    const h = await ask('Будинок', street.value, 'напр. 12');
    if (h == null) return null;
    if (!h) continue;
    let list = [];
    try {
      list = await httpJSON(`${CFG.yasnoBase}/addresses/v2/houses?${q({ ...base, streetId: street.id, query: h })}`);
    } catch (e) {
      await info('Немає зʼєднання', String(e.message || e));
      return null;
    }
    if (!Array.isArray(list) || !list.length) { await info('Нічого не знайдено', `Будинку «${h}» на ${street.value} немає в базі.`); continue; }
    const norm = (x) => x.toLowerCase().replace(/\s/g, '');
    list.sort((a, b) => (norm(b.value) === norm(h)) - (norm(a.value) === norm(h)));
    const shown = list.slice(0, 30);
    const i = await pick('Оберіть будинок', street.value, shown.map((x) => x.value), 'Інший номер');
    if (i >= 0) house = shown[i];
  }

  try {
    const r = await httpJSON(`${CFG.yasnoBase}/addresses/v2/group?${q({ ...base, streetId: street.id, houseId: house.id })}`);
    const group = normalizeGroup(`${r.group}.${r.subgroup || 1}`);
    if (!group) throw new Error('сервер не повернув групу');
    Keychain.set(CFG.keychainKey, group);
    await info(`Група ${group}`, `${street.value}, ${house.value}\n\nЗбережено. Тепер додайте на головний екран віджет Scriptable розміру Medium і оберіть у ньому Lightbar.`);
    return group;
  } catch (e) {
    await info('Не вдалося визначити групу', String(e.message || e));
    return null;
  }
}

async function enterGroupManually(current) {
  const s = await ask('Номер групи', 'Як у «Київ Цифровому» або на сайті ДТЕК, напр. 20.1', '20.1', current || '');
  if (s == null) return null;
  const g = normalizeGroup(s);
  if (!g) { await info('Невірний формат', 'Введіть номер на кшталт 20.1'); return null; }
  Keychain.set(CFG.keychainKey, g);
  return g;
}

function storedGroup() {
  for (const k of [CFG.keychainKey, CFG.legacyKeychainKey]) {
    if (Keychain.contains(k)) {
      const g = normalizeGroup(Keychain.get(k));
      if (g) return g;
    }
  }
  return null;
}

// ───────────────────────── main ─────────────────────────

async function render(group) {
  const now = new Date();
  let res = { model: null, offline: false };
  if (group) res = await loadSchedule(group, now);
  const view = makeView({ model: res.model, now, group, offline: res.offline && !!res.model, error: res.error });
  return { widget: buildWidget(view, now), view, res };
}

async function main() {
  const paramGroup = normalizeGroup(typeof args !== 'undefined' ? args.widgetParameter : null);
  if (config.runsInWidget) {
    const { widget } = await render(paramGroup || storedGroup());
    Script.setWidget(widget);
    Script.complete();
    return;
  }

  for (;;) {
    const current = paramGroup || storedGroup();
    const loaderInfo = typeof globalThis.__LIGHTBAR_LOADER__ === 'object' ? ` · автооновлення увімкнено` : '';
    const i = await pick('Lightbar', `${current ? `Ваша група: ${current}` : 'Адресу ще не обрано'}\nВерсія ${CFG.version}${loaderInfo}`, [
      'Показати віджет',
      'Знайти групу за адресою',
      'Ввести номер групи вручну',
    ], 'Закрити');
    if (i === 0) {
      const { widget, res } = await render(current);
      if (res.error) console.warn(res.error);
      await widget.presentMedium();
    } else if (i === 1) {
      await findGroupByAddress();
    } else if (i === 2) {
      await enterGroupManually(current);
    } else break;
  }
  Script.complete();
}

if (typeof globalThis.__LIGHTBAR_TEST__ === 'object') {
  Object.assign(globalThis.__LIGHTBAR_TEST__, {
    CFG, normalizeGroup, normalizeYasno, normalizeDtek, mergeSlots, computeState, makeView, buildPeriods,
    buildIntervals, loadSchedule, render, main, fmtDur, wallTime, dateKey, GroupNotFoundError, buildWidget, drawTimeline,
  });
} else {
  await main();
}
