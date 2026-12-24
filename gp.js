// -------------------------------------------------------------
// GP 計算器：頁籤與公式成本比對（清單、成本、價格表的畫面與輸入在 renderer.js）
// - 每棵主樹一個頁籤，清單自動帶入做寵神器材料清單「還沒完成」的寵物（含子樹），進度變了跟著變；各頁籤互不影響
// - 在自動頁籤改數量、加入、移除＝只記在這個頁籤的調整（edits），按「恢復」回到自動帶入的內容
// - 「空白清單」＝自己建的頁籤，可改名、關閉。頁籤的調整與空白清單只在這次執行期間保留（售價永久保存）
// 載入順序：renderer.js → submgr.js → subnav.js → gp.js → tracker.js
// -------------------------------------------------------------
const gpTabs = {
  active: null,       // 'pm:做寵頁籤 id' 或自訂頁籤 id
  edits: new Map(),   // 自動頁籤 id → Map(售價 key → { name, qty })；qty 0＝移除
  custom: [],         // { id, title, list }
  seq: 0
};

const gpRootPms = () => petMakerTabs.filter(pm => pm.tree && !(synthTabOfPm(pm) || {}).parentId);
const gpPmOf = (id) => (id && id.startsWith('pm:') ? gpRootPms().find(pm => `pm:${pm.id}` === id) || null : null);
const gpCustomOf = (id) => gpTabs.custom.find(t => t.id === id) || null;

// 做寵神器材料清單還沒完成的寵物（強化寵物以本體計算）
function gpAutoItems(pm) {
  const calc = pmGroupCalc(pm), cs = pmCheckState(calc);
  const leaves = pmAllNodes(calc.tree).filter(n => n !== calc.tree && !n.children.length);
  return pmCountPets(leaves, {}, n => pmRemainOf(cs, n)).map(p => ({ name: p.name, key: petDisplayName(p.name), qty: p.count }));
}

// 依目前頁籤準備好 gpList（畫面用的清單）
function gpLoadTab() {
  if (!gpPmOf(gpTabs.active) && !gpCustomOf(gpTabs.active)) { // 還沒選過，或那棵樹已關閉：跟著做寵神器目前的樹
    const pms = gpRootPms(), act = pmActiveTab(), synth = act && synthTabOfPm(act);
    const root = synth ? pmTabOfSynth(synthRootOf(synth).id) : act;
    const pm = pms.includes(root) ? root : pms[0];
    gpTabs.active = pm ? `pm:${pm.id}` : gpTabs.custom.length ? gpTabs.custom[0].id : null;
  } // 沒有任何樹也沒有自建清單時不再自動建空白頁籤（active 為 null；加入寵物時才建）

  [...gpTabs.edits.keys()].forEach(id => { if (!gpPmOf(id)) gpTabs.edits.delete(id); });
  const custom = gpCustomOf(gpTabs.active);
  if (custom) { gpList = custom.list; return; }
  if (!gpTabs.active) { gpList = []; return; }
  const edits = new Map(gpTabs.edits.get(gpTabs.active) || []);
  gpList = gpAutoItems(gpPmOf(gpTabs.active)).map(it => {
    const e = edits.get(it.key);
    edits.delete(it.key);
    return e ? { ...it, qty: e.qty, edited: true, auto: it.qty } : it;
  }).filter(it => it.qty > 0);
  edits.forEach((e, key) => { if (e.qty > 0) gpList.push({ name: e.name, key, qty: e.qty, edited: true, auto: 0 }); });
}

function gpNewCustom() {
  const t = { id: `my:${++gpTabs.seq}`, title: I18N.t('gp.029', {1: gpTabs.seq}), list: [] };
  gpTabs.custom.push(t);
  return t;
}

