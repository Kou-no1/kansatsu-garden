// くらべる鉢の「入力から次の描画まで」を測る（Issue #4）。
// 使い方: NODE_PATH="$(npm root -g)" node tests/browser/compare-response.mjs --root . --trace 0 --out baseline.json
//   --runs 10  試行数 / --cpu 1  CPU減速倍率 / --input touch|mouse / --trace 0 基準値と対照 / --trace 1 原因調査専用
// 必要なもの: Playwright と Google Chrome（CHROME_PATH で変更可）。リポジトリの依存には加えない。
import {createRequire} from 'node:module';
import {createServer} from 'node:http';
import {readFile, writeFile} from 'node:fs/promises';
import {cpus, release, type} from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const {chromium} = require(require.resolve('playwright', {paths:(process.env.NODE_PATH || '').split(path.delimiter).concat(process.cwd())}));
const args = Object.fromEntries(process.argv.slice(2).join(' ').split('--').filter(Boolean).map(a => a.trim().split(' ')));
const root = path.resolve(args.root || '.');
const runs = Number(args.runs || 10);
const cpu = Number(args.cpu || 1);
const input = args.input || 'touch';
const withTrace = args.trace === '1';
if (!Number.isInteger(runs) || runs < 1 || !Number.isFinite(cpu) || cpu < 1 ||
    !['touch','mouse'].includes(input) || ![undefined,'0','1'].includes(args.trace) || args.probe || args.control) {
  throw new Error('試行数・減速倍率・入力方式・診断モードの指定を確認してください');
}
const types = {'.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.webp':'image/webp',
  '.svg':'image/svg+xml', '.png':'image/png', '.webmanifest':'application/manifest+json'};

