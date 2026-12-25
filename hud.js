// HUD 動效層（在 renderer.js 之後載入）。
// 原則：畫面與資料由 renderer.js 立刻更新，這裡只補裝飾，不延後、不攔截任何操作。
(() => {
  const root = document.documentElement;
  const MODES = ['full', 'lite', 'off'];
  const MODE_LABEL = { get full() { return I18N.t('motion.full'); }, get lite() { return I18N.t('motion.lite'); }, get off() { return I18N.t('motion.off'); } };

  // ---------- 動效強度（全開／精簡／關閉；存在 userconfig） ----------
  const motionBtn = document.getElementById('btn-motion');
  const motionLabel = document.getElementById('motion-label');
  let motionChosen = false; // 讀設定期間使用者已按過按鈕：以使用者按的為準
  function applyMotion(mode) {
    root.dataset.motion = MODES.includes(mode) ? mode : 'full';
    motionLabel.dataset.i18n = 'motion.' + root.dataset.motion; // 語言切換與重新套用語言時，標籤才不會跳回「全開」
    motionLabel.textContent = MODE_LABEL[root.dataset.motion];
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    motionBtn.title = `${I18N.t('header.motion.tip')}: ${MODE_LABEL[root.dataset.motion]} (${I18N.t('header.motion.hint')})` +
      (reduced ? ("\n" + I18N.t('com.004')) : '');
    try { localStorage.setItem('hudMotion', root.dataset.motion); } catch { /* 只是啟動時的快取 */ }
    root.dispatchEvent(new Event('hud-motion'));
  }
  // 設定要等主程式回覆，先用上次的快取值（避免選了「關閉」的人開機還看到動畫）
  let cachedMotion = 'full';
  try { cachedMotion = localStorage.getItem('hudMotion') || 'full'; } catch { /* 讀不到就用全開 */ }
  applyMotion(cachedMotion);
  document.addEventListener('langchange', () => applyMotion(root.dataset.motion));
  // 合成樹右欄（寵物一覽）收合
  const workspace = document.querySelector('#view-fusion .fusion-workspace');
  const sidePanel = workspace.querySelector(':scope > .materials-panel');
  const sideBtn = document.createElement('button');
  sideBtn.className = 'hud-side-toggle';
  workspace.insertBefore(sideBtn, sidePanel);
  const prefs = { sideClosed: false, minimap: true, card: true };
  let prefsChosen = false; // 讀設定期間使用者已改過：以使用者改的為準
  // 畫布大小改變時，樹跟著畫布中央移動
  function keepCentered(change) {
    const w = treeViewport.clientWidth, h = treeViewport.clientHeight;
    // 記下畫面中央是樹的哪一點（四周留白後一律用捲動軸，見 renderer.js treeCanvasPad）
    const { ox, oy } = treeCanvasOffsets();
    const px = (w / 2 + treeViewport.scrollLeft - ox) / canvasZoom + treeBounds.x;
    const py = (h / 2 + treeViewport.scrollTop - oy - treeTopInset()) / canvasZoom + treeBounds.y;
    change();
    if (!w || !treeViewport.clientWidth || (treeViewport.clientWidth === w && treeViewport.clientHeight === h) || canvasIsSubWin) return; // 頁面沒顯示：不用調整畫面
    placeTreePoint(px, py, treeViewport.clientWidth / 2, treeViewport.clientHeight / 2);
  }
  function applySide(closed) {
    prefs.sideClosed = closed;
    keepCentered(() => workspace.classList.toggle('hud-side-closed', closed));
    sideBtn.innerHTML = `<i class="bi bi-chevron-${closed ? 'left' : 'right'}"></i>`;
    sideBtn.title = closed ? I18N.t('com.005') : I18N.t('com.006');
    sideBtn.setAttribute('aria-label', sideBtn.title);
    sideBtn.setAttribute('aria-expanded', String(!closed));
  }
  applySide(false);

  const prefsLoaded = window.nativeApi.invoke('store-get', 'uiPrefs')
    .then(p => {
      if (!p) return;
      if (!motionChosen) applyMotion(p.motion);
      if (prefsChosen) return;
      prefs.minimap = p.minimap !== false;
      prefs.card = p.card !== false;
      syncCorner();
      applySide(p.sideClosed === true);
    })
    .catch(() => {});
  const savePrefs = () => prefsLoaded
    .then(() => window.nativeApi.invoke('store-set', 'uiPrefs', { motion: root.dataset.motion, ...prefs }))
    .catch(() => {});
  motionBtn.addEventListener('click', () => {
    motionChosen = true;
    applyMotion(MODES[(MODES.indexOf(root.dataset.motion) + 1) % MODES.length]);
    savePrefs();
  });
  sideBtn.addEventListener('click', () => {
    prefsChosen = true;
    applySide(!prefs.sideClosed);
    savePrefs();
  });

  // ---------- 滑動指示塊（導覽列、種族分頁） ----------
  const inks = [];
  function addInk(container, itemSel) {
    if (!container) return;
    const ink = document.createElement('i');
    ink.className = 'hud-ink';
    ink.setAttribute('aria-hidden', 'true');
    container.classList.add('hud-ink-host');
    container.appendChild(ink);
    inks.push({ container, ink, itemSel });
  }
  function placeInks() {
    inks.forEach(({ container, ink, itemSel }) => {
      const active = container.querySelector(`${itemSel}.active`);
      if (!active || !active.offsetWidth) return; // 頁面沒顯示：保留原位
      ink.style.width = `${active.offsetWidth}px`;
      ink.style.height = `${active.offsetHeight}px`;
      ink.style.translate = `${active.offsetLeft}px ${active.offsetTop}px`;
    });
  }
  const queueInks = () => requestAnimationFrame(placeInks);
  addInk(document.querySelector('.tab-navigation'), '.nav-btn');
  addInk(document.querySelector('#view-monsters .race-filter-bar'), '.race-tab');
  queueInks();
  document.fonts.ready.then(queueInks);
  window.addEventListener('resize', queueInks);

  // ---------- 掃描描繪：亮線掃到哪裡，內容就畫到哪裡 ----------
  // dir：ltr 左→右、rtl 右→左、ttb 上→下。只用 clip-path，不改版面尺寸（定位與量測不受影響）
  const SCAN_PARTS = [
    '.monster-card', '.race-tab', '.view-header', '.detail-header-row', '.fusion-top-bar', '.fusion-tabs-bar', '.materials-panel',
    '.material-item-row', '.pm-step', '.pm-mat-row', '.gp-row', '.gp-book-row', '.gp-cost-row', '.tree-node-circle',
    '.map-mob-row', '.map-npc-card', '.map-index-row', '.map-index-link', '.detail-pill', '.embedded-detail-content img',
    '.detail-modal-body img', '.stat-kv', '.stat-col-title', 'h3', 'h4', 'tr'
  ].join(',');
  const SCAN_MS = { ltr: 620, rtl: 620, ttb: 760, radial: 850 };
  const scans = new Map(); // 被掃描的元素 → { anims, host }
  const scanEnabled = () => root.dataset.motion === 'full' && !matchMedia('(prefers-reduced-motion: reduce)').matches;

  function stopScan(el) {
    const s = scans.get(el);
    if (!s) return;
    scans.delete(el);
    s.anims.forEach(a => a.cancel());
    if (s.host) s.host.remove();
  }
  const stopAllScans = () => [...scans.keys()].forEach(stopScan);

  function scanReveal(el, dir, delay = 0) {
    if (!el || !scanEnabled()) return;
    stopScan(el);
    if (delay) { // 等彈窗展開完成才開始掃（期間內容先不顯示）
      const hidden = { clipPath: 'inset(0 0 100% 0)' };
      const hold = el.animate([hidden, hidden], { duration: delay });
      scans.set(el, { anims: [hold] });
      hold.onfinish = () => { scans.delete(el); scanReveal(el, dir); };
      return;
    }
    const r = el.getBoundingClientRect();
    const left = Math.max(r.left, 0), right = Math.min(r.right, innerWidth);
    const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, innerHeight);
    const w = right - left, h = bottom - top;
    if (w < 4 || h < 4) return; // 沒顯示在畫面上
    const duration = SCAN_MS[dir];
    const timing = { duration, easing: 'linear' };

    // 內容：跟著掃描線顯示（只掃看得到的範圍）
    const inset = (t, rt, b, l) => `inset(${t}px ${rt}px ${b}px ${l}px)`;
    const frames = dir === 'ltr' ? [inset(0, r.right - left, 0, 0), inset(0, r.right - right, 0, 0)]
      : dir === 'rtl' ? [inset(0, 0, 0, right - r.left), inset(0, 0, 0, left - r.left)]
      : [inset(0, 0, r.bottom - top, 0), inset(0, 0, r.bottom - bottom, 0)];
    const anims = [el.animate(frames.map(clipPath => ({ clipPath })), timing)];

    // 掃描線與拖在後面的網格光帶
    const host = document.createElement('div');
    host.className = `hud-scanner hud-scanner-${dir}`;
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, { left: `${left}px`, top: `${top}px`, width: `${w}px`, height: `${h}px` });
    const beam = document.createElement('i');
    host.appendChild(beam);
    document.body.appendChild(host);
    // 用 left／top 移動（不用 translate）：translate 走合成器，會跑到裁切前面
    const move = dir === 'ltr' ? [{ left: '0px' }, { left: `${w}px` }]
      : dir === 'rtl' ? [{ left: `${w}px` }, { left: '0px' }]
      : [{ top: '0px' }, { top: `${h}px` }];
    anims.push(beam.animate(move, timing));

    flashParts(el, { left, right, top, bottom }, duration, anims,
      (p) => dir === 'ltr' ? (p.left - left) / w : dir === 'rtl' ? (right - p.right) / w : (p.top - top) / h);
    keepScan(el, anims, host);
  }

  // 描繪：掃描線經過時，卡片與資料列閃出青色外框。at(rect) 回傳 0～1＝掃到它的時間點
  function flashParts(el, box, duration, anims, at) {
    let count = 0;
    const parts = el.querySelectorAll(SCAN_PARTS);
    let seenRow = null, seenOff = false;
    for (let i = 0; i < parts.length && i < 600 && count < 90; i++) {
      const row = parts[i].closest('.track-row, .pm-step, .pm-row, .track-item, .track-line');
      if (row) {
        if (row !== seenRow) { seenRow = row; const r = row.getBoundingClientRect(); seenOff = r.bottom < box.top || r.top > box.bottom; }
        if (seenOff) continue;
      }
      const p = parts[i].getBoundingClientRect();
      if (!p.width || p.right < box.left || p.left > box.right || p.bottom < box.top || p.top > box.bottom) continue;
      count++;
      anims.push(parts[i].animate([
        { outline: '1px solid rgba(103, 232, 249, 1)', outlineOffset: '1px', filter: 'brightness(2.2) saturate(0.2) drop-shadow(0 0 6px #22d3ee)' },
        { outline: '1px solid rgba(103, 232, 249, 0.8)', outlineOffset: '1px', filter: 'brightness(1.5) saturate(0.7) drop-shadow(0 0 3px #22d3ee)', offset: 0.45 },
        { outline: '1px solid rgba(103, 232, 249, 0)', outlineOffset: '1px', filter: 'brightness(1) saturate(1)' }
      ], { duration: 520, delay: Math.max(0, Math.min(1, at(p))) * duration }));
    }
  }
  function keepScan(el, anims, host) {
    const s = { anims, host };
    scans.set(el, s);
    anims[0].onfinish = () => { if (scans.get(el) === s) { scans.delete(el); host.remove(); } };
  }

  // 由內向外：以點擊位置為圓心，整個程式畫面像雷達一樣掃開
  function scanRadial(x, y) {
    if (!scanEnabled()) return;
    stopAllScans();
    const el = document.querySelector('.app-container');
    const r = el.getBoundingClientRect();
    const radius = Math.ceil(Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))); // 到最遠的角落
    const duration = SCAN_MS.radial;
    const timing = { duration, easing: 'linear' };
    const circle = (size) => ({ clipPath: `circle(${size}px at ${x - r.left}px ${y - r.top}px)` });
    const anims = [el.animate([circle(0), circle(radius)], timing)];

    const host = document.createElement('div');
    host.className = 'hud-scanner hud-scanner-radial';
    host.setAttribute('aria-hidden', 'true');
    const ring = document.createElement('i');
    host.appendChild(ring);
    document.body.appendChild(host);
    const box = (size) => ({ left: `${x - size}px`, top: `${y - size}px`, width: `${size * 2}px`, height: `${size * 2}px` });
    anims.push(ring.animate([box(0), box(radius)], timing));

    flashParts(el, { left: 0, right: innerWidth, top: 0, bottom: innerHeight }, duration, anims,
      (p) => Math.hypot(p.left + p.width / 2 - x, p.top + p.height / 2 - y) / radius);
    keepScan(el, anims, host);
  }

  // ---------- 切換：五大功能、圖鑑與地圖換頁、返回清單 ----------
  const navButtons = [...document.querySelectorAll('.nav-btn')];
  const PAGERS = { 'monsters-pagination': 'monsters-list-container', 'maps-pagination': 'maps-list-container' };
  const byId = (id) => document.getElementById(id);
  const indexOfActive = (list) => list.findIndex(b => b.classList.contains('active'));

  // 掃描方向和切換方向相反：往右邊的功能／下一頁 → 由右向左掃
  const sideways = (forward) => forward ? 'rtl' : 'ltr';
  let quietNav = false; // 程式自己跳頁、另有專屬掃描時，不做功能切換掃描

  function planScan(t) {
    const nav = t.closest('.nav-btn');
    if (nav) {
      const from = indexOfActive(navButtons), to = navButtons.indexOf(nav);
      if (from === to || quietNav) return null;
      return () => { stopAllScans(); scanReveal(document.querySelector('.tab-view.active'), sideways(to > from)); };
    }
    const page = t.closest('.page-btn:not(.disabled)');
    if (page) { // 換頁後按鈕會重建，所以要在換頁前判斷位置
      const pager = page.parentElement;
      const listId = pager && PAGERS[pager.id];
      if (!listId) return null;
      const buttons = [...pager.querySelectorAll('.page-btn')];
      const dir = sideways(buttons.indexOf(page) >= buttons.length / 2);
      return () => scanReveal(byId(listId), dir);
    }
    const tab = t.closest('.race-tab, .stat-tab-btn');
    if (tab) { // 種族分頁、寵物詳情的「預計屬性」類型
      const list = [...tab.parentElement.children].filter(b => b.tagName === 'BUTTON');
      const from = indexOfActive(list), to = list.indexOf(tab);
      if (from === to) return null;
      const dir = sideways(to > from);
      if (tab.closest('.pc-picker')) return () => scanReveal(document.querySelector('.pc-grid'), dir);
      if (tab.classList.contains('race-tab')) return () => scanReveal(byId('monsters-list-container'), dir);
      const section = tab.parentElement.parentElement;
      return () => scanReveal(section.querySelector(`.stat-panel[data-idx="${tab.dataset.idx}"]`), dir);
    }
    if (t.closest('#btn-detail-back')) return () => scanReveal(byId('monster-grid-container'), sideways(false));
    // 地圖資訊內（清單換頁以外）一律由上往下
    if (t.closest('#map-view-switch button:not(.active)')) return () => scanReveal(byId('maps-list-container'), 'ttb');
    if (t.closest('#btn-map-detail-back')) return () => scanReveal(byId('map-grid-container'), 'ttb');
    const head = t.closest('#maps-list-container .map-index-head');
    if (head) { // 掉落物／NPC 索引：展開時掃描那一列（清單會重畫，用名稱找回）
      const name = head.querySelector('.map-index-name').textContent;
      return () => {
        const row = [...document.querySelectorAll('#maps-list-container .map-index-row.open')]
          .find(r => r.querySelector('.map-index-name').textContent === name);
        scanReveal(row, 'ttb');
      };
    }
    return null;
  }
  // capture 階段先記下方向；下一次畫面更新前（renderer.js 已換完內容、尚未畫出）才開始掃。
  // 不用冒泡階段：有些按鈕（例如「返回列表」）會 stopPropagation
  document.addEventListener('click', (e) => {
    if (!e.target.closest) return;
    const run = planScan(e.target);
    if (run) requestAnimationFrame(run);
    if (e.target.closest('.nav-btn, .race-tab')) queueInks();
  }, true);

  // 直接輸入頁碼換頁：掃描方向同按鈕
  document.addEventListener('change', (e) => {
    if (!e.target.classList || !e.target.classList.contains('page-input')) return;
    const pager = e.target.closest('.pagination-bar');
    const from = Number(e.target.dataset.page), to = pageInputTarget(e.target);
    if (pager && PAGERS[pager.id] && to !== from) requestAnimationFrame(() => scanReveal(byId(PAGERS[pager.id]), sideways(to > from)));
  }, true);

  // ---------- 加入合成樹：從點擊位置由內向外 ----------
  function quietly(fn) {
    quietNav = true;
    try { return fn(); } finally { quietNav = false; }
  }
  const addToTree = addPetToSynthesisTree;
  addPetToSynthesisTree = function (...args) {
    const { x, y } = lastPoint;
    const result = quietly(() => addToTree.apply(this, args));
    scanRadial(x, y);
    return result;
  };

  // ---------- 點物品（掉落物）：跳到掉落物索引，由上往下 ----------
  const openDrop = gotoDropItem;
  gotoDropItem = function (...args) {
    const result = quietly(() => openDrop.apply(this, args));
    stopAllScans();
    scanReveal(byId('view-maps'), 'ttb');
    return result;
  };

  // ---------- 點開寵物／地圖資料：由上往下掃描 ----------
  const openPet = showMonsterDetails;
  showMonsterDetails = function (...args) {
    const result = openPet.apply(this, args);
    scanReveal(byId('monster-detail-embedded'), 'ttb');
    return result;
  };
  const openMap = showMapDetails;
  showMapDetails = function (...args) {
    const result = openMap.apply(this, args);
    scanReveal(byId('map-detail-embedded'), 'ttb');
    return result;
  };
  let modalWasOpen = false;
  const drawDetailModal = renderDetailModal;
  renderDetailModal = function (...args) {
    const result = drawDetailModal.apply(this, args);
    scanReveal(byId('detail-modal-body'), 'ttb', modalWasOpen ? 0 : 420);
    modalWasOpen = true;
    return result;
  };
  new MutationObserver(() => {
    if (byId('detail-modal-overlay').classList.contains('hidden')) { modalWasOpen = false; stopScan(byId('detail-modal-body')); }
  }).observe(byId('detail-modal-overlay'), { attributes: true, attributeFilter: ['class'] });

  // ---------- 彈窗從點擊的位置飛出 ----------
  let lastPoint = { x: innerWidth / 2, y: innerHeight / 2 }; // 最後一次點擊位置（由內向外掃描的圓心）
  document.addEventListener('pointerdown', (e) => {
    lastPoint = { x: e.clientX, y: e.clientY };
    root.style.setProperty('--hud-dx', `${Math.round((e.clientX - innerWidth / 2) * 0.35)}px`);
    root.style.setProperty('--hud-dy', `${Math.round((e.clientY - innerHeight / 2) * 0.35)}px`);
  }, true);

  // ---------- 合成樹頁籤：切換時標示目前頁籤 ----------
  let shownTabId = null;
  const drawSynthesisTabs = renderSynthesisTabs;
  renderSynthesisTabs = function (...args) {
    const result = drawSynthesisTabs.apply(this, args);
    if (activeTabId !== shownTabId) {
      shownTabId = activeTabId;
      const el = document.querySelector('#view-fusion .tree-tab.active');
      if (el) el.classList.add('hud-tab-in');
    }
    return result;
  };

  // ---------- 合成樹：展開分裂、收合吸回、滑移、換公式翻牌、開樹逐層浮現 ----------
  // 做法：重畫前記下舊節點與鏡頭，renderer.js 畫完後比對節點路徑，只對看得到的節點補動畫。
  // 動畫只用 translate／scale／rotate（節點本身的 transform 不動）；殘影放在另一個圖層，不會被定位功能抓到
  const TREE_MAX_ANIM = 300;   // 一次最多動畫的節點數，超過就直接到位
  const TREE_MAX_NODES = 3000; // 超大型合成樹：完全不做
  const FLOW_MAX_NODES = 150;  // 連線能量流動的上限
  const EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const viewOf = () => ({
    z: canvasZoom, bx: treeBounds.x, by: treeBounds.y, ox: treeOffset.x, oy: treeOffset.y + treeTopInset(),
    sl: treeViewport.scrollLeft, st: treeViewport.scrollTop, w: treeViewport.clientWidth, h: treeViewport.clientHeight
  });
  const toView = (v, p) => ({ x: v.ox + v.z * (p.x - v.bx) - v.sl, y: v.oy + v.z * (p.y - v.by) - v.st });
  const inView = (v, p) => { const q = toView(v, p); return q.x > -120 && q.x < v.w + 120 && q.y > -120 && q.y < v.h + 120; };
  const posOf = (el) => ({ x: parseFloat(el.style.left), y: parseFloat(el.style.top) });
  const labelOf = (el) => { const l = el.querySelector('.tree-node-label'); return l ? l.textContent : ''; };
  const isDone = (el) => !!el.querySelector('.tree-node-circle.done-pet');
  const depthOf = (path) => path.split('-').length - 1;
  const parentOf = (path) => path.slice(0, path.lastIndexOf('-'));
  const inCanvas = (isSub, fn) => isSub ? inSubWinCanvas(fn) : fn();
  const nodesByPath = () => {
    const map = new Map();
    for (const el of treeNodesContainer.children) if (el.dataset.path) map.set(el.dataset.path, el);
    return map;
  };
  function fxLayer() {
    let layer = treeContent.querySelector(':scope > .hud-fx');
    if (!layer) {
      layer = document.createElement('div');
      layer.className = 'hud-fx';
      layer.setAttribute('aria-hidden', 'true');
      treeContent.appendChild(layer);
    }
    return layer;
  }
  const shift = (dx, dy) => `${dx}px ${dy}px`;

  // 合成樹節點與連線的動畫以兩倍速播放（時間與延遲一起減半）
  const TREE_SPEED = 2;
  function quick(el, frames, options) {
    const anim = el.animate(frames, options);
    anim.playbackRate = TREE_SPEED;
    return anim;
  }

  // 連線：新的由父節點往下描出來，位置有變的淡入
  function drawLine(path, delay) {
    const len = Math.ceil(path.getTotalLength());
    quick(path, [
      { strokeDasharray: `${len} ${len}`, strokeDashoffset: len, stroke: '#a5f3fc' },
      { strokeDasharray: `${len} ${len}`, strokeDashoffset: 0, stroke: '#22d3ee' }
    ], { duration: 420, delay, easing: 'ease-out', fill: 'backwards' });
  }
  const fadeIn = (el, delay) => quick(el, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay, fill: 'backwards' });

  // 常駐的能量流動（疊一層虛線；節點太多時不加）
  function addFlow() {
    if (root.dataset.motion !== 'full' || currentTreeNodes.length > FLOW_MAX_NODES) return;
    [...treeSvgLayer.querySelectorAll('path[data-path]')].forEach(path => {
      const flow = document.createElementNS(SVG_NS, 'path');
      flow.setAttribute('d', path.getAttribute('d'));
      flow.setAttribute('class', 'hud-flow');
      flow.dataset.flow = path.dataset.path;
      treeSvgLayer.appendChild(flow);
    });
  }

  // 勾選完成：綠色波紋與粒子
  function burst(layer, p) {
    const make = (cls) => {
      const el = document.createElement('i');
      el.className = cls;
      Object.assign(el.style, { left: `${p.x}px`, top: `${p.y}px` });
      layer.appendChild(el);
      return el;
    };
    const ring = make('hud-ring done');
    ring.animate([{ scale: '0.4', opacity: 1 }, { scale: '2.6', opacity: 0 }], { duration: 620, easing: EASE }).onfinish = () => ring.remove();
    for (let i = 0; i < 12; i++) {
      const dot = make('hud-dot');
      const a = (Math.PI * 2 * i) / 12, r = 46 + (i % 3) * 14;
      dot.animate([{ translate: '0px 0px', opacity: 1, scale: '1' }, { translate: shift(Math.cos(a) * r, Math.sin(a) * r), opacity: 0, scale: '0.3' }],
        { duration: 650, easing: EASE }).onfinish = () => dot.remove();
    }
  }

  // 開新樹／切頁籤：一層一層從上方浮現
  function enterTree(v) {
    const nodes = [...nodesByPath().entries()].filter(([, el]) => inView(v, posOf(el)));
    if (nodes.length > TREE_MAX_ANIM) return;
    const step = Math.min(90, 600 / (1 + Math.max(0, ...nodes.map(([path]) => depthOf(path)))));
    nodes.forEach(([path, el]) => quick(el, [
      { translate: '0px -36px', scale: '0.3', opacity: 0, filter: 'brightness(3)' },
      { translate: '0px 0px', scale: '1', opacity: 1, filter: 'brightness(1)' }
    ], { duration: 420, delay: depthOf(path) * step, easing: EASE, fill: 'backwards' }));
    treeSvgLayer.querySelectorAll('path[data-path]').forEach(path => drawLine(path, depthOf(path.dataset.path) * step + 160));
    treeSvgLayer.querySelectorAll('rect').forEach(rect => fadeIn(rect, 480));
    treeSvgLayer.querySelectorAll('.hud-flow').forEach(flow => fadeIn(flow, 760));
  }

  // 同一棵樹重畫：和舊畫面比對
  function diffTree(before, v) {
    const now = nodesByPath();
    const layer = fxLayer();
    const old = before.nodes;
    const survivor = (path) => { // 往上找到新舊畫面都存在的祖先
      let p = path;
      while (p.includes('-')) { p = parentOf(p); if (old.has(p) && now.has(p)) return p; }
      return null;
    };
    const jobs = [];
    const grown = new Set(); // 這次新長出子節點的父節點
    const moved = new Set();
    let removed = 0;

    now.forEach((el, path) => {
      const p = posOf(el);
      const was = old.get(path);
      if (was) {
        const from = toView(before.view, posOf(was)), to = toView(v, p);
        const dx = (from.x - to.x) / v.z, dy = (from.y - to.y) / v.z;
        const slid = Math.abs(dx) > 1 || Math.abs(dy) > 1;
        if (slid) moved.add(path);
        if (!inView(v, p) && !inView(before.view, posOf(was))) return;
        const changed = labelOf(was) !== labelOf(el);
        const finished = isDone(el) && !isDone(was);
        if (slid || changed || finished) jobs.push(() => {
          if (slid) quick(el, [{ translate: shift(dx, dy) }, { translate: '0px 0px' }], { duration: 400, easing: EASE });
          if (changed) quick(el, [{ rotate: 'y 90deg', filter: 'brightness(3)' }, { rotate: 'y 0deg', filter: 'brightness(1)' }], { duration: 460, easing: EASE });
          if (finished) burst(layer, p);
        });
        return;
      }
      const anchor = survivor(path);
      if (!anchor) return;
      grown.add(parentOf(path));
      if (!inView(v, p)) return;
      const a = posOf(now.get(anchor));
      const delay = (depthOf(path) - depthOf(anchor) - 1) * 80;
      jobs.push(() => quick(el, [
        { translate: shift(a.x - p.x, a.y - p.y), scale: '0.15', opacity: 0, filter: 'brightness(3.5)' },
        { translate: '0px 0px', scale: '1', opacity: 1, filter: 'brightness(1)' }
      ], { duration: 460, delay, easing: EASE, fill: 'backwards' }));
    });

    old.forEach((was, path) => {
      if (now.has(path)) return;
      const anchor = survivor(path);
      if (!anchor || !inView(before.view, posOf(was))) return;
      removed++;
      // 舊節點換算到新畫面的座標，做成殘影吸回父節點
      const at = toView(before.view, posOf(was));
      const start = { x: v.bx + (at.x + v.sl - v.ox) / v.z, y: v.by + (at.y + v.st - v.oy) / v.z };
      const end = posOf(now.get(anchor));
      jobs.push(() => {
        const ghost = document.createElement('div');
        ghost.className = 'hud-ghost';
        Object.assign(ghost.style, { left: `${start.x}px`, top: `${start.y}px` });
        was.querySelectorAll(':scope > .tree-node-circle, :scope > .tree-node-label').forEach(part => ghost.appendChild(part));
        layer.appendChild(ghost);
        quick(ghost, [
          { translate: '0px 0px', scale: '1', opacity: 1 },
          { translate: shift(end.x - start.x, end.y - start.y), scale: '0.1', opacity: 0, filter: 'brightness(3)' }
        ], { duration: 340, easing: 'cubic-bezier(0.5, 0, 0.9, 0.4)', fill: 'forwards' }).onfinish = () => ghost.remove();
      });
    });

    if (!jobs.length || jobs.length > TREE_MAX_ANIM) return;
    jobs.forEach(run => run());
    if (!grown.size && !removed && !moved.size) return;
    treeSvgLayer.querySelectorAll('path[data-path]').forEach(path => {
      const key = path.dataset.path;
      if (grown.has(key)) drawLine(path, 140);
      else if (moved.has(key)) fadeIn(path, 220);
    });
    treeSvgLayer.querySelectorAll('rect').forEach(rect => fadeIn(rect, 260));
    treeSvgLayer.querySelectorAll('.hud-flow').forEach(flow => fadeIn(flow, 480));
  }

  // 點頭像展開／收合：被點的寵物留在畫面原位
  let stayPut = null;
  document.addEventListener('click', (e) => {
    const circle = e.target.closest && e.target.closest('.tree-node-circle');
    const node = circle && circle.closest('.tree-node-element');
    if (!node || !node.dataset.path) return;
    const isSub = !!node.closest('#sub-window');
    stayPut = inCanvas(isSub, () => ({ isSub, path: node.dataset.path, tabId: canvasTabId(), at: toView(viewOf(), posOf(node)) }));
    setTimeout(() => { stayPut = null; }, 0);
  }, true);

  const pendingTree = new Map(); // isSub → 重畫前的狀態（同一輪重畫多次只記第一次）
  const drawTree = renderTreeCanvas;
  renderTreeCanvas = function (...args) {
    const isSub = canvasIsSubWin;
    const tabId = canvasTabId();
    const animate = scanEnabled() || (root.dataset.motion === 'lite' && !matchMedia('(prefers-reduced-motion: reduce)').matches);
    let before = null;
    if (animate && !pendingTree.has(isSub) && treeNodesContainer.children.length <= TREE_MAX_NODES) {
      before = {
        tabId: treeNodesContainer.dataset.hudTab,
        nodes: nodesByPath(),
        view: viewOf()
      };
    }
    fxLayer().textContent = ''; // 上一次的殘影直接清掉
    const result = drawTree.apply(this, args);
    treeNodesContainer.dataset.hudTab = String(tabId);

    if (stayPut && stayPut.isSub === isSub && stayPut.tabId === tabId) {
      const node = currentTreeNodes.find(n => n.nodePath === stayPut.path);
      if (node && treeViewport.clientWidth) placeTreePoint(node.x, node.y, stayPut.at.x, stayPut.at.y);
    }
    if (!currentTreeNodes.length) return result;
    addFlow();
    if (!before) return result;

    pendingTree.set(isSub, before);
    // 等這一輪的鏡頭調整（重置視角、還原視窗位置）做完、畫面還沒畫出來時才開始動畫
    requestAnimationFrame(() => inCanvas(isSub, () => {
      const snapshot = pendingTree.get(isSub);
      pendingTree.delete(isSub);
      const v = viewOf();
      if (!snapshot || !v.w || treeNodesContainer.children.length > TREE_MAX_NODES) return;
      if (snapshot.tabId !== treeNodesContainer.dataset.hudTab || !snapshot.nodes.size) {
        if (root.dataset.motion === 'full') enterTree(v);
        else fadeIn(treeNodesContainer, 0);
      } else if (root.dataset.motion === 'full' && snapshot.view.w) diffTree(snapshot, v);
    }));
    return result;
  };

  // 滑過寵物：亮出它到頂端的路線
  let litCanvas = null;
  function clearRoute() {
    if (!litCanvas) return;
    litCanvas.querySelectorAll('.hud-lit').forEach(el => el.classList.remove('hud-lit'));
    litCanvas = null;
  }
  document.addEventListener('mouseover', (e) => {
    const node = e.target.closest && e.target.closest('.tree-node-element');
    if (!node || !node.dataset.path || root.dataset.motion === 'off') { clearRoute(); return; }
    const content = node.closest('.tree-content');
    if (!content) return;
    if (litCanvas === content && node.classList.contains('hud-lit')) return;
    clearRoute();
    litCanvas = content;
    const chain = new Set([node.dataset.path]);
    for (let p = node.dataset.path; p.includes('-');) { p = parentOf(p); chain.add(p); }
    content.querySelectorAll('.tree-node-element').forEach(el => { if (chain.has(el.dataset.path)) el.classList.add('hud-lit'); });
    chain.delete(node.dataset.path);
    content.querySelectorAll('path[data-path]').forEach(path => { if (chain.has(path.dataset.path)) path.classList.add('hud-lit'); });
  });

  // 定位寵物：鏡頭滑過去＋雷達波紋（拖曳仍即時，不受影響）
  const focusLocate = focusTreeLocate;
  focusTreeLocate = function (...args) {
    const before = scanEnabled() && treeViewport.clientWidth ? viewOf() : null;
    const result = focusLocate.apply(this, args);
    if (!before) return result;
    const el = treeNodesContainer.querySelector('.tree-node-element.locate');
    if (!el) return result;
    const p = posOf(el);
    const from = toView(before, p), to = toView(viewOf(), p);
    const dx = from.x - to.x, dy = from.y - to.y;
    if (Math.abs(dx) > 1 || Math.abs(dy) > 1) {
      treeContent.animate([{ translate: shift(dx, dy) }, { translate: '0px 0px' }], { duration: 520, easing: EASE });
    }
    const layer = fxLayer();
    layer.querySelectorAll('.hud-ring.find').forEach(r => r.remove());
    for (let i = 0; i < 3; i++) {
      const ring = document.createElement('i');
      ring.className = 'hud-ring find';
      Object.assign(ring.style, { left: `${p.x}px`, top: `${p.y}px` });
      layer.appendChild(ring);
      ring.animate([{ scale: '0.5', opacity: 1 }, { scale: '4', opacity: 0 }], { duration: 900, delay: 420 + i * 220, easing: 'ease-out', fill: 'both' })
        .onfinish = () => ring.remove();
    }
    return result;
  };

  // ---------- 標題解碼：亂碼由左而右定成原字（只用在固定標題，不碰資料） ----------
  const titles = [...document.querySelectorAll('.glow-text, .tab-view h2')];
  const decoding = new Map(); // 文字節點 → 原文
  const pick = (set) => set[Math.floor(Math.random() * set.length)];
  function decode(el, duration = 480) {
    if (!el || !scanEnabled()) return;
    [...el.childNodes].filter(n => n.nodeType === 3 && n.nodeValue.trim()).forEach(node => {
      if (decoding.has(node)) return;
      const text = node.nodeValue;
      decoding.set(node, text);
      const start = performance.now();
      const step = (now) => {
        const done = Math.floor((Math.min(1, (now - start) / duration)) * text.length);
        node.nodeValue = [...text].map((ch, i) => i < done || !ch.trim() ? ch
          : ch.charCodeAt(0) > 255 ? pick('▓▒░■□◆◇') : pick('01<>/\\#%&=+*ABCDEF')).join('');
        if (done < text.length) requestAnimationFrame(step);
        else { node.nodeValue = text; decoding.delete(node); }
      };
      requestAnimationFrame(step);
    });
  }
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('.nav-btn:not(.active)')) {
      requestAnimationFrame(() => titles.filter(t => t.closest('.tab-view.active')).forEach(t => decode(t)));
    }
  }, true);

  // ---------- 聚光燈跟隨滑鼠、圖鑑卡片 3D 傾斜 ----------
  const SPOT = '.monster-card, .materials-panel, .map-index-row';
  let spotEl = null, spotFrame = 0, spotEvent = null;
  function leaveSpot() {
    if (!spotEl) return;
    spotEl.classList.remove('hud-spot');
    spotEl.style.transform = '';
    spotEl = null;
  }
  function moveSpot() {
    spotFrame = 0;
    const el = scanEnabled() && spotEvent.target.closest ? spotEvent.target.closest(SPOT) : null;
    if (el !== spotEl) leaveSpot();
    if (!el) return;
    spotEl = el;
    const r = el.getBoundingClientRect();
    const x = spotEvent.clientX - r.left, y = spotEvent.clientY - r.top;
    el.classList.add('hud-spot');
    el.style.setProperty('--mx', `${x}px`);
    el.style.setProperty('--my', `${y}px`);
    if (el.classList.contains('monster-card')) {
      el.style.transform = `perspective(520px) translateY(-3px) rotateX(${((0.5 - y / r.height) * 16).toFixed(2)}deg) rotateY(${((x / r.width - 0.5) * 16).toFixed(2)}deg)`;
    }
  }
  document.addEventListener('pointermove', (e) => {
    spotEvent = e;
    if (!spotFrame) spotFrame = requestAnimationFrame(moveSpot);
  }, { passive: true });
  document.addEventListener('pointerleave', leaveSpot);

  // ---------- 背景星點連線（畫在所有內容後面；最小化或非「全開」時停止） ----------
  const stars = document.createElement('canvas');
  stars.id = 'hud-stars';
  stars.setAttribute('aria-hidden', 'true');
  document.body.appendChild(stars);
  const pen = stars.getContext('2d');
  const LINK = 130;
  let dots = [], starFrame = 0, lastDraw = 0, mouse = { x: -999, y: -999 };
  function sizeStars() {
    stars.width = innerWidth;
    stars.height = innerHeight;
    const count = Math.min(90, Math.round(innerWidth * innerHeight / 18000));
    dots = Array.from({ length: count }, () => ({
      x: Math.random() * innerWidth, y: Math.random() * innerHeight,
      vx: (Math.random() - 0.5) * 0.7, vy: (Math.random() - 0.5) * 0.7
    }));
  }
  function drawStars(now) {
    starFrame = requestAnimationFrame(drawStars);
    if (now - lastDraw < 33) return; // 每秒約 30 張就夠
    lastDraw = now;
    pen.clearRect(0, 0, stars.width, stars.height);
    dots.forEach((d, i) => {
      d.x = (d.x + d.vx + stars.width) % stars.width;
      d.y = (d.y + d.vy + stars.height) % stars.height;
      for (let j = i + 1; j <= dots.length; j++) { // 最後一個「點」是滑鼠
        const o = j < dots.length ? dots[j] : mouse;
        const dist = Math.hypot(d.x - o.x, d.y - o.y);
        if (dist > LINK) continue;
        pen.strokeStyle = `rgba(${j < dots.length ? '34, 211, 238' : '167, 139, 250'}, ${(1 - dist / LINK) * (j < dots.length ? 0.28 : 0.7)})`;
        pen.beginPath();
        pen.moveTo(d.x, d.y);
        pen.lineTo(o.x, o.y);
        pen.stroke();
      }
      pen.fillStyle = 'rgba(165, 243, 252, 0.7)';
      pen.fillRect(d.x - 1, d.y - 1, 2, 2);
    });
  }
  function runStars() {
    const on = false; // 網頁版聖誕節：背景改由 snow.js 畫
    stars.hidden = !scanEnabled();
    if (on && !starFrame) starFrame = requestAnimationFrame(drawStars);
    if (!on && starFrame) { cancelAnimationFrame(starFrame); starFrame = 0; }
  }
  sizeStars();
  runStars();
  window.addEventListener('resize', sizeStars);
  document.addEventListener('visibilitychange', runStars);
  root.addEventListener('hud-motion', runStars);
  document.addEventListener('pointermove', (e) => { mouse = { x: e.clientX, y: e.clientY }; }, { passive: true });

  // ---------- 數字滾動：GP 總成本、合成樹寵物數量有變動時，數字轉一下再定住 ----------
  function rollText(el) {
    if (!scanEnabled()) return;
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const nodes = [];
    for (let n = walker.nextNode(); n; n = walker.nextNode()) if (/\d/.test(n.nodeValue)) nodes.push([n, n.nodeValue]);
    const start = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - start) / 420);
      nodes.forEach(([n, text]) => {
        n.nodeValue = p >= 1 ? text : text.replace(/\d/g, (d, i) => i < Math.floor(p * text.length) ? d : String(Math.floor(Math.random() * 10)));
      });
      if (p < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }
  function watchNumbers(container, items) {
    if (!container) return;
    let seen = new Map();
    new MutationObserver(() => {
      const next = new Map();
      let rolled = 0;
      items(container).forEach(([key, el]) => {
        const text = el.textContent;
        next.set(key, text);
        if (seen.has(key) && seen.get(key) !== text && rolled++ < 40) rollText(el);
      });
      seen = next;
    }).observe(container, { childList: true, subtree: true });
  }
  watchNumbers(byId('gp-total'), (box) => [...box.querySelectorAll('.gp-total-count, .gp-total-sum')].map(el => [el.className, el]));
  watchNumbers(byId('materials-list-container'), (box) => [...box.querySelectorAll('.material-item-row')].map(row => {
    const section = row.closest('.material-section');
    return [`${section ? section.dataset.tabId : ''}|${row.dataset.pet}|${row.classList.contains('done')}`, row.querySelector('.material-item-count')];
  }).filter(([, el]) => el));

  // ---------- 提示：匯入完成、儲存處理中 ----------
  const importTree = importMixTreeData;
  importMixTreeData = function (...args) {
    const result = importTree.apply(this, args);
    showDataSyncToast(I18N.t('open.toast.ok'));
    return result;
  };
  const busy = document.createElement('div');
  busy.className = 'hud-busy';
  busy.textContent = I18N.t('com.007');
  document.body.appendChild(busy);
  const invoke = ipcRenderer.invoke;
  ipcRenderer.invoke = function (channel, ...args) {
    const pending = invoke.call(this, channel, ...args);
    if (channel === 'export-file') {
      busy.classList.add('show');
      const hide = () => busy.classList.remove('show');
      pending.then(hide, hide);
    }
    return pending;
  };

  // ---------- 操作性：專注模式、小地圖、節點資訊卡 ----------
  const onFusion = () => byId('view-fusion').classList.contains('active');

  // 專注模式：只留合成樹畫布
  function setFocus(on) {
    if (on === root.classList.contains('hud-focus') || (on && !onFusion())) return;
    keepCentered(() => root.classList.toggle('hud-focus', on));
    scheduleTipRelayout();
  }
  const exitFocus = document.createElement('button');
  exitFocus.className = 'hud-focus-exit';
  exitFocus.innerHTML = ('<i class="bi bi-fullscreen-exit"></i> ' + I18N.t('com.008') + '' + '');
  exitFocus.addEventListener('click', () => setFocus(false));
  document.body.appendChild(exitFocus);
  new MutationObserver(() => { if (!onFusion()) root.classList.remove('hud-focus'); })
    .observe(byId('view-fusion'), { attributes: true, attributeFilter: ['class'] });

  // 小地圖（主畫布左下角；樹比畫面大才出現）
  const wrapper = byId('tree-canvas-wrapper');
  const mainView = byId('tree-viewport');
  const corner = document.createElement('div');
  corner.className = 'hud-corner';
  corner.innerHTML = `
    <canvas class="hud-minimap" width="200" height="130" hidden aria-label="${I18N.tA('com.009')}"></canvas>
    <div class="hud-corner-buttons">
      <button class="canvas-btn" data-act="focus" title="${I18N.tA('com.010')}"><i class="bi bi-fullscreen"></i>${I18N.t('tip.075')}</button>
      <button class="canvas-btn" data-act="map" title="${I18N.tA('com.011')}"><i class="bi bi-map"></i>${I18N.t('tip.077')}</button>
      <button class="canvas-btn" data-act="card" title="${I18N.tA('com.012')}"><i class="bi bi-card-text"></i>${I18N.t('tip.079')}</button>
    </div>`;
  wrapper.appendChild(corner);
  const map = corner.querySelector('canvas');
  const mapPen = map.getContext('2d');
  const dotsLayer = document.createElement('canvas'); // 節點點陣：樹重畫時才重做
  dotsLayer.width = map.width;
  dotsLayer.height = map.height;
  let mapStale = true, mapFrame = 0, mapScale = null;

  function drawMap() {
    mapFrame = 0;
    if (canvasIsSubWin) return;
    const w = mainView.clientWidth, h = mainView.clientHeight;
    const big = treeBounds.w * canvasZoom > w + 1 || treeBounds.h * canvasZoom > h - treeTopInset() + 1;
    map.hidden = !(prefs.minimap && w && big && currentTreeNodes.length);
    if (map.hidden) return;
    const scale = Math.min(map.width / treeBounds.w, map.height / treeBounds.h);
    const left = (map.width - treeBounds.w * scale) / 2, top = (map.height - treeBounds.h * scale) / 2;
    if (mapStale || !mapScale || mapScale.scale !== scale) {
      mapStale = false;
      const pen = dotsLayer.getContext('2d');
      pen.clearRect(0, 0, map.width, map.height);
      for (const n of currentTreeNodes) {
        pen.fillStyle = n.monster && n.monster.dropable ? '#f87171' : '#67e8f9';
        pen.fillRect(left + (n.x - treeBounds.x) * scale - 1.5, top + (n.y - treeBounds.y) * scale - 1.5, 3, 3);
      }
    }
    mapScale = { scale, left, top };
    mapPen.clearRect(0, 0, map.width, map.height);
    mapPen.drawImage(dotsLayer, 0, 0);
    // 目前畫面看到的範圍
    const x = (mainView.scrollLeft - treeOffset.x) / canvasZoom, y = (mainView.scrollTop - treeOffset.y - treeTopInset()) / canvasZoom;
    mapPen.strokeStyle = '#fbbf24';
    mapPen.lineWidth = 1.5;
    mapPen.strokeRect(left + x * scale, top + y * scale, w / canvasZoom * scale, h / canvasZoom * scale);
  }
  const queueMap = () => { if (!mapFrame) mapFrame = requestAnimationFrame(drawMap); };
  new MutationObserver(() => { mapStale = true; hideCard(); queueMap(); }).observe(byId('tree-nodes-container'), { childList: true });
  new MutationObserver(queueMap).observe(byId('tree-content'), { attributes: true, attributeFilter: ['style'] });
  new ResizeObserver(queueMap).observe(mainView);
  mainView.addEventListener('scroll', queueMap);

  const moveByMap = (e) => {
    if (!mapScale) return;
    const r = map.getBoundingClientRect();
    const x = (e.clientX - r.left) * map.width / r.width, y = (e.clientY - r.top) * map.height / r.height;
    scrollTreeToPoint(treeBounds.x + (x - mapScale.left) / mapScale.scale, treeBounds.y + (y - mapScale.top) / mapScale.scale);
    queueMap();
  };
  map.addEventListener('pointerdown', (e) => { e.preventDefault(); map.setPointerCapture(e.pointerId); moveByMap(e); });
  map.addEventListener('pointermove', (e) => { if (map.hasPointerCapture(e.pointerId)) moveByMap(e); });

  function toggleMap() {
    prefs.minimap = !prefs.minimap;
    prefsChosen = true;
    syncCorner();
    queueMap();
    savePrefs();
  }
  // 左下角開關按鈕的明暗
  function syncCorner() {
    for (const [act, on] of [['map', prefs.minimap], ['card', prefs.card]]) {
      const btn = corner.querySelector(`[data-act="${act}"]`);
      btn.classList.toggle('off', !on);
      btn.setAttribute('aria-pressed', String(on));
    }
  }
  syncCorner();
  corner.querySelector('[data-act="focus"]').addEventListener('click', () => setFocus(!root.classList.contains('hud-focus')));
  corner.querySelector('[data-act="map"]').addEventListener('click', toggleMap);

  // 節點資訊卡：滑鼠停在頭像上約半秒
  const card = document.createElement('div');
  card.className = 'hud-card';
  card.hidden = true;
  document.body.appendChild(card);
  let cardCircle = null, cardTimer = 0, cardHint = '';
  function hideCard() {
    clearTimeout(cardTimer);
    card.hidden = true;
    if (cardCircle && cardHint) cardCircle.title = cardHint; // 還原瀏覽器內建提示
    cardCircle = null;
    cardHint = '';
  }
  // 做寵神器對這個位置的等級需求（只讀取推算結果，不改做寵資料）
  function pmNeedOf(tabId, path) {
    const pm = pmTabOfSynth(tabId);
    if (!pm) return null;
    const view = pmViewOf(pm); // 子合成樹：和上層合成一個群組推算
    return pmComputeLevels(view.calc)[pmJoinPath(view.prefix, path)] || null;
  }
  function needHtml(info) {
    if (info.notComputed) return info.missing ? I18N.t('com.013') : I18N.t('com.014');
    const notes = [];
    if (info.levelUp) notes.push(I18N.t('pm.033', {1: info.actual}));
    else if (info.belowBase) notes.push(I18N.t('com.015', {1: info.rawActual, 2: info.range.base - info.rawActual}));
    else if (info.real !== undefined && info.real !== info.level) notes.push(I18N.t('com.016', {1: info.real}));
    if (info.potion) notes.push(I18N.t('pm.034'));
    if (info.dropTrain) notes.push(I18N.t('pm.035', {1: info.range.base}));
    if (info.overTrain) notes.push(I18N.t('com.017', {1: pmTrainMax}));
    if (info.badFormula) notes.push(I18N.t('com.018'));
    if (info.locked) notes.push(I18N.t('com.019'));
    else if (info.pinned) notes.push(I18N.t('com.020'));
    return `<b class="hud-card-need${info.warn ? ' warn' : ''}">Lv.${info.level}</b>${notes.map(n => `<small>${escapeHtml(n)}</small>`).join('')}`;
  }
  const petChip = (c) => `<span class="hud-card-pet"><img src="${escapeHtml(c.monster ? c.monster.img : NO_IMG)}" alt="" onerror="this.onerror=null;this.src='${NO_IMG}'">${escapeHtml(petDisplayName(c.petName))}</span>`;
  const NO_IMG = 'database/photo/class/dragon.gif';

  function showCard() {
    const nodeEl = cardCircle && cardCircle.isConnected && cardCircle.closest('.tree-node-element');
    if (!nodeEl) return;
    const found = inCanvas(!!nodeEl.closest('#sub-window'), () => {
      const node = currentTreeNodes.find(n => n.nodePath === nodeEl.dataset.path);
      return node && { node, tabId: canvasTabId(), count: currentTreeNodes.filter(n => n.petName === node.petName).length };
    });
    const m = found && found.node.monster;
    if (!m) return;
    const { node, count } = found;
    const need = pmNeedOf(found.tabId, node.nodePath);
    const spawns = [...new Set((m.spawns || []).map(s => s.name).filter(Boolean))];
    const aliases = petAliasText(m.name);
    // 每一列的值都是已跳脫好的 HTML
    const rows = [
      [I18N.t('dex.info.level'), escapeHtml(`Lv.${m.level} ～ ${m.max_level}`)],
      need ? [I18N.t('com.021'), needHtml(need)] : null,
      [I18N.t('dex.info.race'), escapeHtml(raceLabel(m.race_name))],
      [I18N.t('com.022'), m.dropable ? I18N.t('dex.drop.yes').replace('✓ ', '') : I18N.t('com.023')],
      spawns.length ? [I18N.t('dex.sec.spawns'), escapeHtml(spawns.slice(0, 3).join('、') + (spawns.length > 3 ? (" " + I18N.t('com.024', {1: spawns.length})) : ''))] : null,
      node.children && node.children.length === 2 ? [I18N.t('com.025'), `${petChip(node.children[0])}<span class="hud-card-plus">＋</span>${petChip(node.children[1])}${node.formulaCount > 1 ? `<small>${I18N.t('com.026', {1: node.selectedFormulaIndex + 1, 2: node.formulaCount})}</small>` : ''}`] : null,
      [I18N.t('com.027'), I18N.t('com.028', {1: count})]
    ].filter(Boolean);
    card.innerHTML = `
      <div class="hud-card-head"><img src="${m.img}" alt="" onerror="this.style.display='none'">
        <div><b>${escapeHtml(petDisplayName(node.petName))}</b>${aliases ? `<small>${escapeHtml(aliases)}</small>` : ''}</div></div>
      <dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>
      ${cardHint && cardHint !== petDisplayName(node.petName) ? `<p>${escapeHtml(cardHint)}</p>` : ''}`;
    card.hidden = false;
    const r = cardCircle.getBoundingClientRect();
    const w = card.offsetWidth, h = card.offsetHeight;
    const x = r.right + 40 + w < innerWidth ? r.right + 40 : r.left - 40 - w;
    card.style.left = `${Math.max(8, x)}px`;
    card.style.top = `${Math.max(8, Math.min(r.top - 20, innerHeight - h - 8))}px`;
  }
  document.addEventListener('mouseover', (e) => {
    const circle = e.target.closest && e.target.closest('.tree-content .tree-node-element > .tree-node-circle');
    if (!circle || circle === cardCircle || !prefs.card) return;
    // 剛點過、滑鼠沒移動（樹重畫後游標下換了新元素）：不要馬上跳出來蓋住畫面
    if (pressedAt && Math.hypot(e.clientX - pressedAt.x, e.clientY - pressedAt.y) < 6) return;
    pressedAt = null;
    hideCard();
    cardCircle = circle;
    cardHint = circle.title;
    circle.removeAttribute('title'); // 避免和資訊卡疊在一起
    cardTimer = setTimeout(showCard, 450);
  });
  document.addEventListener('mouseout', (e) => { if (cardCircle && cardCircle.contains(e.target) && !cardCircle.contains(e.relatedTarget)) hideCard(); });
  let pressedAt = null;
  document.addEventListener('mousedown', (e) => { pressedAt = { x: e.clientX, y: e.clientY }; }, true);
  for (const type of ['mousedown', 'wheel', 'scroll', 'keydown']) document.addEventListener(type, hideCard, { capture: true, passive: true });

  function toggleCard() {
    prefs.card = !prefs.card;
    prefsChosen = true;
    hideCard();
    syncCorner();
    savePrefs();
  }
  corner.querySelector('[data-act="card"]').addEventListener('click', toggleCard);

  // ---------- 公式完成與取消：星星（打勾）、碎裂（合好一隻）、框光＋煙火（整批合好）、全息失真（取消、復原） ----------
  // 製作追蹤、做寵神器與兩個子樹管理器共用同一套
  const trackMain = byId('track-main');
  // 製作追蹤的兩個畫面：主頁的「現在先做」、子樹追蹤管理器
  const TRACK_MAIN = { rows: byId('track-rows'), head: byId('track-now-head'), panel: byId('track-now'), scroller: byId('track-rows'), cur: () => track.cur };
  const TRACK_NAV = { rows: byId('tw-rows'), head: byId('tw-now-head'), panel: trackNav.body('now'), scroller: trackNav.body('now'), cur: () => trackSub.cur };
  const rand = (a, b) => a + Math.random() * (b - a);
  function overlay(cls, r) {
    const el = document.createElement('div');
    el.className = `track-fx ${cls}`;
    el.setAttribute('aria-hidden', 'true');
    if (r) Object.assign(el.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
    document.body.appendChild(el);
    return el;
  }

  // 打勾：金色星星從按鈕四散，邊轉邊閃
  function starBurst(r) {
    const host = overlay('track-stars', { left: r.left + r.width / 2, top: r.top + r.height / 2, width: 0, height: 0 });
    for (let i = 0; i < 12; i++) {
      const star = document.createElement('i');
      const size = rand(7, 17), a = Math.PI * 2 * (i + rand(-0.3, 0.3)) / 12, d = rand(34, 78), spin = rand(-260, 260);
      Object.assign(star.style, { width: `${size}px`, height: `${size}px`, left: `${-size / 2}px`, top: `${-size / 2}px` });
      host.appendChild(star);
      star.animate([
        { translate: '0px 0px', scale: '0', rotate: '0deg', opacity: 1 },
        { translate: shift(Math.cos(a) * d * 0.8, Math.sin(a) * d * 0.8), scale: '1.15', rotate: `${spin * 0.6}deg`, opacity: 1, offset: 0.4 },
        { scale: '0.5', opacity: 0.5, offset: 0.62 },
        { scale: '1', opacity: 1, offset: 0.74 },
        { translate: shift(Math.cos(a) * d, Math.sin(a) * d + 16), scale: '0', rotate: `${spin}deg`, opacity: 0 }
      ], { duration: rand(650, 900), easing: 'ease-out', fill: 'both' });
    }
    setTimeout(() => host.remove(), 950);
  }

  // 合好一隻：那一列像玻璃一樣裂開、碎片往下掉
  const SHARD_COLS = 8, SHARD_ROWS = 2;
  function shatter(copy, r, cls = '') {
    const old = document.querySelectorAll('.track-shards');
    if (old.length > 2) old[0].remove(); // 連點時最多同時三列
    const host = overlay(`track-shards ${cls}`, r);
    const pt = (c, y) => [ // 隨機錯開的格點，外框的點留在邊上
      r.width * (c + (c % SHARD_COLS ? rand(-0.36, 0.36) : 0)) / SHARD_COLS,
      r.height * (y + (y % SHARD_ROWS ? rand(-0.34, 0.34) : 0)) / SHARD_ROWS];
    const grid = Array.from({ length: SHARD_ROWS + 1 }, (_, y) => Array.from({ length: SHARD_COLS + 1 }, (_, c) => pt(c, y)));
    const hitX = r.width - 40; // 從打勾鈕那邊開始裂
    for (let y = 0; y < SHARD_ROWS; y++) for (let c = 0; c < SHARD_COLS; c++) {
      const [a, b, d, e] = [grid[y][c], grid[y][c + 1], grid[y + 1][c + 1], grid[y + 1][c]];
      (Math.random() < 0.5 ? [[a, b, d], [a, d, e]] : [[a, b, e], [b, d, e]]).forEach(tri => {
        const cx = (tri[0][0] + tri[1][0] + tri[2][0]) / 3, cy = (tri[0][1] + tri[1][1] + tri[2][1]) / 3;
        const shard = document.createElement('div');
        shard.style.clipPath = `polygon(${tri.map(p => `${p[0]}px ${p[1]}px`).join(',')})`;
        shard.style.transformOrigin = `${cx}px ${cy}px`;
        shard.appendChild(copy.cloneNode(true));
        host.appendChild(shard);
        const dx = (cx - hitX) / r.width * 70 + rand(-34, 34), up = rand(6, 30);
        shard.animate([
          { translate: '0px 0px', rotate: '0deg', scale: '1', opacity: 1, filter: 'brightness(2.4)' },
          { translate: shift((cx - r.width / 2) * 0.012, (cy - r.height / 2) * 0.06), rotate: `${rand(-2, 2)}deg`, opacity: 1, filter: 'brightness(1.5)', offset: 0.16, easing: 'ease-out' },
          { translate: shift(dx * 0.5, -up), rotate: `${rand(-18, 18)}deg`, opacity: 1, filter: 'brightness(1.2)', offset: 0.42, easing: 'ease-in' },
          { translate: shift(dx, rand(110, 210)), rotate: `${rand(-95, 95)}deg`, scale: '0.7', opacity: 0, filter: 'brightness(1)' }
        ], { duration: 820, delay: (hitX - cx) / r.width * 90 + 8, fill: 'both' });
      });
    }
    setTimeout(() => host.remove(), 960);
  }

  // 整批合好：亮光從下緣中央沿左右外框往上，在上緣中央交會後放煙火（不擋操作；新的一批已經顯示）
  const FRAME_MS = 760;
  let stopParty = null;
  function celebrate(panel) {
    if (stopParty) stopParty();
    const r = panel.getBoundingClientRect();
    const host = overlay('track-frame', r);
    const w = r.width, h = r.height, m = w / 2;
    host.innerHTML = `<svg width="${w}" height="${h}">${[`M${m} ${h - 1}H1V1H${m}`, `M${m} ${h - 1}H${w - 1}V1H${m}`]
      .map(d => `<path class="trail" pathLength="100" d="${d}"/><path class="head" pathLength="100" d="${d}"/>`).join('')}</svg>`;
    const run = { duration: FRAME_MS, easing: 'cubic-bezier(0.45, 0, 0.75, 0.6)', fill: 'both' };
    host.querySelectorAll('.trail').forEach(p => p.animate([{ strokeDashoffset: 100 }, { strokeDashoffset: 0 }], run));
    host.querySelectorAll('.head').forEach(p => p.animate([{ strokeDashoffset: 12 }, { strokeDashoffset: -88 }], run));
    host.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 700, delay: FRAME_MS + 60, fill: 'both' });
    let timer = setTimeout(() => { timer = 0; stopFire = fireworks(r.left + m, r.top); }, FRAME_MS);
    let stopFire = null;
    const end = setTimeout(() => host.remove(), FRAME_MS + 800);
    stopParty = () => { clearTimeout(timer); clearTimeout(end); host.remove(); if (stopFire) stopFire(); stopParty = null; };
  }

  // 煙火：交會點一朵大的，接著左右各一朵
  const FIRE_COLORS = ['#22d3ee', '#a78bfa', '#facc15', '#4ade80', '#fb7185'];
  function fireworks(x, y) {
    const cv = document.createElement('canvas');
    cv.className = 'track-fx track-fire';
    cv.setAttribute('aria-hidden', 'true');
    cv.width = innerWidth; cv.height = innerHeight;
    document.body.appendChild(cv);
    const g = cv.getContext('2d');
    const shells = [[0, x, y + 34, 110, 340], [190, x - 180, y + 84, 72, 250], [330, x + 180, y + 70, 72, 250]];
    let bits = [], frame = 0, last = 0, t0 = 0;
    const stop = () => { cancelAnimationFrame(frame); cv.remove(); };
    const tick = (now) => {
      if (!t0) t0 = last = now;
      const dt = Math.min(0.04, (now - last) / 1000), t = now - t0;
      last = now;
      while (shells.length && shells[0][0] <= t) {
        const [, sx, sy, n, power] = shells.shift();
        const c1 = pick(FIRE_COLORS), c2 = pick(FIRE_COLORS);
        for (let i = 0; i < n; i++) {
          const a = Math.PI * 2 * i / n + rand(-0.05, 0.05), v = power * (i % 3 ? rand(0.75, 1) : rand(0.3, 0.6));
          bits.push({ x: sx, y: sy, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 1, fade: rand(0.7, 1.05), color: i % 3 ? c1 : c2 });
        }
      }
      g.clearRect(0, 0, cv.width, cv.height);
      g.globalCompositeOperation = 'lighter';
      g.lineCap = 'round';
      bits = bits.filter(b => {
        b.life -= dt * b.fade;
        if (b.life <= 0) return false;
        const drag = Math.exp(-1.9 * dt);
        b.vx *= drag; b.vy = b.vy * drag + 150 * dt;
        b.x += b.vx * dt; b.y += b.vy * dt;
        g.globalAlpha = b.life < 0.35 ? b.life / 0.35 * (Math.random() < 0.3 ? 0.4 : 1) : 1; // 快熄滅時閃爍
        g.strokeStyle = b.color;
        g.lineWidth = 2.8 * b.life + 1;
        g.beginPath(); g.moveTo(b.x, b.y); g.lineTo(b.x - b.vx * 0.06, b.y - b.vy * 0.06); g.stroke();
        return true;
      });
      if (bits.length || shells.length) frame = requestAnimationFrame(tick); else stop();
    };
    frame = requestAnimationFrame(tick);
    return stop;
  }

  // 復原：全息投影訊號不穩——畫面橫向撕裂、紅藍色偏、掃描線，再收斂回正常
  const glitchSvg = document.createElementNS(SVG_NS, 'svg');
  glitchSvg.setAttribute('class', 'track-glitch-def');
  glitchSvg.setAttribute('aria-hidden', 'true');
  glitchSvg.innerHTML = `<filter id="track-glitch" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency="0.0001 0.035" numOctaves="2" result="n"/>
    <feColorMatrix in="n" type="matrix" values="2.6 0 0 0 -0.8  0 0 0 0 0.5  0 0 0 0 0.5  0 0 0 0 1" result="band"/>
    <feDisplacementMap in="SourceGraphic" in2="band" scale="0" xChannelSelector="R" yChannelSelector="G" result="torn"/>
    <feColorMatrix in="torn" type="matrix" values="1 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 1 0" result="r"/>
    <feColorMatrix in="torn" type="matrix" values="0 0 0 0 0  0 1 0 0 0  0 0 1 0 0  0 0 0 1 0" result="gb"/>
    <feOffset in="r" dx="0" result="r2"/><feOffset in="gb" dx="0" result="gb2"/>
    <feBlend in="r2" in2="gb2" mode="screen"/></filter>`;
  document.body.appendChild(glitchSvg);
  const noise = glitchSvg.querySelector('feTurbulence'), tear = glitchSvg.querySelector('feDisplacementMap');
  const [redShift, blueShift] = glitchSvg.querySelectorAll('feOffset');
  const GLITCH_MS = 800;
  let stopGlitch = null;
  function glitch(target) {
    if (stopGlitch) stopGlitch();
    const host = overlay('track-holo', target.getBoundingClientRect());
    host.innerHTML = '<i></i>';
    host.animate([{ opacity: 1 }, { opacity: 0.85, offset: 0.6 }, { opacity: 0 }], { duration: GLITCH_MS, fill: 'both' });
    target.style.filter = 'url(#track-glitch)';
    let frame = 0, t0 = 0, jumpAt = 0;
    const stop = () => { cancelAnimationFrame(frame); target.style.filter = ''; target.style.opacity = ''; host.remove(); stopGlitch = null; };
    stopGlitch = stop;
    const tick = (now) => {
      if (!t0) t0 = now;
      const t = (now - t0) / GLITCH_MS;
      if (t >= 1) { stop(); return; }
      if (now >= jumpAt) { // 每隔幾格跳一次，才有訊號斷續的感覺
        jumpAt = now + rand(35, 75);
        const power = (1 - t) ** 1.6 * (Math.random() < 0.25 ? 0.25 : 1);
        noise.setAttribute('seed', Math.floor(rand(1, 999)));
        tear.setAttribute('scale', (130 * power).toFixed(1));
        redShift.setAttribute('dx', (9 * power).toFixed(1));
        blueShift.setAttribute('dx', (-9 * power).toFixed(1));
        target.style.opacity = (1 - 0.4 * power * Math.random()).toFixed(2);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  }

  // 換到下一批：舊的往上淡出、新的依序浮現（0.6 秒內結束）
  function swapBatch(ghost, r, at) {
    const host = overlay('track-ghost', r);
    host.classList.toggle('show-tree', ghost.tree);
    ghost.rows.forEach(n => host.appendChild(n));
    host.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 -26px' }], { duration: 260, easing: 'ease-in', fill: 'both' }).onfinish = () => host.remove();
    [...at.rows.children].slice(0, 9).forEach((el, i) => el.animate(
      [{ opacity: 0, translate: '0 22px' }, { opacity: 1, translate: '0 0' }],
      { duration: 280, delay: 120 + i * 24, easing: EASE, fill: 'backwards' }));
    at.head.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300 });
  }

  // 目前看得到的列（動畫只用複本，不影響真正的列）
  const copyRow = (row) => {
    const copy = row.cloneNode(true);
    const from = row.querySelectorAll('input');
    copy.querySelectorAll('input').forEach((i, k) => { i.value = from[k].value; i.tabIndex = -1; });
    return copy;
  };
  const seenRows = (rows, box) => rows.filter(el => { const q = el.getBoundingClientRect(); return q.height && q.bottom > box.top && q.top < box.bottom; });
  let pressed = null; // 這次按下的按鈕（列重畫後就不在了，先記位置）
  [TRACK_MAIN, TRACK_NAV].forEach(at => at.panel.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act="done"], [data-act="all"]');
    pressed = btn && { at, row: btn.closest('.track-row'), rect: btn.getBoundingClientRect() };
  }, true));

  const finishUnits = trackFinish;
  trackFinish = function (targets) {
    const hit = pressed;
    pressed = null;
    if (!hit || !scanEnabled()) return finishUnits(targets);
    const { at } = hit, box = at.scroller.getBoundingClientRect();
    const rows = [...at.rows.querySelectorAll('.track-row')];
    const no = rows.indexOf(hit.row);
    const rect = hit.row && hit.row.getBoundingClientRect();
    const single = hit.row && copyRow(hit.row);
    const seen = seenRows(rows, box);
    const ghost = { rows: seen.map(copyRow), tree: at.rows.classList.contains('show-tree') };
    const left = at.rows.getBoundingClientRect().left;
    const shiftY = seen.length ? seen[0].getBoundingClientRect().top - box.top : 0;
    const key = at.cur() && at.cur().key;
    finishUnits(targets);
    starBurst(hit.rect);
    if (!at.cur() || at.cur().key !== key) { // 這批做完了：只放整批的特效，不疊碎裂
      at.scroller.scrollTop = 0;
      swapBatch(ghost, { left, top: box.top + shiftY, width: at.rows.clientWidth, height: box.height - shiftY }, at);
      celebrate(at.panel);
    } else if (single) {
      shatter(single, rect, ghost.tree ? 'show-tree' : '');
      [...at.rows.children].slice(no, no + 10).forEach(el => el.animate( // 下面的列補上來
        [{ translate: `0 ${rect.height}px` }, { translate: '0 0' }], { duration: 300, delay: 130, easing: EASE, fill: 'backwards' }));
    }
  };

  let inNav = false; // 最後一次點擊在子樹追蹤管理器裡：特效放在視窗裡
  document.addEventListener('click', (e) => { inNav = !!(e.target.closest && e.target.closest('#track-nav')); }, true);
  const trackGlitch = () => { if (stopParty) stopParty(); glitch(inNav && trackNav.open ? trackNav.win.querySelector('.sm-main') : trackMain); };
  const undoUnits = trackUndo;
  trackUndo = function () {
    const had = track.history.length;
    undoUnits();
    if (had && scanEnabled()) trackGlitch();
  };
  const clearUnits = trackResetAll;
  trackResetAll = async function () { // 清除進度（按了確定才有）
    const had = track.history.length;
    await clearUnits();
    if (track.history.length > had && scanEnabled()) trackGlitch();
  };

  // 做寵神器（主頁與子樹材料管理器）：按 ✔／↩、勾選材料、輸入已完成隻數。
  // 按之前先記下畫面，renderer.js 重畫完（下一次畫面更新前）比對做好幾隻，再決定播哪一種
  function makerState(work) {
    const open = new Map(), zones = new Map();
    work.querySelectorAll('.pm-layer:not(.pm-done-area)').forEach(layer => {
      const zone = layer.querySelector('.pm-layer-title').textContent;
      layer.querySelectorAll('.pm-step').forEach(el => { open.set(el.dataset.key, el); zones.set(el.dataset.key, zone); });
    });
    const title = work.querySelector('.pm-done-area .pm-layer-title');
    return { open, zones, done: title ? Number((title.textContent.match(/[(（](\d+)[)）]/) || [])[1]) || 0 : 0 };
  }
  function makerFx(e) {
    if (!e.target.closest || !scanEnabled()) return;
    const hit = e.target.closest(e.type === 'click' ? '.pm-done-btn, .pm-check-btn' : '.pm-made-input, .check-count');
    const work = hit && hit.closest('#petmaker-work-list, #pm-nav [data-body="work"]');
    if (!work) return;
    const was = makerState(work), box = work.getBoundingClientRect(), rect = hit.getBoundingClientRect();
    const step = hit.closest('.pm-step'), key = step.dataset.key, inDone = !!step.closest('.pm-done-area');
    const lit = hit.matches('input') ? Number(hit.value) < Number(hit.defaultValue) : hit.classList.contains('on') || hit.classList.contains('undo');
    const seen = seenRows([...was.open.values()], box).map(el => ({ key: el.dataset.key, copy: copyRow(el), rect: el.getBoundingClientRect(), cls: getComputedStyle(el).flexWrap === 'wrap' ? 'wrap' : '' }));
    requestAnimationFrame(() => {
      const now = makerState(work), panel = work.closest('.pm-work-wrapper');
      if (now.done < was.done) { if (stopParty) stopParty(); glitch(panel); return; } // 取消完成
      if (now.done === was.done) { // 只動到材料：做好＝星星，取消＝那一列失真
        if (lit) { const el = now.open.get(key); if (el && !inDone) glitch(el); } else if (hit.matches('.pm-check-btn')) starBurst(rect);
        return;
      }
      starBurst(rect);
      const gone = seen.filter(s => !now.open.has(s.key));
      const broken = gone.length ? gone : hit.matches('.pm-check-btn, .check-count') ? [] : seen.filter(s => s.key === key);
      broken.slice(0, 3).forEach(s => shatter(s.copy, s.rect, s.cls));
      if (gone.length) seen.forEach(s => { // 下面的公式補上來
        const el = now.open.get(s.key), dy = el ? s.rect.top - el.getBoundingClientRect().top : 0;
        if (Math.abs(dy) > 1) el.animate([{ translate: `0 ${dy}px` }, { translate: '0 0' }], { duration: 300, delay: 130, easing: EASE, fill: 'backwards' });
      });
      const left = new Set([...work.querySelectorAll('.pm-layer:not(.pm-done-area) .pm-layer-title')].map(t => t.textContent));
      if ([...was.open.keys()].some(k => !now.open.has(k) && !left.has(was.zones.get(k)))) celebrate(panel); // 這個等級區全部合好
    });
  }
  ['click', 'change'].forEach(t => document.addEventListener(t, makerFx, true));

  // ---------- 開機畫面（只有「全開」；約 1.3 秒，點擊或按鍵略過） ----------
  function boot() {
    if (!scanEnabled()) return;
    const screen = document.createElement('div');
    screen.className = 'hud-boot';
    screen.innerHTML = `
      <div class="hud-boot-core"><i></i><i></i><i></i><i class="bi bi-controller"></i></div>
      <div class="hud-boot-title">LOLI TREE ~~ MIXMASTER WIKI</div>
      <div class="hud-boot-bar"><b></b></div>
      <div class="hud-boot-hint">${I18N.t('com.029')}</div>`;
    document.body.appendChild(screen);
    decode(screen.querySelector('.hud-boot-title'), 900);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', skipKey, true);
      screen.classList.add('out');
      setTimeout(() => screen.remove(), 260);
      scanRadial(innerWidth / 2, innerHeight / 2);
      titles.filter(t => t.matches('.glow-text')).forEach(t => decode(t, 700));
    };
    // 按鍵只用來略過，不讓它同時按到後面看不見的按鈕
    const skipKey = (e) => { e.preventDefault(); e.stopPropagation(); close(); };
    document.addEventListener('keydown', skipKey, true);
    screen.addEventListener('click', close);
    setTimeout(close, 1300);
  }
  boot();

  // ---------- 動畫結束後，Tip 說明框重新對位 ----------
  document.addEventListener('animationend', (e) => {
    if (e.animationName.startsWith('hud-') && e.animationName !== 'hud-bob') scheduleTipRelayout();
  });
  document.addEventListener('transitionend', (e) => {
    if (e.target.matches && e.target.matches('.sub-window, .modal-overlay')) scheduleTipRelayout();
  });
  // 語言切換：頂部固定文字重新取值
  document.addEventListener('langchange', () => {
    const q = (s) => document.querySelector(s);
    const busyEl = q('.hud-busy'); if (busyEl) busyEl.textContent = I18N.t('com.007');
    const ex = q('.hud-focus-exit'); if (ex) ex.innerHTML = '<i class="bi bi-fullscreen-exit"></i> ' + I18N.t('com.008');
    const mm = q('.hud-minimap'); if (mm) mm.setAttribute('aria-label', I18N.t('com.009'));
    [['focus', I18N.t('com.010'), I18N.t('tip.075')], ['map', I18N.t('com.011'), I18N.t('tip.077')], ['card', I18N.t('com.012'), I18N.t('tip.079')]].forEach(([a, tt, tx]) => {
      const b = q('.hud-corner-buttons [data-act="' + a + '"]'); if (b) { b.title = tt; b.lastChild.textContent = tx; }
    });
    sideBtn.title = prefs.sideClosed ? I18N.t('com.005') : I18N.t('com.006');
    sideBtn.setAttribute('aria-label', sideBtn.title);
  });
})();
