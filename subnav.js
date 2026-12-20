// -------------------------------------------------------------
// 子樹材料管理器（做寵神器）、子樹追蹤管理器（製作追蹤）共用的浮動視窗：左邊子樹清單、右邊是選中子樹的內容
// - 清單、名稱、排序、搜尋沿用子樹管理器（submgr.js）的函式；這裡只看與切換，生成／關閉／換公式仍在子樹管理器
// - 主頁＝整棵主樹（含已展開的子樹）；視窗＝只有那棵子樹的範圍。資料是同一份，任一邊改動兩邊都重畫
// - 右邊的內容由各功能自己畫：做寵神器在 renderer.js（pmNav）、製作追蹤在 tracker.js（trackNav）
// 載入順序：renderer.js → submgr.js → subnav.js → tracker.js
// -------------------------------------------------------------

// opt：{ id, host, under（預設放在誰下面）, storeKey, title, unit（進度的說明）, todoText, doneText, nextText, tabs: [[key, 名稱]], tools（工具列額外的 HTML）,
//        root()：目前主樹的合成樹頁籤, metric(entry, root, ctx)→{ done, total, note }, begin(root)→ctx, draw(entry, ctx)：畫右邊 }
function createSubNav(opt) {
  const ui = { x: null, y: null, w: null, h: null, side: 280, hideSide: false, sort: 'pos', closed: [] };
  const nav = { opt, open: false, tab: opt.tabs[0][0], query: '', filter: 'all', entries: [], view: [], rows: [], shown: SM_CHUNK, cur: null, rootId: null };
  const host = document.querySelector(opt.host);
  host.classList.add('subnav-host');
  const navHtml = () => `
    <div class="sub-window subnav no-sub hidden" id="${opt.id}">
      <div class="sub-window-title" data-sn="titlebar">
        <span class="sm-title"><i class="bi bi-folder2"></i> ${opt.title} <b data-sn="root"></b> <small data-sn="summary"></small></span>
        <button class="canvas-btn" data-sn="close" title="${I18N.tA('sub.061')}">—</button>
      </div>
      <div class="sm-toolbar">
        <button class="canvas-btn" data-sn="toggle" title="${I18N.tA('sub.062')}"><i class="bi bi-layout-sidebar"></i></button>
        <button class="canvas-btn" data-sn="prev" title="${I18N.tA('sub.063')}"><i class="bi bi-chevron-up"></i></button>
        <button class="canvas-btn" data-sn="next" title="${I18N.tA('sub.064')}"><i class="bi bi-chevron-down"></i></button>
        <button class="canvas-btn" data-sn="pending"><i class="bi bi-skip-forward"></i> ${opt.nextText}</button>
        ${opt.tools || ''}
      </div>
      <div class="sm-main">
        <div class="sm-side" data-sn="side">
          <input type="search" class="sublist-search" data-sn="search" placeholder="${I18N.tA('sub.065')}" autocomplete="off">
          <div class="sm-filters">
            <select data-sn="filter" title="${I18N.tA('sub.066')}"><option value="all">${I18N.t('dex.race.all')}</option><option value="todo">${opt.todoText}</option><option value="done">${opt.doneText}</option></select>
            <select data-sn="sort" title="${I18N.tA('sub.067')}"><option value="pos">${I18N.t('sub.070')}</option><option value="level">${I18N.t('sub.071')}</option><option value="more">${I18N.t('sub.072')}</option><option value="less">${I18N.t('sub.073')}</option><option value="name">${I18N.t('sub.074')}</option></select>
            <button class="canvas-btn" data-sn="fold"><i class="bi bi-arrows-collapse"></i></button>
          </div>
          <div class="sm-list" data-sn="list" tabindex="0" aria-label="${I18N.tA('sub.068')}"></div>
        </div>
        <div class="sm-split" data-sn="split" title="${I18N.tA('sub.069')}"></div>
        <div class="sm-right">
          <div class="sm-empty">${I18N.t('sub.075')}</div>
          <div class="subnav-head">
            <span class="sm-sub-title" data-sn="name"></span>
            <span class="sm-prog" data-sn="progress"></span>
            <div class="map-view-switch pm-mat-scope" data-sn="tabs">${opt.tabs.map(([k, t]) => `<button data-tab="${k}">${t}</button>`).join('')}</div>
          </div>
          <div class="subnav-panels">${opt.panels || opt.tabs.map(([k]) => `<div class="subnav-panel" data-panel="${k}"><div class="subnav-body" data-body="${k}"></div></div>`).join('')}</div>
        </div>
      </div>
    </div>`;
  host.insertAdjacentHTML('beforeend', navHtml());
  const win = document.getElementById(opt.id);
  const el = nav.el = (name) => win.querySelector(`[data-sn="${name}"]`);
  nav.win = win;
  nav.body = (key) => win.querySelector(`[data-body="${key}"]`);

  // 沒選到的那頁標 off；能不能並排由樣式決定（做寵神器夠寬時三欄一起顯示）
  const showPanel = () => win.querySelectorAll('[data-panel]').forEach(p => p.classList.toggle('off', p.dataset.panel !== nav.tab));

  let saveTimer = null;
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(() => saveUserStore(opt.storeKey, ui), 400); };
  const allClosed = () => { const names = new Set(nav.entries.map(e => e.name)); return names.size > 0 && [...names].every(n => ui.closed.includes(n)); };

  // 放回記住的位置與大小；頁面比上次小時縮進範圍內
  function place() {
    const W = host.clientWidth || 1000, H = host.clientHeight || 700;
    // 第一次打開：放在頁籤（opt.under）下面，不蓋住打開它的按鈕
    const under = document.querySelector(opt.under);
    const top0 = ui.y ?? Math.max(0, Math.round(under.getBoundingClientRect().bottom - host.getBoundingClientRect().top) + 6);
    const w = Math.max(560, Math.min(ui.w || (opt.wide ? W - 16 : 940), W - 8)), h = Math.max(340, Math.min(ui.h || (opt.wide ? H - top0 - 8 : Math.min(600, H - top0 - 8)), H - 8));
    Object.assign(win.style, { width: `${w}px`, height: `${h}px`,
      left: `${Math.max(0, Math.min(ui.x ?? (opt.wide ? 8 : 24), W - Math.min(w, 200)))}px`, top: `${Math.max(0, Math.min(top0, H - Math.min(h, 120)))}px` });
    el('side').style.width = `${Math.max(200, Math.min(ui.side || 280, w - 300))}px`;
    win.classList.toggle('sm-list-hidden', ui.hideSide);
  }

  // ---------- 清單 ----------
  function build() {
    const q = nav.query.trim().toLowerCase();
    const pass = { all: () => true, todo: e => !e.complete, done: e => e.complete }[nav.filter];
    const folders = new Map();
    nav.entries.filter(pass).filter(e => !q || smHit(e, q)).sort(SM_SORTS[ui.sort]).forEach(e => {
      if (!folders.has(e.name)) folders.set(e.name, []);
      folders.get(e.name).push(e);
    });
    nav.view = [...folders.values()].flat();
    nav.rows = [];
    folders.forEach((items, name) => {
      nav.rows.push({ folder: name, items });
      if (q || !ui.closed.includes(name)) items.forEach(e => nav.rows.push({ entry: e }));
    });
  }

  const progText = (done, total) => `${total && done >= total ? '✔ ' : ''}${done}/${total}`;
  function rowHtml(row, i) {
    if (row.folder) {
      const closed = !nav.query.trim() && ui.closed.includes(row.folder), ok = row.items.filter(e => e.complete).length;
      return `<div class="sm-row sm-folder" data-i="${i}" title="${I18N.tA('sub.007', {1: escapeHtml(petDisplayName(row.folder)), 2: closed ? I18N.t('sub.004') : I18N.t('note.027')})}">
        <i class="bi bi-chevron-${closed ? 'right' : 'down'}"></i><span class="sm-name">${smPetHtml(row.folder)} <small>×${row.items.length}</small></span>
        <span class="sm-prog ${ok === row.items.length ? 'ok' : ''}">${I18N.t('sub.005', {1: ok, 2: row.items.length})}</span>
        ${smBar(row.items.reduce((s, e) => s + e.done, 0), row.items.reduce((s, e) => s + e.total, 0))}</div>`;
    }
    const e = row.entry;
    return `<div class="sm-row sm-item ${nav.cur === e.subTabId ? 'current' : ''}" data-i="${i}" title="${escapeHtml(`${opt.unit} ${e.done}/${e.total}`)}">
      <span></span><span class="sm-name">${smNameHtml(e)}<small class="sm-pos">${I18N.t('sub.076', {1: e.no, 2: e.depth, 3: e.note ? `・${e.note}` : ''})}</small></span>
      <span class="sm-prog ${e.complete ? 'ok' : ''}">${progText(e.done, e.total)}</span>${smBar(e.done, e.total)}</div>`;
  }
  function drawList() {
    const box = el('list'), top = box.scrollTop;
    box.innerHTML = nav.rows.length ? nav.rows.slice(0, nav.shown).map(rowHtml).join('')
      : `<div class="sm-none">${nav.entries.length ? I18N.t('sub.017') : I18N.tA('sub.077')}</div>`;
    box.scrollTop = top;
  }

  // 重畫整個視窗。reveal：清單捲到目前那一列
  nav.render = (reveal = false) => {
    if (!nav.open) return;
    const root = opt.root();
    if ((root && root.id) !== nav.rootId) { nav.rootId = root ? root.id : null; nav.shown = SM_CHUNK; if (root) reveal = true; }
    const ctx = root ? opt.begin(root) : null;
    nav.entries = !ctx ? [] : smCollect(root).filter(e => e.subTabId).map(e => {
      const m = opt.metric(e, ctx);
      return { ...e, ...m, left: m.total - m.done, complete: m.total > 0 && m.done >= m.total };
    });
    if (!nav.entries.some(e => e.subTabId === nav.cur)) nav.cur = (nav.entries.find(e => !e.complete) || nav.entries[0] || {}).subTabId || null;
    const cur = nav.entries.find(e => e.subTabId === nav.cur) || null;
    if (cur && reveal) {
      if (nav.filter !== 'all' && cur.complete !== (nav.filter === 'done')) el('filter').value = nav.filter = 'all';
      if (nav.query.trim() && !smHit(cur, nav.query.trim().toLowerCase())) el('search').value = nav.query = '';
      if (ui.closed.includes(cur.name)) { ui.closed = ui.closed.filter(n => n !== cur.name); save(); }
    }
    build();
    if (cur && reveal) nav.shown = Math.max(nav.shown, nav.rows.findIndex(r => r.entry === cur) + 20);
    drawList();
    el('root').innerHTML = root ? `${smPetImg(root.rootPetName)}${escapeHtml(root.title)}` : '';
    const ok = nav.entries.filter(e => e.complete).length;
    el('summary').textContent = nav.entries.length ? I18N.t('sub.078', {1: nav.entries.length, 2: ok}) : '';
    ['prev', 'next'].forEach(k => { el(k).disabled = !nav.entries.length; });
    el('pending').disabled = ok === nav.entries.length;
    el('fold').title = allClosed() ? I18N.t('sub.034') : I18N.t('sub.035');
    win.classList.toggle('no-sub', !cur);
    win.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === nav.tab));
    showPanel();
    if (cur) {
      el('name').innerHTML = smTitleHtml(cur);
      el('progress').textContent = `${opt.unit} ${progText(cur.done, cur.total)}`;
      el('progress').classList.toggle('ok', cur.complete);
      const tops = opt.tabs.map(([k]) => nav.body(k).scrollTop); // 同一棵重畫：捲動位置不變
      const same = nav.drawn === nav.cur;
      opt.draw(cur, ctx);
      opt.tabs.forEach(([k], i) => { nav.body(k).scrollTop = same ? tops[i] : 0; });
      nav.drawn = nav.cur;
    }
    if (cur && reveal) {
      const row = el('list').querySelector('.sm-item.current');
      if (row) row.scrollIntoView({ block: 'nearest' });
    }
  };

  nav.show = (on, subTabId = null) => {
    if (subTabId) nav.cur = subTabId;
    if (nav.open !== on) {
      nav.open = on;
      win.classList.toggle('hidden', !on);
      if (on) place();
      if (opt.onToggle) opt.onToggle(on);
    }
    nav.render(true);
  };
  nav.setTab = (key) => {
    nav.tab = key;
    win.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('active', b.dataset.tab === key));
    showPanel();
  };
  nav.select = (subTabId) => { nav.cur = subTabId; nav.render(true); };
  nav.step = (delta, pendingOnly = false) => {
    const pool = nav.view.length ? nav.view : nav.entries;
    const at = pool.findIndex(e => e.subTabId === nav.cur);
    for (let i = 1; i <= pool.length; i++) {
      const e = pool[((at < 0 ? (delta > 0 ? -1 : 0) : at) + delta * i + pool.length * 2) % pool.length];
      if (!pendingOnly || !e.complete) { nav.select(e.subTabId); return; }
    }
  };

  // ---------- 操作 ----------
  const rowOf = (ev) => { const r = ev.target.closest('.sm-row'); return r ? nav.rows[Number(r.dataset.i)] : null; };
  el('list').addEventListener('click', (ev) => {
    const row = rowOf(ev);
    if (!row) return;
    if (row.folder) {
      ui.closed = ui.closed.includes(row.folder) ? ui.closed.filter(n => n !== row.folder) : [...ui.closed, row.folder];
      save();
      nav.render();
      return;
    }
    nav.select(row.entry.subTabId);
    el('list').focus({ preventScroll: true });
  });
  el('list').addEventListener('contextmenu', (ev) => {
    const row = rowOf(ev);
    if (!row) return;
    ev.preventDefault();
    if (!row.entry) return;
    openSynthCtxMenu(ev, [
      { label: I18N.t('sub.079'), run: () => smJump(row.entry) },
      { label: I18N.t('sub.080'), run: () => { document.querySelector('.nav-btn[data-tab="fusion"]').click(); openSubWindow(row.entry.subTabId); } }
    ]);
  });
  el('list').addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowDown' && ev.key !== 'ArrowUp') return;
    ev.preventDefault();
    nav.step(ev.key === 'ArrowDown' ? 1 : -1);
  });
  el('list').addEventListener('scroll', () => {
    const box = el('list');
    if (nav.shown >= nav.rows.length || box.scrollTop + box.clientHeight < box.scrollHeight - 300) return;
    nav.shown += SM_CHUNK;
    drawList();
  });
  el('name').addEventListener('click', (ev) => {
    const go = ev.target.closest('[data-go]'), cur = nav.entries.find(e => e.subTabId === nav.cur);
    if (go && cur) smJump(cur, go.dataset.go === 'parent');
  });
  const refilter = () => { nav.shown = SM_CHUNK; el('list').scrollTop = 0; nav.render(); };
  el('search').addEventListener('input', (e) => { nav.query = e.target.value; refilter(); });
  el('filter').addEventListener('change', (e) => { nav.filter = e.target.value; refilter(); });
  el('sort').addEventListener('change', (e) => { ui.sort = e.target.value; save(); refilter(); });
  el('fold').addEventListener('click', () => {
    const names = [...new Set(nav.entries.map(e => e.name))], others = ui.closed.filter(n => !names.includes(n));
    ui.closed = allClosed() ? others : [...names, ...others].slice(0, 500);
    save();
    nav.render();
  });
  el('prev').addEventListener('click', () => nav.step(-1));
  el('next').addEventListener('click', () => nav.step(1));
  el('pending').addEventListener('click', () => nav.step(1, true));
  el('close').addEventListener('click', () => nav.show(false));
  el('toggle').addEventListener('click', () => { ui.hideSide = !ui.hideSide; place(); save(); });
  el('tabs').addEventListener('click', (e) => { const b = e.target.closest('[data-tab]'); if (b) nav.setTab(b.dataset.tab); });

  // 標題列移動視窗、調整清單寬度；放開後記住位置與大小
  el('titlebar').addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button')) return;
    e.preventDefault();
    const bar = el('titlebar'), dx = e.clientX - win.offsetLeft, dy = e.clientY - win.offsetTop;
    bar.setPointerCapture(e.pointerId);
    const move = (ev) => {
      win.style.left = `${Math.max(0, Math.min(ev.clientX - dx, host.clientWidth - 80))}px`;
      win.style.top = `${Math.max(0, Math.min(ev.clientY - dy, host.clientHeight - 40))}px`;
    };
    bar.addEventListener('pointermove', move);
    ['pointerup', 'pointercancel'].forEach(t => bar.addEventListener(t, () => bar.removeEventListener('pointermove', move), { once: true }));
  });
  el('split').addEventListener('pointerdown', (e) => {
    e.preventDefault();
    const split = el('split'), x0 = e.clientX, w0 = el('side').offsetWidth;
    split.setPointerCapture(e.pointerId);
    const move = (ev) => { ui.side = Math.max(200, Math.min(w0 + ev.clientX - x0, win.offsetWidth - 300)); el('side').style.width = `${ui.side}px`; };
    split.addEventListener('pointermove', move);
    ['pointerup', 'pointercancel'].forEach(t => split.addEventListener(t, () => { split.removeEventListener('pointermove', move); save(); }, { once: true }));
  });
  window.addEventListener('mouseup', () => {
    if (!nav.open || !win.offsetWidth) return;
    const box = { x: win.offsetLeft, y: win.offsetTop, w: win.offsetWidth, h: win.offsetHeight };
    if (Object.keys(box).every(k => box[k] === ui[k])) return;
    Object.assign(ui, box);
    save();
  });
  // 頁面隱藏時量不到大小：回到這一頁時再放好位置
  new ResizeObserver(() => { if (nav.open && host.clientWidth) place(); }).observe(host);

  ipcRenderer.invoke('store-get', opt.storeKey).then(v => {
    if (!v) return;
    Object.assign(ui, v, { side: v.side || 280, closed: v.closed || [] });
    el('sort').value = ui.sort;
    if (nav.open) { place(); nav.render(); }
  }).catch(() => {});
  nav.ui = ui;
  nav.relabel = () => { // 語言切換：只更新固定文字（標題、按鈕、提示），不動資料
    const tmp = document.createElement('div');
    tmp.innerHTML = navHtml();
    const DYN = new Set(['root', 'summary', 'name', 'progress', 'list', 'tree']);
    const sync = (a, b, textOk) => {
      if (a.nodeType !== 1 || b.nodeType !== 1) return;
      for (const at of ['title', 'placeholder', 'aria-label']) if (a.hasAttribute(at) && b.hasAttribute(at)) a.setAttribute(at, b.getAttribute(at));
      const dyn = textOk === false || (a.dataset.sn && DYN.has(a.dataset.sn)) || a.hasAttribute('data-body');
      if (a.childNodes.length !== b.childNodes.length) return;
      a.childNodes.forEach((n, i) => { const m = b.childNodes[i]; if (n.nodeType === 3 && m.nodeType === 3) { if (!dyn) n.data = m.data; } else sync(n, m, !dyn); });
    };
    sync(win, tmp.firstElementChild, true);
  };
  return nav;
}

