// -------------------------------------------------------------
// 製作追蹤：推薦現在該合哪一批（相同公式的一次做完），由下往上、由多到少、由左到右
// 與 renderer.js 共用同一份做寵資料：完成＝doneCount、等級＝pinned，沒有自己的存檔欄位
// -------------------------------------------------------------
const track = {
  scope: null,        // 'all' 或主樹做寵頁籤的 id；null＝跟著做寵神器目前的頁籤
  side: 'next',       // 右區分頁：next／todo／mat
  pick: null,         // 使用者自己選的公式
  skip: new Set(),    // 「先做別的」的公式
  history: [],        // 每一步完成的 [{ root, path, n }]
  open: new Set(),    // 「還要做什麼」手動展開的層
  solved: new Map(),  // 主樹頁籤 id → trackSolve 結果
  batches: [],
  cur: null,
  rank: new Map(),    // 自訂順序：公式 key → 名次（存在使用者資料 trackOrder，關掉程式也記得）
  drag: null,         // 拖曳中：{ row, key, at… }
};
// 讀回自訂順序（測試環境沒有 nativeApi 時略過）
try {
  ipcRenderer.invoke('store-get', 'trackOrder').then(v => {
    track.rank = new Map(Object.entries(v || {}));
    const view = trackEl('view-tracker');
    if (view && view.classList.contains('active')) renderTracker(false);
  }).catch(() => {});
} catch (e) { /* 沒有 nativeApi */ }
const trackEl = (id) => document.getElementById(id);

// 主樹頁籤（子合成樹併在主樹裡計算）
function trackRoots() {
  return petMakerTabs.filter(pm => !(synthTabOfPm(pm) || {}).parentId && pm.tree && pm.tree.children.length === 2);
}

// 做寵神器目前頁籤所屬的主樹
function trackActiveRoot(roots) {
  const pm = pmActiveTab();
  const synth = pm && synthTabOfPm(pm);
  const root = synth ? pmTabOfSynth(synthRootOf(synth).id) : pm;
  return roots.includes(root) ? root : roots[0];
}

// 推算一棵樹（含子合成樹）：步驟與做寵神器重畫時相同，只是不畫畫面
function trackSolve(pm) {
  const calc = pmGroupCalc(pm);
  pmReleaseDoneLevels(calc);
  const levels = pmComputeLevels(calc);
  pmMigrateMergedKeys(calc, levels);
  pmRecordDoneLevels(calc, levels);
  pmCommit(calc);
  return trackPlan(pm, calc, levels, pmCheckState(calc));
}

// 排程用的資料（只讀，不改做寵資料）：PDF 的「材料收集推薦」也用這個
function trackPlan(pm, calc, levels, cs) {
  const pos = new Map(); // path → { x：由左到右的順序, h：離最下層幾層 }
  let x = 0;
  (function walk(n) {
    const pair = n.children.length === 2;
    const h0 = pair ? walk(n.children[0]) : -1;
    const at = x++;
    const h1 = pair ? walk(n.children[1]) : -1;
    const h = Math.max(h0, h1) + 1;
    pos.set(n.path, { x: at, h });
    return h;
  })(calc.tree);
  const steps = pmGroupSteps(calc, levels, cs);
  return { pm, calc, levels, cs, pos, steps, byPath: new Map(steps.map(s => [s.key, s])) };
}

const trackLeft = (s) => s.qty - s.done;
// 兩個材料都備齊（最下層的材料視為隨時可準備；要合的要先合好）
function trackReady(sol, s) {
  return [s.a, s.b].every(c => { const f = sol.byPath.get(c.path); return !f || trackLeft(f) <= 0; });
}

// 相同公式（結果、主寵、副寵都相同）合成一批
function trackBuildBatches(list) {
  const map = new Map();
  list.forEach((sol, ti) => sol.steps.forEach(s => {
    const key = [s.node.name, s.a.name, s.b.name].join('|');
    let b = map.get(key);
    if (!b) map.set(key, b = { key, node: s.node, a: s.a, b: s.b, tier: 0, order: Infinity, total: 0, left: 0, ready: 0, bad: false, steps: [], waits: new Set() });
    const { x, h } = sol.pos.get(s.key);
    const left = trackLeft(s), ready = left > 0 && trackReady(sol, s);
    b.tier = Math.max(b.tier, h);
    b.order = Math.min(b.order, ti * 1e7 + x);
    b.total += s.qty;
    if (sol.levels[s.key].badFormula) b.bad = true;
    b.left += left;
    if (ready) b.ready += left;
    else if (left > 0) [s.a, s.b].forEach(c => { const f = sol.byPath.get(c.path); if (f && trackLeft(f) > 0) b.waits.add(c.name); });
    b.steps.push({ sol, s, ready, x: ti * 1e7 + x });
  }));
  map.forEach(b => b.steps.sort((p, q) => p.x - q.x));
  return [...map.values()];
}

// 推薦順序：由下到上 → 由多到少 → 由左到右；「先做別的」與公式資料有誤的排最後
function trackOrder(p, q) {
  return (p.bad - q.bad) || (track.skip.has(p.key) - track.skip.has(q.key)) || p.tier - q.tier || q.left - p.left || p.order - q.order;
}

