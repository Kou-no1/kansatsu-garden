const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'first-play.js'), 'utf8');
const tour = 'kansatsu-garden.first-play.v1';
const farmer = 'kansatsu-garden.farmer.v1';

function open(rows) {
  const localStorage = {
    ...rows,
    getItem(key) { return this[key] ?? null; },
    setItem(key, value) { this[key] = String(value); }
  };
  const window = Object.assign(new EventTarget(), {localStorage});
  vm.runInNewContext(code, {window, document:new EventTarget(), localStorage});
  return {firstPlay:window.GardenFirstPlay, localStorage};
}

test('an ignored tour does not redirect returning players away from their garden', () => {
  for (const key of [
    'kansatsu-garden.virtual.v1.plant.old',
    'kansatsu-garden.virtual.v1.learned.bean',
    'kansatsu-garden.observations.v1',
    'kansatsu-garden.japan.v1.visit.shikoku',
    'kansatsu-garden.exploration.v1.stamp.asia'
  ]) {
    const {firstPlay, localStorage} = open({[tour]:'offered', [key]:'1'});
    assert.equal(firstPlay.shouldStartComparison(), false, key);
    assert.equal(firstPlay.isOffered(), true);
    assert.equal(localStorage[tour], 'offered');
    assert.equal(localStorage[key], '1');
  }
});

test('an offered tour stays on the garden after the first farmer action', () => {
  for (const revision of [2, 5]) {
    const profile = JSON.stringify({revision, xp:4, gold:0});
    const {firstPlay, localStorage} = open({[tour]:'offered', [farmer]:profile});
    assert.equal(firstPlay.shouldStartComparison(), false);
    assert.equal(localStorage[tour], 'offered');
    assert.equal(localStorage[farmer], profile);
  }
});

test('the initial farmer revision still opens comparison without changing either save', () => {
  const profile = '{"revision":1}';
  const {firstPlay, localStorage} = open({[tour]:'offered', [farmer]:profile});
  assert.equal(firstPlay.shouldStartComparison(), true);
  assert.equal(localStorage[tour], 'offered');
  assert.equal(localStorage[farmer], profile);
});

test('an unreadable or malformed farmer save leaves the existing garden checks in effect', () => {
  for (const readDenied of [false, true]) {
    const profile = readDenied ? '{"revision":5}' : '{';
    const {firstPlay, localStorage} = open({[tour]:'offered', [farmer]:profile});
    if (readDenied) {
      localStorage.getItem = function (key) {
        if (key === farmer) throw new Error('read denied');
        return this[key] ?? null;
      };
    }
    assert.equal(firstPlay.shouldStartComparison(), true);
    localStorage.setItem('kansatsu-garden.observations.v1', '{}');
    assert.equal(firstPlay.shouldStartComparison(), false);
    assert.equal(localStorage[tour], 'offered');
    assert.equal(localStorage[farmer], profile);
  }
});

test('a farmer save without a revision and comparison saves alone still open the comparison', () => {
  assert.equal(open({}).firstPlay.shouldStartComparison(), true);
  const {firstPlay, localStorage} = open({
    [tour]:'offered',
    [farmer]:'{}', // No revision means no evidence of a garden action.
    'kansatsu-garden.compare.v1':'{}',
    'kansatsu-garden.observations.v10':'{}',
    'kansatsu-garden.japan.v10.visit.shikoku':'1'
  });
  assert.equal(firstPlay.shouldStartComparison(), true);
  localStorage.setItem('kansatsu-garden.exploration.v1.visit.asia', '1');
  assert.equal(firstPlay.shouldStartComparison(), false);
  assert.equal(localStorage[tour], 'offered');
  assert.equal(localStorage[farmer], '{}');
});

test('started, dismissed and completed tours stay on the garden even without other data', () => {
  for (const mode of ['active', 'hidden', 'done']) {
    assert.equal(open({[tour]:mode}).firstPlay.shouldStartComparison(), false, mode);
  }
});