const server = createServer(async (req, res) => {
  try {
    let file = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (file.endsWith('/')) file += 'index.html';
    if (file === '/probe.html') {
      res.writeHead(200, {'content-type':types['.html'], 'cache-control':'max-age=600'});
      res.end(`<!doctype html><meta name="viewport" content="width=device-width">
        <link rel="icon" href="data:,">
        <button id="probe" style="width:150px;height:64px" onclick="this.textContent='変更後'">変更前</button>`);
      return;
    }
    const body = await readFile(path.join(root, path.normalize(file)));
    res.writeHead(200, {'content-type':types[path.extname(file)] || 'application/octet-stream', 'cache-control':'max-age=600'});
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
await new Promise(done => server.listen(0, '127.0.0.1', done));
const url = 'http://127.0.0.1:' + server.address().port + '/#compare';

// [操作名, 押す要素, 反応したことの確認（ページ内の式）]
const sw = (i, key) => `.cp-switch[data-index="${i}"][data-key="${key}"]`;
const dayIs = n => `document.querySelector('.cp-day').textContent === '${n}日目'`;
const controlStep =
  ['文字だけの対照', '#probe', "document.querySelector('#probe').textContent === '変更後'"];
const steps = [
  ['Bの日光を変える', sw(1, 'light'), `document.querySelector('${sw(1, 'light')}').getAttribute('aria-pressed') === 'false'`],
  ['Aの水（警告）', sw(0, 'water'), `document.querySelector('.cp-hint').textContent === '1つだけ 変えよう'`],
  ['たねをうめる（1日目）', '.cp-primary', dayIs(1)],
  ['2日目へ', '.cp-primary', dayIs(2)],
  ['3日目へ（発芽）', '.cp-primary', dayIs(3)],
  ['4日目へ', '.cp-primary', dayIs(4)],
  ['5日目へ（葉）', '.cp-primary', dayIs(5)],
  ['6日目へ', '.cp-primary', dayIs(6)],
  ['7日目へ（結果表示）', '.cp-primary', dayIs(7)],
  ['はかる', '[data-cp="measure"]', `!!document.querySelector('.cp-reading')`],
  ['ノートに残す', '[data-cp="save"]', `!!document.querySelector('.cp-saved')`],
  ['べつの条件でくらべる', '[data-cp="reset"]', `document.querySelector('.cp-day').textContent === 'たねまき'`]
];

const observe = () => {
  if (location.hash === '#compare') localStorage.clear();
  localStorage.setItem('kansatsu-garden.first-play.v1', 'hidden');
  window.__events = [];
  const set = Storage.prototype.setItem;
  Storage.prototype.setItem = function (...args) {
    const start = performance.now();
    try { return set.apply(this, args); }
    finally { window.__writes?.push(performance.now() - start); }
  };
  new PerformanceObserver(list => window.__events.push(...list.getEntries().map(e => ({
    name:e.name, start:e.startTime, duration:e.duration, processing:e.processingEnd - e.processingStart,
    inputDelay:e.processingStart - e.startTime, interactionId:e.interactionId
  })))).observe({type:'event', durationThreshold:16, buffered:true});
  for (const name of ['pointerdown', 'pointerup', 'click']) {
    addEventListener(name, event => { (window.__input ||= {})[name] = event.timeStamp; }, true);
  }
};

async function measure(page, cdp, [label, selector, check]) {
  await page.waitForSelector(selector + ':not([disabled])');
  await page.locator(selector).scrollIntoViewIfNeeded();
  await page.waitForTimeout(250);
  await page.evaluate(() => { window.__events.length = 0; window.__input = {}; window.__writes = []; });
  const trace = [];
  const collect = ({value}) => trace.push(...value);
  if (withTrace) {
    cdp.on('Tracing.dataCollected', collect);
    await cdp.send('Tracing.start', {categories:'devtools.timeline,disabled-by-default-devtools.timeline', transferMode:'ReportEvents'});
  }
  // 反応の確認は入力より先に仕掛ける。imagesは鉢の絵がそろって次の描画が済むまで。
  const done = page.evaluate(check => new Promise((resolve, reject) => {
    const limit = setTimeout(() => reject(new Error('no response: ' + check)), 5000);
    const test = () => {
      if (!window.__input.pointerup || !eval(check)) return requestAnimationFrame(test);
      const from = window.__input.pointerup;
      setTimeout(async () => {
        const frame = performance.now() - from;
        await Promise.all([...document.querySelectorAll('.cp-pair img')].map(img => img.decode()));
        requestAnimationFrame(() => setTimeout(() => {
          clearTimeout(limit); resolve({frame, images:performance.now() - from});
        }));
      });
    };
    requestAnimationFrame(test);
  }), check);
  if (input === 'touch') await page.locator(selector).tap();
  else await page.locator(selector).click();
  const custom = await done;
  await page.waitForTimeout(350);
  const {events, writes, stamps} = await page.evaluate(() => ({
    events:window.__events.filter(e => Object.hasOwn(window.__input, e.name) && e.start >= window.__input.pointerdown - 1),
    writes:window.__writes, stamps:window.__input
  }));
  const worst = events.sort((a, b) => b.duration - a.duration)[0];
  const row = {label, events, writes, stamps, eventTiming:worst?.duration ?? null, processing:worst?.processing ?? null,
    inputDelay:worst?.inputDelay ?? null, slowestEvent:worst?.name ?? null, ...custom};
  if (withTrace) {
    const complete = new Promise(resolve => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.end');
    await complete;
    cdp.off('Tracing.dataCollected', collect);
    row.trace = {};
    // 入力直前の自動スクロールや計測後の待ち時間を集計しない。
    const down = trace.find(e => e.name === 'EventDispatch' && e.args?.data?.type === 'pointerdown');
    row.traceWindow = down ? Math.max(custom.images + stamps.pointerup - stamps.pointerdown, row.eventTiming || 0) : null;
    for (const e of trace) {
      if (!down || e.ts < down.ts || e.ts > down.ts + row.traceWindow * 1000) continue;
      if (e.ph === 'X' && /^(EventDispatch|FunctionCall|ParseHTML|UpdateLayoutTree|Layout|PrePaint|Paint|Layerize|Commit|RasterTask|Decode Image|ImageDecodeTask)$/.test(e.name)) {
        row.trace[e.name] = (row.trace[e.name] || 0) + (e.dur || 0) / 1000;
      }
    }
  }
  return row;
}

const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || '/usr/bin/google-chrome'});
const newContext = (serviceWorkers = 'allow') => browser.newContext({serviceWorkers,viewport:{width:390, height:844}, deviceScaleFactor:3,
  isMobile:true, hasTouch:true, locale:'ja-JP'});

async function open(context) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => m.type() === 'error' && errors.push(m.text()));
  await page.addInitScript(observe);
  const cdp = await context.newCDPSession(page);
  if (cpu > 1) await cdp.send('Emulation.setCPUThrottlingRate', {rate:cpu});
  return {page, cdp, errors};
}

// 初回のみ新規タブで1回だけ読み込む。再訪はフラグメントが同じでも文書を再取得する。
async function start(page, cache) {
  const warm = cache === '済み';
  if (warm) await page.reload();
  else await page.goto(url);
  await page.waitForSelector('.cp-seed');
  await page.waitForTimeout(600);
  const initial = await page.evaluate(() => {
    const {day, records, unlocked} = window.GardenCompare.load();
    return {day, records:records.length, unlocked, label:document.querySelector('.cp-day').textContent,
      navigation:performance.getEntriesByType('navigation')[0].type, timeOrigin:performance.timeOrigin,
      controlled:!!navigator.serviceWorker.controller};
  });
  if (initial.day !== 0 || initial.records !== 0 || initial.unlocked || initial.label !== 'たねまき' ||
      (warm && (!initial.controlled || initial.navigation !== 'reload')) ||
      (cache === '初回' && initial.controlled)) {
    throw new Error('開始状態が不正 ' + JSON.stringify(initial));
  }
  return initial;
}

