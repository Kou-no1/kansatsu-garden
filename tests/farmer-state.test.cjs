const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'farmer-state.js'), 'utf8');
const key = 'kansatsu-garden.farmer.v1';

function browser() {
  const rows = new Map();
  let pending = Promise.resolve();
  const locks = {request(name, action) {
    assert.equal(name, key);
    const result = pending.then(action);
    pending = result.catch(() => {});
    return result;
  }};
  const localStorage = {
    get length() { return rows.size; }, key:i => [...rows.keys()][i],
    getItem:id => rows.get(id) ?? null, setItem:(id, value) => rows.set(id, value)
  };
  let now = new Date(2026, 4, 9, 12).getTime();
  class Clock extends Date {
    constructor(...args) { super(...(args.length ? args : [now])); }
    static now() { return now; }
  }
  function tab(overrides = {}) {
    const events = new EventTarget();
    const window = {navigator:{locks}, localStorage, dispatchEvent:e => events.dispatchEvent(e),
      addEventListener:(...args) => events.addEventListener(...args),
      GardenData:{species:['sunflower', 'morning', 'bean', 'fern', 'rice', 'moss'].map(id => ({id, name:id}))},
      GardenMaps:{maps:[{id:'atlas', data:{regions:[{id:'asia', name:'アジア'}]}}]},
      GardenCare:{get:id => ({level:id === 'fern' ? 2 : id === 'moss' ? 3 : 1,
        feedKind:id === 'fern' ? 'habitat-kit' : 'fertilizer'})}, ...overrides};
    vm.runInNewContext(code, {window, Date:Clock, Event});
    return {f:window.GardenFarmer, events};
  }
  function today() {
    const d = new Clock();
    return [d.getFullYear(), String(d.getMonth()+1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
  }
  return {tab, rows, localStorage, today, nextDay(days = 1) { now += days * 86400000; }};
}

async function openFarmer(b) {
  const f = b.tab().f;
  const result = await f.init();
  assert.equal(result.levelUp, undefined);
  return f;
}

// Use the real save format. Only pre-migration saves lack the highest level.
async function openAtXp(b, xp, highestLevel = 1) {
  if (!b.rows.has(key)) await openFarmer(b);
  const saved = JSON.parse(b.rows.get(key));
  saved.xp = xp;
  if (highestLevel === null) delete saved.highestLevel;
  else saved.highestLevel = highestLevel;
  b.rows.set(key, JSON.stringify(saved));
  return openFarmer(b);
}

test('imports all old plants, original growth clocks and watering dates once', async () => {
  const b = browser();
  const p = {id:'starter-sunflower', species:'sunflower', plantedAt:100, starter:true, waterDays:4, lastWatered:'2026-05-09'};
  b.rows.set('kansatsu-garden.virtual.v1.plant.' + p.id, JSON.stringify(p));
  b.rows.set('kansatsu-garden.virtual.v1.learned.sunflower', 'true');
  for (let i = 0; i < 9; i++) b.rows.set('kansatsu-garden.virtual.v1.plant.p' + i, JSON.stringify({...p, id:'p' + i, starter:false}));
  const {f} = b.tab();
  await f.init();
  assert.equal(f.snapshot().occupied, 12);
  assert.equal(f.snapshot().capacity, 13);
  assert.equal(f.getPlants().find(entry => entry.id === p.id).plantedAt, 100);
  assert.equal(f.isCared(p.id, 'water'), true);
  assert.equal((await f.care(p.id, 'water')).reason, 'today');
  assert.equal(f.snapshot().xp, 0);
  assert.equal((await f.claimSeed('sunflower')).first, true);
  assert.equal((await f.claimSeed('sunflower')).reason, 'stock');
  const reopened = b.tab().f;
  await reopened.init();
  assert.equal(reopened.snapshot().gold, 6);
  assert.equal(reopened.getPlants().length, 12);
  assert.equal(reopened.getPlants().find(entry => entry.id === p.id).waterDays, 4);
});

test('concurrent windows claim each trip and quiz reward once and never spend a seed twice', async () => {
  const b = browser();
  const a = b.tab();
  const other = b.tab();
  await Promise.all([a.f.init(), other.f.init()]);
  const trips = await Promise.all([a.f.claimTrip('atlas', 'asia'), other.f.claimTrip('atlas', 'asia')]);
  assert.equal(trips.filter(r => r.ok).length, 1);
  const claims = await Promise.all([other.f.claimSeed('rice'), a.f.claimSeed('rice')]);
  assert.equal(claims.filter(r => r.ok).length, 1);
  const plants = await Promise.all([a.f.plant('rice'), other.f.plant('rice')]);
  assert.equal(plants.filter(r => r.ok).length, 1);
  assert.equal(other.f.snapshot().occupied, 4);
  assert.equal(other.f.snapshot().seeds.rice, 0);
  assert.equal((await other.f.claimSeed('rice')).first, false);
  assert.equal(other.f.snapshot().gold, 18);
  assert.equal(other.f.snapshot().xp, 7);
  b.nextDay();
  assert.equal((await other.f.claimTrip('atlas', 'asia')).gold, 2);
  assert.equal((await other.f.claimTrip('atlas', 'asia')).reason, 'visited');
  a.events.dispatchEvent(new Event('focus'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(a.f.snapshot().gold, 20);
  assert.equal(a.f.snapshot().xp, 7);
});

test('level and capacity gates preserve seeds, expansions spend the shown price and open space', async () => {
  const b = browser();
  const f = b.tab().f;
  await f.init();
  assert.equal((await f.expand()).reason, 'gold');
  assert.equal((await f.claimTrip('atlas', 'missing')).reason, 'region');
  assert.equal((await f.claimSeed('missing')).reason, 'species');
  assert.equal((await f.plant('bean')).reason, 'seed');
  await f.claimSeed('fern');
  assert.equal(f.requirement('fern'), 2);
  assert.equal((await f.plant('fern')).reason, 'level');
  assert.equal(f.snapshot().seeds.fern, 1);
  await f.claimSeed('morning');
  await f.claimSeed('bean');
  assert.equal(f.snapshot().xp, 12);
  assert.equal(f.snapshot().level, 1);
  assert.equal((await openFarmer(b)).snapshot().level, 1);
  assert.equal((await f.plant('fern')).reason, 'level');
  assert.equal(f.snapshot().seeds.fern, 1);
  await f.claimSeed('sunflower');
  for (let day = 0; day < 4; day++) {
    if (day) b.nextDay();
    for (const p of f.getPlants()) assert.equal((await f.care(p.id, 'water')).xp, 2);
  }
  assert.equal(f.snapshot().xp, 40);
  assert.equal(f.snapshot().level, 2);
  for (const id of ['fern', 'morning', 'bean']) assert.equal((await f.plant(id)).ok, true);
  await f.claimSeed('rice');
  assert.equal((await f.plant('rice')).reason, 'space');
  assert.equal(f.snapshot().seeds.rice, 1);
  const before = f.snapshot();
  await f.expand();
  assert.equal(f.snapshot().gold, before.gold - before.expansionCost);
  assert.equal(f.snapshot().capacity, before.capacity + 3);
  assert.equal((await f.plant('rice')).ok, true);
});

test('new saves use exact level thresholds and have no next goal at level 5', async () => {
  const areas = ['花だん', '田んぼ', 'つる棚', '木の広場', '池'];
  for (const [xp, level, next] of [
    [0, 1, 40], [39, 1, 40], [40, 2, 120], [119, 2, 120], [120, 3, 260],
    [259, 3, 260], [260, 4, 450], [449, 4, 450], [450, 5, null], [9999, 5, null]
  ]) {
    const f = await openAtXp(browser(), xp);
    const s = f.snapshot();
    assert.deepEqual([s.xp, s.level, s.nextLevelXp], [xp, level, next], 'xp=' + xp);
    assert.equal(s.area, areas[level - 1]);
  }
});

test('migrating an untouched garden keeps revision 1 so first play remains available', async () => {
  const b = browser();
  await openAtXp(b, 0, null);
  const saved = JSON.parse(b.rows.get(key));
  assert.equal(saved.highestLevel, 1);
  assert.equal(saved.revision, 1);
});

test('care paid before the upgrade counts towards today without taking away old XP', async () => {
  for (const [prior, left] of [[5, 1], [6, 0], [9, 0]]) {
    const b = browser();
    await openFarmer(b);
    const old = JSON.parse(b.rows.get(key));
    delete old.highestLevel;
    old.xp = prior;
    old.items.fertilizer = 2;
    const today = '2026-05-09';
    for (const plant of old.plants.slice(0, prior === 5 ? 1 : 3)) plant.lastWatered = today;
    if (prior !== 6) old.plants[0].lastFed = today;
    b.rows.set(key, JSON.stringify(old));
    const f = await openFarmer(b);
    assert.equal(f.snapshot().xp, prior);
    assert.equal(f.snapshot().careXpToday, 6 - left);
    assert.equal((await f.care('starter-bean', 'fertilizer')).xp, left);
    assert.equal(f.snapshot().xp, prior + left);
    b.nextDay();
    assert.equal((await f.care('starter-bean', 'water')).xp, 2);
  }
});

test('legacy XP preserves earned planting rights and persists the highest level on reopening', async () => {
  for (const [xp, oldLevel] of [[12, 2], [72, 4], [108, 5], [9999, 5]]) {
    const migrated = await openAtXp(browser(), xp, null);
    assert.equal(migrated.snapshot().level, oldLevel, 'legacy xp=' + xp);
  }
  const b = browser();
  const original = await openFarmer(b);
  await original.claimSeed('moss');
  await original.claimTrip('atlas', 'asia');
  const legacy = await openAtXp(b, 36, null);
  assert.equal(legacy.snapshot().xp, 36);
  assert.equal(legacy.snapshot().level, 3);
  assert.equal(legacy.snapshot().nextLevelXp, 260);
  assert.equal(legacy.snapshot().gold, original.snapshot().gold);
  assert.equal(legacy.canPlant('moss').ok, true);
  assert.equal((await legacy.plant('moss')).ok, true);
  assert.equal(JSON.parse(b.rows.get(key)).highestLevel, 3);
  const reopened = await openFarmer(b);
  assert.equal(reopened.snapshot().level, 3);
  assert.equal(reopened.snapshot().occupied, 4);
  assert.equal((await reopened.claimSeed('fern')).levelUp, undefined);
  assert.equal(reopened.snapshot().xp, 40);
  assert.equal(reopened.snapshot().level, 3);
});

test('each XP source announces only a newly attained level and saves it with the award', async () => {
  for (const [xp, target, grant] of [
    [36, 2, f => f.claimSeed('rice')],
    [117, 3, f => f.claimTrip('atlas', 'asia')],
    [258, 4, f => f.care('starter-bean', 'water')],
    [442, 5, f => f.recordObservation({plantId:'pot-a', date:'2026-05-09', note:'つぼみが開いた'})]
  ]) {
    const b = browser();
    const f = await openAtXp(b, xp, target - 1);
    const result = await grant(f);
    assert.equal(result.levelUp, target);
    assert.equal(f.snapshot().level, target);
    assert(result.message.includes('ガーデンLv' + target + 'になった！'));
    assert(result.message.includes(f.snapshot().area + 'がひらいたよ。'));
    assert.equal(JSON.parse(b.rows.get(key)).highestLevel, target);
    const reopened = await openFarmer(b);
    assert.equal((await grant(reopened)).levelUp, undefined);
    const followup = await reopened.claimSeed('morning');
    assert.equal(followup.levelUp, undefined);
    assert.doesNotMatch(followup.message, /ガーデンLv/);
    assert.equal(reopened.snapshot().level, target);
  }
});

test('empty observations cannot claim XP or consume a plant’s first reward of the day', async () => {
  const b = browser();
  const f = await openFarmer(b);
  const before = b.rows.get(key);
  for (const note of [undefined, '', ' 　\n']) {
    const result = await f.recordObservation({plantId:'pot-a', date:b.today(), height:null, leaves:null, photo:'', note});
    assert.equal(result.ok, false);
    assert.equal(result.reason, 'empty');
    assert.equal(b.rows.get(key), before);
  }
  assert.equal(f.snapshot().observationDays, 0);
  assert.equal((await f.recordObservation({plantId:'pot-a', date:b.today(), note:'葉がひらいた'})).xp, 8);
});

test('a date other than today leaves the observation ledger and today’s reward untouched', async () => {
  const b = browser();
  const f = await openFarmer(b);
  const before = b.rows.get(key);
  for (const date of ['2026-05-08', '2026-05-10', undefined]) {
    const result = await f.recordObservation({plantId:'pot-a', date, height:12});
    assert.equal(result.xp, 0);
    assert.equal(f.snapshot().observationDays, 0);
    assert.equal(b.rows.get(key), before);
  }
  assert.equal((await f.recordObservation({plantId:'pot-a', date:b.today(), height:12})).xp, 10);
});

test('observation XP uses device day and plant, with a single measurement or photo bonus including zero', async () => {
  const b = browser();
  const f = await openFarmer(b);
  const photo = 'data:image/jpeg;base64,AA==';
  const memo = {plantId:'pot-a', date:b.today(), height:null, leaves:null, photo:'', note:'新しい葉が出た'};
  assert.equal((await f.recordObservation({plantId:''})).reason, 'plant');
  assert.equal(f.snapshot().observationDays, 0);
  assert.equal((await f.recordObservation(memo)).xp, 8);
  const duplicate = await f.recordObservation({...memo, height:5, photo});
  assert.equal(duplicate.xp, 0);
  assert.equal(duplicate.bonus, 0);
  assert.equal(f.snapshot().xp, 8);
  for (const [i, fields] of [{height:0}, {leaves:0}, {photo}, {height:1.5, leaves:3, photo}].entries()) {
    const reward = await f.recordObservation({plantId:'other-' + i, date:b.today(), ...fields});
    assert.equal(reward.xp, 10);
    assert.equal(reward.bonus, 0);
  }
  assert.equal(f.snapshot().observationDays, 1);
  assert.equal(f.snapshot().xp, 48);
  const reopened = await openFarmer(b);
  assert.equal((await reopened.recordObservation(memo)).xp, 0);
  assert.equal(reopened.snapshot().xp, 48);
  b.nextDay();
  assert.equal((await reopened.recordObservation(memo)).xp, 0);
  assert.equal((await reopened.recordObservation({...memo, date:b.today()})).xp, 8);
  assert.equal(reopened.snapshot().observationDays, 2);
  assert.equal(reopened.snapshot().xp, 56);
});

test('every fifth distinct observation day pays once across gaps, restarts and concurrent tabs', async () => {
  const b = browser();
  const [a, other] = await Promise.all([openFarmer(b), openFarmer(b)]);
  for (let day = 1; day <= 10; day++) {
    if (day > 1) b.nextDay(3);
    const results = await Promise.all([a, other].map(f => f.recordObservation({plantId:'pot-a', date:b.today(), note:'葉が大きくなった'})));
    const bonus = day % 5 === 0 ? 10 : 0;
    assert.equal(results.filter(r => r.xp > 0).length, 1);
    const paid = results.find(r => r.xp > 0);
    assert.equal(paid.xp, 8 + bonus);
    assert.equal(paid.bonus, bonus);
    assert.equal(results.filter(r => r.levelUp).length, day === 5 ? 1 : 0);
    const reopened = await openFarmer(b);
    assert.equal(reopened.snapshot().observationDays, day);
    assert.equal(reopened.snapshot().xp, 8 * day + 10 * Math.floor(day / 5));
  }
  const secondPlant = await other.recordObservation({plantId:'pot-b', date:b.today(), note:'葉が丸い'});
  assert.equal(secondPlant.xp, 8);
  assert.equal(secondPlant.bonus, 0);
  assert.equal(other.snapshot().observationDays, 10);
  assert.equal(other.snapshot().xp, 108);
});

test('daily care, species-specific supplies and individual ranks survive reopening', async () => {
  const b = browser();
  const f = b.tab().f;
  await f.init();
  const id = 'starter-sunflower';
  await f.claimTrip('atlas', 'asia');
  assert.equal((await f.care(id, 'fertilizer')).reason, 'item');
  await f.buy('habitat-kit');
  assert.equal((await f.care(id, 'habitat-kit')).reason, 'fit');
  assert.equal(f.snapshot().items['habitat-kit'], 1);
  await f.buy('fertilizer');
  assert.equal((await f.buy('fertilizer')).reason, 'gold');
  const start = f.snapshot();
  await f.care(id, 'water');
  await f.care(id, 'fertilizer');
  assert.equal(f.isCared(id, 'fertilizer'), true);
  assert.equal((await f.care(id, 'fertilizer')).reason, 'today');
  assert.equal((await f.care(id, 'water')).reason, 'today');
  assert.equal(f.snapshot().xp, start.xp + 5);
  assert.equal(f.snapshot().items.fertilizer, 0);
  assert.equal(f.getPlants().find(p => p.id === id).careRank, 2);
  b.nextDay();
  const reopened = b.tab().f;
  await reopened.init();
  assert.equal(reopened.isCared(id, 'water'), false);
  assert.equal(reopened.getPlants().find(p => p.id === id).fitCareDays, 1);
  await reopened.care(id, 'water');
  assert.equal(reopened.getPlants().find(p => p.id === id).waterDays, 2);
});

test('daily care shares six XP across plants and tabs, while actions and other rewards continue', async () => {
  const b = browser();
  const f = await openFarmer(b);
  await f.claimSeed('rice');
  await f.buy('fertilizer');
  assert.equal((await f.care('starter-bean', 'water')).xp, 2);
  assert.equal((await f.care('starter-bean', 'fertilizer')).xp, 3);
  assert.equal(f.snapshot().careXpToday, 5);
  const other = await openFarmer(b);
  const results = await Promise.all([
    f.care('starter-sunflower', 'water'),
    other.care('starter-morning', 'water')
  ]);
  assert(results.every(r => r.ok));
  assert.deepEqual(results.map(r => r.xp).sort(), [0, 1]);
  for (const result of results) {
    assert.match(result.message, /今日のおせわの経験値は ここまで。実物の観察をすると まだふえるよ。/);
  }
  assert.match(results.find(r => r.xp === 1).message, /経験値が1ふえたよ/);
  assert.doesNotMatch(results.find(r => r.xp === 0).message, /経験値が\d+ふえたよ/);

  const reopened = await openFarmer(b);
  assert.equal(reopened.snapshot().careXpToday, 6);
  assert.equal(reopened.snapshot().xp, 10);
  assert(reopened.getPlants().every(p => p.waterDays === 1));
  assert.equal((await reopened.claimTrip('atlas', 'asia')).xp, 3);
  assert.equal((await reopened.claimSeed('moss')).xp, 4);
  assert.equal((await reopened.recordObservation({plantId:'pot-a', date:b.today(), note:'芽が出た'})).xp, 8);
  await reopened.buy('fertilizer');
  const capped = await reopened.care('starter-morning', 'fertilizer');
  assert.equal(capped.ok, true);
  assert.equal(capped.xp, 0);
  assert.equal(reopened.snapshot().items.fertilizer, 0);
  assert.equal(reopened.getPlants().find(p => p.id === 'starter-morning').fitCareDays, 1);
  assert.equal((await reopened.care('starter-morning', 'fertilizer')).reason, 'today');
  assert.equal(reopened.snapshot().xp, 25);
  b.nextDay();
  assert.equal(reopened.snapshot().careXpToday, 0);
  assert.equal((await reopened.care('starter-morning', 'water')).xp, 2);
  assert.equal(reopened.snapshot().careXpToday, 2);
  assert.equal(reopened.snapshot().xp, 27);
});

test('an unsaved observation award leaves its day and level available for a retry', async () => {
  const b = browser();
  const f = await openAtXp(b, 32);
  const before = b.rows.get(key);
  const write = b.localStorage.setItem;
  b.localStorage.setItem = () => { throw new Error('quota exceeded'); };
  const observation = {plantId:'pot-a', date:b.today(), note:'茎が伸びた'};
  const failed = await f.recordObservation(observation);
  assert.equal(failed.reason, 'save');
  assert.equal(failed.levelUp, undefined);
  assert.equal(f.snapshot().xp, 32);
  assert.equal(f.snapshot().observationDays, 0);
  assert.equal(b.rows.get(key), before);
  b.localStorage.setItem = write;
  const retry = await f.recordObservation(observation);
  assert.equal(retry.xp, 8);
  assert.equal(retry.levelUp, 2);
  assert.equal(f.snapshot().observationDays, 1);
});

test('a failed commit leaves coins, seeds, and plants at their last saved values', async () => {
  const b = browser();
  const f = b.tab().f;
  await f.init();
  await f.claimSeed('bean');
  const previous = JSON.stringify(f.snapshot());
  const write = b.localStorage.setItem;
  b.localStorage.setItem = () => { throw new Error('quota exceeded'); };
  assert.equal((await f.plant('bean')).reason, 'save');
  assert.equal((await f.buy('fertilizer')).reason, 'save');
  assert.equal(JSON.stringify(f.snapshot()), previous);
  b.localStorage.setItem = write;
  assert.equal((await f.plant('bean')).ok, true);
  assert.equal((await f.plant('bean')).reason, 'seed');
});

test('restricted storage still opens the game; a readable existing garden stays intact', async () => {
  const b = browser();
  const denied = {getItem() { throw new Error('storage disabled'); }};
  const indexedDB = {open() { throw new Error('database disabled'); }};
  const limited = b.tab({localStorage:denied, navigator:{}, indexedDB}).f;
  await limited.init();
  assert.equal(limited.snapshot().sessionOnly, true);
  assert.equal((await limited.claimSeed('rice')).ok, true);
  assert.equal(limited.snapshot().gold, 6);
  const saved = b.tab().f;
  await saved.init();
  await saved.claimTrip('atlas', 'asia');
  const raw = b.rows.get(key);
  const reader = b.tab({navigator:{}, indexedDB}).f;
  await reader.init();
  assert.equal(reader.snapshot().gold, 12);
  assert.equal((await reader.claimSeed('rice')).reason, 'save');
  assert.equal(b.rows.get(key), raw);
});
