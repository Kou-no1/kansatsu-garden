const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const key = 'kansatsu-garden.observations.v1';
const scripts = ['farmer-state.js', 'observations.js'].map(file =>
  new vm.Script(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {filename:file}));

// Use the real submit and graph controls with a minimal DOM and both saved ledgers.
async function open(rows = new Map(), platform = {}) {
  const localStorage = {
    get length() { return rows.size; }, key:i => [...rows.keys()][i],
    getItem:name => rows.get(name) ?? null, setItem:(name, value) => rows.set(name, value)
  };
  const element = (value = '') => ({
    value, addEventListener(type, handler) { this[type] = handler; }, removeAttribute() {}, focus() {}, scrollIntoView() {}
  });
  let form;
  function modal(title, html) {
    const fields = {species:'bean', speciesName:'', nickname:'', light:'日なた', fertilizer:'なし',
      date:html.match(/name="date"[^>]* value="([^"]+)"/)[1], height:'', leaves:'', note:'', upload:''};
    if (html.includes('name="plantId"')) fields.plantId = JSON.parse(rows.get(key)).plants[0].id;
    const nodes = {};
    form = {...element(), html, querySelector:s => nodes[s] ??= element(),
      elements:Object.fromEntries(Object.entries(fields).map(([name, value]) => [name, element(value)]))};
    return {querySelector:() => form};
  }
  const toasts = [];
  const window = {
    localStorage, navigator:{locks:{request:(_, action) => action()}},
    GardenData:{species:[{id:'bean', name:'豆'}]}, GardenMaps:{placesFor:() => []}, GardenCompare:{notebook:() => ''},
    GardenApp:{modal, closeModal() {}, refresh() {}, toast:message => toasts.push(message), escape:String, icon:() => '',
      measuredPlant:() => '', measurementScale:() => 20}
  };
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 4, 9, 12])); }
  }
  const context = vm.createContext({window, localStorage, Date:Clock, location:{hash:'#notebook'}, ...platform});
  scripts.forEach(script => script.runInContext(context));
  const farmer = window.GardenFarmer, notebook = window.GardenObservations;
  await farmer.init();
  function record(entryId) {
    notebook.openRecord(undefined, entryId);
    return form;
  }
  function render(peerId, metric) {
    const peer = element();
    const button = {...element(), dataset:{metric}};
    const root = {
      querySelector:s => s === '[data-control="peer"]' ? peer : {...element(), insertAdjacentHTML() {}},
      querySelectorAll:s => s === '[data-metric]' ? [button] : []
    };
    notebook.render(root);
    if (peerId) peer.change({target:{value:peerId}});
    if (metric) button.click();
    return root.innerHTML;
  }
  return {record, render, window, localStorage, toasts, getPlants:notebook.getPlants,
    snapshot:farmer.snapshot, saved:() => JSON.parse(rows.get(key))};
}

const submit = form => form.submit({preventDefault() {}});
const emptyMessage = '草たけ・葉の数・写真・気づいたことの どれか1つを記録しよう';

test('saving a model experiment adds two notebook rows but no real observation days or XP', async () => {
  const pot = {light:true, water:true, warm:true, fertilizer:true, air:true};
  const trial = {day:7, pots:[pot, {...pot, light:false}], records:[], unlocked:false, saved:false};
  const rows = new Map([['kansatsu-garden.compare.v1', JSON.stringify(trial)]]);
  const {window} = await open(rows);
  window.GardenData.get = () => ({name:'インゲンマメ'});
  window.GardenApp.art = () => '';
  window.GardenFirstPlay = {isOffered:() => true};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'compare.js'), 'utf8'), {window, clearTimeout});
  const controls = new Map();
  function querySelector(selector) {
    if (!controls.has(selector)) controls.set(selector, Object.assign(new EventTarget(), {
      querySelector, dataset:{}, classList:{remove(){}, toggle(){}}, setAttribute(){}, focus(){}
    }));
    return controls.get(selector);
  }
  window.GardenCompare.render({querySelector});
  await querySelector('[data-cp="next"]').onclick({detail:0});
  assert.equal(window.GardenCompare.load().records[0].entries.length, 2);
  assert.equal(rows.has(key), false);
  const reopened = await open(rows);
  assert.equal(reopened.snapshot().xp, 0);
  assert.equal(reopened.snapshot().observationDays, 0);
});