// 設定某隻寵物的數量（0＝移除）：自動頁籤記成調整，自訂頁籤直接改清單
function gpSetQty(name, key, qty) {
  if (!gpTabs.active && qty > 0) gpTabs.active = gpNewCustom().id; // 還沒有任何頁籤：加入寵物時才建
  const custom = gpCustomOf(gpTabs.active);
  if (custom) {
    const at = custom.list.findIndex(x => x.key === key);
    if (qty <= 0) { if (at >= 0) custom.list.splice(at, 1); }
    else if (at >= 0) custom.list[at].qty = qty;
    else custom.list.push({ name, key, qty });
  } else if (gpTabs.active) {
    if (!gpTabs.edits.has(gpTabs.active)) gpTabs.edits.set(gpTabs.active, new Map());
    gpTabs.edits.get(gpTabs.active).set(key, { name, qty });
  }
  gpLoadTab();
}

// 自訂頁籤＝清空；自動頁籤＝恢復成做寵神器的材料清單
async function gpResetTab() {
  const custom = gpCustomOf(gpTabs.active);
  if (custom) {
    if (custom.list.length && !(await showAppDialog(I18N.t('gp.030'), { confirm: true }))) return;
    custom.list = [];
  } else gpTabs.edits.delete(gpTabs.active);
  renderGpCalculator();
}

function renderGpTabs() {
  const box = document.getElementById('gp-tabs-list');
  box.innerHTML = gpRootPms().map(pm => ({ id: `pm:${pm.id}`, title: pm.title, qty: pmRootQty(pm.tree), img: pm.tree.name })).concat(gpTabs.custom)
    .map(t => `<div class="tree-tab gp-tab ${t.id === gpTabs.active ? 'active' : ''}" data-id="${escapeHtml(t.id)}" title="${t.img ? I18N.t('gp.031') : I18N.t('gp.032')}">
      ${t.img ? smPetImg(t.img) : '<i class="bi bi-pencil-square"></i>'}<span class="tree-tab-title">${escapeHtml(t.title)}</span>${t.qty > 1 ? `<small>×${t.qty}</small>` : ''}${t.img ? '' : ('<span class="tree-tab-close" title="' + I18N.tA('gp.033') + '' + '">&times;</span>')}</div>`).join('');
  const reset = document.getElementById('btn-gp-clear'), custom = !!gpCustomOf(gpTabs.active);
  reset.innerHTML = custom ? ('<i class="bi bi-trash"></i> ' + I18N.t('gp.034') + '' + '') : ('<i class="bi bi-arrow-counterclockwise"></i> ' + I18N.t('tip.105') + '' + '');
  reset.title = custom ? I18N.t('gp.035') : I18N.t('gp.036');
  reset.disabled = custom ? !gpList.length : !(gpTabs.edits.get(gpTabs.active) || { size: 0 }).size;
}

// -------------------------------------------------------------
// 公式成本比對：同一隻寵物的每個公式，各自展開到同樣的層數，把最下層材料 × 售價加總
// - 下層寵物用哪個公式：和目前這棵合成樹相同的優先，其次常用公式、預設第 1 組
// - 有材料沒填售價時，只能算出「至少」多少，排在算得完整的後面
// -------------------------------------------------------------
const gpCmp = { on: false, byTab: new Map() }; // byTab：頁籤 id → { pet, depth：'tree' 或層數, open:Set }
function gpCmpState() {
  if (!gpCmp.byTab.has(gpTabs.active)) gpCmp.byTab.set(gpTabs.active, { pet: null, depth: 'tree', open: new Set() });
  return gpCmp.byTab.get(gpTabs.active);
}

const gpFormulasOf = (name) => { const m = nameToMonsterMap[name.toLowerCase()]; return (m && m.formula_groups) || []; };

