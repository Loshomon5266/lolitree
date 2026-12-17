// -------------------------------------------------------------
// 便利貼：全程式都能用的筆記（頂部「便利貼」按鈕新增）。
// 兩種狀態，拖曳可以互換：
// - 通用便利貼：固定在視窗上（每一頁都看得到），存在程式設定 globalNotes：
//   [{ id, text, title, open, x, y, size?, miniSize? }]，x／y 是視窗座標（左上角）
// - 貼在合成樹上：拖到合成樹畫布（主畫布或子樹浮動視窗）放開，就變成那棵樹的便利貼，
//   跟著畫布移動與縮放（字的大小固定），存在合成樹頁籤的 notes（隨合成樹存檔）：
//   [{ id, text, open, path, name, dx, dy, x, y, title?, size?, miniSize? }]
//   path／name：貼在哪隻寵物旁邊（離放下的位置最近的寵物），dx／dy 是相對那隻寵物的位置；
//   樹展開、收合讓寵物移動時跟著那隻寵物走，寵物不見了就留在 x／y（內容座標）。
//   拖出畫布放開就變回通用便利貼；那棵樹被關掉時也會變回通用便利貼
// - title：自訂標題（縮小時顯示，沒填就顯示內容第一行）
// - size／miniSize：打開時與縮小時各自的大小倍率（右鍵「調整大小」後拖外框四角），互不影響
// - renderTreeCanvas 畫完會呼叫 renderTreeNotes（主畫布與子樹視窗共用）
// -------------------------------------------------------------
const NOTE_MAX = 200, NOTE_TEXT_MAX = 5000, NOTE_TITLE_MAX = 60;
const NOTE_SIZE_MIN = 0.3, NOTE_SIZE_MAX = 3;
const noteClampSize = (v) => (Number.isFinite(v) ? Math.max(NOTE_SIZE_MIN, Math.min(NOTE_SIZE_MAX, v)) : 1);
// 目前狀態的大小：打開用 size，縮小用 miniSize
const treeNoteSize = (note, open = note.open) => noteClampSize(open ? note.size : note.miniSize);
const noteSizeKey = (note) => (note.open ? 'size' : 'miniSize');
let treeNoteResizeId = null; // 正在調整大小的便利貼（外框四角出現拖曳點）
let globalNotes = [];        // 通用便利貼
const newNoteId = () => `n${Date.now().toString(36)}${Math.floor(Math.random() * 1e4)}`;

// ---------- 顏色（每張各自的 color：#rrggbb，沒設定＝預設黃色） ----------
const noteColorOk = (c) => typeof c === 'string' && /^#[0-9a-f]{6}$/i.test(c);
const noteHexRgb = (h) => { const n = parseInt(h.slice(1), 16); return [n >> 16 & 255, n >> 8 & 255, n & 255]; };
const noteRgbHex = (c) => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
const noteMix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const noteLum = (c) => { const f = v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c[0]) + 0.7152 * f(c[1]) + 0.0722 * f(c[2]); };
const NOTE_COLOR_VARS = ['--nc-bg', '--nc-head', '--nc-border', '--nc-icon', '--nc-btn', '--nc-ink'];
// 由一個顏色推出整張便利貼的配色：亮色用深字、暗色用淺字
function noteApplyColor(el, color) {
  if (!noteColorOk(color)) { NOTE_COLOR_VARS.forEach(p => el.style.removeProperty(p)); return; }
  const c = noteHexRgb(color), W = [255, 255, 255], K = [0, 0, 0];
  const v = noteLum(c) >= 0.18
    ? { bg: noteMix(c, W, 0.55), head: c, border: noteMix(c, K, 0.35), icon: noteMix(c, K, 0.55), btn: noteMix(c, K, 0.65), ink: noteMix(c, K, 0.82) }
    : { bg: c, head: noteMix(c, W, 0.14), border: noteMix(c, W, 0.4), icon: noteMix(c, W, 0.7), btn: noteMix(c, W, 0.8), ink: [241, 245, 249] };
  el.style.setProperty('--nc-bg', noteRgbHex(v.bg));
  el.style.setProperty('--nc-head', noteRgbHex(v.head));
  el.style.setProperty('--nc-border', noteRgbHex(v.border));
  el.style.setProperty('--nc-icon', noteRgbHex(v.icon));
  el.style.setProperty('--nc-btn', noteRgbHex(v.btn));
  el.style.setProperty('--nc-ink', noteRgbHex(v.ink));
}
const noteEls = (id) => document.querySelectorAll(`.tree-note[data-id="${id}"]`);