test('a date alone or a whitespace-only note saves no pot or observation and earns nothing', async () => {
  const rows = new Map();
  const page = await open(rows);
  const before = new Map(rows);
  for (const note of ['', ' 　\n']) {
    const form = page.record();
    form.elements.note.value = note;
    await submit(form);
    assert.equal(form.querySelector('.ob-error').textContent, emptyMessage);
    assert.deepEqual(rows, before);
    assert.equal(page.snapshot().xp, 0);
    assert.equal(page.snapshot().observationDays, 0);
  }
});

test('an edit cannot clear the last field of a saved observation', async () => {
  const rows = new Map();
  const page = await open(rows);
  const form = page.record();
  form.elements.note.value = 'つぼみがある';
  await submit(form);
  const before = new Map(rows);
  const edit = page.record(page.saved().entries[0].id);
  edit.elements.note.value = '';
  await submit(edit);
  assert.equal(edit.querySelector('.ob-error').textContent, emptyMessage);
  assert.deepEqual(rows, before);
});

test('editing an unrewarded row never pays, even when changing its date to today or using the new-entry form', async () => {
  const plant = {id:'a', species:'bean', name:'豆'};
  for (const [date, explicit] of [['2026-05-09', true], ['2026-05-08', true], ['2026-05-09', false]]) {
    const entry = {id:'old', plantId:plant.id, date, height:12, leaves:null, note:'前の文', photo:''};
    const page = await open(new Map([[key, JSON.stringify({plants:[plant], entries:[entry]})]]));
    const form = page.record(explicit ? entry.id : undefined);
    form.elements.date.value = '2026-05-09';
    form.elements.date.change();
    form.elements.note.value = '葉の先が丸い';
    await submit(form);
    assert.deepEqual(page.saved().entries, [{...entry, date:'2026-05-09', note:'葉の先が丸い'}]);
    assert.equal(page.snapshot().xp, 0);
    assert.equal(page.snapshot().observationDays, 0);
    assert.deepEqual(page.toasts, ['観察を保存したよ']);
  }
});

test('a backdated measurement saves without XP or observation days and leaves today eligible', async () => {
  const page = await open();
  const past = page.record();
  past.elements.date.value = '2026-05-08';
  past.elements.date.change();
  past.elements.height.value = '12';
  await submit(past);
  assert.equal(page.saved().entries[0].date, '2026-05-08');
  assert.equal(page.snapshot().xp, 0);
  assert.equal(page.snapshot().observationDays, 0);
  assert.deepEqual(page.toasts, ['観察を保存したよ']);
  const today = page.record();
  today.elements.note.value = '葉が開いた';
  await submit(today);
  assert.equal(page.snapshot().xp, 8);
  assert.equal(page.snapshot().observationDays, 1);
  assert.match(page.toasts.at(-1), /経験値が8ふえたよ/);
  assert.equal(page.getPlants()[0].height, 12);
  assert.match(page.render(), /<dd>12 <small>cm<\/small><\/dd>/);
});