// 套用自訂順序：排過的公式照你排的先後，放回它們原本佔的位置；沒排過的（新出現的）維持推薦位置
// 「先做別的」和公式資料有誤的不參與，照樣排最後
function trackCustomOrder(list) {
  const slots = [], mine = [];
  list.forEach((b, i) => {
    if (track.rank.has(b.key) && !track.skip.has(b.key) && !b.bad) { slots.push(i); mine.push(b); }
  });
  mine.sort((p, q) => track.rank.get(p.key) - track.rank.get(q.key));
  const out = list.slice();
  slots.forEach((i, j) => { out[i] = mine[j]; });
  return out;
}

// 依新的先後重編名次並存起來：這次排的在前，其他以前排過、現在不在清單的照舊接在後面
function trackSaveOrder(keys) {
  const set = new Set(keys);
  const rest = [...track.rank.keys()].filter(k => !set.has(k)).sort((p, q) => track.rank.get(p) - track.rank.get(q));
  track.rank = new Map([...keys, ...rest].slice(0, 2000).map((k, i) => [k, i]));
  try { ipcRenderer.invoke('store-set', 'trackOrder', Object.fromEntries(track.rank)).catch(e => console.error(I18N.t('track.001'), e)); } catch (e) { /* 沒有 nativeApi */ }
}

// 「接下來可以做」清單移動：from 的公式移到 to 的位置（to＝清單長度表示放最後）
function trackMove(key, to) {
  const ready = track.ready || [];
  const next = ready.filter(b => b !== track.cur && !b.bad && !track.skip.has(b.key));
  const from = next.findIndex(b => b.key === key);
  if (from < 0) return;
  const [moved] = next.splice(from, 1);
  next.splice(Math.max(0, Math.min(to > from ? to - 1 : to, next.length)), 0, moved);
  // 目前左邊在做的那批維持原本的位置（它在最前面就還是最前面）
  const keys = next.map(b => b.key);
  if (track.cur && ready[0] === track.cur) keys.unshift(track.cur.key);
  else if (track.cur) keys.splice(Math.min(ready.indexOf(track.cur), keys.length), 0, track.cur.key);
  trackSaveOrder(keys);
  renderTracker(false);
}

// fresh：true＝重新推算全部；主樹 id＝只重算那一棵；false＝資料沒變，只重畫
function renderTracker(fresh = true) {
  const roots = trackRoots();
  if (track.scope !== 'all' && !roots.some(r => r.id === track.scope)) track.scope = null;
  if (fresh === true) track.solved.clear(); else if (fresh) track.solved.delete(fresh);
  pmViewCached = null; // 做寵神器下次顯示時重建
  const shown = track.scope === 'all' ? roots : [roots.find(r => r.id === track.scope) || trackActiveRoot(roots)].filter(Boolean);
  trackEl('track-empty').classList.toggle('hidden', shown.length > 0);
  trackEl('track-main').classList.toggle('hidden', !shown.length);
  track.shown = shown;
  trackSubButton();
  if (trackNav.open) trackTreeSelect();
  if (!shown.length) { trackNav.render(); return; }
  const list = shown.map(pm => {
    if (!track.solved.has(pm.id)) track.solved.set(pm.id, trackSolve(pm));
    return track.solved.get(pm.id);
  });

  trackEl('track-scope').innerHTML = (roots.length > 1 ? `<option value="all" ${track.scope === 'all' ? 'selected' : ''}>${I18N.t('track.002', {1: roots.length})}</option>` : '')
    + roots.map(r => `<option value="${escapeHtml(r.id)}" ${track.scope !== 'all' && r === shown[0] ? 'selected' : ''}>${escapeHtml(petDisplayName(r.tree.name))}${roots.filter(o => o.tree.name === r.tree.name).length > 1 ? `（${escapeHtml(r.title)}）` : ''}</option>`).join('');

  const batches = track.batches = trackBuildBatches(list);
  const ready = track.ready = trackCustomOrder(batches.filter(b => b.ready > 0).sort(trackOrder));
  track.cur = ready.find(b => b.key === track.pick) || ready[0] || null;
  if (!track.cur || track.cur.key !== track.pick) track.pick = null;

  const total = batches.reduce((s, b) => s + b.total, 0), left = batches.reduce((s, b) => s + b.left, 0);
  trackEl('track-bar').style.width = `${total ? 100 * (total - left) / total : 0}%`;
  trackEl('track-progress').textContent = I18N.t('track.003', {1: total - left, 2: total, 3: batches.filter(b => b.left > 0).length});
  trackEl('btn-track-undo').disabled = !track.history.length;
  trackEl('btn-track-reset').disabled = !trackProgressPms(shown).length;
  trackRenderNow(track.cur, track.cur === ready[0]);
  trackRenderSide(ready, list);
  trackNav.render();
}

function trackIcon(name) {
  const m = nameToMonsterMap[name.toLowerCase()];
  return `<div class="tree-node-circle pm-mat-circle ${m && m.dropable ? 'dropable' : ''}"><img src="${m ? m.img : 'database/photo/class/dragon.gif'}" onerror="this.src='database/photo/class/dragon.gif'"></div>`;
}

function trackItemHtml(item, count = 0) {
  const icon = /^https:\/\//.test(item.mix_item_icon) ? item.mix_item_icon : '';
  return `<span class="track-item" title="${I18N.tA('track.004', {1: escapeHtml(item.mix_item_name)})}">${icon ? `<img src="${escapeHtml(icon)}" alt="" onerror="this.remove()">` : ''}<span>${escapeHtml(item.mix_item_name)}${count ? ` ×${count}` : ''}</span></span>`;
}

