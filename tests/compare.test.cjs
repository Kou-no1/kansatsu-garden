const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const compareKey = 'kansatsu-garden.compare.v1';
const tourKey = 'kansatsu-garden.first-play.v1';
const legacy = {
  'kansatsu-garden.farmer.v1': '{"xp":47,"gold":23,"plants":[{"id":"old","species":"bean"}]}',
  'kansatsu-garden.observations.v1': '{"plants":[{"id":"pot"}],"entries":[{"plantId":"pot","height":4}]}',
  'kansatsu-garden.virtual.v1.plant.old': '{"species":"bean","plantedAt":100}',
  'kansatsu-garden.japan.v1.visit.shikoku': '1',
  'kansatsu-garden.exploration.v1.stamp.asia': '1'
};

function storage(rows) {
  return {
    ...rows,
    getItem(key) { return this[key] ?? null; },
    setItem(key, value) { this[key] = String(value); }
  };
}

function run(file, context) {
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', file), 'utf8'), context, {filename:file});
}

function engine(localStorage) {
  const window = {localStorage};
  run('compare.js', {window});
  return window.GardenCompare;
}

const keys = ['light', 'water', 'warm', 'fertilizer', 'air'];
const cases = Array.from({length: 2 ** keys.length}, (_, mask) => {
  const pot = Object.freeze(Object.fromEntries(keys.map((key, i) => [key, !(mask & (1 << i))])));
  const missing = keys.filter(key => !pot[key]);
  return {pot, missing};
});

function expected(pot, day) {
  if (day < 3 || !pot.water || !pot.warm || !pot.air) return [0, 'seed'];
  if (day < 5) return [1, 'sprout'];
  if (!pot.light) return [2, 'leggy'];
  if (!pot.fertilizer) return [2, 'small'];
  return [2, 'healthy'];
}

test('the week ends with leaves on both light treatments, while pods remain available in the garden', () => {
  const window = {};
  for (const file of ['species.js', 'growth-art.js', 'compare.js']) run(file, {window});
  const {GardenCompare, GardenGrowthArt} = window;
  const pots = [cases[0].pot, {...cases[0].pot, light:false}];
  for (const day of [5, 6, 7]) {
    const results = GardenCompare.compare(pots, day);
    assert.deepEqual(Array.from(results, result => result.growth), ['healthy', 'leggy']);
    for (const result of results) {
      assert.equal(result.stage, 2);
      assert.equal(GardenGrowthArt.file('bean', result.stage), 'leafy');
    }
  }
  assert.equal(GardenGrowthArt.file('bean', 3), 'bean');
});

test('all 32 × 32 pairs grow independently and only one factor on one pot may change', () => {
  const {compare, canChange} = engine();
  for (const a of cases) for (const b of cases) {
    const pots = [a.pot, b.pot];
    const label = 'missing on A [' + a.missing + '], B [' + b.missing + ']';
    assert.equal(canChange(pots), a.missing.length + b.missing.length <= 1, label);
    for (let day = 0; day <= 7; day++) {
      const result = compare(pots, day);
      assert.equal(result.length, 2);
      const stages = Array.from(result, item => [item.stage, item.growth]);
      assert.deepEqual(stages, pots.map(pot => expected(pot, day)), label + ', day ' + day);
    }
  }
});

test('withholding water after sprouting wilts the plant instead of reverting to a seed', () => {
  const {compare, canChange} = engine();
  const wet = {...cases[0].pot, sprouted:true};
  const dry = {...wet, water:false};
  for (const pots of [[wet, dry], [dry, wet]]) {
    assert.equal(canChange(pots), true);
    for (let day = 3; day <= 7; day++) {
      const result = compare(pots, day);
      const wilted = result[pots.indexOf(dry)];
      assert.equal(wilted.growth, 'wilted');
      assert(wilted.stage > 0);
      assert.equal(result[pots.indexOf(wet)].growth, expected(wet, day)[1]);
    }
  }
});

test('missing, corrupt or inaccessible comparison storage leaves saved gardens untouched', () => {
  for (const raw of [undefined, '{', 'null', '{"day":3,"pots":[null],"records":{}}', '{"day":-1}']) {
    const store = storage({...legacy, [tourKey]:'active'});
    if (raw !== undefined) store[compareKey] = raw;
    const before = {...store};
    const state = engine(store).load();
    assert.equal(state.day, 0);
    assert.equal(state.pots.length, 2);
    assert.notEqual(state.pots[0], state.pots[1]);
    assert(state.pots.every(pot => keys.every(key => pot[key] === true)));
    assert(Array.isArray(state.records) && !state.records.length);
    assert.deepEqual(store, before);
  }
  const denied = {getItem() { throw new Error('storage disabled'); }};
  assert.equal(engine(denied).load().day, 0);
});

test('reopening keeps a post-sprout experiment and its two notebook entries separate from real plants', () => {
  const pots = [cases[0].pot, {...cases[0].pot, water:false, sprouted:true}];
  const plants = ['A', 'B'].map(id => ({id, species:'bean'}));
  const entries = plants.map(({id}) => ({id:'row-' + id, plantId:id, date:'2026-12-14',
    height:4, leaves:4, note:'実験', photo:''}));
  const trial = {day:7, pots, unlocked:true, saved:true, records:[{plants, entries}]};
  const localStorage = storage({...legacy, [compareKey]:JSON.stringify(trial)});
  const {load, compare} = engine(localStorage);
  const restored = load();
  assert.deepEqual(JSON.parse(JSON.stringify(restored)), trial);
  assert.equal(compare(restored.pots, restored.day)[1].growth, 'wilted');
  for (const [key, raw] of Object.entries(legacy)) assert.equal(localStorage[key], raw);
});

test('invalid switches cannot enable a hidden condition or discard valid notes', () => {
  const pots = [cases[0].pot, {...cases[0].pot, air:false}];
  const plants = [{id:'A'},{id:'B'}];
  const entries = plants.map(({id}) => ({plantId:id, date:'2026-12-14', height:4, leaves:2, note:'実験'}));
  const localStorage = storage({[compareKey]:JSON.stringify({day:2, pots, records:[null, {plants,entries}]})});
  const state = engine(localStorage).load();
  assert.equal(state.day, 0);
  assert.equal(state.pots[1].air, true);
  assert.equal(state.records.length, 1);
});

test('first play keeps active, completed, dismissed and pre-tour gardens on their original path', () => {
  for (const mode of ['offered', 'active', 'hidden', 'done', undefined]) {
    const localStorage = storage(legacy);
    if (mode) localStorage[tourKey] = mode;
    const window = Object.assign(new EventTarget(), {localStorage});
    run('first-play.js', {window, localStorage, document:new EventTarget()});
    assert.equal(window.GardenFirstPlay.isOffered(), mode === 'offered');
    assert.equal(localStorage[tourKey], mode ?? 'hidden');
    for (const [key, raw] of Object.entries(legacy)) assert.equal(localStorage[key], raw);
  }
});

test('first play offers comparison to a new visitor even if only comparison data exists', () => {
  for (const rows of [{}, {[compareKey]:'{}'}]) {
    const localStorage = storage(rows);
    const window = Object.assign(new EventTarget(), {localStorage});
    run('first-play.js', {window, localStorage, document:new EventTarget()});
    assert.equal(window.GardenFirstPlay.isOffered(), true);
    assert.equal(localStorage[tourKey], 'offered');
  }
});
