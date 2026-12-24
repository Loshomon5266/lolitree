// -------------------------------------------------------------
// 子樹管理器（浮動視窗 #sub-window）：左邊清單、右邊是選中子樹的畫布（畫布在 renderer.js 的 subWin）
// - 資料夾只用來分類（同一種寵物放一起）；每個位置各自是一棵獨立子樹，設定與進度不共用
// - 從寵物一覽選取只會在主樹上建立子樹，不會疊在別的子樹裡；同時選到上下層時只建上層那棵
// - 子樹仍接在主樹上，等級推算沿用 renderer.js 的群組計算，這裡不碰
// - 清單資料＝各頁籤的 subList（存檔格式不變）；視窗位置、排序、收合的資料夾存在使用者設定 subMgrUi
// 與 renderer.js 共用全域範圍，載入順序在它後面
// -------------------------------------------------------------
const smEl = (id) => document.getElementById(id);
const SM_CHUNK = 200;     // 清單一次畫幾列（往下捲再接著畫）
const SM_UNDO_MAX = 10;
const subMgr = {
  open: false, query: '', filter: 'all',
  ui: { x: null, y: null, w: null, h: null, side: 280, hideSide: false, sort: 'pos', closed: [] },
  rootId: null, entries: [], view: [], rows: [], shown: SM_CHUNK,
  sel: new Set(), rangeFrom: null, undo: []
};

// ---------- 資料 ----------
const smRoot = () => { const t = synthTabById(activeTabId); return t && t.rootPetName ? synthRootOf(t) : null; };
const smByKey = (key) => subMgr.entries.find(e => e.key === key);
const smPetImg = (name) => { const m = nameToMonsterMap[name.toLowerCase()]; return `<img class="sm-pet" src="${m ? m.img : 'database/photo/class/dragon.gif'}" onerror="this.onerror=null;this.src='database/photo/class/dragon.gif'" alt="">`; };
const smPetHtml = (name) => `<span class="sm-pn">${smPetImg(name)}${escapeHtml(petDisplayName(name))}</span>`;
// 子樹在管理器裡的名稱：上層寵物 > 這隻寵物（自己改過名的用改的名稱）
const smNameText = (e) => e.custom || `${petDisplayName(e.parentName)} > ${petDisplayName(e.name)}`;
const __mk_SM_TAG = () => ({ parent: ('<i class="sm-who">' + I18N.t('pm.070') + '' + '</i>'), self: ('<i class="sm-who">' + I18N.t('sub.001') + '' + '</i>') });
let SM_TAG = __mk_SM_TAG();
document.addEventListener('langprep', () => { SM_TAG = __mk_SM_TAG(); });
const smNameHtml = (e) => e.custom ? `<span class="sm-pn">${SM_TAG.self}${smPetImg(e.name)}${escapeHtml(e.custom)}</span>`
  : `<span class="sm-pn">${SM_TAG.parent}${smPetImg(e.parentName)}${escapeHtml(petDisplayName(e.parentName))}</span><span class="sm-gt">&gt;</span><span class="sm-pn">${SM_TAG.self}${smPetImg(e.name)}${escapeHtml(petDisplayName(e.name))}</span>`;
// 管理器右邊的標題：兩個名字都能點，跳到主樹上的位置
const smTitleHtml = (e) => {
  const link = (go, name, text) => `<button class="sm-pn sm-go" data-go="${go}" title="${I18N.tA('sub.002', {1: escapeHtml(petDisplayName(name))})}">${SM_TAG[go]}${smPetImg(name)}${escapeHtml(text)}</button>`;
  return `${link('parent', e.parentName, petDisplayName(e.parentName))}<span class="sm-gt">&gt;</span>${link('self', e.name, e.custom || petDisplayName(e.name))}<small class="sm-pos">${I18N.t('sub.003', {1: e.no, 2: e.depth})}</small>`;
};
// 跳到主樹上的位置（up＝它的上層寵物）。疊在子樹裡的，位置在那棵子樹的畫布上
function smJump(e, up = false) {
  const owner = synthTabById(e.ownerId);
  if (!owner) return;
  const view = document.getElementById('view-fusion');
  if (!view.classList.contains('active')) document.querySelector('.nav-btn[data-tab="fusion"]').click();
  if (activeTabId !== synthRootOf(owner).id) switchSynthTab(synthRootOf(owner).id);
  subListLocate(e.ownerId, up ? e.path.slice(0, e.path.lastIndexOf('-')) : e.path);
}
const smDefaultTitle = (sub) => { const p = synthTabById(sub.parentId); return `${p ? p.title : ''} › ${petTitleName(sub.rootPetName)}`; };

// 這棵主樹的所有子樹位置（已生成與待生成），附上層數、進度、同種寵物中的編號
function smCollect(root) {
  return withSynthCache(() => {
    const rootPm = pmTabOfSynth(root.id);
    const calc = rootPm ? pmGroupCalc(rootPm) : null;
    const cs = calc ? pmCheckState(calc) : null;
    const out = [];
    [root, ...synthVisibleSubs(root)].forEach(owner => subListEntries(owner.id).forEach(e => {
      const full = synthGroupPath(owner, e.path);
      const sub = e.subTabId ? synthTabById(e.subTabId) : null;
      let total = 0, done = 0;
      const node = sub && calc ? pmNodeBySegs(calc.tree, full) : null;
      if (node) pmAllNodes(node).forEach(n => { if (n.children.length === 2) { total++; if (cs.doneFormula.has(n.path)) done++; } });
      const m = nameToMonsterMap[e.name.toLowerCase()];
      out.push({ key: `${owner.id}|${e.path}`, ownerId: owner.id, path: e.path, name: e.name, parentName: e.parentName, status: e.status, full,
        depth: full.split('-').length, level: m ? m.level : 0, subTabId: e.subTabId, nested: !!owner.parentId,
        custom: sub && !sub.title.endsWith(` › ${petTitleName(e.name)}`) ? sub.title : '', total, done, left: total - done, complete: !!sub && total > 0 && done === total });
    }));
    out.sort((a, b) => subPathCompare(a.full, b.full));
    const count = new Map();
    out.forEach(e => { e.no = (count.get(e.name) || 0) + 1; count.set(e.name, e.no); });
    return out;
  });
}

