(() => {
  'use strict';

  const storageKey = 'kansatsu-garden.compare.v1';
  const lastDay = 7;
  const sproutDay = 3;
  const conditions = {
    light: ['日光', 'sun', '箱をかぶせる', 'box'],
    water: ['水', 'droplet', '水なし'],
    warm: ['あたたかさ', 'warmth', '冷たい'],
    fertilizer: ['肥料', 'fertilizer', '肥料なし'],
    air: ['空気', 'air', '水にしずめる']
  };
  const keys = Object.keys(conditions);
  const names = ['A', 'B'];
  const app = () => window.GardenApp;
  const icon = (name, size) => app().icon(name, size);

  // Two sets of switches and elapsed days in, independent growth stages out.
  // sprouted remembers germination if water is withdrawn later.
  function compare(pots, day) {
    return pots.map(pot => {
      if (day < sproutDay || (!pot.sprouted && !(pot.water && pot.warm && pot.air))) {
        return {stage:0, growth:'seed'};
      }
      if (!pot.water) return {stage:day < 5 ? 1 : 2, growth:'wilted'};
      if (day < 5) return {stage:1, growth:'sprout'};
      if (!pot.light) return {stage:2, growth:'leggy'};
      if (!pot.fertilizer) return {stage:2, growth:'small'};
      // The seven-day comparison ends with leaves, before pods form.
      return {stage:2, growth:'healthy'};
    });
  }

  function canChange(pots) {
    return pots.reduce((count, pot) => count + keys.filter(key => !pot[key]).length, 0) <= 1;
  }

  // Illustrative readings belong to stages, not a numerical growth simulation.
  const readings = {
    seed:[0, 0, '芽が出ない'], sprout:[3, 2, '芽が出た！'],
    healthy:[11, 5, '葉がひらいた！'], leggy:[21, 5, 'ひょろひょろ…'],
    small:[8, 3, '葉が少ない'], wilted:[4, 5, 'しおれた…']
  };

  function reading({stage, growth}) {
    if (growth === 'wilted' && stage === 1) return [2, 2, 'しおれた…'];
    return readings[growth];
  }

  function newTrial() {
    return {day:0, pots:names.map(() => Object.fromEntries(keys.map(key => [key, true])))};
  }

  function restart({records, unlocked, day}) {
    return {...newTrial(), records, saved:false, unlocked:unlocked || day === lastDay};
  }

  function validRecord(record) {
    return Array.isArray(record?.plants) && Array.isArray(record.entries) &&
      record.plants.length === 2 && record.entries.length === 2 &&
      record.entries.every((row, i) => row && record.plants[i] && row.plantId === record.plants[i].id &&
        typeof row.date === 'string' && typeof row.note === 'string' && Number.isFinite(row.height) && Number.isFinite(row.leaves));
  }

  function load() {
    let saved;
    try { saved = JSON.parse(window.localStorage.getItem(storageKey)); } catch { /* Play in memory. */ }
    const records = Array.isArray(saved?.records) ? saved.records.filter(validRecord) : [];
    const state = {...newTrial(), records, unlocked:saved?.unlocked === true, saved:false};
    if (Number.isInteger(saved?.day) && saved.day >= 0 && saved.day <= lastDay &&
        Array.isArray(saved.pots) && saved.pots.length === 2 &&
        saved.pots.every(pot => pot && keys.every(key => typeof pot[key] === 'boolean') &&
          (pot.air || state.unlocked) && (pot.sprouted === undefined ||
            (pot.sprouted === true && saved.day >= sproutDay && pot.warm && pot.air))) && canChange(saved.pots)) {
      state.day = saved.day;
      state.pots = saved.pots;
      state.saved = saved.saved === true && state.day === lastDay && records.length > 0;
    }
    return state;
  }

  let state = load();
  function persist(next) {
    try {
      window.localStorage.setItem(storageKey, JSON.stringify(next));
      return true;
    } catch {
      app().toast('この端末に保存できませんでした。');
      return false;
    }
  }

  function otherCondition(pot) {
    const key = keys.find(key => !pot[key]);
    if (!key) return 'すべてあり';
    return (pot.sprouted ? '芽が出てから' : '') + conditions[key][2];
  }

  // compare.v1 stores the treatment before the full-width space in each note.
  // The result text and measurements have changed between versions.
  function changedCondition({plants, entries}) {
    const [a, b] = plants;
    if (a.light && b.light && a.light !== b.light) return 'light';
    if (a.fertilizer && b.fertilizer && a.fertilizer !== b.fertilizer) return 'fertilizer';
    const labels = entries.map(row => row.note.split('　', 1)[0].replace(/^芽が出てから/, ''));
    if (labels[0] === labels[1]) return null;
    return keys.find(key => labels.includes(conditions[key][2])) || null;
  }

  function triedConditions(records) {
    return new Set(records.map(changedCondition).filter(Boolean));
  }

  // Use the notebook's plant/entry format, kept apart from actual measurements
  // so experiments never create real plants or complete the recording mission.
  function saveResult() {
    const now = new Date();
    const date = [now.getFullYear(), String(now.getMonth()+1).padStart(2,'0'), String(now.getDate()).padStart(2,'0')].join('-');
    const plants = state.pots.map((pot, i) => ({
      id:'compare-' + now.getTime() + names[i], name:'くらべる鉢 ' + names[i], species:'bean',
      speciesName:window.GardenData.get('bean').name, light:pot.light ? '日なた' : '日かげ', fertilizer:pot.fertilizer ? 'あり' : 'なし'
    }));
    const entries = compare(state.pots, state.day).map((result, i) => {
      const [height, leaves, label] = reading(result);
      return {id:plants[i].id + '-result', plantId:plants[i].id, date, height, leaves,
        note:otherCondition(state.pots[i]) + '　' + label, photo:''};
    });
    const next = {...state, saved:true, records:[{plants, entries}, ...state.records]};
    if (persist(next)) state = next;
  }

  function notebook() {
    const link = `<a href="#compare">くらべる鉢へ ${icon('arrow-right',17)}</a>`;
    if (!state.records.length) {
      return `<section class="ob-panel cp-notes"><h2>${icon('notebook')} くらべる鉢</h2>
        <p>まだ実験していないよ</p>${link}</section>`;
    }
    const esc = app().escape;
    return `<section class="ob-panel cp-notes"><h2>${icon('notebook')} くらべる鉢の記録</h2>
      <p>インゲンマメの実験・${lastDay}日目（モデル）</p>
      ${state.records.map(({entries}, i) => `<details ${i === 0 ? 'open' : ''}>
        <summary>${esc(entries[0].date)}　実験 ${state.records.length-i}</summary>
        ${entries.map((row, j) => `<p><b>${names[j]}</b> ${esc(row.note)} <span>草たけ ${row.height} cm ・ 葉 ${row.leaves} 枚</span></p>`).join('')}
      </details>`).join('')}
      ${link}</section>`;
  }

  function entrance() {
    const count = triedConditions(state.records).size;
    return `<a class="cp-entry" href="#compare">
      <span class="cp-entry-pots">${icon('pot',34)}${icon('pot',34)}</span>
      <span class="cp-entry-title">くらべる鉢</span>
      <span class="cp-entry-count">ためした条件 <b>${count}/${keys.length}</b></span>
      ${icon('chevron-right',22)}</a>`;
  }

  function progress() {
    const tried = triedConditions(state.records);
    const next = keys.find(key => !tried.has(key) && (key !== 'air' || state.unlocked));
    const message = tried.size === keys.length ? '5つの条件を ぜんぶ ためしたね！' :
      next ? `つぎは ${conditions[next][0]} を変えてみよう` : '';
    const chips = keys.map(key => {
      const name = conditions[key][0];
      const done = tried.has(key);
      const locked = key === 'air' && !state.unlocked;
      const status = done ? 'ためした' : locked ? 'まだ使えない' : 'まだ';
      return `<li class="${done ? 'cp-tried' : locked ? 'cp-locked' : ''}" aria-label="${name}、${status}">
        ${done ? icon('check',16) : locked ? icon('lock',15) : ''}${name}</li>`;
    });
    return `<div><h2>ためした条件 ${tried.size}/${keys.length}</h2><p>${message}</p></div>
      <ul>${chips.join('')}</ul>`;
  }

  function message(results) {
    const changed = state.pots.find(pot => keys.some(key => !pot[key]));
    if (!state.day) return changed ? 'たねを 土にうめよう' : '片方のマークを 1つ変えよう';
    if (!changed && state.day < lastDay) return '片方のマークを 1つ変えよう';
    if (state.day < sproutDay) return '芽が出るかな？';
    if (results.some(r => r.growth === 'wilted')) return '水がないと しおれた…';
    if (results.some(r => r.growth === 'seed')) return '片方だけ 芽が出た！';
    if (changed && !changed.light) {
      if (state.day >= 5) return 'ひょろひょろ…';
      if (!changed.sprouted) return 'くらくても 芽が出た！';
    }
    if (state.day < 5) return 'どちらも 芽が出た！';
    if (changed) return state.day === lastDay ? '葉の数が ちがうね！' : '大きさが ちがうね！';
    return '同じように 育ったね！';
  }

  function plantView(pot, i, result, measured) {
    const [height, leaves, label] = reading(result);
    const status = state.day < sproutDay ? 'たね' : label;
    const changed = keys.find(key => !pot[key]);
    const art = app().art('bean', result.stage);
    const hint = i === 1 ? `<span class="cp-hand">${icon('hand',43)}</span>` : '';
    return `<div class="cp-pot ${changed ? 'cp-no-' + changed : ''}" data-side="${i}">
      <div class="cp-clay"><div class="cp-rim"><div class="cp-soil"></div></div><b>${names[i]}</b></div>
      ${!state.day ? `<button class="cp-seed" type="button" aria-label="${names[i]}のたねをうめる（両方に植える）">${art}${hint}</button>` :
        `<div role="img" aria-label="${names[i]}の鉢、${status}" class="cp-plant cp-${result.stage ? result.growth : 'buried'}">${art}</div>`}
      ${measured ? `<span class="cp-reading">${height} cm ・ 葉 ${leaves} 枚</span>` : ''}
    </div>`;
  }

  function switches(pot, i) {
    const available = keys.filter(key => key !== 'air' || state.unlocked);
    return `<div role="group" aria-label="${names[i]}の鉢" class="cp-switches">${available.map(key => {
      const [name, symbol, off, offIcon] = conditions[key];
      const active = pot[key];
      // A trial cannot undo an earlier treatment or add a second factor.
      const fixed = state.day >= sproutDay && (!active || key === 'warm' || key === 'air');
      const locked = state.day === lastDay || fixed;
      const caption = active ? name : ({light:'箱の中', air:'水の中'}[key] || off);
      const value = active ? (key === 'warm' ? 'あたたかい' : 'あり') : off;
      return `<button type="button" class="cp-switch cp-${key}" data-key="${key}" data-index="${i}"
        aria-pressed="${active}" aria-label="${names[i]} ${name}、${value}" ${locked ? 'disabled' : ''}>
        <span>${icon(active || !offIcon ? symbol : offIcon, 24)}</span>${caption}</button>`;
    }).join('')}</div>`;
  }

  function discovery() {
    return `<section class="cp-discovery">
      <div><div class="cp-symbols" aria-hidden="true">${icon('sun',27)}${icon('droplet',26)}${icon('warmth',25)}</div>
      <p>光・水・温度のように、<wbr>育ちに関係するものが「条件」。</p></div>
      <p>ほんものの豆を2つの入れ物で育てて、1つに箱をかぶせてみよう</p>
      ${state.unlocked ? '' : '<p class="cp-unlock">' + icon('air') + ' つぎは「空気」も変えられるよ！</p>'}
      ${window.GardenFirstPlay.isOffered() ? `<button type="button" data-fp="open">${icon('globe')}つぎは田んぼへ旅しよう ${icon('arrow-right',16)}</button>` : ''}
    </section>`;
  }

  function render(root) {
    root.innerHTML = `<section class="cp-game" aria-labelledby="cp-title">
      <div class="cp-intro"><h1 id="cp-title">くらべる鉢</h1>
        <p role="status" class="cp-hint"></p></div>
      <div class="cp-board">
        <div class="cp-scene">
          <div class="cp-weather" aria-hidden="true"><i></i><i></i></div>
          <div class="cp-species">${icon('sprout',18)}${window.GardenData.get('bean').name}</div>
          <div class="cp-day" aria-live="polite"></div>
          <div class="cp-bench"></div><div class="cp-pair"></div>
        </div>
        <div class="cp-controls"></div>
        <div class="cp-actions">
          <button type="button" data-cp="reset"></button>
          <button type="button" class="cp-primary" data-cp="next"></button>
          <a href="#notebook/compare" data-cp="notes">${icon('notebook')}ノートを見る</a>
          <button type="button" data-cp="measure">${icon('ruler',19)}はかる</button>
        </div>
        <section class="cp-progress" aria-live="polite">${progress()}</section>
      </div>
      <div class="cp-after"></div>
      <a class="cp-more" href="#garden">${icon('fence')}もっと遊ぶ ${icon('chevron-right',17)}</a>
    </section>`;
    const game = root.querySelector('.cp-game');
    const el = selector => game.querySelector(selector);
    const action = name => el('[data-cp="' + name + '"]');
    const hint = el('.cp-hint');
    const next = action('next');
    const reset = action('reset');
    const pair = el('.cp-pair');
    const controls = el('.cp-controls');
    let measured = false;
    let warning;
    let timer;
    let handledPointer = false;

    function paint() {
      clearTimeout(warning);
      const {day, pots, saved} = state;
      const done = day === lastDay;
      const results = compare(pots, day);
      hint.classList.remove('cp-warning');
      hint.textContent = message(results);
      el('.cp-day').innerHTML = icon('calendar',18) + (day ? day + '日目' : 'たねまき');
      pair.innerHTML = pots.map((pot, i) => plantView(pot, i, results[i], measured)).join('');
      controls.innerHTML = pots.map(switches).join('');
      next.hidden = saved;
      next.dataset.cp = done ? 'save' : 'next';
      next.innerHTML = done ? icon('notebook') + 'ノートに残す' :
        day ? icon('clock',22) + '1日すすめる' : icon('sprout',23) + 'たねをうめる';
      reset.innerHTML = icon('restart',19) + (saved ? 'べつの条件でくらべる' : 'はじめから');
      reset.classList.toggle('cp-primary', saved);
      el('.cp-actions').classList.toggle('cp-saved', saved);
      action('measure').hidden = reset.hidden = day === 0;
      action('measure').setAttribute('aria-pressed', measured);
      action('notes').hidden = !saved;
      el('.cp-after').innerHTML = done ? discovery() : '';
    }

    function advance() {
      if (state.day >= lastDay || !game.isConnected || document.hidden) return;
      state.day++;
      persist(state);
      paint();
    }

    controls.addEventListener('click', event => {
      const button = event.target.closest('[data-key]');
      if (!button || button.disabled) return;
      const {key, index} = button.dataset;
      const pots = state.pots.map(pot => ({...pot}));
      pots[index][key] = !pots[index][key];
      if (!canChange(pots)) {
        clearTimeout(warning);
        hint.textContent = '1つだけ 変えよう';
        hint.classList.add('cp-warning');
        controls.querySelectorAll('.cp-flash').forEach(node => node.classList.remove('cp-flash'));
        button.classList.add('cp-flash');
        controls.querySelector('[aria-pressed="false"]').classList.add('cp-flash');
        warning = setTimeout(() => {
          controls.querySelectorAll('.cp-flash').forEach(node => node.classList.remove('cp-flash'));
          hint.classList.remove('cp-warning');
          hint.textContent = message(compare(state.pots, state.day));
        }, 1800);
        return;
      }
      if (state.day >= sproutDay) pots[index].sprouted = true;
      state.pots = pots;
      persist(state);
      paint();
      el(`[data-index="${index}"][data-key="${key}"]`).focus({preventScroll:true});
    });

    function plantSeeds() {
      if (state.day !== 0) return;
      advance();
      next.focus({preventScroll:true});
    }
    pair.addEventListener('click', event => {
      if (event.target.closest('.cp-seed')) plantSeeds();
    });
    // A tap plants both seeds; a short drag can also drop a seed into its pot.
    pair.addEventListener('pointerdown', event => {
      const seed = event.target.closest('.cp-seed');
      if (!seed || !event.isPrimary || event.button !== 0) return;
      seed.setPointerCapture(event.pointerId);
      seed.onpointermove = move => {
        const dy = Math.max(0, Math.min(65, move.clientY - event.clientY));
        seed.style.translate = '0 ' + dy + 'px';
      };
      // Touch browsers need not dispatch a click after a drag.
      seed.onpointerup = up => {
        if (up.clientY - event.clientY >= 20) plantSeeds();
      };
      seed.onlostpointercapture = () => {
        seed.onpointerup = seed.onpointermove = null;
        seed.style.translate = '';
      };
    });

    next.addEventListener('pointerdown', event => {
      if (event.button !== 0 || !event.isPrimary) return;
      handledPointer = false;
      if (!state.day || state.day === lastDay) return;
      next.setPointerCapture(event.pointerId);
      function repeat() {
        if (!game.isConnected || document.hidden || !next.hasPointerCapture(event.pointerId)) return;
        handledPointer = true;
        advance();
        if (state.day < lastDay) timer = setTimeout(repeat, state.day === sproutDay ? 1250 : 640);
      }
      timer = setTimeout(repeat, 440);
    });
    next.onlostpointercapture = next.onpointercancel = () => clearTimeout(timer);
    next.onpointerup = event => {
      clearTimeout(timer);
      // Some touch browsers suppress the first click after dragging a seed.
      if (event.pointerType !== 'touch' || !event.isPrimary || handledPointer || state.day === lastDay) return;
      handledPointer = true;
      if (next.contains(document.elementFromPoint(event.clientX, event.clientY))) advance();
    };
    next.oncontextmenu = event => event.preventDefault();
    next.onkeydown = event => {
      if (event.repeat && event.key === 'Enter') event.preventDefault();
    };
    next.onclick = event => {
      // Releasing a hold on the last day must not save the result as well.
      if (handledPointer && event.detail !== 0) return;
      if (state.day < lastDay) advance();
      else if (!state.saved) {
        saveResult();
        paint();
        if (state.saved) {
          el('.cp-progress').innerHTML = progress();
          reset.focus({preventScroll:true});
        }
      }
    };
    action('measure').onclick = () => { measured = !measured; paint(); };
    reset.onclick = () => {
      state = restart(state);
      measured = false;
      persist(state);
      paint();
      el('.cp-progress').innerHTML = progress();
      next.focus({preventScroll:true});
    };
    paint();
  }

  window.addEventListener?.('storage', event => {
    if (!event.key || event.key === storageKey) state = load();
  });
  window.GardenCompare = {compare, canChange, load, changedCondition, triedConditions, restart, render, entrance, notebook};
})();
