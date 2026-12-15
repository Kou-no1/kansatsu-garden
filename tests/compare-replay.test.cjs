const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'compare.js'), 'utf8');
const storageKey = 'kansatsu-garden.compare.v1';

function open(trial) {
  let raw = JSON.stringify(trial);
  const localStorage = {
    getItem:key => key === storageKey ? raw : null,
    setItem(key, value) { assert.equal(key, storageKey); raw = value; }
  };
  const window = {
    localStorage, GardenApp:{icon:() => '', escape:String, art:() => ''},
    GardenData:{get:() => ({name:'インゲンマメ'})}, GardenFirstPlay:{isOffered:() => true}
  };
  vm.runInNewContext(code, {window, clearTimeout});
  return window.GardenCompare;
}

// Original compare.v1 notebook rows, before the healthy plant stopped at the leaf stage.
const normal = ['すべてあり　よく育った！', 16, 8];
const treatments = {
  light:['箱をかぶせる　ひょろひょろ…', 21, 5, {light:'日かげ'}],
  water:['水なし　芽が出ない', 0, 0],
  warm:['冷たい　芽が出ない', 0, 0],
  fertilizer:['肥料なし　葉が少ない', 8, 5, {fertilizer:'なし'}],
  air:['水にしずめる　芽が出ない', 0, 0]
};

function record(a = normal, b = normal) {
  const pots = [a, b];
  const plants = pots.map((pot, i) => ({id:'AB'[i], species:'bean', light:'日なた', fertilizer:'あり', ...pot[3]}));
  const entries = pots.map(([note, height, leaves], i) => ({
    plantId:plants[i].id, date:'2026-12-14', note, height, leaves, photo:''
  }));
  return {plants, entries};
}

test('each recorded treatment counts on either pot, including changes after sprouting', () => {
  const {changedCondition} = open();
  for (const [key, treatment] of Object.entries(treatments)) {
    assert.equal(changedCondition(record(treatment)), key);
    assert.equal(changedCondition(record(normal, treatment)), key);
  }
  assert.equal(changedCondition(record(['芽が出てから水なし　しおれた…', 4, 5])), 'water');
  assert.equal(changedCondition(record()), null);
});

test('two experiments with the same condition count once and unchanged pots do not count', () => {
  const {triedConditions} = open();
  const records = [record(treatments.water), record(), record(normal, treatments.water)];
  assert.deepEqual([...triedConditions(records)], ['water']);
});

test('progress comes from old compare.v1 records independently of the current pots', () => {
  const records = Object.values(treatments).map(treatment => record(treatment));
  const {load, triedConditions} = open({records, unlocked:true});
  const state = load();
  assert.equal(state.day, 0);
  assert.deepEqual(new Set(triedConditions(state.records)), new Set(Object.keys(treatments)));
  assert.deepEqual(JSON.parse(JSON.stringify(state.records)), records);
});

test('restarting a saved experiment keeps its record and unlocks air on fresh pots', () => {
  const pot = {light:true, water:true, warm:true, fertilizer:true, air:true};
  const records = [record(['芽が出てから水なし　しおれた…', 4, 5])];
  const pots = [{...pot, water:false, sprouted:true}, pot];
  const {load, restart} = open({day:7, pots, records, unlocked:false, saved:true});
  const saved = load();
  assert.equal(saved.saved, true);
  const next = restart(saved);
  assert.deepEqual(JSON.parse(JSON.stringify(next)), {day:0, pots:[pot, pot], records, unlocked:true, saved:false});
  assert.notEqual(next.pots[0], next.pots[1]);
});

test('the save and replay click handlers update progress and persist a fresh experiment', () => {
  const pot = {light:true, water:true, warm:true, fertilizer:true, air:true};
  const game = open({day:7, pots:[pot, {...pot, warm:false}], records:[], unlocked:false, saved:false});
  // Keep each control stable across repaints so the test exercises the bound handlers.
  const controls = new Map();
  function querySelector(selector) {
    if (!controls.has(selector)) controls.set(selector, Object.assign(new EventTarget(), {
      querySelector, dataset:{}, classList:{remove(){}, toggle(){}}, setAttribute(){}, focus(){}
    }));
    return controls.get(selector);
  }
  game.render({querySelector});
  const save = querySelector('[data-cp="next"]');
  const reset = querySelector('[data-cp="reset"]');
  const progress = querySelector('.cp-progress');
  assert.equal(save.dataset.cp, 'save');
  assert.equal(reset.innerHTML, 'はじめから');
  save.onclick({detail:0});
  const saved = game.load();
  assert.equal(saved.records.length, 1);
  assert.match(progress.innerHTML, /あたたかさ、ためした/);
  assert.match(progress.innerHTML, /つぎは 日光 を変えてみよう/);
  assert.match(progress.innerHTML, /空気、まだ使えない/);
  assert.equal(reset.innerHTML, 'べつの条件でくらべる');
  reset.onclick();
  assert.deepEqual(game.load(), game.restart(saved));
  assert.match(progress.innerHTML, /ためした条件 1\/5/);
  assert.doesNotMatch(progress.innerHTML, /まだ使えない/);
});

test('the garden and notebook link to comparison before and after the first record', () => {
  const empty = open();
  assert.match(empty.entrance(), /0\s*\/\s*5/);
  assert.match(empty.notebook(), /まだ実験していないよ/);
  const played = open({records:[record(treatments.air), record(treatments.light), record(treatments.air)], unlocked:true});
  assert.match(played.entrance(), /2\s*\/\s*5/);
  assert.doesNotMatch(played.notebook(), /まだ実験していないよ/);
  assert.match(played.notebook(), /水にしずめる/);
  for (const page of [empty, played]) {
    assert.match(page.entrance(), /href="#compare"/);
    assert.match(page.notebook(), /href="#compare"/);
  }
});