// HSV（色相 0～360、飽和度與亮度 0～1）
function noteHsvRgb(h, s, v) {
  const f = (n) => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5) * 255, f(3) * 255, f(1) * 255];
}
function noteRgbHsv([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let h = 0;
  if (d) h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { h: (h * 60 + 360) % 360, s: max ? d / max : 0, v: max };
}

const NOTE_DEFAULT_COLOR = '#fde68a';
const NOTE_PRESETS = ['#fde68a', '#fca5a5', '#f9a8d4', '#c4b5fd', '#93c5fd', '#67e8f9', '#86efac', '#fdba74', '#e5e7eb', '#334155'];
let notePicker = null;
function closeNotePicker() {
  if (!notePicker) return;
  notePicker.el.remove();
  notePicker = null;
}
// 圓形色盤：轉圈選色相、往外選飽和度，下方滑桿調亮度；改了立刻套用，每張各自記住
function openNotePicker(e, found) {
  closeNotePicker();
  const { note } = found;
  const el = document.createElement('div');
  el.className = 'note-color-picker';
  el.innerHTML = `
    <div class="ncp-head"><i class="bi bi-palette2"></i>${I18N.t('note.004')}</div>
    <div class="ncp-wheel" title="${I18N.tA('note.002')}"><canvas width="360" height="360"></canvas><div class="ncp-dot"></div></div>
    <input type="range" class="ncp-value" min="15" max="100" aria-label="${I18N.tA('note.003')}" title="${I18N.tA('note.003')}">
    <div class="ncp-swatches">${NOTE_PRESETS.map(c => `<button class="ncp-sw" data-c="${c}" style="background:${c}" title="${c}" aria-label="${I18N.tA('note.001', {1: c})}"></button>`).join('')}</div>
    <div class="ncp-foot"><span class="ncp-preview"></span><button class="ncp-btn" data-act="reset">${I18N.t('note.005')}</button><button class="ncp-btn primary" data-act="ok">${I18N.t('track.032')}</button></div>`;
  document.body.appendChild(el);
  const pr = el.getBoundingClientRect();
  el.style.left = `${Math.max(6, Math.min(e.clientX + 6, window.innerWidth - pr.width - 6))}px`;
  el.style.top = `${Math.max(6, Math.min(e.clientY + 6, window.innerHeight - pr.height - 6))}px`;
  const canvas = el.querySelector('canvas'), ctx = canvas.getContext('2d'), dot = el.querySelector('.ncp-dot');
  const slider = el.querySelector('.ncp-value'), preview = el.querySelector('.ncp-preview');
  let hsv = noteRgbHsv(noteHexRgb(noteColorOk(note.color) ? note.color : NOTE_DEFAULT_COLOR));
  const draw = () => {
    const N = canvas.width, R = N / 2, img = ctx.createImageData(N, N);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const dx = x - R + 0.5, dy = y - R + 0.5, r = Math.hypot(dx, dy), i = (y * N + x) * 4;
      if (r > R) continue;
      const c = noteHsvRgb((Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, Math.min(1, r / R), hsv.v);
      img.data[i] = c[0]; img.data[i + 1] = c[1]; img.data[i + 2] = c[2]; img.data[i + 3] = r > R - 1 ? 255 * (R - r) : 255;
    }
    ctx.putImageData(img, 0, 0);
  };
  const show = () => {
    const a = hsv.h * Math.PI / 180;
    dot.style.left = `${50 + Math.cos(a) * hsv.s * 50}%`;
    dot.style.top = `${50 + Math.sin(a) * hsv.s * 50}%`;
    const hex = noteColorOk(note.color) ? note.color : NOTE_DEFAULT_COLOR;
    dot.style.background = preview.style.background = hex;
    slider.value = String(Math.round(hsv.v * 100));
    el.querySelectorAll('.ncp-sw').forEach(b => b.classList.toggle('on', b.dataset.c === note.color));
  };
  const save = () => { if (found.global) saveGlobalNotes(true); };
  const set = (hex, keep) => {
    if (hex) note.color = hex; else delete note.color;
    noteEls(note.id).forEach(n => noteApplyColor(n, note.color));
    if (!keep) save();
    show();
  };
  const fromHsv = (keep) => set(noteRgbHex(noteHsvRgb(hsv.h, hsv.s, hsv.v)), keep);
  draw();
  show();
  const wheel = el.querySelector('.ncp-wheel');
  const pick = (ev, keep) => {
    const r = wheel.getBoundingClientRect(), dx = ev.clientX - (r.left + r.width / 2), dy = ev.clientY - (r.top + r.height / 2);
    hsv = { h: (Math.atan2(dy, dx) * 180 / Math.PI + 360) % 360, s: Math.min(1, Math.hypot(dx, dy) / (r.width / 2)), v: hsv.v };
    fromHsv(keep);
  };
  wheel.addEventListener('pointerdown', (ev) => { wheel.setPointerCapture(ev.pointerId); pick(ev, true); });
  wheel.addEventListener('pointermove', (ev) => { if (wheel.hasPointerCapture(ev.pointerId)) pick(ev, true); });
  wheel.addEventListener('pointerup', (ev) => { if (wheel.hasPointerCapture(ev.pointerId)) { wheel.releasePointerCapture(ev.pointerId); save(); } });
  slider.addEventListener('input', () => { hsv = { ...hsv, v: Number(slider.value) / 100 }; draw(); fromHsv(true); });
  slider.addEventListener('change', save);
  el.addEventListener('click', (ev) => {
    const sw = ev.target.closest('.ncp-sw'), b = ev.target.closest('.ncp-btn');
    if (sw) { hsv = noteRgbHsv(noteHexRgb(sw.dataset.c)); draw(); set(sw.dataset.c === NOTE_DEFAULT_COLOR ? null : sw.dataset.c); }
    else if (b && b.dataset.act === 'reset') { hsv = noteRgbHsv(noteHexRgb(NOTE_DEFAULT_COLOR)); draw(); set(null); }
    else if (b && b.dataset.act === 'ok') closeNotePicker();
  });
  notePicker = { el, id: note.id };
}

// ---------- 動效（依頂部「動效強度」：全開／精簡／關閉；系統要求減少動態時關閉） ----------
const noteFxMode = () => (matchMedia('(prefers-reduced-motion: reduce)').matches ? 'off' : (document.documentElement.dataset.motion || 'full'));
// 生成：掃描出一份文件
function noteFxScan(el) {
  const m = noteFxMode();
  if (!el || m === 'off') return;
  const cls = m === 'full' ? 'fx-scan' : 'fx-fade';
  el.classList.add(cls);
  setTimeout(() => el.classList.remove(cls), m === 'full' ? 1200 : 260);
  if (m !== 'full') return;
  // 掃描框蓋在便利貼外面：四角鎖定框、雷射線、網格光幕、標籤
  const r = el.getBoundingClientRect(), fx = document.createElement('div');
  fx.className = 'note-scan-fx';
  Object.assign(fx.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  fx.innerHTML = '<div class="nsf-curtain"></div><div class="nsf-frame"></div><div class="nsf-beam"></div><div class="nsf-tag">DOC SCAN</div>';
  document.body.appendChild(fx);
  setTimeout(() => fx.remove(), 1200);
}
// 縮小：沒有光束——便利貼本身發光、平順縮小，光點往上飄散（全開 0.78 秒，之後 noteFxPop 0.18 秒，合計 1 秒內）
function noteFxShrink(el, done) {
  const m = noteFxMode();
  if (!el || m === 'off' || !el.animate) { done(); return; }
  el.style.pointerEvents = 'none';
  if (m !== 'full') {
    const a = el.animate([{ scale: '1', opacity: 1 }, { scale: '0.3', opacity: 0.5 }], { duration: 150, easing: 'ease-in', fill: 'forwards' });
    a.onfinish = a.oncancel = () => done();
    return;
  }
  const r = el.getBoundingClientRect(), T = 780, END = 0.3;
  // 光點：從便利貼表面往上飄散
  const sparks = Array.from({ length: 10 }, () => {
    const p = document.createElement('div');
    p.className = 'note-shrink-spark';
    const x = r.left + Math.random() * r.width * 0.9, y = r.top + Math.random() * r.height * 0.9;
    Object.assign(p.style, { left: `${x}px`, top: `${y}px` });
    document.body.appendChild(p);
    const tx = (Math.random() - 0.5) * 50, ty = -25 - Math.random() * 45;
    p.animate([{ opacity: 0, translate: '0 0' }, { opacity: 1, offset: 0.35 }, { opacity: 0, translate: `${tx}px ${ty}px` }],
      { duration: T * 0.7, delay: T * 0.22 + Math.random() * 120, easing: 'ease-out', fill: 'both' });
    return p;
  });
  const a = el.animate([
    { scale: '1', filter: 'none', offset: 0 },
    { scale: '1', filter: 'brightness(1.55) drop-shadow(0 0 12px #fef08a)', offset: 0.22 },
    { scale: '1.03', filter: 'brightness(1.7) drop-shadow(0 0 14px #fef08a)', offset: 0.3, easing: 'cubic-bezier(0.55, 0, 0.45, 1)' },
    { scale: String(END), filter: 'brightness(1.8) drop-shadow(0 0 10px #fef08a)', offset: 0.86 },
    { scale: String(END), filter: 'brightness(1.3)', offset: 1 }
  ], { duration: T, fill: 'forwards' });
  a.onfinish = a.oncancel = () => { sparks.forEach(p => p.remove()); done(); };
}
// 縮小完成：小標籤彈一下（0.18 秒）
function noteFxPop(el) {
  if (!el || noteFxMode() !== 'full' || !el.animate) return;
  el.animate([{ scale: '0.6', filter: 'brightness(1.6)' }, { scale: '1.12', filter: 'brightness(1.2)', offset: 0.6 }, { scale: '1', filter: 'none' }], { duration: 180, easing: 'ease-out' });
}
// 跳到便利貼：雷達波紋
function noteFxPing(el) {
  if (!el) return;
  el.classList.remove('note-ping');
  void el.offsetWidth;
  if (noteFxMode() === 'off') return;
  el.classList.add('note-ping');
  setTimeout(() => el.classList.remove('note-ping'), 2300);
}
// 打開：縮小燈反過來——沒有光束，便利貼本身發光、由小平順放大（稍微超過再回到原大小），光慢慢退掉（全開 0.62 秒）
function noteFxGrow(el) {
  const m = noteFxMode();
  if (!el || m === 'off' || !el.animate) return;
  if (m !== 'full') { el.animate([{ scale: '0.6', opacity: 0.6 }, { scale: '1', opacity: 1 }], { duration: 150, easing: 'ease-out' }); return; }
  el.animate([
    { scale: '0.3', filter: 'brightness(1.8) drop-shadow(0 0 10px #fef08a)', offset: 0 },
    { scale: '0.33', filter: 'brightness(1.8) drop-shadow(0 0 12px #fef08a)', offset: 0.12, easing: 'cubic-bezier(0.55, 0, 0.45, 1)' },
    { scale: '1.03', filter: 'brightness(1.5) drop-shadow(0 0 12px #fef08a)', offset: 0.72, easing: 'ease-out' },
    { scale: '1', filter: 'none', offset: 1 }
  ], { duration: 620 });
}

// 拖尾：全螢幕畫布畫出殘影外框、能量光帶與資料粒子，放開後慢慢消失
const noteTrail = { canvas: null, ctx: null, samples: [], parts: [], raf: 0, color: [253, 230, 138] };
function noteTrailCanvas() {
  if (!noteTrail.canvas) {
    const c = document.createElement('canvas');
    c.id = 'note-trail';
    document.body.appendChild(c);
    noteTrail.canvas = c;
    noteTrail.ctx = c.getContext('2d');
  }
  const c = noteTrail.canvas, dpr = window.devicePixelRatio || 1, w = Math.round(window.innerWidth * dpr), h = Math.round(window.innerHeight * dpr);
  if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
  noteTrail.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return noteTrail.ctx;
}
function noteTrailAdd(r, color) {
  if (noteFxMode() !== 'full') return;
  noteTrailCanvas();
  const now = performance.now(), last = noteTrail.samples[noteTrail.samples.length - 1];
  noteTrail.color = noteHexRgb(noteColorOk(color) ? color : NOTE_DEFAULT_COLOR);
  noteTrail.samples.push({ x: r.left, y: r.top, w: r.width, h: r.height, t: now });
  if (last) {
    const vx = r.left - last.x, vy = r.top - last.y, sp = Math.hypot(vx, vy);
    const n = Math.min(4, Math.ceil(sp / 12));
    for (let i = 0; i < n; i++) {
      // 從後緣噴出：方向與移動相反，帶一點隨機散開
      const ex = r.left + r.width / 2 - (vx / (sp || 1)) * r.width / 2 + (Math.random() - 0.5) * r.width * 0.6;
      const ey = r.top + r.height / 2 - (vy / (sp || 1)) * r.height / 2 + (Math.random() - 0.5) * r.height * 0.6;
      noteTrail.parts.push({ x: ex, y: ey, vx: -vx * 0.04 + (Math.random() - 0.5) * 1.2, vy: -vy * 0.04 + (Math.random() - 0.5) * 1.2, t: now, life: 380 + Math.random() * 260, s: 1.5 + Math.random() * 2.5, k: Math.random() < 0.3 });
    }
  }
  if (noteTrail.parts.length > 260) noteTrail.parts.splice(0, noteTrail.parts.length - 260);
  if (!noteTrail.raf) noteTrail.raf = requestAnimationFrame(noteTrailFrame);
}
function noteTrailFrame() {
  noteTrail.raf = 0;
  const ctx = noteTrailCanvas(), now = performance.now(), LIFE = 340;
  ctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
  noteTrail.samples = noteTrail.samples.filter(s => now - s.t < LIFE);
  noteTrail.parts = noteTrail.parts.filter(p => now - p.t < p.life);
  const S = noteTrail.samples, [cr, cg, cb] = noteTrail.color;
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  // 能量光帶：連接各殘影中心，越舊越細越淡
  for (let i = 1; i < S.length; i++) {
    const a = S[i - 1], b = S[i], k = 1 - (now - b.t) / LIFE;
    ctx.strokeStyle = `rgba(34, 211, 238, ${0.55 * k})`;
    ctx.lineWidth = 1 + 7 * k;
    ctx.lineCap = 'round';
    ctx.shadowColor = 'rgba(34, 211, 238, 0.9)';
    ctx.shadowBlur = 14 * k;
    ctx.beginPath();
    ctx.moveTo(a.x + a.w / 2, a.y + a.h / 2);
    ctx.lineTo(b.x + b.w / 2, b.y + b.h / 2);
    ctx.stroke();
  }
  // 殘影外框：全息方框＋四角亮點
  S.forEach((s, i) => {
    if (i % 2 || i === S.length - 1) return;
    const k = 1 - (now - s.t) / LIFE, c = 8;
    ctx.shadowBlur = 10 * k;
    ctx.shadowColor = `rgb(${cr}, ${cg}, ${cb})`;
    ctx.strokeStyle = `rgba(${cr}, ${cg}, ${cb}, ${0.45 * k})`;
    ctx.lineWidth = 1;
    ctx.strokeRect(s.x + 0.5, s.y + 0.5, s.w, s.h);
    ctx.strokeStyle = `rgba(165, 243, 252, ${0.85 * k})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    [[s.x, s.y, 1, 1], [s.x + s.w, s.y, -1, 1], [s.x, s.y + s.h, 1, -1], [s.x + s.w, s.y + s.h, -1, -1]].forEach(([x, y, dx, dy]) => {
      ctx.moveTo(x + dx * c, y); ctx.lineTo(x, y); ctx.lineTo(x, y + dy * c);
    });
    ctx.stroke();
  });
  // 資料粒子：小方塊與十字
  ctx.shadowBlur = 6;
  noteTrail.parts.forEach(p => {
    const k = 1 - (now - p.t) / p.life;
    p.x += p.vx; p.y += p.vy; p.vx *= 0.96; p.vy *= 0.96;
    ctx.shadowColor = p.k ? `rgb(${cr}, ${cg}, ${cb})` : 'rgb(34, 211, 238)';
    ctx.fillStyle = ctx.strokeStyle = p.k ? `rgba(${cr}, ${cg}, ${cb}, ${k})` : `rgba(103, 232, 249, ${k})`;
    if (p.k) { ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(p.x - p.s, p.y); ctx.lineTo(p.x + p.s, p.y); ctx.moveTo(p.x, p.y - p.s); ctx.lineTo(p.x, p.y + p.s); ctx.stroke(); }
    else ctx.fillRect(p.x - p.s / 2, p.y - p.s / 2, p.s, p.s);
  });
  ctx.restore();
  if (S.length || noteTrail.parts.length) noteTrail.raf = requestAnimationFrame(noteTrailFrame);
}

// ---------- 合成樹上的便利貼 ----------
// 便利貼圖層放在畫布外面一層（蓋在畫布上、大小同畫面），不放進合成樹本體：
// 本體超出範圍的部分會被切掉，便利貼放在樹的邊邊也要看得到，而且不改變捲動範圍
function treeNotesLayer(vp = treeViewport) {
  if (!vp._notesLayer) {
    const host = document.createElement('div');
    host.className = 'tree-notes-host';
    const layer = document.createElement('div');
    layer.className = 'tree-notes-layer';
    host.appendChild(layer);
    vp.insertAdjacentElement('afterend', host);
    vp._notesLayer = layer;
    vp.addEventListener('scroll', () => treeNotesSync(vp), { passive: true });
    new ResizeObserver(() => treeNotesSync(vp)).observe(vp); // 視窗大小改變畫布大小時
  }
  return vp._notesLayer;
}

// 圖層對齊畫布：位置、大小同畫面；內容的位移、縮放同合成樹本體（applyCanvasTransform、捲動時呼叫）
function treeNotesSync(vp = treeViewport) {
  const layer = vp._notesLayer;
  if (!layer) return;
  const host = layer.parentElement, content = vp.querySelector('.tree-content');
  const r = vp.getBoundingClientRect(), pr = host.offsetParent ? host.offsetParent.getBoundingClientRect() : { left: 0, top: 0 };
  const op = host.offsetParent;
  host.style.left = `${r.left - pr.left - (op ? op.clientLeft : 0)}px`;
  host.style.top = `${r.top - pr.top - (op ? op.clientTop : 0)}px`;
  host.style.width = `${vp.clientWidth}px`;
  host.style.height = `${vp.clientHeight}px`;
  layer.style.transform = `translate(${-vp.scrollLeft}px, ${-vp.scrollTop}px) ${content ? content.style.transform : ''}`;
  if (content) layer.style.setProperty('--note-scale', content.style.getPropertyValue('--note-scale') || '1');
  treeNotesBubblesQueue(vp);
}

// 畫面外的便利貼：在畫布邊緣放提示氣泡（箭頭指向便利貼），點一下把畫面移過去
function treeNotesBubblesQueue(vp) {
  if (vp._bubbleRaf || typeof requestAnimationFrame !== 'function') return;
  vp._bubbleRaf = requestAnimationFrame(() => { vp._bubbleRaf = 0; treeNotesBubbles(vp); });
}
function treeNotesBubbles(vp) {
  const layer = vp._notesLayer;
  if (!layer) return;
  const host = layer.parentElement;
  let box = host._bubbles;
  if (!box) {
    box = document.createElement('div');
    box.className = 'note-offscreen-box';
    host.appendChild(box);
    host._bubbles = box;
    // 點氣泡：把畫面移到那張便利貼（氣泡會重複使用，不在按下途中被換掉）
    box.addEventListener('click', (e) => {
      const b = e.target.closest('.note-offscreen');
      const el = b && layer.querySelector(`.tree-note[data-id="${b.dataset.id}"]`);
      if (!el) return;
      const q = el.getBoundingClientRect(), hr = host.getBoundingClientRect();
      vp.scrollLeft += q.left + q.width / 2 - (hr.left + hr.width / 2);
      vp.scrollTop += q.top + q.height / 2 - (hr.top + hr.height / 2);
      noteFxPing(el);
    });
  }
  const hr = host.getBoundingClientRect();
  const old = new Map([...box.children].map(b => [b.dataset.id, b]));
  const seen = new Set();
  // 主畫布上方被工具列蓋住的部分不算看得到
  let topCut = 0;
  if (vp.id === 'tree-viewport') {
    const bar = document.querySelector('#view-fusion .canvas-controls');
    if (bar && bar.offsetParent) topCut = Math.max(0, bar.getBoundingClientRect().bottom - hr.top + 4);
  }
  const L = hr.left, T = hr.top + topCut, R = hr.right, B = hr.bottom;
  if (hr.width && hr.height && host.offsetParent && B - T >= 60 && R - L >= 120) {
    const cx = (L + R) / 2, cy = (T + B) / 2;
    // 畫布上的浮動元件（定位列、小地圖…）：氣泡沿著邊緣往中間讓開
    const blocks = [...vp.parentElement.children].filter(o => o !== vp && o !== host && o.offsetParent && !o.contains(vp) && getComputedStyle(o).position === 'absolute')
      .map(o => o.getBoundingClientRect()).filter(q => q.width && q.height && q.right > L && q.left < R && q.bottom > hr.top && q.top < B);
    layer.querySelectorAll('.tree-note').forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.right > L + 6 && r.left < R - 6 && r.bottom > T + 6 && r.top < B - 6) return; // 看得到
      const dx = r.left + r.width / 2 - cx, dy = r.top + r.height / 2 - cy;
      const hw = Math.max(10, (R - L) / 2 - 90), hh = Math.max(10, (B - T) / 2 - 18);
      const k = Math.min(dx ? hw / Math.abs(dx) : Infinity, dy ? hh / Math.abs(dy) : Infinity);
      const id = el.dataset.id;
      let b = old.get(id);
      if (!b) {
        b = document.createElement('div');
        b.className = 'note-offscreen';
        b.dataset.id = id;
        b.innerHTML = '<i class="bi bi-arrow-right"></i><span></span>';
        box.appendChild(b);
      }
      seen.add(id);
      let bx = cx + dx * k, by = cy + dy * k;
      const onSide = Math.abs(dx * k) >= hw - 1; // 貼在左右邊：上下讓開；貼在上下邊：左右讓開
      const bw = Math.min(160, 40 + (el.dataset.title || '').length * 12) / 2 + 6, bh = 16;
      for (let n = 0; n < 16 && blocks.some(q => bx + bw > q.left && bx - bw < q.right && by + bh > q.top && by - bh < q.bottom); n++) {
        if (onSide) by += by > cy ? -26 : 26; else bx += bx > cx ? -26 : 26;
      }
      b.style.left = `${bx - hr.left}px`;
      b.style.top = `${by - hr.top}px`;
      NOTE_COLOR_VARS.forEach(v => { const c = el.style.getPropertyValue(v); if (c) b.style.setProperty(v, c); else b.style.removeProperty(v); });
      b.firstChild.style.rotate = `${Math.round(Math.atan2(dy, dx) * 180 / Math.PI)}deg`;
      const title = el.dataset.title || I18N.t('header.note');
      if (b.lastChild.textContent !== title) {
        b.lastChild.textContent = title;
        b.title = I18N.t('note.006', {1: title});
      }
    });
  }
  old.forEach((b, id) => { if (!seen.has(id)) b.remove(); });
}

// 便利貼在內容座標的位置
function treeNotePos(note) {
  const node = note.path && currentTreeNodes.find(n => n.nodePath === note.path && n.petName === note.name);
  return node ? { x: node.x + note.dx, y: node.y + note.dy } : { x: note.x, y: note.y };
}

// 目前畫布上每張便利貼的中心（內容座標；renderer.js treeCanvasPad 用來加大留白）
function treeNoteCenters() {
  const tab = synthesisTabs.find(t => t.id === canvasTabId());
  if (!tab || !tab.notes || !tab.notes.length || !currentTreeNodes.length) return [];
  return tab.notes.map(note => {
    const p = treeNotePos(note), k = treeNoteSize(note) / canvasZoom; // 便利貼在畫面上的大小不隨縮放改變
    return { x: p.x + (note.open ? 115 : 60) * k, y: p.y + (note.open ? 90 : 14) * k };
  });
}

// 貼到離 (x, y) 最近的寵物旁邊
function treeNoteAnchor(note, x, y) {
  let best = null, bestD = Infinity;
  for (const n of currentTreeNodes) {
    const d = (n.x - x) ** 2 + (n.y - y) ** 2;
    if (d < bestD) { bestD = d; best = n; }
  }
  Object.assign(note, { x, y }, best ? { path: best.nodePath, name: best.petName, dx: x - best.x, dy: y - best.y } : { path: null, name: null, dx: 0, dy: 0 });
}

// 縮小時顯示的文字：自訂標題，沒填就用內容第一行
const treeNoteTitle = (note) => (note.title || '').trim() || (note.text.split('\n').find(l => l.trim()) || '').trim();

function renderTreeNotes() {
  const layer = treeNotesLayer();
  layer.replaceChildren();
  const tab = synthesisTabs.find(t => t.id === canvasTabId());
  if (!tab || !tab.rootPetName || !currentTreeNodes.length) return;
  (tab.notes || []).forEach(note => layer.appendChild(treeNoteEl(note, false)));
  treeNotesSync();
}

// ---------- 通用便利貼 ----------
function globalNotesLayer() {
  let layer = document.getElementById('global-notes-layer');
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'global-notes-layer';
    document.body.appendChild(layer);
  }
  return layer;
}

// 整張留在視窗內（靠近邊邊打開、放大或視窗變小時往內移；存的位置不變，縮小後回原位）
function globalNotePlace(el, note) {
  const r = el.isConnected ? el.getBoundingClientRect() : { width: 48, height: 32 };
  el.style.left = `${Math.max(0, Math.min(note.x, window.innerWidth - r.width))}px`;
  el.style.top = `${Math.max(0, Math.min(note.y, window.innerHeight - r.height))}px`;
}

function renderGlobalNotes() {
  const layer = globalNotesLayer();
  layer.replaceChildren();
  globalNotes.forEach(note => {
    const el = treeNoteEl(note, true);
    layer.appendChild(el);
    globalNotePlace(el, note);
  });
}

// 存到程式設定（打字時稍等一下再存）
let globalNotesTimer = null;
function saveGlobalNotes(now = false) {
  clearTimeout(globalNotesTimer);
  const run = () => saveUserStore('globalNotes', globalNotes.map(({ id, text, title, open, x, y, size, miniSize, color }) => {
    const o = { id, text, title: title || '', open: !!open, x, y };
    if (noteColorOk(color)) o.color = color;
    if (Number.isFinite(size) && size !== 1) o.size = size;
    if (Number.isFinite(miniSize) && miniSize !== 1) o.miniSize = miniSize;
    return o;
  }));
  if (now) run(); else globalNotesTimer = setTimeout(run, 600);
}

// 讀回的通用便利貼：只收格式正確的
function filterGlobalNotes(list) {
  const num = (v) => (Number.isFinite(v) ? Math.max(-1e5, Math.min(1e5, v)) : 0);
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter(n => n && typeof n.text === 'string').slice(0, NOTE_MAX).map(n => {
    let id = typeof n.id === 'string' && /^[\w-]{1,40}$/.test(n.id) ? n.id : '';
    while (!id || seen.has(id)) id = `n${Math.floor(Math.random() * 1e9).toString(36)}`;
    seen.add(id);
    const o = { id, text: n.text.slice(0, NOTE_TEXT_MAX), title: typeof n.title === 'string' ? n.title.slice(0, NOTE_TITLE_MAX) : '', open: n.open === true, x: num(n.x), y: num(n.y) };
    if (noteColorOk(n.color)) o.color = n.color.toLowerCase();
    if (Number.isFinite(n.size) && n.size !== 1) o.size = noteClampSize(n.size);
    if (Number.isFinite(n.miniSize) && n.miniSize !== 1) o.miniSize = noteClampSize(n.miniSize);
    return o;
  });
}

// ---------- 畫一張便利貼（兩種共用） ----------
function treeNoteEl(note, global) {
  const el = document.createElement('div');
  el.className = `tree-note ${note.open ? 'open' : 'mini'}${global ? ' global' : ''}${treeNoteResizeId === note.id ? ' resizing' : ''}`;
  el.dataset.id = note.id;
  if (global) globalNotePlace(el, note);
  else {
    const { x, y } = treeNotePos(note);
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
  }
  el.style.setProperty('--note-size', String(treeNoteSize(note)));
  noteApplyColor(el, note.color);
  const title = treeNoteTitle(note);
  el.dataset.title = title || I18N.t('header.note');
  const where = global ? I18N.t('note.007') : I18N.t('note.008');
  if (note.open) {
    el.innerHTML = `
      <div class="tree-note-head" title="${I18N.tA('note.009', {1: where})}">
        <i class="bi bi-${global ? 'sticky-fill' : 'pin-angle-fill'}"></i><input class="tree-note-title" maxlength="${NOTE_TITLE_MAX}" placeholder="${I18N.tA('header.note')}" aria-label="${I18N.tA('note.010')}" title="${I18N.tA('note.011')}">
        <button class="tree-note-btn" data-act="mini" title="${I18N.tA('note.012')}" aria-label="${I18N.tA('note.013')}"><i class="bi bi-dash-lg"></i></button>
        <button class="tree-note-btn" data-act="del" title="${I18N.tA('note.014')}" aria-label="${I18N.tA('note.015')}"><i class="bi bi-trash3"></i></button>
      </div>
      <textarea class="tree-note-text" maxlength="${NOTE_TEXT_MAX}" placeholder="${I18N.tA('note.016')}" aria-label="${I18N.tA('note.017')}"></textarea>`;
    const text = el.querySelector('textarea');
    text.value = note.text;
    text.addEventListener('input', () => { note.text = text.value.slice(0, NOTE_TEXT_MAX); el.dataset.title = treeNoteTitle(note) || I18N.t('header.note'); if (global) saveGlobalNotes(); });
    const head = el.querySelector('.tree-note-title');
    head.value = note.title || '';
    head.addEventListener('input', () => { note.title = head.value.slice(0, NOTE_TITLE_MAX); el.dataset.title = treeNoteTitle(note) || I18N.t('header.note'); if (global) saveGlobalNotes(); });
    head.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); text.focus({ preventScroll: true }); } });
  } else {
    el.title = I18N.t('note.018', {1: title || I18N.t('header.note'), 2: where});
    el.innerHTML = `<i class="bi bi-${global ? 'sticky-fill' : 'pin-angle-fill'}"></i>${title ? `<span class="tree-note-label">${escapeHtml(title)}</span>` : ''}`;
  }
  if (treeNoteResizeId === note.id) {
    ['nw', 'ne', 'sw', 'se'].forEach(c => {
      const g = document.createElement('div');
      g.className = `tree-note-grip ${c}`;
      g.dataset.corner = c;
      g.title = I18N.t('note.019');
      el.appendChild(g);
    });
  }
  return el;
}

// 重畫全部便利貼：通用的、主畫布的、子樹視窗的
function renderAllNotes() {
  renderGlobalNotes();
  if (typeof treeViewport !== 'undefined' && treeViewport && treeViewport._notesLayer) renderTreeNotes();
  if (typeof subWin !== 'undefined' && subWin.visible) inSubWinCanvas(renderTreeNotes);
}

// 新增便利貼：放在視窗中間，打開讓你直接打字
function addNote() {
  if (globalNotes.length >= NOTE_MAX) { showAppDialog(I18N.t('note.020', {1: NOTE_MAX})); return; }
  const n = globalNotes.length % 8; // 連續新增時錯開一點，不完全疊在一起
  const note = { id: newNoteId(), text: '', title: '', open: true, x: Math.round(window.innerWidth / 2 - 115 + n * 22), y: Math.round(window.innerHeight / 2 - 100 + n * 22) };
  globalNotes.push(note);
  renderGlobalNotes();
  saveGlobalNotes(true);
  const el = globalNotesLayer().querySelector(`[data-id="${note.id}"]`);
  noteFxScan(el);
  renderNoteList();
  const text = el && el.querySelector('textarea');
  if (text) text.focus({ preventScroll: true });
}

// 匯入的合成樹便利貼：只收格式正確的
function filterTreeNotes(list) {
  const num = (v) => (Number.isFinite(v) ? Math.max(-1e7, Math.min(1e7, v)) : 0);
  const seen = new Set();
  return (Array.isArray(list) ? list : []).filter(n => n && typeof n.text === 'string').slice(0, NOTE_MAX).map(n => {
    let id = typeof n.id === 'string' && /^[\w-]{1,40}$/.test(n.id) ? n.id : '';
    while (!id || seen.has(id)) id = `n${Math.floor(Math.random() * 1e9).toString(36)}`;
    seen.add(id);
    const anchored = typeof n.path === 'string' && /^0(-[01])*$/.test(n.path) && n.path.length <= 400 && typeof n.name === 'string' && n.name.length <= 120;
    const o = {
      id, text: n.text.slice(0, NOTE_TEXT_MAX), open: n.open === true,
      path: anchored ? n.path : null, name: anchored ? n.name : null, dx: num(n.dx), dy: num(n.dy), x: num(n.x), y: num(n.y)
    };
    if (typeof n.title === 'string' && n.title.trim()) o.title = n.title.slice(0, NOTE_TITLE_MAX);
    if (Number.isFinite(n.size) && n.size !== 1) o.size = noteClampSize(n.size);
    if (Number.isFinite(n.miniSize) && n.miniSize !== 1) o.miniSize = noteClampSize(n.miniSize);
    if (noteColorOk(n.color)) o.color = n.color.toLowerCase();
    return o;
  });
}

// 合成樹存檔用（沒有便利貼就不寫這個欄位；標題、大小有設定才寫）
const treeNotesData = (tab) => (tab.notes || []).map(({ id, text, open, path, name, dx, dy, x, y, title, size, miniSize, color }) => {
  const o = { id, text, open, path, name, dx, dy, x, y };
  if (noteColorOk(color)) o.color = color;
  if (title && title.trim()) o.title = title.slice(0, NOTE_TITLE_MAX);
  if (Number.isFinite(size) && size !== 1) o.size = size;
  if (Number.isFinite(miniSize) && miniSize !== 1) o.miniSize = miniSize;
  return o;
});

// 換成另一種便利貼時沿用的內容
const notePlain = ({ id, text, title, open, size, miniSize, color }) => {
  const o = { id, text, title: title || '', open: !!open };
  if (noteColorOk(color)) o.color = color;
  if (Number.isFinite(size) && size !== 1) o.size = size;
  if (Number.isFinite(miniSize) && miniSize !== 1) o.miniSize = miniSize;
  return o;
};

// 調整大小：右鍵選單「調整大小」進入，外框四角出現拖曳點；按 Esc、點其他地方時結束
function treeNoteStartResize(id) {
  treeNoteResizeId = id;
  renderAllNotes();
}
function treeNoteEndResize() {
  if (!treeNoteResizeId) return;
  treeNoteResizeId = null;
  document.querySelectorAll('.tree-note.resizing').forEach(el => {
    el.classList.remove('resizing');
    el.querySelectorAll('.tree-note-grip').forEach(g => g.remove());
  });
}

// 放開的位置在哪個合成樹畫布上（有樹的才算）：'main'／'sub'／null
function noteDropCanvas(x, y) {
  const top = document.elementsFromPoint(x, y).find(e => !e.closest('.tree-note'));
  if (!top) return null;
  const has = () => { const t = synthesisTabs.find(t => t.id === canvasTabId()); return !!(t && t.rootPetName && currentTreeNodes.length); };
  const sub = document.getElementById('subwin-tree-viewport');
  if (sub && subWin.visible && sub.contains(top)) return inSubWinCanvas(has) ? 'sub' : null;
  const main = document.getElementById('tree-viewport');
  if (main && main.offsetParent && main.contains(top)) return has() ? 'main' : null;
  return null;
}

// 視窗座標 → 目前畫布的內容座標（便利貼圖層的原點就是內容座標 0）
function noteScreenToContent(sx, sy) {
  const layer = treeNotesLayer();
  treeNotesSync();
  const r = layer.getBoundingClientRect();
  return { x: (sx - r.left) / canvasZoom, y: (sy - r.top) / canvasZoom };
}

// 那棵樹被關掉（或清空）時，樹上的便利貼變回通用便利貼，不跟著消失
function notesReleaseFromTabs(tabs) {
  let moved = 0;
  tabs.forEach(({ tab, notes }) => {
    if (synthesisTabs.includes(tab) && tab.rootPetName) return;
    tab.notes = [];
    notes.forEach(n => {
      if (globalNotes.length >= NOTE_MAX) return;
      const k = (globalNotes.length + moved) % 8;
      globalNotes.push({ ...notePlain(n), x: Math.round(window.innerWidth / 2 - 115 + k * 22), y: Math.round(window.innerHeight / 3 + k * 22) });
      moved++;
    });
  });
  if (moved) { renderGlobalNotes(); saveGlobalNotes(true); }
}

// ---------- 刪除與復原：所有刪除（便利貼上的垃圾桶、清單左滑、清單一鍵全部刪除）都記下來，可一步一步復原 ----------
const noteUndo = []; // [{ items: [{ note, tab（通用為 null）, index }] }]，只在這次開程式期間有效
const NOTE_UNDO_MAX = 30;
function noteDelete(entries) {
  const items = [];
  entries.forEach(({ note, global, tab }) => {
    const arr = global ? globalNotes : (tab.notes || []);
    const i = arr.indexOf(note);
    if (i < 0) return;
    arr.splice(i, 1);
    items.push({ note, tab: global ? null : tab, index: i });
  });
  if (!items.length) return 0;
  noteUndo.push({ items });
  if (noteUndo.length > NOTE_UNDO_MAX) noteUndo.shift();
  if (items.some(x => !x.tab)) saveGlobalNotes(true);
  if (items.some(x => x.note.id === noteListEditId)) noteListEditId = null;
  renderAllNotes();
  renderNoteList();
  noteToast(I18N.t('note.021', {1: items.length}));
  return items.length;
}
// 復原上一次刪除：放回原本的位置（樹已經關掉的，放回成通用便利貼）
function noteUndoLast() {
  const batch = noteUndo.pop();
  if (!batch) return 0;
  let n = 0, toGlobal = false;
  batch.items.slice().reverse().forEach(it => {
    if (it.tab && synthesisTabs.includes(it.tab) && it.tab.rootPetName) {
      it.tab.notes = it.tab.notes || [];
      it.tab.notes.splice(Math.min(it.index, it.tab.notes.length), 0, it.note);
      n++;
      return;
    }
    if (globalNotes.length >= NOTE_MAX) return;
    const k = (globalNotes.length + n) % 8;
    const note = it.tab ? { ...notePlain(it.note), x: Math.round(window.innerWidth / 2 - 115 + k * 22), y: Math.round(window.innerHeight / 3 + k * 22) } : it.note;
    globalNotes.splice(Math.min(it.index, globalNotes.length), 0, note);
    toGlobal = true;
    n++;
  });
  if (toGlobal) saveGlobalNotes(true);
  renderAllNotes();
  renderNoteList();
  noteToast(I18N.t('note.022', {1: n}), false);
  return n;
}
// 刪除後的小提示（附「復原」鍵，5 秒後消失）
let noteToastEl = null, noteToastTimer = 0;
function noteToast(msg, undo = true) {
  if (!noteToastEl) {
    noteToastEl = document.createElement('div');
    noteToastEl.className = 'note-toast';
    noteToastEl.setAttribute('role', 'status');
    noteToastEl.addEventListener('click', (e) => { if (e.target.closest('.nt-undo')) noteUndoLast(); });
    document.body.appendChild(noteToastEl);
  }
  noteToastEl.innerHTML = `<i class="bi bi-${undo ? 'trash3' : 'arrow-counterclockwise'}"></i><span></span>${undo ? ('<button class="nt-undo"><i class="bi bi-arrow-counterclockwise"></i> ' + I18N.t('note.023') + '' + '</button>') : ''}`;
  noteToastEl.querySelector('span').textContent = msg;
  noteToastEl.classList.remove('show');
  void noteToastEl.offsetWidth;
  noteToastEl.classList.add('show');
  clearTimeout(noteToastTimer);
  noteToastTimer = setTimeout(() => noteToastEl.classList.remove('show'), 5000);
}

// ---------- 便利貼清單（頂部「便利貼」按鈕按右鍵）：列出全部便利貼，可跳到位置、點一下直接編輯 ----------
// 清單可拖曳（拖標題列）到任何位置；拖到視窗左右邊緣放開＝停靠成側邊抽屜（邊緣留一個「便利貼清單」直式頁籤，點一下展開／收合，
// 和子樹清單一樣）；把停靠的清單標題列拖離邊緣就變回浮動。位置與停靠狀態存在 store.noteListUi
let noteList = null, noteListEditId = null, noteListRaf = 0, noteListTab = null;
const noteListUi = { dock: '', x: null, y: null, open: false };
const NOTE_LIST_W = 340, NOTE_DOCK_EDGE = 48;
function saveNoteListUi() {
  try { ipcRenderer.invoke('store-set', 'noteListUi', { ...noteListUi }).catch(() => {}); } catch (e) { /* 存不了就算了 */ }
}
function closeNoteList() {
  if (!noteList) return;
  const el = noteList;
  noteList = null;
  noteListEditId = null;
  if (noteListUi.dock && noteFxMode() === 'full' && el.animate) {
    el.style.pointerEvents = 'none';
    const a = el.animate([{ translate: '0 0', opacity: 1 }, { translate: `${noteListUi.dock === 'left' ? -40 : 40}px 0`, opacity: 0 }], { duration: 160, easing: 'ease-in', fill: 'forwards' });
    a.onfinish = a.oncancel = () => el.remove();
  } else el.remove();
  if (noteListUi.open) { noteListUi.open = false; saveNoteListUi(); }
  noteListPlaceTab();
}
// 浮動位置留在視窗內
function noteListClamp() {
  if (!noteList || noteListUi.dock) return;
  const r = noteList.getBoundingClientRect();
  const x = Math.max(0, Math.min(noteListUi.x ?? 0, window.innerWidth - r.width));
  const y = Math.max(0, Math.min(noteListUi.y ?? 0, window.innerHeight - Math.min(r.height, 120)));
  noteList.style.left = `${x}px`;
  noteList.style.top = `${y}px`;
}
// 停靠時：邊緣的直式頁籤（清單展開時貼在清單旁邊）
function noteListPlaceTab() {
  if (!noteListUi.dock) { if (noteListTab) { noteListTab.remove(); noteListTab = null; } return; }
  if (!noteListTab) {
    noteListTab = document.createElement('button');
    noteListTab.className = 'nl-tab';
    noteListTab.innerHTML = ('<i class="bi bi-sticky"></i><span>' + I18N.t('note.024') + '' + '</span>');
    noteListTab.addEventListener('click', () => { if (noteList) closeNoteList(); else openNoteList(); });
    document.body.appendChild(noteListTab);
  }
  noteListTab.classList.toggle('dock-left', noteListUi.dock === 'left');
  noteListTab.classList.toggle('dock-right', noteListUi.dock === 'right');
  noteListTab.classList.toggle('open', !!noteList);
  noteListTab.title = noteList ? I18N.t('note.025') : I18N.t('note.026');
}
function noteListApplyDock() {
  if (!noteList) { noteListPlaceTab(); return; }
  const d = noteListUi.dock;
  noteList.classList.toggle('docked', !!d);
  noteList.classList.toggle('dock-left', d === 'left');
  noteList.classList.toggle('dock-right', d === 'right');
  if (d) { noteList.style.left = ''; noteList.style.top = ''; } else noteListClamp();
  const x = noteList.querySelector('.nl-x');
  if (x) {
    x.title = d ? I18N.t('note.027') : I18N.t('motion.off');
    x.setAttribute('aria-label', x.title);
    x.innerHTML = `<i class="bi bi-${d ? `chevron-double-${d}` : 'x-lg'}"></i>`;
  }
  noteListPlaceTab();
}
function openNoteList(anchor) {
  if (noteList) { noteList.remove(); noteList = null; }
  const el = document.createElement('div');
  el.className = 'note-list-panel';
  document.body.appendChild(el);
  noteList = el;
  if (!noteListUi.dock && (noteListUi.x == null || noteListUi.y == null)) {
    const r = (anchor || document.getElementById('btn-note') || document.body).getBoundingClientRect();
    noteListUi.x = Math.round(Math.max(6, Math.min(r.right - NOTE_LIST_W, window.innerWidth - NOTE_LIST_W - 6)));
    noteListUi.y = Math.round(Math.min(r.bottom + 8, window.innerHeight - 200));
  }
  if (!noteListUi.open) { noteListUi.open = true; saveNoteListUi(); }
  renderNoteList();
  noteListApplyDock();
  if (noteListUi.dock && noteFxMode() === 'full' && el.animate) {
    el.animate([{ translate: `${noteListUi.dock === 'left' ? -40 : 40}px 0`, opacity: 0 }, { translate: '0 0', opacity: 1 }], { duration: 200, easing: 'ease-out' });
  }
  // 按住一列往左滑：滑過一定距離放開就刪除這張（可復原），不夠就彈回
  el.addEventListener('pointerdown', (e) => {
    const row = e.target.closest('.nl-row');
    if (!row || e.button !== 0 || e.target.closest('button')) return;
    const item = row.parentElement, x0 = e.clientX, y0 = e.clientY, w = row.offsetWidth;
    let dx = 0, on = false;
    const limit = Math.min(120, w * 0.4);
    const move = (ev) => {
      dx = Math.min(0, ev.clientX - x0);
      if (!on) {
        if (Math.abs(ev.clientY - y0) > 10 && Math.abs(ev.clientY - y0) > Math.abs(dx)) { stop(); return; } // 上下移動：不是滑動
        if (dx > -8) return;
        on = true;
        item.classList.add('swiping');
        try { row.setPointerCapture(e.pointerId); } catch (err) { /* 沒關係 */ }
      }
      row.style.translate = `${dx}px 0`;
      item.classList.toggle('swipe-armed', dx <= -limit);
    };
    const stop = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    const up = () => {
      stop();
      if (!on) return;
      noteSwipeEnd = Date.now();
      const entry = noteListEntries().find(x => x.note.id === item.dataset.id);
      if (dx <= -limit && entry) {
        const done = () => noteDelete([entry]);
        if (noteFxMode() !== 'lite' || !row.animate) { done(); return; } // 全開：從放開的位置灰飛煙滅（motion.js）
        row.animate([{ translate: `${dx}px 0` }, { translate: `${-w - 20}px 0` }], { duration: 140, easing: 'ease-in', fill: 'forwards' }).onfinish = () => {
          const a = item.animate([{ height: `${item.offsetHeight}px`, opacity: 1 }, { height: '0px', opacity: 0, marginTop: '0px', marginBottom: '0px' }], { duration: 140, easing: 'ease-in', fill: 'forwards' });
          a.onfinish = a.oncancel = done;
        };
        return;
      }
      item.classList.remove('swiping', 'swipe-armed');
      if (row.animate && noteFxMode() !== 'off') row.animate([{ translate: `${dx}px 0` }, { translate: '0 0' }], { duration: 160, easing: 'ease-out' });
      row.style.translate = '';
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  // 拖曳標題列：移動清單；拖到左右邊緣出現停靠提示，放開就停靠
  el.addEventListener('pointerdown', (e) => {
    const head = e.target.closest('.nl-head');
    if (!head || e.button !== 0 || e.target.closest('button')) return;
    e.preventDefault();
    const r0 = el.getBoundingClientRect();
    const drag = { dx: e.clientX - r0.left, dy: e.clientY - r0.top, x0: e.clientX, y0: e.clientY, moved: false, hint: null, edge: '' };
    const move = (ev) => {
      if (!drag.moved && Math.hypot(ev.clientX - drag.x0, ev.clientY - drag.y0) < 4) return;
      if (!drag.moved) {
        drag.moved = true;
        el.classList.add('dragging');
        if (noteListUi.dock) {
          // 從停靠拉出來：變回浮動，標題列留在游標下
          noteListUi.dock = '';
          noteListApplyDock();
          drag.dx = Math.min(drag.dx, NOTE_LIST_W - 40);
          drag.dy = 14;
        }
      }
      noteListUi.x = Math.round(ev.clientX - drag.dx);
      noteListUi.y = Math.round(ev.clientY - drag.dy);
      noteListClamp();
      const want = ev.clientX - drag.dx, w = el.offsetWidth || NOTE_LIST_W; // 清單想去的位置（還沒限制在視窗內）
      const edge = ev.clientX < NOTE_DOCK_EDGE || want <= 0 ? 'left' : ev.clientX > window.innerWidth - NOTE_DOCK_EDGE || want + w >= window.innerWidth ? 'right' : '';
      if (edge !== drag.edge) {
        drag.edge = edge;
        if (drag.hint) { drag.hint.remove(); drag.hint = null; }
        if (edge) {
          drag.hint = document.createElement('div');
          drag.hint.className = `nl-dock-hint dock-${edge}`;
          drag.hint.innerHTML = ('<span>' + I18N.t('note.028') + '' + '</span>');
          document.body.appendChild(drag.hint);
        }
      }
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      el.classList.remove('dragging');
      if (drag.hint) drag.hint.remove();
      if (!drag.moved) return;
      if (drag.edge) noteListUi.dock = drag.edge;
      noteListApplyDock();
      saveNoteListUi();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  });
  el.addEventListener('click', (e) => {
    if (e.target.closest('.nl-x')) { closeNoteList(); return; }
    if (e.target.closest('.nl-undo')) { noteUndoLast(); return; }
    if (e.target.closest('.nl-clear')) { noteClearAll(); return; }
    if (Date.now() - noteSwipeEnd < 350) return; // 剛左滑完：不當成點一下
    const item = e.target.closest('.nl-item');
    if (!item) return;
    const entry = noteListEntries().find(x => x.note.id === item.dataset.id);
    if (!entry) return;
    if (e.target.closest('.nl-jump')) { noteJump(entry); return; }
    if (e.target.closest('.nl-row')) {
      noteListEditId = noteListEditId === entry.note.id ? null : entry.note.id;
      renderNoteList();
      const t = noteList && noteList.querySelector('.nl-item.editing textarea');
      if (t) t.focus({ preventScroll: true });
    }
  });
  el.addEventListener('input', (e) => {
    const item = e.target.closest('.nl-item');
    const entry = item && noteListEntries().find(x => x.note.id === item.dataset.id);
    if (!entry) return;
    const { note } = entry;
    if (e.target.matches('.nl-edit input')) note.title = e.target.value.slice(0, NOTE_TITLE_MAX);
    else if (e.target.matches('.nl-edit textarea')) note.text = e.target.value.slice(0, NOTE_TEXT_MAX);
    item.querySelector('.nl-title').textContent = treeNoteTitle(note) || I18N.t('note.029');
    if (entry.global) saveGlobalNotes();
    // 畫面上的便利貼跟著更新
    if (!noteListRaf) noteListRaf = requestAnimationFrame(() => { noteListRaf = 0; renderAllNotes(); });
  });
}
function noteListEntries() {
  const out = globalNotes.map(note => ({ note, global: true }));
  synthesisTabs.forEach(tab => (tab.notes || []).forEach(note => out.push({ note, tab })));
  return out;
}
let noteSwipeEnd = 0;
// 一鍵刪除全部便利貼（通用＋每棵合成樹），先確認；刪除後可復原
async function noteClearAll() {
  const list = noteListEntries();
  if (!list.length) return;
  const g = list.filter(x => x.global).length;
  if (!(await showAppDialog(I18N.t('note.030', {1: list.length, 2: g, 3: list.length - g}), { confirm: true, okText: I18N.t('note.031') }))) return;
  noteDelete(list);
}
function renderNoteList() {
  if (!noteList) return;
  const list = noteListEntries();
  const docked = !!noteListUi.dock;
  const scroll = noteList.querySelector('.nl-body') ? noteList.querySelector('.nl-body').scrollTop : 0;
  noteList.innerHTML = `<div class="nl-head" title="${I18N.tA('note.033')}"><i class="bi bi-grip-vertical nl-grip"></i><i class="bi bi-sticky"></i><span>${I18N.t('note.038', {1: list.length})}</span><button class="nl-hb nl-undo" title="${I18N.tA('note.034', {1: noteUndo.length ? I18N.t('note.032', {1: noteUndo.length}) : ''})}" aria-label="${I18N.tA('note.035')}"${noteUndo.length ? '' : ' disabled'}><i class="bi bi-arrow-counterclockwise"></i></button><button class="nl-hb nl-clear" title="${I18N.tA('note.036')}" aria-label="${I18N.tA('note.037')}"${list.length ? '' : ' disabled'}><i class="bi bi-trash3"></i></button><button class="nl-x" title="${docked ? I18N.t('note.027') : I18N.t('motion.off')}" aria-label="${docked ? I18N.t('note.027') : I18N.t('motion.off')}"><i class="bi bi-${docked ? `chevron-double-${noteListUi.dock}` : 'x-lg'}"></i></button></div><div class="nl-body"></div>`;
  requestAnimationFrame(() => { const b = noteList && noteList.querySelector('.nl-body'); if (b) b.scrollTop = scroll; });
  const body = noteList.querySelector('.nl-body');
  if (!list.length) { body.innerHTML = ('<div class="nl-empty">' + I18N.t('note.039') + '' + '</div>'); return; }
  let group = null;
  list.forEach(entry => {
    const { note, tab } = entry;
    const g = entry.global ? I18N.t('note.040') : I18N.t('note.042', {1: tab.title || tab.rootPetName || '', 2: tab.parentId ? I18N.t('note.041') : ''});
    if (g !== group) {
      group = g;
      const h = document.createElement('div');
      h.className = 'nl-group';
      h.textContent = g;
      body.appendChild(h);
    }
    const item = document.createElement('div');
    item.className = `nl-item${noteListEditId === note.id ? ' editing' : ''}`;
    item.dataset.id = note.id;
    item.innerHTML = `<div class="nl-swipe-bg"><i class="bi bi-trash3"></i>${I18N.t('note.046')}</div><div class="nl-row" title="${I18N.tA('note.043')}"><span class="nl-dot"></span><div class="nl-main"><div class="nl-title"></div><div class="nl-where"></div></div>
      <button class="nl-jump" title="${I18N.tA('note.044')}" aria-label="${I18N.tA('note.045')}"><i class="bi bi-crosshair"></i></button></div>`;
    item.querySelector('.nl-dot').style.background = noteColorOk(note.color) ? note.color : NOTE_DEFAULT_COLOR;
    item.querySelector('.nl-title').textContent = treeNoteTitle(note) || I18N.t('note.029');
    const state = note.open ? I18N.t('tip.085') : I18N.t('note.013');
    item.querySelector('.nl-where').textContent = entry.global ? I18N.t('note.047', {1: state}) : `${note.name ? I18N.t('note.048', {1: typeof petDisplayName === 'function' ? petDisplayName(note.name) : note.name}) : I18N.t('note.049')}・${state}`;
    const jump = item.querySelector('.nl-jump');
    if (!entry.global && !tab.rootPetName) { jump.disabled = true; jump.title = I18N.t('note.050'); }
    if (noteListEditId === note.id) {
      const ed = document.createElement('div');
      ed.className = 'nl-edit';
      ed.innerHTML = `<input maxlength="${NOTE_TITLE_MAX}" placeholder="${I18N.tA('note.011')}" aria-label="${I18N.tA('note.051')}"><textarea maxlength="${NOTE_TEXT_MAX}" placeholder="${I18N.tA('note.016')}" aria-label="${I18N.tA('note.052')}"></textarea>`;
      ed.querySelector('input').value = note.title || '';
      ed.querySelector('textarea').value = note.text;
      item.appendChild(ed);
    }
    body.appendChild(item);
  });
}
// 跳到便利貼的位置：通用的閃一下；樹上的切到合成樹頁、那個頁籤（子樹開浮動視窗），把便利貼移到畫面中間
function noteJump(entry) {
  const { note } = entry;
  if (entry.global) { noteFxPing(globalNotesLayer().querySelector(`[data-id="${note.id}"]`)); return; }
  const tab = entry.tab;
  if (!tab.rootPetName || !synthesisTabs.includes(tab)) return;
  const nav = document.querySelector('.nav-btn[data-tab="fusion"]');
  if (nav && !nav.classList.contains('active')) nav.click();
  const sub = !!tab.parentId;
  if (sub ? !(subWin.visible && subWin.tabId === tab.id) : activeTabId !== tab.id) switchSynthTab(tab.id);
  const go = () => (sub ? inSubWinCanvas : (fn) => fn())(() => {
    const el = treeNotesLayer().querySelector(`[data-id="${note.id}"]`);
    const p = treeNotePos(note), r = el ? el.getBoundingClientRect() : { width: 0, height: 0 };
    scrollTreeToPoint(p.x + r.width / 2 / canvasZoom, p.y + r.height / 2 / canvasZoom);
    noteFxPing(el);
  });
  requestAnimationFrame(go);
}

// ---------- 操作：拖曳、點一下打開、縮小、刪除、調整大小 ----------
(function setupNotes() {
  // 清單的位置與停靠狀態（停靠且上次展開著：開程式時一起展開）
  ipcRenderer.invoke('store-get', 'noteListUi').then(v => {
    if (!v || typeof v !== 'object') return;
    noteListUi.dock = v.dock === 'left' || v.dock === 'right' ? v.dock : '';
    noteListUi.x = Number.isFinite(v.x) ? v.x : null;
    noteListUi.y = Number.isFinite(v.y) ? v.y : null;
    if (noteListUi.dock && v.open) openNoteList(); else { noteListUi.open = false; noteListPlaceTab(); }
  }).catch(() => {});
  window.addEventListener('resize', () => noteListClamp());
  const btn = document.getElementById('btn-note');
  if (btn) {
    btn.addEventListener('click', addNote);
    btn.addEventListener('contextmenu', (e) => { e.preventDefault(); if (noteList) closeNoteList(); else openNoteList(btn); });
  }

  // 讀回通用便利貼
  (async () => {
    try { globalNotes = filterGlobalNotes(await ipcRenderer.invoke('store-get', 'globalNotes')); } catch (e) { globalNotes = []; }
    renderGlobalNotes();
  })();
  window.addEventListener('resize', () => {
    globalNotesLayer().querySelectorAll('.tree-note').forEach(el => { const n = globalNotes.find(x => x.id === el.dataset.id); if (n) globalNotePlace(el, n); });
  });

  // 關閉合成樹頁籤：樹上的便利貼變回通用便利貼
  if (typeof closeSynthesisTab === 'function') {
    const origClose = closeSynthesisTab;
    closeSynthesisTab = function (tabId) {
      const ids = [tabId, ...synthDescendantsOf(tabId).map(t => t.id)];
      const held = ids.map(id => synthTabById(id)).filter(t => t && t.notes && t.notes.length).map(tab => ({ tab, notes: tab.notes.slice() }));
      const r = origClose.apply(this, arguments);
      if (held.length) notesReleaseFromTabs(held);
      return r;
    };
  }

  let drag = null;
  const inCanvasOf = (el, fn) => (el.closest('#sub-window') ? inSubWinCanvas(fn) : fn());
  // 找到便利貼資料：{ note, global } 或 { note, tab, sub }
  const noteOf = (el) => {
    if (el.closest('#global-notes-layer')) {
      const note = globalNotes.find(n => n.id === el.dataset.id);
      return note ? { note, global: true } : null;
    }
    const sub = !!el.closest('#sub-window');
    return inCanvasOf(el, () => {
      const tab = synthesisTabs.find(t => t.id === canvasTabId());
      const note = tab && (tab.notes || []).find(n => n.id === el.dataset.id);
      return note ? { tab, note, sub } : null;
    });
  };
  const inCtx = (found, fn) => (found.sub ? inSubWinCanvas(fn) : fn());

  document.addEventListener('pointerdown', (e) => {
    const el = e.target.closest && e.target.closest('.tree-note');
    // 調整大小中：點其他地方就結束（右鍵選單上的點擊不算）
    if (treeNoteResizeId && !(el && el.dataset.id === treeNoteResizeId) && !(e.target.closest && e.target.closest('.tree-ctx-menu'))) treeNoteEndResize();
    if (notePicker && !notePicker.el.contains(e.target)) closeNotePicker(); // 點色盤外面：關閉
    if (!el || e.button !== 0) return;
    e.stopPropagation(); // 不拖動畫布
    if (e.target.closest('textarea, input, button')) return;
    const found = noteOf(el);
    if (!found) return;
    e.preventDefault();
    const zoom = found.global ? 1 : inCtx(found, () => canvasZoom);
    const r = el.getBoundingClientRect();
    const base = { el, ...found, zoom, x0: e.clientX, y0: e.clientY, left: parseFloat(el.style.left), top: parseFloat(el.style.top), rect: r, moved: false };
    const grip = e.target.closest('.tree-note-grip');
    if (grip) {
      // 拖外框四角：等比例放大縮小，對角固定不動
      const c = grip.dataset.corner;
      drag = { ...base, resize: true, sx: c.includes('w') ? -1 : 1, sy: c.includes('n') ? -1 : 1, w0: r.width, h0: r.height, size0: treeNoteSize(found.note) };
    } else drag = base;
  }, true);
  // 右鍵：調整大小選單（打字的欄位保留原本的右鍵）
  document.addEventListener('contextmenu', (e) => {
    const el = e.target.closest && e.target.closest('.tree-note');
    if (!el || e.target.closest('textarea, input')) return;
    e.preventDefault();
    e.stopPropagation();
    const found = noteOf(el);
    if (!found) return;
    const { note } = found, key = noteSizeKey(note);
    openSynthCtxMenu(e, [
      { label: I18N.t('note.055', {1: note.open ? I18N.t('note.053') : I18N.t('note.054')}), run: () => treeNoteStartResize(note.id) },
      { label: I18N.t('note.056'), disabled: treeNoteSize(note) === 1, run: () => { delete note[key]; if (found.global) saveGlobalNotes(true); renderAllNotes(); } },
      { label: I18N.t('note.057'), run: () => openNotePicker(e, found) }
    ]);
  }, true);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { treeNoteEndResize(); closeNotePicker(); closeNoteList(); } });
  // 畫布用 mousedown 開始拖曳：在便利貼上按下時不要拖動畫布
  document.addEventListener('mousedown', (e) => { if (e.target.closest && e.target.closest('.tree-note')) e.stopPropagation(); }, true);
  // 在便利貼上滾滾輪：捲動文字，不縮放畫布
  document.addEventListener('wheel', (e) => { if (e.target.closest && e.target.closest('.tree-note')) e.stopPropagation(); }, true);

  document.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x0, dy = e.clientY - drag.y0;
    if (!drag.moved && dx * dx + dy * dy < 16) return;
    const d = drag;
    if (d.resize) {
      d.moved = true;
      const want = d.size0 * (((d.w0 + d.sx * dx) / d.w0 + (d.h0 + d.sy * dy) / d.h0) / 2);
      d.size = Math.round(noteClampSize(want) * 100) / 100;
      const k = 1 - d.size / d.size0; // 對角固定：往左、往上拉時左上角跟著移動
      d.el.style.setProperty('--note-size', String(d.size));
      d.el.style.left = `${d.left + (d.sx < 0 ? d.w0 * k / d.zoom : 0)}px`;
      d.el.style.top = `${d.top + (d.sy < 0 ? d.h0 * k / d.zoom : 0)}px`;
      return;
    }
    if (!d.moved) {
      // 開始拖曳：移到最上層（可以拖出畫布、拖到別的地方），螢幕上的大小不變
      d.moved = true;
      d.el.classList.add('dragging');
      if (!d.global) {
        d.el.style.setProperty('--note-scale', '1');
        globalNotesLayer().appendChild(d.el);
      }
      d.el.style.left = `${d.rect.left}px`;
      d.el.style.top = `${d.rect.top}px`;
    }
    d.el.style.left = `${d.rect.left + dx}px`;
    d.el.style.top = `${d.rect.top + dy}px`;
    noteTrailAdd({ left: d.rect.left + dx, top: d.rect.top + dy, width: d.rect.width, height: d.rect.height }, d.note.color);
    const target = noteDropCanvas(e.clientX, e.clientY);
    d.el.classList.toggle('to-tree', !!target);
  });

  // 放開：決定放在合成樹上，還是變成（維持）通用便利貼
  const drop = (d, cx, cy) => {
    const sx = parseFloat(d.el.style.left), sy = parseFloat(d.el.style.top);
    const target = noteDropCanvas(cx, cy);
    const removeFromOrigin = () => {
      if (d.global) globalNotes = globalNotes.filter(n => n !== d.note);
      else inCtx(d, () => { d.tab.notes = d.tab.notes.filter(n => n !== d.note); });
    };
    if (target) {
      const run = (fn) => (target === 'sub' ? inSubWinCanvas(fn) : fn());
      run(() => {
        const tab = synthesisTabs.find(t => t.id === canvasTabId());
        const same = !d.global && tab === d.tab;
        if (!same && (tab.notes || []).length >= NOTE_MAX) { showAppDialog(I18N.t('note.058', {1: NOTE_MAX})); return; }
        const p = noteScreenToContent(sx, sy);
        if (same) { treeNoteAnchor(d.note, p.x, p.y); return; }
        removeFromOrigin();
        const note = notePlain(d.note);
        treeNoteAnchor(note, p.x, p.y);
        tab.notes = tab.notes || [];
        tab.notes.push(note);
      });
      if (d.global) saveGlobalNotes(true);
    } else if (d.global) {
      Object.assign(d.note, { x: Math.round(sx), y: Math.round(sy) });
      saveGlobalNotes(true);
    } else {
      if (globalNotes.length >= NOTE_MAX) { showAppDialog(I18N.t('note.020', {1: NOTE_MAX})); renderAllNotes(); return; }
      removeFromOrigin();
      globalNotes.push({ ...notePlain(d.note), x: Math.round(sx), y: Math.round(sy) });
      saveGlobalNotes(true);
    }
    renderAllNotes();
  };

  const end = (e) => {
    if (!drag) return;
    const d = drag;
    drag = null;
    d.el.classList.remove('dragging', 'to-tree');
    if (d.resize) {
      if (!d.moved || d.size === undefined) return;
      const key = noteSizeKey(d.note);
      if (d.size === 1) delete d.note[key]; else d.note[key] = d.size;
      if (d.global) {
        Object.assign(d.note, { x: Math.round(parseFloat(d.el.style.left)), y: Math.round(parseFloat(d.el.style.top)) });
        saveGlobalNotes(true);
      } else inCtx(d, () => treeNoteAnchor(d.note, parseFloat(d.el.style.left), parseFloat(d.el.style.top)));
      renderAllNotes();
      return;
    }
    if (d.moved) { drop(d, e.clientX, e.clientY); return; }
    if (treeNoteResizeId === d.note.id || d.note.open) return; // 調整大小中點一下：不打開
    d.note.open = true; // 點一下縮小的便利貼：打開
    if (d.global) saveGlobalNotes(true);
    renderAllNotes();
    const opened = document.querySelector(`.tree-note[data-id="${d.note.id}"]`);
    noteFxGrow(opened);
    const t = opened && opened.querySelector('textarea');
    if (t) t.focus({ preventScroll: true });
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', (e) => { if (drag) { const d = drag; drag = null; d.el.classList.remove('dragging', 'to-tree'); renderAllNotes(); } });

  document.addEventListener('click', async (e) => {
    const b = e.target.closest && e.target.closest('.tree-note-btn');
    if (!b) return;
    const el = b.closest('.tree-note'), found = noteOf(el);
    if (!found) return;
    const { note } = found;
    if (b.dataset.act === 'mini') {
      noteFxShrink(el, () => {
        note.open = false;
        if (found.global) saveGlobalNotes(true);
        renderAllNotes();
        noteFxPop(document.querySelector(`.tree-note[data-id="${note.id}"]`));
      });
      return;
    }
    if (b.dataset.act === 'del') {
      if (note.text.trim() && !(await showAppDialog(I18N.t('note.059', {1: treeNoteTitle(note).slice(0, 40)}), { confirm: true, okText: I18N.t('note.015') }))) return;
      noteDelete([found.global ? { note, global: true } : { note, tab: found.tab }]);
      return;
    }
    if (found.global) saveGlobalNotes(true);
    renderAllNotes();
  });
})();
