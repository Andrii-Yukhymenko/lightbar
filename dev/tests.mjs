// Запуск: cd dev && npm test
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { Resvg } from '@resvg/resvg-js';
import * as M from './scriptable-mock.mjs';

const realConsole = globalThis.console;
const SCRIPT = process.argv[2];
const OUT = process.argv[3];
const FIX = process.argv[4]; // dir with yasno.json & gh.json snapshots
fs.mkdirSync(OUT, { recursive: true });

M.install(globalThis, { runsInWidget: true });
globalThis.__LIGHTBAR_TEST__ = {};
const modPath = path.join(OUT, 'script-under-test.mjs');
fs.writeFileSync(modPath, fs.readFileSync(SCRIPT, 'utf8'));
await import(modPath);
const S = globalThis.__LIGHTBAR_TEST__;

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; realConsole.log(`  ✓ ${name}`); }
  catch (e) { failed++; realConsole.log(`  ✗ ${name}\n      ${e.stack.split('\n').slice(0, 4).join('\n      ')}`); }
}
const at = (key, hhmm) => { const [y, m, d] = key.split('-').map(Number); const [h, mi] = hhmm.split(':').map(Number); return new Date(y, m - 1, d, h, mi); };
const T = '2026-12-11', T1 = '2026-12-12', Y = '2026-12-10';

function yasnoFixture({ today = T, tomorrow = T1, groups = {} } = {}) {
  // groups: { '1.1': { today: {status, slots:[[s,e,type?]]}, tomorrow: {...} } }
  const mk = (date, d) => ({
    date: `${date}T00:00:00+02:00`,
    status: d.status ?? 'ScheduleApplies',
    slots: (d.slots || []).map(([start, end, type = 'Definite']) => ({ start, end, type })),
  });
  const out = {};
  for (const [g, v] of Object.entries(groups)) out[g] = { today: mk(today, v.today || {}), tomorrow: mk(tomorrow, v.tomorrow || { status: 'WaitingForSchedule' }), updatedOn: '2026-12-10T20:00:01+00:00' };
  return out;
}
const G11 = { today: { slots: [[240, 570], [810, 1200]] } };