const SM_SORTS = {
  pos: () => 0, // smCollect 已依位置排好（淺到深、左到右）
  level: (a, b) => b.level - a.level,
  more: (a, b) => b.left - a.left,
  less: (a, b) => a.left - b.left,
  name: (a, b) => petDisplayName(a.name).localeCompare(petDisplayName(b.name))
};
const SM_FILTERS = { all: () => true, todo: e => e.subTabId && !e.complete, done: e => e.complete, wait: e => !e.subTabId };

function smHit(e, q) {
  return [e.name, e.parentName].some(n => petDisplayName(n).toLowerCase().includes(q) || petAliasesOf(n).some(a => a.toLowerCase().includes(q)) || petWordHit(n, q))
    || e.custom.toLowerCase().includes(q) || `#${e.no}` === q;
}

// 篩選、排序後分進資料夾。資料夾順序＝裡面排最前面的那一棵
function smBuildView() {
  const q = subMgr.query.trim().toLowerCase();
  const list = subMgr.entries.filter(SM_FILTERS[subMgr.filter]).filter(e => !q || smHit(e, q)).sort(SM_SORTS[subMgr.ui.sort]);
  const folders = new Map();
  list.forEach(e => { if (!folders.has(e.name)) folders.set(e.name, []); folders.get(e.name).push(e); });
  subMgr.view = [...folders.values()].flat();
  // 篩掉、看不到的就不算選取，避免批次改到沒看到的子樹
  const visible = new Set(subMgr.view.map(e => e.key));
  subMgr.sel.forEach(k => { if (!visible.has(k)) subMgr.sel.delete(k); });
  if (!visible.has(subMgr.rangeFrom)) subMgr.rangeFrom = null;
  const closed = new Set(subMgr.ui.closed);
  subMgr.rows = [];
  folders.forEach((items, name) => {
    subMgr.rows.push({ folder: name, items });
    if (q || !closed.has(name)) items.forEach(e => subMgr.rows.push({ entry: e }));
  });
}

// ---------- 畫面 ----------
const smBar = (done, total) => `<span class="sm-bar"><i class="${total && done === total ? 'ok' : ''}" style="width:${total ? Math.round(done / total * 100) : 0}%"></i></span>`;

function smRowHtml(row, i) {
  if (row.folder) {
    const made = row.items.filter(e => e.subTabId), ok = made.filter(e => e.complete).length, wait = row.items.length - made.length;
    const picked = row.items.filter(e => subMgr.sel.has(e.key)).length;
    const closed = !subMgr.query.trim() && subMgr.ui.closed.includes(row.folder);
    return `<div class="sm-row sm-folder" data-i="${i}" title="${I18N.tA('sub.007', {1: escapeHtml(petDisplayName(row.folder)), 2: closed ? I18N.t('sub.004') : I18N.t('note.027')})}">
      <span class="sm-box ${picked === row.items.length ? 'on' : picked ? 'part' : ''}" title="${I18N.tA('sub.008')}"></span>
      <i class="bi bi-chevron-${closed ? 'right' : 'down'}"></i>
      <span class="sm-name">${smPetHtml(row.folder)} <small>×${row.items.length}</small></span>
      <span class="sm-prog ${made.length && ok === made.length && !wait ? 'ok' : ''}">${made.length ? I18N.t('sub.005', {1: ok, 2: made.length}) : ''}${wait ? (" " + I18N.t('sub.006', {1: wait})) : ''}</span>
      ${smBar(made.reduce((s, e) => s + e.done, 0), made.reduce((s, e) => s + e.total, 0))}</div>`;
  }
  const e = row.entry;
  const current = subWin.visible && e.subTabId === subWin.tabId;
  const right = e.subTabId ? `<span class="sm-prog ${e.complete ? 'ok' : ''}">${e.complete ? '✔ ' : ''}${e.done}/${e.total}</span>`
    : e.status === 'unexpanded' ? ('<span class="sm-tag" title="' + I18N.tA('sub.009') + '' + '">' + I18N.t('sub.010') + '' + '</span>') : ('<button class="sm-gen" title="' + I18N.tA('sub.011') + '' + '">' + I18N.t('sub.012') + '' + '</button>');
  return `<div class="sm-row sm-item ${e.subTabId ? '' : 'wait'} ${current ? 'current' : ''} ${subMgr.sel.has(e.key) ? 'sel' : ''}" data-i="${i}" title="${escapeHtml(I18N.t('sub.013', {1: petDisplayName(e.parentName), 2: e.custom || petDisplayName(e.name), 3: e.no, 4: e.depth}))}">
    <span class="sm-box ${subMgr.sel.has(e.key) ? 'on' : ''} ${subMgr.rangeFrom === e.key ? 'start' : ''}" title="${I18N.tA('sub.016')}"></span><span></span>
    <span class="sm-name">${smNameHtml(e)}<small class="sm-pos">${I18N.t('sub.003', {1: e.no, 2: e.depth})}</small>${e.nested ? (' <span class="sm-tag nest" title="' + I18N.tA('sub.014') + '' + '">' + I18N.t('sub.015') + '' + '</span>') : ''}</span>
    ${right}${e.subTabId ? smBar(e.done, e.total) : ''}</div>`;
}

function smDraw() {
  const box = smEl('sm-list'), top = box.scrollTop;
  box.innerHTML = subMgr.rows.length ? subMgr.rows.slice(0, subMgr.shown).map(smRowHtml).join('')
    : `<div class="sm-none">${subMgr.entries.length ? I18N.t('sub.017') : subMgr.rootId ? I18N.tA('sub.018') : I18N.t('sub.019')}</div>`;
  box.scrollTop = top;
  smDrawBatch();
}

