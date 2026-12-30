// -------------------------------------------------------------
// 聖誕節動效（網頁版專用，最後載入）：黑夜背景、飄雪、物件上的積雪、滑鼠撥雪、和其他動效互動
// 只讀畫面位置、只畫在畫布上，不改任何元素、不擋操作。要下架：build-web.mjs 拿掉 snow 那一段即可
// 雪只在動效「全開」時播放；精簡／關閉只留靜止的夜空
// -------------------------------------------------------------
(() => {
  const root = document.documentElement;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const snowOn = () => root.dataset.motion === 'full' && !reduced.matches && !document.hidden;
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  // 會積雪的物件（看得到的上緣才積）
  const SURFACES = [
    '.app-header', '.logo-wrapper', '.header-btn > button', '.nav-btn',
    '.monster-card', '.materials-panel', '.fusion-tabs-bar', '.race-tab', '.page-btn',
    '.canvas-btn', '.btn-export', '.action-btn', '.secondary-btn', '.tree-node-circle', '.tree-note',
    '.map-npc-card', // 清單的每一列不積雪（一排排白線看了眼花）
    '.detail-pill', '.sub-window', '.modal-overlay > *', '.sub-manager', '.pm-nav', '.track-nav',
    '.hud-minimap', '.m-ball', '.m-seg', 'select'
  ].join(',');
  const MAX_SURFACES = 170, STEP = 4, MAX_CLUMPS = 700;
  // 堆積速度：兩個數字越小堆越慢（目前約 1 分鐘積滿）
  const DRIFT = 0.008, LANDING = 0.02;

  const layer = (id) => {
    const cv = document.createElement('canvas');
    cv.id = id;
    cv.setAttribute('aria-hidden', 'true');
    document.body.appendChild(cv);
    return { cv, g: cv.getContext('2d') };
  };
  const sky = layer('snow-sky');   // 所有內容後面
  const top = layer('snow-front'); // 所有內容上面（不吃滑鼠）

  let W = 0, H = 0, dpr = 1;
  let stars = [], back = [], flakes = [], clumps = [];
  let meteor = null, nextMeteor = 4000;
  const piles = new Map(); // 元素 → 積雪
  const mouse = { x: -999, y: -999, vx: 0, vy: 0, t: 0 };

  // ---------- 夜空 ----------
  const night = document.createElement('canvas'); // 不動的部分先畫好
  function paintNight() {
    night.width = sky.cv.width; night.height = sky.cv.height;
    const g = night.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const f = g.createLinearGradient(0, 0, 0, H);
    f.addColorStop(0, '#010208'); f.addColorStop(0.6, '#040a18'); f.addColorStop(1, '#0b1830');
    g.fillStyle = f; g.fillRect(0, 0, W, H);
    const mx = W * 0.83, my = Math.max(150, H * 0.3); // 月亮與月暈
    const halo = g.createRadialGradient(mx, my, 10, mx, my, 210);
    halo.addColorStop(0, 'rgba(191, 219, 254, 0.28)'); halo.addColorStop(1, 'rgba(191, 219, 254, 0)');
    g.fillStyle = halo; g.fillRect(mx - 210, my - 210, 420, 420);
    g.fillStyle = '#e8f1ff'; g.beginPath(); g.arc(mx, my, 24, 0, 7); g.fill();
    g.fillStyle = 'rgba(148, 170, 205, 0.35)';
    [[-8, -5, 6], [7, 8, 4], [6, -10, 3]].forEach(([x, y, r]) => { g.beginPath(); g.arc(mx + x, my + y, r, 0, 7); g.fill(); });
    // 銀河：斜斜一條淡淡的光帶，裡面撒細星
    g.save();
    g.translate(W * 0.45, H * 0.38); g.rotate(-0.42);
    const len = Math.hypot(W, H);
    [[0, 130, 'rgba(129, 140, 248, 0.10)'], [-30, 70, 'rgba(147, 197, 253, 0.11)'], [45, 55, 'rgba(192, 132, 252, 0.08)']].forEach(([dy, half, color]) => {
      const band = g.createLinearGradient(0, dy - half, 0, dy + half);
      band.addColorStop(0, 'rgba(0, 0, 0, 0)'); band.addColorStop(0.5, color); band.addColorStop(1, 'rgba(0, 0, 0, 0)');
      g.fillStyle = band; g.fillRect(-len / 2, dy - half, len, half * 2);
    });
    for (let k = Math.round(len * 0.9); k > 0; k--) {
      g.fillStyle = `rgba(226, 240, 255, ${rand(0.3, 0.85)})`;
      g.fillRect(rand(-len / 2, len / 2), (rand(-1, 1) + rand(-1, 1)) * 55, 1, 1);
    }
    g.restore();
    // 滿天的小星星（不閃的先畫好）
    for (let k = Math.round(W * H / 2600); k > 0; k--) {
      g.fillStyle = `rgba(${Math.random() < 0.15 ? '253, 230, 190' : '219, 234, 254'}, ${rand(0.45, 1)})`;
      const s = Math.random() < 0.08 ? 1.8 : 1;
      g.fillRect(rand(0, W), rand(0, H * 0.92), s, s);
    }
    // 遠處雪丘與樹影
    const hill = (base, amp, phase, color) => {
      g.fillStyle = color; g.beginPath(); g.moveTo(0, H);
      for (let x = 0; x <= W + 20; x += 20) g.lineTo(x, H - base - Math.sin(x / 190 + phase) * amp - Math.sin(x / 71 + phase * 2) * amp * 0.3);
      g.lineTo(W, H); g.fill();
    };
    hill(70, 24, 1.3, '#0c1a33');
    g.fillStyle = '#06101f';
    for (let x = rand(0, 40); x < W; x += rand(28, 90)) {
      const h = rand(30, 80), y = H - 34 - rand(0, 26);
      for (let k = 0; k < 3; k++) {
        const t = y - h + k * h * 0.24, half = h * (0.14 + k * 0.07);
        g.beginPath(); g.moveTo(x, t); g.lineTo(x + half, t + h * 0.42); g.lineTo(x - half, t + h * 0.42); g.fill();
      }
    }
    hill(30, 16, 4.1, '#142744');
  }
  function drawSky(now) {
    const g = sky.g;
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.drawImage(night, 0, 0);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.fillStyle = '#dbeafe';
    stars.forEach(s => { // 會閃的星星；大顆的帶光暈和十字星芒
      const a = 0.55 + 0.45 * Math.abs(Math.sin(now / s.p + s.o));
      g.globalAlpha = a;
      if (!s.big) { g.fillRect(s.x, s.y, s.s, s.s); return; }
      g.drawImage(dot, s.x - 5, s.y - 5, 10, 10);
      g.globalAlpha = a * 0.55;
      const len = 4 + 6 * a;
      g.fillRect(s.x - len, s.y - 0.5, len * 2, 1); g.fillRect(s.x - 0.5, s.y - len, 1, len * 2);
    });
    // 偶爾劃過一顆流星
    if (snowOn() && !meteor && now > nextMeteor) { meteor = { x: rand(W * 0.2, W), y: rand(0, H * 0.35), t: now }; nextMeteor = now + rand(5000, 12000); }
    if (meteor) {
      const k = (now - meteor.t) / 900;
      if (k >= 1) meteor = null;
      else {
        const x = meteor.x - 320 * k, y = meteor.y + 150 * k, tail = g.createLinearGradient(x, y, x + 90, y - 42);
        tail.addColorStop(0, 'rgba(240, 249, 255, 0.95)'); tail.addColorStop(1, 'rgba(147, 197, 253, 0)');
        g.globalAlpha = Math.sin(Math.PI * k);
        g.strokeStyle = tail; g.lineWidth = 1.6; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 90, y - 42); g.stroke();
      }
    }
    g.globalAlpha = 1;
  }

  // ---------- 雪花 ----------
  const dot = document.createElement('canvas');
  dot.width = dot.height = 32;
  {
    const g = dot.getContext('2d'), f = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    f.addColorStop(0, 'rgba(255,255,255,1)'); f.addColorStop(0.45, 'rgba(235,245,255,0.85)'); f.addColorStop(1, 'rgba(219,234,254,0)');
    g.fillStyle = f; g.fillRect(0, 0, 32, 32);
  }
  const newFlake = (far, y) => ({ x: rand(0, W), y: y === undefined ? rand(-40, -5) : y, r: far ? rand(0.8, 2.2) : rand(1.6, 3.8), v: far ? rand(24, 50) : rand(55, 115), o: rand(0, 6.28), dx: 0, dy: 0 });

  function resize() {
    W = innerWidth; H = innerHeight; dpr = Math.min(1.5, devicePixelRatio || 1);
    [sky, top].forEach(({ cv }) => {
      cv.width = Math.ceil(W * dpr); cv.height = Math.ceil(H * dpr);
      cv.style.width = W + 'px'; cv.style.height = H + 'px'; // 要和座標同寬：被捲軸擠窄的話，雪會整片往左偏
    });
    const n = Math.min(1, W * H / (1400 * 850));
    stars = Array.from({ length: Math.round(70 + 130 * n) }, (_, k) => ({ x: rand(0, W), y: rand(0, H * 0.85), big: k % 11 === 0, s: Math.random() < 0.25 ? 2 : 1.3, p: rand(600, 2200), o: rand(0, 6) }));
    back = Array.from({ length: Math.round(70 + 130 * n) }, () => newFlake(true, rand(0, H)));
    flakes = Array.from({ length: Math.round(55 + 105 * n) }, () => newFlake(false, rand(-H, 0)));
    paintNight();
    drawSky(0);
  }

  // 被撥掉、震掉、炸開的雪
  function spray(x, y, amount, vx, vy, melt) {
    for (let k = Math.ceil(amount / 3); k > 0 && clumps.length < MAX_CLUMPS; k--) {
      clumps.push({ x: x + rand(-2, 2), y: y - rand(0, amount), vx: vx * 0.35 + rand(-14, 14), vy: vy * 0.3 + rand(-18, 8), r: rand(1.2, Math.min(3.6, 1.4 + amount / 4)), life: rand(1.2, 2.4), melt });
    }
  }

  // ---------- 積雪 ----------
  function measure(p) {
    const r = p.el.getBoundingClientRect();
    p.r = r;
    return r;
  }
  function shape(p, r) { // 寬度或圓角變了：重新分欄，舊的雪按比例搬過去
    const n = Math.max(2, Math.ceil(r.width / STEP));
    const old = p.cols;
    p.cols = new Float32Array(n);
    p.vis = new Uint8Array(n);
    if (old) for (let i = 0; i < n; i++) p.cols[i] = old[Math.floor(i * old.length / n)];
    p.w = r.width;
    const cs = getComputedStyle(p.el);
    const rad = cs.borderTopLeftRadius;
    p.rad = Math.min(rad.endsWith('%') ? r.width * parseFloat(rad) / 100 : parseFloat(rad) || 0, r.width / 2, r.height / 2);
    p.round = p.rad >= Math.min(r.width, r.height) * 0.45 && Math.abs(r.width - r.height) < 3;
    p.max = p.round ? clamp(r.width / 8, 3, 7) : clamp(Math.min(r.width / 10, r.height / 5), 2.5, 6.5);
  }
  const localX = (p, i) => p.round ? p.w / 2 + (i - (p.cols.length - 1) / 2) * STEP : Math.min((i + 0.5) * STEP, p.w);
  function baseY(p, i) { // 圓角與圓形頭像：雪跟著弧線
    const x = clamp(localX(p, i), 0, p.w), d = Math.min(x, p.w - x), R = p.rad;
    return p.r.top + 1 + (d < R ? R - Math.sqrt(Math.max(0, R * R - (R - d) * (R - d))) : 0);
  }
  const centerX = (p, i) => p.r.left + localX(p, i);
  function add(p, i, amount) {
    const c = p.cols, n = c.length;
    if (p.round) { // 圓形：不管落在哪，都從中心往左右平均長高
      for (let j = 0; j < n; j++) {
        const off = Math.abs(localX(p, j) - p.w / 2) / (p.w * 0.36), dome = off < 1 ? Math.sqrt(1 - off * off) : 0;
        if (c[j] < p.max * dome) c[j] = Math.min(p.max * dome, c[j] + amount * 0.2 * dome);
      }
      return;
    }
    [[-2, 0.15], [-1, 0.55], [0, 1], [1, 0.55], [2, 0.15]].forEach(([k, f]) => {
      const j = i + k;
      if (j < 0 || j >= n) return;
      const edge = Math.min(1, (Math.min(j, n - 1 - j) + 1) / 3); // 兩端薄一點
      const patch = p.w > 160 ? clamp(0.55 + 0.9 * Math.sin(j * 0.09 + p.w), 0, 1) : 1; // 長條邊緣分成一段一段，不要整條白線
      const cap = p.max * patch * edge * (0.72 + 0.18 * Math.sin(j * 0.55 + p.w) + 0.1 * Math.sin(j * 1.7 + p.rad)); // 雪面高低起伏，不會像蓋子一樣平
      if (c[j] < cap) c[j] = Math.min(cap, c[j] + amount * f);
    });
  }

  // 上緣有沒有被別的東西蓋住（彈窗、下拉選單、捲出清單、掃描中還沒畫出來的部分都算）
  function probe(p) {
    const n = p.cols.length, stride = p.round ? n : 5; // 圓形只量正上方一次，左右才不會缺一邊
    if (p.el.checkVisibility && !p.el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) { p.vis.fill(0); return; }
    for (let i = 0; i < n; i += stride) {
      const mid = p.round ? Math.floor(n / 2) : Math.min(n - 1, i + 2), x = centerX(p, mid), y = baseY(p, mid) + 2;
      let ok = 0;
      if (x >= 0 && x < W && y >= 0 && y < H) {
        const hit = document.elementFromPoint(x, y);
        ok = hit && (hit === p.el || p.el.contains(hit)) ? 1 : 0;
      }
      p.vis.fill(ok, i, Math.min(n, i + stride));
    }
  }

  // 量遮擋要問瀏覽器「這一點是誰」，畫面元素多時一次就要好幾毫秒：限制花費（約 3% 時間），輪流量
  let budget = 8, cursor = 0;
  function probeSome(dt) {
    budget = Math.min(8, budget + dt * 30);
    const list = [...piles.values()].filter(p => p.cols && p.el.isConnected);
    const one = (p) => { const t = performance.now(); probe(p); p.stale = false; budget -= performance.now() - t; };
    for (const p of list) { if (budget <= 0) return; if (p.stale) one(p); } // 新出現、移動過的先量
    for (let n = Math.ceil(list.length / 8); n > 0 && budget > 0; n--) one(list[cursor++ % list.length]);
  }

  function visibleSurfaces() {
    const out = [];
    for (const el of document.querySelectorAll(SURFACES)) {
      if (el.closest('.view-header, .detail-header-row')) continue; // 標題列那一排不積雪（太礙眼）
      if (el.closest('.pm-work-wrapper') || el.classList.contains('pm-mat-circle')) continue; // 做寵神器公式區、清單裡的小圖示：列表型的不積雪
      const r = el.getBoundingClientRect();
      if (r.width < 16 || r.height < 10 || r.bottom < 4 || r.top > H - 4 || r.right < 4 || r.left > W - 4 || r.top < 0) continue;
      out.push([el, r]);
      if (out.length >= MAX_SURFACES) break;
    }
    return out;
  }
  // 整理清單：新物件加入；畫面重畫換了元素但位置沒變的，雪搬過去；真的不見的，雪掉下來
  function rescan() {
    const found = visibleSurfaces(), keep = new Set(found.map(f => f[0]));
    const orphans = [];
    for (const [el, p] of piles) if (!keep.has(el)) { orphans.push(p); piles.delete(el); }
    const redrawing = !!document.querySelector('.hud-scanner');
    for (const [el, r] of found) {
      if (piles.has(el)) continue;
      if (redrawing && el.closest(REDRAWN)) continue; // 描繪重畫中：畫完才開始積，雪不會跟著內容一起被畫出來
      const k = orphans.findIndex(o => o.r && o.cls === el.className && Math.abs(o.r.left - r.left) < 3 && Math.abs(o.r.top - r.top) < 3);
      const p = k >= 0 ? orphans.splice(k, 1)[0] : { cols: null };
      p.el = el; p.cls = el.className; p.r = r;
      shape(p, r);
      p.stale = true;
      piles.set(el, p);
    }
    piles.forEach(({ cols: c }) => { // 雪面稍微攤平，才不會一撮一撮
      for (let i = 1; i < c.length - 1; i++) if (c[i] > 0.35) c[i] += Math.max(0, (c[i - 1] + c[i + 1]) / 2 - c[i]) * 0.25; // 只填低處，不削掉高處
    });
    orphans.forEach(p => { // 切頁、關視窗、節點收合
      if (!p.cols) return;
      for (let i = 0; i < p.cols.length; i += 2) if (p.cols[i] > 1.5 && p.vis[i]) spray(centerX(p, i), baseY(p, i), p.cols[i], 0, 30);
    });
  }

  // ---------- 打掉積雪 ----------
  // 圓形範圍：雪往外飛
  function blast(x, y, radius, power, melt) {
    piles.forEach(p => {
      const r = p.r;
      if (x < r.left - radius || x > r.right + radius || y < r.top - radius - 14 || y > r.top + radius + 14) return;
      for (let i = 0; i < p.cols.length; i++) {
        const h = p.cols[i];
        if (h < 0.4 || !p.vis[i]) continue;
        const cx = centerX(p, i), cy = baseY(p, i) - h / 2, d = Math.hypot(cx - x, cy - y);
        if (d > radius) continue;
        const take = h * Math.min(1, 1.4 * (1 - d / radius) + 0.25);
        p.cols[i] = h - take;
        spray(cx, cy, take, (cx - x) / (d || 1) * power, (cy - y) / (d || 1) * power - 40, melt);
      }
    });
    const push = (f) => {
      const dx = f.x - x, dy = f.y - y, d = Math.hypot(dx, dy);
      if (d < radius * 1.3 && d > 0.5) { f.dx += dx / d * power * 0.7; f.dy += dy / d * power * 0.7; }
    };
    flakes.forEach(push);
  }
  // 矩形範圍：frac＝掉多少比例
  function knock(r, frac, vx, vy, melt) {
    piles.forEach(p => {
      if (p.r.right < r.left || p.r.left > r.right || p.r.top < r.top - 16 || p.r.top > r.bottom + 4) return;
      for (let i = 0; i < p.cols.length; i++) {
        const h = p.cols[i], x = centerX(p, i);
        if (h < 0.4 || x < r.left || x > r.right || !p.vis[i]) continue;
        p.cols[i] = h * (1 - frac);
        if (i % 2 === 0) spray(x, baseY(p, i), h * frac * 1.6, vx + rand(-20, 20), vy, melt);
      }
    });
    flakes.forEach(f => { if (f.x > r.left && f.x < r.right && f.y > r.top && f.y < r.bottom) { f.dx += vx; f.dy += vy; } });
  }

  // 滑鼠、手指撥雪：沿著移動路徑掃掉
  function sweep(x, y) {
    const now = performance.now();
    const gap = now - mouse.t;
    const fresh = gap < 120 && mouse.t;
    const px = fresh ? mouse.x : x, py = fresh ? mouse.y : y;
    const vx = fresh ? (x - px) / Math.max(8, gap) * 1000 : 0, vy = fresh ? (y - py) / Math.max(8, gap) * 1000 : 0;
    Object.assign(mouse, { x, y, vx, vy, t: now });
    if (!snowOn()) return;
    const len = Math.hypot(x - px, y - py);
    if (len < 1) return;
    const sx = clamp(vx * 0.22, -260, 260), sy = clamp(vy * 0.16, -220, 160);
    const R = 17;
    piles.forEach(p => {
      const r = p.r;
      if (Math.max(x, px) < r.left - R || Math.min(x, px) > r.right + R || Math.max(y, py) < r.top - 30 || Math.min(y, py) > r.top + p.rad + R) return;
      for (let i = 0; i < p.cols.length; i++) {
        const h = p.cols[i];
        if (h < 0.4 || !p.vis[i]) continue;
        const cx = centerX(p, i), cy = baseY(p, i) - h / 2;
        const t = clamp(((cx - px) * (x - px) + (cy - py) * (y - py)) / (len * len), 0, 1);
        if (Math.hypot(cx - px - (x - px) * t, cy - py - (y - py) * t) > R) continue;
        p.cols[i] = 0;
        spray(cx, cy, h, sx, sy - 30);
      }
    });
    flakes.forEach(f => { if (Math.hypot(f.x - x, f.y - y) < 46) { f.dx += sx * 0.35; f.dy += sy * 0.35; } });
  }
  addEventListener('pointermove', (e) => sweep(e.clientX, e.clientY), { passive: true, capture: true });
  addEventListener('touchmove', (e) => { const t = e.touches[0]; if (t) sweep(t.clientX, t.clientY); }, { passive: true, capture: true });
  addEventListener('pointerdown', (e) => { if (snowOn()) blast(e.clientX, e.clientY, 26, 110); }, { passive: true, capture: true });

  // 切功能、換種族、換頁：舊畫面的雪當場掉光，不留在原地
  const REDRAWN = '.main-content, .modal-overlay';
  function dropContent() {
    for (const [el, p] of piles) {
      if (!el.closest(REDRAWN)) continue;
      for (let i = 0; i < p.cols.length; i += 3) if (p.cols[i] > 1.5 && p.vis[i]) spray(centerX(p, i), baseY(p, i), p.cols[i], 0, 60);
      piles.delete(el);
    }
  }
  addEventListener('click', (e) => {
    if (snowOn() && e.target.closest && e.target.closest('.nav-btn:not(.active), .race-tab:not(.active), .page-btn:not(.disabled), #btn-detail-back, #btn-map-detail-back')) {
      dropContent();
      scanAt = performance.now() - 300; // 約 0.1 秒後重新收集新畫面的物件
    }
  }, true);

  // ---------- 和其他動效互動 ----------
  const later = (ms, fn) => setTimeout(() => { if (snowOn()) fn(); }, ms);
  const centre = (r) => [r.left + r.width / 2, r.top + r.height / 2];
  const REACT = {
    'track-stars': (r) => blast(...centre(r), 110, 260),                 // 打勾的星星
    'track-shards': (r) => knock(r, 1, 0, 60),                           // 碎裂的那一列
    'track-frame': (r) => {                                              // 整批合好：框光往上融雪，接著三朵煙火
      knock(r, 0.6, 0, -20, true);
      later(780, () => blast(r.left + r.width / 2, r.top + 30, 230, 380, true));
      later(960, () => blast(r.left + r.width / 2 - 180, r.top + 80, 160, 300, true));
      later(1100, () => blast(r.left + r.width / 2 + 180, r.top + 66, 160, 300, true));
    },
    'track-holo': (r) => [0, 140, 300, 470].forEach((ms, k) => later(ms, () => knock(r, 0.32, k % 2 ? 190 : -190, 10))), // 訊號不穩：左右抖落
    'track-ghost': (r) => knock(r, 1, 0, -80),                           // 換批
    'note-burn': (r) => [0, 220, 440, 660].forEach((ms, k) => later(ms, () => // 便利貼燒掉：雪由右往左融化
      knock({ left: r.right - r.width * (k + 1) / 4, right: r.right - r.width * k / 4, top: r.top - 4, bottom: r.bottom }, 1, 20, -30, true))),
    'gp-door': (r) => { knock(r, 1, 0, 20); later(800, () => { blast(r.left, r.top + 20, 90, 200); blast(r.right, r.top + 20, 90, 200); }); }, // 暗門轉動、撞上門框
    'motion-stage': (r) => { if (r.width * r.height < W * H * 0.7) [80, 300, 520].forEach((ms) => later(ms, () => knock(r, 0.45, rand(-60, 60), -110, true))); }, // 六角晶格由上往下亮起
    'hud-ring': (r, el) => {                                             // 合成樹完成波紋、定位雷達
      const [x, y] = centre(r);
      if (el.classList.contains('find')) later(450, () => blast(x, y, 100, 220)); else blast(x, y, 90, 240);
    },
    'hud-ghost': (r) => blast(...centre(r), 50, 120)                     // 收合吸回父節點
  };
  new MutationObserver((list) => {
    if (!snowOn()) return;
    for (const m of list) for (const el of m.addedNodes) {
      if (el.nodeType !== 1 || !el.classList) continue;
      for (const name in REACT) {
        if (!el.classList.contains(name)) continue;
        requestAnimationFrame(() => { if (el.isConnected) REACT[name](el.getBoundingClientRect(), el); });
      }
    }
  }).observe(document.body, { childList: true, subtree: true });

  // 掃描線（切頁、換頁、開資料、加入合成樹）：掃到的雪被推走並融化
  const ringSize = new WeakMap();
  const scannerHosts = document.getElementsByClassName('hud-scanner');
  function scanners() {
    if (!scannerHosts.length) return;
    document.querySelectorAll('.hud-scanner > i').forEach(beam => {
      const host = beam.parentElement, r = beam.getBoundingClientRect(), h = host.getBoundingClientRect();
      if (host.classList.contains('hud-scanner-radial')) {
        const radius = r.width / 2, was = ringSize.get(beam) || 0;
        ringSize.set(beam, radius);
        const [x, y] = centre(r);
        piles.forEach(p => {
          for (let i = 0; i < p.cols.length; i++) {
            const v = p.cols[i];
            if (v < 0.4) continue;
            const cx = centerX(p, i), cy = baseY(p, i), d = Math.hypot(cx - x, cy - y);
            if (d <= was || d > radius) continue;
            p.cols[i] = v * 0.2;
            if (i % 2 === 0 && p.vis[i]) spray(cx, cy, v, (cx - x) / (d || 1) * 170, (cy - y) / (d || 1) * 170, true);
          }
        });
        return;
      }
      if (host.classList.contains('hud-scanner-ttb')) knock({ left: h.left, right: h.right, top: r.top - 26, bottom: r.top + 14 }, 0.55, 0, 40, true);
      else {
        const x = r.left, dir = host.classList.contains('hud-scanner-ltr') ? 1 : -1;
        knock({ left: x - 16, right: x + 16, top: h.top, bottom: h.bottom }, 0.55, dir * 130, -20, true);
      }
    });
  }

  // ---------- 主迴圈 ----------
  // 每一格都要查的元素用即時集合：畫面元素很多時，每格 querySelector 整頁找一遍很慢
  const byClass = (name) => document.getElementsByClassName(name);
  const boots = byClass('hud-boot'), scans = byClass('hud-scanner'), coverSets = ['tip-bubble', 'tip-legend', 'tip-hint', 'hud-card', 'hud-busy'].map(byClass);
  let wasDrawing = false;
  let frame = 0, last = 0, scanAt = 0, cost = 0, scanGap = 400;
  // 大型合成樹顯示中飄雪改為每秒 30 格（照樣飄，只是重畫次數減半）：合成樹很寬時，
  // 全畫面飄雪每秒 60 格再加上持續的頁首動畫，顯示卡來不及會整片閃掉（2026-12-30 實測）
  const BIG_TREE = 150; // 節點數
  const treeBoxes = byClass('tree-nodes-container');
  let big = false, bigAt = -1e9;
  function bigTree(now) {
    if (now - bigAt > 500) {
      bigAt = now;
      big = Array.prototype.some.call(treeBoxes, (c) => c.childElementCount > BIG_TREE && c.checkVisibility && c.checkVisibility({ visibilityProperty: true }));
      root.classList.toggle('fx-big', big); // 頁首動畫跟著降格（render-perf.css）
    }
    return big;
  }
  function tick(now) {
    frame = requestAnimationFrame(tick);
    if (bigTree(now) && now - last < 30) return;
    const began = performance.now();
    const dt = Math.min(0.05, (now - last) / 1000 || 0.016);
    last = now;
    if ([...boots].some(b => !b.classList.contains('out'))) { top.g.clearRect(0, 0, top.cv.width, top.cv.height); return; }
    if (now - scanAt > scanGap) { scanAt = now; const t = performance.now(); rescan(); scanGap = Math.max(400, Math.min(4000, (performance.now() - t) * 30)); } // 收集物件很慢時（畫面元素很多）拉長間隔

    // 跟著物件走（傾斜、滑移、彈窗飛出、拖曳視窗、捲動）；動得太猛雪會震下來
    let gone = false;
    const scanning = scans.length > 0; // 掃描描繪中：內容一塊一塊出現，每格都要重量
    for (const [el, p] of piles) {
      if (!el.isConnected) { gone = true; continue; }
      const was = p.r, r = measure(p);
      if (r.width < 16) { gone = true; p.r = was; continue; }
      const mx = r.left - was.left, my = r.top - was.top, moved = Math.hypot(mx, my);
      if (Math.abs(r.width - p.w) > 3) shape(p, r);
      if (moved > 14) {
        const frac = moved > 60 ? 1 : 0.55;
        for (let i = 0; i < p.cols.length; i++) {
          const h = p.cols[i];
          if (h < 0.6) continue;
          p.cols[i] = h * (1 - frac);
          if (i % 2 === 0 && p.vis[i]) spray(centerX(p, i), baseY(p, i), h * frac, clamp(-mx * 4, -200, 200), clamp(-my * 2, -120, 60));
        }
      }
      if (scanning || moved > 1) p.stale = true;
      // 天上飄下來的雪慢慢堆厚
      if (Math.random() < p.w * dt * DRIFT) add(p, Math.floor(Math.random() * p.cols.length), rand(0.5, 1.3));
    }
    if (gone) scanAt = Math.min(scanAt, now - scanGap); // 下一格重新收集
    probeSome(dt);
    const drawing = scans.length > 0;
    scanners(); // 掃到的雪先被推開
    if (drawing && !wasDrawing) dropContent();
    if (!drawing && wasDrawing) scanAt = 0; // 描繪完成：下一格就重新收集
    wasDrawing = drawing;

    const g = top.g;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    // 遠景的雪畫在內容後面
    const sg = sky.g;
    drawSky(now);
    sg.globalAlpha = 0.6;
    back.forEach(f => {
      f.y += f.v * dt; f.x += Math.sin(now / 900 + f.o) * 8 * dt;
      if (f.y > H) Object.assign(f, newFlake(true));
      sg.drawImage(dot, f.x - f.r, f.y - f.r, f.r * 2, f.r * 2);
    });
    sg.globalAlpha = 1;

    // 前景的雪：落到物件上緣就留下來
    g.globalAlpha = 0.85;
    const list = [...piles.values()];
    flakes.forEach(f => {
      const py = f.y;
      f.dx *= 1 - 2.4 * dt; f.dy *= 1 - 2.4 * dt;
      f.x += (Math.sin(now / 700 + f.o) * 16 + f.dx) * dt;
      f.y += (f.v + f.dy) * dt;
      if (f.y > py) for (const p of list) {
        const r = p.r;
        if (f.x < r.left || f.x > r.right || f.y < r.top - p.max || py > r.top + p.rad) continue;
        const i = Math.min(p.cols.length - 1, Math.floor((f.x - r.left) / STEP));
        const y = baseY(p, i) - p.cols[i];
        if (!p.vis[i] || py > y || f.y < y || Math.random() < 0.35) continue;
        add(p, i, f.r * LANDING);
        Object.assign(f, newFlake(false));
        break;
      }
      if (f.y > H + 8 || f.x < -30 || f.x > W + 30) Object.assign(f, newFlake(false));
      g.drawImage(dot, f.x - f.r * 1.3, f.y - f.r * 1.3, f.r * 2.6, f.r * 2.6);
    });

    // 積雪（不吃滑鼠的浮動框，例如使用說明、節點資訊卡：量不到遮擋，直接避開它們的範圍）
    g.globalAlpha = 1;
    g.save();
    const covers = coverSets.flatMap(set => [...set]).filter(el => !el.classList.contains('hud-busy') || el.classList.contains('show'))
      .map(el => [el, el.getBoundingClientRect()]).filter(([, r]) => r.width);
    if (covers.length) {
      for (const [, r] of covers) { // 一個一個挖掉，重疊的地方也不會又露出來
        g.beginPath(); g.rect(0, 0, W, H); g.rect(r.left, r.top, r.width, r.height); g.clip('evenodd');
      }
    }
    list.forEach(p => {
      const n = p.cols.length;
      let i = 0;
      while (i < n) {
        if (!p.vis[i] || p.cols[i] < 0.35) { i++; continue; }
        let j = i;
        while (j + 1 < n && p.vis[j + 1] && p.cols[j + 1] >= 0.35) j++;
        const pts = [];
        for (let k = i; k <= j; k++) pts.push([centerX(p, k), baseY(p, k), p.cols[k]]);
        const trace = () => {
          const [x0, y0] = pts[0];
          g.beginPath(); g.moveTo(x0 - STEP / 2, y0 + 1);
          pts.forEach(([x, y, h], k) => {
            const next = pts[k + 1];
            if (next) g.quadraticCurveTo(x, y - h, (x + next[0]) / 2, (y - h + next[1] - next[2]) / 2);
            else g.quadraticCurveTo(x, y - h, x + STEP / 2, y + 1);
          });
          for (let k = pts.length - 1; k >= 0; k--) g.lineTo(pts[k][0], pts[k][1] + 1.6);
          g.closePath();
        };
        g.translate(0, 1.6); trace(); g.fillStyle = 'rgba(125, 165, 215, 0.6)'; g.fill(); g.translate(0, -1.6); // 底下的陰影
        trace(); g.fillStyle = '#f4f9ff'; g.fill();
        i = j + 1;
      }
    });

    g.restore();

    // 飛散的雪塊；被動效打到的帶一點青光（融化）
    clumps = clumps.filter(c => {
      c.life -= dt;
      if (c.life <= 0 || c.y > H + 10) return false;
      c.vy += 110 * dt; c.vx *= 1 - 1.3 * dt;
      c.x += c.vx * dt; c.y += c.vy * dt;
      const s = c.r * (c.melt ? Math.min(1, c.life * 1.6) : 1);
      g.globalAlpha = Math.min(1, c.life * 2.2);
      if (c.melt) { g.fillStyle = '#a5f3fc'; g.beginPath(); g.arc(c.x, c.y, s * 0.8, 0, 7); g.fill(); }
      else g.drawImage(dot, c.x - s * 1.4, c.y - s * 1.4, s * 2.8, s * 2.8);
      return true;
    });
    g.globalAlpha = 1;
    cost += (performance.now() - began - cost) * 0.1;
  }

  function run() {
    const on = snowOn();
    top.cv.hidden = !on;
    if (on && !frame) { last = performance.now(); frame = requestAnimationFrame(tick); }
    if (!on && frame) { cancelAnimationFrame(frame); frame = 0; piles.clear(); clumps = []; drawSky(0); }
  }
  resize();
  run();
  addEventListener('resize', resize);
  document.addEventListener('visibilitychange', run);
  root.addEventListener('hud-motion', run);
  reduced.addEventListener('change', run);
  window.loliSnow = { piles, cost: () => cost, amount: () => [...piles.values()].reduce((s, p) => s + p.cols.reduce((a, b) => a + b, 0), 0) };
})();