test('a note alone earns 8 XP once, even after editing, removing the row and reopening the garden', async () => {
  const rows = new Map();
  const page = await open(rows);
  const form = page.record();
  assert.doesNotMatch(form.html, /<input[^>]*name="(?:height|leaves)"[^>]*required/);
  form.elements.note.value = ' たねがふくらんだ ';
  await submit(form);
  const [first] = page.saved().entries;
  assert.equal(first.note, 'たねがふくらんだ');
  assert.deepEqual([first.height, first.leaves, first.photo], [null, null, '']);
  const [plant] = page.getPlants();
  assert.deepEqual([plant.height, plant.leaves, plant.count], [null, null, 1]);
  assert.equal(page.snapshot().xp, 8);
  assert.match(page.render(), /ob-no-graph/);
  const edit = page.record();
  edit.elements.height.value = '2.5';
  edit.elements.note.value = '芽が出たよ';
  await submit(edit);
  assert.deepEqual(page.saved().entries, [{...first, height:2.5, note:'芽が出たよ'}]);
  assert.equal(page.snapshot().xp, 8);

  // Remove only the notebook entry, keeping the pot and the farmer's award history.
  rows.set(key, JSON.stringify({...page.saved(), entries:[]}));
  const reopened = await open(rows);
  assert.equal(reopened.snapshot().xp, 8);
  const replacement = reopened.record();
  replacement.elements.note.value = '芽が出たよ';
  await submit(replacement);
  assert.equal(reopened.saved().entries[0].plantId, first.plantId);
  assert.equal(reopened.snapshot().xp, 8);
  assert.equal(reopened.snapshot().observationDays, 1);
  assert.deepEqual(reopened.toasts, ['観察を保存したよ']);
});

test('either height or leaf count alone saves an observation and earns 10 XP', async () => {
  for (const [field, value] of [['height', '12.5'], ['leaves', '3']]) {
    const page = await open();
    const form = page.record();
    form.elements[field].value = value;
    await submit(form);
    assert.equal(page.saved().entries[0][field], Number(value));
    assert.equal(page.snapshot().xp, 10);
  }
});

test('a new photo-only observation today earns 10 XP', async () => {
  const photo = 'data:image/jpeg;base64,AAAA';
  const page = await open(new Map(), {
    URL, Image:class { naturalWidth = 1; naturalHeight = 1; set src(value) { this.onload(); } },
    document:{createElement:() => ({getContext:() => ({fillRect() {}, drawImage() {}}), toDataURL:() => photo})}
  });
  const form = page.record();
  form.elements.upload.files = [new Blob(['image'], {type:'image/jpeg'})];
  await form.elements.upload.change();
  await submit(form);
  const [entry] = page.saved().entries;
  assert.deepEqual([entry.photo, entry.height, entry.leaves, entry.note], [photo, null, null, '']);
  assert.equal(page.snapshot().xp, 10);
});

test('a note-only day keeps the latest height and leaf count from their own measurement days', async () => {
  const page = await open();
  for (const [date, height, leaves, note] of [
    ['2026-05-06', '8', '3', ''], ['2026-05-08', '12', '', ''],
    ['2026-05-07', '', '0', ''], ['2026-05-09', '', '', 'つぼみが出た']
  ]) {
    const form = page.record();
    form.elements.date.value = date;
    form.elements.date.change();
    form.elements.height.value = height;
    form.elements.leaves.value = leaves;
    form.elements.note.value = note;
    await submit(form);
  }
  const [plant] = page.getPlants();
  assert.deepEqual([plant.height, plant.leaves, plant.date, plant.count], [12, 0, '2026-05-09', 4]);
  const html = page.render();
  assert.match(html, /<dd>12 <small>cm<\/small><\/dd>/);
  assert.match(html, /<dd>0 <small>枚<\/small><\/dd>/);
  const latest = page.saved().entries.find(row => row.date === '2026-05-09');
  assert.deepEqual([latest.height, latest.leaves], [null, null]);
});