function smDrawBatch() {
  const picked = smPicked(), made = picked.filter(e => e.subTabId), ready = picked.filter(e => e.status === 'ready');
  smEl('sm-batch').classList.toggle('hidden', !picked.length);
  smEl('sm-sel-info').textContent = I18N.t('sub.020', {1: picked.length}) + (made.length === picked.length ? '' : I18N.t('sub.021', {1: made.length, 2: picked.length - made.length}));
  const same = made.length > 0 && made.every(e => e.name === made[0].name);
  const set = (id, on, tip) => { smEl(id).disabled = !on; smEl(id).title = tip; };
  set('sm-exp-apply', made.length, made.length ? I18N.t('sub.022', {1: made.length}) : I18N.t('sub.023'));
  set('sm-act-formula', same, same ? I18N.t('sub.024', {1: made.length}) : I18N.t('sub.025'));
  set('sm-act-gen', ready.length, ready.length ? I18N.t('sub.026', {1: ready.length}) : I18N.t('sub.027'));
  set('sm-act-close', made.length, made.length ? I18N.t('sub.028', {1: made.length}) : I18N.t('sub.023'));
  set('sm-act-remove', picked.length > made.length, I18N.t('sub.029'));
}

// 重畫清單。reveal：捲到右邊正在顯示的那棵（從主樹點過來、切換時）
function renderSubManager(reveal = false) {
  if (!subMgr.open) return;
  const root = smRoot();
  if ((root && root.id) !== subMgr.rootId) { // 換了主樹：選取與範圍起點不沿用
    subMgr.rootId = root ? root.id : null;
    subMgr.sel.clear();
    subMgr.rangeFrom = null;
    subMgr.shown = SM_CHUNK;
  }
  subMgr.entries = root ? smCollect(root) : [];
  const current = reveal && subWin.visible ? subMgr.entries.find(e => e.subTabId === subWin.tabId) : null;
  if (current) {
    if (!SM_FILTERS[subMgr.filter](current)) smEl('sm-filter').value = subMgr.filter = 'all';
    if (subMgr.query.trim() && !smHit(current, subMgr.query.trim().toLowerCase())) smEl('sm-search').value = subMgr.query = '';
    if (subMgr.ui.closed.includes(current.name)) { subMgr.ui.closed = subMgr.ui.closed.filter(n => n !== current.name); smSaveUi(); }
  }
  smBuildView();
  if (current) subMgr.shown = Math.max(subMgr.shown, subMgr.rows.findIndex(r => r.entry === current) + 20);
  smDraw();
  const made = subMgr.entries.filter(e => e.subTabId), wait = subMgr.entries.length - made.length;
  smEl('sm-root').innerHTML = root ? `${smPetImg(root.rootPetName)}${escapeHtml(root.title)}` : '';
  const shown = subWin.visible && subMgr.entries.find(e => e.subTabId === subWin.tabId);
  smEl('subwin-title').innerHTML = shown ? smTitleHtml(shown) : '';
  smEl('sm-summary').textContent = subMgr.entries.length ? I18N.t('sub.031', {1: made.length, 2: made.filter(e => e.complete).length, 3: wait ? I18N.t('sub.030', {1: wait}) : ''}) : '';
  smEl('sm-pick').disabled = !root;
  ['sm-prev', 'sm-next'].forEach(id => { smEl(id).disabled = !made.length; });
  smEl('sm-next-pending').disabled = !made.some(e => !e.complete);
  const last = smLastUndo();
  smEl('sm-undo').disabled = !last;
  smEl('sm-undo').title = last ? I18N.t('sub.032', {1: last.label}) : I18N.t('sub.033');
  smEl('sm-fold').title = smAllClosed() ? I18N.t('sub.034') : I18N.t('sub.035');
  smEl('sm-fold').innerHTML = `<i class="bi bi-arrows-${smAllClosed() ? 'expand' : 'collapse'}"></i>`;
  if (current) {
    const row = smEl('sm-list').querySelector('.sm-item.current');
    if (row) row.scrollIntoView({ block: 'nearest' });
  }
}

const smAllClosed = () => { const names = new Set(subMgr.entries.map(e => e.name)); return names.size > 0 && [...names].every(n => subMgr.ui.closed.includes(n)); };

// ---------- 視窗 ----------
let smSaveTimer = null;
function smSaveUi() {
  clearTimeout(smSaveTimer);
  smSaveTimer = setTimeout(() => saveUserStore('subMgrUi', subMgr.ui), 400);
}

// 放回記住的位置與大小；畫布比上次小時縮進範圍內
function smPlace() {
  const win = smEl('sub-window'), host = win.parentElement, ui = subMgr.ui;
  const W = host.clientWidth || 1000, H = host.clientHeight || 700;
  const w = Math.max(560, Math.min(ui.w || 860, W - 8)), h = Math.max(340, Math.min(ui.h || 560, H - 8));
  Object.assign(win.style, { width: `${w}px`, height: `${h}px`,
    left: `${Math.max(0, Math.min(ui.x ?? 24, W - Math.min(w, 200)))}px`, top: `${Math.max(0, Math.min(ui.y ?? 52, H - Math.min(h, 120)))}px` });
  smEl('sm-side').style.width = `${Math.max(200, Math.min(ui.side || 280, w - 300))}px`;
  win.classList.toggle('sm-list-hidden', ui.hideSide);
}

// 選擇寵物時：視窗蓋到右邊的寵物一覽就先讓到左邊（必要時縮窄），選完由 smPlace 放回原位
function smAvoidOverview() {
  const win = smEl('sub-window'), panel = document.querySelector('#view-fusion .fusion-workspace > .materials-panel');
  const limit = panel.offsetLeft - 8;
  if (!subMgr.open || !panel.offsetWidth || win.offsetLeft + win.offsetWidth <= limit) return;
  const w = Math.max(560, Math.min(win.offsetWidth, limit));
  win.style.width = `${w}px`;
  win.style.left = `${Math.max(0, limit - w)}px`;
  smEl('sm-side').style.width = `${Math.max(200, Math.min(subMgr.ui.side, w - 300))}px`;
}