// 一隻寵物：等級欄、來源說明、合成道具
function trackPetHtml(sol, n, isResult) {
  const li = sol.levels[n.path], { calc } = sol;
  const isRoot = n.path === '0';
  const step = sol.byPath.get(n.path);
  const m = nameToMonsterMap[n.name.toLowerCase()];
  const gender = (calc.gender || {})[n.path];
  let note = '';
  if (li.notComputed) note = ('<span class="bad">' + I18N.t('track.005') + '' + '</span>');
  else if (li.badFormula) note = ('<span class="bad">' + I18N.t('track.006') + '' + '</span>');
  else if (isResult) {
    note = li.warn ? `<span class="bad">${I18N.t('track.007', {1: li.rawActual ?? li.actual})}</span>`
      : li.levelUp ? `${I18N.t('track.008', {1: li.actual})}<b>${I18N.t('track.009', {1: li.level})}</b>` : `<span class="good">${I18N.t('track.010', {1: li.actual})}</span>`;
  } else if (step) note = ('<span class="good">' + I18N.t('pdf.018') + '' + '</span>');
  else if (pmAssumedLevel(li, n.name) !== undefined) note = `<b>${I18N.t('track.011', {1: li.level})}</b>`; // 剛好初等又能捕捉的照一般寵物顯示「捕捉」
  else {
    const get = m && m.dropable ? I18N.t('pdf.013') : I18N.t('pdf.014');
    note = li.level > li.range.base ? `${get} ${li.range.base}，<b>${I18N.t('track.012', {1: li.level})}</b>` : `<span class="good">${I18N.t('track.013', {1: get, 2: li.range.base})}</span>`;
  }
  if (!isResult && !li.notComputed && li.warn) note = `<span class="bad">${li.real !== li.level ? I18N.t('track.014', {1: li.real}) : I18N.t('track.015')}</span>`;
  if (!isResult && li.potion) note += I18N.t('track.016');
  const item = isResult ? null : pmMixItemOf(n.path, calc);
  const enh = isResult ? petEnhance(n.name) : null;
  const input = li.notComputed ? `Lv.${li.level}`
    : `Lv.<input type="number" class="track-lv ${(isRoot ? calc.target != null : li.pinned) ? 'manual' : ''}" data-root="${escapeHtml(sol.pm.id)}" data-path="${n.path}" data-current="${li.level}" value="${li.level}" ${li.locked ? 'readonly' : ''} aria-label="${I18N.tA('track.019', {1: escapeHtml(petDisplayName(n.name))})}" title="${li.locked ? I18N.t('track.017') : I18N.t('track.018')}">`;
  return `<div class="track-pet">${trackIcon(n.name)}<div class="track-pet-body">
    <div class="track-name">${gender ? `<span class="pm-gender-icon">${PM_GENDER_SVG[gender]}</span> ` : ''}${escapeHtml(petDisplayName(n.name))}</div>
    <div class="track-level">${input}</div>
    <div class="track-note">${note}</div>
    ${item ? trackItemHtml(item) : ''}
    ${enh ? `<span class="track-item" title="${I18N.tA('track.020')}"><img src="${UPGRADE_STONE.icon}" alt="" onerror="this.remove()"><span>${escapeHtml(UPGRADE_STONE.name)} ×${enh.stones}</span></span>` : ''}
  </div></div>`;
}

// 左區：這一批要合的每一隻各自一列
function trackRenderNow(b, recommended, head = trackEl('track-now-head'), rowsEl = trackEl('track-rows'), doneText = I18N.t('track.021')) {
  if (!b) {
    head.innerHTML = '';
    rowsEl.innerHTML = `<div class="pm-empty"><i class="bi bi-check2-circle" style="font-size: 3rem;"></i><h3 style="margin-top: 10px;">${doneText}</h3></div>`;
    return;
  }
  head.innerHTML = `
    <div class="track-now-title"><span>${recommended ? I18N.t('tip.133') : I18N.t('track.022')}</span>${escapeHtml(petDisplayName(b.node.name))}<small>${I18N.t('track.026', {1: b.tier, 2: b.ready, 3: b.left > b.ready ? I18N.t('track.023', {1: b.left - b.ready}) : ''})}</small></div>
    <button class="btn-export" data-act="skip" title="${I18N.tA('track.024')}">${I18N.t('track.027')}</button>
    <button class="btn-export track-all" data-act="all" title="${I18N.tA('track.025')}">${I18N.t('track.028')}</button>`;
  let no = 0;
  const showTree = rowsEl.id === 'track-rows' && track.scope === 'all' && track.solved.size > 1;
  rowsEl.classList.toggle('show-tree', showTree); // 樹名欄要寬一點
  // 同一個位置要合很多隻（大量製作）：合成一列，填這次合好幾隻
  rowsEl.innerHTML = b.steps.filter(e => e.ready).map(({ sol, s }) => { const left = trackLeft(s), many = left > PM_SLOT_MAX; return Array.from({ length: many ? 1 : left }, () => `
    <div class="track-row" data-n="${many ? left : 1}" data-root="${escapeHtml(sol.pm.id)}" data-path="${s.key}">
      <div class="track-no">${many ? `×${left}` : ++no}${showTree ? `<small>${escapeHtml(petDisplayName(sol.pm.tree.name))}</small>` : ''}</div>
      ${trackPetHtml(sol, s.a)}<span class="pm-op">+</span>${trackPetHtml(sol, s.b)}<span class="pm-op">→</span>${trackPetHtml(sol, s.node, true)}
      <div class="track-acts">
        ${many ? `<label class="track-many">${I18N.t('track.030')}<input type="number" class="track-n" min="1" max="${left}" value="1" title="${I18N.tA('track.029')}">${I18N.t('track.031')}</label>` : ''}
        <button class="pm-done-btn" data-act="done" title="${I18N.tA('tip.195')}" aria-label="${I18N.tA('tip.195')}">✔</button>
        <div><button class="track-jump" data-act="maker" title="${I18N.tA('tip.196')}" aria-label="${I18N.tA('tip.196')}"><i class="bi bi-hammer"></i></button><button class="track-jump" data-act="tree" title="${I18N.tA('tip.197')}" aria-label="${I18N.tA('tip.197')}"><i class="bi bi-diagram-3"></i></button></div>
      </div>
    </div>`).join(''); }).join('');
}