// 目前這棵合成樹（含子樹）：每種寵物用的公式、最深幾層、出現的最淺位置
function gpTreeUse(pm) {
  const synth = pm && synthTabOfPm(pm);
  if (!synth) return null;
  return withSynthCache(() => {
    const picks = {}, depthOf = {};
    let deepest = 1;
    [synth, ...synthDescendantsOf(synth.id)].forEach(t => {
      const data = synthTreeData(t);
      if (!data) return;
      const base = synthGroupPath(t, '0').split('-').length - 1;
      (function walk(n) {
        const d = base + n.depth;
        deepest = Math.max(deepest, d);
        if (depthOf[n.petName] === undefined || d < depthOf[n.petName]) depthOf[n.petName] = d;
        if (n.isExpanded && picks[n.petName] === undefined) picks[n.petName] = n.selectedFormulaIndex;
        n.children.forEach(walk);
      })(data);
    });
    return { synth, picks, depthOf, deepest, root: synth.rootPetName };
  });
}

// 算出每個公式的成本；qty＝要做幾隻
function gpCompareRows(pet, depth, use, qty) {
  const rule = depth !== 'tree' ? { mode: 'depth', maxDepth: depth }
    : !use ? { mode: 'depth', maxDepth: 2 }
    : use.synth.expandMode === 'level' ? { mode: 'level', minLevel: use.synth.minLevel || 100 }
    : { mode: 'depth', maxDepth: Math.max(2, use.deepest - (use.depthOf[pet] || 1) + 1) };
  if (use && use.synth.routeFavorites && depth === 'tree') rule.routes = use.synth.routeFavorites;
  const picks = { ...formulaFavorites, ...(use ? use.picks : {}) };
  const rows = gpFormulasOf(pet).map((g, i) => {
    const tree = gpPlusTree(pet, i, qty) || buildTreeNodeData(pet, 1, '0', picks, { 0: i }, { 0: false }, rule, qty);
    const mats = new Map();
    (function walk(n) {
      if (n.children.length) { n.children.forEach(walk); return; }
      const name = petMaterialName(n.petName), key = petDisplayName(name);
      const m = mats.get(key) || { key, name, count: 0 };
      m.count += n.weight;
      mats.set(key, m);
    })(tree);
    const list = [...mats.values()].map(m => ({ ...m, cost: gpHasPrice(m.key) ? gpPrices[m.key] * m.count : null }))
      .sort((a, b) => (a.cost === null ? 0 : 1) - (b.cost === null ? 0 : 1) || b.cost - a.cost || b.count - a.count);
    return { i, pair: g, list, total: list.reduce((s, m) => s + (m.cost || 0), 0), missing: list.filter(m => m.cost === null).length, count: list.reduce((s, m) => s + m.count, 0) };
  });
  return rows.sort((a, b) => !!a.missing - !!b.missing || (a.missing && b.missing ? a.missing - b.missing : 0) || a.total - b.total || a.i - b.i);
}