function showSubManager(on) {
  if (subMgr.open === on) return;
  subMgr.open = on;
  const win = smEl('sub-window');
  win.classList.toggle('hidden', !on);
  smEl('btn-sub-manager').classList.toggle('active', on);
  if (on) smPlace();
}

// 打開管理器；上次看的那棵還在就接著顯示
function openSubManager() {
  showSubManager(true);
  const last = synthTabById(subWin.tabId), root = smRoot();
  if (!subWin.visible && last && last.parentId && root && synthRootOf(last).id === root.id && !synthSubGone(last)) { openSubWindow(last.id); return; }
  renderSubManager(true);
}

// ---------- 切換 ----------
function smStep(delta, pendingOnly = false) {
  const list = subMgr.view.filter(e => e.subTabId);
  const pool = list.length ? list : subMgr.entries.filter(e => e.subTabId);
  if (!pool.length) return;
  const at = subWin.visible ? pool.findIndex(e => e.subTabId === subWin.tabId) : -1;
  for (let i = 1; i <= pool.length; i++) {
    const e = pool[((at < 0 ? (delta > 0 ? -1 : 0) : at) + delta * i + pool.length * 2) % pool.length];
    if (pendingOnly && e.complete) continue;
    if (!(subWin.visible && e.subTabId === subWin.tabId)) openSubWindow(e.subTabId);
    return;
  }
}

// ---------- 復原 ----------
// 記下整組（主樹＋子樹）的合成樹設定與做寵進度。便利貼不算在內（已存在的頁籤保留目前的便利貼）
const smTabJson = (t) => { const { notes, ...rest } = t; return rest; };
function smSnapshot(rootId) {
  const root = synthTabById(rootId);
  const tabs = [root, ...synthDescendantsOf(rootId)];
  return { rootId, tabs: JSON.stringify(tabs), pms: JSON.stringify(tabs.map(t => pmTabOfSynth(t.id)).filter(Boolean)) };
}
// 比對「之後有沒有其他改動」用（完成時記下的等級是自動算的，不算改動）
function smSignature(rootId) {
  const tabs = [synthTabById(rootId), ...synthDescendantsOf(rootId)];
  return JSON.stringify([tabs.map(smTabJson), tabs.map(t => { const pm = pmTabOfSynth(t.id); if (!pm) return null; const { doneLv, ...rest } = pm; return rest; })]);
}

function smRefresh() {
  const pmId = petMakerActiveId; // 新子樹的做寵頁籤建立時會搶走目前頁籤
  pmViewCached = null;
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  if (petMakerTabs.some(t => t.id === pmId)) petMakerActiveId = pmId;
  pmViewCached = null;
  renderMaterialSummary();
}

// 做一個可以復原的批次操作
function smCommit(label, run) {
  const root = smRoot();
  const snap = smSnapshot(root.id);
  const result = run();
  smRefresh();
  smPushUndo(snap, label);
  return result;
}
function smPushUndo(snap, label) {
  subMgr.undo.push({ ...snap, label, after: smSignature(snap.rootId) });
  if (subMgr.undo.length > SM_UNDO_MAX) subMgr.undo.shift();
  renderSubManager(true);
}

// 只復原目前這棵主樹的最後一步（別棵的留著，切過去再復原）
const smLastUndo = () => { const root = smRoot(); return root ? subMgr.undo.filter(u => u.rootId === root.id).pop() : undefined; };

async function smUndo() {
  subMgr.undo = subMgr.undo.filter(u => synthTabById(u.rootId)); // 主樹已關閉的不能復原
  const u = smLastUndo();
  if (!u) { renderSubManager(); return; }
  if (smSignature(u.rootId) !== u.after
    && !(await showAppDialog(I18N.t('sub.036', {1: u.label}), { confirm: true, okText: I18N.t('note.023') }))) return;
  if (smLastUndo() !== u) return;
  subMgr.undo.splice(subMgr.undo.indexOf(u), 1);
  const fill = (obj, data) => { Object.keys(obj).forEach(k => { if (!(k in data)) delete obj[k]; }); return Object.assign(obj, data); };
  const tabs = JSON.parse(u.tabs), pms = JSON.parse(u.pms);
  const now = new Map([synthTabById(u.rootId), ...synthDescendantsOf(u.rootId)].map(t => [t.id, t]));
  const restored = tabs.map(d => { const t = now.get(d.id); if (!t) return d; const notes = t.notes; fill(t, d); if (notes) t.notes = notes; return t; });
  const keep = new Set(restored.map(t => t.id));
  now.forEach((t, id) => {
    if (keep.has(id)) return;
    const pm = pmTabOfSynth(id);
    if (pm) removePetMakerTab(pm);
    subWinStates.delete(id);
  });
  const at = synthesisTabs.findIndex(t => t.id === u.rootId);
  const rest = synthesisTabs.filter(t => !now.has(t.id));
  rest.splice(synthesisTabs.slice(0, at).filter(t => !now.has(t.id)).length, 0, ...restored);
  synthesisTabs = rest;
  pms.forEach(d => { const pm = petMakerTabs.find(p => p.id === d.id); if (pm) fill(pm, d); else petMakerTabs.push(d); });
  smRefresh();
  renderSubManager(true);
}

// ---------- 批次操作 ----------
const smPicked = () => subMgr.view.filter(e => subMgr.sel.has(e.key));
const smProgressText = (list) => { const n = list.filter(e => e.done).length; return n ? I18N.t('sub.037', {1: n}) : ''; };

