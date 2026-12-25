// -------------------------------------------------------------
// 場景動效（在 hud.js 之後載入）：子樹管理器六角晶格展開、便利貼灰飛煙滅、GP 計算器牆壁暗門
// 原則同 hud.js：資料與畫面先更新，這裡只疊裝飾（複本、畫布），不擋操作；只有動效「全開」才播放
// 清單的浮塊特效是純樣式，在 hud.css「浮塊」那一段；公式完成與取消的特效在 hud.js
// -------------------------------------------------------------
(() => {
  const root = document.documentElement;
  const fxOn = () => root.dataset.motion === 'full' && !matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp01 = (v) => Math.max(0, Math.min(1, v));
  // 蓋在畫面上的畫布；draw(g, 毫秒) 回傳 false 就收掉
  function stage(r, z, draw) {
    const cv = document.createElement('canvas'), dpr = Math.min(2, devicePixelRatio || 1);
    cv.className = 'motion-stage';
    cv.setAttribute('aria-hidden', 'true');
    cv.width = Math.ceil(r.width * dpr); cv.height = Math.ceil(r.height * dpr);
    Object.assign(cv.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px`, zIndex: z });
    document.body.appendChild(cv);
    const g = cv.getContext('2d');
    let frame = 0, t0 = 0;
    const stop = () => { cancelAnimationFrame(frame); cv.remove(); };
    const tick = (now) => {
      if (!t0) t0 = now;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, r.width, r.height);
      if (draw(g, now - t0) === false) stop(); else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return stop;
  }

  // ---------- 子樹管理器（寵物合成樹、做寵神器、製作追蹤）：六角晶格由上往下亮起，亮到哪裡畫面就出現到哪裡，帶光粒子 ----------
  const SWEEP = 600, JITTER = 170, GROW = 110, GLOW = 420, HEX_END = 1700; // 掃到底、各格先後錯開、長滿一格、餘光、全部結束（毫秒）
  const running = new WeakMap();
  // 光點圖：先畫好再貼，比每顆都算光暈省
  const glowDots = ['34, 211, 238', '165, 243, 252', '167, 139, 250'].map(c => {
    const cv = document.createElement('canvas'), g = cv.getContext('2d');
    cv.width = cv.height = 32;
    const f = g.createRadialGradient(16, 16, 0, 16, 16, 16);
    f.addColorStop(0, '#fff'); f.addColorStop(0.16, `rgba(${c}, 0.95)`); f.addColorStop(0.42, `rgba(${c}, 0.28)`); f.addColorStop(1, `rgba(${c}, 0)`);
    g.fillStyle = f; g.fillRect(0, 0, 32, 32);
    return cv;
  });
  // 展開用的遮罩：已經亮起的格子才看得到視窗。用遮罩不用裁切（裁切掉的地方點不到，會點到後面的合成樹）
  document.body.insertAdjacentHTML('beforeend', `<svg class="track-glitch-def" aria-hidden="true">${['sub-window', 'pm-nav', 'track-nav', 'pc-window'].map(id =>
    `<mask id="hex-${id}" maskUnits="userSpaceOnUse" x="-50" y="-50" width="6000" height="6000"><path fill="#fff"/></mask>`).join('')}</svg>`);
  const HEX = Array.from({ length: 6 }, (_, k) => [Math.sin(Math.PI / 3 * k), -Math.cos(Math.PI / 3 * k)]); // 尖端朝上，由上方頂點順時針
  const hexPath = (x, y, r) => 'M' + HEX.map(([a, b]) => `${(x + a * r).toFixed(1)} ${(y + b * r).toFixed(1)}`).join('L') + 'Z';
  const hexTo = (g, x, y, r) => { HEX.forEach(([a, b], k) => g[k ? 'lineTo' : 'moveTo'](x + a * r, y + b * r)); g.closePath(); };

  function lattice(win) {
    if (running.has(win)) running.get(win)();
    const box = win.getBoundingClientRect();
    if (!fxOn() || box.width < 40 || box.height < 40) return;
    const w = box.width, h = box.height;
    const R = Math.max(15, Math.sqrt(w * h / 1500)), dx = R * Math.sqrt(3), dy = R * 1.5; // 視窗越大格子越大，格數維持在 600 上下
    const cells = [];
    for (let j = 0; j * dy < h + R; j++) for (let i = 0; i * dx < w + dx; i++) {
      const y = j * dy;
      cells.push({ x: i * dx + (j % 2 ? dx / 2 : 0), y, at: Math.min(1, y / h) * SWEEP + rand(0, JITTER), hot: Math.random() < 0.09, purple: Math.random() < 0.14, open: false });
    }
    // 沿著格線往下跑的光流，跑在亮起的前緣附近
    const runners = Array.from({ length: Math.max(7, Math.round(w / 46)) }, () => {
      let x = Math.round(rand(0, w / dx)) * dx, y = -R;
      const pts = [[x, y]];
      while (y < h) { const d = Math.random() < 0.5 ? 1 : -1; x += d * dx / 2; pts.push([x, y + R / 2], [x, y + dy]); y += dy; }
      return { pts, t0: rand(-20, 130), speed: rand(0.95, 1.25), color: Math.random() < 0.25 ? 2 : 1 };
    });
    const motes = [], moteMax = Math.min(620, Math.round(w * h / 600));
    const spark = (x, y, t, burst) => {
      if (motes.length >= moteMax) return;
      const a = rand(0, 6.28), v = burst ? rand(30, 130) : rand(4, 26);
      motes.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v - rand(8, 42), born: t, life: rand(520, 1150), size: burst ? rand(4, 8) : rand(3.5, 11), wave: rand(0, 6.28), kind: Math.random() < 0.2 ? 2 : Math.random() < 0.5 ? 1 : 0 });
    };

    const hole = document.querySelector(`#hex-${win.id} path`);
    let opened = '';
    hole.setAttribute('d', '');
    win.style.mask = `url(#hex-${win.id})`;

    const PAD = 46;
    let last = 0;
    const stopStage = stage({ left: box.left - PAD, top: box.top - PAD, width: w + PAD * 2, height: h + PAD * 2 }, 1100, (g, t) => {
      if (t > HEX_END) { finish(); return false; }
      const dt = Math.min(0.04, (t - last) / 1000);
      last = t;
      g.translate(PAD, PAD);
      g.save();
      g.beginPath(); g.rect(0, 0, w, h); g.clip();
      // 前緣的光幕
      const front = t / SWEEP * h;
      if (front < h + 90) {
        const f = g.createLinearGradient(0, front - 110, 0, front + 50);
        f.addColorStop(0, 'rgba(34, 211, 238, 0)'); f.addColorStop(0.72, 'rgba(34, 211, 238, 0.2)'); f.addColorStop(1, 'rgba(167, 139, 250, 0)');
        g.fillStyle = f; g.fillRect(0, front - 110, w, 160);
      }
      g.globalCompositeOperation = 'lighter';
      const before = opened.length;
      cells.forEach(c => {
        const age = t - c.at;
        if (age <= 0) return;
        const tint = c.purple ? '167, 139, 250' : '34, 211, 238';
        if (age < GROW) { // 由中心長出來
          g.beginPath(); hexTo(g, c.x, c.y, R * age / GROW);
          g.fillStyle = `rgba(${tint}, 0.5)`; g.fill();
          g.strokeStyle = 'rgba(207, 250, 254, 0.95)'; g.lineWidth = 1.4; g.stroke();
          return;
        }
        if (!c.open) { // 長滿：這一格的畫面出現，彈出光粒子
          c.open = true;
          opened += hexPath(c.x, c.y, R + 0.8);
          if (c.hot) for (let k = 0; k < 9; k++) spark(c.x, c.y, t, true); else if (Math.random() < 0.6) spark(c.x + rand(-R, R) / 2, c.y, t, false);
        }
        const k = (age - GROW) / GLOW;
        if (k < 1) {
          g.beginPath(); hexTo(g, c.x, c.y, R - 0.6);
          g.fillStyle = `rgba(${tint}, ${(1 - k) * (1 - k) * (c.hot ? 0.5 : 0.24)})`; g.fill();
          g.strokeStyle = `rgba(165, 243, 252, ${(1 - k) * 0.6})`; g.lineWidth = 1; g.stroke();
        }
        if (c.hot && k < 1.2) { // 亮格往外擴的六角波
          g.beginPath(); hexTo(g, c.x, c.y, R * (1 + k * 1.9));
          g.strokeStyle = `rgba(165, 243, 252, ${(1 - k / 1.2) * 0.75})`; g.lineWidth = 1.5; g.stroke();
        }
      });
      if (opened.length !== before) hole.setAttribute('d', opened);
      // 光流：頭亮尾淡
      runners.forEach(q => {
        const pos = (t - q.t0) * q.speed / SWEEP * (h / dy) * 2, end = q.pts.length - 1;
        if (pos <= 0 || pos > end + 7) return;
        const at = (v) => { const u = Math.max(0, Math.min(end, v)), n = Math.min(end - 1, Math.floor(u)), m = u - n; return [q.pts[n][0] + (q.pts[n + 1][0] - q.pts[n][0]) * m, q.pts[n][1] + (q.pts[n + 1][1] - q.pts[n][1]) * m]; };
        for (let k = 0; k < 7; k++) {
          if (pos - k <= 0 || pos - k - 1 >= end) continue;
          const A = at(pos - k), m = Math.ceil(pos - k) - 1, B = at(m), D = at(pos - k - 1);
          g.beginPath(); g.moveTo(...A); g.lineTo(...B); g.lineTo(...D);
          g.strokeStyle = `rgba(${q.color === 2 ? '196, 181, 253' : '165, 243, 252'}, ${(1 - k / 7) * 0.95})`; g.lineWidth = 2.4 - k * 0.22; g.stroke();
        }
        if (pos < end) { const [x, y] = at(pos); g.drawImage(glowDots[q.color], x - 13, y - 13, 26, 26); }
      });
      g.restore();
      // 光粒子：往上飄、閃爍，可以飄出視窗外一點
      g.globalCompositeOperation = 'lighter';
      motes.forEach(m => {
        const k = (t - m.born) / m.life;
        if (k >= 1) return;
        m.vx *= 1 - 2.2 * dt; m.vy += (-52 - m.vy) * 1.6 * dt;
        m.x += (m.vx + Math.sin(t / 150 + m.wave) * 16) * dt; m.y += m.vy * dt;
        g.globalAlpha = Math.min(1, k * 8) * (1 - k) * (0.72 + 0.28 * Math.sin(t / 38 + m.wave));
        const z = m.size * 2.6 * (1 - k * 0.35);
        g.drawImage(glowDots[m.kind], m.x - z / 2, m.y - z / 2, z, z);
      });
      // 掃到底：外框亮一圈
      const e = (t - SWEEP - JITTER) / 520;
      g.globalAlpha = e > 0 && e < 1 ? Math.sin(e * Math.PI) : 0;
      if (g.globalAlpha) [[9, 0.16], [4, 0.35], [1.4, 0.95]].forEach(([lw, al]) => { g.strokeStyle = `rgba(103, 232, 249, ${al})`; g.lineWidth = lw; g.strokeRect(0.5, 0.5, w - 1, h - 1); });
      g.globalAlpha = 1;
      if (t > SWEEP + JITTER + GROW + 60) win.style.mask = '';
      return true;
    });
    const finish = () => { win.style.mask = ''; hole.setAttribute('d', ''); if (running.get(win) === stop) running.delete(win); };
    const stop = () => { stopStage(); finish(); };
    running.set(win, stop);
    setTimeout(() => { if (running.get(win) === stop) stop(); }, HEX_END + 700); // 視窗在背景時畫布不會跑，時間到也要收掉
  }
  ['sub-window', 'pm-nav', 'track-nav', 'pc-window'].forEach(id => {
    const win = document.getElementById(id);
    let shown = !win.classList.contains('hidden');
    new MutationObserver(() => { // 在畫出來之前執行，不會先閃一下完整的視窗
      const now = !win.classList.contains('hidden');
      if (now === shown) return;
      shown = now;
      if (now) lattice(win); else if (running.has(win)) running.get(win)();
    }).observe(win, { attributes: true, attributeFilter: ['class'] });
  });

  window.motionFx = { stage, fxOn }; // pet-calc.js 用
  // ---------- 便利貼刪除：由右往左燒成灰，灰燼被風吹走 ----------
  const BURN = 850, BURN_MAX = 14, ASH_MAX = 1400;
  // 溶解濾鏡：外層的漸層遮罩（透明度）加上雜訊，超過門檻才留下，門檻附近是火邊
  document.body.insertAdjacentHTML('beforeend', `<svg class="track-glitch-def" aria-hidden="true"><filter id="note-burn" x="-5%" y="-5%" width="110%" height="110%" color-interpolation-filters="sRGB">
    <feTurbulence type="fractalNoise" baseFrequency="0.055" numOctaves="3" seed="7" result="n"/>
    <feColorMatrix in="n" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  1.5 0 0 0 -0.15" result="noise"/>
    <feComposite in="SourceAlpha" in2="noise" operator="arithmetic" k1="0" k2="1" k3="1" k4="-1" result="sum"/>
    <feComponentTransfer in="sum" result="edge"><feFuncA type="linear" slope="14" intercept="0"/></feComponentTransfer>
    <feComponentTransfer in="sum" result="keep"><feFuncA type="linear" slope="14" intercept="-1.6"/></feComponentTransfer>
    <feFlood flood-color="#fb923c"/><feComposite in2="edge" operator="in"/><feComposite in2="keep" operator="out" result="fire"/>
    <feComposite in="SourceGraphic" in2="keep" operator="in" result="paper"/>
    <feMerge><feMergeNode in="paper"/><feMergeNode in="fire"/></feMerge></filter></svg>`);

  // 刪除前先拍下畫面上的便利貼與清單列
  function noteShots(entries) {
    const shots = [];
    const sel = entries.map(({ note }) => `[data-id="${CSS.escape(note.id)}"]`).join(',');
    document.querySelectorAll('.tree-note, .nl-item').forEach(el => {
      if (shots.length >= BURN_MAX || !el.matches(sel)) return;
      const r = el.getBoundingClientRect();
      const host = el.closest('.tree-notes-host, .nl-body'), q = host ? host.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      if (!r.width || r.right <= q.left || r.left >= q.right || r.bottom <= q.top || r.top >= q.bottom || r.right < 0 || r.left > innerWidth || r.bottom < 0 || r.top > innerHeight) return;
      const copy = el.cloneNode(true), from = el.querySelectorAll('input, textarea');
      copy.querySelectorAll('input, textarea').forEach((x, i) => { x.value = from[i].value; x.tabIndex = -1; if (from[i].offsetHeight && x.matches('textarea')) x.style.height = `${from[i].offsetHeight}px`; });
      copy.classList.remove('swiping', 'swipe-armed', 'fx-scan', 'resizing');
      const row = copy.querySelector('.nl-row'), slid = row ? parseFloat(row.style.translate) || 0 : 0;
      if (row) row.style.translate = '';
      const k = r.width / (el.offsetWidth || r.width);
      Object.assign(copy.style, { position: 'absolute', left: '0', top: '0', margin: '0', width: `${el.offsetWidth}px`, transform: `scale(${k})`, transformOrigin: '0 0', scale: 'none' });
      const c = getComputedStyle(row ? el.querySelector('.nl-dot') : el);
      shots.push({ copy, color: c.backgroundColor, r: { left: r.left + slid, top: r.top, width: r.width, height: r.height } });
    });
    return shots;
  }
  function burn(shots) {
    if (!shots.length) return;
    const box = { left: 0, top: 0, width: innerWidth, height: innerHeight };
    const ash = [];
    const area = shots.reduce((s, x) => s + x.r.width * x.r.height, 0), step = Math.max(5.5, Math.sqrt(area / ASH_MAX));
    shots.forEach(({ copy, color, r }) => {
      const host = document.createElement('div'), mask = document.createElement('div');
      host.className = 'note-burn';
      host.setAttribute('aria-hidden', 'true');
      Object.assign(host.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
      mask.appendChild(copy);
      host.appendChild(mask);
      document.body.appendChild(host);
      mask.animate([{ maskPosition: '0% 0' }, { maskPosition: '100% 0' }], { duration: BURN, easing: 'cubic-bezier(0.4, 0, 0.7, 1)', fill: 'both' });
      setTimeout(() => host.remove(), BURN + 30);
      for (let x = step / 2; x < r.width; x += step) for (let y = step / 2; y < r.height; y += step) {
        if (Math.random() < 0.25) continue;
        const kind = Math.random();
        ash.push({ x: r.left + x + rand(-2, 2), y: r.top + y + rand(-2, 2), vx: rand(20, 90), vy: rand(-70, -5), born: BURN * ((1.575 - x / r.width) / 2) * 0.96 + rand(-40, 60), life: rand(480, 1050),
          size: rand(1.2, 3.8), spin: rand(-7, 7), wave: rand(0, 6.28), color: kind < 0.45 ? color : kind < 0.8 ? '#8b95a5' : '#2c333f', hot: Math.random() < 0.4 });
      }
    });
    let last = 0;
    stage(box, 3070, (g, t) => {
      const dt = Math.min(0.04, (t - last) / 1000);
      last = t;
      let alive = false;
      ash.forEach(p => {
        const age = t - p.born;
        if (age < 0) { alive = true; return; }
        const k = age / p.life;
        if (k >= 1) return;
        alive = true;
        p.vx += 190 * dt; p.vy += (-70 + Math.sin(t / 170 + p.wave) * 150) * dt; // 風：往右上吹，帶一點亂流
        p.x += p.vx * dt; p.y += p.vy * dt;
        g.save();
        g.translate(p.x, p.y);
        g.rotate(p.wave + p.spin * age / 1000);
        g.globalAlpha = (1 - k) * 0.95;
        g.fillStyle = p.hot && k < 0.35 ? (k < 0.15 ? '#fde68a' : '#fb923c') : p.color; // 剛燒斷的還紅著，再變成灰
        const s = p.size * (1 - k * 0.6);
        g.fillRect(-s, -s * 0.55, s * 2, s * 1.1);
        g.restore();
      });
      return alive;
    });
  }
  const dropNotes = noteDelete;
  noteDelete = function (entries) {
    if (!fxOn()) return dropNotes(entries);
    const shots = noteShots(entries);
    const tops = new Map([...document.querySelectorAll('.nl-item')].map(el => [el.dataset.id, el.getBoundingClientRect().top]));
    const n = dropNotes(entries);
    burn(shots);
    document.querySelectorAll('.nl-item').forEach(el => { // 清單：下面的列補上來
      const dy = tops.has(el.dataset.id) ? tops.get(el.dataset.id) - el.getBoundingClientRect().top : 0;
      if (Math.abs(dy) > 1) el.animate([{ translate: `0 ${dy}px` }, { translate: '0 0' }], { duration: 320, delay: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' });
    });
    return n;
  };

  // ---------- GP 計算器中間欄：清單成本 ↔ 公式比對，整面牆繞中間的直軸轉過去（牆壁暗門） ----------
  const DOOR = 1000, DOOR_THICK = 22; // 轉動時間（毫秒）、牆的厚度
  const costPanel = document.getElementById('gp-cost-panel'), costMode = document.getElementById('gp-cost-mode');
  const pageNow = () => costPanel.querySelector('.gp-page:not(.hidden)');
  // 複製一頁：清單只留看得到的列，複本才不會太重
  function pageCopy(page) {
    const copy = page.cloneNode(true);
    const a = [page, ...page.querySelectorAll('*')], b = [copy, ...copy.querySelectorAll('*')];
    const cut = [];
    a.forEach((el, i) => {
      if (el.matches('select, input')) b[i].value = el.value;
      if (el.id && el !== page) { // 不留重複的 id；用 id 設定的排版改寫在元素上
        const c = getComputedStyle(el);
        Object.assign(b[i].style, { flex: c.flex, padding: c.padding });
      }
      if (el.id) b[i].removeAttribute('id');
      if (el.matches('.gp-list') && el.clientHeight) cut.push([el, b[i]]);
    });
    cut.forEach(([el, to]) => {
      const q = el.getBoundingClientRect(), pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
      const rows = [...to.children];
      let first = true;
      [...el.children].forEach((row, i) => {
        const s = row.getBoundingClientRect();
        if (s.bottom <= q.top || s.top >= q.bottom) { rows[i].remove(); return; }
        if (first) { rows[i].style.marginTop = `${s.top - q.top - pad}px`; first = false; }
      });
      to.style.overflow = 'hidden';
    });
    return copy;
  }
  let stopDoor = null;
  function door(before, forward) {
    const page = pageNow(), r = page.getBoundingClientRect(), p = costPanel.getBoundingClientRect();
    if (r.width < 40 || r.height < 60) return;
    const w = r.width, h = r.height, dir = forward ? 1 : -1;
    const add = (parent, cls) => { const el = document.createElement('div'); el.className = cls; parent.appendChild(el); return el; };
    const host = document.createElement('div');
    host.className = 'gp-door';
    host.setAttribute('aria-hidden', 'true');
    Object.assign(host.style, { left: `${r.left - p.left - costPanel.clientLeft}px`, top: `${r.top - p.top - costPanel.clientTop}px`, width: `${w}px`, height: `${h}px`, perspective: `${Math.round(Math.max(900, w * 2))}px` });
    host.style.setProperty('--thick', `${DOOR_THICK}px`);
    const wall = add(host, 'gp-door-wall');
    const faces = [before, pageCopy(page)].map((view, side) => {
      const face = add(wall, `gp-door-face ${side ? 'back' : ''}`);
      view.classList.remove('hidden');
      Object.assign(view.style, { position: 'absolute', inset: '0', width: `${w}px`, height: `${h}px` });
      face.appendChild(view);
      return add(face, 'gp-door-shade');
    });
    add(wall, 'gp-door-edge left');
    add(wall, 'gp-door-edge right');
    const frame = add(host, 'gp-door-frame');

    // 先往裡推一下鬆開，沉重地轉過去，關上時撞到門框輕輕回彈
    const deg = (d) => ({ transform: `translateZ(${-DOOR_THICK / 2}px) rotateY(${dir * d}deg)` });
    wall.animate([
      { ...deg(0), easing: 'ease-out' }, { ...deg(7), offset: 0.14, easing: 'ease-in-out' }, { ...deg(5), offset: 0.2, easing: 'cubic-bezier(0.55, 0, 0.6, 1)' },
      { ...deg(180), offset: 0.8, easing: 'ease-out' }, { ...deg(176.5), offset: 0.88, easing: 'ease-in' }, deg(180)
    ], { duration: DOOR, fill: 'both' });
    // 轉到側面時變暗，轉正才亮回來
    faces[0].animate([{ opacity: 0 }, { opacity: 0.1, offset: 0.2 }, { opacity: 0.5, offset: 0.52 }, { opacity: 0.5 }], { duration: DOOR, fill: 'both' });
    faces[1].animate([{ opacity: 0.5 }, { opacity: 0.5, offset: 0.48 }, { opacity: 0, offset: 0.8 }, { opacity: 0 }], { duration: DOOR, fill: 'both' });
    frame.animate([{ opacity: 0 }, { opacity: 1, offset: 0.16 }, { opacity: 0.75, offset: 0.74 }, { opacity: 1, offset: 0.8 }, { opacity: 0 }], { duration: DOOR, fill: 'both' });
    costPanel.appendChild(host);

    // 灰塵：鬆開時從上緣落一點，關上時兩側門縫噴出來
    const dust = [];
    for (let i = 0; i < 26; i++) dust.push({ x: rand(0, w), y: rand(0, 4), vx: rand(-8, 8), vy: rand(20, 60), g: 160, born: DOOR * 0.1 + rand(0, 130), life: rand(350, 750), size: rand(0.8, 2) });
    for (let i = 0; i < 70; i++) { const left = i % 2; dust.push({ x: left ? 2 : w - 2, y: rand(0, h), vx: (left ? 1 : -1) * rand(15, 120), vy: rand(-25, 15), g: 60, born: DOOR * 0.8 + rand(0, 50), life: rand(300, 700), size: rand(0.8, 2.6) }); }
    const stopDust = stage({ left: r.left, top: r.top, width: w, height: h }, 1050, (g, t) => {
      let alive = false;
      dust.forEach(d => {
        const age = t - d.born;
        if (age >= d.life) return;
        alive = true;
        if (age < 0) return;
        const q = age / 1000, k = age / d.life, slow = 1 - k * 0.5;
        g.fillStyle = `rgba(186, 206, 226, ${0.6 * (1 - k)})`;
        g.beginPath(); g.arc(d.x + d.vx * q * slow, d.y + d.vy * q + d.g * q * q / 2, d.size, 0, 6.3); g.fill();
      });
      return alive;
    });
    const timers = [setTimeout(() => host.remove(), DOOR + 20), setTimeout(() => stopDoor(), DOOR + 900)];
    stopDoor = () => { timers.forEach(clearTimeout); host.remove(); stopDust(); stopDoor = null; };
  }
  costMode.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-mode]:not(.active)');
    if (!btn || !fxOn()) return;
    if (stopDoor) stopDoor();
    const before = pageCopy(pageNow()), forward = btn.dataset.mode === 'compare';
    requestAnimationFrame(() => door(before, forward));
  }, true);
})();