function trackBatchHtml(b, cur = track.cur) {
  const state = !b.left ? I18N.t('track.032') : b.bad ? I18N.t('track.033') : b.ready ? (track.skip.has(b.key) ? I18N.t('track.034') : b.ready < b.left ? I18N.t('track.035', {1: b.ready}) : I18N.t('track.036'))
    : I18N.t('track.037', {1: [...b.waits].map(petDisplayName).join('、')});
  return `<button class="track-line ${!b.left ? 'done' : b.ready ? '' : 'wait'} ${b === cur ? 'current' : ''}" data-key="${escapeHtml(b.key)}" ${b.ready ? '' : 'disabled'}>
    ${trackIcon(b.node.name)}<span class="track-line-body">${escapeHtml(petDisplayName(b.node.name))}<small>${escapeHtml(petDisplayName(b.a.name))}＋${escapeHtml(petDisplayName(b.b.name))}，${escapeHtml(state)}</small></span>
    <span class="track-count">${b.left ? I18N.t('track.038', {1: b.left}) : '✔'}</span></button>`;
}

// 右區：接下來可以做／還要做什麼／還缺的材料
function trackRenderSide(ready, list) {
  document.querySelectorAll('#track-side-tabs button').forEach(btn => btn.classList.toggle('active', btn.dataset.side === track.side));
  const el = trackEl('track-side');
  if (track.side === 'next') {
    const next = ready.filter(b => b !== track.cur);
    const movable = next.filter(b => !b.bad && !track.skip.has(b.key));
    const custom = ready.some(b => track.rank.has(b.key));
        el.innerHTML = (next.length > 1 || custom ? `<div class="track-ord-bar"><span>${custom ? I18N.t('track.039') : I18N.t('track.040')}</span>${custom ? ('<button class="track-ord-reset" data-ord="reset" title="' + I18N.tA('track.041') + '' + '">' + I18N.t('track.042') + '' + '</button>') : ''}</div>` : '')
      + next.map(b => {
        const i = movable.indexOf(b);
        if (i < 0) return trackBatchHtml(b);
        return `<div class="track-ord-row" data-move="${escapeHtml(b.key)}" data-i="${i}"><span class="track-ord-grip" title="${I18N.tA('track.043')}" aria-hidden="true"><i class="bi bi-grip-vertical"></i></span>${trackBatchHtml(b)}</div>`;
      }).join('') || ('<div class="pm-side-empty">' + I18N.t('track.044') + '' + '</div>');
    return;
  }
  if (track.side === 'todo') {
    el.innerHTML = trackTodoHtml(track.batches, track.cur, track.open);
    return;
  }
  el.innerHTML = trackMatHtml(list);
}

// 還要做什麼：每一層還剩幾隻
function trackTodoHtml(batches, cur, open) {
  const tiers = [...new Set(batches.map(b => b.tier))].sort((a, b) => a - b);
  return tiers.map(t => {
    const bs = batches.filter(b => b.tier === t).sort((p, q) => !p.left - !q.left || q.left - p.left || p.order - q.order);
    const left = bs.reduce((s, b) => s + b.left, 0);
    return `<details data-tier="${t}" ${open.has(t) || (cur && cur.tier === t) ? 'open' : ''}><summary>${I18N.t('pm.082', {1: t})}<span>${left ? I18N.t('track.045', {1: bs.filter(b => b.left).length, 2: left}) : I18N.t('track.046')}</span></summary>${bs.map(b => trackBatchHtml(b, cur)).join('')}</details>`;
  }).join('');
}