// 整批生成。jobs：{ ownerId, path }。只重畫一次；選到的位置在另一個選到的位置底下時只建上層那棵
// 回傳 { ids：新子樹, covered：包含在上層的, skipped：現在不能建立的 }
function smGenerate(jobs) {
  const trees = new Map(), made = [], res = { ids: [], covered: 0, skipped: 0 };
  [...jobs].sort((a, b) => subPathCompare(a.path, b.path)).forEach(({ ownerId, path }) => {
    const tab = synthTabById(ownerId);
    if (tab && !trees.has(ownerId)) trees.set(ownerId, synthTreeData(tab)); // 建立前的樹：這一批都用同一份
    if (made.some(m => m.ownerId === ownerId && path.startsWith(m.path + '-'))) { res.covered++; return; }
    let node = trees.get(ownerId);
    for (const seg of path.split('-').slice(1)) node = node && node.children[Number(seg)];
    if (!node || node.nodePath !== path || subListEligible(node)) { res.skipped++; return; }
    res.ids.push(addSubSynthesisTab(tab, node).id);
    made.push({ ownerId, path });
  });
  return res;
}

function smGenerateAndShow(jobs) {
  if (!jobs.length) return null;
  const r = smCommit(I18N.t('sub.038', {1: jobs.length}), () => smGenerate(jobs));
  const u = subMgr.undo[subMgr.undo.length - 1];
  if (!r.ids.length) subMgr.undo.pop(); else u.label = I18N.t('sub.038', {1: r.ids.length});
  if (r.ids.length) openSubWindow(r.ids[0]);
  if (r.skipped) showAppDialog(I18N.t('sub.039', {1: r.ids.length, 2: r.skipped}));
  return r;
}

async function smApplyExpand() {
  const list = smPicked().filter(e => e.subTabId);
  const mode = smEl('sm-exp-mode').value, raw = parseInt(smEl('sm-exp-value').value, 10);
  if (!list.length) return;
  if (!Number.isInteger(raw)) { smEl('sm-exp-value').focus(); return; }
  const value = Math.max(1, Math.min(mode === 'level' ? 999 : TREE_MAX_DEPTH, raw));
  smEl('sm-exp-value').value = value;
  const text = mode === 'level' ? I18N.t('sub.040', {1: value}) : I18N.t('sub.041', {1: value});
  if (smProgressText(list) && !(await showAppDialog(I18N.t('sub.042', {1: list.length, 2: text, 3: smProgressText(list)}), { confirm: true, okText: I18N.t('pm.094') }))) return;
  smCommit(I18N.t('sub.043', {1: list.length, 2: text}), () => list.forEach(e => {
    const t = synthTabById(e.subTabId);
    if (!t) return;
    t.expandMode = mode;
    if (mode === 'level') t.minLevel = value; else t.maxDepth = value;
    // 與工具列的重新展開相同：清掉手動展開／收合，鎖定的分支保留
    t.collapsedNodes = Object.fromEntries(Object.entries(t.collapsedNodes || {}).filter(([p, v]) => treeInLockedBranch(t, p) || (treeAboveLockedBranch(t, p) && v === false)));
  }));
  if (!subWin.visible) return;
  if (list.some(e => e.subTabId === subWin.tabId)) treeCenterTab = subWin.tabId; // 右邊那棵重新展開了：置中
  openSubWindow(subWin.tabId); // 工具列（層數、等級）重新同步
}

// 同一種寵物的頂端公式一起換：沿用公式視窗（只有 Apply），每棵各自記錄
function smChangeFormula() {
  const list = smPicked().filter(e => e.subTabId);
  if (!list.length || list.some(e => e.name !== list[0].name)) return;
  const ids = list.map(e => e.subTabId), first = synthTabById(ids[0]), data = first && synthTreeData(first);
  if (!data) return;
  const snap = smSnapshot(smRoot().id);
  openFormulaModal(data.petName, '0', data.selectedFormulaIndex, data.formulaGroups, first.id, (tab) => {
    const index = tab.nodeOverrides['0'];
    ids.slice(1).map(synthTabById).filter(Boolean).forEach(t => {
      if (t.nodeOverrides['0'] === index) return;
      t.nodeOverrides['0'] = index;
      t.collapsedNodes = {}; // 換公式後下方位置對到不同寵物：清掉舊的手動展開／鎖定
      t.lockedNodes = {};
    });
    smRefresh();
    smPushUndo(snap, I18N.t('sub.044', {1: ids.length}));
  });
  smEl('btn-formula-apply-all').classList.add('hidden');
  smEl('formula-modal-title').textContent = I18N.t('sub.045', {1: petDisplayName(data.petName), 2: ids.length, 3: smProgressText(list)});
}

// 關閉子樹（連同疊在裡面的）：位置留在清單中待生成，可復原
async function subMgrClose(ids) {
  const subs = ids.map(synthTabById).filter(t => t && t.parentId);
  if (!subs.length) return;
  if (activeTabId !== synthRootOf(subs[0]).id) activeTabId = synthRootOf(subs[0]).id;
  const all = new Set(subs.flatMap(t => [t.id, ...synthDescendantsOf(t.id).map(d => d.id)]));
  const progress = [...all].filter(id => { const pm = pmTabOfSynth(id); return pm && ['doneCount', 'checked', 'pinned', 'locked'].some(k => Object.keys(pm[k] || {}).length); }).length;
  if ((all.size > 1 || progress) && !(await showAppDialog(I18N.t('sub.048', {1: subs.length, 2: all.size > subs.length ? I18N.t('sub.046', {1: all.size - subs.length}) : '', 3: progress ? ("\n" + I18N.t('sub.047', {1: progress})) : ''}), { confirm: true, okText: I18N.t('motion.off') }))) return;
  smCommit(I18N.t('sub.049', {1: subs.length}), () => {
    if (all.has(subWin.tabId)) { hideSubWindow(); subWin.tabId = null; }
    all.forEach(id => { const pm = pmTabOfSynth(id); if (pm) removePetMakerTab(pm); subWinStates.delete(id); });
    synthesisTabs = synthesisTabs.filter(t => !all.has(t.id));
  });
}

