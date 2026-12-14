const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const code = fs.readFileSync(path.join(__dirname, '..', 'first-play.js'), 'utf8');
const tour = 'kansatsu-garden.first-play.v1';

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

test('first play and comparison saves alone still open the comparison', () => {
  assert.equal(open({}).firstPlay.shouldStartComparison(), true);
  const {firstPlay, localStorage} = open({
    [tour]:'offered',
    'kansatsu-garden.farmer.v1':'{}',
    'kansatsu-garden.compare.v1':'{}',
    'kansatsu-garden.observations.v10':'{}',
    'kansatsu-garden.japan.v10.visit.shikoku':'1'
  });
  assert.equal(firstPlay.shouldStartComparison(), true);
  localStorage.setItem('kansatsu-garden.exploration.v1.visit.asia', '1');
  assert.equal(firstPlay.shouldStartComparison(), false);
});

test('started, dismissed and completed tours stay on the garden even without other data', () => {
  for (const mode of ['active', 'hidden', 'done']) {
    assert.equal(open({[tour]:mode}).firstPlay.shouldStartComparison(), false, mode);
  }
});
