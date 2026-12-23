// 手機版（寬度 760px 以下）：底部導覽列、置中標題列、並排面板改成一次顯示一個。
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
