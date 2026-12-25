// 網頁版：寵物計算機（頁首「便利貼」旁邊）
// 選一隻想合的寵物 → 列出它的合成公式，填主副寵目前等級就算出合成等級。
// 最高等級自動帶入，算法沿用做寵神器（mixResultLevel、pmChildRanges 含上限提升藥水）
const petCalc = { win: null, picker: null, target: null, lv: new Map(), pick: null, race: 'all', q: '' }; // lv：「第幾組公式|主 0／副 1」→ 目前等級（各組分開算）

const pcImg = (m) => `<img src="${escapeHtml(m.img)}" alt="" loading="lazy" onerror="this.onerror=null;this.src='database/photo/class/${m.race_name}.gif'">`;

const pcKey = (name) => petMaterialName(name).toLowerCase();

// 目標寵物的每組公式：主副寵的名稱與等級範圍
function pcFormulas() {
  const t = petCalc.target;
  return ((t && t.formula_groups) || []).filter(g => g.length === 2)
    .map(g => ({ g, ranges: pmChildRanges({ name: t.name, children: [{ name: g[0].name }, { name: g[1].name }] }) }));
}

// 第 n 組公式的合成等級；兩隻都填了才算
function pcCompute({ ranges }, n) {
  const [a, b] = [0, 1].map(i => Math.min(Number(petCalc.lv.get(`${n}|${i}`)) || 0, ranges[i].max));
  const level = mixResultLevel(a, ranges[0].max, b, ranges[1].max);
  return level ? { level, avg: Math.floor((a + b) / 2), bonus: level - Math.floor((a + b) / 2) } : null;
}

function pcBuild() {
  const win = document.createElement('div');
  win.id = 'pc-window'; // motion.js 用 id 套開窗動效
  win.className = 'pc-window hidden';
  win.setAttribute('role', 'dialog');
  win.innerHTML = `
    <div class="pc-title"><i class="bi bi-calculator"></i><b></b><button type="button" class="pc-x" data-pc="close"><i class="bi bi-x-lg"></i></button></div>
    <div class="pc-body"><div class="pc-slots"></div><div class="pc-out"></div></div>`;
  document.body.appendChild(win);
  petCalc.win = win;

  win.addEventListener('click', (e) => {
    const b = e.target.closest('[data-pc]');
    if (!b) return;
    if (b.dataset.pc === 'close') pcCloseWin();
    else if (b.dataset.pc === 'pick') pcOpenPicker();
  });
  win.addEventListener('input', (e) => {
    if (!e.target.matches('.pc-lv')) return;
    pcSetLevel(e.target, e.target.value);
  });
  // 打完（Enter 或離開欄位）：超出範圍的改回範圍內
  win.addEventListener('change', (e) => {
    if (!e.target.matches('.pc-lv') || e.target.value === '') return;
    const v = Math.max(Number(e.target.min), Math.min(Number(e.target.max), Math.floor(Number(e.target.value) || 0)));
    e.target.value = String(v);
    pcSetLevel(e.target, e.target.value);
  });
  win.querySelector('.pc-title').addEventListener('pointerdown', (e) => {
    if (e.target.closest('button') || window.matchMedia('(max-width: 760px)').matches) return;
    const r = win.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
    const move = (ev) => {
      win.style.left = `${Math.min(innerWidth - 80, Math.max(80 - r.width, ev.clientX - dx))}px`;
      win.style.top = `${Math.min(innerHeight - 40, Math.max(0, ev.clientY - dy))}px`;
      win.style.translate = 'none';
    };
    const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (petCalc.picker && !petCalc.picker.classList.contains('hidden')) pcClosePicker();
    else pcCloseWin();
  });
}

