// 手機版（寬度 760px 以下）：可拖曳的導覽球、置中標題列、並排面板改成一次顯示一個。
// 只新增元件與 class；寬螢幕時這些元件由 mobile.css 隱藏，電腦版版面不受影響。
(() => {
  const $ = (s) => document.querySelector(s);
  const mq = window.matchMedia('(max-width: 760px)');
  const header = $('.app-header'), status = $('.header-status'), main = $('.main-content');
  if (!header || !status || !main) return;
  const navBtn = (tab) => $(`.nav-btn[data-tab="${tab}"]`);
  const textOf = (el) => (el ? el.textContent.trim() : '');
  const make = (tag, cls, html) => { const el = document.createElement(tag); el.className = cls; if (html) el.innerHTML = html; return el; };

  // ---------- 標題列：左返回、中標題、右「更多」 ----------
  const back = make('button', 'm-back', '<i class="bi bi-chevron-left"></i>');
  const title = make('div', 'm-title');
  const more = make('button', 'm-more', '<i class="bi bi-three-dots"></i>');
  back.type = more.type = 'button';
  more.setAttribute('aria-expanded', 'false');
  header.prepend(back, title);
  header.appendChild(more);
  const setMenu = (open) => { header.classList.toggle('m-menu', open); more.setAttribute('aria-expanded', String(open)); };
  more.addEventListener('click', (e) => { e.stopPropagation(); setMenu(!header.classList.contains('m-menu')); });
  // 第六個功能（GP 計算器）收在「更多」裡
  const gpItem = make('div', 'header-btn m-only', '<button type="button" class="tip-toggle"><i class="bi bi-coin"></i></button><span></span>');
  status.appendChild(gpItem);
  gpItem.addEventListener('click', () => navBtn('gp').click());
  status.addEventListener('click', (e) => { if (e.target.closest('button')) setMenu(false); });
  document.addEventListener('click', (e) => { if (!header.contains(e.target)) setMenu(false); }, true);

  // 目前打開的詳細頁（寵物／地圖）
  const DETAILS = { monsters: ['#monster-detail-embedded', '#embedded-detail-body', '#btn-detail-back'], maps: ['#map-detail-embedded', '#map-detail-body', '#btn-map-detail-back'] };
  const activeTab = () => { const v = $('.tab-view.active'); return v ? v.id.replace(/^view-/, '') : ''; };
  function openDetail() {
    const d = DETAILS[activeTab()];
    return d && !$(d[0]).classList.contains('hidden') ? d : null;
  }
  back.addEventListener('click', () => {
    const d = openDetail();
    if (!d) return;
    const prev = $('#btn-detail-back-history');
    (activeTab() === 'monsters' && prev && !prev.classList.contains('hidden') ? prev : $(d[2])).click();
  });

  // ---------- 並排面板 → 分段切換 ----------
  const GROUPS = [
    { id: 'fusion', box: '#view-fusion .fusion-workspace', panes: [['#tree-canvas-wrapper', () => textOf(navBtn('fusion'))], ['#view-fusion .materials-panel', () => textOf($('#view-fusion .materials-panel h3'))]] },
    { id: 'pet-maker', box: '#view-pet-maker .pm-workspace', panes: [['#view-pet-maker .pm-left-col', () => textOf(navBtn('pet-maker'))], ['#pm-level-panel', () => textOf($('#pm-level-panel h3'))], ['#pm-material-panel', () => textOf($('#pm-material-panel h3 > span'))]] },
    { id: 'tracker', box: '#track-main', panes: [['#track-now', () => textOf(navBtn('tracker'))], ['#track-side-panel', () => textOf($('#track-side-tabs [data-side="next"]'))]] },
    { id: 'gp', box: '#view-gp .gp-workspace', panes: [['#gp-list-panel', () => textOf($('#gp-list-panel h3'))], ['#gp-cost-panel', () => textOf($('#gp-cost-panel h3'))], ['#gp-book-panel', () => textOf($('#gp-book-panel h3'))]] },
  ];
  GROUPS.forEach((g) => {
    const box = $(g.box);
    if (!box) return;
    g.bar = make('div', 'm-seg');
    box.before(g.bar);
    g.buttons = g.panes.map((p, i) => {
      const b = make('button', '');
      b.type = 'button';
      b.addEventListener('click', () => g.show(i));
      g.bar.appendChild(b);
      return b;
    });
    g.show = (n) => {
      g.panes.forEach(([sel], i) => $(sel).classList.toggle('m-off', i !== n));
      g.buttons.forEach((b, i) => b.classList.toggle('active', i === n));
      window.dispatchEvent(new Event('resize')); // 剛顯示出來的畫布重新量尺寸
    };
    g.show(0);
  });
  // 在寵物一覽點某一隻：切回合成樹看它的位置
  const overview = $('#materials-list-container');
  if (overview) overview.addEventListener('click', (e) => { if (mq.matches && e.target.closest('.material-item-row') && !$('#sub-pick-bar:not(.hidden)')) GROUPS[0].show(0); });

  // 子樹管理器「選擇寵物」：滿版的管理器先讓開，切到寵物一覽勾選；結束後回到管理器
  const pickBar = $('#sub-pick-bar');
  if (pickBar) {
    let picking = false;
    new MutationObserver(() => {
      const now = !pickBar.classList.contains('hidden');
      if (now === picking) return;
      picking = now;
      document.body.classList.toggle('m-picking', now);
      if (mq.matches) GROUPS[0].show(now ? 1 : 0);
    }).observe(pickBar, { attributes: true, attributeFilter: ['class'] });
  }

  // ---------- 導覽球（仿 iOS AssistiveTouch） ----------
  const ball = make('button', 'm-ball', '<i></i>');
  const wheel = make('div', 'm-wheel');
  const wheelBox = make('div', 'm-wheel-box');
  ball.type = 'button';
  ball.setAttribute('aria-label', 'Menu');
  const TABS = ['monsters', 'maps', 'fusion', 'pet-maker', 'tracker'];
  // 第 i 格的中心角度（0 度在正上方，順時針）；用百分比座標畫出扇形與文字位置
  const at = (deg, r) => [50 + r * Math.sin(deg * Math.PI / 180), 50 - r * Math.cos(deg * Math.PI / 180)].map((v) => `${v.toFixed(2)}%`);
  const items = TABS.map((tab, i) => {
    const b = make('button', '', '<span><i></i><b></b></span>');
    b.type = 'button';
    b.dataset.go = tab;
    const mid = i * (360 / TABS.length), half = 180 / TABS.length;
    b.style.clipPath = `polygon(50% 50%, ${[-half, 0, half].map((d) => at(mid + d, 75).join(' ')).join(', ')})`;
    [b.firstChild.style.left, b.firstChild.style.top] = at(mid, 33);
    b.addEventListener('click', () => { navBtn(tab).click(); wheel.classList.remove('open'); });
    wheelBox.appendChild(b);
    return b;
  });
  wheel.appendChild(wheelBox);
  document.body.append(ball, wheel);
  wheel.addEventListener('click', (e) => { if (e.target === wheel) wheel.classList.remove('open'); });
  function openWheel() {
    items.forEach((b) => {
      const nav = navBtn(b.dataset.go);
      b.querySelector('i').className = nav.querySelector('i').className;
      b.querySelector('b').textContent = textOf(nav.querySelector('span'));
      b.classList.toggle('active', nav.classList.contains('active'));
    });
    setMenu(false);
    wheel.classList.add('open');
  }

  // 位置：記住靠左或靠右、以及高度比例；放開後吸附到最近的側邊
  const KEY = 'lolitree.ball', SIZE = 54, EDGE = 8;
  let spot = { right: true, y: 0.72 };
  try { const s = JSON.parse(localStorage.getItem(KEY)); if (s && typeof s.y === 'number') spot = { right: !!s.right, y: Math.min(1, Math.max(0, s.y)) }; } catch (e) { /* 用預設位置 */ }
  const range = () => ({ w: document.documentElement.clientWidth - SIZE - EDGE * 2, h: window.innerHeight - SIZE - EDGE * 2 });
  // 用 CSS calc 表示位置：畫面大小改變（轉向、網址列收合、載入中尚未量到尺寸）時自動跟著調整
  function place() {
    ball.style.left = spot.right ? `calc(100% - ${SIZE + EDGE}px)` : `${EDGE}px`;
    ball.style.top = `calc(${EDGE}px + (100% - ${SIZE + EDGE * 2}px) * ${spot.y.toFixed(4)})`;
  }
  place();
  let drag = null;
  ball.addEventListener('pointerdown', (e) => {
    const b = ball.getBoundingClientRect();
    drag = { x: e.clientX, y: e.clientY, left: b.left, top: b.top, moved: false };
    try { ball.setPointerCapture(e.pointerId); } catch (err) { /* 沒有可擷取的指標時照常處理 */ }
  });
  ball.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!drag.moved && Math.hypot(dx, dy) < 8) return; // 小晃動算點一下
    drag.moved = true;
    ball.classList.add('dragging');
    const r = range();
    ball.style.left = `${Math.min(EDGE + r.w, Math.max(EDGE, drag.left + dx))}px`;
    ball.style.top = `${Math.min(EDGE + r.h, Math.max(EDGE, drag.top + dy))}px`;
  });
  const drop = () => {
    if (!drag) return;
    const moved = drag.moved;
    drag = null;
    if (!moved) return;
    const r = range(), b = ball.getBoundingClientRect();
    spot = { right: b.left + SIZE / 2 > document.documentElement.clientWidth / 2, y: r.h > 0 ? Math.min(1, Math.max(0, (b.top - EDGE) / r.h)) : 0 };
    ball.classList.remove('dragging');
    try { localStorage.setItem(KEY, JSON.stringify(spot)); } catch (e) { /* 存不了就只在本次有效 */ }
    place();
    ball.dataset.dragged = '1';
    setTimeout(() => delete ball.dataset.dragged, 50);
  };
  ball.addEventListener('pointerup', drop);
  ball.addEventListener('pointercancel', drop);
  ball.addEventListener('click', () => { if (!ball.dataset.dragged) openWheel(); });

  // ---------- 標題文字（跟著分頁、詳細頁、語言更新） ----------
  const put = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  function refresh() {
    const tab = activeTab(), d = openDetail();
    const name = d ? textOf($(`${d[1]} h2, ${d[1]} h3`)) : '';
    put(title, name || textOf(navBtn(tab) && navBtn(tab).querySelector('span')));
    header.classList.toggle('m-has-back', !!d);
    put(gpItem.querySelector('span'), textOf(navBtn('gp')));
    GROUPS.forEach((g) => g.buttons && g.buttons.forEach((b, i) => put(b, g.panes[i][1]())));
  }
  let queued = false;
  const queue = () => { if (!queued) { queued = true; setTimeout(() => { queued = false; refresh(); }, 60); } };
  new MutationObserver(queue).observe(main, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  new MutationObserver(queue).observe($('.tab-navigation'), { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['class'] });
  refresh();

  // ---------- 觸控：單指拖曳合成樹畫布、雙指縮放（沿用滑鼠拖曳與滾輪的處理） ----------
  const mouse = (target, type, t) => target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientX: t.clientX, clientY: t.clientY, button: 0 }));
  document.querySelectorAll('.tree-viewport').forEach((view) => {
    let pan = false, gap = 0;
    const dist = (e) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
    view.addEventListener('touchstart', (e) => {
      if (e.touches.length === 2) { if (pan) mouse(window, 'mouseup', e.touches[0]); pan = false; gap = dist(e); return; }
      if (e.target.closest('.tree-node-element')) return; // 點節點照常是點擊
      pan = true;
      mouse(view, 'mousedown', e.touches[0]);
    }, { passive: true });
    view.addEventListener('touchmove', (e) => {
      if (e.touches.length === 2 && gap) {
        e.preventDefault();
        const now = dist(e);
        if (Math.abs(now - gap) < 14) return;
        const mid = { clientX: (e.touches[0].clientX + e.touches[1].clientX) / 2, clientY: (e.touches[0].clientY + e.touches[1].clientY) / 2 };
        view.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: now > gap ? -100 : 100, clientX: mid.clientX, clientY: mid.clientY }));
        gap = now;
      } else if (pan) {
        e.preventDefault();
        mouse(window, 'mousemove', e.touches[0]);
      }
    }, { passive: false });
    const end = (e) => { if (pan) mouse(window, 'mouseup', e.changedTouches[0]); pan = false; gap = 0; };
    view.addEventListener('touchend', end);
    view.addEventListener('touchcancel', end);
  });
})();
