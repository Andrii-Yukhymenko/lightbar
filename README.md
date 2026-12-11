# Lightbar

Віджет для iPhone (Scriptable, розмір Medium) з графіком відключень світла в Києві.

**Встановлення:** https://andrii-yukhymenko.github.io/lightbar/

## Як це влаштовано

- `loader.js` — те, що люди вставляють у Scriptable. Раз на годину перевіряє `lightbar.js` на сайті, завантажує нову версію і запускає її. Якщо нова версія падає з помилкою, повертає попередню й більше не завантажує зламану. Цей файл змінювати не варто: у людей він уже встановлений.
- `lightbar.js` — сам віджет: дані Yasno → резерв ДТЕК → кеш, розрахунок стану, малювання.
- `index.html` — сторінка з інструкцією.

## Як випустити оновлення

1. Змініть `lightbar.js`, підніміть `CFG.version`.
2. Перевірте: `cd dev && npm install && npm test`.
3. Закомітьте й запуште в `main`. GitHub Pages оновиться за хвилину, віджети в людей підхоплять зміни протягом 1–2 годин.

Файл обовʼязково має містити маркер `/*LIGHTBAR_CORE*/`, інакше завантажувач його відкине.

## Джерела даних

- Yasno API: `app.yasno.ua/api/blackout-service/public/shutdowns` (регіон 25, DSO 902).
- Резерв: [Baskerville42/outage-data-ua](https://github.com/Baskerville42/outage-data-ua).
