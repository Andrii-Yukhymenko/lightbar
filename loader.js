// Variables used by Scriptable.
// These must be at the top of the file. Do not edit.
// icon-color: yellow; icon-glyph: bolt;

// Lightbar — графік відключень світла в Києві.
// Це завантажувач: сам віджет він бере з сайту і сам оновлює. Змінювати тут нічого не потрібно.
// https://andrii-yukhymenko.github.io/lightbar/

const LB = {
  url: 'https://andrii-yukhymenko.github.io/lightbar/lightbar.js',
  checkEveryMin: 60,
  marker: '/*LIGHTBAR_CORE*/',
};

const lbFm = FileManager.local();
const lbDir = lbFm.joinPath(lbFm.libraryDirectory(), 'lightbar');
const lbPath = (name) => lbFm.joinPath(lbDir, name);
const lbRead = (name) => (lbFm.fileExists(lbPath(name)) ? lbFm.readString(lbPath(name)) : null);
const lbWrite = (name, text) => lbFm.writeString(lbPath(name), text);

function lbHash(s) {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + s.length.toString(36);
}

function lbLoadMeta() {
  try { return JSON.parse(lbRead('meta.json') || '{}') || {}; } catch (e) { return {}; }
}

// Завантажує нову версію з сайту, якщо вона є. Стара зберігається для відкату.
async function lbUpdate(meta) {
  const due = !config.runsInWidget || !lbRead('current.js') || !meta.checkedAt
    || Date.now() - meta.checkedAt > LB.checkEveryMin * 60000;
  if (!due) return;
  try {
    const req = new Request(`${LB.url}?t=${Date.now()}`);
    req.timeoutInterval = 6;
    const code = await req.loadString();
    const status = req.response && req.response.statusCode;
    meta.checkedAt = Date.now();
    if (status !== 200 || typeof code !== 'string' || !code.includes(LB.marker)) throw new Error(`сайт відповів ${status}`);
    const h = lbHash(code);
    if (h !== meta.current && h !== meta.bad) {
      const cur = lbRead('current.js');
      if (cur) { lbWrite('previous.js', cur); meta.previous = meta.current; }
      lbWrite('current.js', code);
      meta.current = h;
      meta.updatedAt = Date.now();
    }
  } catch (e) {
    console.warn(`Lightbar: оновлення не перевірено (${e.message || e})`);
  }
}

async function lbRun(code) {
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  globalThis.__LIGHTBAR_LOADER__ = { version: 1 };
  await new AsyncFunction(code)();
}

async function lbFail(title, message) {
  if (config.runsInWidget) {
    const w = new ListWidget();
    w.backgroundColor = new Color('#1C1C1E');
    const t = w.addText(title);
    t.font = Font.boldSystemFont(17);
    t.textColor = new Color('#FFFFFF');
    w.addSpacer(4);
    const m = w.addText(message);
    m.font = Font.systemFont(12);
    m.textColor = new Color('#8E8E93');
    w.refreshAfterDate = new Date(Date.now() + 10 * 60000);
    Script.setWidget(w);
  } else {
    const a = new Alert();
    a.title = title;
    a.message = message;
    a.addAction('OK');
    await a.presentAlert();
  }
  Script.complete();
}

async function lbMain() {
  if (!lbFm.fileExists(lbDir)) lbFm.createDirectory(lbDir, true);
  const meta = lbLoadMeta();
  await lbUpdate(meta);
  lbWrite('meta.json', JSON.stringify(meta));

  const code = lbRead('current.js');
  if (!code) {
    await lbFail('Lightbar', 'Немає інтернету. Віджет завантажиться, щойно зʼявиться зʼєднання.');
    return;
  }
  try {
    await lbRun(code);
    if (meta.verified !== meta.current) {
      meta.verified = meta.current;
      lbWrite('meta.json', JSON.stringify(meta));
    }
  } catch (e) {
    console.error(`Lightbar: помилка у версії ${meta.current}: ${e && e.stack ? e.stack : e}`);
    const prev = lbRead('previous.js');
    // Відкочуємо лише версію, яка ще жодного разу не спрацювала: разовий збій робочої версії — не привід.
    if (!prev || !meta.previous || meta.verified === meta.current) {
      await lbFail('Lightbar: помилка', String((e && e.message) || e));
      return;
    }
    // Нова версія зламана: повертаємо попередню і більше не завантажуємо зламану.
    meta.bad = meta.current;
    meta.current = meta.previous;
    meta.previous = null;
    lbWrite('current.js', prev);
    lbWrite('meta.json', JSON.stringify(meta));
    try {
      await lbRun(prev);
    } catch (e2) {
      await lbFail('Lightbar: помилка', String((e2 && e2.message) || e2));
    }
  }
}

await lbMain();