// 還缺的材料：還沒用掉、沒勾選的最下層寵物；道具：還沒合的公式。sol.top＝只算這個範圍（子樹），沒有＝整棵
function trackMatHtml(list) {
  const pets = new Map(), items = new Map();
  let stones = 0;
  list.forEach(sol => {
    pmAllNodes(sol.top || sol.calc.tree).forEach(n => {
      const left = n.path !== '0' && !n.children.length ? pmRemainOf(sol.cs, n) : 0;
      if (left <= 0) return;
      const name = petMaterialName(n.name), lv = sol.levels[n.path].level;
      if (!pets.has(name)) pets.set(name, { name, base: pmPetRange(name).base, count: 0, lv: new Map() });
      const e = pets.get(name);
      e.count += left;
      e.lv.set(lv, (e.lv.get(lv) || 0) + left);
    });
    sol.steps.forEach(s => {
      const left = trackLeft(s);
      if (left <= 0) return;
      [s.a, s.b].forEach(c => {
        const item = pmMixItemOf(c.path, sol.calc);
        if (!item) return;
        const e = items.get(item.mix_item_name) || { item, count: 0 };
        e.count += left;
        items.set(item.mix_item_name, e);
      });
      const enh = petEnhance(s.node.name);
      if (enh) stones += Math.ceil(left / enh.mult) * enh.stones;
    });
  });
  const petList = [...pets.values()].sort((p, q) => q.count - p.count || p.base - q.base);
  const itemList = [...items.values()].sort((p, q) => q.count - p.count);
  return `<div class="pm-layer-title">${I18N.t('track.047', {1: petList.length, 2: petList.reduce((s, p) => s + p.count, 0)})}</div>`
    + petList.map(p => `<div class="track-line">${trackIcon(p.name)}<span class="track-line-body">${escapeHtml(petDisplayName(p.name))}<small>${I18N.t('track.049', {1: p.base, 2: [...p.lv].sort((a, b) => a[0] - b[0]).map(([l, c]) => I18N.t('track.048', {1: l, 2: c})).join('、')})}</small></span><span class="track-count">${I18N.t('track.038', {1: p.count})}</span></div>`).join('')
    + `<div class="pm-layer-title">${I18N.t('track.051')}</div><div class="track-items">${itemList.map(e => trackItemHtml(e.item, e.count)).join('')}${stones ? `<span class="track-item"><img src="${UPGRADE_STONE.icon}" alt="" onerror="this.remove()"><span>${escapeHtml(UPGRADE_STONE.name)} ×${stones}</span></span>` : ''}${itemList.length || stones ? '' : ('<span class="track-note">' + I18N.t('track.050') + '' + '</span>')}</div>`;
}

// ---------- 操作（都寫進做寵神器的資料） ----------

// 讓做寵神器的函式作用在這棵樹上
function trackUse(sol) {
  const pm = pmActiveTab();
  const synth = pm && synthTabOfPm(pm);
  const root = synth ? pmTabOfSynth(synthRootOf(synth).id) : pm;
  if (root !== sol.pm || (pm !== root && pmViewOf(pm).detached)) petMakerActiveId = sol.pm.id;
  pmViewCached = null;
  petMakerLevels = sol.levels;
}

const trackChanged = (rows = trackEl('track-rows')) => [...rows.querySelectorAll('.track-lv')].filter(i => !i.readOnly && i.value.trim() !== i.dataset.current);

// 套用改過的等級：規則與做寵神器的等級需求表相同。回傳有沒有套用
function trackApplyLevels(inputs) {
  const byRoot = new Map();
  inputs.forEach(i => {
    if (!byRoot.has(i.dataset.root)) byRoot.set(i.dataset.root, new Map());
    const m = byRoot.get(i.dataset.root);
    if (!m.has(i.dataset.path)) m.set(i.dataset.path, i); // ×N 的寵物同一個位置有好幾列：以先列出的為準
  });
  byRoot.forEach((m, id) => {
    const sol = track.solved.get(id);
    if (!sol) return;
    trackUse(sol);
    // 改結果寵物的等級時，下方已手動輸入的實際等級要留著（做寵神器的規則會清掉下方的手動值）
    const keep = Object.entries(sol.calc.pinned).filter(([p]) => !m.has(p) && [...m.keys()].some(k => k !== '0' && p.startsWith(k + '-')));
    applyPetMakerInputs([...m.values()], () => {});
    const calc = pmActiveCalc();
    keep.forEach(([p, v]) => { calc.pinned[p] = v; });
    pmCommit(calc);
    track.solved.delete(id);
  });
  return byRoot.size > 0;
}

function trackFinish(targets) {
  const step = [];
  const apply = new Map();
  targets.forEach(([id, path]) => { const k = `${id} ${path}`; apply.set(k, { id, path, n: ((apply.get(k) || {}).n || 0) + 1 }); });
  const dirty = new Set();
  apply.forEach(({ id, path, n }) => {
    const sol = track.solved.get(id) || trackSolve(petMakerTabs.find(t => t.id === id));
    track.solved.set(id, sol);
    const s = sol.byPath.get(path);
    if (!s || trackLeft(s) <= 0) return;
    const add = Math.min(n, trackLeft(s));
    sol.calc.doneCount[path] = s.done + add;
    step.push({ root: id, path, n: add });
    dirty.add(id);
  });
  dirty.forEach(id => { pmCommit(track.solved.get(id).calc); track.solved.delete(id); });
  if (step.length) track.history.push(step);
  if (track.cur) track.pick = track.cur.key; // 這批還有剩就留在這批
  renderTracker(false);
}

// 有完成標記或勾選的做寵頁籤（含子合成樹）
const TRACK_PROGRESS_MAPS = ['doneCount', 'checked', 'doneLv'];
function trackProgressPms(roots) {
  return roots.flatMap(r => pmGroupMembers(r).map(m => m.pm))
    .filter(pm => ['doneCount', 'checked'].some(k => Object.keys(pm[k] || {}).length));
}