function render(name, view, now) {
  const w = S.buildWidget(view, now);
  const res = [];
  for (const dark of [false, true]) {
    const { svg, issues } = M.widgetToSVG(w, now, { dark });
    const png = new Resvg(svg, { fitTo: { mode: 'zoom', value: 3 }, font: { fontFiles: M.FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Liberation Sans' } }).render().asPng();
    fs.writeFileSync(path.join(OUT, `${name}${dark ? '-dark' : ''}.png`), png);
    res.push(...issues);
  }
  return [...new Set(res)];
}
function noLayoutIssues(name, view, now) {
  M.state.warnings.length = 0;
  const issues = render(name, view, now).filter((i) => !i.startsWith('SCALED'));
  const all = [...issues, ...M.state.warnings];
  assert.deepEqual(all, [], `layout issues in ${name}: ${JSON.stringify(all)}`);
}

realConsole.log('\n▸ normalizeGroup');
await test('різні формати', () => {
  const n = S.normalizeGroup;
  assert.equal(n('20.1'), '20.1'); assert.equal(n('20'), '20.1'); assert.equal(n('GPV7.2'), '7.2');
  assert.equal(n(' 3,2 '), '3.2'); assert.equal(n('gpv60.1'), '60.1');
  for (const bad of ['abc', '', null, undefined, '123', '1.22', '20.1.1']) assert.equal(n(bad), null, String(bad));
});

realConsole.log('\n▸ Парсинг реальних знімків API');
const yRaw = JSON.parse(fs.readFileSync(path.join(FIX, 'yasno.json'), 'utf8'));
const gRaw = JSON.parse(fs.readFileSync(path.join(FIX, 'gh.json'), 'utf8'));
await test('Yasno і ДТЕК-дзеркало дають однакові слоти для всіх 60 груп', () => {
  const groups = Object.keys(yRaw);
  assert.equal(groups.length, 60);
  for (const g of groups) {
    const a = S.normalizeYasno(yRaw, g), b = S.normalizeDtek(gRaw, g);
    const ad = a.days.find((d) => d.date === b.days[0].date);
    assert.ok(ad, `${g}: date mismatch ${a.days.map((d) => d.date)} vs ${b.days[0].date}`);
    assert.deepEqual(ad.slots, b.days[0].slots, `group ${g}`);
  }
});
await test('дата ДТЕК (unix-північ Києва) → правильна календарна дата', () => {
  assert.equal(S.normalizeDtek(gRaw, '1.1').days[0].date, '2026-12-11');
  // літній час: північ 2026-07-01 за Києвом = 2026-06-30T21:00Z
  const ts = Date.UTC(2026, 5, 30, 21) / 1000;
  const m = S.normalizeDtek({ fact: { data: { [ts]: { 'GPV1.1': { 1: 'no', 2: 'first' } } } } }, '1.1');
  assert.equal(m.days[0].date, '2026-07-01');
  assert.deepEqual(m.days[0].slots, [{ start: 0, end: 90, type: 'off' }]);
});
await test('ДТЕК: maybe/mfirst/msecond → "maybe"', () => {
  const m = S.normalizeDtek({ fact: { data: { 1796940000: { 'GPV1.1': { 3: 'mfirst', 4: 'maybe', 6: 'msecond', 7: 'second', 8: 'no' } } } } }, '1.1');
  assert.deepEqual(m.days[0].slots, [
    { start: 120, end: 150, type: 'maybe' }, { start: 180, end: 240, type: 'maybe' },
    { start: 330, end: 360, type: 'maybe' }, { start: 390, end: 480, type: 'off' }]);
});
await test('Неіснуюча група → GroupNotFoundError', () => {
  assert.throws(() => S.normalizeYasno(yRaw, '99.1'), S.GroupNotFoundError);
  assert.throws(() => S.normalizeDtek(gRaw, '99.1'), S.GroupNotFoundError);
});
await test('Сміттєві відповіді → помилка, не падіння', () => {
  for (const bad of [null, [], 'x', 42]) assert.throws(() => S.normalizeYasno(bad, '1.1'));
  for (const bad of [null, {}, { fact: {} }]) assert.throws(() => S.normalizeDtek(bad, '1.1'));
});

realConsole.log('\n▸ Розрахунок стану (група 1.1: 04:00–09:30, 13:30–20:00)');
const model = (fx, g = '1.1') => ({ ...S.normalizeYasno(fx, g), fetchedAt: at(T, '08:00').toISOString() });
const m11 = model(yasnoFixture({ groups: { '1.1': G11 } }));
// Текст, який бачить людина: «Заголовок | до … | ще … | Далі … деталь»
const txt = (v) => [v.title, v.until, v.left && v.left.text, v.next && `${v.next.label} ${v.next.detail}`].filter(Boolean).join(' | ');
const cases = [
  ['03:00 — світло є, далі відключення', '03:00', 'Світло є | до 04:00 | ще 1 год | Далі без світла 04:00–09:30 · 5 год 30 хв'],
  ['04:00 рівно — уже відключено', '04:00', 'Світла немає | до 09:30 | ще 5 год 30 хв | Далі світло 09:30–13:30 · 4 год'],
  ['05:00 — світла немає, далі світло', '05:00', 'Світла немає | до 09:30 | ще 4 год 30 хв | Далі світло 09:30–13:30 · 4 год'],
  ['09:30 рівно — світло вже є', '09:30', 'Світло є | до 13:30 | ще 4 год | Далі без світла 13:30–20:00 · 6 год 30 хв'],
  ['15:00 — останнє відключення, далі світло до кінця відомого', '15:00', 'Світла немає | до 20:00 | ще 5 год | Далі світло з 20:00 · відключень не заплановано'],
  ['21:00, завтра невідомо', '21:00', 'Світло є | сьогодні відключень більше немає | Завтра графік ще не опубліковано'],
];
for (const [name, hm, want] of cases) await test(name, () => {
  const now = at(T, hm); const v = S.makeView({ model: m11, now, group: '1.1' });
  assert.equal(txt(v), want); noLayoutIssues(`state-${hm.replace(':', '')}`, v, now);
});
await test('Живий відлік «ще …» прив’язаний до кінця поточного періоду', () => {
  const v = S.makeView({ model: m11, now: at(T, '03:00'), group: '1.1' });
  assert.equal(+v.left.countdownTo, +at(T, '04:00'));
});

await test('refreshAfterDate = момент зміни + 1 хв (якщо раніше 15 хв)', () => {
  const v = S.makeView({ model: m11, now: at(T, '03:50'), group: '1.1' });
  assert.equal(+v.refreshAt, +at(T, '04:01'));
  const v2 = S.makeView({ model: m11, now: at(T, '10:00'), group: '1.1' });
  assert.equal(+v2.refreshAt, +at(T, '10:15'));
});

// Дані як у макеті V3a: 00:00–03:00, 10:00–15:30, 18:30–24:00
const mDesign = (tomorrow) => model(yasnoFixture({ groups: { '20.1': { today: { slots: [[0, 180], [600, 930], [1110, 1440]] }, ...(tomorrow ? { tomorrow: { slots: [[0, 150], [540, 870], [1050, 1380]] } } : {}) } } }), '20.1');
await test('Макет: 16:10, завтра невідомо', () => {
  const now = at(T, '16:10'); const v = S.makeView({ model: mDesign(false), now, group: '20.1' });
  assert.equal(txt(v), 'Світло є | до 18:30 | ще 2 год 20 хв | Далі без світла з 18:30 · кінець ще невідомий');
  noLayoutIssues('design-on-waiting', v, now);
});
await test('Макет: 16:10, завтра відомо (злиття через північ)', () => {
  const now = at(T, '16:10'); const v = S.makeView({ model: mDesign(true), now, group: '20.1' });
  assert.equal(txt(v), 'Світло є | до 18:30 | ще 2 год 20 хв | Далі без світла 18:30–02:30 · 8 год');
  noLayoutIssues('design-on-published', v, now);
});
await test('Макет: 10:38, світла немає', () => {
  const now = at(T, '10:38'); const v = S.makeView({ model: mDesign(false), now, group: '20.1' });
  assert.equal(txt(v), 'Світла немає | до 15:30 | ще 4 год 52 хв | Далі світло 15:30–18:30 · 3 год');
  noLayoutIssues('design-off', v, now);
});
await test('Зараз відключення до 24:00, завтра невідомо → «з 18:30 · кінець ще невідомий»', () => {
  const now = at(T, '19:00'); const v = S.makeView({ model: mDesign(false), now, group: '20.1' });
  assert.equal(txt(v), 'Світла немає | з 18:30 | кінець ще невідомий | Завтра графік ще не опубліковано');
  assert.equal(v.left.countdownTo, undefined);
  noLayoutIssues('state-openended', v, now);
});
await test('Зараз відключення через північ, завтра відомо', () => {
  const now = at(T, '23:00'); const v = S.makeView({ model: mDesign(true), now, group: '20.1' });
  assert.equal(txt(v), 'Світла немає | до завтра 02:30 | ще 3 год 30 хв | Далі світло завтра 02:30–09:00 · 6 год 30 хв');
  noLayoutIssues('state-overnight', v, now);
});
await test('Наступне відключення завтра', () => {
  const m = model(yasnoFixture({ groups: { '1.1': { today: { slots: [[240, 570]] }, tomorrow: { slots: [[300, 600]] } } } }));
  const now = at(T, '22:00'); const v = S.makeView({ model: m, now, group: '1.1' });
  assert.equal(txt(v), 'Світло є | до завтра 05:00 | ще 7 год | Далі без світла завтра 05:00–10:00 · 5 год');
  noLayoutIssues('state-next-tomorrow', v, now);
});
await test('NoOutages сьогодні й завтра', () => {
  const m = model(yasnoFixture({ groups: { '1.1': { today: { status: 'NoOutages' }, tomorrow: { status: 'NoOutages' } } } }));
  const v = S.makeView({ model: m, now: at(T, '12:00'), group: '1.1' });
  assert.equal(txt(v), 'Світло є | відключень більше не заплановано');
  noLayoutIssues('state-nooutages', v, at(T, '12:00'));
});
await test('EmergencyShutdowns', () => {
  const m = model(yasnoFixture({ groups: { '1.1': { today: { status: 'EmergencyShutdowns' } } } }));
  const v = S.makeView({ model: m, now: at(T, '12:00'), group: '1.1' });
  assert.equal(txt(v), 'Аварійні відключення | графік зараз не діє | Світло можуть вимкнути будь-коли');
  noLayoutIssues('state-emergency', v, at(T, '12:00'));
});
await test('WaitingForSchedule сьогодні', () => {
  const m = model(yasnoFixture({ groups: { '1.1': { today: { status: 'WaitingForSchedule' } } } }));
  const v = S.makeView({ model: m, now: at(T, '12:00'), group: '1.1' });
  assert.equal(txt(v), 'Графіка ще немає | чекаємо графік на сьогодні');
  noLayoutIssues('state-waiting', v, at(T, '12:00'));
});
await test('Застарілий кеш (лише вчора) → «Немає даних»', () => {
  const m = model(yasnoFixture({ today: Y, tomorrow: T, groups: { '1.1': { today: { slots: [[0, 60]] }, tomorrow: { status: 'WaitingForSchedule' } } } }));
  const v = S.makeView({ model: m, now: at(T, '12:00'), group: '1.1' });
  assert.equal(v.title, 'Графіка ще немає');
  const m2 = model(yasnoFixture({ today: Y, tomorrow: Y, groups: { '1.1': { today: { slots: [[0, 60]] } } } }));
  assert.equal(S.makeView({ model: m2, now: at(T, '12:00'), group: '1.1' }).title, 'Немає даних');
});
await test('Кеш із учора, де «завтра» = сьогодні → працює, позначка офлайн', () => {
  const m = model(yasnoFixture({ today: Y, tomorrow: T, groups: { '1.1': { today: { slots: [[0, 60]] }, tomorrow: { slots: [[600, 720]] } } } }));
  const v = S.makeView({ model: m, now: at(T, '11:00'), group: '1.1', offline: true });
  assert.equal(txt(v), 'Світла немає | до 12:00 | ще 1 год | Далі світло з 12:00 · відключень не заплановано');
  assert.equal(v.warn, true); assert.equal(v.meta, 'офлайн · 08:00');
  noLayoutIssues('state-offline-cache', v, at(T, '11:00'));
});
await test('Можливе відключення (maybe)', () => {
  const m = model(yasnoFixture({ groups: { '1.1': { today: { slots: [[600, 720, 'Possible']] } } } }));
  const v = S.makeView({ model: m, now: at(T, '11:00'), group: '1.1' });
  assert.equal(v.title, 'Можливо вимкнуть');
  noLayoutIssues('state-maybe', v, at(T, '11:00'));
  const v2 = S.makeView({ model: m, now: at(T, '09:00'), group: '1.1' });
  assert.equal(txt(v2), 'Світло є | до 10:00 | ще 1 год | Далі можуть вимкнути 10:00–12:00 · 2 год');
  noLayoutIssues('state-maybe-next', v2, at(T, '09:00'));
});
await test('Без групи і без даних', () => {
  const v = S.makeView({ model: null, now: at(T, '12:00'), group: null });
  assert.equal(v.title, 'Оберіть адресу'); noLayoutIssues('state-nogroup', v, at(T, '12:00'));
  const v2 = S.makeView({ model: null, now: at(T, '12:00'), group: '1.1', error: 'Немає зʼєднання з сервером' });
  assert.equal(v2.title, 'Немає даних'); noLayoutIssues('state-noconn', v2, at(T, '12:00'));
});
await test('Перехід на літній час (29.03.2026): 04:00 за годинником', () => {
  const fx = yasnoFixture({ today: '2026-03-29', tomorrow: '2026-03-30', groups: { '1.1': { today: { slots: [[120, 300]] } } } });
  const m = model(fx);
  const st = S.computeState(m, at('2026-03-29', '04:30'));
  assert.equal(st.state, 'off'); assert.equal(st.current.end.getHours(), 5); assert.equal(st.current.end.getMinutes(), 0);
  const fx2 = yasnoFixture({ today: '2026-10-25', tomorrow: '2026-10-26', groups: { '1.1': { today: { slots: [[240, 360]] } } } });
  const st2 = S.computeState(model(fx2), at('2026-10-25', '03:30'));
  assert.equal(st2.state, 'on'); assert.equal(st2.next.start.getHours(), 4);
});
await test('Таймлайн: усі прямокутники в межах картинки', () => {
  const v = S.makeView({ model: m11, now: at(T, '23:59'), group: '1.1' });
  const img = S.drawTimeline(v, at(T, '23:59'), 299);
  const svg = img.svg();
  for (const m of svg.matchAll(/<rect x="([\d.-]+)" y="([\d.-]+)" width="([\d.]+)" height="([\d.]+)"/g)) {
    const [x, y, w, h] = m.slice(1).map(Number);
    assert.ok(x >= -1 && x + w <= 300 && y >= 0 && y + h <= 56, `rect out of bounds ${m[0]}`);
  }
});

realConsole.log('\n▸ Завантаження, фолбеки, кеш');
const okYasno = yasnoFixture({ groups: { '1.1': G11, '2.1': G11 } });
function routes(map) {
  return async (url) => {
    for (const [k, v] of Object.entries(map)) if (url.includes(k)) { if (v instanceof Error) throw v; return typeof v === 'function' ? v() : v; }
    throw new Error('unrouted ' + url);
  };
}
const now = at(T, '10:00');
await test('Yasno OK → джерело Yasno, кеш записано', async () => {
  M.state.requests.length = 0;
  M.state.routes = routes({ 'app.yasno.ua': { body: okYasno }, 'githubusercontent': new Error('should not be called') });
  const r = await S.loadSchedule('1.1', now);
  assert.equal(r.model.source, 'Yasno'); assert.equal(r.offline, false);
  assert.equal(M.state.requests.length, 1);
  const cache = JSON.parse(fs.readFileSync(path.join(M.state.docDir, 'lightbar-cache.json'), 'utf8'));
  assert.ok(cache['1.1']);
});
await test('Yasno 503 (Incapsula HTML) → резерв ДТЕК', async () => {
  M.state.routes = routes({ 'app.yasno.ua': { status: 503, body: '<html>blocked</html>' }, 'githubusercontent': { body: gRaw } });
  const r = await S.loadSchedule('1.1', now);
  assert.equal(r.model.source, 'ДТЕК'); assert.equal(r.offline, false);
});
await test('Yasno повертає 200, але без сьогоднішнього дня → резерв ДТЕК', async () => {
  M.state.routes = routes({ 'app.yasno.ua': { body: yasnoFixture({ today: Y, tomorrow: Y, groups: { '1.1': G11 } }) }, 'githubusercontent': { body: gRaw } });
  const r = await S.loadSchedule('1.1', now);
  assert.equal(r.model.source, 'ДТЕК');
});
await test('Обидва недоступні → кеш, позначка «офлайн»', async () => {
  M.state.routes = routes({ 'app.yasno.ua': new Error('The Internet connection appears to be offline.'), 'githubusercontent': new Error('offline') });
  const r = await S.loadSchedule('1.1', now);
  assert.ok(r.model); assert.equal(r.offline, true);
  const v = S.makeView({ model: r.model, now, group: '1.1', offline: true });
  assert.equal(v.warn, true);
  noLayoutIssues('state-offline', v, now);
});
await test('Обидва недоступні і кешу нема → «Немає даних»', async () => {
  M.state.routes = routes({ 'app.yasno.ua': new Error('offline'), 'githubusercontent': new Error('offline') });
  const r = await S.loadSchedule('5.1', now);
  assert.equal(r.model, null); assert.equal(r.error, 'Немає зʼєднання з сервером');
});
await test('Неіснуюча група → зрозуміла помилка', async () => {
  M.state.routes = routes({ 'app.yasno.ua': { body: okYasno }, 'githubusercontent': { body: gRaw } });
  const r = await S.loadSchedule('61.1', now);
  assert.equal(r.model, null); assert.equal(r.error, 'Групу 61.1 не знайдено');
});
await test('Пошкоджений файл кешу не ламає віджет', async () => {
  fs.writeFileSync(path.join(M.state.docDir, 'lightbar-cache.json'), '{not json');
  M.state.routes = routes({ 'app.yasno.ua': { body: okYasno } });
  const r = await S.loadSchedule('1.1', now);
  assert.equal(r.model.source, 'Yasno');
  M.state.routes = routes({ 'app.yasno.ua': new Error('x'), 'githubusercontent': new Error('x') });
  const r2 = await S.loadSchedule('1.1', now);
  assert.ok(r2.model, 'cache rewritten after corrupt file');
});

realConsole.log('\n▸ main(): режим віджета');
await test('Параметр віджета має пріоритет над Keychain', async () => {
  M.state.routes = routes({ 'app.yasno.ua': { body: okYasno } });
  M.state.keychain.set('lightbar_group', '1.1');
  globalThis.args.widgetParameter = '2';
  M.state.setWidget = null;
  await S.main();
  assert.ok(M.state.setWidget);
  const txt = JSON.stringify(M.state.setWidget, (k, v) => (k === 'image' ? undefined : v));
  assert.match(txt, /Група 2\.1/);
  globalThis.args.widgetParameter = null;
});
await test('Без параметра бере групу з Keychain', async () => {
  M.state.setWidget = null;
  await S.main();
  assert.match(JSON.stringify(M.state.setWidget, (k, v) => (k === 'image' ? undefined : v)), /Група 1\.1/);
});

realConsole.log('\n▸ ЖИВІ запити до реальних API');
// Без мережі (напр. у хмарній пісочниці): LIGHTBAR_OFFLINE=1 npm test
const LIVE = !process.env.LIGHTBAR_OFFLINE;
let skipped = 0;
const liveTest = LIVE ? test : async (name) => { skipped++; realConsole.log(`  - ${name} (пропущено, LIGHTBAR_OFFLINE)`); };
M.state.routes = null;
M.state.keychain.clear();
await liveTest('Живий Yasno + ДТЕК для групи 20.1, рендер віджета', async () => {
  globalThis.args.widgetParameter = '20.1';
  M.state.setWidget = null; M.state.requests.length = 0;
  const t0 = Date.now();
  await S.main();
  const ms = Date.now() - t0;
  const w = M.state.setWidget; assert.ok(w);
  const nowReal = new Date();
  M.state.warnings.length = 0;
  const issues = [];
  for (const dark of [false, true]) {
    const { svg, issues: is } = M.widgetToSVG(w, nowReal, { dark });
    issues.push(...is);
    fs.writeFileSync(path.join(OUT, `live${dark ? '-dark' : ''}.png`), new Resvg(svg, { fitTo: { mode: 'zoom', value: 3 }, font: { fontFiles: M.FONT_FILES, loadSystemFonts: false, defaultFontFamily: 'Liberation Sans' } }).render().asPng());
  }
  realConsole.log(`      ${M.state.requests.length} запит(и), ${ms} мс; issues: ${JSON.stringify(issues.concat(M.state.warnings))}`);
  assert.equal(M.state.requests.length, 1, 'only Yasno should be needed');
  assert.deepEqual(issues.filter((i) => !i.startsWith('SCALED')).concat(M.state.warnings), []);
  globalThis.args.widgetParameter = null;
});
await liveTest('Живий ДТЕК-резерв окремо (Yasno «впав»)', async () => {
  M.state.routes = async (url) => {
    if (url.includes('app.yasno.ua')) throw new Error('down');
    const r = await fetch(url); return { status: r.status, body: await r.text() };
  };
  const r = await S.loadSchedule('20.1', new Date());
  assert.equal(r.model.source, 'ДТЕК'); assert.equal(r.offline, false);
  M.state.routes = null;
});
await liveTest('Майстер: адреса → група (живий API), потім превʼю', async () => {
  globalThis.config.runsInWidget = false; globalThis.config.runsInApp = true;
  M.state.keychain.clear(); M.state.presented = null; M.state.alertLog.length = 0;
  const idx = (label) => (a) => { const i = a.actions.indexOf(label); if (i < 0) throw new Error(`no action "${label}" in ${JSON.stringify(a.actions)}`); return i; };
  M.state.alerts.push(
    idx('Знайти групу за адресою'),
    () => ({ index: 0, fields: ['хрещ'] }),
    idx('вул. Хрещатик'),
    () => ({ index: 0, fields: ['12'] }),
    (a) => { assert.equal(a.actions[0], '12', 'exact match first'); return 0; },
    (a) => { assert.match(a.title, /^Група \d+\.\d$/); return 0; },
    idx('Показати віджет'),
    () => -1,
  );
  await S.main();
  assert.equal(M.state.alerts.length, 0, 'all scripted alerts consumed');
  const g = M.state.keychain.get('lightbar_group');
  realConsole.log(`      Хрещатик, 12 → група ${g}`);
  assert.match(g, /^\d+\.\d$/);
  assert.ok(M.state.presented, 'widget preview presented');
});
await liveTest('Майстер: невірний ручний ввід не зберігається', async () => {
  M.state.keychain.clear();
  M.state.alerts.push(
    (a) => a.actions.indexOf('Ввести номер групи вручну'),
    () => ({ index: 0, fields: ['abc'] }),
    (a) => { assert.equal(a.title, 'Невірний формат'); return 0; },
    (a) => a.actions.indexOf('Ввести номер групи вручну'),
    () => ({ index: 0, fields: ['33'] }),
    () => -1,
  );
  await S.main();
  assert.equal(M.state.keychain.get('lightbar_group'), '33.1');
});
await liveTest('Майстер: неіснуюча вулиця → повідомлення і повтор', async () => {
  M.state.alerts.push(
    (a) => a.actions.indexOf('Знайти групу за адресою'),
    () => ({ index: 0, fields: ['zzzqqq'] }),
    (a) => { assert.equal(a.title, 'Нічого не знайдено'); return 0; },
    () => -1, // скасувати ввід вулиці
    () => -1, // закрити меню
  );
  await S.main();
  assert.equal(M.state.alerts.length, 0);
});

realConsole.log(`\n${passed} passed, ${failed} failed${skipped ? `, ${skipped} skipped` : ''}`);
if (M.state.logs.length) realConsole.log('script console:', M.state.logs.slice(-8));
process.exit(failed ? 1 : 0);