const rows = [], errors = [], starts = [], controls = [];
async function cycle(tab, cache, run, reference) {
  const started = Date.now();
  const initial = await start(tab.page, cache);
  if (starts.some(s => s.timeOrigin === initial.timeOrigin)) throw new Error('同じ文書で再計測');
  starts.push({cache, run, started, ...initial});
  for (const step of steps) rows.push({cache, run, ...await measure(tab.page, tab.cdp, step)});
  if (reference) {
    // 同じコンテキスト・CPU設定で各周の直後に対照を1回測る。
    const {page, cdp} = reference;
    await page.bringToFront();
    if (page.url() === 'about:blank') await page.goto(new URL('probe.html', url).href);
    else await page.reload();
    await page.waitForTimeout(600);
    const controlled = await page.evaluate(() => !!navigator.serviceWorker.controller);
    if (controlled !== initial.controlled || await page.textContent('#probe') !== '変更前')
      throw new Error('対照の開始状態が不正');
    controls.push({cache, run, controlled, started:Date.now(), ...await measure(page, cdp, controlStep)});
    await tab.page.bringToFront();
  }
  console.error(cache, run + 1, rows.length, controls.length);
}

async function batch(cache, count) {
  const warm = cache === '済み';
  const context = await newContext(warm ? 'allow' : 'block');
  const tab = await open(context);
  const reference = withTrace ? null : await open(context);
  await tab.page.bringToFront();
  if (warm) {
    await start(tab.page, '準備');
    await tab.page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await start(tab.page, cache);
    for (const step of steps) await measure(tab.page, tab.cdp, step);
    if (reference) {
      await reference.page.goto(new URL('probe.html', url).href);
      await reference.page.locator('#probe').tap();
      await tab.page.bringToFront();
    }
  }
  for (let i = 0; i < count; i++) await cycle(tab, cache, warm ? i : rows.length / steps.length, reference);
  errors.push(...tab.errors, ...(reference?.errors || []));
  await context.close();
}
for (let i = 0; i < runs; i++) await batch('初回', 1);
await batch('済み', runs);

const median = list => { const s = [...list].sort((a, b) => a - b); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };
// Event Timingは16ms未満を通知しない。未通知は除外し、件数を別記。
function summarize(list, cache, label) {
  const stat = key => {
    const values = list.map(r => r[key]).filter(Number.isFinite);
    if (!values.length) return {median:null, max:null, over:0};
    return {median:Math.round(median(values)), max:Math.round(Math.max(...values)), over:values.filter(v => v > 100).length};
  };
  const item = {cache, label, n:list.length, unreported:list.filter(r => r.eventTiming === null).length,
    eventTiming:stat('eventTiming'), frame:stat('frame'), images:stat('images'), processing:stat('processing')};
  if (withTrace) item.trace = Object.fromEntries([...new Set(list.flatMap(r => Object.keys(r.trace)))]
    .map(name => [name, +median(list.map(r => r.trace[name] || 0)).toFixed(1)]));
  return item;
}
const summary = [], controlSummary = [];
for (const cache of ['初回', '済み']) {
  for (const [label] of steps)
    summary.push(summarize(rows.filter(r => r.cache === cache && r.label === label), cache, label));
  if (!withTrace) controlSummary.push(summarize(controls.filter(r => r.cache === cache), cache, controlStep[0]));
}
const verdict = withTrace ? '原因調査のみ' :
  errors.length || controlSummary.some(s => s.eventTiming.over || s.unreported) ||
  summary.some(s => s.unreported) ? '保留' :
  summary.some(s => s.eventTiming.over) ? '未達' : '計測範囲内で合格';
const environment = {os:type() + ' ' + release(), cpu:cpus()[0].model + ' x' + cpus().length, browser:'Chromium ' + browser.version(),
  viewport:'390x844 @3x', mode:'headless エミュレーション（実機ではない）', input, cpuThrottle:cpu, runs, trace:withTrace};
await browser.close();
server.close();
if (args.out) await writeFile(args.out, JSON.stringify({environment, verdict, summary, controlSummary, errors, starts, controls, rows}, null, 1));
console.log(verdict, JSON.stringify(environment), 'errors:', errors.length, errors.slice(0, 3));
console.log('cache|操作|n|ET中央/最大/超過|絵まで中央/最大/超過|処理中央/最大|未通知');
for (const s of [...summary, ...controlSummary]) console.log([s.cache, s.label, s.n, Object.values(s.eventTiming).join('/'), Object.values(s.images).join('/'),
  s.processing.median + '/' + s.processing.max, s.unreported].join('|'), s.trace ? JSON.stringify(s.trace) : '');
