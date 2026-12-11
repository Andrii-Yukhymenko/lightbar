// Тести завантажувача: npm run test:loader
// Імітує сайт GitHub Pages і перевіряє оновлення, відкат зламаної версії та роботу без мережі.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as M from './scriptable-mock.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..');
const OUT = path.join(HERE, 'out', 'loader');
fs.mkdirSync(OUT, { recursive: true });
const realConsole = globalThis.console;

M.install(globalThis, { runsInWidget: true, widgetParameter: '1.1' });
const LOADER = fs.readFileSync(path.join(ROOT, 'loader.js'), 'utf8');
const CORE = fs.readFileSync(path.join(ROOT, 'lightbar.js'), 'utf8');
const PAGES = 'andrii-yukhymenko.github.io/lightbar/lightbar.js';
const libDir = path.join(M.state.libDir, 'lightbar');
const meta = () => JSON.parse(fs.readFileSync(path.join(libDir, 'meta.json'), 'utf8'));

// Версії «на сайті»
const v = (ver) => CORE.replace("version: '1.0.0'", `version: '${ver}'`);
const V1 = v('1.0.0');
const V2 = v('1.1.0');
const V3_RUNTIME_BUG = v('1.2.0').replace('async function main() {', 'async function main() {\n  undefinedFunctionCall();');
const V3_SYNTAX_BUG = v('1.2.1').replace('async function main() {', 'async function main() {{');
const V4 = v('1.3.0');

const T = '2026-12-11';
const yasno = {
  '1.1': {
    today: { date: `${T}T00:00:00+02:00`, status: 'ScheduleApplies', slots: [{ start: 240, end: 570, type: 'Definite' }] },
    tomorrow: { date: '2026-12-12T00:00:00+02:00', status: 'WaitingForSchedule', slots: [] },
    updatedOn: '2026-12-10T20:00:01+00:00',
  },
};

let site = { status: 200, body: V1 };
let online = true;
M.state.routes = async (url) => {
  if (!online) throw new Error('The Internet connection appears to be offline.');
  if (url.includes(PAGES)) return typeof site === 'function' ? site() : site;
  if (url.includes('app.yasno.ua')) return { body: yasno };
  throw new Error('unrouted ' + url);
};

let runN = 0;
async function runLoader({ widget = true } = {}) {
  globalThis.config.runsInWidget = widget;
  globalThis.config.runsInApp = !widget;
  M.state.setWidget = null;
  M.state.requests.length = 0;
  M.state.logs.length = 0;
  delete globalThis.__LIGHTBAR_LOADER__;
  const file = path.join(OUT, `loader-run-${++runN}.mjs`);
  fs.writeFileSync(file, LOADER);
  await import(file);
  return {
    pagesHits: M.state.requests.filter((u) => u.includes(PAGES)).length,
    widgetText: JSON.stringify(M.state.setWidget, (k, val) => (k === 'image' ? undefined : val)) || '',
  };
}
const versionOf = (code) => code.match(/version: '([\d.]+)'/)[1];
const current = () => versionOf(fs.readFileSync(path.join(libDir, 'current.js'), 'utf8'));
const backdate = (min) => {
  const m = meta(); m.checkedAt -= min * 60000;
  fs.writeFileSync(path.join(libDir, 'meta.json'), JSON.stringify(m));
};

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; realConsole.log(`  ✓ ${name}`); }
  catch (e) { failed++; realConsole.log(`  ✗ ${name}\n      ${e.stack.split('\n').slice(0, 4).join('\n      ')}\n      logs: ${JSON.stringify(M.state.logs.slice(-4))}`); }
}

realConsole.log('\n▸ Завантажувач');