function renderGpCompare() {
  document.querySelectorAll('#gp-cost-mode button').forEach(b => b.classList.toggle('active', (b.dataset.mode === 'compare') === gpCmp.on));
  document.getElementById('gp-cost-page').classList.toggle('hidden', gpCmp.on);
  document.getElementById('gp-cmp-page').classList.toggle('hidden', !gpCmp.on);
  if (!gpCmp.on) return;
  const st = gpCmpState(), pm = gpPmOf(gpTabs.active), use = gpTreeUse(pm);
  const root = use ? use.root : null;
  const pet = st.pet || root;
  // 可以選的：目標寵物＋這棵樹裡有兩組以上公式的寵物（上層在前）
  const names = use ? Object.keys(use.depthOf).filter(n => n !== root && gpFormulasOf(n).length > 1).sort((a, b) => use.depthOf[a] - use.depthOf[b] || a.localeCompare(b)) : [];
  if (pet && pet !== root && !names.includes(pet)) names.unshift(pet);
  const sel = document.getElementById('gp-cmp-pet');
  sel.innerHTML = (root ? `<option value="${escapeHtml(root)}">${I18N.t('gp.037', {1: escapeHtml(petDisplayName(root)), 2: gpFormulasOf(root).length})}</option>` : ('<option value="">' + I18N.t('gp.038') + '' + '</option>'))
    + names.map(n => `<option value="${escapeHtml(n)}">${I18N.t('gp.039', {1: escapeHtml(petDisplayName(n)), 2: gpFormulasOf(n).length})}</option>`).join('');
  sel.value = pet || '';
  const dep = document.getElementById('gp-cmp-depth');
  dep.innerHTML = `<option value="tree">${use ? I18N.t('gp.040') : I18N.t('gp.041')}</option>` + Array.from({ length: TREE_MAX_DEPTH - 1 }, (_, i) => i + 2).map(d => `<option value="${d}">${I18N.t('gp.043', {1: d, 2: d === 2 ? I18N.t('gp.042') : ''})}</option>`).join('');
  dep.value = String(st.depth);
  const box = document.getElementById('gp-cmp-list');
  const qty = pet && pet === root ? pmRootQty(pm.tree) : 1;
  const rows = pet ? gpCompareRows(pet, st.depth, use, qty) : [];
  document.getElementById('gp-cmp-note').textContent = rows.length ? I18N.t('gp.044', {1: qty}) : '';
  if (!rows.length) { box.innerHTML = `<div class="pm-side-empty">${pet ? I18N.t('gp.045', {1: escapeHtml(petDisplayName(pet))}) : I18N.t('gp.046')}</div>`; return; }
  const best = rows[0].missing ? null : rows[0], now = use ? use.picks[pet] : undefined;
  const top = box.scrollTop;
  box.innerHTML = rows.map(r => {
    const open = st.open.has(`${pet}|${r.i}`);
    const diff = best && r !== best && !r.missing && r.total > best.total ? I18N.t('gp.047', {1: gpMoneyHtml(r.total - best.total)}) : '';
    return `<div class="gp-cmp-card ${r === best ? 'best' : ''}" data-i="${r.i}">
      <div class="gp-cmp-head" role="button" tabindex="0" aria-expanded="${open}" title="${I18N.tA('gp.057', {1: open ? I18N.t('gp.048') : I18N.t('gp.049')})}">
        <i class="bi bi-chevron-${open ? 'down' : 'right'}"></i>
        <div class="gp-cmp-pair">${r.pair.map((p, j) => `<span>${j ? '<b>＋</b>' : ''}${smPetImg(p.name)}${escapeHtml(petDisplayName(p.name))}</span>`).join('')}</div>
        <div class="gp-cmp-cost">${r.missing ? `<small>${I18N.t('gp.050')}</small> ` : ''}<b>${gpMoneyHtml(r.total)}</b></div>
        <div class="gp-cmp-tags"><span>${I18N.t('gp.058', {1: r.i + 1, 2: r.list.length, 3: r.count})}</span>${r.i === now ? ('<span class="now">' + I18N.t('gp.051') + '' + '</span>') : ''}${r === best && rows.length > 1 ? ('<span class="cheap">' + I18N.t('gp.052') + '' + '</span>') : ''}${r.missing ? `<span class="miss">${I18N.t('gp.053', {1: r.missing})}</span>` : ''}${diff ? `<span>${diff}</span>` : ''}</div>
      </div>
      ${gpPlusActions(pet, r)}
      ${open ? `<div class="gp-cmp-mats">${r.list.map(m => `<div class="gp-cost-row ${m.cost === null ? 'missing' : ''}" data-key="${escapeHtml(m.key)}" data-name="${escapeHtml(m.name)}">
        <span class="gp-name gp-goto" title="${I18N.tA('gp.056', {1: escapeHtml(m.key), 2: m.cost === null ? I18N.t('gp.054') : I18N.t('gp.055')})}">${escapeHtml(m.key)}</span>
        <span class="${m.cost === null ? 'gp-missing' : 'gp-unit'}">${m.cost === null ? I18N.t('pdf.030') : gpMoneyHtml(gpPrices[m.key])}</span>
        <span class="gp-times">× ${m.count}</span><span class="${m.cost === null ? 'gp-missing' : 'gp-line'}">${m.cost === null ? '—' : gpMoneyHtml(m.cost)}</span></div>`).join('')}</div>` : ''}
    </div>`;
  }).join('');
  box.scrollTop = top;
  gpPlusSync();
}

