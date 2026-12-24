// 網頁版：GP 公式比對的加強功能
// - 每組公式可一鍵把缺售價的材料加入價格表
// - 「調整合成樹」把原本的合成樹工作區變成浮動視窗：展開、換公式、子合成樹、子樹管理器都和合成樹頁面相同
//   視窗裡用的是另一套暫時的合成樹（開啟時整組換上、關閉時換回），不影響合成樹與做寵神器的頁籤
// gp.js 由建置腳本修補後會呼叫這裡的 gpPlusTree／gpPlusActions／gpPlusSync
const gpPlus = { open: null, head: null, back: null, timer: 0 };
const gpPlusMobile = () => window.matchMedia('(max-width: 760px)').matches;
const gpPlusSessions = () => (gpCmpState().adj ||= new Map()); // 寵物|第幾組公式 → { tabs, pm, pmActive }

// 一套合成樹（含子樹）最下層要準備的節點
function gpPlusLeaves(tabs) {
  const keep = synthesisTabs, cache = synthCache;
  synthesisTabs = tabs;
  synthCache = new Map();
  try {
    const leaves = [];
    tabs.forEach(t => {
      const data = synthTreeData(t);
      if (data) (function walk(n) {
        if (n.subtreeId) return; // 這一格由它的子樹計算
        if (!n.children.length) leaves.push({ petName: n.petName, weight: n.weight, children: [] });
        else n.children.forEach(walk);
      })(data);
    });
    return leaves;
  } finally { synthesisTabs = keep; synthCache = cache; }
}

// 公式比對計算成本用：這組公式調整過就用調整後的樹
function gpPlusTree(pet, i, qty) {
  const s = gpCmpState().adj?.get(`${pet}|${i}`);
  if (!s) return null;
  s.tabs[0].targetQty = qty;
  return { petName: pet, weight: qty, children: gpPlusLeaves(s.tabs) };
}

const gpPlusToAdd = (r) => r.list.filter(m => m.cost === null && !gpInBook(m.name));

function gpPlusActions(pet, r) {
  const adjusted = gpCmpState().adj?.has(`${pet}|${r.i}`), add = gpPlusToAdd(r).length;
  return `<div class="gp-cmp-acts">
    <button type="button" class="btn-export" data-act="tree"><i class="bi bi-diagram-3"></i> ${I18N.t('gpp.tree')}</button>
    <button type="button" class="btn-export" data-act="book" ${add ? '' : 'disabled'}><i class="bi bi-currency-dollar"></i> ${add ? I18N.t('gpp.book', { 1: add }) : I18N.t(r.missing ? 'gpp.inbook' : 'gpp.priced')}</button>
    ${adjusted ? `<span class="gp-cmp-adjusted">${I18N.t('gpp.adjusted')}</span><button type="button" class="btn-export" data-act="reset"><i class="bi bi-arrow-counterclockwise"></i> ${I18N.t('gpp.reset')}</button>` : ''}
  </div>`;
}

// 目前公式比對算出來的那一列（含合成樹）
function gpPlusRow(pet, i) {
  const st = gpCmpState(), pm = gpPmOf(gpTabs.active), use = gpTreeUse(pm);
  const qty = use && pet === use.root ? pmRootQty(pm.tree) : 1;
  return gpCompareRows(pet, st.depth, use, qty).find(r => r.i === i);
}

function gpPlusBook(r) {
  gpPlusToAdd(r).forEach(m => gpBookPending.set(m.key, m.name));
  renderGpBook();
  renderGpList();
  renderGpCompare();
}

function gpPlusAct(act, i) {
  const pet = document.getElementById('gp-cmp-pet').value;
  if (!pet) return;
  if (act === 'tree') gpPlusOpen(pet, i);
  else if (act === 'book') { const r = gpPlusRow(pet, i); if (r) gpPlusBook(r); }
  else if (act === 'reset') { gpPlusSessions().delete(`${pet}|${i}`); renderGpCompare(); }
}

// ---------- 浮動合成樹 ----------
// 新的暫時合成樹：層數、公式照目前的合成樹（和公式比對的算法一致）
function gpPlusNewTab(pet, i, use, qty) {
  const tab = {
    id: newSynthTabId(), title: petTitleName(pet), rootPetName: pet, targetQty: qty,
    maxDepth: 2, expandMode: 'depth', minLevel: 100, lockedNodes: {},
    formulaSelections: { ...formulaFavorites, ...(use ? use.picks : {}) },
    routeFavorites: { ...((use && use.synth.routeFavorites) || {}) },
    nodeOverrides: { 0: i }, collapsedNodes: {}, subList: []
  };
  if (use && use.synth.expandMode === 'level') Object.assign(tab, { expandMode: 'level', minLevel: use.synth.minLevel || 100 });
  else if (use) tab.maxDepth = Math.max(2, use.deepest - (use.depthOf[pet] || 1) + 1);
  return tab;
}