// 一鍵清除進度：目前追蹤的樹（含子合成樹）的完成數、勾選、完成時記下的等級全部清掉；手動等級、數量不動。
// 清之前的內容記在「復原上一步」裡
async function trackResetAll() {
  const roots = track.shown || [];
  const pms = trackProgressPms(roots);
  if (!pms.length) return;
  const names = roots.map(r => petDisplayName(r.tree.name)).join('、');
  if (!(await showAppDialog(I18N.t('track.052', {1: names}), { confirm: true, okText: I18N.t('track.053') }))) return;
  const snaps = pms.map(pm => ({ pm, maps: Object.fromEntries(TRACK_PROGRESS_MAPS.map(k => [k, JSON.parse(JSON.stringify(pm[k] || {}))])) }));
  pms.forEach(pm => TRACK_PROGRESS_MAPS.forEach(k => { pm[k] = {}; }));
  track.history.push({ reset: snaps });
  track.pick = null;
  trackEl('track-rows').scrollTop = 0;
  renderTracker();
}

function trackUndo() {
  const step = track.history.pop();
  if (!step) return;
  track.pick = null;
  if (step.reset) { // 復原「清除進度」：放回清除前的內容（已關閉的樹略過）
    step.reset.forEach(({ pm, maps }) => { if (petMakerTabs.includes(pm)) Object.assign(pm, maps); });
    renderTracker();
    return;
  }
  step.forEach(({ root, path, n }) => {
    const pm = petMakerTabs.find(t => t.id === root);
    if (!pm) return; // 那棵樹已關閉
    const calc = pmGroupCalc(pm);
    const left = (calc.doneCount[path] || 0) - n;
    if (left > 0) calc.doneCount[path] = left; else delete calc.doneCount[path];
    pmCommit(calc);
    track.solved.delete(root);
    const node = pmFindNode(calc.tree, path); // 畫面回到復原的那一批
    if (node && node.children.length === 2) track.pick = [node, ...node.children].map(x => x.name).join('|');
  });
  renderTracker(false);
}

function trackJump(id, path, where) {
  const sol = track.solved.get(id);
  if (!sol) return;
  trackUse(sol);
  if (where === 'tree') { pmJumpToTreeNode(path); return; }
  petMakerActiveId = sol.pm.id; // 主樹頁籤已包含子樹的公式
  document.querySelector('.nav-btn[data-tab="pet-maker"]').click();
  pmGotoFormula(path);
}