function pcRender() {
  const win = petCalc.win, t = petCalc.target, list = pcFormulas();
  win.querySelector('.pc-title b').textContent = I18N.t('pc.title');
  win.querySelector('.pc-slots').innerHTML = `
    <div class="pc-slot">
      <button type="button" class="pc-face" data-pc="pick">${t ? pcImg(t) : '<i class="bi bi-plus-lg"></i>'}</button>
      <b class="pc-name">${t ? escapeHtml(petDisplayName(t.name)) : I18N.t('pc.choose')}</b>
      ${t ? `<small>${I18N.t('pc.range', { 1: t.level, 2: t.max_level })}</small>` : ''}
    </div>`;
  const out = win.querySelector('.pc-out');
  if (!t || !list.length) { out.innerHTML = `<p class="pc-hint">${I18N.t(t ? 'pc.noformula' : 'pc.needpet')}</p>`; return; }
  out.innerHTML = `<div class="pc-hint">${I18N.t('pc.needlv')}</div>` + list.map(({ g, ranges }, n) => `
    <div class="pc-formula" data-n="${n}">
      <div class="pc-mats">${g.map((p, i) => {
    const r = ranges[i], m = nameToMonsterMap[p.name.toLowerCase()] || nameToMonsterMap[pcKey(p.name)], e = petEnhance(p.name);
    return `<div class="pc-mat">
          <span class="pc-role">${I18N.t(i ? 'pc.sub' : 'pc.main')}</span>
          ${m ? pcImg(m) : ''}<b class="pc-name">${escapeHtml(petDisplayName(p.name))}</b>
          <small>${I18N.t('pc.range', { 1: r.base, 2: r.natMax || r.max })}</small>
          ${r.potion ? `<small class="pc-potion">${I18N.t('pc.potion', { 1: r.max })}</small>` : ''}
          ${e ? `<small class="pc-potion">${I18N.t('pc.enh', { 1: e.mult, 2: e.stones })}</small>` : ''}
          <label>${I18N.t('pc.current')}<input type="number" class="pc-lv" data-key="${n}|${i}" inputmode="numeric" min="${r.base}" max="${r.max}" value="${escapeHtml(petCalc.lv.get(`${n}|${i}`) || '')}"></label>
        </div>`;
  }).join('<span class="pc-plus">＋</span>')}</div>
      <div class="pc-res"></div>
    </div>`).join('');
  pcRenderResults();
}

function pcSetLevel(input, value) {
  petCalc.lv.set(input.dataset.key, value);
  pcRenderResults();
}

// 只重畫各組的結果（打字時不動輸入欄位）
function pcRenderResults() {
  const m = petCalc.target, list = pcFormulas();
  petCalc.win.querySelectorAll('.pc-formula').forEach(card => {
    const out = card.querySelector('.pc-res'), c = pcCompute(list[card.dataset.n], card.dataset.n);
    if (!c) { out.innerHTML = ''; return; }
    // 和做寵神器相同：低於初等時，160 以下可以合成後再練等；更高就合不出來
    const [cls, note] = c.level > m.max_level ? ['bad', I18N.t('pc.over', { 1: m.max_level })]
      : c.level >= m.level ? ['ok', I18N.t('pc.ok')]
      : pmCanTrainFrom(c.level, { base: m.level, max: m.max_level }) ? ['warn', I18N.t('pc.train', { 1: m.level })]
      : ['bad', I18N.t('pc.below', { 1: m.level })];
    out.innerHTML = `<em class="${cls}">${note}</em><span class="pc-num"><b class="pc-level">Lv.${c.level}</b><small>${I18N.t('pc.detail', { 1: c.avg, 2: c.bonus })}</small></span>`;
  });
}

// ---------- 動效（只有「全開」播放；畫布沿用 motion.js） ----------
const PC_PROJECT = 700; // 掃下展開（毫秒）
const PC_SHUT_Y = 340, PC_SHUT_X = 300, PC_FADE = 260, PC_COLLAPSE = PC_SHUT_Y + PC_SHUT_X + PC_FADE; // 關閉：上下閉合、左右收束、消散
const pcFx = () => (window.motionFx && window.motionFx.fxOn() ? window.motionFx : null);
let pcStops = [];
function pcStopFx() { pcStops.splice(0).forEach(stop => stop()); }

