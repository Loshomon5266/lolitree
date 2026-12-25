// 瀏覽器版橋接層：取代桌面版 preload.js／main.js 提供的 window.nativeApi。
// 由 _tools/build-web.mjs 產生（金鑰與資料檔名在建置時填入，請不要手改）。
// - load-app-data：下載加密資料並用 Web Crypto 解密（AES-256-GCM + gzip）
// - store-get／store-set：存在瀏覽器 localStorage（格式檢查沿用主程式的 STORE_VALIDATORS）
// - export-file：json＝下載存檔（還原用）；pdf＝一鍵產生 PDF 下載（僅供閱讀；失敗才開列印視窗）；csv＝直接下載
// - 網頁版沒有自動存檔（用「儲存檔案」「開啟存檔」）
(() => {
  'use strict';
  const APP_DATA_KEY = 'JfZ34R9TyJwoBCypEvSsGZe/TERp6l6OmfHh4btNJUA=';
  const APP_DATA_FILE = 'data/app-data.0e0d181362.bin';
  const SETTINGS_KEY = 'lolitree.settings.v1';

  // ---------- 使用者資料格式檢查（建置時由 main.js 原樣複製，與桌面版同步） ----------
  const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
function validMap(v, ok) {
  const out = {};
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    Object.keys(v).slice(0, 5000).forEach(k => { if (k.length <= 120 && !UNSAFE_KEYS.has(k) && ok(v[k])) out[k] = v[k]; });
  }
  return out;
}
// 管理器視窗（子樹管理器、子樹材料管理器、子樹追蹤管理器）：位置與大小、清單寬度、收合的資料夾、排序
const winUiValidator = v => {
  const o = v && typeof v === 'object' ? v : {};
  const n = (x, min, max) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(Math.min(Math.max(x, min), max)) : null);
  return { x: n(o.x, 0, 1e4), y: n(o.y, 0, 1e4), w: n(o.w, 300, 1e4), h: n(o.h, 200, 1e4), side: n(o.side, 200, 800), hideSide: o.hideSide === true,
    sort: ['pos', 'level', 'more', 'less', 'name'].includes(o.sort) ? o.sort : 'pos',
    closed: (Array.isArray(o.closed) ? o.closed : []).filter(x => typeof x === 'string' && x.length <= 120).slice(0, 500) };
};
const STORE_VALIDATORS = {
  formulaFavorites: v => validMap(v, x => Number.isInteger(x) && x >= 0 && x < 100), // 寵物名稱 → 公式索引
  routeFavorites: v => validMap(v, x => Number.isInteger(x) && x >= 0 && x < 100),   // 常用路線：寵物名稱 → 公式索引
  mapAliases: v => validMap(v, x => Array.isArray(x) && x.length >= 1 && x.length <= 10 && x.every(a => typeof a === 'string' && a.trim().length >= 1 && a.length <= 30)),  // 地圖代碼 → 別名
  itemAliases: v => validMap(v, x => Array.isArray(x) && x.length >= 1 && x.length <= 10 && x.every(a => typeof a === 'string' && a.trim().length >= 1 && a.length <= 30)), // 掉落物名稱 → 別名
  // 名稱片段別名：英文單字（小寫英數 1～30 字）→ 別名（每個 1～10 個、1～30 字）
  wordAliases: v => { const m = validMap(v, x => Array.isArray(x) && x.length >= 1 && x.length <= 10 && x.every(a => typeof a === 'string' && a.trim().length >= 1 && a.length <= 30)); Object.keys(m).forEach(k => { if (!/^[a-z0-9]{1,30}$/.test(k)) delete m[k]; }); return m; },
  petAliases: v => validMap(v, x => Array.isArray(x) && x.length >= 1 && x.length <= 10 && x.every(a => typeof a === 'string' && a.trim().length >= 1 && a.length <= 30)), // 寵物名稱 → 別名
  gpPrices: v => validMap(v, x => Number.isSafeInteger(x) && x >= 0),                // 寵物名稱 → 售價 GP
  gpDisplay: v => ({ kk: !!(v && v.kk === true), coin: !!(v && v.coin === true) }),
  mapFavs: v => validMap(v, x => x === 1), // 我的最愛地圖：地圖代碼（小寫）→ 1
  trackOrder: v => validMap(v, x => Number.isInteger(x) && x >= 0 && x < 5000), // 製作追蹤「接下來可以做」的自訂順序：公式（結果|主寵|副寵）→ 名次
  subMgrUi: winUiValidator, makerNavUi: winUiValidator, makerNavUi2: winUiValidator, trackNavUi: winUiValidator,
  trainMax: v => (Number.isInteger(v) && v >= 1 && v <= 999 ? v : 170), // 做寵神器：可練等的最高等級
  noteListUi: v => { // 便利貼清單：停靠側邊（left/right，空＝浮動）、浮動位置、停靠時是否展開
    const n = (x) => (typeof x === 'number' && Number.isFinite(x) ? Math.round(Math.min(Math.max(x, -1e4), 1e4)) : null);
    return { dock: v && (v.dock === 'left' || v.dock === 'right') ? v.dock : '', x: n(v && v.x), y: n(v && v.y), open: !!(v && v.open === true) };
  },
  uiPrefs: v => ({ motion: v && ['full', 'lite', 'off'].includes(v.motion) ? v.motion : 'full', sideClosed: !!(v && v.sideClosed === true), minimap: !(v && v.minimap === false), card: !(v && v.card === false) }), // 介面動效強度、合成樹右欄收合、小地圖、節點資訊卡
  // 通用便利貼（notes.js）：最多 200 張、內容 5000 字、標題 60 字；位置是視窗座標，大小倍率 0.3～3，顏色 #rrggbb
  globalNotes: v => (Array.isArray(v) ? v : []).filter(n => n && typeof n === 'object' && typeof n.text === 'string').slice(0, 200).map(n => {
    const num = x => (Number.isFinite(x) ? Math.max(-1e5, Math.min(1e5, x)) : 0);
    const o = { id: typeof n.id === 'string' && /^[\w-]{1,40}$/.test(n.id) ? n.id : '', text: n.text.slice(0, 5000), title: typeof n.title === 'string' ? n.title.slice(0, 60) : '', open: n.open === true, x: num(n.x), y: num(n.y) };
    if (Number.isFinite(n.size)) o.size = Math.max(0.3, Math.min(3, n.size));
    if (Number.isFinite(n.miniSize)) o.miniSize = Math.max(0.3, Math.min(3, n.miniSize));
    if (typeof n.color === 'string' && /^#[0-9a-f]{6}$/i.test(n.color)) o.color = n.color.toLowerCase(); // 每張各自的顏色
    return o;
  })
};

  // ---------- 設定（localStorage） ----------
  function readSettings() {
    try {
      const obj = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : {};
    } catch (e) { return {}; }
  }
  function writeSettings(settings) {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch (e) { throw new Error('瀏覽器儲存空間不足或被停用，無法儲存設定'); }
  }
  function readStore() {
    const s = readSettings().store;
    return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
  }
  // ---------- 加密資料 ----------
  const b64ToBytes = (b64) => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  async function loadAppData() {
    const res = await fetch(APP_DATA_FILE, { cache: 'force-cache' });
    if (!res.ok) throw new Error(`資料檔下載失敗（${res.status}）`);
    const buf = new Uint8Array(await res.arrayBuffer());
    // 檔案格式：IV(12) + 驗證標籤(16) + 密文；Web Crypto 要求「密文 + 標籤」
    const iv = buf.subarray(0, 12);
    const tag = buf.subarray(12, 28);
    const enc = buf.subarray(28);
    const joined = new Uint8Array(enc.length + tag.length);
    joined.set(enc, 0);
    joined.set(tag, enc.length);
    const key = await crypto.subtle.importKey('raw', b64ToBytes(APP_DATA_KEY), 'AES-GCM', false, ['decrypt']);
    const gz = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, joined);
    const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
    return JSON.parse(await new Response(stream).text());
  }

  // ---------- 匯出 ----------
  function download(filename, data, mime) {
    const url = URL.createObjectURL(new Blob([data], { type: mime }));
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function printHtml(html) {
    return new Promise((resolve) => {
      const frame = document.createElement('iframe');
      frame.style.cssText = 'position:fixed;left:-9999px;top:0;width:210mm;height:297mm;border:0;';
      frame.srcdoc = html;
      frame.onload = async () => {
        const win = frame.contentWindow;
        const imgs = [...frame.contentDocument.images].filter(i => !i.complete);
        await Promise.race([
          Promise.all(imgs.map(i => new Promise(r => { i.onload = i.onerror = r; }))),
          new Promise(r => setTimeout(r, 8000))
        ]);
        try { if (frame.contentDocument.fonts) await frame.contentDocument.fonts.ready; } catch (e) { /* 字型載入失敗仍可列印 */ }
        win.focus();
        win.print();
        setTimeout(() => { frame.remove(); resolve(); }, 1000);
      };
      document.body.appendChild(frame);
    });
  }
  // ---------- 處理中畫面（儲存、匯出 PDF、匯入匯出設定都會用）----------
  // 置中的大型提示。讀條＝循環動圖；做完後同一張卡片換成完成動圖，接著出現的「成功」訊息視窗會直接接手這張卡片
  // （showAppDialog 在這段時間被呼叫時由 adopt 接手），看起來是同一個視窗從「儲存中」變成「儲存成功」。
  // 動圖放 assets/saving-loop.(webp|apng|gif)、assets/saving-done.(同左)；沒有就用內建轉圈
  const WebBusy = (() => {
    const LOOP = 'assets/saving-loop.webp?v=0e0d181362';   // 讀條動圖（循環播放）
    const DONE = 'assets/saving-done.webp?v=0e0d181362';   // 完成動圖（只播一次；每次換一個新的 <img> 才會從頭播）
    const ANIM = '';   // 舊版的單一動畫（沒放上面兩個時才用）
    const DONE_ANIM_MS = 1260;        // 完成動圖的長度（38 格 × 33ms，已去掉第二次跳躍）；沒人接手訊息時，播完才收起
    const MIN_MS = 1000, DONE_MS = 550;
    const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let root, titleEl, subEl, barEl, animEl, okBtn, cancelBtn, doneBlob = null, doneUrl = '';
    let state = 'idle';   // idle／busy（處理中）／done（做完，等著看有沒有結果訊息）／message（顯示結果訊息）
    let closeTimer = 0, dropKey = null, focusBefore = null;
    const t = (k, p) => (window.I18N ? window.I18N.t(k, p) : k);
    const wait = (ms) => new Promise(r => setTimeout(r, ms));
    function build() {
      if (root) return;
      root = document.createElement('div');
      root.className = 'web-busy';
      root.setAttribute('role', 'status');
      root.setAttribute('aria-live', 'polite');
      root.innerHTML = '<div class="web-busy-card"><div class="web-busy-anim"></div><div class="web-busy-title"></div><div class="web-busy-sub"></div><div class="web-busy-bar"><i></i></div><div class="web-busy-hint"></div><div class="web-busy-actions"><button type="button" class="action-btn secondary-btn web-busy-cancel"></button><button type="button" class="action-btn web-busy-ok"></button></div></div>';
      document.body.appendChild(root);
      animEl = root.querySelector('.web-busy-anim');
      titleEl = root.querySelector('.web-busy-title');
      subEl = root.querySelector('.web-busy-sub');
      barEl = root.querySelector('.web-busy-bar i');
      okBtn = root.querySelector('.web-busy-ok');
      cancelBtn = root.querySelector('.web-busy-cancel');
      // 完成動圖只播一次：瀏覽器對「播完的同一個圖片資源」再放一次會直接停在最後一格，
      // 所以先下載成 Blob，每次用新的 blob 網址（等於全新的圖片）才會每次都從頭播；順便預先載入，不會頓一下
      if (DONE) fetch(DONE).then(r => r.blob()).then(b => { doneBlob = b; }).catch(() => {});
    }
    function setAnim(kind) {
      animEl.innerHTML = '';
      animEl.className = 'web-busy-anim';
      if (doneUrl) { URL.revokeObjectURL(doneUrl); doneUrl = ''; }
      let src = kind === 'done' ? DONE : (LOOP || ANIM);
      if (kind === 'done' && DONE) src = doneBlob ? (doneUrl = URL.createObjectURL(doneBlob)) : DONE + (DONE.includes('?') ? '&' : '?') + 'r=' + Date.now();
      if (!src) { animEl.classList.add('spinner'); return; }
      if (/\.(mp4|webm)(\?|$)/i.test(src)) {
        const v = document.createElement('video');
        v.src = src; v.autoplay = true; v.loop = true; v.muted = true; v.playsInline = true;
        animEl.appendChild(v);
        return;
      }
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.onerror = () => { img.remove(); animEl.classList.add('spinner'); };
      img.src = src;
      animEl.appendChild(img);
      animEl.classList.add('anim');
    }
    function hide() {
      clearTimeout(closeTimer);
      if (dropKey) { document.removeEventListener('keydown', dropKey, true); dropKey = null; }
      state = 'idle';
      if (root) root.classList.remove('show');
      document.documentElement.classList.remove('web-busying');
      if (focusBefore && focusBefore.isConnected && typeof focusBefore.focus === 'function') focusBefore.focus(); // 畫面被隱藏時焦點會掉，結束後還給原本的欄位
      focusBefore = null;
    }
    async function run(titleKey, fn) {
      build();
      hide();
      focusBefore = document.activeElement && document.activeElement !== document.body ? document.activeElement : null;
      document.documentElement.classList.add('web-busying');
      state = 'busy';
      const t0 = performance.now();
      root.classList.remove('done', 'msg');
      root.classList.add('indet');
      titleEl.textContent = t(titleKey);
      subEl.textContent = '';
      root.querySelector('.web-busy-hint').textContent = t('busy.hint');
      barEl.style.width = '';
      setAnim('loop');
      root.classList.add('show');
      await wait(30); // 讓畫面先畫出來，再開始做事
      const progress = (cur, total) => {
        if (!total) return;
        root.classList.remove('indet');
        barEl.style.width = Math.round(cur / total * 100) + '%';
        subEl.textContent = t('busy.page', { cur: Math.min(cur + 1, total), total });
      };
      let ok = false;
      try {
        const result = await fn(progress);
        ok = true;
        const rest = MIN_MS - (performance.now() - t0);
        if (rest > 0) await wait(rest);
        // 做完：同一張卡片換成完成動圖。接著若有訊息視窗（showAppDialog），會由 adopt 接手；沒人接手就播完收起
        state = 'done';
        root.classList.remove('indet');
        barEl.style.width = '100%';
        subEl.textContent = '';
        titleEl.textContent = t('busy.done');
        root.classList.add('done');
        const anim = DONE && !reduce;
        if (anim) setAnim('done');
        closeTimer = setTimeout(hide, anim ? DONE_ANIM_MS + 150 : DONE_MS);
        return result;
      } finally {
        if (!ok) {
          const rest = MIN_MS - (performance.now() - t0);
          if (rest > 0) await wait(rest);
          hide();
        }
      }
    }
    // 讓 showAppDialog 的訊息直接顯示在這張卡片上（只在剛做完、卡片還開著時接手）；回傳 Promise 同 showAppDialog，不能接手就回傳 null
    function adopt(message, opts) {
      if (state !== 'done') return null;
      clearTimeout(closeTimer);
      state = 'message';
      const { confirm = false, okText = '確定' } = opts || {};
      const text = String(message == null ? '' : message);
      const nl = text.indexOf('\n');
      // 多行訊息：第一行當標題、其餘當內文；單行訊息：標題維持「✓ 完成」，訊息放內文
      if (nl < 0) subEl.textContent = text.replace(/^✓\s*/, '');
      else { titleEl.textContent = text.slice(0, nl); subEl.textContent = text.slice(nl + 1).replace(/^\s+/, ''); }
      okBtn.textContent = okText;
      const dlgCancel = document.getElementById('btn-app-dialog-cancel');
      cancelBtn.textContent = (dlgCancel && dlgCancel.textContent.trim()) || '取消';
      cancelBtn.classList.toggle('hidden', !confirm);
      root.classList.add('msg');
      return new Promise(resolve => {
        const prevFocus = document.activeElement;
        const close = (r) => {
          hide();
          okBtn.onclick = cancelBtn.onclick = null;
          if (prevFocus && prevFocus.isConnected && typeof prevFocus.focus === 'function') prevFocus.focus();
          resolve(r);
        };
        okBtn.onclick = () => close(true);
        cancelBtn.onclick = () => close(false);
        dropKey = (e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return;
          e.preventDefault();
          e.stopPropagation();
          close(e.key === 'Enter' && document.activeElement !== cancelBtn);
        };
        document.addEventListener('keydown', dropKey, true);
        setTimeout(() => okBtn.focus(), 0);
      });
    }
    // 頁面閒下來時先建好卡片、載入動圖，第一次儲存才不會頓
    if (typeof requestIdleCallback === 'function') requestIdleCallback(() => build(), { timeout: 4000 });
    return { run, adopt };
  })();
  window.WebBusy = WebBusy;

  // ---------- 圖片放大：滑鼠停在資訊頁的圖片上 → 放大預覽框；再按 + → 可縮放的浮動視窗（SVG 畫布） ----------
  (() => {
    const SEL = '.pet-detail-embedded img, .detail-modal-body img';
    const SKIP = '.detail-alias-box *, .zoom-win *, .zoom-preview *';
    const tr = (k, zh) => { const v = window.I18N ? window.I18N.t(k) : k; return v === k ? zh : v; };
    let hover = null, pv = null, mouse = { x: 0, y: 0 }, topZ = 3150, cascade = 0;
    const usable = (el) => el && el.tagName === 'IMG' && el.matches(SEL) && !el.matches(SKIP) && el.complete && el.naturalWidth > 0 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden';
    const sprite = (el) => Math.max(el.naturalWidth, el.naturalHeight) <= 220; // 小圖（寵物、物品圖示）放大時保持像素銳利

    function preview() {
      if (pv) return pv;
      pv = document.createElement('div');
      pv.className = 'zoom-preview';
      pv.innerHTML = '<img alt=""><div class="zoom-preview-hint"></div>';
      document.body.appendChild(pv);
      return pv;
    }
    function placePreview() {
      if (!pv || !pv.classList.contains('show')) return;
      const r = pv.getBoundingClientRect(), pad = 18;
      let x = mouse.x + pad, y = mouse.y + pad;
      if (x + r.width > innerWidth - 8) x = mouse.x - pad - r.width;
      if (y + r.height > innerHeight - 8) y = innerHeight - 8 - r.height;
      pv.style.left = Math.max(8, x) + 'px';
      pv.style.top = Math.max(8, y) + 'px';
    }
    function showPreview(el) {
      const p = preview(), img = p.firstChild;
      const nat = Math.max(el.naturalWidth, el.naturalHeight);
      const target = Math.min(Math.min(innerWidth, innerHeight) * 0.6, 420, Math.max(220, nat * 3));
      const k = target / nat;
      img.src = el.currentSrc || el.src;
      img.style.width = Math.round(el.naturalWidth * k) + 'px';
      img.style.height = Math.round(el.naturalHeight * k) + 'px';
      img.style.imageRendering = sprite(el) ? 'pixelated' : 'auto';
      p.lastChild.textContent = tr('zoom.hint', '按 ＋ 開啟可縮放的視窗');
      p.classList.add('show');
      placePreview();
    }
    function hidePreview() { if (pv) pv.classList.remove('show'); }

    document.addEventListener('mouseover', (e) => {
      const el = e.target;
      if (el === hover) return;
      if (usable(el)) { hover = el; showPreview(el); } else if (hover) { hover = null; hidePreview(); }
    });
    document.addEventListener('mousemove', (e) => { mouse = { x: e.clientX, y: e.clientY }; placePreview(); }, { passive: true });
    document.addEventListener('scroll', () => { if (hover) { hover = null; hidePreview(); } }, true);

    // ----- 浮動視窗 -----
    function openWindow(src, title, pixel) {
      const probe = new Image();
      probe.onload = () => build(src, title, pixel, probe.naturalWidth, probe.naturalHeight);
      probe.onerror = () => {};
      probe.src = src;
    }
    function build(src, title, pixel, nw, nh) {
      const win = document.createElement('div');
      win.className = 'zoom-win';
      const W = Math.min(innerWidth - 40, 720), H = Math.min(innerHeight - 60, 560);
      win.style.cssText = `width:${W}px;height:${H}px;left:${Math.max(10, (innerWidth - W) / 2 + cascade * 26)}px;top:${Math.max(10, (innerHeight - H) / 2 + cascade * 26)}px;z-index:${++topZ}`;
      cascade = (cascade + 1) % 8;
      win.innerHTML = `
        <div class="zoom-head">
          <span class="zoom-title"></span>
          <button type="button" data-a="out" title="${tr('zoom.out', '縮小（－）')}">－</button>
          <button type="button" data-a="in" title="${tr('zoom.in', '放大（＋）')}">＋</button>
          <button type="button" data-a="one" title="${tr('zoom.one', '原始大小')}">1:1</button>
          <button type="button" data-a="fit" title="${tr('zoom.fit', '符合視窗大小（雙擊畫布）')}"><i class="bi bi-arrows-angle-contract"></i></button>
          <button type="button" data-a="close" title="${tr('zoom.close', '關閉（Esc）')}">×</button>
        </div>
        <svg class="zoom-svg" xmlns="http://www.w3.org/2000/svg" tabindex="0"><g class="zoom-g"><image width="${nw}" height="${nh}" style="image-rendering:${pixel ? 'pixelated' : 'auto'}"/></g></svg>
        <div class="zoom-foot"><span class="zoom-pct"></span><span>${tr('zoom.help', '滾輪縮放　拖曳移動　雙擊符合視窗')}</span></div>`;
      win.querySelector('.zoom-title').textContent = title || '';
      document.body.appendChild(win);
      const svg = win.querySelector('svg'), g = win.querySelector('g'), im = win.querySelector('image'), pct = win.querySelector('.zoom-pct');
      im.setAttribute('href', src);
      let s = 1, tx = 0, ty = 0, auto = true;
      const MIN = 0.05, MAX = 60;
      const apply = () => { g.setAttribute('transform', `translate(${tx} ${ty}) scale(${s})`); pct.textContent = Math.round(s * 100) + '%'; };
      const box = () => svg.getBoundingClientRect();
      const fit = () => {
        const b = box();
        s = Math.min(b.width / nw, b.height / nh) * 0.92;
        tx = (b.width - nw * s) / 2; ty = (b.height - nh * s) / 2; auto = true; apply();
      };
      const zoomAt = (px, py, k) => {
        const ns = Math.max(MIN, Math.min(MAX, s * k)); k = ns / s;
        tx = px - (px - tx) * k; ty = py - (py - ty) * k; s = ns; auto = false; apply();
      };
      const center = (k) => { const b = box(); zoomAt(b.width / 2, b.height / 2, k); };
      const front = () => { win.style.zIndex = ++topZ; };
      const close = () => { ro.disconnect(); win.remove(); };
      win.addEventListener('pointerdown', front, true);
      svg.addEventListener('wheel', (e) => {
        e.preventDefault();
        const b = box();
        zoomAt(e.clientX - b.left, e.clientY - b.top, e.deltaY < 0 ? 1.18 : 1 / 1.18);
      }, { passive: false });
      let drag = null;
      svg.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; drag = { x: e.clientX, y: e.clientY, tx, ty }; svg.setPointerCapture(e.pointerId); svg.classList.add('grab'); svg.focus(); });
      svg.addEventListener('pointermove', (e) => { if (!drag) return; tx = drag.tx + e.clientX - drag.x; ty = drag.ty + e.clientY - drag.y; auto = false; apply(); });
      const end = () => { drag = null; svg.classList.remove('grab'); };
      svg.addEventListener('pointerup', end); svg.addEventListener('pointercancel', end);
      svg.addEventListener('dblclick', fit);
      win.querySelector('.zoom-head').addEventListener('click', (e) => {
        const a = e.target.closest('button') && e.target.closest('button').dataset.a;
        if (a === 'close') close(); else if (a === 'in') center(1.3); else if (a === 'out') center(1 / 1.3); else if (a === 'fit') fit();
        else if (a === 'one') { const b = box(); s = 1; tx = (b.width - nw) / 2; ty = (b.height - nh) / 2; auto = false; apply(); }
      });
      // 拖標題列移動視窗
      const head = win.querySelector('.zoom-head');
      let mv = null;
      head.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        mv = { x: e.clientX, y: e.clientY, l: win.offsetLeft, t: win.offsetTop };
        head.setPointerCapture(e.pointerId);
      });
      head.addEventListener('pointermove', (e) => {
        if (!mv) return;
        win.style.left = Math.max(-win.offsetWidth + 80, Math.min(innerWidth - 80, mv.l + e.clientX - mv.x)) + 'px';
        win.style.top = Math.max(0, Math.min(innerHeight - 40, mv.t + e.clientY - mv.y)) + 'px';
      });
      head.addEventListener('pointerup', () => { mv = null; });
      // 視窗縮放：沒動過畫面時維持「符合視窗」；＋／－／0／Esc 在視窗上操作
      const ro = new ResizeObserver(() => { if (auto) fit(); });
      ro.observe(svg);
      win.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') { close(); e.stopPropagation(); }
        else if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') { center(1.3); e.preventDefault(); }
        else if (e.key === '-' || e.code === 'NumpadSubtract') { center(1 / 1.3); e.preventDefault(); }
        else if (e.key === '0') { fit(); e.preventDefault(); }
      });
      fit();
      svg.focus();
    }

    document.addEventListener('keydown', (e) => {
      if (!(e.key === '+' || e.key === '=' || e.code === 'NumpadAdd')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const a = document.activeElement;
      if (a && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
      if (!hover || !hover.isConnected) return;
      e.preventDefault();
      const el = hover;
      hidePreview();
      openWindow(el.currentSrc || el.src, el.alt || (el.closest('[title]') && el.closest('[title]').getAttribute('title')) || '', sprite(el));
    });
  })();

  // ---------- 使用者設定：匯出／匯入 ----------
  const SETTINGS_FILE_TYPE = 'lolitree-settings';
  const LANG_KEY = 'lolitree.lang';
  const cleanFileName = (name) => String(name || '').replace(/\.json$/i, '').replace(/[. ]+$/, '').trim();
  const badFileName = (name) => !name || name.length > 150 || /[\\/:*?"<>|]/.test(name);
  function defaultSettingsName() {
    const d = new Date(), p = (n) => String(n).padStart(2, '0');
    return `LoliTree-settings-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
  }
  function buildSettingsFile() {
    const store = {};
    const raw = readStore();
    for (const k of Object.keys(STORE_VALIDATORS)) if (raw[k] !== undefined) store[k] = STORE_VALIDATORS[k](raw[k]);
    let lang = null;
    try { lang = localStorage.getItem(LANG_KEY); } catch (e) { /* 沒有就不存語言 */ }
    return { type: SETTINGS_FILE_TYPE, version: 1, exportedAt: new Date().toISOString(), lang, store };
  }
  // 讀取並驗證設定檔；回傳可套用的 { store, lang, count }
  function parseSettingsFile(text) {
    let data;
    try { data = JSON.parse(text); } catch (e) { throw new Error(window.I18N.t('set.err.file')); }
    if (!data || data.type !== SETTINGS_FILE_TYPE || !data.store || typeof data.store !== 'object' || Array.isArray(data.store)) throw new Error(window.I18N.t('set.err.file'));
    const store = {};
    for (const k of Object.keys(STORE_VALIDATORS)) {
      if (data.store[k] === undefined) continue;
      try { store[k] = STORE_VALIDATORS[k](data.store[k]); } catch (e) { /* 這一項壞掉就略過 */ }
    }
    const lang = window.I18N.LANGS.some(l => l[0] === data.lang) ? data.lang : null;
    const count = Object.keys(store).length + (lang ? 1 : 0);
    if (!count) throw new Error(window.I18N.t('set.err.none'));
    return { store, lang, count };
  }
  function hasUnsavedTrees() {
    try { return synthesisTabs.some(tab => tab.rootPetName); } catch (e) { return false; }
  }
  function setupSettingsIO() {
    const overlay = document.createElement('div');
    overlay.id = 'settings-io-overlay';
    overlay.className = 'modal-overlay hidden';
    overlay.innerHTML = `
      <div class="export-modal-dialog">
        <div class="export-modal-header">
          <h4><i class="bi bi-gear"></i> <span data-i18n="set.title">使用者設定</span></h4>
          <button id="btn-settings-close" class="modal-close-btn">&times;</button>
        </div>
        <div class="export-modal-body">
          <div class="export-note"><i class="bi bi-info-circle"></i> <span data-i18n="set.note">設定包含價格表、常用公式與路線、各種別名、便利貼與視窗位置、動效與介面偏好、語言；不包含合成樹與做寵進度（請用「儲存檔案」）。設定只存在這個瀏覽器裡，換瀏覽器或清除瀏覽器資料就會消失，建議匯出備份。</span></div>
          <div class="form-group">
            <label data-i18n="set.export.name">檔案名稱：</label>
            <div class="export-name-row">
              <input type="text" id="settings-export-name" class="export-name-input" maxlength="150" autocomplete="off">
              <span class="export-name-ext">.json</span>
            </div>
            <button id="btn-settings-export" class="action-btn settings-io-btn"><i class="bi bi-box-arrow-up"></i> <span data-i18n="set.export.btn">匯出設定檔</span></button>
          </div>
          <div class="form-group">
            <label data-i18n="set.import.h">匯入設定：</label>
            <div class="export-note" data-i18n="set.import.desc">選擇之前匯出的設定檔（.json）。匯入會取代目前的設定。</div>
            <button id="btn-settings-import" class="action-btn secondary-btn settings-io-btn"><i class="bi bi-box-arrow-in-down"></i> <span data-i18n="set.import.btn">選擇設定檔…</span></button>
            <input type="file" id="settings-import-file" accept=".json,application/json" class="hidden">
          </div>
        </div>
        <div class="export-modal-footer">
          <button id="btn-settings-done" class="action-btn secondary-btn"><span data-i18n="set.close">關閉</span></button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const $ = (id) => document.getElementById(id);
    const nameInput = $('settings-export-name');
    const close = () => overlay.classList.add('hidden');
    const open = () => { nameInput.value = defaultSettingsName(); overlay.classList.remove('hidden'); nameInput.focus(); nameInput.select(); };
    document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#btn-settings-io')) open(); });
    $('btn-settings-close').addEventListener('click', close);
    $('btn-settings-done').addEventListener('click', close);
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !overlay.classList.contains('hidden') && document.getElementById('app-dialog-overlay').classList.contains('hidden')) close(); });
    const dialog = (msg, opt) => (typeof showAppDialog === 'function' ? showAppDialog(msg, opt) : Promise.resolve(true));

    $('btn-settings-export').addEventListener('click', async () => {
      const name = cleanFileName(nameInput.value) || defaultSettingsName();
      if (badFileName(name)) { await dialog(window.I18N.t('set.err.name')); return; }
      const filename = name + '.json';
      try {
        await WebBusy.run('busy.set.export', async () => download(filename, JSON.stringify(buildSettingsFile(), null, 2), 'application/json'));
      } catch (err) { await dialog(err.message); return; }
      await dialog(window.I18N.t('set.export.ok', { name: filename }));
    });

    $('btn-settings-import').addEventListener('click', () => { $('settings-import-file').value = ''; $('settings-import-file').click(); });
    $('settings-import-file').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      let parsed;
      try {
        if (file.size > 2 * 1024 * 1024) throw new Error(window.I18N.t('set.err.big'));
        parsed = parseSettingsFile(await file.text());
      } catch (err) { await dialog(err.message); return; }
      let msg = window.I18N.t('set.import.confirm', { name: file.name, count: parsed.count });
      if (hasUnsavedTrees()) msg += window.I18N.t('set.import.warn.trees');
      if (!(await dialog(msg, { confirm: true, okText: window.I18N.t('set.import.okbtn') }))) return;
      try {
        await WebBusy.run('busy.set.import', async () => {
          const settings = readSettings();
          settings.store = parsed.store;
          writeSettings(settings);
          try {
            if (parsed.lang) localStorage.setItem(LANG_KEY, parsed.lang);
            const m = parsed.store.uiPrefs && parsed.store.uiPrefs.motion;
            if (m) localStorage.setItem('hudMotion', m);
          } catch (err) { /* 語言與動效只是啟動時的快取，存不了也沒關係 */ }
        });
      } catch (err) { await dialog(err.message); return; }
      location.reload();
    });
  }
  setupSettingsIO();

  // ---------- 合成資料存取：選擇儲存或開啟 ----------
  function setupDataIO() {
    const overlay = document.createElement('div');
    overlay.id = 'data-io-overlay';
    overlay.className = 'modal-overlay hidden';
    overlay.innerHTML = `
      <div class="export-modal-dialog">
        <div class="export-modal-header">
          <h4><i class="bi bi-floppy"></i> <span data-i18n="dataio.title">合成資料存取</span></h4>
          <button id="btn-data-io-close" class="modal-close-btn">&times;</button>
        </div>
        <div class="export-modal-body">
          <div class="data-io-choices">
            <button id="btn-data-io-save" class="data-io-choice"><i class="bi bi-floppy"></i><div><b data-i18n="dataio.save">儲存檔案</b><span data-i18n="dataio.save.desc">存成 .json（用來還原進度），或另存為 PDF（只供閱讀保存）</span></div></button>
            <button id="btn-data-io-open" class="data-io-choice"><i class="bi bi-folder2-open"></i><div><b data-i18n="dataio.open">開啟存檔</b><span data-i18n="dataio.open.desc">讀回先前儲存的 .json，還原成合成樹頁籤</span></div></button>
          </div>
        </div>
        <div class="export-modal-footer">
          <button id="btn-data-io-cancel" class="action-btn secondary-btn"><span data-i18n="set.close">關閉</span></button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const close = () => overlay.classList.add('hidden');
    const trigger = (id) => { close(); const el = document.getElementById(id); if (el) el.click(); };
    document.addEventListener('click', (e) => { if (e.target.closest && e.target.closest('#btn-data-io')) { overlay.classList.remove('hidden'); document.getElementById('btn-data-io-save').focus(); } });
    document.getElementById('btn-data-io-close').addEventListener('click', close);
    document.getElementById('btn-data-io-cancel').addEventListener('click', close);
    document.getElementById('btn-data-io-save').addEventListener('click', () => trigger('btn-save-file'));
    document.getElementById('btn-data-io-open').addEventListener('click', () => trigger('btn-open-file'));
    overlay.addEventListener('mousedown', (e) => { if (e.target === overlay) close(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !overlay.classList.contains('hidden')) close(); });
  }
  setupDataIO();

  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const el = document.createElement('script');
      el.src = src; el.onload = resolve; el.onerror = () => reject(new Error('無法載入 ' + src));
      document.head.appendChild(el);
    });
  }
  // 一鍵產生 PDF：把報表的每個 A4 頁面轉成圖片，組成 PDF 後直接下載（不經過列印視窗）
  async function htmlToPdf(html, filename, onProgress) {
    if (!window.html2canvas) await loadScript('lib/html2canvas.min.js?v=0e0d181362');
    if (!window.jspdf) await loadScript('lib/jspdf.umd.min.js?v=0e0d181362');
    const frame = document.createElement('iframe');
    frame.style.cssText = 'position:fixed;left:-10000px;top:0;width:794px;height:1123px;border:0;background:#fff;';
    frame.srcdoc = html;
    try {
      await new Promise((resolve) => { frame.onload = resolve; document.body.appendChild(frame); });
      const doc = frame.contentDocument;
      for (let i = 0; i < 50 && !doc.querySelector('.page'); i++) await new Promise(r => setTimeout(r, 100));
      const imgs = [...doc.images].filter(i => !i.complete);
      await Promise.race([Promise.all(imgs.map(i => new Promise(r => { i.onload = i.onerror = r; }))), new Promise(r => setTimeout(r, 8000))]);
      try { if (doc.fonts) await doc.fonts.ready; } catch (e) { /* 字型沒載入仍可繼續 */ }
      await new Promise(r => setTimeout(r, 300)); // 等分頁排版完成
      const pages = [...doc.querySelectorAll('.page')];
      if (!pages.length) throw new Error('PDF 版面產生失敗');
      frame.style.height = doc.documentElement.scrollHeight + 'px';
      const pdf = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
      if (onProgress) onProgress(0, pages.length);
      // 頁面轉成圖片後，目錄連結和標題位置要另外寫進 PDF
      const pageOf = (a) => pages.indexOf((doc.getElementById(a.getAttribute('href').slice(1)) || frame).closest('.page')) + 1;
      for (let i = 0; i < pages.length; i++) {
        const canvas = await window.html2canvas(pages[i], { scale: 2, useCORS: true, backgroundColor: '#ffffff', logging: false });
        if (i) pdf.addPage();
        pdf.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', 0, 0, 210, 297, undefined, 'FAST');
        const box = pages[i].getBoundingClientRect(), mm = 210 / box.width;
        for (const a of pages[i].querySelectorAll('a[href^="#"]')) {
          const r = a.getBoundingClientRect(), to = pageOf(a);
          if (to && r.width) pdf.link((r.left - box.left) * mm, (r.top - box.top) * mm, r.width * mm, r.height * mm, { pageNumber: to });
        }
        if (onProgress) onProgress(i + 1, pages.length);
        await new Promise(r => setTimeout(r, 0)); // 讓畫面有機會更新
      }
      // 書籤：目錄頁本身，加上目錄裡的每一項（子樹的章節收在該章底下）
      const toc = doc.querySelector('.toc-title');
      if (toc) pdf.outline.add(null, toc.textContent.trim(), { pageNumber: pages.indexOf(toc.closest('.page')) + 1 });
      let chapter = null;
      for (const a of doc.querySelectorAll('.toc td:first-child a')) {
        const to = pageOf(a), sub = a.closest('tr').classList.contains('toc-sub');
        if (!to) continue;
        const node = pdf.outline.add(sub ? chapter : null, a.textContent.trim(), { pageNumber: to });
        if (!sub) chapter = node;
      }
      pdf.setDisplayMode(null, null, 'UseOutlines'); // 開檔時直接顯示書籤欄
      pdf.save(filename);
    } finally { frame.remove(); }
  }
  async function exportFile({ filename, format, htmlContent, csvContent, embedData }) {
    try {
      if (typeof filename !== 'string' || !/^[^\\/:*?"<>|]{1,200}\.(pdf|csv|json)$/i.test(filename)) throw new Error('檔名不可包含 \\ / : * ? " < > | 等字元');
      if (format === 'json') {
        if (typeof embedData !== 'string') throw new Error('沒有可儲存的資料');
        await WebBusy.run('busy.save', async () => download(filename, embedData, 'application/json'));
        return { success: true, kind: 'json', name: filename };
      }
      if (format === 'pdf') {
        // PDF 沒有還原資料，僅供閱讀與保存；產生失敗時退回瀏覽器的列印視窗
        try { await WebBusy.run('busy.pdf', (progress) => htmlToPdf(htmlContent, filename, progress)); } catch (e) { console.error('PDF 產生失敗，改用列印視窗', e); await printHtml(htmlContent); }
        return { success: true, kind: 'pdf', name: filename };
      }
      const dataLine = embedData ? `\r\nMIXTREE_DATA,${btoa(String.fromCharCode(...new TextEncoder().encode(embedData)))}` : '';
      await WebBusy.run('busy.save', async () => download(filename, '\ufeff' + csvContent + dataLine, 'text/csv;charset=utf-8'));
      return { success: true, filePath: `${filename}（瀏覽器的下載資料夾）` };
    } catch (err) {
      console.error('Export error:', err);
      return { success: false, error: err.message };
    }
  }

  // ---------- 通道 ----------
  const OUTPUT_INFO = { dir: '瀏覽器的下載資料夾', isDefault: true };
  const handlers = {
    'load-app-data': () => loadAppData().catch(e => {
      console.error('資料載入失敗', e);
      const bar = document.createElement('div');
      bar.style.cssText = 'position:fixed;inset:0 0 auto 0;z-index:99999;background:#7f1d1d;color:#fff;padding:14px;text-align:center;font:15px sans-serif';
      bar.textContent = `資料載入失敗：${e.message}。請重新整理頁面；若持續發生，請清除瀏覽器快取後再試。`;
      document.body.appendChild(bar);
      throw e;
    }),
    'get-output-dir': () => OUTPUT_INFO,
    'choose-output-dir': () => OUTPUT_INFO,
    'reset-output-dir': () => OUTPUT_INFO,
    'output-file-exists': () => false,
    'export-file': (payload) => exportFile(payload || {}),
    'store-get': (key) => (STORE_VALIDATORS[key] ? STORE_VALIDATORS[key](readStore()[key]) : null),
    'store-set': (key, value) => {
      if (!STORE_VALIDATORS[key]) return null;
      const settings = readSettings();
      const store = readStore();
      store[key] = STORE_VALIDATORS[key](value);
      settings.store = store;
      writeSettings(settings);
      return store[key];
    }
  };

  const unavailable = () => { throw new Error('網頁版不提供檔案存取'); };
  window.nativeApi = {
    invoke: (channel, ...args) => (handlers[channel]
      ? Promise.resolve().then(() => handlers[channel](...args))
      : Promise.reject(new Error(`不允許的通道：${channel}`))),
    fs: { existsSync: () => false, readFileSync: unavailable, readdirSync: unavailable, mkdirSync: unavailable, writeFileSync: unavailable },
    watch: () => {}
  };
  window.IS_WEB_VERSION = true;
  // 請瀏覽器盡量不要清掉使用者的進度（被拒絕也沒關係）
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) { /* 忽略 */ }
})();

// 寵物圖載入失敗時自動重試（連線不穩的地區常見）：隔 1、3、8 秒各再抓一次，
// 都失敗才交回原本的備用圖處理。只管網站自己的 database/photo 圖片
(() => {
  const IMG_RETRY_WAIT = [1000, 3000, 8000];
  const state = new WeakMap(); // img → { url, n }
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG') return;
    const src = img.getAttribute('src') || '';
    if (!src.startsWith('database/photo/')) return;
    const url = src.split('?')[0];
    let s = state.get(img);
    if (!s || s.url !== url) state.set(img, s = { url, n: 0 });
    if (s.n >= IMG_RETRY_WAIT.length) return; // 放行：讓原本的 onerror 換備用圖
    e.stopImmediatePropagation();
    const n = ++s.n;
    setTimeout(() => {
      if ((img.getAttribute('src') || '').split('?')[0] === url) img.src = url + '?retry=' + n; // 期間換了圖就不動
    }, IMG_RETRY_WAIT[n - 1]);
  }, true);
})();