async function smRename(id) {
  const sub = synthTabById(id), entry = subMgr.entries.find(e => e.subTabId === id);
  const row = sub && smEl('sm-list').querySelector(`[data-i="${subMgr.rows.findIndex(r => r.entry && r.entry.subTabId === id)}"] .sm-name`);
  if (!row) return;
  const input = document.createElement('input');
  input.className = 'tab-rename-input';
  input.value = smNameText(entry);
  input.maxLength = 80;
  row.replaceChildren(input);
  input.focus();
  input.select();
  let ended = false;
  const finish = (save) => {
    if (ended) return;
    ended = true;
    if (save) {
      const v = input.value.trim();
      sub.title = !v || v === smNameText({ ...entry, custom: '' }) ? smDefaultTitle(sub) : v; // 清空或沒改＝用原本的名稱
      const pm = pmTabOfSynth(sub.id);
      if (pm) pm.title = sub.title;
    }
    renderSubManager();
  };
  ['click', 'mousedown', 'contextmenu'].forEach(t => input.addEventListener(t, e => e.stopPropagation()));
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.isComposing) finish(true); else if (e.key === 'Escape') finish(false); });
}

// ---------- 清單操作 ----------
// 右鍵點兩格：第一格記下起點，第二格把中間（含頭尾）全部選取
function smRange(key) {
  if (!subMgr.rangeFrom) { subMgr.rangeFrom = key; smDraw(); return; }
  const keys = subMgr.view.map(e => e.key), a = keys.indexOf(subMgr.rangeFrom), b = keys.indexOf(key);
  keys.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(k => subMgr.sel.add(k));
  subMgr.rangeFrom = null;
  smDraw();
}

function smRowOf(e) {
  const el = e.target.closest('.sm-row');
  return el ? subMgr.rows[Number(el.dataset.i)] : null;
}

function setupSubManager() {
  const list = smEl('sm-list'), win = smEl('sub-window');
  smEl('btn-sub-manager').addEventListener('click', () => { if (subMgr.open) minimizeSubWindow(); else openSubManager(); });

  smEl('subwin-title').addEventListener('click', (ev) => {
    const go = ev.target.closest('[data-go]'), cur = subMgr.entries.find(e => e.subTabId === subWin.tabId);
    if (go && cur) smJump(cur, go.dataset.go === 'parent');
  });

  list.addEventListener('click', (ev) => {
    const row = smRowOf(ev);
    if (!row) return;
    if (ev.target.closest('.sm-box')) {
      const items = row.folder ? row.items : [row.entry];
      const all = items.every(e => subMgr.sel.has(e.key));
      items.forEach(e => { if (all) subMgr.sel.delete(e.key); else subMgr.sel.add(e.key); });
      subMgr.rangeFrom = null;
      smDraw();
      return;
    }
    if (row.folder) {
      const c = subMgr.ui.closed;
      subMgr.ui.closed = c.includes(row.folder) ? c.filter(n => n !== row.folder) : [...c, row.folder];
      smSaveUi();
      renderSubManager();
      return;
    }
    const e = row.entry;
    if (ev.target.closest('.sm-gen')) { smGenerateAndShow([{ ownerId: e.ownerId, path: e.path }]); return; }
    if (e.subTabId) { openSubWindow(e.subTabId); list.focus({ preventScroll: true }); }
  });
  list.addEventListener('contextmenu', (ev) => {
    const row = smRowOf(ev);
    if (!row) return;
    ev.preventDefault();
    if (row.folder) return;
    const e = row.entry;
    if (ev.target.closest('.sm-box')) { smRange(e.key); return; }
    openSynthCtxMenu(ev, e.subTabId ? [
      { label: I18N.t('sub.050'), run: () => smJump(e) },
      { label: I18N.t('sub.051'), run: () => smRename(e.subTabId) },
      { label: I18N.t('sub.052'), run: () => subMgrClose([e.subTabId]) }
    ] : [
      { label: I18N.t('sub.011'), disabled: e.status !== 'ready', run: () => smGenerateAndShow([{ ownerId: e.ownerId, path: e.path }]) },
      { label: I18N.t('sub.050'), run: () => smJump(e) },
      { label: I18N.t('sub.053'), run: () => { subListRemove(e.ownerId, e.path, e.name); renderSubManager(); } }
    ]);
  });
  list.addEventListener('keydown', (ev) => {
    if (ev.target !== list || (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp')) return;
    ev.preventDefault();
    smStep(ev.key === 'ArrowDown' ? 1 : -1);
  });
  list.addEventListener('scroll', () => {
    if (subMgr.shown >= subMgr.rows.length || list.scrollTop + list.clientHeight < list.scrollHeight - 300) return;
    subMgr.shown += SM_CHUNK;
    smDraw();
  });

  const refilter = () => { subMgr.shown = SM_CHUNK; smEl('sm-list').scrollTop = 0; renderSubManager(); };
  smEl('sm-search').addEventListener('input', (e) => { subMgr.query = e.target.value; refilter(); });
  smEl('sm-filter').addEventListener('change', (e) => { subMgr.filter = e.target.value; refilter(); });
  smEl('sm-sort').addEventListener('change', (e) => { subMgr.ui.sort = e.target.value; smSaveUi(); refilter(); });
  smEl('sm-fold').addEventListener('click', () => {
    const names = [...new Set(subMgr.entries.map(e => e.name))];
    const others = subMgr.ui.closed.filter(n => !names.includes(n));
    subMgr.ui.closed = smAllClosed() ? others : [...names, ...others].slice(0, 500);
    smSaveUi();
    renderSubManager();
  });
  smEl('sm-prev').addEventListener('click', () => smStep(-1));
  smEl('sm-next').addEventListener('click', () => smStep(1));
  smEl('sm-next-pending').addEventListener('click', () => smStep(1, true));
  smEl('sm-undo').addEventListener('click', smUndo);
  smEl('sm-pick').addEventListener('click', () => { if (subPick.on) subPickEnd(); else subPickStart(); });
  smEl('sm-toggle-list').addEventListener('click', () => { subMgr.ui.hideSide = !subMgr.ui.hideSide; smPlace(); smSaveUi(); });

  smEl('sm-sel-clear').addEventListener('click', () => { subMgr.sel.clear(); subMgr.rangeFrom = null; smDraw(); });
  smEl('sm-exp-mode').addEventListener('change', (e) => { smEl('sm-exp-value').value = e.target.value === 'level' ? 160 : 4; });
  smEl('sm-exp-value').addEventListener('keydown', (e) => { if (e.key === 'Enter') smApplyExpand(); });
  smEl('sm-exp-apply').addEventListener('click', smApplyExpand);
  smEl('sm-act-formula').addEventListener('click', smChangeFormula);
  smEl('sm-act-gen').addEventListener('click', () => smGenerateAndShow(smPicked().filter(e => e.status === 'ready')));
  smEl('sm-act-close').addEventListener('click', () => subMgrClose(smPicked().filter(e => e.subTabId).map(e => e.subTabId)));
  smEl('sm-act-remove').addEventListener('click', () => {
    smPicked().filter(e => !e.subTabId).forEach(e => subListRemove(e.ownerId, e.path, e.name));
    renderSubManager();
  });

  // 清單寬度；視窗位置與大小（標題列拖曳在 setupSubWindow，右下角可調大小）放開後記住
  const split = smEl('sm-split');
  split.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    split.setPointerCapture(e.pointerId);
    split.classList.add('drag');
    const x0 = e.clientX, w0 = smEl('sm-side').offsetWidth;
    const move = (ev) => { subMgr.ui.side = Math.max(200, Math.min(w0 + ev.clientX - x0, win.offsetWidth - 300)); smEl('sm-side').style.width = `${subMgr.ui.side}px`; };
    const up = () => { split.removeEventListener('pointermove', move); split.classList.remove('drag'); smSaveUi(); };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', up, { once: true });
    split.addEventListener('pointercancel', up, { once: true });
  });
  window.addEventListener('mouseup', () => {
    if (!subMgr.open || !win.offsetWidth || subPick.on) return;
    const box = { x: win.offsetLeft, y: win.offsetTop, w: win.offsetWidth, h: win.offsetHeight };
    if (Object.keys(box).every(k => box[k] === subMgr.ui[k])) return;
    Object.assign(subMgr.ui, box);
    smSaveUi();
  });

  setupSubPick();
}