// 選寵物視窗：梯形光束由上往下掃，掃到哪裡畫面出現到哪裡
function pcProject(win) {
  pcStopFx();
  const fx = pcFx(), r = win.getBoundingClientRect();
  if (!fx || r.height < 40) return;
  // 掃描中先把看得到的卡片畫好，否則被裁掉時瀏覽器不畫內容，光掃過去是空格子
  [...win.querySelectorAll('.pc-card')].slice(0, 70).forEach(c => { c.style.contentVisibility = 'visible'; c.querySelectorAll('img').forEach(i => { i.loading = 'eager'; }); });
  const reveal = win.animate([{ clipPath: 'inset(0 0 100% 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: PC_PROJECT, easing: 'linear' });
  const stopStage = fx.stage({ left: r.left, top: r.top, width: r.width, height: r.height }, 1100, (g, t) => {
    const k = t / PC_PROJECT;
    if (k > 1.25) return false;
    const fade = k < 1 ? 1 : 1 - (k - 1) * 4, y = Math.min(1, k) * r.height;
    g.globalCompositeOperation = 'lighter';
    const cx = r.width / 2, beam = g.createLinearGradient(0, 0, 0, Math.max(1, y));
    beam.addColorStop(0, `rgba(165, 243, 252, ${0.45 * fade})`); beam.addColorStop(1, `rgba(34, 211, 238, ${0.1 * fade})`);
    g.fillStyle = beam;
    g.beginPath(); g.moveTo(cx - 36, 0); g.lineTo(cx + 36, 0); g.lineTo(r.width, y); g.lineTo(0, y); g.closePath(); g.fill();
    [[14, 0.12], [6, 0.3], [2, 0.95]].forEach(([h, a]) => { g.fillStyle = `rgba(165, 243, 252, ${a * fade})`; g.fillRect(0, y - h / 2, r.width, h); });
    return true;
  });
  pcStops.push(() => { reveal.cancel(); stopStage(); });
}

// 視窗要收掉前先複製一份目前的樣子給動效用（選寵物清單只留看得到的卡片）
function pcSnapshot(win) {
  const r = win.getBoundingClientRect(), copy = win.cloneNode(true), grid = win.querySelector('.pc-grid');
  copy.removeAttribute('id');
  if (grid) {
    const g = grid.getBoundingClientRect(), cards = [...copy.querySelector('.pc-grid').children];
    [...grid.children].forEach((c, i) => {
      const b = c.getBoundingClientRect();
      if (b.bottom <= g.top || b.top >= g.bottom) cards[i].remove(); else cards[i].style.contentVisibility = 'visible';
    });
    copy.querySelector('.pc-search').value = win.querySelector('.pc-search').value;
  }
  return { copy, r, top: win.scrollTop };
}

// 把視窗目前的樣子畫成一張圖（粒子的顏色從這張圖取樣）
function pcPaint(win) {
  const r = win.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
  const cv = document.createElement('canvas'), g = cv.getContext('2d');
  cv.width = Math.ceil(r.width * dpr); cv.height = Math.ceil(r.height * dpr);
  g.scale(dpr, dpr); g.translate(-r.left, -r.top);
  const grid = win.querySelector('.pc-grid'), gr = grid && grid.getBoundingClientRect(); // 計算機本體沒有清單
  const clear = (c) => !c || c === 'transparent' || /,\s*0\)$/.test(c);
  const text = (str, cs, x, y) => { g.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`; g.fillStyle = cs.color; g.textBaseline = 'middle'; g.fillText(str, x, y); };
  // 清單裡只處理看得到的卡片；看不到的連裡面的元素都不要量（逐一量幾百張卡會卡住好幾秒）
  const seen = [...(grid ? grid.children : [])].filter(c => { const b = c.getBoundingClientRect(); return b.bottom > gr.top && b.top < gr.bottom; });
  [win, ...[...win.querySelectorAll('*')].filter(el => el === grid || !grid?.contains(el)), ...seen.flatMap(c => [c, ...c.querySelectorAll('*')])].forEach(el => {
    const b = el.getBoundingClientRect(), inGrid = el !== grid && !!grid?.contains(el);
    if (!b.width || !b.height) return;
    const cs = getComputedStyle(el);
    g.save();
    if (inGrid) { g.beginPath(); g.rect(gr.left, gr.top, gr.width, gr.height); g.clip(); }
    g.beginPath(); g.roundRect(b.left, b.top, b.width, b.height, parseFloat(cs.borderTopLeftRadius) || 0);
    if (!clear(cs.backgroundColor)) { g.fillStyle = cs.backgroundColor; g.fill(); }
    if (parseFloat(cs.borderTopWidth) && !clear(cs.borderTopColor)) { g.strokeStyle = cs.borderTopColor; g.lineWidth = parseFloat(cs.borderTopWidth); g.stroke(); }
    if (el.tagName === 'IMG') {
      if (el.complete && el.naturalWidth) {
        const k = Math.min(b.width / el.naturalWidth, b.height / el.naturalHeight), w = el.naturalWidth * k, h = el.naturalHeight * k;
        g.drawImage(el, b.left + (b.width - w) / 2, b.top + (b.height - h) / 2, w, h);
      }
    } else if (el.tagName === 'INPUT') {
      text(el.value || el.placeholder || '', cs, b.left + parseFloat(cs.paddingLeft), b.top + b.height / 2);
    } else if (el.tagName === 'I') { // 圖示字型畫在 ::before
      const icon = getComputedStyle(el, '::before'), ch = icon.content.replace(/^["']|["']$/g, '');
      if (ch && ch !== 'none') text(ch, icon, b.left, b.top + b.height / 2);
    } else {
      el.childNodes.forEach(n => {
        if (n.nodeType !== 3 || !n.textContent.trim()) return;
        const range = document.createRange();
        range.selectNodeContents(n);
        const t = range.getBoundingClientRect();
        text(n.textContent.trim(), cs, t.left, t.top + t.height / 2);
      });
    }
    g.restore();
  });
  return { img: cv, r };
}

// 按確認：選寵物視窗分解成上萬顆光粒，沿漩渦飛行，拼成計算機（WebGL）
const PC_NANO = 1900, PC_NANO_MAX = 18000; // 時間（毫秒）、粒子數上限
const PC_NANO_VS = `attribute vec2 a,b;attribute vec3 ca,cb;attribute float s,ox;uniform float t,size;uniform mediump float glow;uniform vec2 res,mid;varying vec4 col;
void main(){
 float d=s*.34,k=clamp((t-d*(ox+.3))/.56,0.,1.);k=k*k*(3.-2.*k);
 float f=sin(k*3.14159);
 vec2 c=mix(a,b,k)-mid;float ang=f*(2.2+s*1.4)*(1.-min(length(c)/600.,.8));
 c=mat2(cos(ang),sin(ang),-sin(ang),cos(ang))*c;
 c*=1.+f*(fract(s*13.7)-.35)*.55;
 c+=f*vec2(sin(s*91.+t*9.),cos(s*57.+t*8.))*26.;
 float z=1.+f*(fract(s*7.3)-.3)*.7;
 vec2 p=c*z+mid;
 vec3 rgb=mix(ca,cb,k)+f*mix(vec3(.1,.75,1.),vec3(.7,.35,1.),fract(s*3.1))*.9;
 gl_PointSize=size*mix(1.12,.75+f*.2,f)*z*(1.+glow*f*2.5);
 float alpha=smoothstep(0.,.1,t)*(1.-smoothstep(.9,1.,t));
 col=vec4(rgb,alpha*mix(1.,.16*f,glow));
 gl_Position=vec4(p.x/res.x*2.-1.,1.-p.y/res.y*2.,0.,1.);}`;
const PC_NANO_FS = `precision mediump float;varying vec4 col;uniform mediump float glow;
void main(){float a=col.a;if(glow>0.)a*=max(0.,1.-length(gl_PointCoord-.5)*2.);gl_FragColor=vec4(col.rgb,a);}`;

// 圖上每隔 cell 取一點：[畫面座標 x, y, r, g, b, 在視窗裡由左到右的比例]
function pcCells({ img, r }, cell) {
  const d = img.getContext('2d').getImageData(0, 0, img.width, img.height).data, dpr = img.width / r.width, out = [];
  for (let y = cell / 2; y < r.height; y += cell) for (let x = cell / 2; x < r.width; x += cell) {
    const i = (Math.floor(y * dpr) * img.width + Math.floor(x * dpr)) * 4;
    if (d[i + 3] > 40) out.push([r.left + x, r.top + y, d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, x / r.width]);
  }
  return out;
}

async function pcNano(from) {
  const win = petCalc.win;
  // 計算機先隱形、選寵物畫面先停在原地，等計算機的圖載好再開始
  const hide = win.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 1, fill: 'forwards' });
  const still = from.img, cv = document.createElement('canvas');
  still.className = cv.className = 'pc-nano';
  Object.assign(still.style, { left: `${from.r.left}px`, top: `${from.r.top}px`, width: `${from.r.width}px`, height: `${from.r.height}px` });
  document.body.appendChild(still);
  let frame = 0, timer = 0, gl = null, dead = false, reveal = null;
  const stop = () => {
    if (dead) return;
    dead = true;
    cancelAnimationFrame(frame); clearTimeout(timer); hide.cancel(); reveal?.cancel(); still.remove(); cv.remove();
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
  };
  pcStops.push(stop);
  await Promise.race([Promise.all([...win.querySelectorAll('img')].map(i => i.decode().catch(() => {}))), new Promise(done => setTimeout(done, 350))]);
  if (dead) return;
  try {
    const to = pcPaint(win), dpr = Math.min(1.5, devicePixelRatio || 1);
    const cell = Math.max(4, Math.sqrt(from.r.width * from.r.height / PC_NANO_MAX));
    const a = pcCells(from, cell), b = pcCells(to, cell), count = Math.max(a.length, b.length);
    cv.width = Math.ceil(innerWidth * dpr); cv.height = Math.ceil(innerHeight * dpr);
    gl = cv.getContext('webgl');
    if (!gl || !a.length || !b.length) throw new Error('no webgl');
    const prog = gl.createProgram();
    [[gl.VERTEX_SHADER, PC_NANO_VS], [gl.FRAGMENT_SHADER, PC_NANO_FS]].forEach(([type, src]) => { const sh = gl.createShader(type); gl.shaderSource(sh, src); gl.compileShader(sh); gl.attachShader(prog, sh); });
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    gl.useProgram(prog);
    const data = new Float32Array(count * 12);
    for (let i = 0; i < count; i++) {
      const p = a[Math.floor(i * a.length / count)], q = b[Math.floor(i * b.length / count)];
      data.set([p[0], p[1], q[0], q[1], p[2], p[3], p[4], q[2], q[3], q[4], Math.random(), p[5]], i * 12);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    [['a', 2, 0], ['b', 2, 2], ['ca', 3, 4], ['cb', 3, 7], ['s', 1, 10], ['ox', 1, 11]].forEach(([name, n, off]) => { const at = gl.getAttribLocation(prog, name); gl.enableVertexAttribArray(at); gl.vertexAttribPointer(at, n, gl.FLOAT, false, 48, off * 4); });
    const u = (name) => gl.getUniformLocation(prog, name), ut = u('t'), uglow = u('glow');
    gl.uniform1f(u('size'), cell * dpr);
    gl.uniform2f(u('res'), innerWidth, innerHeight);
    gl.uniform2f(u('mid'), to.r.left + to.r.width / 2, to.r.top + to.r.height / 2);
    gl.viewport(0, 0, cv.width, cv.height);
    gl.enable(gl.BLEND);
    document.body.appendChild(cv);
    still.animate([{ opacity: 1 }, { opacity: 0 }], { duration: PC_NANO * 0.14, fill: 'forwards' });
    reveal = win.animate([{ opacity: 0 }, { opacity: 0, offset: 0.82 }, { opacity: 1 }], { duration: PC_NANO, fill: 'forwards' });
    hide.cancel();
    let t0 = 0;
    const tick = (now) => {
      t0 = t0 || now;
      const t = (now - t0) / PC_NANO;
      if (t >= 1) return stop();
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.uniform1f(ut, t);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.uniform1f(uglow, 0); gl.drawArrays(gl.POINTS, 0, count);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE); gl.uniform1f(uglow, 1); gl.drawArrays(gl.POINTS, 0, count);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    timer = setTimeout(stop, PC_NANO + 700); // 視窗在背景時動畫不會跑，時間到也要收掉
  } catch (err) { // 不支援 WebGL：舊畫面淡出、計算機淡入
    console.warn(err);
    hide.cancel();
    still.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 250, fill: 'forwards' });
    timer = setTimeout(stop, 260);
  }
}

// 一根管狀光束（中心 cx, y，長度 len）
function pcTube(g, cx, y, len, alpha) {
  if (len < 1 || alpha <= 0) return;
  g.lineCap = 'round';
  [[22, 'rgba(34, 211, 238,', 0.16], [12, 'rgba(34, 211, 238,', 0.45], [7, 'rgba(165, 243, 252,', 0.9], [2.5, 'rgba(255, 255, 255,', 1]].forEach(([w, c, a]) => {
    g.strokeStyle = `${c} ${a * alpha})`; g.lineWidth = w;
    g.beginPath(); g.moveTo(cx - len / 2, y); g.lineTo(cx + len / 2, y); g.stroke();
  });
}

// 關閉：上下兩根管狀光束往中間閉合，再左右收到中心一點後消散。hide 立刻執行，動效只畫複本，不擋操作
function pcCollapse(win, hide) {
  pcStopFx();
  const fx = pcFx();
  const snap = fx && pcSnapshot(win);
  hide();
  if (!snap || snap.r.height < 40) return;
  const r = snap.r, ghost = document.createElement('div');
  ghost.className = 'pc-ghost';
  ghost.setAttribute('aria-hidden', 'true');
  Object.assign(ghost.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  ghost.appendChild(snap.copy);
  document.body.appendChild(ghost);
  snap.copy.scrollTop = snap.top;
  const ease = 'cubic-bezier(0.55, 0, 0.8, 0.45)';
  const squeeze = ghost.animate([{ clipPath: 'inset(0 0 0 0)', filter: 'brightness(1)' }, { clipPath: 'inset(50% 0 50% 0)', filter: 'brightness(2.4)' }],
    { duration: PC_SHUT_Y, easing: ease, fill: 'forwards' });
  const PAD = 40, cx = PAD + r.width / 2, cy = PAD + r.height / 2;
  const sparks = Array.from({ length: 22 }, () => ({ a: Math.random() * 6.28, v: 30 + Math.random() * 90, size: 1 + Math.random() * 2.2 }));
  const inOut = (k) => k * k * (3 - 2 * k);
  const stopStage = fx.stage({ left: r.left - PAD, top: r.top - PAD, width: r.width + PAD * 2, height: r.height + PAD * 2 }, 1100, (g, t) => {
    if (t > PC_COLLAPSE) { ghost.remove(); return false; }
    g.globalCompositeOperation = 'lighter';
    if (t < PC_SHUT_Y) { // 只動上下
      const gap = r.height / 2 * (1 - Math.pow(t / PC_SHUT_Y, 2.4));
      pcTube(g, cx, cy - gap, r.width, 1); pcTube(g, cx, cy + gap, r.width, 1);
      return true;
    }
    if (t < PC_SHUT_Y + PC_SHUT_X) { // 閉合後只動左右
      const k = (t - PC_SHUT_Y) / PC_SHUT_X;
      pcTube(g, cx, cy, Math.max(2, r.width * (1 - inOut(k))), 1);
      return true;
    }
    const k = (t - PC_SHUT_Y - PC_SHUT_X) / PC_FADE, size = 26 * (1 - k); // 一點：消散
    if (size > 0.5) {
      const dot = g.createRadialGradient(cx, cy, 0, cx, cy, size);
      dot.addColorStop(0, '#fff'); dot.addColorStop(0.3, 'rgba(165, 243, 252, 0.95)'); dot.addColorStop(1, 'rgba(34, 211, 238, 0)');
      g.fillStyle = dot; g.fillRect(cx - size, cy - size, size * 2, size * 2);
    }
    sparks.forEach(p => {
      g.fillStyle = `rgba(165, 243, 252, ${1 - k})`;
      g.beginPath(); g.arc(cx + Math.cos(p.a) * p.v * k, cy + Math.sin(p.a) * p.v * k, p.size * (1 - k * 0.6), 0, 6.29); g.fill();
    });
    return true;
  });
  const timer = setTimeout(() => ghost.remove(), PC_COLLAPSE + 300); // 視窗在背景時畫布不會跑
  pcStops.push(() => { clearTimeout(timer); squeeze.cancel(); ghost.remove(); stopStage(); });
}

const pcCloseWin = () => pcCollapse(petCalc.win, () => petCalc.win.classList.add('hidden'));
const pcClosePicker = () => pcCollapse(petCalc.picker.querySelector('.pc-picker-win'), () => petCalc.picker.classList.add('hidden'));

// ---------- 選寵物（像圖鑑：類型＋搜尋，選好按確認） ----------
function pcBuildPicker() {
  const box = document.createElement('div');
  box.className = 'pc-picker hidden';
  box.innerHTML = `
    <div class="pc-picker-win" role="dialog">
      <div class="pc-title"><i class="bi bi-search"></i><b></b><input type="search" class="pc-search" autocomplete="off"></div>
      <div class="pc-races race-filter-bar"></div>
      <div class="pc-grid"></div>
      <div class="pc-foot"><span class="pc-chosen"></span><button type="button" class="btn-export" data-pk="cancel"></button><button type="button" class="btn-export pc-ok" data-pk="ok"></button></div>
    </div>`;
  document.body.appendChild(box);
  petCalc.picker = box;
  box.addEventListener('click', (e) => {
    const race = e.target.closest('[data-race]'), card = e.target.closest('.pc-card'), b = e.target.closest('[data-pk]');
    if (race) { petCalc.race = race.dataset.race; pcRenderGrid(); }
    else if (card) { petCalc.pick = monsters[Number(card.dataset.i)]; pcMarkPick(); }
    else if (b && b.dataset.pk === 'ok') pcConfirm();
    else if (b || e.target === box) pcClosePicker();
  });
  box.querySelector('.pc-search').addEventListener('input', (e) => { petCalc.q = e.target.value; pcRenderGrid(); });
}

function pcOpenPicker() {
  if (!petCalc.picker) pcBuildPicker();
  Object.assign(petCalc, { pick: petCalc.target, race: 'all', q: '' });
  const box = petCalc.picker;
  box.querySelector('.pc-title b').textContent = I18N.t('pc.choose');
  const search = box.querySelector('.pc-search');
  search.value = '';
  search.placeholder = I18N.t('pc.search');
  // 類型按鈕照圖鑑的（語言跟著走）
  box.querySelector('.pc-races').innerHTML = [...document.querySelectorAll('#view-monsters .race-tab[data-race], .race-filter-bar:not(.pc-races) .race-tab[data-race]')]
    .filter((el, i, all) => all.findIndex(x => x.dataset.race === el.dataset.race) === i).map(el => el.outerHTML).join('');
  box.querySelector('[data-pk="cancel"]').textContent = I18N.t('pc.cancel');
  box.querySelector('[data-pk="ok"]').textContent = I18N.t('pc.confirm');
  box.classList.remove('hidden');
  pcRenderGrid();
  pcProject(box.querySelector('.pc-picker-win'));
  if (!window.matchMedia('(max-width: 760px)').matches) search.focus();
}

function pcRenderGrid() {
  const box = petCalc.picker, q = petCalc.q.toLowerCase().trim();
  box.querySelectorAll('.pc-races .race-tab').forEach(t => t.classList.toggle('active', t.dataset.race === petCalc.race));
  const list = monsters.map((m, i) => [m, i]).filter(([m]) => (petCalc.race === 'all' || m.race_name === petCalc.race)
    && (!q || `${m.name} ${m.code || ''} ${m.id || ''} ${m.level || ''} ${petAliasesOf(m.name).join(' ')}`.toLowerCase().includes(q) || petWordHit(m.name, q)));
  const grid = box.querySelector('.pc-grid');
  grid.innerHTML = list.length ? list.map(([m, i]) => `<button type="button" class="pc-card" data-i="${i}">${pcImg(m)}<b>${escapeHtml(petDisplayName(m.name))}</b><small>Lv.${m.level}</small></button>`).join('')
    : `<p class="pc-hint">${I18N.t('pc.none')}</p>`;
  grid.scrollTop = 0;
  pcMarkPick();
}

function pcMarkPick() {
  const box = petCalc.picker, m = petCalc.pick;
  box.querySelectorAll('.pc-card').forEach(c => c.classList.toggle('on', monsters[Number(c.dataset.i)] === m));
  box.querySelector('.pc-chosen').textContent = m ? `${petDisplayName(m.name)}（Lv.${m.level}）` : '';
  box.querySelector('[data-pk="ok"]').disabled = !m;
}

function pcConfirm() {
  if (petCalc.target !== petCalc.pick) petCalc.lv.clear(); // 換了寵物：等級重新輸入
  petCalc.target = petCalc.pick;
  pcStopFx();
  const snap = pcFx() && pcPaint(petCalc.picker.querySelector('.pc-picker-win'));
  petCalc.picker.classList.add('hidden');
  pcRender();
  if (snap) pcNano(snap);
  petCalc.win.querySelector('.pc-lv')?.focus({ preventScroll: true });
}

pcBuild(); // 先建好（隱藏），後面載入的 motion.js 才找得到
document.getElementById('btn-petcalc')?.addEventListener('click', () => {
  if (!petCalc.win.classList.contains('hidden')) return pcCloseWin();
  pcStopFx();
  petCalc.win.classList.remove('hidden');
  pcRender();
});