await test('Перше встановлення без інтернету → зрозуміле повідомлення, без падіння', async () => {
  online = false;
  const r = await runLoader();
  assert.match(r.widgetText, /Немає інтернету/);
  online = true;
});
await test('Перший запуск: завантажує віджет із сайту і показує його', async () => {
  const r = await runLoader();
  assert.equal(r.pagesHits, 1);
  assert.match(r.widgetText, /Група 1\.1/);
  assert.equal(current(), '1.0.0');
  assert.equal(meta().verified, meta().current);
});
await test('Наступний запуск у межах години → на сайт не ходить', async () => {
  const r = await runLoader();
  assert.equal(r.pagesHits, 0);
  assert.match(r.widgetText, /Група 1\.1/);
});
await test('Запуск у застосунку → перевіряє сайт одразу', async () => {
  M.state.alerts.push((a) => { assert.match(a.message, /Версія 1\.0\.0 · автооновлення увімкнено/); return -1; });
  const r = await runLoader({ widget: false });
  assert.equal(r.pagesHits, 1);
  assert.equal(M.state.alerts.length, 0);
});
await test('Нова версія на сайті → через годину підхоплюється сама', async () => {
  site = { status: 200, body: V2 };
  let r = await runLoader();
  assert.equal(r.pagesHits, 0, 'ще не минула година');
  assert.equal(current(), '1.0.0');
  backdate(61);
  r = await runLoader();
  assert.equal(r.pagesHits, 1);
  assert.equal(current(), '1.1.0');
  assert.match(r.widgetText, /Група 1\.1/);
});
await test('Версія з помилкою під час роботи → відкат на попередню, віджет працює', async () => {
  site = { status: 200, body: V3_RUNTIME_BUG };
  backdate(61);
  const r = await runLoader();
  assert.match(r.widgetText, /Група 1\.1/, 'віджет показано попередньою версією');
  assert.equal(current(), '1.1.0');
  assert.ok(meta().bad, 'зламана версія запамʼятована');
});
await test('Зламану версію повторно не завантажує', async () => {
  backdate(61);
  const r = await runLoader();
  assert.equal(r.pagesHits, 1);
  assert.equal(current(), '1.1.0');
  assert.match(r.widgetText, /Група 1\.1/);
});
await test('Версія із синтаксичною помилкою → теж відкат', async () => {
  site = { status: 200, body: V3_SYNTAX_BUG };
  backdate(61);
  const r = await runLoader();
  assert.equal(current(), '1.1.0');
  assert.match(r.widgetText, /Група 1\.1/);
});
await test('Виправлена версія → встановлюється', async () => {
  site = { status: 200, body: V4 };
  backdate(61);
  const r = await runLoader();
  assert.equal(current(), '1.3.0');
  assert.match(r.widgetText, /Група 1\.1/);
});
await test('Сайт недоступний або 404 → працює збережена версія', async () => {
  for (const s of [{ status: 404, body: '<html>Not Found</html>' }, () => { throw new Error('timeout'); }, { status: 200, body: '<html>captive portal</html>' }]) {
    site = s;
    backdate(61);
    const r = await runLoader();
    assert.equal(r.pagesHits, 1);
    assert.equal(current(), '1.3.0');
    assert.match(r.widgetText, /Група 1\.1/);
  }
});
await test('Без інтернету взагалі → збережена версія з кешем графіка', async () => {
  online = false;
  backdate(61);
  const r = await runLoader();
  assert.match(r.widgetText, /Група 1\.1/);
  assert.match(r.widgetText, /офлайн/);
  online = true;
});
await test('Разовий збій робочої версії не відкочує її', async () => {
  site = { status: 200, body: V4 };
  const realKeychain = globalThis.Keychain;
  globalThis.args.widgetParameter = null;
  globalThis.Keychain = { ...realKeychain, contains: () => { throw new Error('Keychain locked'); } };
  const r = await runLoader();
  globalThis.Keychain = realKeychain;
  globalThis.args.widgetParameter = '1.1';
  assert.match(r.widgetText, /помилка/);
  assert.equal(current(), '1.3.0');
  const r2 = await runLoader();
  assert.match(r2.widgetText, /Група 1\.1/);
});

realConsole.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