// 使用者有沒有動過（公式、層數、收合、鎖定、子樹）
const gpPlusSig = (tabs) => JSON.stringify(tabs.map(t => [t.maxDepth, t.expandMode, t.minLevel, t.lockedNodes, t.formulaSelections, t.nodeOverrides, t.collapsedNodes, (t.subList || []).length]));

function gpPlusBuild() {
  const view = document.getElementById('view-fusion');
  const head = document.createElement('div');
  head.className = 'gpt-head';
  head.innerHTML = `
    <div class="gpt-title"><i class="bi bi-diagram-3"></i><b class="gpt-name"></b><button type="button" class="gpt-x" data-w="close"><i class="bi bi-x-lg"></i></button></div>
    <div class="gpt-bar"><span class="gpt-sum"></span><span class="gpt-tools">
      <button type="button" class="btn-export" data-w="book"></button>
      <button type="button" class="btn-export" data-w="reset"><i class="bi bi-arrow-counterclockwise"></i> <span></span></button>
    </span></div>`;
  view.prepend(head);
  const back = document.createElement('div');
  back.className = 'gpt-back hidden';
  view.parentElement.insertBefore(back, view);
  Object.assign(gpPlus, { head, back });
  head.addEventListener('click', (e) => {
    const b = e.target.closest('[data-w]');
    if (!b) return;
    if (b.dataset.w === 'close') gpPlusClose();
    else if (b.dataset.w === 'book') { gpPlusToAdd(gpPlus.open.row).forEach(m => gpBookPending.set(m.key, m.name)); gpPlusSummary(); }
    else { // 還原：丟掉這次與之前的調整，重新開
      const { pet, i } = gpPlus.open;
      gpPlusClose(true);
      gpPlusOpen(pet, i);
    }
  });
  // 樹有任何變動（展開、換公式、子樹…）就重算上面的成本
  const watch = new MutationObserver(() => {
    if (!gpPlus.open) return;
    clearTimeout(gpPlus.timer);
    gpPlus.timer = setTimeout(gpPlusSummary, 80);
  });
  ['tree-nodes-container', 'subwin-tree-nodes-container', 'sm-list'].forEach(id => watch.observe(document.getElementById(id), { childList: true }));
  document.querySelectorAll('.nav-btn').forEach(b => b.addEventListener('click', () => gpPlusClose(), true)); // 換頁前先換回原本的資料
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !gpPlus.open || subPick.on || e.target.matches('input, textarea, select')) return;
    if (document.querySelector('.tree-ctx-menu, .modal-overlay:not(.hidden)')) return;
    gpPlusClose();
  });
}

function gpPlusSummary() {
  const o = gpPlus.open;
  if (!o) return;
  const mats = new Map();
  gpPlusLeaves(synthesisTabs.filter(t => t.rootPetName)).forEach(n => {
    const name = petMaterialName(n.petName), key = petDisplayName(name);
    const m = mats.get(key) || { key, name, count: 0 };
    m.count += n.weight;
    mats.set(key, m);
  });
  const list = [...mats.values()].map(m => ({ ...m, cost: gpHasPrice(m.key) ? gpPrices[m.key] * m.count : null }));
  const total = list.reduce((s, m) => s + (m.cost || 0), 0), missing = list.filter(m => m.cost === null).length;
  o.row = { list, total, missing };
  const head = gpPlus.head, d = total - o.baseTotal;
  head.querySelector('.gpt-name').textContent = I18N.t('gpp.title', { 1: petDisplayName(o.pet), 2: o.i + 1 });
  head.querySelector('.gpt-sum').innerHTML = `<span>${I18N.t(missing ? 'gpp.atleast' : 'gpp.total')} <b>${gpMoneyHtml(total)}</b></span>
    <span>${I18N.t('gpp.count', { 1: list.length, 2: list.reduce((s, m) => s + m.count, 0) })}</span>
    ${missing ? `<span class="miss">${I18N.t('gpp.missing', { 1: missing })}</span>` : ''}
    ${d ? `<span>${I18N.t('gpp.before')} ${gpMoneyHtml(o.baseTotal)} <em class="${d < 0 ? 'down' : 'up'}">${d < 0 ? '−' : '＋'}${gpMoneyHtml(Math.abs(d))}</em></span>` : ''}`;
  const add = gpPlusToAdd(o.row).filter(m => !gpBookPending.has(m.key)).length, book = head.querySelector('[data-w="book"]');
  book.disabled = !add;
  book.innerHTML = `<i class="bi bi-currency-dollar"></i> ${add ? I18N.t('gpp.book', { 1: add }) : I18N.t(missing ? 'gpp.inbook' : 'gpp.priced')}`;
  head.querySelector('[data-w="reset"] span').textContent = I18N.t('gpp.reset');
  head.querySelector('[data-w="reset"]').disabled = !gpPlus.open.had && gpPlusSig(synthesisTabs.filter(t => t.rootPetName)) === o.sig;
}