test('a measured zero earns 10 XP and is plotted, while a day without a height is skipped', async () => {
  const page = await open();
  const measured = page.record();
  measured.elements.height.value = '0';
  await submit(measured);
  assert.equal(page.snapshot().xp, 10);
  const otherDate = page.record();
  otherDate.elements.date.value = '2026-05-08';
  otherDate.elements.date.change();
  otherDate.elements.leaves.value = '0';
  await submit(otherDate);
  assert.deepEqual(page.saved().entries.map(r => [r.height, r.leaves]), [[0, null], [null, 0]]);
  assert.equal(page.snapshot().xp, 10);
  const html = page.render();
  assert.equal(html.match(/<circle /g).length, 1);
  assert.match(html, /<title>[^<]*5月9日[^<]*0 cm<\/title>/);
  assert.doesNotMatch(html, /null|undefined|NaN/);
});

test('charts and comparison tables skip gaps per metric and preserve legacy measurements', async () => {
  const plants = ['A','B'].map(id => ({id, name:id, species:'bean', light:'日なた', fertilizer:'あり'}));
  const row = (plantId, day, height, leaves, note = '') => ({
    id:plantId + day, plantId, date:'2026-05-0' + day, height, leaves, note, photo:''
  });
  const entries = [row('A', 1, 2.5, 1, '最初の葉'), row('A', 2, null, null, '緑色'),
    row('A', 3, null, 2), row('A', 4, 5, null), row('B', 1, 3, null)];
  const original = JSON.stringify({plants, entries});
  const rows = new Map([[key, original]]);
  const page = await open(rows);
  const height = page.render('B', 'height');
  const leaves = page.render('B', 'leaves');
  for (const html of [height, leaves]) {
    assert.match(html, /草たけ 2\.5 cm <em>／<\/em> 葉の数 1 枚/);
    assert.match(html, /最初の葉/);
    assert.match(html, /緑色/);
    assert.doesNotMatch(html, /null|undefined|NaN|Infinity/);
  }
  const table = html => html.match(/<tbody>(.*?)<\/tbody>/s)[1];
  assert.equal(height.match(/<circle /g).length, 3);
  assert.match(table(height), /5月1日<\/th><td>2\.5 cm<\/td><td>3 cm/);
  assert.match(table(height), /5月4日<\/th><td>5 cm<\/td><td>記録なし/);
  assert.doesNotMatch(table(height), /5月[23]日/);
  // B has no leaf counts. A's measurements should still be visible.
  assert.equal(leaves.match(/<circle /g).length, 2);
  assert.match(table(leaves), /5月1日<\/th><td>1 枚<\/td><td>記録なし/);
  assert.match(table(leaves), /5月3日<\/th><td>2 枚<\/td><td>記録なし/);
  assert.doesNotMatch(table(leaves), /5月[24]日/);
  assert.equal(rows.get(key), original);
});

test('a notebook storage failure awards no XP and does not consume the first reward', async () => {
  const page = await open();
  const write = page.localStorage.setItem;
  page.localStorage.setItem = (name, value) => {
    if (name === key) throw new Error('Storage full');
    write(name, value);
  };
  const form = page.record();
  form.elements.note.value = '葉がふえた';
  await submit(form);
  assert.match(form.querySelector('.ob-error').textContent, /保存できません/);
  assert.equal(page.snapshot().xp, 0);
  assert.equal(page.snapshot().observationDays, 0);
  page.localStorage.setItem = write;
  await submit(form);
  assert.equal(page.snapshot().xp, 8);
});

test('a pending farmer lock cannot close a second form after the first note was saved', async () => {
  const page = await open();
  let release, closed = 0;
  const lock = new Promise(resolve => { release = resolve; });
  page.window.navigator.locks.request = (_, action) => lock.then(action);
  page.window.GardenApp.closeModal = () => { closed++; };
  const form = page.record();
  form.elements.note.value = '葉がふえた';
  const saved = submit(form);
  assert.equal(page.saved().entries.length, 1);
  assert.equal(closed, 1);
  assert.equal(page.snapshot().xp, 0);
  page.record();
  release();
  await saved;
  assert.equal(closed, 1);
  assert.equal(page.snapshot().xp, 8);
});