// 使用者設定（renderer.js 的 loadUserStore 之後也可以，這裡自己讀一份）
ipcRenderer.invoke('store-get', 'subMgrUi').then(v => {
  if (!v) return;
  subMgr.ui = { ...subMgr.ui, ...v, side: v.side || 280, closed: v.closed || [] };
  smEl('sm-sort').value = subMgr.ui.sort;
  if (subMgr.open) { smPlace(); renderSubManager(); }
}).catch(() => {});

// -------------------------------------------------------------
// 選擇寵物：在寵物一覽（目前主樹那一格）勾選寵物，整批生成子樹
// 一列＝一種寵物，選了就是它在主樹上的全部位置；只看主樹自己的位置，已經在子樹裡的不列入
// -------------------------------------------------------------
const subPick = { on: false, bottom: false, sel: new Set(), from: null, rootId: null, map: new Map() };

function subPickStart() {
  if (!smRoot()) return;
  Object.assign(subPick, { on: true, from: null, rootId: smRoot().id });
  subPick.sel.clear();
  document.body.classList.add('sm-picking'); // 管理器先讓開，合成樹上也能按右鍵選
  const side = document.querySelector('.hud-side-closed > .hud-side-toggle'); // 右欄收合中：打開
  if (side) side.click();
  smEl('sm-pick').classList.add('active');
  renderMaterialSummary();
  smAvoidOverview();
  const sec = subPickSection();
  if (sec) scrollListTo(materialsListContainer, sec);
}
function subPickEnd() {
  document.body.classList.remove('sm-picking');
  Object.assign(subPick, { on: false, from: null });
  subPick.sel.clear();
  smEl('sm-pick').classList.remove('active');
  renderMaterialSummary();
  if (subMgr.open) smPlace();
}
const subPickSection = () => materialsListContainer.querySelector(`.material-section[data-tab-id="${subPick.rootId}"]`);

// 寵物 → 可以建立子樹的位置
function subPickPositions(root) {
  const map = new Map();
  const data = synthTreeData(root);
  if (data) (function walk(n) {
    if (n.nodePath !== '0') {
      const key = petMaterialName(n.petName);
      if (!map.has(key)) map.set(key, { nodes: [], why: '' });
      const why = subListEligible(n), it = map.get(key);
      if (why) it.why = it.why || why;
      else if (!subPick.bottom || !n.children.length) it.nodes.push(n.nodePath);
      else it.why = it.why || I18N.t('sub.054');
    }
    n.children.forEach(walk);
  })(data);
  return map;
}

// 選取的位置 → 要建立的位置（在另一個選到的位置底下的不建）
function subPickJobs() {
  const paths = [...subPick.sel].sort(subPathCompare);
  const jobs = [];
  let covered = 0;
  paths.forEach(p => { if (jobs.some(q => p.startsWith(q + '-'))) covered++; else jobs.push(p); });
  return { jobs, covered };
}