function setupGpTabs() {
  const box = document.getElementById('gp-tabs-list');
  box.addEventListener('click', async (e) => {
    const el = e.target.closest('.gp-tab');
    if (!el || e.target.matches('input')) return;
    if (e.target.closest('.tree-tab-close')) {
      const t = gpCustomOf(el.dataset.id);
      if (!t || (t.list.length && !(await showAppDialog(I18N.t('gp.059', {1: t.title}), { confirm: true })))) return;
      gpTabs.custom = gpTabs.custom.filter(x => x !== t);
      gpCmp.byTab.delete(t.id);
    } else if (el.dataset.id === gpTabs.active) return; // 留著元素，雙擊改名才收得到
    else gpTabs.active = el.dataset.id;
    renderGpCalculator();
    document.querySelectorAll('#gp-list, #gp-cost-list, #gp-cmp-list').forEach(x => { x.scrollTop = 0; });
  });
  box.addEventListener('dblclick', (e) => {
    const el = e.target.closest('.gp-tab'), t = el && gpCustomOf(el.dataset.id), title = el && el.querySelector('.tree-tab-title');
    if (!t || !title) return;
    const input = document.createElement('input');
    input.className = 'tab-rename-input';
    input.value = t.title;
    input.maxLength = 40;
    title.replaceWith(input);
    input.focus();
    input.select();
    input.addEventListener('blur', () => { t.title = input.value.trim() || t.title; renderGpTabs(); });
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') input.blur();
      else if (ev.key === 'Escape') { input.value = t.title; input.blur(); }
    });
  });
  document.getElementById('btn-gp-new').addEventListener('click', () => {
    gpTabs.active = gpNewCustom().id;
    renderGpCalculator();
    document.getElementById('gp-add-search').focus();
  });

  document.getElementById('gp-cost-mode').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-mode]');
    if (b) { gpCmp.on = b.dataset.mode === 'compare'; renderGpCompare(); }
  });
  document.getElementById('gp-cmp-pet').addEventListener('change', (e) => { gpCmpState().pet = e.target.value || null; renderGpCompare(); });
  document.getElementById('gp-cmp-depth').addEventListener('change', (e) => { gpCmpState().depth = e.target.value === 'tree' ? 'tree' : Number(e.target.value); renderGpCompare(); });
  setupPetSearchInput(document.getElementById('gp-cmp-search'), document.getElementById('gp-cmp-dropdown'),
    (name) => { gpCmpState().pet = name; renderGpCompare(); }, m => !!(m.formula_groups && m.formula_groups.length));
  const list = document.getElementById('gp-cmp-list');
  const toggle = (head) => {
    const st = gpCmpState(), k = `${document.getElementById('gp-cmp-pet').value}|${head.closest('.gp-cmp-card').dataset.i}`;
    if (!st.open.delete(k)) st.open.add(k);
    renderGpCompare();
  };
  list.addEventListener('click', (e) => {
    const head = e.target.closest('.gp-cmp-head'), row = e.target.closest('.gp-cost-row');
    const act = e.target.closest('[data-act]');
    if (act) gpPlusAct(act.dataset.act, Number(act.closest('.gp-cmp-card').dataset.i));
    else if (head) toggle(head);
    else if (row && e.target.closest('.gp-name')) gpBookAdd(row.dataset.name); // 沒有售價的先加入價格表，並進入售價欄位
  });
  list.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('gp-cmp-head')) { e.preventDefault(); toggle(e.target); }
  });
}