trackEl('track-scope').addEventListener('change', (e) => {
  track.scope = e.target.value;
  track.pick = null;
  if (track.scope !== 'all') petMakerActiveId = track.scope; // 做寵神器也切到這棵
  trackEl('track-rows').scrollTop = 0;
  renderTracker();
});
trackEl('btn-track-undo').addEventListener('click', () => trackUndo());
trackEl('btn-track-reset').addEventListener('click', () => trackResetAll());
trackEl('track-side-tabs').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-side]');
  if (!btn) return;
  track.side = btn.dataset.side;
  trackEl('track-side').scrollTop = 0;
  renderTracker(false);
});
trackEl('track-side').addEventListener('click', (e) => {
  if (e.target.closest('[data-ord="reset"]')) {
    track.batches.forEach(b => track.rank.delete(b.key)); // 清掉這次清單裡的公式（其他樹排過的保留）
    trackSaveOrder([]);
    renderTracker(false);
    return;
  }
  const line = e.target.closest('button[data-key]');
  if (!line) return;
  track.pick = line.dataset.key;
  track.skip.delete(track.pick);
  trackEl('track-rows').scrollTop = 0;
  renderTracker(false);
});
// 拖曳排序：按住左邊的把手上下拖，放開就排到那個位置；拖到清單上下邊緣會自動捲動
function trackDragUpdate() {
  const d = track.drag, side = trackEl('track-side');
  const box = side.getBoundingClientRect();
  const dy = d.y - d.y0 + side.scrollTop - d.top0;
  d.row.style.transform = `translateY(${dy}px)`;
  // 目標位置：其他列（原本位置）的中線在拖曳列中線之上的有幾列；中間的列往上／往下讓出位置
  const mid = d.pos[d.i].top + d.h / 2 + dy;
  const at = d.pos.filter((r, k) => k !== d.i && r.top + r.h / 2 < mid).length;
  d.at = at;
  d.rows.forEach((r, k) => {
    if (k === d.i) return;
    r.style.transform = k > d.i && k <= at ? `translateY(${-d.h}px)` : k < d.i && k >= at ? `translateY(${d.h}px)` : '';
  });
  d.speed = d.y < box.top + 36 ? -12 : d.y > box.bottom - 36 ? 12 : 0;
}
function trackDragTick() {
  const d = track.drag;
  if (!d) return;
  if (d.speed) {
    const side = trackEl('track-side'), before = side.scrollTop;
    side.scrollTop += d.speed;
    if (side.scrollTop !== before) trackDragUpdate();
  }
  d.raf = requestAnimationFrame(trackDragTick);
}
trackEl('track-side').addEventListener('pointerdown', (e) => {
  const grip = e.target.closest('.track-ord-grip');
  if (!grip || e.button !== 0) return;
  e.preventDefault();
  const row = grip.closest('.track-ord-row');
  grip.setPointerCapture(e.pointerId);
  const side = trackEl('track-side'), top = side.getBoundingClientRect().top;
  const rows = [...side.querySelectorAll('.track-ord-row')];
  const pos = rows.map(r => { const b = r.getBoundingClientRect(); return { top: b.top - top + side.scrollTop, h: b.height }; });
  const i = rows.indexOf(row);
  track.drag = { row, rows, pos, i, h: pos[i].h, key: row.dataset.move, y0: e.clientY, y: e.clientY, top0: side.scrollTop, at: i, speed: 0 };
  row.classList.add('dragging');
  trackEl('track-side').classList.add('ord-dragging');
  trackDragUpdate();
  track.drag.raf = requestAnimationFrame(trackDragTick);
});
trackEl('track-side').addEventListener('pointermove', (e) => {
  if (!track.drag) return;
  track.drag.y = e.clientY;
  trackDragUpdate();
});
const trackDragEnd = (drop) => {
  const d = track.drag;
  if (!d) return;
  track.drag = null;
  cancelAnimationFrame(d.raf);
  trackEl('track-side').classList.remove('ord-dragging');
  if (drop && d.at !== d.i) { trackMove(d.key, d.at > d.i ? d.at + 1 : d.at); return; }
  d.row.classList.remove('dragging');
  d.rows.forEach(r => { r.style.transform = ''; });
};
trackEl('track-side').addEventListener('pointerup', () => trackDragEnd(true));
trackEl('track-side').addEventListener('pointercancel', () => trackDragEnd(false));
trackEl('track-side').addEventListener('toggle', (e) => {
  const t = Number(e.target.dataset.tier);
  if (e.target.open) track.open.add(t); else track.open.delete(t);
}, true);
// 一列一隻的操作（合好、全部合好、先做別的、改等級、跳轉）：主頁的「現在先做」與子樹追蹤管理器共用。
// at：{ cur()：目前這一批, pick(key)：選哪一批, scroller：捲動的容器 }
function trackBindNow(panel, rowsEl, at) {
  panel.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]'), cur = at.cur();
    if (!btn || !cur) return;
    const act = btn.dataset.act, row = btn.closest('.track-row');
    if (act === 'skip') {
      track.skip.add(cur.key);
      at.pick(null);
      at.scroller.scrollTop = 0;
      renderTracker(false);
    } else if (act === 'all' || act === 'done') {
      const rows = act === 'all' ? [...rowsEl.querySelectorAll('.track-row')] : [row];
      const countOf = (r) => { // 一列代表多隻時：全部合好＝整列，按 ✔＝填的隻數
        const max = Number(r.dataset.n) || 1, box = r.querySelector('.track-n');
        return act === 'all' || !box ? max : Math.max(1, Math.min(parseInt(box.value, 10) || 1, max));
      };
      const targets = rows.flatMap(r => Array.from({ length: countOf(r) }, () => [r.dataset.root, r.dataset.path]));
      trackApplyLevels(trackChanged(rowsEl)); // 打了等級還沒按 Enter 就按完成：先套用
      at.pick(cur.key); // 這批還有剩就留在這批
      trackFinish(targets);
    } else trackJump(row.dataset.root, row.dataset.path, act);
  });
  rowsEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing && e.target.classList.contains('track-n')) { e.preventDefault(); e.target.closest('.track-row').querySelector('[data-act="done"]').click(); return; }
    const input = e.target.closest('.track-lv');
    if (!input || e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const { root, path } = input.dataset;
    if (!input.readOnly) trackApplyLevels([input, ...trackChanged(rowsEl)]); // 這一格優先，其他改過的一起套用
    if (at.cur()) at.pick(at.cur().key);
    const top = at.scroller.scrollTop;
    renderTracker(false);
    at.scroller.scrollTop = top;
    const next = [...rowsEl.querySelectorAll('.track-lv')].find(i => i.dataset.root === root && i.dataset.path === path);
    if (next) { next.focus({ preventScroll: true }); next.closest('.track-row').classList.add('applied'); }
  });
}
trackBindNow(trackEl('track-now'), trackEl('track-rows'), { cur: () => track.cur, pick: (k) => { track.pick = k; }, scroller: trackEl('track-rows') });

// -------------------------------------------------------------
// 子樹追蹤管理器（subnav.js 的視窗）：主頁追蹤整棵樹（含子樹），這裡只看選中那棵子樹的公式與材料。
// 完成、等級寫進同一份做寵資料，兩邊會一起變
// -------------------------------------------------------------
const trackSub = { root: null, pick: null, cur: null, key: null, open: new Set() }; // root：「所有合成樹」時看哪一棵；key：目前子樹

// 這棵子樹範圍內的排程資料：公式只留這棵子樹的，等級與完成狀態仍是整個群組算出來的
function trackSolIn(sol, path) {
  const part = Object.create(sol);
  part.top = pmNodeBySegs(sol.calc.tree, path);
  part.steps = sol.steps.filter(s => s.key === path || s.key.startsWith(path + '-'));
  return part;
}