// 寵物一覽重畫後：放上方塊與選取狀態
function subPickDecorate() {
  const bar = smEl('sub-pick-bar');
  const root = smRoot();
  if (subPick.on && (!root || root.id !== subPick.rootId)) { // 換到別棵主樹：改選那一棵
    subPick.sel.clear();
    subPick.from = null;
    subPick.rootId = root ? root.id : null;
    if (!root) { subPick.on = false; smEl('sm-pick').classList.remove('active'); document.body.classList.remove('sm-picking'); }
  }
  bar.classList.toggle('hidden', !subPick.on);
  if (!subPick.on) return;
  subPick.map = subPickPositions(root);
  const usablePaths = new Set([...subPick.map.values()].flatMap(it => it.nodes));
  subPick.sel.forEach(p => { if (!usablePaths.has(p)) subPick.sel.delete(p); });
  subPickRows().forEach(row => {
    const it = subPick.map.get(row.dataset.pet) || { nodes: [], why: I18N.t('sub.055') };
    if (!row.querySelector('.pick-box')) row.querySelector('.material-item-left').insertAdjacentHTML('afterbegin', '<span class="pick-box"></span>');
    row.classList.toggle('pick-off', !it.nodes.length);
    row.title = it.nodes.length ? I18N.t('sub.056', {1: it.nodes.length}) : I18N.t('sub.057', {1: it.why});
  });
  subPickPaint();
}
const subPickPaths = (pet) => (subPick.map.get(pet) || { nodes: [] }).nodes;
function subPickState(pet) {
  const all = subPickPaths(pet), n = all.filter(p => subPick.sel.has(p)).length;
  return !n ? 'none' : n === all.length ? 'all' : 'part';
}
// 合成樹上：選到的位置框起來（樹重畫後也要補上）
function subPickTreePaint() {
  document.querySelectorAll('#tree-nodes-container .tree-node-element').forEach(el => el.classList.toggle('pick-sel', subPick.on && subPick.sel.has(el.dataset.path)));
}
const subPickRows = () => { const sec = subPickSection(); return sec ? [...sec.querySelectorAll('.material-item-row')] : []; };

function subPickPaint() {
  subPickRows().forEach(row => {
    const st = subPickState(row.dataset.pet);
    row.classList.toggle('pick-on', st === 'all');
    row.classList.toggle('pick-part', st === 'part'); // 只選了這種寵物的部分位置（在樹上右鍵選的）
    row.classList.toggle('pick-start', subPick.from === row);
  });
  const { jobs, covered } = subPickJobs();
  const kinds = [...subPick.map.keys()].filter(k => subPickState(k) !== 'none').length;
  subPickTreePaint();
  smEl('sub-pick-info').textContent = subPick.sel.size ? I18N.t('sub.059', {1: kinds, 2: jobs.length, 3: covered ? I18N.t('sub.058', {1: covered}) : ''}) : I18N.t('sub.060');
  smEl('sub-pick-go').textContent = jobs.length ? I18N.t('sub.026', {1: jobs.length}) : I18N.t('sub.012');
  smEl('sub-pick-go').disabled = !jobs.length;
  smEl('sub-pick-add').disabled = !jobs.length;
  smEl('sub-pick-clear').disabled = !subPick.sel.size;
}

function setupSubPick() {
  const usable = (row) => row && !row.classList.contains('pick-off');
  const rowOf = (e) => { const row = e.target.closest('.material-item-row'); return subPick.on && row && subPickRows().includes(row) ? row : null; };
  // capture：選取中點寵物是勾選，不跳到樹上的位置
  materialsListContainer.addEventListener('click', (e) => {
    const row = rowOf(e);
    if (!row) return;
    e.stopPropagation();
    if (!usable(row)) return;
    subPick.from = null;
    const drop = subPickState(row.dataset.pet) === 'all';
    subPickPaths(row.dataset.pet).forEach(p => (drop ? subPick.sel.delete(p) : subPick.sel.add(p)));
    subPickPaint();
  }, true);
  materialsListContainer.addEventListener('contextmenu', (e) => {
    const row = rowOf(e);
    if (!row) return;
    e.preventDefault();
    if (!subPick.from || !subPick.from.isConnected) { subPick.from = row; subPickPaint(); return; }
    const rows = subPickRows(), a = rows.indexOf(subPick.from), b = rows.indexOf(row);
    rows.slice(Math.min(a, b), Math.max(a, b) + 1).filter(usable).forEach(r => subPickPaths(r.dataset.pet).forEach(p => subPick.sel.add(p)));
    subPick.from = null;
    subPickPaint();
  });
  // 合成樹上按右鍵：選取／取消這一個位置（取代平常的右鍵選單）
  const tree = document.getElementById('tree-nodes-container');
  tree.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('.tree-node-element');
    if (!subPick.on || !el) return;
    e.preventDefault();
    e.stopPropagation();
    document.querySelector('.tree-ctx-menu')?.remove();
    const path = el.dataset.path;
    if (subPick.sel.delete(path) || [...subPick.map.values()].some(it => it.nodes.includes(path) && subPick.sel.add(path))) { subPickPaint(); return; }
    let node = synthTreeData(smRoot());
    for (const seg of path.split('-').slice(1)) node = node && node.children[Number(seg)];
    smEl('sub-pick-info').textContent = I18N.t('sub.057', {1: (node && subListEligible(node)) || I18N.t('sub.054')});
  }, true);
  new MutationObserver(subPickTreePaint).observe(tree, { childList: true });
  smEl('sub-pick-bottom').addEventListener('change', (e) => { subPick.bottom = e.target.checked; subPickDecorate(); });
  smEl('sub-pick-all').addEventListener('click', () => { subPickRows().filter(usable).forEach(r => subPickPaths(r.dataset.pet).forEach(p => subPick.sel.add(p))); subPickPaint(); });
  smEl('sub-pick-clear').addEventListener('click', () => { subPick.sel.clear(); subPick.from = null; subPickPaint(); });
  smEl('sub-pick-cancel').addEventListener('click', subPickEnd);
  // 加入：只放進子樹管理器清單（待生成），之後要用時再生成
  smEl('sub-pick-add').addEventListener('click', () => {
    const rootId = subPick.rootId, fails = subPickJobs().jobs.map(path => subListAdd(rootId, path)).filter(r => !r.ok);
    subPickEnd();
    openSubManager();
    if (fails.length) showAppDialog(fails[0].reason);
  });
  smEl('sub-pick-go').addEventListener('click', () => {
    const jobs = subPickJobs().jobs.map(path => ({ ownerId: subPick.rootId, path }));
    subPickEnd();
    smGenerateAndShow(jobs);
  });
}

setupSubManager();