function gpPlusOpen(pet, i) {
  if (gpPlus.open) return;
  if (!gpPlus.head) gpPlusBuild();
  const key = `${pet}|${i}`, sessions = gpPlusSessions(), old = sessions.get(key);
  const pm = gpPmOf(gpTabs.active), use = gpTreeUse(pm), qty = use && pet === use.root ? pmRootQty(pm.tree) : 1;
  // 調整前的成本（拿掉之前的調整再算一次）
  sessions.delete(key);
  const base = gpPlusRow(pet, i);
  if (!base) return;
  if (old) sessions.set(key, old);
  const session = old || { tabs: [gpPlusNewTab(pet, i, use, qty)], pm: [], pmActive: null };
  const view = document.getElementById('view-fusion');
  const saved = {
    synthesisTabs, activeTabId, petMakerTabs, petMakerActiveId, subTab: subWin.tabId,
    canvasZoom, treeOffset: { ...treeOffset }
  };
  subWin.tabId = null;
  synthesisTabs = session.tabs;
  petMakerTabs = session.pm;
  petMakerActiveId = session.pmActive;
  activeTabId = treeCenterTab = session.tabs[0].id;
  expandControlsTabId = null;
  gpPlus.open = { pet, i, key, session, saved, baseTotal: base.total, had: !!old, sig: '' };
  view.classList.add('active', 'gpt-float'); // 公式比對留在後面，不換頁
  gpPlus.back.classList.remove('hidden');
  document.body.classList.add('gpt-open');
  clearTreeLocate();
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
  requestAnimationFrame(() => { resetCanvasView(); gpPlus.open.sig = gpPlusSig(synthesisTabs); gpPlusSummary(); });
}

function gpPlusClose(discard = false) {
  const o = gpPlus.open;
  if (!o) return;
  const view = document.getElementById('view-fusion');
  if (subPick.on) subPickEnd();
  hideSubWindow();
  showSubManager(false);
  Object.assign(subMgr, { rootId: null, undo: [], rangeFrom: null });
  subMgr.sel.clear();
  closeSynthCtxMenu();
  clearTreeLocate();
  const tabs = synthesisTabs.filter(t => t.rootPetName), sessions = gpPlusSessions();
  if (discard || !tabs.length || (!o.had && gpPlusSig(tabs) === o.sig)) sessions.delete(o.key);
  else sessions.set(o.key, { tabs, pm: petMakerTabs, pmActive: petMakerActiveId });
  tabs.forEach(t => subWinStates.delete(t.id));
  gpPlus.open = null;
  // 換回原本的合成樹
  const s = o.saved;
  ({ synthesisTabs, activeTabId, petMakerTabs, petMakerActiveId } = s);
  subWin.tabId = s.subTab;
  treeCenterTab = null;
  expandControlsTabId = null;
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
  canvasZoom = s.canvasZoom;
  treeOffset = s.treeOffset;
  applyCanvasTransform();
  view.classList.remove('active', 'gpt-float');
  gpPlus.back.classList.add('hidden');
  document.body.classList.remove('gpt-open');
  renderGpCalculator();
}

function gpPlusSync() {}

// 到價格表填這一隻（手機版要先切到價格表分頁）
function gpPlusShowBook(name) {
  if (gpPlusMobile()) document.querySelector('#view-gp .m-seg button:nth-child(3)')?.click();
  gpBookAdd(name);
}

// 手機版：點公式比對裡的寵物名稱時，價格表原本藏著，看不到任何反應 → 切過去
document.addEventListener('DOMContentLoaded', () => {
  document.getElementById('gp-cmp-list')?.addEventListener('click', (e) => {
    const row = e.target.closest('.gp-cost-row');
    if (row && e.target.closest('.gp-name') && gpPlusMobile()) setTimeout(() => gpPlusShowBook(row.dataset.name), 0);
  });
});