const trackRootsWithSubs = () => trackRoots().filter(pm => { const s = synthTabOfPm(pm); return s && synthVisibleSubs(s).length; });
// 主頁選一棵＝看那一棵；選「所有合成樹」＝用視窗裡的下拉挑
function trackNavRoot() {
  if (track.scope !== 'all') return (track.shown || [])[0] || null;
  const roots = trackRootsWithSubs();
  return roots.find(r => r.id === trackSub.root) || (roots.includes(trackActiveRoot(roots)) ? trackActiveRoot(roots) : roots[0]) || null;
}

// 「追蹤」選單右邊的按鈕：有子樹時才出現
function trackSubButton() {
  const btn = trackEl('btn-track-subs'), root = trackNavRoot(), synth = root && synthTabOfPm(root);
  const n = synth ? synthVisibleSubs(synth).length : 0;
  btn.classList.toggle('hidden', !n && !trackNav.open);
  btn.classList.toggle('active', trackNav.open);
  trackEl('track-sub-count').textContent = n;
}

const trackNav = createSubNav({
  id: 'track-nav', host: '#view-tracker', storeKey: 'trackNavUi', under: '#view-tracker .track-top', get title() { return I18N.t('track.054'); },
  get unit() { return I18N.t('track.030'); }, get todoText() { return I18N.t('track.055'); }, get doneText() { return I18N.t('pdf.012'); }, get nextText() { return I18N.t('track.056'); },
  get tabs() { return [['now', I18N.t('tip.133')], ['todo', I18N.t('tip.146')], ['mat', I18N.t('tip.148')]]; },
  get tools() { return `<button class="canvas-btn" data-sn="undo" title="${I18N.tA('track.057')}"><i class="bi bi-arrow-counterclockwise"></i>${I18N.t('track.059')}</button>
        <select class="mode-select-dropdown hidden" data-sn="tree" title="${I18N.tA('track.058')}"></select>`; },
  root: () => { const pm = trackNavRoot(); return pm ? synthTabOfPm(pm) : null; },
  begin: () => {
    const pm = trackNavRoot();
    if (!track.solved.has(pm.id)) track.solved.set(pm.id, trackSolve(pm));
    return track.solved.get(pm.id);
  },
  metric: (e, sol) => {
    const steps = trackSolIn(sol, e.full).steps;
    const total = steps.reduce((n, s) => n + s.qty, 0), left = steps.reduce((n, s) => n + trackLeft(s), 0);
    const ready = steps.reduce((n, s) => n + (trackLeft(s) > 0 && trackReady(sol, s) ? trackLeft(s) : 0), 0);
    return { total, done: total - left, note: ready ? I18N.t('track.060', {1: ready}) : '' };
  },
  draw: (e, sol) => {
    const part = trackSolIn(sol, e.full);
    if (trackSub.key !== e.subTabId) { trackSub.key = e.subTabId; trackSub.pick = null; trackSub.open.clear(); }
    const batches = trackBuildBatches([part]);
    const ready = trackCustomOrder(batches.filter(b => b.ready > 0).sort(trackOrder));
    const cur = trackSub.cur = ready.find(b => b.key === trackSub.pick) || ready[0] || null;
    if (!cur || cur.key !== trackSub.pick) trackSub.pick = null;
    trackRenderNow(cur, cur === ready[0], trackEl('tw-now-head'), trackEl('tw-rows'), batches.some(b => b.left) ? I18N.t('track.061') : I18N.t('track.062'));
    trackNav.body('todo').innerHTML = trackTodoHtml(batches, cur, trackSub.open);
    trackNav.body('mat').innerHTML = trackMatHtml([part]);
    trackNav.el('undo').disabled = !track.history.length;
  },
  onToggle: () => {
    if (trackNav.open) trackTreeSelect();
    trackSubButton();
  }
});
trackNav.body('now').innerHTML = '<div id="tw-now-head"></div><div id="tw-rows"></div>';
trackBindNow(trackNav.body('now'), trackEl('tw-rows'), { cur: () => trackSub.cur, pick: (k) => { trackSub.pick = k; }, scroller: trackNav.body('now') });

function trackTreeSelect() {
  const sel = trackNav.el('tree'), roots = trackRootsWithSubs(), cur = trackNavRoot();
  sel.classList.toggle('hidden', track.scope !== 'all' || roots.length < 2);
  sel.innerHTML = roots.map(r => `<option value="${escapeHtml(r.id)}" ${r === cur ? 'selected' : ''}>${escapeHtml(r.title)}</option>`).join('');
}
trackNav.el('tree').addEventListener('change', (e) => { trackSub.root = e.target.value; trackNav.render(true); });
trackNav.el('undo').addEventListener('click', () => {
  trackUndo();
  if (track.pick) { trackSub.pick = track.pick; trackNav.render(); } // 視窗也回到復原的那一批
});
trackNav.body('todo').addEventListener('click', (e) => {
  const line = e.target.closest('button[data-key]');
  if (!line) return;
  trackSub.pick = line.dataset.key;
  track.skip.delete(trackSub.pick);
  trackNav.setTab('now');
  renderTracker(false);
  trackNav.body('now').scrollTop = 0;
});
trackNav.body('todo').addEventListener('toggle', (e) => {
  const t = Number(e.target.dataset.tier);
  if (e.target.open) trackSub.open.add(t); else trackSub.open.delete(t);
}, true);
trackEl('btn-track-subs').addEventListener('click', () => trackNav.show(!trackNav.open));
