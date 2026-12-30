// くらべる鉢の「入力から次の描画まで」を測る（Issue #4）。
// 使い方: NODE_PATH="$(npm root -g)" node tests/browser/compare-response.mjs --root . --out result.json
//   --runs 10  試行数 / --cpu 1  CPU減速倍率 / --input touch|mouse / --trace 1 描画トレースも集計
//   --control 1 文字を変えるだけの別ページで初回のみ測定
//   --probe 1 6日目から同じHTMLの再代入だけを省いた場合と交互に比較（診断用）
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
const probe = args.probe === '1';
const control = args.control === '1';
if (!Number.isInteger(runs) || runs < 1 || !Number.isFinite(cpu) || cpu < 1 ||
    !['touch','mouse'].includes(input) || (probe && control)) {
  throw new Error('試行数・減速倍率・入力方式・診断モードの指定を確認してください');
}
const types = {'.html':'text/html; charset=utf-8', '.js':'text/javascript', '.css':'text/css', '.webp':'image/webp',
  '.svg':'image/svg+xml', '.png':'image/png', '.webmanifest':'application/manifest+json'};

const server = createServer(async (req, res) => {
  try {
    let file = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (file.endsWith('/')) file += 'index.html';
    if (control && file === '/probe.html') {
      res.writeHead(200, {'content-type':types['.html']});
      res.end(`<!doctype html><meta name="viewport" content="width=device-width">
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
const steps = control ? [
  ['文字だけの対照', '#probe', "document.querySelector('#probe').textContent === '変更後'"]
] : [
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
  localStorage.clear();
  window.__seed?.();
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

// 同じ初期データ: 田んぼの案内は非表示、実験の保存データなし。
async function start(page) {
  if (control) {
    await page.goto(url.split('#')[0] + 'probe.html');
    await page.waitForTimeout(600);
    return;
  }
  await page.goto(url);
  await page.waitForSelector('.cp-seed');
  await page.waitForTimeout(600);
}

const rows = [];
const errors = [];
// 診断はテストページ内だけで行う。実装にはこのフックを使わない。
if (probe) {
  const context = await newContext('block');
  const {page, cdp, errors:pageErrors} = await open(context);
  await page.addInitScript(() => {
    const pot = {light:true, water:true, warm:true, fertilizer:true, air:true};
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
    const previous = new WeakMap();
    window.__skips = [];
    Object.defineProperty(Element.prototype, 'innerHTML', {...desc, set(html) {
      if (this.matches('.cp-pair,.cp-controls,.cp-day,.cp-after,[data-cp]')) {
        if (previous.get(this) === html && location.search.startsWith('?skip&')) {
          window.__skips.push(this.className || this.dataset.cp);
          return;
        }
        previous.set(this, html);
      }
      desc.set.call(this, html);
    }});
    window.__seed = () => localStorage.setItem('kansatsu-garden.compare.v1',
      JSON.stringify({day:6, pots:[pot, {...pot, light:false}]}));
    window.__seed();
  });
  for (let run = 0; run < runs; run++) {
    for (const mode of (run % 2 ? ['skip','base'] : ['base','skip'])) {
      await page.goto(url.replace('#', '?' + mode + '&run=' + run + '#'));
      await page.waitForSelector('.cp-day:text-is("6日目")');
      await page.waitForTimeout(600);
      for (const step of steps.slice(8,11)) {
        const row = await measure(page, cdp, step);
        rows.push({cache:mode, run, ...row, skipped:await page.evaluate(() => window.__skips.splice(0))});
      }
    }
  }
  errors.push(...pageErrors);
  await context.close();
} else {
  // 初回: 毎回あたらしいコンテキスト（HTTPキャッシュもService Workerもなし）。
  for (let run = 0; run < runs; run++) {
    const context = await newContext('block');
    const tab = await open(context);
    await start(tab.page);
    console.error('run', run, rows.length);
    for (const step of steps) rows.push({cache:'初回', run, ...await measure(tab.page, tab.cdp, step)});
    errors.push(...tab.errors);
    await context.close();
  }
  // キャッシュ済み: Service Workerの準備と一巡の慣らしのあと、同じページで反復。
  if (!control) {
    const context = await newContext();
    const tab = await open(context);
    await start(tab.page);
    await tab.page.waitForFunction(() => !!navigator.serviceWorker.controller);
    await start(tab.page);
    for (const step of steps) await measure(tab.page, tab.cdp, step);
    for (let run = 0; run < runs; run++) {
      await start(tab.page);
      console.error('run', run, rows.length);
      for (const step of steps) rows.push({cache:'済み', run, ...await measure(tab.page, tab.cdp, step)});
    }
    errors.push(...tab.errors);
    await context.close();
  }
}

const median = list => { const s = [...list].sort((a, b) => a - b); return (s[(s.length - 1) >> 1] + s[s.length >> 1]) / 2; };
// Event Timingは16ms未満を通知しない。未通知は除外し、件数を別記。
const summary = [];
for (const cache of (probe ? ['base','skip'] : control ? ['初回'] : ['初回', '済み'])) for (const [label] of (probe ? steps.slice(8,11) : steps)) {
  const list = rows.filter(r => r.cache === cache && r.label === label);
  const stat = key => {
    const values = list.map(r => r[key]).filter(Number.isFinite);
    if (!values.length) return {median:null, max:null, over:0};
    return {median:Math.round(median(values)), max:Math.round(Math.max(...values)), over:values.filter(v => v > 100).length};
  };
  const item = {cache, label, n:list.length, unreported:list.filter(r => r.eventTiming === null).length,
    eventTiming:stat('eventTiming'), frame:stat('frame'), images:stat('images'), processing:stat('processing')};
  if (withTrace) item.trace = Object.fromEntries([...new Set(list.flatMap(r => Object.keys(r.trace)))]
    .map(name => [name, +median(list.map(r => r.trace[name] || 0)).toFixed(1)]));
  summary.push(item);
}
const environment = {os:type() + ' ' + release(), cpu:cpus()[0].model + ' x' + cpus().length, browser:'Chromium ' + browser.version(),
  viewport:'390x844 @3x', mode:'headless エミュレーション（実機ではない）', input, cpuThrottle:cpu, runs, trace:withTrace};
await browser.close();
server.close();
if (args.out) await writeFile(args.out, JSON.stringify({environment, summary, errors, rows}, null, 1));
console.log(JSON.stringify(environment), 'errors:', errors.length, errors.slice(0, 3));
console.log('cache|操作|n|ET中央/最大/超過|絵まで中央/最大/超過|処理中央/最大|未通知');
for (const s of summary) console.log([s.cache, s.label, s.n, Object.values(s.eventTiming).join('/'), Object.values(s.images).join('/'),
  s.processing.median + '/' + s.processing.max, s.unreported].join('|'), s.trace ? JSON.stringify(s.trace) : '');
