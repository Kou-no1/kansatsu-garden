const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const key = 'kansatsu-garden.observations.v1';
const scripts = ['farmer-state.js', 'observations.js'].map(file =>
  new vm.Script(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), {filename:file}));

// Only the platform and modal are stubs. Use the real submit handler and both saved ledgers.
async function open(rows = new Map()) {
  const localStorage = {
    get length() { return rows.size; }, key:i => [...rows.keys()][i],
    getItem:name => rows.get(name) ?? null, setItem:(name, value) => rows.set(name, value)
  };
  const element = (value = '') => ({
    value, addEventListener(type, handler) { this[type] = handler; }, removeAttribute() {}, focus() {}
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
  const window = {
    localStorage, navigator:{locks:{request:(_, action) => action()}},
    GardenData:{species:[{id:'bean', name:'豆'}]}, GardenMaps:{placesFor:() => []}, GardenCompare:{notebook:() => ''},
    GardenApp:{modal, closeModal() {}, refresh() {}, toast() {}, escape:String, icon:() => '',
      measuredPlant:() => '', measurementScale:() => 20}
  };
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [2026, 4, 9, 12])); }
  }
  const context = vm.createContext({window, localStorage, Date:Clock, location:{hash:'#notebook'}});
  scripts.forEach(script => script.runInContext(context));
  const farmer = window.GardenFarmer, notebook = window.GardenObservations;
  await farmer.init();
  function record() {
    notebook.openRecord();
    return form;
  }
  function render() {
    const root = {querySelector:() => ({...element(), insertAdjacentHTML() {}}), querySelectorAll:() => []};
    notebook.render(root);
    return root.innerHTML;
  }
  return {record, render, window, localStorage, snapshot:farmer.snapshot, saved:() => JSON.parse(rows.get(key))};
}

const submit = form => form.submit({preventDefault() {}});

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

test('a date alone earns 8 XP once, even after editing, removing the row and reopening the garden', async () => {
  const rows = new Map();
  const page = await open(rows);
  const blank = page.record();
  assert.doesNotMatch(blank.html, /<input[^>]*name="(?:height|leaves)"[^>]*required/);
  await submit(blank);
  const [first] = page.saved().entries;
  assert.deepEqual([first.height, first.leaves, first.photo], [null, null, '']);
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
  await submit(reopened.record());
  assert.equal(reopened.saved().entries[0].plantId, first.plantId);
  assert.equal(reopened.snapshot().xp, 8);
  assert.equal(reopened.snapshot().observationDays, 1);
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

test('a notebook storage failure awards no XP and does not consume the first reward', async () => {
  const page = await open();
  const write = page.localStorage.setItem;
  page.localStorage.setItem = (name, value) => {
    if (name === key) throw new Error('Storage full');
    write(name, value);
  };
  const form = page.record();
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
  const saved = submit(page.record());
  assert.equal(page.saved().entries.length, 1);
  assert.equal(closed, 1);
  assert.equal(page.snapshot().xp, 0);
  page.record();
  release();
  await saved;
  assert.equal(closed, 1);
  assert.equal(page.snapshot().xp, 8);
});