// -------------------------------------------------------------
// 做寵神器：子樹材料管理器（主樹頁籤左邊的 >）。右邊三頁的畫法與主頁相同（renderer.js 的 pmDrawPanels、renderPetMakerMaterials）
// -------------------------------------------------------------
const pmNav = createSubNav({
  id: 'pm-nav', host: '#view-pet-maker .pm-workspace', storeKey: 'makerNavUi2', wide: true, under: '#petmaker-tabs-list', get title() { return I18N.t('fusion.049'); },
  get unit() { return I18N.t('pm.110'); }, get todoText() { return I18N.t('pm.111'); }, get doneText() { return I18N.t('pm.112'); }, get nextText() { return I18N.t('pm.113'); },
  get tabs() { return [['work', I18N.t('tip.159')], ['side', I18N.t('pm.114')], ['mat', I18N.t('pm.115')]]; },
  get tools() { return ('<button class="canvas-btn" data-sn="done" title="' + I18N.tA('pm.116') + '' + '"><i class="bi bi-check2-all"></i> ' + I18N.t('pdf.012') + '' + '</button>'); },
  // 三塊面板與主頁相同：視窗夠寬時並排，太窄時用上面的頁籤切換
  get panels() { return `
    <div class="subnav-panel pm-work-wrapper" data-panel="work"><div class="subnav-body" data-body="work"></div></div>
    <div class="subnav-panel materials-panel" data-panel="side">
      <div class="materials-panel-header"><h3><i class="bi bi-list-ol"></i>${I18N.t('pm.114')}</h3></div>
      <div class="monsters-search-box pm-side-search"><i class="bi bi-search"></i><input type="search" data-search="side" placeholder="${I18N.tA('pm.117')}"></div>
      <div class="subnav-body" data-body="side"></div>
    </div>
    <div class="subnav-panel materials-panel" data-panel="mat">
      <div class="materials-panel-header"><h3><i class="bi bi-box-seam"></i>${I18N.t('pm.115')}</h3><span class="pm-mat-sum"><span class="pm-mat-total" data-mat-total></span><span class="pm-mat-stone hidden" data-mat-stone></span></span>
        <button class="btn-export pm-goto-done-btn" data-mat-done title="${I18N.tA('pm.118')}"><i class="bi bi-check2-all"></i></button></div>
      <div class="monsters-search-box pm-side-search"><i class="bi bi-search"></i><input type="search" data-search="mat" placeholder="${I18N.tA('pm.117')}"></div>
      <div class="subnav-body" data-body="mat"></div>
    </div>`; },
  root: () => { const pm = pmActiveTab(), s = pm && synthTabOfPm(pm); return s ? synthRootOf(s) : null; },
  begin: () => pmActiveView(),
  // 材料＝這棵子樹最下層的主副寵
  metric: (e, view) => {
    const node = pmNodeBySegs(view.calc.tree, e.full);
    let total = 0, left = 0;
    if (node) pmAllNodes(node).forEach(n => { if (n !== node && !n.children.length) { total += n.w || 1; left += pmRemainOf(petMakerCS, n); } });
    return { total, done: total - left, note: I18N.t('pm.119', {1: e.done, 2: e.total}) };
  },
  draw: (e, view) => {
    const node = pmNodeBySegs(view.calc.tree, e.full);
    if (!node) return;
    const show = Object.create(view.calc);
    show.tree = node;
    pmDrawPanels({ view: { ...view, show, prefix: e.full, isSub: true }, work: pmNav.body('work'), side: pmNav.body('side') });
    renderPetMakerMaterials(view.calc, petMakerCS, { list: pmNav.body('mat'), tree: node, total: pmNav.win.querySelector('[data-mat-total]'), stone: pmNav.win.querySelector('[data-mat-stone]'), search: pmNav.win.querySelector('[data-search="mat"]') });
    pmApplySideFilter(pmNav.body('side'), pmNav.win.querySelector('[data-search="side"]'));
  },
  onToggle: () => renderPetMakerTabs()
});
pmNav.body('work').classList.add('pm-work-list');
['mat', 'side'].forEach(k => pmNav.body(k).classList.add('pm-pet-list'));
pmNav.win.querySelector('[data-search="side"]').addEventListener('input', (e) => pmApplySideFilter(pmNav.body('side'), e.target));
pmNav.win.querySelector('[data-search="mat"]').addEventListener('input', (e) => pmApplyMatFilter(pmNav.body('mat'), e.target));
pmNav.win.querySelector('[data-mat-done]').addEventListener('click', () => scrollListTo(pmNav.body('mat'), pmNav.body('mat').querySelector('.pm-mat-done-title')));
pmNav.el('done').addEventListener('click', () => { pmNav.setTab('work'); scrollListTo(pmNav.body('work'), pmNav.body('work').querySelector('.pm-done-area')); });
// 點在視窗裡時，「前往公式／等級／材料」都在視窗裡找；點主頁就回主頁
['pointerdown', 'mousedown', 'click', 'keydown'].forEach(t => document.addEventListener(t, (e) => {
  pmPane = e.target.closest && e.target.closest('#pm-nav') ? 'nav' : 'main';
}, true));
