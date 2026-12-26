// 網頁沒有 Node 權限：檔案與主程式功能都透過 preload.js 提供的 window.nativeApi（見 preload.js、main.js 的 fs-sync）
// 下面三個是相容用的小介面，讓其餘程式維持原本的寫法：路徑一律是相對於程式資料夾的字串
const ipcRenderer = { invoke: (channel, ...args) => window.nativeApi.invoke(channel, ...args) };
const fs = {
  existsSync: (p) => window.nativeApi.fs.existsSync(p),
  readFileSync: (p) => window.nativeApi.fs.readFileSync(p),
  readdirSync: (p) => window.nativeApi.fs.readdirSync(p),
  mkdirSync: (p) => window.nativeApi.fs.mkdirSync(p),
  writeFileSync: (p, text) => window.nativeApi.fs.writeFileSync(p, text),
  watch: (p, optionsOrCallback, callback) => window.nativeApi.watch(p, typeof optionsOrCallback === 'function' ? optionsOrCallback : callback)
};
const __dirname = ''; // 程式資料夾（相對路徑的起點）
const path = {
  join: (...parts) => parts.filter(Boolean).join('/').replace(/[\\/]+/g, '/'),
  dirname: (p) => p.slice(0, Math.max(0, p.lastIndexOf('/'))),
  extname: (p) => { const m = /\.[^./]*$/.exec(p); return m ? m[0] : ''; },
  basename: (p, ext) => { const b = p.slice(p.lastIndexOf('/') + 1); return ext && b.endsWith(ext) ? b.slice(0, -ext.length) : b; }
};

// State Variables
let monsters = [];
let monstersMap = {}; // id -> monster, and name.toLowerCase() -> monster
let nameToMonsterMap = {};
let targetIdToMonsterMap = {}; // target_id(編號) -> monster
let mixItems = [];
let detailHistoryStack = [];
let currentDetailsMonsterId = null;

// Pagination and Filtering State (Monsters Tab)
let currentPage = 1;
const itemsPerPage = 32;
let filteredMonsters = [];
let activeRaceFilter = 'all';
let monsterDropOnly = false; // 寵物圖鑑「可掉落」開關（不存檔）

// Synthesis Tree Tabs State
let synthesisTabs = []; // Array of { id, title, rootPetName, maxDepth, formulaSelections, nodeOverrides, collapsedNodes }
let activeTabId = null;
let summaryListMode = 'merged'; // 'merged' | 'individual'
let tabIdCounter = 1;

// Pan & Zoom State for Canvas
let canvasZoom = 1.0;
let isPanning = false;
let startPanX = 0, startPanY = 0;
let startScrollLeft = 0, startScrollTop = 0;
// 合成樹本體的範圍（內容座標）。畫面捲動範圍以此為準；縮放只改變比例，位置由捲動軸負責
let treeBounds = { x: 0, y: 0, w: 0, h: 0 };
// 樹比畫面小的方向上，樹在畫面內的位移（限制在畫面範圍內）；樹比畫面大的方向則由捲動軸負責
let treeOffset = { x: 0, y: 0 };
let startOffsetX = 0, startOffsetY = 0;

// 打包版解密後的資料（{ monsters, mixItems, maps }）；開發模式為 null
let packedAppData = null;

// Initial Load
// Initial Load
async function init() {
  try {
    // 打包版：從主程式取得解密後的資料（寵物、物品、地圖）；開發模式回傳 null，改讀原始資料
    packedAppData = await ipcRenderer.invoke('load-app-data');

    // Load and compile monsters dynamically from database/data or data/monsters.json
    compileAndLoadMonstersData();
    loadMapsData();
    
    // Load mix items
    try {
      mixItems = packedAppData ? packedAppData.mixItems
        : JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'mix_items.json'), 'utf8'));
      mixItems.forEach(item => {
        item.img = `database/photo/item/${item.race}${item.grade}.webp`;
      });
    } catch (e) {
      mixItems = [];
    }

    console.log(`Loaded ${monsters.length} monsters.`);

    // Initialize layout & tabs
    setupTabNavigation();
    setupMonstersTab();
    setupMapsTab();
    setupPetMaker();
    setupSynthesisTreeWorkspace();

    setupOutputDirControls();
    setupLocateSearches();
    await loadUserStore(); // 常用公式、GP 售價（第一個合成樹頁籤建立前讀取）
    setupFormulaFavorites();
    setupGpCalculator();
    setupGpTabs();
    setupTargetQtyInput();
    setupTrainMaxInput();

    // Setup Real-Time File Watcher（打包版資料已內建，不需監看）
    if (!packedAppData) setupDataWatcher();

    // Create default tab 1 EMPTY by default on startup
    createNewSynthesisTab(null, '1');
    
    // Default show monsters tab
    applyMonsterFilters();
    applyMapFilters();
    renderPetMaker();

    // 自動存檔與回檔
    // 網頁版沒有自動存檔：用「儲存檔案」「開啟存檔」

  } catch (err) {
    console.error("Initialization error:", err);
  }
}

// -------------------------------------------------------------
// DYNAMIC DATA REBUILD & REAL-TIME FILE WATCHER
// -------------------------------------------------------------
function compileAndLoadMonstersData() {
  const databaseDataDir = path.join(__dirname, 'database', 'data');
  const photoPetDir = path.join(__dirname, 'database', 'photo', 'pet');
  const monstersJsonPath = path.join(__dirname, 'data', 'monsters.json');

  const raceMap = {
    "dragon": 0, "龍": 0,
    "devil": 1, "惡魔": 1,
    "animal": 2, "動物": 2,
    "bird": 3, "鳥": 3,
    "insect": 4, "昆蟲": 4,
    "plant": 5, "植物": 5,
    "mystery": 6, "神秘": 6,
    "metal": 7, "金屬": 7
  };
  const raceKeys = ["dragon", "devil", "animal", "bird", "insect", "plant", "mystery", "metal"];

  let compiledList = [];

  try {
    if (packedAppData) {
      compiledList = packedAppData.monsters;
    } else if (fs.existsSync(databaseDataDir)) {
      const dbFiles = fs.readdirSync(databaseDataDir).filter(f => f.toLowerCase().endsWith('.json'));

      const photoFilesMap = {};
      if (fs.existsSync(photoPetDir)) {
        fs.readdirSync(photoPetDir).forEach(pf => {
          const ext = path.extname(pf);
          const base = path.basename(pf, ext);
          photoFilesMap[base.toLowerCase()] = pf;
        });
      }

      const nameToImgMap = {};
      const codeToImgMap = {};

      dbFiles.forEach(filename => {
        try {
          const filePath = path.join(databaseDataDir, filename);
          const raw = fs.readFileSync(filePath, 'utf8');
          const data = JSON.parse(raw);
          const code = (data['代碼'] || '').trim();
          const name = (data['名稱'] || '').trim();

          let imgRel = '';
          if (code.toLowerCase() in photoFilesMap) {
            imgRel = `database/photo/pet/${photoFilesMap[code.toLowerCase()]}`;
          } else {
            imgRel = data['寵物圖片'] || '';
          }

          if (code) codeToImgMap[code.toLowerCase()] = imgRel;
          if (name) nameToImgMap[name.toLowerCase()] = imgRel;
        } catch (e) {}
      });

      dbFiles.forEach(filename => {
        try {
          const filePath = path.join(databaseDataDir, filename);
          const raw = fs.readFileSync(filePath, 'utf8');
          const data = JSON.parse(raw);

          const code = (data['代碼'] || '').trim();
          const name = (data['名稱'] || '').trim();
          if (!name) return;

          // 同時支援新舊兩種 JSON 格式：新格式欄位在「基本資料」內，舊格式為頂層欄位
          const basic = data['基本資料'] || {};
          const level = parseInt(String(basic['基礎等級'] || data['基础等级'] || 1).replace(/,/g, ''), 10);
          const maxLevel = parseInt(String(basic['最大基礎等級'] || data['最大默认等级'] || (level + 25)).replace(/,/g, ''), 10);
          const rawRace = (data['類型'] || 'dragon').toLowerCase().trim();
          let raceId = raceMap[rawRace.replace(/[族類]$/, '')];
          if (raceId === undefined) {
            console.warn(`Unknown race "${rawRace}" in ${filename}, fallback to dragon`);
            raceId = 0;
          }
          const raceStr = raceKeys[raceId];
          const dropable = data['是否可掉落'] !== undefined
            ? data['是否可掉落'] === '可掉落'
            : (data['標籤'] || []).includes('可掉落');

          let imgPath = '';
          if (code.toLowerCase() in photoFilesMap) {
            imgPath = `database/photo/pet/${photoFilesMap[code.toLowerCase()]}`;
          } else {
            imgPath = data['寵物圖片'] || '';
          }

          const rawFormulas = data['合成公式'] || {};
          const formulaGroups = [];
          if (typeof rawFormulas === 'object' && rawFormulas !== null) {
            Object.values(rawFormulas).forEach(groupList => {
              if (Array.isArray(groupList) && groupList.length === 2) {
                const parsedGroup = groupList.map(ing => {
                  const ingName = (ing['寵物名稱'] || '').trim();
                  const ingUrl = ing['寵物圖片'] || '';

                  let ingImgPath = '';
                  if (ingName.toLowerCase() in nameToImgMap) {
                    ingImgPath = nameToImgMap[ingName.toLowerCase()];
                  } else {
                    const match = ingUrl.match(/(mh\d+)/i);
                    if (match && match[1].toLowerCase() in photoFilesMap) {
                      ingImgPath = `database/photo/pet/${photoFilesMap[match[1].toLowerCase()]}`;
                    } else {
                      ingImgPath = ingUrl;
                    }
                  }

                  return {
                    name: ingName,
                    img: ingImgPath,
                    mix_item_name: ing['階具名稱'] || '',
                    mix_item_icon: ing['階具圖示'] || '',
                    mix_item_grade: ing['階具等級'] || '',
                    mix_item_desc: ing['階具說明'] || '',
                    ref_id: petIdFromUrl(ing['寵物網址'])
                  };
                });
                formulaGroups.push(parsedGroup);
              }
            });
          }

          const usedToCreate = (data['可用於合成'] || []).map(item => ({
            name: item['寵物名稱'] || '',
            img: item['寵物圖片'] || '',
            ref_id: petIdFromUrl(item['寵物網址'])
          }));

          const spawns = (data['棲息地圖'] || []).map(sp => ({
            name: sp['地圖名稱'] || '',
            img: sp['圖片網址'] || ''
          }));

          compiledList.push({
            id: 0,
            target_id: data['target_id'] ?? null,
            code: code,
            name: name,
            level: level,
            max_level: maxLevel,
            race: raceId,
            race_name: raceStr,
            dropable: dropable,
            img: imgPath,
            formula_groups: formulaGroups,
            used_to_create: usedToCreate,
            spawns: spawns,
            info: {
              number: data['編號'] || '',
              range_map: basic['攻擊距離（地圖）'] || '',
              range_pet: basic['攻擊距離（同伴）'] || '',
              trade: basic['交易'] || '',
              tags: data['標籤'] || []
            },
            stats: (data['預計屬性'] || []).map(st => ({
              type: st['類型'] || '',
              note: st['速度備註'] || '',
              hp: st['HP'] || '',
              mp: st['MP'] || '',
              attrs: st['屬性'] || {},
              combat: st['戰鬥'] || {}
            })),
            drops: (data['可能掉落'] || []).map(dr => ({
              map: dr['地圖名稱'] || '',
              map_img: dr['地圖圖片網址'] || '',
              items: (dr['掉落物品'] || []).map(it => ({
                name: it['物品名稱'] || '',
                img: it['物品圖片'] || '',
                desc: it['物品說明'] || ''
              }))
            })),
            filename: filename
          });
        } catch (e) {
          console.error(`Error parsing monster file ${filename}:`, e);
        }
      });

      compiledList.sort((a, b) => (Number(a.level) || 0) - (Number(b.level) || 0));
      compiledList.forEach((m, idx) => { m.id = idx + 1; });

      // Synchronize monsters.json on disk
      try {
        fs.mkdirSync(path.dirname(monstersJsonPath), { recursive: true });
        // 內容未變時不寫入，避免觸發檔案監看器造成無限重新載入
        const newJson = JSON.stringify(compiledList, null, 2);
        const oldJson = fs.existsSync(monstersJsonPath) ? fs.readFileSync(monstersJsonPath, 'utf8') : null;
        if (newJson !== oldJson) fs.writeFileSync(monstersJsonPath, newJson, 'utf8');
      } catch (e) {
        console.error("Error writing compiled monsters.json:", e);
      }
    } else if (fs.existsSync(monstersJsonPath)) {
      const monstersRaw = fs.readFileSync(monstersJsonPath, 'utf8');
      compiledList = JSON.parse(monstersRaw);
    }
  } catch (err) {
    console.error("Error compiling/loading monster data:", err);
    if (fs.existsSync(monstersJsonPath)) {
      try {
        const monstersRaw = fs.readFileSync(monstersJsonPath, 'utf8');
        compiledList = JSON.parse(monstersRaw);
      } catch (e) {}
    }
  }

  disambiguateMonsterNames(compiledList);
  const virtualEnhanced = linkEnhancedPets(compiledList);

  // Update memory state & maps
  monsters = compiledList;
  monstersMap = {};
  nameToMonsterMap = {};
  targetIdToMonsterMap = {};
  monsters.forEach(m => {
    monstersMap[m.id] = m;
    if (m.target_id != null) targetIdToMonsterMap[String(m.target_id)] = m;
    if (m.name) {
      nameToMonsterMap[m.name.toLowerCase()] = m;
    }
    // 同名寵物的原名：對應到等級最高的那一隻；同等級時優先有合成公式的（舊存檔用原名，官網常有同名同等級但沒有公式的編號）
    if (m.baseName) {
      const k = m.baseName.toLowerCase(), prev = nameToMonsterMap[k];
      const keepPrev = prev && prev.baseName && prev.level === m.level
        && (prev.formula_groups || []).length > 0 && !(m.formula_groups || []).length;
      if (!keepPrev) nameToMonsterMap[k] = m;
    }
  });
  virtualEnhanced.forEach(m => { nameToMonsterMap[m.name.toLowerCase()] = m; });
  enhancedOldNames.forEach(([old, m]) => {
    if (!nameToMonsterMap[old]) nameToMonsterMap[old] = m;
    enhancedPets[old] = enhancedPets[m.name.toLowerCase()];
  });

  return monsters;
}

// 自檢機制：同名但不同編號的寵物（例如 Mutant Douda：#497 Lv.24 與 #1684 Lv.125），
// 內部名稱加上「 #編號」區分（畫面只顯示名稱，見 petDisplayName），原名存在 baseName；
// 合成公式、可用於合成依寵物網址的編號對應到正確寵物的名稱
function disambiguateMonsterNames(list) {
  const count = {};
  list.forEach(m => { const k = (m.baseName || m.name).toLowerCase(); count[k] = (count[k] || 0) + 1; });
  const byId = {};
  list.forEach(m => {
    if (!m.baseName && m.target_id != null && count[m.name.toLowerCase()] > 1) {
      m.baseName = m.name;
      m.name = `${m.name} #${m.target_id}`;
    }
    if (m.target_id != null) byId[String(m.target_id)] = m;
  });
  const fixRef = (ref) => {
    const t = ref && ref.ref_id ? byId[String(ref.ref_id)] : null;
    if (t && t.baseName && (ref.name || '').toLowerCase() === t.baseName.toLowerCase()) ref.name = t.name;
  };
  list.forEach(m => {
    (m.formula_groups || []).forEach(g => g.forEach(fixRef));
    (m.used_to_create || []).forEach(fixRef);
  });
}

// -------------------------------------------------------------
// 強化寵物（名稱後綴 (A)／(B)）
// A 強化＝2 隻相同寵物＋1 個 Magical Upgrade Stone；B 強化＝2 隻相同 (A)＋1 個石頭（＝4 隻本體＋3 個石頭）
// 資料中的強化寵物沒有公式：依圖片代碼＋初等找到本體，共用本體的公式與掉落設定；
// 合成公式中的強化寵物名稱（"X (A) (A)"、"X(A)" 等；官方資料的 (A)(A) 實際只是 A 強化）改成對應的強化寵物。
// 合成樹、做寵神器以本體名稱顯示並標示 ×2／×4，下方的需求數量自動乘上倍數
// -------------------------------------------------------------
const ENHANCE_RULE = { A: { mult: 2, stones: 1 }, B: { mult: 4, stones: 3 } };
const UPGRADE_STONE = { name: 'Magical Upgrade Stone', icon: 'https://joyplegames.com/_gamedata/mixmaster/data/img/spr/item_icon/230063.webp?v=1' };
// 公式中的縮寫 → 本體全名（比對用：去掉 (A)／(B) 與空格、轉小寫）
const ENHANCE_ALIAS = {
  'minirooft.gen.': 'minirooft.general', 'neominirooft.g': 'neominirooft.g.', 'neominik.garugon': 'neominikinggarugon',
  'neokingmact': 'neokingmact-bone', 'neokingmint': 'neokingmintclaw', 'neokingguns': 'neokinggunsmash'
};
let enhancedOldNames = []; // [公式裡的原名, 對應的強化寵物]
let enhancedPets = {}; // 強化寵物名稱（小寫）→ { tier, base: 本體名稱 }

// 回傳資料中沒有、只出現在公式裡的強化寵物（另外加入名稱對照，不放進寵物清單）
function linkEnhancedPets(list) {
  enhancedPets = {};
  enhancedOldNames = [];
  const suffix = /\(([AB])\)\s*$/i;
  const key = (n) => n.replace(/\s*\([AB]\)/gi, '').replace(/\s+/g, '').toLowerCase();
  const plain = list.filter(m => !suffix.test(m.baseName || m.name));
  const enhanced = [], virtual = [];
  const register = (m, tier, base) => {
    enhancedPets[m.name.toLowerCase()] = { tier, base: base.name };
    m.formula_groups = base.formula_groups;
    m.dropable = base.dropable;
    enhanced.push({ m, tier, base, k: key(m.baseName || m.name) });
  };
  list.forEach(m => {
    const t = suffix.exec(m.baseName || m.name);
    const base = t && plain.find(b => b.code === m.code && b.level === m.level);
    if (base) register(m, t[1].toUpperCase(), base);
  });
  list.forEach(m => (m.formula_groups || []).forEach(g => g.forEach(ing => {
    if (!/\([AB]\)/i.test(ing.name) || enhancedPets[ing.name.toLowerCase()]) return;
    const tier = /\(B\)/i.test(ing.name) ? 'B' : 'A';
    const k = Object.hasOwn(ENHANCE_ALIAS, key(ing.name)) ? ENHANCE_ALIAS[key(ing.name)] : key(ing.name);
    let e = enhanced.find(x => x.tier === tier && (x.k === k || key(x.base.name) === k));
    if (!e) {
      const base = plain.find(b => key(b.baseName || b.name) === k);
      if (!base) return;
      const v = { ...base, id: null, target_id: null, baseName: null, name: `${base.name} (${tier})` };
      virtual.push(v);
      register(v, tier, base);
      e = enhanced[enhanced.length - 1];
    }
    if (ing.name !== e.m.name) enhancedOldNames.push([ing.name.toLowerCase(), e.m]);
    ing.name = e.m.name;
    ing.img = e.m.img;
  })));
  return virtual;
}

function petEnhance(name) {
  const e = enhancedPets[String(name || '').toLowerCase()];
  return e ? { ...e, ...ENHANCE_RULE[e.tier] } : null;
}

// 材料、清單用的名稱：強化寵物以本體計算（需求數量已乘上倍數）
function petMaterialName(name) {
  const e = petEnhance(name);
  return e ? e.base : name;
}

// 畫面顯示用的寵物名稱：重名寵物內部以「名稱 #編號」區分，顯示時只顯示名稱；強化寵物保留 (A)／(B) 後綴
function petDisplayName(name) {
  return String(name || '').replace(/ #\d+$/, '');
}

// 頁籤名稱：同名寵物（內部名稱帶「 #編號」）改以初等區分，例如「Mutant Douda (Lv.24)」；其他寵物只顯示名稱
function petTitleName(name) {
  const monster = / #\d+$/.test(String(name)) ? nameToMonsterMap[name.toLowerCase()] : null;
  return monster ? `${petDisplayName(name)} (Lv.${monster.level})` : petDisplayName(name);
}

// 從寵物網址取出新格式編號；舊格式網址（monsterdata）屬於另一套編號，不對應
function petIdFromUrl(url) {
  const m = /\/database\/monster\/(\d+)/.exec(url || '');
  return m ? m[1] : null;
}

// (A)/(B) 後綴寵物屬於另一套強化系統：不放入圖鑑、不提供連結
// 訊息／確認對話框（取代瀏覽器內建的 alert、confirm）：
// Electron 在內建對話框關閉後，視窗常拿不回鍵盤焦點，導致所有輸入框無法輸入，所以改用畫面內的對話框。
// 回傳 Promise：確認對話框按「確定」為 true，其餘為 false；關閉後把焦點還給原本的輸入框
function showAppDialog(message, { confirm = false, okText = I18N.t('com.001') } = {}) {
  const adopted = window.WebBusy && window.WebBusy.adopt ? window.WebBusy.adopt(message, { confirm, okText }) : null;
  if (adopted) return adopted;
  return new Promise(resolve => {
    const overlay = document.getElementById('app-dialog-overlay');
    document.getElementById('app-dialog-message').textContent = message;
    const okBtn = document.getElementById('btn-app-dialog-ok');
    okBtn.textContent = okText;
    const cancelBtn = document.getElementById('btn-app-dialog-cancel');
    cancelBtn.classList.toggle('hidden', !confirm);
    overlay.classList.remove('hidden');
    let prevFocus = document.activeElement;
    // 呼叫端可能在顯示對話框後才把焦點移回輸入框（例如重新繪製後），所以下一輪再記錄並取得焦點
    setTimeout(() => { prevFocus = document.activeElement; okBtn.focus(); }, 0);
    // 對話框開著時，Enter／Esc 一律由對話框處理，不傳到底下的輸入框
    const onKey = (e) => {
      if (e.key !== 'Enter' && e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      close(e.key === 'Enter' && document.activeElement !== cancelBtn);
    };
    const close = (result) => {
      overlay.classList.add('hidden');
      okBtn.onclick = cancelBtn.onclick = null;
      document.removeEventListener('keydown', onKey, true);
      if (prevFocus && prevFocus.isConnected && !overlay.contains(prevFocus) && typeof prevFocus.focus === 'function') prevFocus.focus();
      resolve(result);
    };
    okBtn.onclick = () => close(true);
    cancelBtn.onclick = () => close(false);
    document.addEventListener('keydown', onKey, true);
  });
}

// 匯出位置：所有匯出視窗顯示匯出位置；「變更」選資料夾、「恢復預設」回到程式所在資料夾的 output
function renderOutputDirInfo(info) {
  if (!info) return;
  // 預設位置只顯示「/output」（程式所在資料夾的 output），自訂位置顯示完整路徑；滑鼠指著可看完整路徑
  document.querySelectorAll('.output-dir-text').forEach(el => { el.textContent = info.isDefault ? '/output' : info.dir; el.title = info.dir; });
  document.querySelectorAll('.output-dir-reset').forEach(el => el.classList.toggle('hidden', info.isDefault));
}

function setupOutputDirControls() {
  ipcRenderer.invoke('get-output-dir').then(renderOutputDirInfo);
  document.querySelectorAll('.output-dir-change').forEach(btn => btn.addEventListener('click', async () => {
    renderOutputDirInfo(await ipcRenderer.invoke('choose-output-dir'));
  }));
  document.querySelectorAll('.output-dir-reset').forEach(btn => btn.addEventListener('click', async () => {
    renderOutputDirInfo(await ipcRenderer.invoke('reset-output-dir'));
  }));
}

// 匯出前檢查：匯出資料夾已有同名檔案時，先確認是否覆蓋（建議改頁籤名稱或檔名）
async function confirmOverwrite(filename) {
  if (!(await ipcRenderer.invoke('output-file-exists', filename))) return true;
  // 改名範例：取檔名中的頁籤名稱（「做寵神器_Neo Genie.pdf」→「Neo Genie(1)」）
  const base = filename.replace(/\.[^.]+$/, '');
  const example = `${base.includes('_') ? base.slice(base.indexOf('_') + 1) : base}(1)`;
  return showAppDialog(
    I18N.t('com.002', {1: filename, 2: example}),
    { confirm: true, okText: I18N.t('com.003') });
}

// -------------------------------------------------------------
// 搜尋寵物位置與數量（合成樹、做寵神器左區）：輸入名稱（不分大小寫、可打部分名稱），
// 下拉列出符合的寵物與數量，點選（或 Enter 選第一個）後逐一定位
// getItems() → [{ key, name, level, count }]；onPick(key)
// -------------------------------------------------------------
function setupLocateSearch(id, getItems, onPick) {
  const input = document.getElementById(`${id}-input`);
  const dropdown = document.getElementById(`${id}-dropdown`);
  let items = [];
  const close = () => dropdown.classList.add('hidden');
  const pick = (key) => { close(); onPick(key); };
  const render = () => {
    const q = input.value.trim().toLowerCase();
    if (!q) { close(); return; }
    items = getItems().filter(it => petDisplayName(it.name).toLowerCase().includes(q) || petAliasHit(it.name, q) || petDisplayAliasHit(petDisplayName(it.name), q));
    dropdown.innerHTML = items.length
      ? items.map((it, i) => `
          <div class="locate-search-item" data-i="${i}">
            <span class="locate-search-lv">${it.level}</span>
            <span class="locate-search-name">${escapeHtml(petDisplayName(it.name))}</span>
            <span class="locate-search-count">×${it.count}</span>
          </div>`).join('')
      : ('<div class="locate-search-empty">' + I18N.t('fusion.001') + '' + '</div>');
    dropdown.querySelectorAll('.locate-search-item').forEach(el => el.addEventListener('click', () => pick(items[+el.dataset.i].key)));
    dropdown.classList.remove('hidden');
  };
  input.addEventListener('input', render);
  input.addEventListener('focus', render);
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && items.length && !dropdown.classList.contains('hidden')) { e.preventDefault(); pick(items[0].key); }
    else if (e.key === 'Escape') close();
  });
  document.addEventListener('click', (e) => { if (!input.parentElement.contains(e.target)) close(); });
}

// 依名稱（內部名稱，重名寵物已用編號區分）彙整數量，依初等由高到低
function locateSearchItems(names) {
  const map = new Map();
  names.forEach(name => {
    if (!map.has(name)) map.set(name, { key: name, name, level: pmPetRange(name).base, count: 0 });
    map.get(name).count++;
  });
  return [...map.values()].sort((a, b) => b.level - a.level || a.name.localeCompare(b.name));
}

function setupLocateSearches() {
  // 合成樹：目前頁籤與它已生成的子合成樹
  setupLocateSearch('tree-locate-search',
    () => locateSearchItems(synthScopeNodes(activeTabId).map(h => h.name)),
    (name) => locateInGroup(activeTabId, name));
  // 做寵神器左區：目前頁籤與它的子合成樹（每個位置算一次）
  setupLocateSearch('pm-locate-search',
    () => { const pm = pmActiveTab(); return pm ? locateSearchItems(pmAllNodes(pmScopeOf(pm).tree).map(n => n.name)) : []; },
    pmLocateInGroup);
}

let watchDebounceTimer = null;

function setupDataWatcher() {
  const databaseDataDir = path.join(__dirname, 'database', 'data');
  const monstersJsonPath = path.join(__dirname, 'data', 'monsters.json');

  const onDataChanged = (event, filename) => {
    if (watchDebounceTimer) clearTimeout(watchDebounceTimer);
    watchDebounceTimer = setTimeout(() => {
      console.log(`[Data Watcher] Change detected in data directory (${event}: ${filename}). Reloading monsters...`);
      
      compileAndLoadMonstersData();
      
      // Update UI views in real-time (保留目前頁數)
      applyMonsterFilters(true);
      
      if (currentDetailsMonsterId) {
        if (monstersMap[currentDetailsMonsterId]) {
          showMonsterDetails(currentDetailsMonsterId);
        } else {
          monsterDetailEmbedded.classList.add('hidden');
          monsterGridContainer.classList.remove('hidden');
        }
      }

      renderActiveSynthesisTree();
      renderMaterialSummary();

      showDataSyncToast(`🔄 寵物資料庫已即時同步更新（共 ${monsters.length} 隻寵物）`);
    }, 300);
  };

  try {
    if (fs.existsSync(databaseDataDir)) {
      fs.watch(databaseDataDir, { recursive: false }, onDataChanged);
    }
    if (fs.existsSync(monstersJsonPath)) {
      fs.watch(monstersJsonPath, onDataChanged);
    }
  } catch (err) {
    console.warn("File watcher setup warning:", err);
  }
}

function showDataSyncToast(message) {
  let toastContainer = document.getElementById('data-sync-toast');
  if (!toastContainer) {
    toastContainer = document.createElement('div');
    toastContainer.id = 'data-sync-toast';
    toastContainer.className = 'data-sync-toast';
    document.body.appendChild(toastContainer);
  }

  toastContainer.textContent = message;
  toastContainer.classList.add('show');

  if (toastContainer.timeoutId) clearTimeout(toastContainer.timeoutId);
  toastContainer.timeoutId = setTimeout(() => {
    toastContainer.classList.remove('show');
  }, 3500);
}

// -------------------------------------------------------------
// TAB NAVIGATION (Main View Switching)
// -------------------------------------------------------------
function setupTabNavigation() {
  const tabButtons = document.querySelectorAll('.nav-btn');
  const tabViews = document.querySelectorAll('.tab-view');

  tabButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-tab');
      
      tabButtons.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      
      tabViews.forEach(view => {
        if (view.id === `view-${targetTab}`) {
          view.classList.add('active');
        } else {
          view.classList.remove('active');
        }
      });

      if (targetTab === 'monsters') {
        currentDetailsMonsterId = null;
        detailHistoryStack = [];
        monsterDetailEmbedded.classList.add('hidden');
        monsterGridContainer.classList.remove('hidden');
      } else if (targetTab === 'fusion') {
        renderActiveSynthesisTree();
        renderMaterialSummary(); // 做寵神器的勾選／完成狀態會反映在寵物一覽
      } else if (targetTab === 'pet-maker') {
        renderPetMaker(); // 合成樹的變動已同步到資料，切換過來時重畫
      } else if (targetTab === 'tracker') {
        renderTracker(); // 製作追蹤（tracker.js）：與做寵神器同一份資料
      } else if (targetTab === 'gp') {
        renderGpCalculator(); // 清單跟著做寵神器的材料清單更新
      } else if (targetTab === 'maps') {
        document.getElementById('map-detail-embedded').classList.add('hidden');
        document.getElementById('map-grid-container').classList.remove('hidden');
      }
    });
  });
}

// -------------------------------------------------------------
// MONSTERS TAB (寵物圖鑑)
// -------------------------------------------------------------
const monstersListContainer = document.getElementById('monsters-list-container');
const paginationContainer = document.getElementById('monsters-pagination');
const searchInput = document.getElementById('monster-search');
const raceTabs = document.querySelectorAll('.race-tab[data-race]'); // 「可掉落」開關也是 race-tab 樣式，但不是類型
const monsterGridContainer = document.getElementById('monster-grid-container');
const monsterDetailEmbedded = document.getElementById('monster-detail-embedded');
const embeddedDetailBody = document.getElementById('embedded-detail-body');
const btnDetailBack = document.getElementById('btn-detail-back');

function setupMonstersTab() {
  searchInput.addEventListener('input', applyMonsterFilters);

  raceTabs.forEach(tab => {
    tab.addEventListener('click', () => {
      activeRaceFilter = tab.dataset.race || 'all';
      raceTabs.forEach(btn => btn.classList.remove('active'));
      tab.classList.add('active');
      applyMonsterFilters();
    });
  });

  // 「可掉落」開關：和類型一起篩選（只看目前類型中可掉落的寵物）
  const dropBtn = document.getElementById('monster-drop-only');
  dropBtn.addEventListener('click', () => {
    monsterDropOnly = !monsterDropOnly;
    dropBtn.classList.toggle('on', monsterDropOnly);
    dropBtn.setAttribute('aria-pressed', String(monsterDropOnly));
    dropBtn.querySelector('i').className = monsterDropOnly ? 'bi bi-check-square-fill' : 'bi bi-square';
    applyMonsterFilters();
  });

  // Back button on detail view (Returns cleanly to list view)
  btnDetailBack.addEventListener('click', (e) => {
    if (e) e.stopPropagation();
    currentDetailsMonsterId = null;
    detailHistoryStack = [];
    monsterDetailEmbedded.classList.add('hidden');
    monsterGridContainer.classList.remove('hidden');
  });

  // Back history button on detail view
  const btnDetailBackHistory = document.getElementById('btn-detail-back-history');
  btnDetailBackHistory.addEventListener('click', (e) => {
    if (e) e.stopPropagation();
    if (detailHistoryStack.length > 0) {
      const prevId = detailHistoryStack.pop();
      showMonsterDetails(prevId, true);
    }
  });
}

function applyMonsterFilters(keepPage = false) {
  const query = searchInput.value.toLowerCase().trim();

  filteredMonsters = monsters.filter(m => {
    const searchBlob = `${m.name || ''} ${m.code || ''} ${m.id || ''} ${m.level || ''} ${m.race_name || ''} ${petAliasesOf(m.name).join(' ')}`.toLowerCase();
    const matchSearch = !query || searchBlob.includes(query) || petWordHit(m.name, query);
    const matchRace = activeRaceFilter === 'all' || m.race_name === activeRaceFilter;
    return matchSearch && matchRace && (!monsterDropOnly || m.dropable);
  });

  // Sort by level ascending
  filteredMonsters.sort((a, b) => (Number(a.level) || 0) - (Number(b.level) || 0));

  // 事件監聽器會傳入 Event 物件，所以只在明確傳入 true 時才保留頁數
  if (keepPage === true) {
    const totalPages = Math.max(1, Math.ceil(filteredMonsters.length / itemsPerPage));
    currentPage = Math.min(currentPage, totalPages);
  } else {
    currentPage = 1;
  }
  renderMonsters();
}

function renderMonsters() {
  monstersListContainer.innerHTML = '';
  
  if (filteredMonsters.length === 0) {
    monstersListContainer.innerHTML = `
      <div class="empty-message" style="grid-column: 1/-1; padding: 40px; text-align: center;">
        <i class="bi bi-search" style="font-size: 2rem;"></i>
        <p style="margin-top: 10px;">${I18N.t('dex.empty.list')}</p>
      </div>
    `;
    paginationContainer.innerHTML = '';
    return;
  }

  const startIdx = (currentPage - 1) * itemsPerPage;
  const endIdx = startIdx + itemsPerPage;
  const pageItems = filteredMonsters.slice(startIdx, endIdx);

  pageItems.forEach(m => {
    const card = document.createElement('div');
    card.className = `monster-card race-${m.race_name}`;
    card.innerHTML = `
      <button class="btn-card-add-gp ${gpInBook(m.name) ? 'added' : ''}" title="${gpInBook(m.name) ? I18N.t('dex.card.ingp.tip') : I18N.t('dex.card.addgp.tip')}"><i class="bi bi-currency-dollar"></i></button>
      <button class="btn-card-add-tree" title="${I18N.t('dex.card.addtree.tip')}">
        <i class="bi bi-plus-lg"></i> ${I18N.t('dex.card.addtree')}
      </button>
      <div class="monster-img-container">
        <img src="${m.img}" alt="${escapeHtml(petDisplayName(m.name))}" onerror="this.src='database/photo/class/${m.race_name}.gif'" loading="lazy" class="monster-card-img">
      </div>
      <div class="monster-info">
        <div class="monster-card-name" title="${escapeHtml(petDisplayName(m.name))}">${escapeHtml(petDisplayName(m.name))}</div>
        ${petAliasesOf(m.name).length ? `<div class="monster-card-alias" title="${escapeHtml(I18N.t('dex.card.alias.tip', { alias: petAliasText(m.name) }))}">${escapeHtml(petAliasText(m.name))}</div>` : ''}
        <div class="monster-card-lvl">Lv.${m.level ?? '-'} | ${raceLabel(m.race_name)}</div>
        ${m.dropable ? ('<div class="monster-card-drop" title="' + I18N.tA('drop.badge.tip') + '' + '">' + I18N.t('drop.badge') + '' + '</div>') : ''}
      </div>
    `;

    // Handle "+合成樹" button click
    const addTreeBtn = card.querySelector('.btn-card-add-tree');
    addTreeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      addPetToSynthesisTree(m.name);
    });

    // 左上角 $：加入 GP 計算器的價格表
    const addGpBtn = card.querySelector('.btn-card-add-gp');
    addGpBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      gpBookAdd(m.name);
      addGpBtn.classList.add('added');
      addGpBtn.title = I18N.t('dex.card.ingp.tip');
    });

    // Clicking card opens details
    card.addEventListener('click', () => showMonsterDetails(m.id));
    monstersListContainer.appendChild(card);
  });

  renderPagination();
}

// 分頁列中間的「第 [頁碼] / N 頁」：頁碼可以直接輸入，按 Enter 或離開欄位後跳到那一頁（超出範圍取最接近的頁）
function pageInfoEl(page, totalPages, tail, goTo) {
  const info = document.createElement('span');
  info.className = 'page-info';
  info.innerHTML = `${escapeHtml(I18N.t('page.pre'))} <input type="text" inputmode="numeric" class="page-input" value="${page}" data-page="${page}" data-total="${totalPages}" maxlength="5" aria-label="${escapeHtml(I18N.t('page.aria'))}" title="${escapeHtml(I18N.t('page.input.tip', { total: totalPages }))}">${escapeHtml(I18N.t('page.mid', { total: totalPages }))}${escapeHtml(tail)}`;
  const input = info.querySelector('input');
  const barId = () => input.closest('.pagination-bar').id;
  const apply = () => {
    const to = pageInputTarget(input);
    if (to === page) { input.value = page; return false; }
    goTo(to);
    return true;
  };
  input.addEventListener('focus', () => input.select());
  input.addEventListener('change', () => { if (input.isConnected) apply(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { input.value = page; input.select(); return; }
    if (e.key !== 'Enter' || e.isComposing) return;
    e.preventDefault();
    const id = barId();
    input.blur(); // 有改過時觸發 change 換頁
    const next = document.querySelector(`#${id} .page-input`); // 焦點留在頁碼，可以接著輸入
    if (next) next.focus();
  });
  return info;
}
// 輸入的頁碼 → 實際要去的頁；不是數字時留在目前頁（全形數字也可以）
function pageInputTarget(input) {
  const text = input.value.normalize('NFKC').trim();
  if (!/^\d+$/.test(text)) return Number(input.dataset.page);
  return Math.min(Math.max(1, parseInt(text, 10)), Number(input.dataset.total));
}

function renderPagination() {
  paginationContainer.innerHTML = '';
  const totalPages = Math.ceil(filteredMonsters.length / itemsPerPage);
  if (totalPages <= 1) return;

  const info = pageInfoEl(currentPage, totalPages, I18N.t('dex.page.count', { count: filteredMonsters.length }), (p) => { currentPage = p; renderMonsters(); });

  const firstBtn = document.createElement('button');
  firstBtn.className = `page-btn ${currentPage === 1 ? 'disabled' : ''}`;
  firstBtn.innerHTML = '<<';
  if (currentPage > 1) {
    firstBtn.addEventListener('click', () => { currentPage = 1; renderMonsters(); });
  }

  const prevBtn = document.createElement('button');
  prevBtn.className = `page-btn ${currentPage === 1 ? 'disabled' : ''}`;
  prevBtn.innerHTML = '<i class="bi bi-chevron-left"></i>';
  if (currentPage > 1) {
    prevBtn.addEventListener('click', () => { currentPage--; renderMonsters(); });
  }

  const nextBtn = document.createElement('button');
  nextBtn.className = `page-btn ${currentPage === totalPages ? 'disabled' : ''}`;
  nextBtn.innerHTML = '<i class="bi bi-chevron-right"></i>';
  if (currentPage < totalPages) {
    nextBtn.addEventListener('click', () => { currentPage++; renderMonsters(); });
  }

  const lastBtn = document.createElement('button');
  lastBtn.className = `page-btn ${currentPage === totalPages ? 'disabled' : ''}`;
  lastBtn.innerHTML = '>>';
  if (currentPage < totalPages) {
    lastBtn.addEventListener('click', () => { currentPage = totalPages; renderMonsters(); });
  }

  paginationContainer.appendChild(firstBtn);
  paginationContainer.appendChild(prevBtn);
  paginationContainer.appendChild(info);
  paginationContainer.appendChild(nextBtn);
  paginationContainer.appendChild(lastBtn);
}

function showMonsterDetails(id, isBackNavigation = false) {
  const m = monstersMap[id];
  if (!m) return;

  // History stack management for deep pet detail navigation
  if (currentDetailsMonsterId && currentDetailsMonsterId !== id && !isBackNavigation) {
    detailHistoryStack.push(currentDetailsMonsterId);
  } else if (!isBackNavigation && !currentDetailsMonsterId) {
    detailHistoryStack = [];
  }

  currentDetailsMonsterId = id;
  monsterGridContainer.classList.add('hidden');
  monsterDetailEmbedded.classList.remove('hidden');

  const btnHistory = document.getElementById('btn-detail-back-history');
  if (btnHistory) {
    if (detailHistoryStack.length > 0) {
      btnHistory.classList.remove('hidden');
    } else {
      btnHistory.classList.add('hidden');
    }
  }

  renderMonsterDetailInto(embeddedDetailBody, m, (petId) => showMonsterDetails(petId));
}

// 寵物詳情內容（頁面與彈窗共用）
function renderMonsterDetailInto(container, m, onPetClick) {
  // 以編號找寵物；沒有編號（舊格式）才退回名稱。(A)/(B) 寵物不提供連結

  const petCell = (name, fallbackImg, refId, size) => {
    const t = resolvePetRef(refId, name);
    const link = t ? `class="clickable-pet-link" data-id="${t.id}" title="${escapeHtml(I18N.t('dex.link.tip', { name: petDisplayName(name) }))}"` : '';
    const img = t ? t.img : fallbackImg;
    return `
      <div style="text-align: center; ${t ? 'cursor: pointer;' : ''}" ${link}>
        <img src="${img}" onerror="this.src='database/photo/class/dragon.gif'" style="width: ${size}px; height: ${size}px; object-fit: contain;"><br>
        <span style="font-size: 0.8rem; ${t ? 'text-decoration: underline; color: #93c5fd;' : 'color: var(--text-muted);'}">${escapeHtml(petDisplayName(name))}</span>
      </div>
    `;
  };

  const kvHtml = (obj) => Object.entries(obj || {}).map(([k, v]) =>
    `<div class="stat-kv"><span>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`
  ).join('');

  // 1. 基本資料
  const info = m.info || {};
  const infoRows = [
    [I18N.t('dex.info.number'), info.number || (m.target_id != null ? `#${m.target_id}` : '-')],
    [I18N.t('dex.info.code'), m.code || '-'],
    [I18N.t('dex.info.level'), `Lv.${m.level} ~ Lv.${m.max_level}`],
    [I18N.t('dex.info.race'), raceLabel(m.race_name)],
    [I18N.t('dex.info.range_map'), info.range_map || '-'],
    [I18N.t('dex.info.range_pet'), info.range_pet || '-'],
    [I18N.t('dex.info.trade'), info.trade || '-']
  ];
  const tagsHtml = (info.tags && info.tags.length)
    ? info.tags.map(t => `<span class="detail-pill">${escapeHtml(t)}</span>`).join('')
    : '-';
  const basicHtml = detailSectionHtml(I18N.t('dex.sec.basic'), `
    <div class="detail-info-grid">
      ${infoRows.map(([k, v]) => `<div class="stat-kv"><span>${k}</span><b>${escapeHtml(v)}</b></div>`).join('')}
      <div class="stat-kv"><span>${I18N.t('dex.info.tags')}</span><div>${tagsHtml}</div></div>
    </div>
  `);

  // 2. 預計屬性（頁籤切換）
  let statsHtml;
  if (m.stats && m.stats.length > 0) {
    const tabsHtml = m.stats.map((st, i) =>
      `<button class="stat-tab-btn ${i === 0 ? 'active' : ''}" data-idx="${i}">${escapeHtml(st.type || I18N.t('dex.stat.type.n', { n: i + 1 }))}</button>`
    ).join('');
    const panelsHtml = m.stats.map((st, i) => `
      <div class="stat-panel" data-idx="${i}" style="${i === 0 ? '' : 'display: none;'}">
        ${st.note ? `<p class="stat-note">${escapeHtml(st.note)}</p>` : ''}
        <div class="stat-gauges">
          <div class="stat-kv"><span>HP</span><b>${escapeHtml(st.hp || '-')}</b></div>
          <div class="stat-kv"><span>MP</span><b>${escapeHtml(st.mp || '-')}</b></div>
        </div>
        <div class="stat-cols">
          <div><div class="stat-col-title">${I18N.t('dex.stat.col.attrs')}</div>${kvHtml(st.attrs)}</div>
          <div><div class="stat-col-title">${I18N.t('dex.stat.col.combat')}</div>${kvHtml(st.combat)}</div>
        </div>
      </div>
    `).join('');
    statsHtml = detailSectionHtml(I18N.t('dex.sec.stats'), `<div class="stat-tabs">${tabsHtml}</div>${panelsHtml}`);
  } else {
    statsHtml = detailSectionHtml(I18N.t('dex.sec.stats'), detailEmptyHtml());
  }

  // 3. 棲息地圖（圖片採用 JSON 內網址）
  const spawnsHtml = detailSectionHtml(m.spawns && m.spawns.length ? I18N.t('dex.sec.spawns.n', { count: m.spawns.length }) : I18N.t('dex.sec.spawns'),
    (m.spawns && m.spawns.length)
      ? `<div class="detail-map-list">${m.spawns.map(sp => `
          <div class="detail-map-thumb" ${mapLinkAttrs(sp.img)}>
            ${sp.img ? `<img src="${sp.img}" onerror="this.style.display='none'" loading="lazy">` : ''}
            <span>${escapeHtml(sp.name)}</span>
          </div>`).join('')}</div>`
      : detailEmptyHtml());

  // 4. 可用於合成
  const usedHtml = detailSectionHtml(m.used_to_create && m.used_to_create.length ? I18N.t('dex.sec.used.n', { count: m.used_to_create.length }) : I18N.t('dex.sec.used'),
    (m.used_to_create && m.used_to_create.length)
      ? `<div class="detail-used-list">${m.used_to_create.map(item =>
          `<div style="margin: 4px 8px;">${petCell(item.name, item.img, item.ref_id, 56)}</div>`).join('')}</div>`
      : detailEmptyHtml());

  // 5. MIX 配方
  const mixSide = (ing) => `
    <div style="text-align: center;">
      ${petCell(ing.name, ing.img, ing.ref_id, 64)}
      ${ing.mix_item_name
        ? `<div class="detail-mix-item" title="${escapeHtml(ing.mix_item_desc)}">${ing.mix_item_icon ? `<img src="${ing.mix_item_icon}" class="detail-icon" onerror="this.style.display='none'">` : ''}${escapeHtml([ing.mix_item_grade, ing.mix_item_name].filter(Boolean).join(' '))}</div>`
        : ''}
    </div>
  `;
  const formulaHtml = detailSectionHtml(I18N.t('dex.sec.formula', { count: m.formula_groups ? m.formula_groups.length : 0 }),
    (m.formula_groups && m.formula_groups.length > 0)
      ? m.formula_groups.map((group, gIdx) => `
          <div class="detail-formula-group" style="background: rgba(255,255,255,0.05); padding: 10px; border-radius: 8px; margin-bottom: 8px;">
            <div style="font-size: 0.82rem; font-weight: bold; color: #60a5fa; margin-bottom: 6px;">${I18N.t('dex.formula.group', { n: gIdx + 1 })}</div>
            <div style="display: flex; align-items: flex-start; gap: 12px;">
              ${mixSide(group[0])}
              <span style="font-size: 1.2rem; font-weight: bold; margin-top: 8px;">+</span>
              ${mixSide(group[1])}
            </div>
          </div>
        `).join('')
      : `<p class="detail-empty">${I18N.t('dex.formula.none')}</p>`);

  // 6. 可能掉落
  const dropsHtml = detailSectionHtml(I18N.t('dex.sec.drops'),
    (m.drops && m.drops.length)
      ? m.drops.map(dr => `
          <div class="detail-drop-card">
            <div class="detail-drop-map" ${mapLinkAttrs(dr.map_img)}>${dr.map_img ? `<img src="${dr.map_img}" class="detail-drop-map-img" onerror="this.style.display='none'" loading="lazy">` : ''}${escapeHtml(dr.map)}</div>
            <div>${dr.items.map(it => `<span class="detail-pill" title="${escapeHtml(it.desc)}">${it.img ? `<img src="${it.img}" class="detail-icon" onerror="this.style.display='none'" loading="lazy">` : ''}${escapeHtml(it.name)}</span>`).join('')}</div>
          </div>
        `).join('')
      : detailEmptyHtml());

  container.innerHTML = `
    <div style="display: flex; gap: 20px; flex-wrap: wrap;">
      <div style="background: rgba(0,0,0,0.2); padding: 15px; border-radius: 12px; text-align: center; width: 280px; align-self: flex-start;">
        <img src="${m.img}" alt="${escapeHtml(petDisplayName(m.name))}" onerror="this.src='database/photo/class/${m.race_name}.gif'" style="width: 200px; height: 200px; object-fit: contain;"><br>
        <h3 style="margin-top: 10px; color: #60a5fa;">${escapeHtml(petDisplayName(m.name))}</h3>
        <div class="detail-alias-box">
          <div class="detail-alias-list">${petAliasesOf(m.name).map(a => `<span class="detail-alias-chip">${escapeHtml(a)}<button class="detail-alias-del" data-alias="${escapeHtml(a)}" title="${escapeHtml(I18N.t('dex.alias.del.tip'))}">&times;</button></span>`).join('')}</div>
          <input type="text" class="detail-alias-input" maxlength="30" placeholder="${escapeHtml(I18N.t('dex.alias.ph'))}" autocomplete="off">
          <div class="detail-alias-msg"></div>
          <div class="detail-word-title" title="${escapeHtml(I18N.t('dex.word.title.tip'))}">${I18N.t('dex.word.title')}</div>
          ${[...new Set(petNameWords(m.name))].map(w => `
          <div class="detail-word-row" data-word="${escapeHtml(w)}">
            <span class="detail-word-key">${escapeHtml(w)}</span>
            ${(wordAliases[w] || []).map(a => `<span class="detail-alias-chip">${escapeHtml(a)}<button class="detail-word-del" data-alias="${escapeHtml(a)}" title="${escapeHtml(I18N.t('dex.word.del.tip', { word: w }))}">&times;</button></span>`).join('')}
            <input type="text" class="detail-word-input" maxlength="30" placeholder="＋" autocomplete="off" title="${escapeHtml(I18N.t('dex.word.input.tip', { word: w }))}">
          </div>`).join('')}
        </div>
        <p style="font-size: 0.85rem; color: var(--text-muted); margin-top: 4px;">${I18N.t('dex.info.code')}: ${m.code || '-'}</p>
        <p style="font-size: 0.85rem; color: var(--text-muted);">${I18N.t('dex.info.level.short')}: Lv.${m.level}</p>
        <p style="font-size: 0.85rem; color: var(--text-muted);">${I18N.t('dex.info.race')}: ${raceLabel(m.race_name)}</p>
        <p style="font-size: 0.85rem; color: ${m.dropable ? '#10b981' : '#ef4444'}; font-weight: bold; margin-top: 6px;">
          ${m.dropable ? I18N.t('dex.drop.yes') : I18N.t('dex.drop.no')}
        </p>
        <button id="btn-detail-add-tree" class="action-btn" style="margin-top: 12px; width: 100%;">
          <i class="bi bi-plus-lg"></i> ${I18N.t('dex.btn.addtree')}
        </button>
      </div>
      <div style="flex: 1; min-width: 280px;">
        ${basicHtml}
        ${statsHtml}
        ${spawnsHtml}
        ${usedHtml}
        ${formulaHtml}
        ${dropsHtml}
      </div>
    </div>
  `;

  // 預計屬性頁籤切換
  const statTabBtns = container.querySelectorAll('.stat-tab-btn');
  const statPanels = container.querySelectorAll('.stat-panel');
  statTabBtns.forEach(btn => {
    btn.addEventListener('click', () => {
      statTabBtns.forEach(b => b.classList.toggle('active', b === btn));
      statPanels.forEach(p => { p.style.display = p.dataset.idx === btn.dataset.idx ? '' : 'none'; });
    });
  });

  container.querySelector('#btn-detail-add-tree').addEventListener('click', () => {
    addPetToSynthesisTree(m.name);
  });

  // 別名：Enter 新增、× 刪除；改完重畫這個詳細頁與圖鑑卡片
  const aliasChanged = () => { renderMonsterDetailInto(container, m, onPetClick); if (typeof applyMonsterFilters === 'function') applyMonsterFilters(true); };
  const aliasInput = container.querySelector('.detail-alias-input');
  aliasInput.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const err = petAliasAdd(m.name, aliasInput.value);
    if (err) { container.querySelector('.detail-alias-msg').textContent = err; return; }
    aliasChanged();
    container.querySelector('.detail-alias-input').focus();
  });
  container.querySelectorAll('.detail-alias-del').forEach(btn => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    petAliasRemove(m.name, btn.dataset.alias);
    aliasChanged();
  }));
  // 名稱片段叫法：每個英文片段一列，Enter 新增、× 刪除（所有含這個片段的寵物都適用）
  container.querySelectorAll('.detail-word-row').forEach(row => {
    const w = row.dataset.word;
    row.querySelector('.detail-word-input').addEventListener('keydown', (e) => {
      if (e.key !== 'Enter') return;
      const err = wordAliasAdd(w, e.target.value);
      if (err) { container.querySelector('.detail-alias-msg').textContent = err; return; }
      aliasChanged();
      const again = container.querySelector(`.detail-word-row[data-word="${w}"] .detail-word-input`); if (again) again.focus();
    });
    row.querySelectorAll('.detail-word-del').forEach(btn => btn.addEventListener('click', (e) => {
      e.stopPropagation();
      wordAliasRemove(w, btn.dataset.alias);
      aliasChanged();
    }));
  });

  container.querySelectorAll('.clickable-pet-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.stopPropagation();
      const petId = parseInt(link.dataset.id, 10);
      if (petId) {
        onPetClick(petId);
      }
    });
  });

  // 棲息地圖 / 可能掉落的地圖 → 以彈窗開啟地圖詳情
  container.querySelectorAll('[data-map-code]').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      openDetailModal({ type: 'map', code: el.dataset.mapCode });
    });
  });
}

// -------------------------------------------------------------
// SYNTHESIS TREE WORKSPACE & TABS SYSTEM
// -------------------------------------------------------------
const fusionAddSearch = document.getElementById('fusion-add-search');
const fusionSearchDropdown = document.getElementById('fusion-search-dropdown');
const fusionTabsList = document.getElementById('fusion-tabs-list');

// 這幾個元素在畫「子合成樹浮動視窗」時會暫時換成視窗裡的元素（inSubWinCanvas）
let treeViewport = document.getElementById('tree-viewport');
let treeContent = document.getElementById('tree-content');
let treeSvgLayer = document.getElementById('tree-svg-layer');
let treeNodesContainer = document.getElementById('tree-nodes-container');
let treeActiveInfo = document.getElementById('tree-active-info');

let inputTreeDepth = document.getElementById('input-tree-depth');
// 層數上限（自動展開用；手動點頭像展開不受限制）。使用者實測 15 層仍太卡，故定為 13 層
const TREE_MAX_DEPTH = 13;
const btnDepthDec = document.getElementById('btn-depth-dec');
const btnDepthInc = document.getElementById('btn-depth-inc');

const materialsTabCheckboxes = document.getElementById('materials-tab-checkboxes');
const materialsModeSelect = document.getElementById('materials-mode-select');
const materialsListContainer = document.getElementById('materials-list-container');

function setupSynthesisTreeWorkspace() {
  // Search and add pet to tree dropdown
  fusionAddSearch.addEventListener('input', () => {
    const q = fusionAddSearch.value.toLowerCase().trim();
    if (!q) {
      fusionSearchDropdown.classList.add('hidden');
      return;
    }

    const matches = monsters.filter(m => 
      m.name.toLowerCase().includes(q) || (m.code && m.code.toLowerCase().includes(q)) || petAliasHit(m.name, q)
    ).slice(0, 10);

    if (matches.length === 0) {
      fusionSearchDropdown.innerHTML = `<div style="padding: 10px; color: var(--text-muted); font-size: 0.85rem;">${I18N.t('fusion.002')}</div>`;
    } else {
      fusionSearchDropdown.innerHTML = matches.map(m => `
        <div class="search-dropdown-item" data-name="${escapeHtml(m.name)}">
          <img src="${m.img}" onerror="this.src='database/photo/class/${m.race_name}.gif'">
          <div>
            <div style="font-weight: bold; font-size: 0.88rem;">${escapeHtml(m.name.replace(/ #\d+$/, ''))}</div>
            <div style="font-size: 0.78rem; color: var(--text-muted);">Lv.${m.level} | ${raceLabel(m.race_name)}</div>
            ${petAliasLineHtml(m.name)}
          </div>
        </div>
      `).join('');

      fusionSearchDropdown.querySelectorAll('.search-dropdown-item').forEach(item => {
        item.addEventListener('click', () => {
          const petName = item.dataset.name;
          addPetToSynthesisTree(petName);
          fusionAddSearch.value = '';
          fusionSearchDropdown.classList.add('hidden');
        });
      });
    }

    fusionSearchDropdown.classList.remove('hidden');
  });

  document.addEventListener('click', (e) => {
    if (!fusionAddSearch.contains(e.target) && !fusionSearchDropdown.contains(e.target)) {
      fusionSearchDropdown.classList.add('hidden');
    }
  });

  // Depth Level Selector Control (- 數字 +) (Requirement 2: Directly expand to specified level)
  // 刷新展開（層數 −／＋、層數或等級欄位按 Enter）：清除沒有鎖定的手動展開／收合，依目前的層數或等級重新展開；
  // 鎖定的分支與通往它的上層保留。公式選擇不受影響
  const refreshExpand = (activeTab) => {
    activeTab.collapsedNodes = Object.fromEntries(Object.entries(activeTab.collapsedNodes || {})
      .filter(([p, v]) => treeInLockedBranch(activeTab, p) || (treeAboveLockedBranch(activeTab, p) && v === false)));
    treeCenterTab = activeTab.id;
    renderActiveSynthesisTree();
    renderMaterialSummary();
  };

  const updateDepth = (newVal) => {
    const val = Math.max(1, Math.min(TREE_MAX_DEPTH, parseInt(newVal, 10) || 4));
    inputTreeDepth.value = val;
    const activeTab = synthesisTabs.find(t => t.id === activeTabId);
    if (activeTab) {
      activeTab.maxDepth = val;
      activeTab.expandMode = 'depth';
      refreshExpand(activeTab);
    }
  };

  const expandModeSelect = document.getElementById('tree-expand-mode');
  const inputMinLevel = document.getElementById('input-tree-min-level');
  // 切換展開方式：只換顯示的輸入框，不改變樹；等級按 Enter、層數按 −／＋ 或 Enter 才套用
  const showExpandGroup = (mode) => {
    document.getElementById('expand-by-depth').classList.toggle('hidden', mode !== 'depth');
    document.getElementById('expand-by-level').classList.toggle('hidden', mode !== 'level');
  };
  expandModeSelect.addEventListener('change', () => showExpandGroup(expandModeSelect.value));
  // 等級數字：按 Enter 才套用（刷新展開），只改數字不會有任何動作
  const applyMinLevel = (activeTab) => {
    const v = parseInt(inputMinLevel.value, 10);
    activeTab.minLevel = Number.isInteger(v) ? Math.max(1, Math.min(999, v)) : (activeTab.minLevel || 100);
    inputMinLevel.value = activeTab.minLevel;
  };
  inputMinLevel.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const activeTab = synthesisTabs.find(t => t.id === activeTabId);
    if (!activeTab) return;
    activeTab.expandMode = 'level';
    applyMinLevel(activeTab);
    refreshExpand(activeTab);
  });

  // 層數：−／＋ 或在欄位按 Enter 才刷新（只改數字不動作）
  btnDepthDec.addEventListener('click', () => updateDepth(parseInt(inputTreeDepth.value, 10) - 1));
  btnDepthInc.addEventListener('click', () => updateDepth(parseInt(inputTreeDepth.value, 10) + 1));
  inputTreeDepth.addEventListener('keydown', (e) => { if (e.key === 'Enter') updateDepth(inputTreeDepth.value); });

  // Mouse Wheel Zoom on Canvas (Requirement 2)
  treeViewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const zoomFactor = e.deltaY < 0 ? 1.08 : 0.92;
    // 以滑鼠游標位置為中心縮放
    const rect = treeViewport.getBoundingClientRect();
    setCanvasZoom(canvasZoom * zoomFactor, e.clientX - rect.left, e.clientY - rect.top);
  }, { passive: false });

  // 材料定位：左右切換、關閉
  document.getElementById('btn-locate-prev').addEventListener('click', () => stepLocateOn(false, -1));
  document.getElementById('btn-locate-next').addEventListener('click', () => stepLocateOn(false, 1));
  document.getElementById('btn-locate-close').addEventListener('click', clearTreeLocate);

  // Canvas Pan Handlers
  document.getElementById('btn-tree-reset-view').addEventListener('click', resetCanvasView);

  // 拖曳畫布 = 移動捲動軸（與縮放分開）
  treeViewport.addEventListener('mousedown', (e) => {
    if (e.target.closest('.tree-node-element')) return;
    // 點在捲動軸上時交給瀏覽器處理，不啟動拖曳
    const rect = treeViewport.getBoundingClientRect();
    if (e.clientX - rect.left >= treeViewport.clientWidth || e.clientY - rect.top >= treeViewport.clientHeight) return;
    isPanning = true;
    startPanX = e.clientX;
    startPanY = e.clientY;
    startScrollLeft = treeViewport.scrollLeft;
    startScrollTop = treeViewport.scrollTop;
    startOffsetX = treeOffset.x;
    startOffsetY = treeOffset.y;
  });

  window.addEventListener('mousemove', (e) => {
    if (!isPanning) return;
    const dx = e.clientX - startPanX, dy = e.clientY - startPanY;
    const free = treeFreeSpace();
    // 樹比畫面大的方向移動捲動軸；比畫面小的方向在畫面內移動（不會拖出畫面）
    if (free.x > 0) treeOffset.x = startOffsetX + dx; else treeViewport.scrollLeft = startScrollLeft - dx;
    if (free.y > 0) treeOffset.y = startOffsetY + dy; else treeViewport.scrollTop = startScrollTop - dy;
    applyCanvasTransform();
  });

  window.addEventListener('mouseup', () => { isPanning = false; });

  // Right Panel Controls
  materialsModeSelect.addEventListener('change', () => {
    summaryListMode = materialsModeSelect.value;
    renderMaterialSummary();
  });

  // Formula Modal Close Handlers
  document.getElementById('btn-close-formula-modal').addEventListener('click', closeFormulaModal);

  setupSubWindow(refreshExpand);
}

// -------------------------------------------------------------
// TAB MANAGEMENT LOGIC (FIXED TAB TITLE EDITING - Requirement 1)
// -------------------------------------------------------------
// 頁籤編號：整批建立時同一毫秒會建很多個，用遞增的流水號避免重複
let synthTabSeq = 0;
const newSynthTabId = () => `tab_${Date.now()}_${++synthTabSeq}`;

function createNewSynthesisTab(petName, customTitle = null) {
  const tabId = newSynthTabId();
  const defaultTitle = customTitle || `${tabIdCounter++}`;
  
  const newTab = {
    id: tabId,
    title: defaultTitle,
    rootPetName: petName || null,
    maxDepth: 4,
    expandMode: 'depth', // 展開方式：'depth'（層數）／'level'（展開前的寵物初等 ≥ minLevel 才展開）
    minLevel: 100,
    lockedNodes: {},     // nodePath -> true：鎖定分支的起點（刷新展開時保留整個分支，點頭像不收放）
    formulaSelections: { ...formulaFavorites }, // global formula index by petName（新頁籤以常用公式為預設）
    routeFavorites: { ...routeFavorites },      // 常用路線（新頁籤複製一份；寵物在最後一層時額外展開）
    nodeOverrides: {},     // nodePath -> formulaIndex
    collapsedNodes: {},    // nodePath -> boolean (Requirement 1 & 2: Highest Priority)
    subList: []            // 這棵樹自己的子樹清單：{ path（本頁籤內的路徑）, name }
  };

  if (petName) synthesisTabs = synthesisTabs.filter(t => t.rootPetName); // 沒有樹時的空白頁籤（畫面上不顯示）：有了第一棵就拿掉
  synthesisTabs.push(newTab);
  activeTabId = tabId;
  if (petName) treeCenterTab = tabId;

  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
  return newTab;
}

function addPetToSynthesisTree(petName) {
  // 一律另開新頁籤，不改動目前的頁籤
  createNewSynthesisTab(petName, petTitleName(petName));

  const fusionNavBtn = document.querySelector('.nav-btn[data-tab="fusion"]');
  if (fusionNavBtn) fusionNavBtn.click();
}

function renderSynthesisTabs() {
  return withSynthCache(() => renderSynthesisTabsNow());
}
function renderSynthesisTabsNow() {
  fusionTabsList.innerHTML = '';

  const build = (tab, container, depth = 0) => {
    const tabEl = document.createElement('div');
    const current = tab.parentId ? (subWin.visible && subWin.tabId === tab.id) : tab.id === activeTabId;
    tabEl.className = `tree-tab ${current ? 'active' : ''} ${tab.parentId ? 'sub-tab' : ''}`;
    if (depth) tabEl.style.marginLeft = `${(depth - 1) * 14}px`;
    tabEl.innerHTML = `
      ${tab.parentId ? ('<span class="sub-tab-mark" title="' + I18N.tA('fusion.003') + '' + '">└</span>') : ''}<span class="tree-tab-title" title="${I18N.tA('fusion.004')}">${escapeHtml(tab.title)}</span>
      <i class="bi bi-pencil-fill tree-tab-edit-icon" title="${I18N.tA('fusion.005')}"></i>
      <span class="tree-tab-close" title="${I18N.tA('fusion.006')}">&times;</span>
    `;

    const titleSpan = tabEl.querySelector('.tree-tab-title');
    const editIcon = tabEl.querySelector('.tree-tab-edit-icon');
    const closeBtn = tabEl.querySelector('.tree-tab-close');

    // Activate tab
    tabEl.addEventListener('click', (e) => {
      if (e.target === closeBtn || e.target === editIcon || e.target.classList.contains('tab-rename-input')) return;
      switchSynthTab(tab.id);
    });

    // Close tab（綁定的做寵神器頁籤一起關閉；有做寵進度時先確認）
    closeBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const pm = pmTabOfSynth(tab.id);
      const hasProgress = pm && ['doneCount', 'checked', 'pinned', 'locked'].some(k => Object.keys(pm[k] || {}).length);
      if (!hasProgress) { await confirmCloseSynthesisTab(tab.id); return; } // 有子合成樹時會先詢問
      const nDesc = synthDescendantsOf(tab.id).length;
      if (!(await showAppDialog(I18N.t('fusion.008', {1: tab.title, 2: nDesc ? I18N.t('fusion.007', {1: nDesc}) : ''}), { confirm: true }))) return;
      closeSynthesisTab(tab.id);
    });

    // Robust Rename Function (Requirement 1)
    const triggerRename = (e) => {
      e.stopPropagation();
      if (tabEl.querySelector('.tab-rename-input')) return;

      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'tab-rename-input';
      input.value = tab.title;

      titleSpan.replaceWith(input);
      input.focus();
      input.select();

      const finishRename = () => {
        const newTitle = input.value.trim();
        if (newTitle) {
          tab.title = newTitle;
          const pm = pmTabOfSynth(tab.id); // 做寵神器頁籤同步改名
          if (pm) pm.title = newTitle;
        }
        renderSynthesisTabs();
        renderMaterialSummary();
      };

      input.addEventListener('blur', finishRename);
      input.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') {
          evt.preventDefault();
          finishRename();
        } else if (evt.key === 'Escape') {
          renderSynthesisTabs();
        }
      });
    };

    titleSpan.addEventListener('dblclick', triggerRename);
    editIcon.addEventListener('click', triggerRename);

    container.appendChild(tabEl);
    return tabEl;
  };

  // 空白頁籤只是程式內部用的（至少要有一個頁籤），不顯示
  const roots = synthesisTabs.filter(t => !t.parentId && t.rootPetName);
  if (!roots.length) {
    const empty = document.createElement('span');
    empty.className = 'tabs-empty';
    empty.textContent = I18N.t('fusion.tabs.empty');
    fusionTabsList.appendChild(empty);
  }
  roots.forEach(tab => {
    const el = build(tab, fusionTabsList);
    addTabSubToggle(el, 'synth', tab.id, synthVisibleSubs(tab).length);
  });
}

// 關閉頁籤：連同它的所有子孫子合成樹一起關閉（原樹該位置恢復成未延伸的狀態）
// 若全部都會被關閉：保留這個頁籤並清空（與只剩一個頁籤時的原本行為相同）
function closeSynthesisTab(tabId) {
  const tab = synthTabById(tabId);
  if (!tab) return;
  const removeIds = new Set([tabId, ...synthDescendantsOf(tabId).map(t => t.id)]);
  let keep = synthesisTabs.filter(t => !removeIds.has(t.id));
  if (!keep.length) {
    keep = [tab];
    tab.rootPetName = null;
    tab.targetQty = 1;
    tab.title = '1';
    tab.maxDepth = 4;
    tab.expandMode = 'depth';
    tab.minLevel = 100;
    tab.lockedNodes = {};
    tab.formulaSelections = {};
    tab.nodeOverrides = {};
    tab.collapsedNodes = {};
    tab.subList = [];
    delete tab.parentId;
    delete tab.anchorPath;
  }
  removeIds.forEach(id => {
    if (keep.some(k => k.id === id)) return;
    const pm = pmTabOfSynth(id);
    if (pm) removePetMakerTab(pm);
  });

  const parentId = tab.parentId;
  synthesisTabs = keep;
  // 主畫布只顯示主樹頁籤
  if (!synthTabById(activeTabId) || removeIds.has(activeTabId)) {
    const roots = synthesisTabs.filter(t => !t.parentId);
    activeTabId = roots[roots.length - 1].id;
  }
  removeIds.forEach(id => { if (!synthTabById(id)) subWinStates.delete(id); });

  // 關掉子樹：上層（與整個群組）的做寵清單立即恢復
  if (parentId && synthTabById(parentId)) syncPetMakerFromSynthesis(synthTabById(parentId));
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
}

// 關閉前確認：有子合成樹時提示會一併關閉幾個
async function confirmCloseSynthesisTab(tabId) {
  const tab = synthTabById(tabId);
  if (!tab) return;
  const n = synthDescendantsOf(tabId).length;
  if (n && !(await showAppDialog(I18N.t('fusion.009', {1: tab.title, 2: n}), { confirm: true }))) return;
  closeSynthesisTab(tabId);
}

// -------------------------------------------------------------
// 子合成樹：建立（右鍵合成樹寵物）、前往、右鍵選單
// -------------------------------------------------------------
function createSubSynthesisTab(parentTab, node) {
  const sub = addSubSynthesisTab(parentTab, node);
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
  return sub;
}
// 只建立、不重畫（整批生成用，見 submgr.js）
function addSubSynthesisTab(parentTab, node) {
  const id = newSynthTabId();
  const sub = {
    id,
    title: `${parentTab.title} › ${petTitleName(node.petName)}`,
    rootPetName: node.petName,
    parentId: parentTab.id,
    anchorPath: node.nodePath,
    maxDepth: 4,
    expandMode: 'depth',
    minLevel: 100,
    lockedNodes: {},
    formulaSelections: { ...(parentTab.formulaSelections || {}) }, // 建立時複製，之後各自獨立
    routeFavorites: { ...(parentTab.routeFavorites || {}) },
    nodeOverrides: { '0': node.selectedFormulaIndex }, // 子樹根的公式＝上層該位置目前選用的公式
    collapsedNodes: {},
    subList: []
  };
  // 插入到上層群組的最後一個子孫之後（群組相鄰）
  const parentIdx = synthesisTabs.indexOf(parentTab);
  const lastIdx = synthDescendantsOf(parentTab.id).reduce((m, t) => Math.max(m, synthesisTabs.indexOf(t)), parentIdx);
  synthesisTabs.splice(lastIdx + 1, 0, sub);
  subListRecord(sub);
  subListAdopt(parentTab, sub);
  return sub;
}

// 前往某個合成樹頁籤：主樹＝切換主畫布；子樹＝主畫布切到它的主樹，子樹開在浮動視窗
function switchSynthTab(id) {
  const tab = synthTabById(id);
  if (!tab) return;
  if (tab.parentId) { openSubWindow(id); return; }
  activeTabId = id;
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
}

let synthCtxMenu = null;
function closeSynthCtxMenu() {
  if (synthCtxMenu) { synthCtxMenu.remove(); synthCtxMenu = null; }
}
function openSynthCtxMenu(e, items) {
  closeSynthCtxMenu();
  const menu = document.createElement('div');
  menu.className = 'tree-ctx-menu';
  menu.style.left = `${e.clientX}px`;
  menu.style.top = `${e.clientY}px`;
  items.forEach(it => {
    const el = document.createElement('div');
    el.className = `tree-ctx-item${it.disabled ? ' disabled' : ''}`;
    el.textContent = it.label;
    if (!it.disabled) el.addEventListener('click', (ev) => { ev.stopPropagation(); closeSynthCtxMenu(); it.run(); });
    menu.appendChild(el);
  });
  document.body.appendChild(menu);
  synthCtxMenu = menu;
}
document.addEventListener('mousedown', (e) => { if (synthCtxMenu && !synthCtxMenu.contains(e.target)) closeSynthCtxMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeSynthCtxMenu(); });

// -------------------------------------------------------------
// TREE CANVAS RENDERER (UNIFORM SPACING & BALANCED LAYOUT)
// -------------------------------------------------------------
let currentTreeNodes = [];

// 工具列浮在畫布上方：視窗較窄時工具列會換行（約 78px），蓋住合成樹最上層（目標寵物點不到）。
// 畫布上方多留工具列佔用的高度（畫面像素，不隨縮放），最上層一定能拉到工具列下方
function treeTopInset() {
  if (canvasIsSubWin) return 0; // 浮動視窗的工具列不蓋在畫布上
  const bar = document.querySelector('#view-fusion .canvas-controls') || document.querySelector('.canvas-controls');
  if (!bar || !bar.offsetParent) return 0;
  return Math.max(0, Math.round(bar.getBoundingClientRect().bottom - treeViewport.getBoundingClientRect().top) + 6);
}

// 畫布四周留白（畫面像素，2026-12-14）：不管怎麼放大，樹的四周都至少留半個畫面，
// 樹的邊邊能拉到畫面中間（旁邊有空位貼便利貼）；樹比畫面小時，留白讓樹能拉到畫面任何位置（同以前）
function treeCanvasPad() {
  if (!currentTreeNodes.length) return { x: 0, y: 0 };
  const vw = treeViewport.clientWidth, vh = Math.max(0, treeViewport.clientHeight - treeTopInset());
  let px = Math.max(vw / 2, vw - treeBounds.w * canvasZoom), py = Math.max(vh / 2, vh - treeBounds.h * canvasZoom);
  // 貼在樹外面空白處的便利貼：留白再加大，讓每一張都能移到畫面中間（notes.js）
  if (typeof treeNoteCenters === 'function') {
    for (const c of treeNoteCenters()) {
      px = Math.max(px, (treeBounds.x - c.x) * canvasZoom + vw / 2, (c.x - treeBounds.x - treeBounds.w) * canvasZoom + vw / 2);
      py = Math.max(py, (treeBounds.y - c.y) * canvasZoom + vh / 2, (c.y - treeBounds.y - treeBounds.h) * canvasZoom + vh / 2);
    }
  }
  return { x: Math.round(px), y: Math.round(py) };
}

// 單一方向的可移動空間：> 0 表示用位移在畫面內移動。四周留白後一律用捲動軸移動，固定回傳 0
function treeFreeSpace() {
  return { x: 0, y: 0 };
}

// 合成樹本體左上角在捲動內容中的位置＝四周留白
function treeCanvasOffsets() {
  const pad = treeCanvasPad();
  return { ox: pad.x, oy: pad.y };
}

// 捲動範圍：右邊、下面也留同樣的空白（放一個看不見的點撐開）
function treeScrollPad(ox, oy) {
  if (!treeViewport.appendChild || !document.createElement) return;
  let el = treeViewport._scrollPad;
  if (!el || !el.style) {
    el = document.createElement('div');
    el.className = 'tree-scroll-pad';
    treeViewport.appendChild(el);
    treeViewport._scrollPad = el;
  }
  el.style.left = `${Math.max(0, Math.round(2 * ox + treeBounds.w * canvasZoom) - 1)}px`;
  el.style.top = `${Math.max(0, Math.round(2 * oy + treeTopInset() + treeBounds.h * canvasZoom) - 1)}px`;
}

// 內容座標 p 在畫布上的位置（不含捲動）＝ 留白 + 縮放 ×（p − 本體範圍起點）
function applyCanvasTransform() {
  const { ox, oy } = treeCanvasOffsets();
  treeOffset = { x: ox, y: oy };
  treeScrollPad(ox, oy);
  treeContent.style.transform = `translate(${ox}px, ${oy + treeTopInset()}px) scale(${canvasZoom}) translate(${-treeBounds.x}px, ${-treeBounds.y}px)`;
  if (treeContent.style.setProperty) treeContent.style.setProperty('--note-scale', String(1 / canvasZoom)); // 便利貼不跟著縮放（測試工具的假畫布沒有 setProperty）
  if (typeof treeNotesSync === 'function') treeNotesSync(); // 便利貼圖層對齊畫布（notes.js）
}

// 讓內容座標 (px, py) 出現在畫面位置 (sx, sy)：用捲動軸（超出捲動範圍時停在邊界）
function placeTreePoint(px, py, sx, sy) {
  applyCanvasTransform(); // 先更新留白與捲動範圍
  const { ox, oy } = treeCanvasOffsets();
  treeViewport.scrollLeft = ox + canvasZoom * (px - treeBounds.x) - sx;
  treeViewport.scrollTop = oy + treeTopInset() + canvasZoom * (py - treeBounds.y) - sy;
}

// 將某個內容座標移到畫面中央（受合成樹本體範圍限制）
function scrollTreeToPoint(px, py) {
  placeTreePoint(px, py, treeViewport.clientWidth / 2, treeViewport.clientHeight / 2);
}

function resetCanvasView() {
  if (!currentTreeNodes || currentTreeNodes.length === 0) {
    canvasZoom = 1.0;
    applyCanvasTransform();
    treeViewport.scrollLeft = 0;
    treeViewport.scrollTop = 0;
    return;
  }

  // 依合成樹本體大小計算可完整顯示的縮放比例
  const PADDING = 30;
  const availWidth = Math.max(100, treeViewport.clientWidth - PADDING * 2);
  const availHeight = Math.max(100, treeViewport.clientHeight - treeTopInset() - PADDING * 2);
  const fitZoom = Math.min(availWidth / treeBounds.w, availHeight / treeBounds.h);
  canvasZoom = Math.max(0.15, Math.min(1.25, fitZoom));

  scrollTreeToPoint(treeBounds.x + treeBounds.w / 2, treeBounds.y + treeBounds.h / 2);
}

// anchorX/anchorY：縮放中心（相對於 viewport 的座標），未指定時以 viewport 中心縮放。
// 縮放前後讓錨點下方的內容維持在同一個螢幕位置（透過調整捲動軸，而不是位移內容）。
function setCanvasZoom(z, anchorX, anchorY) {
  const newZoom = Math.max(0.15, Math.min(3.0, z));
  if (anchorX === undefined) anchorX = treeViewport.clientWidth / 2;
  if (anchorY === undefined) anchorY = treeViewport.clientHeight / 2;

  const { ox, oy } = treeCanvasOffsets();
  const px = (anchorX + treeViewport.scrollLeft - ox) / canvasZoom + treeBounds.x;
  const py = (anchorY + treeViewport.scrollTop - oy - treeTopInset()) / canvasZoom + treeBounds.y;

  canvasZoom = newZoom;
  placeTreePoint(px, py, anchorX, anchorY);
}

// -------------------------------------------------------------
// 材料清單 → 定位到合成樹中的寵物（右下角顯示 第幾個/總數，由左至右）
// -------------------------------------------------------------
let treeLocate = null; // { petName, paths: [], index }

function clearTreeLocate() {
  treeLocate = null;
  canvasEl('tree-locate-nav').classList.add('hidden');
  treeNodesContainer.querySelectorAll('.tree-node-element.locate').forEach(el => el.classList.remove('locate'));
}

// 合成樹中這隻寵物的所有位置（不限最下層），由上而下、由左而右
function findTreeNodePaths(petName) {
  return currentTreeNodes
    .filter(n => n.petName === petName)
    .sort((a, b) => a.y - b.y || a.x - b.x)
    .map(n => n.nodePath);
}



function locateTreePet(petName) {
  // 先在整個子合成樹群組（主樹＋所有子樹）裡找：跟上方「搜尋寵物位置」一樣，所有位置都找得到，可用 ‹ › 逐個切換；
  // 再按一次同一隻寵物會跳到下一個位置
  const act = synthTabById(activeTabId);
  if (act) {
    const scopeId = synthRootOf(act).id;
    const all = synthScopeNodes(scopeId).filter(h => !(h.tabId === scopeId && h.path === '0')); // 目標寵物本身不算
    let name = petName, hits = all.filter(h => h.name === name);
    if (!hits.length) { // 一覽裡強化寵物 (A)/(B) 合併顯示成基底名稱
      const alt = all.find(h => petMaterialName(h.name) === petName);
      if (alt) { name = alt.name; hits = all.filter(h => h.name === name); }
    }
    if (hits.length) {
      const again = groupLocate && !groupLocate.pending && groupLocate.petName === name && groupLocate.scopeId === scopeId && treeLocate && treeLocate.group;
      groupLocate = { petName: name, scopeId, hits, index: again ? (groupLocate.index + 1) % hits.length : 0 };
      showGroupHit();
      return;
    }
  }
  // 主畫布找不到時：先看開著的浮動視窗，再切換到第一個有此寵物的頁籤（子樹會開浮動視窗）
  if (!findTreeNodePaths(petName).length) {
    if (subWin.visible && inSubWinCanvas(() => locateInCanvas(petName))) return;
    // 同一個子合成樹群組的頁籤優先
    const active = synthTabById(activeTabId);
    const groupId = active ? synthRootOf(active).id : null;
    const inGroup = (t) => synthRootOf(t).id === groupId;
    const other = [...synthesisTabs.filter(inGroup), ...synthesisTabs.filter(t => !inGroup(t))]
      .find(t => t.rootPetName && t.id !== activeTabId && synthTreeHasPet(t, petName));
    if (!other) return;
    switchSynthTab(other.id);
    if (other.parentId) { inSubWinCanvas(() => locateInCanvas(petName)); return; }
  }
  locateInCanvas(petName);
}

// 在目前的畫布上定位；畫布上沒有這隻寵物時回傳 false
function locateInCanvas(petName) {
  const paths = findTreeNodePaths(petName);
  if (!paths.length) return false;
  treeLocate = { petName, paths, index: 0, tabId: canvasTabId() };
  focusTreeLocate();
  return true;
}

function focusTreeLocate() {
  const { petName, paths, index } = treeLocate;
  const node = currentTreeNodes.find(n => n.nodePath === paths[index]);
  if (!node) return;
  treeLocate.x = node.x;

  // 將該節點捲動到畫面中央（維持目前縮放）
  scrollTreeToPoint(node.x, node.y);

  treeNodesContainer.querySelectorAll('.tree-node-element').forEach(el => {
    el.classList.toggle('locate', el.dataset.path === node.nodePath);
  });
  canvasEl('tree-locate-info').textContent = `${petDisplayName(petName)}　${index + 1} / ${paths.length}`;
  canvasEl('tree-locate-nav').classList.remove('hidden');
}

// 合成樹修改後（切換公式、展開/收合）重新搜尋同一隻寵物：仍有結果就保留定位列，不移動畫面
function restoreTreeLocate(prev) {
  if (prev.pending) { restorePendingLocate(prev); return; }
  const paths = findTreeNodePaths(prev.petName);
  if (!paths.length) return;
  const prevPath = prev.paths[prev.index];
  let index = paths.indexOf(prevPath);
  if (index < 0) {
    // 原本的位置已修正（不再是材料）：停在原本順序的下一個
    const prevNode = prev.x;
    index = paths.findIndex(p => {
      const n = currentTreeNodes.find(t => t.nodePath === p);
      return n && n.x > prevNode;
    });
    if (index < 0) index = paths.length - 1;
  }
  const node = currentTreeNodes.find(n => n.nodePath === paths[index]);
  treeLocate = { petName: prev.petName, paths, index, tabId: prev.tabId, x: node.x };
  treeNodesContainer.querySelectorAll('.tree-node-element').forEach(el => {
    el.classList.toggle('locate', el.dataset.path === node.nodePath);
  });
  canvasEl('tree-locate-info').textContent = `${petDisplayName(prev.petName)}　${index + 1} / ${paths.length}`;
  canvasEl('tree-locate-nav').classList.remove('hidden');
  if (prev.group && groupLocate && groupLocate.petName === prev.petName) {
    const hits = synthScopeNodes(groupLocate.scopeId).filter(h => h.name === prev.petName);
    const at = hits.findIndex(h => h.tabId === prev.tabId && h.path === paths[index]);
    if (at < 0) return;
    Object.assign(groupLocate, { hits, index: at });
    treeLocate.group = true;
    groupLocateLabel();
  }
}

function stepTreeLocate(delta) {
  if (!treeLocate) return;
  const n = treeLocate.paths.length;
  treeLocate.index = (treeLocate.index + delta + n) % n;
  focusTreeLocate();
}

// -------------------------------------------------------------
// 找未完成公式：這個頁籤與它的子合成樹中還沒完成的公式，由左至右逐一定位
// -------------------------------------------------------------
// 依節點在畫面上的水平位置由左至右（同一直線上層在前）；子樹整批排在它錨點的位置。完成狀態整個群組共用
function findPendingFormulas(topId) {
  const top = synthTabById(topId);
  if (!top || !top.rootPetName) return [];
  [top, ...synthDescendantsOf(top.id)].forEach(t => syncPetMakerFromSynthesis(t));
  const view = pmViewOf(syncPetMakerFromSynthesis(top));
  if (view.detached) return [];
  const done = pmCheckState(view.calc).doneFormula;
  return (function visit(tab) {
    const data = synthTreeData(tab); // 子樹失效時是 null
    if (!data) return [];
    calculateSubtreeWidths(data); // 與畫布相同的左右排版
    const found = []; // { x, depth, hits }
    (function walk(n, x, depth) {
      if (n.subtreeId) {
        const sub = synthTabById(n.subtreeId);
        if (sub) found.push({ x, depth, hits: visit(sub) });
        return;
      }
      if (!n.isExpanded || n.children.length !== 2) return;
      const at = synthGroupPath(tab, n.nodePath);
      if (at !== '0' && !done.has(at)) found.push({ x, depth, hits: [{ tabId: tab.id, path: n.nodePath, name: n.petName }] });
      walk(n.children[0], x - n.childOffset, depth + 1);
      walk(n.children[1], x + n.childOffset, depth + 1);
    })(data, 0, 0);
    return found.sort((a, b) => a.x - b.x || a.depth - b.depth).flatMap(f => f.hits);
  })(top);
}

const samePendingHit = (a, b) => a.tabId === b.tabId && a.path === b.path;

// 按鈕：第一次定位最左邊的，正在定位時再按＝下一個。只能在主畫布脈絡呼叫
function locatePendingFormula(scopeId) {
  const hits = findPendingFormulas(scopeId);
  if (!hits.length) { showDataSyncToast(I18N.t('fusion.010')); return; }
  const showing = !!(treeLocate && treeLocate.pending) || (subWin.visible && !!inSubWinCanvas(() => !!(treeLocate && treeLocate.pending)));
  let index = 0;
  if (showing && groupLocate && groupLocate.pending && groupLocate.scopeId === scopeId) {
    const at = hits.findIndex(h => samePendingHit(h, groupLocate.hits[groupLocate.index]));
    index = at >= 0 ? (at + 1) % hits.length : Math.min(groupLocate.index, hits.length - 1);
  }
  groupLocate = { pending: true, scopeId, hits, index };
  showGroupHit();
}

// 畫布重畫後：更新未完成清單；原本那筆已完成就停在它後面的下一筆（不移動畫面）
function restorePendingLocate(prev) {
  if (!groupLocate || !groupLocate.pending) return;
  const hits = findPendingFormulas(groupLocate.scopeId);
  if (!hits.length) { groupLocate = null; return; }
  const old = groupLocate.hits;
  let index = -1;
  for (let i = groupLocate.index; i < old.length && index < 0; i++) index = hits.findIndex(h => samePendingHit(h, old[i]));
  if (index < 0) index = hits.length - 1;
  Object.assign(groupLocate, { hits, index });
  const hit = hits[index];
  const here = hit.tabId === canvasTabId();
  treeLocate = { petName: hit.name, paths: here ? [hit.path] : [], index: 0, tabId: prev.tabId, group: true, pending: true };
  treeNodesContainer.querySelectorAll('.tree-node-element').forEach(el => {
    el.classList.toggle('locate', here && el.dataset.path === hit.path);
  });
  groupLocateLabel();
  canvasEl('tree-locate-nav').classList.remove('hidden');
}

// -------------------------------------------------------------
// 搜尋框定位：範圍＝這個頁籤與它已生成的子合成樹（未生成的沒有頁籤，不在範圍內）
// 逐一定位時跨頁籤：主樹在主畫布，子樹開浮動視窗
// -------------------------------------------------------------
let groupLocate = null; // { petName, scopeId, hits: [{ tabId, path, name }], index }

// 範圍內畫出來的所有位置：上層在前；各樹內先上後下、由左而右。子樹根＝上層的錨點，只算一次
function synthScopeNodes(scopeId) {
  const top = synthTabById(scopeId);
  if (!top) return [];
  const out = [];
  [top, ...synthDescendantsOf(top.id)].forEach(tab => {
    const data = synthTreeData(tab); // 子樹失效（錨點收合、公式已改）時是 null
    if (!data) return;
    const nodes = [];
    (function walk(n) {
      nodes.push(n);
      if (n.isExpanded && n.children.length === 2) n.children.forEach(walk);
    })(data);
    nodes.filter(n => tab === top || n.nodePath !== '0')
      .sort((a, b) => subPathCompare(a.nodePath, b.nodePath))
      .forEach(n => out.push({ tabId: tab.id, path: n.nodePath, name: n.petName }));
  });
  return out;
}

function locateInGroup(scopeId, petName) {
  const hits = synthScopeNodes(scopeId).filter(h => h.name === petName);
  if (!hits.length) return;
  groupLocate = { petName, scopeId, hits, index: 0 };
  showGroupHit();
}

function groupLocateLabel() {
  const { petName, hits, index, pending } = groupLocate;
  const name = pending ? I18N.t('fusion.011', {1: petDisplayName(hits[index].name)}) : petDisplayName(petName);
  canvasEl('tree-locate-info').textContent = `${name}　${index + 1} / ${hits.length}`;
}

// 只能在主畫布脈絡呼叫（不要包在 inSubWinCanvas 裡）
function showGroupHit() {
  const { hits, index, pending } = groupLocate;
  const hit = hits[index];
  const petName = pending ? hit.name : groupLocate.petName;
  const tab = synthTabById(hit.tabId);
  if (!tab) return;
  clearTreeLocate();
  if (subWin.visible) inSubWinCanvas(clearTreeLocate);
  const mark = () => {
    const paths = findTreeNodePaths(petName);
    const at = paths.indexOf(hit.path);
    if (at < 0) return false;
    treeLocate = { petName, paths, index: at, tabId: canvasTabId(), group: true, pending };
    focusTreeLocate();
    groupLocateLabel();
    return true;
  };
  if (tab.parentId) {
    if (!(subWin.visible && subWin.tabId === tab.id)) openSubWindow(tab.id);
    inSubWinCanvas(mark);
    return;
  }
  if (tab.id !== activeTabId) switchSynthTab(tab.id);
  if (mark()) minimizeSubIfCovering();
}

// 浮動視窗蓋住主畫布上的定位目標時縮小它
// 定位到的寵物被管理器擋住：把樹捲到旁邊看得到的空位；真的沒有空位才收起管理器
function minimizeSubIfCovering() {
  const win = document.getElementById('sub-window');
  const el = !win.classList.contains('hidden') && treeNodesContainer.querySelector('.tree-node-element.locate');
  if (!el) return;
  const v = treeViewport.getBoundingClientRect(), b = win.getBoundingClientRect(), W = 130 * Math.max(canvasZoom, 0.5), H = 110 * Math.max(canvasZoom, 0.5);
  // 用座標算（畫面可能還在移動動畫中）
  const at = () => { const { ox, oy } = treeCanvasOffsets(); return { x: v.left + ox + canvasZoom * (parseFloat(el.style.left) - treeBounds.x) - treeViewport.scrollLeft, y: v.top + oy + treeTopInset() + canvasZoom * (parseFloat(el.style.top) - treeBounds.y) - treeViewport.scrollTop }; };
  const covered = (p) => p.x + W / 2 > b.left && p.x - W / 2 < b.right && p.y + H / 2 > b.top && p.y - H / 2 < b.bottom;
  const p = at();
  if (!covered(p)) return;
  const top = v.top + treeTopInset();
  const zone = [[v.left, top, b.left, v.bottom], [b.right, top, v.right, v.bottom], [v.left, top, v.right, b.top], [v.left, b.bottom, v.right, v.bottom]]
    .map(([l, t, r, m]) => ({ x: (l + r) / 2, y: (t + m) / 2, w: r - l, h: m - t })).filter(z => z.w >= W && z.h >= H).sort((a, c) => c.w * c.h - a.w * a.h)[0];
  if (zone) {
    treeViewport.scrollLeft += p.x - zone.x;
    treeViewport.scrollTop += p.y - zone.y;
    if (!covered(at())) return;
  }
  minimizeSubWindow();
}

function stepLocateOn(isSub, delta) {
  const grouped = () => !!(treeLocate && treeLocate.group);
  if (groupLocate && (isSub ? inSubWinCanvas(grouped) : grouped())) {
    const n = groupLocate.hits.length;
    groupLocate.index = (groupLocate.index + delta + n) % n;
    showGroupHit();
  } else if (isSub) inSubWinCanvas(() => stepTreeLocate(delta));
  else stepTreeLocate(delta);
}

// 常用路線的增設：只有已展開、有兩個材料的公式節點才能記錄（沒展開的不記）
function canRecordRoute(node) {
  return !!(node.hasFormula && node.isExpanded && !node.cycle && !node.subtreeId && node.children.length === 2);
}

// 常用路線有變動：這個頁籤也跟著套用並重畫（頁籤建立時各自複製一份，沒有這步就要等新增頁籤才生效）；其他舊頁籤維持原樣
function applyRoutesToTab(tabId) {
  const tab = synthTabById(tabId);
  if (!tab) return;
  tab.routeFavorites = { ...routeFavorites };
  renderActiveSynthesisTree();
}

// 記錄這個節點與它下方已展開的每個節點目前的公式（寵物名稱 → 公式編號），存進使用者的常用路線；
// 之後新增的合成樹套用。同一隻寵物出現多次時，以最上面、最左邊的為準。這個頁籤馬上套用，之後新增的合成樹也套用
function recordRouteFromNode(node) {
  const picked = new Map();
  (function walk(n) {
    if (!canRecordRoute(n)) return;
    if (!picked.has(n.petName)) picked.set(n.petName, n.selectedFormulaIndex);
    n.children.forEach(walk);
  })(node);
  if (!picked.size) return;
  let changed = 0;
  picked.forEach((idx, name) => { if (routeFavorites[name] !== idx) { routeFavorites[name] = idx; changed++; } });
  saveUserStore('routeFavorites', routeFavorites);
  applyRoutesToTab(canvasTabId());
  const names = [...picked.keys()].map(petDisplayName);
  showDataSyncToast(I18N.t('fusion.013', {1: names.length, 2: names.slice(0, 4).join('、'), 3: names.length > 4 ? '…' : '', 4: changed ? '' : I18N.t('fusion.012')}));
}

// 循環公式節點的說明（頭像旁小圖示的滑鼠提示）
const __mk_CYCLE_TITLE = () => (I18N.t('fusion.014'));
let CYCLE_TITLE = __mk_CYCLE_TITLE();
document.addEventListener('langprep', () => { CYCLE_TITLE = __mk_CYCLE_TITLE(); });

function renderActiveSynthesisTree() {
  return withSynthCache(() => renderActiveSynthesisTreeNow());
}
function renderActiveSynthesisTreeNow() {
  renderTreeCanvas();
  if (subWin.visible) {
    const sub = synthTabById(subWin.tabId);
    if (!sub || !sub.parentId || synthRootOf(sub).id !== activeTabId || synthSubGone(sub)) hideSubWindow();
    else inSubWinCanvas(renderTreeCanvas);
  }
  if (typeof renderSubManager === 'function') renderSubManager();
}

// 畫目前畫布（主畫布＝主樹頁籤；浮動視窗＝子樹頁籤）
// 下一次畫出這個頁籤時置中（新產生的樹、重新展開）；畫布還看不到時留到看得到再做
let treeCenterTab = null;

function renderTreeCanvas() {
  const tabId = canvasTabId();
  const keepLocate = (treeLocate && treeLocate.tabId === tabId) ? treeLocate : null;
  clearTreeLocate();
  treeNodesContainer.innerHTML = '';
  treeSvgLayer.innerHTML = '';
  if (typeof treeNotesLayer === 'function') treeNotesLayer().replaceChildren(); // 便利貼（notes.js）畫完樹再放回來

  const activeTab = synthesisTabs.find(t => t.id === tabId);
  const boundPm = activeTab ? syncPetMakerFromSynthesis(activeTab) : null; // 結構變動同步到做寵神器
  if (!activeTab || !activeTab.rootPetName) {
    currentTreeNodes = [];
    treeActiveInfo.textContent = I18N.t('fusion.015');
    inputTreeDepth.value = 4;
    treeBounds = { x: 0, y: 0, w: treeViewport.clientWidth, h: treeViewport.clientHeight };
    treeContent.style.width = `${treeBounds.w}px`;
    treeContent.style.height = `${treeBounds.h}px`;
    canvasZoom = 1.0;
    applyCanvasTransform();
    treeNodesContainer.innerHTML = `
      <div style="position: absolute; top: 40%; left: 50%; transform: translate(-50%, -50%); text-align: center; color: #475569;">
        <i class="bi bi-diagram-3" style="font-size: 3rem;"></i>
        <h3 style="margin-top: 10px;">${I18N.t('fusion.016')}</h3>
        <p style="font-size: 0.88rem; margin-top: 6px;">${I18N.t('fusion.017')}</p>
      </div>
    `;
    return;
  }

  treeActiveInfo.textContent = I18N.t('fusion.018', {1: petDisplayName(activeTab.rootPetName), 2: activeTab.targetQty > 1 ? ` ×${activeTab.targetQty}` : ''});
  const maxDepth = activeTab.maxDepth || 4;
  inputTreeDepth.value = maxDepth;
  const expandRule = treeExpandRule(activeTab);
  if (expandControlsTabId !== activeTab.id) { // 只在切換頁籤時同步，避免蓋掉尚未套用的選單與等級輸入
    expandControlsTabId = activeTab.id;
    canvasEl('tree-expand-mode').value = expandRule.mode;
    canvasEl('input-tree-min-level').value = expandRule.minLevel;
    canvasEl('expand-by-depth').classList.toggle('hidden', expandRule.mode !== 'depth');
    canvasEl('expand-by-level').classList.toggle('hidden', expandRule.mode !== 'level');
  }

  // 依做寵神器的資料：已處理的寵物變暗加綠框
  const pmView = boundPm ? pmViewOf(boundPm) : null; // 子合成樹：勾選狀態以整個群組計算
  const checkState = pmView ? pmCheckState(pmView.calc) : null;
  const pmPath = (p) => pmJoinPath(pmView.prefix, p); // 合成樹路徑 → 群組路徑

  // Build recursive tree node data（子樹：錨點、祖先、根權重由 synthTreeData 決定）
  const treeData = synthTreeData(activeTab);
  if (!treeData) {
    currentTreeNodes = [];
    treeNodesContainer.innerHTML = `
      <div style="position: absolute; top: 40%; left: 50%; transform: translate(-50%, -50%); text-align: center; color: #475569; width: 420px;">
        <i class="bi bi-exclamation-triangle" style="font-size: 2.4rem; color: #f97316;"></i>
        <h3 style="margin-top: 10px;">${I18N.t('fusion.019')}</h3>
        <p style="font-size: 0.88rem; margin-top: 6px;">${I18N.t('fusion.020')}</p>
      </div>`;
    return;
  }

  // Calculate subtree widths for symmetrical non-overlapping layout
  calculateSubtreeWidths(treeData);

  const containerWidth = Math.max(treeViewport.clientWidth || 900, treeData.subtreeWidth + 200);
  const rootX = containerWidth / 2;
  const rootY = 70;
  const verticalGap = 130;

  calculateNodePositions(treeData, rootX, rootY, verticalGap);

  // Collect nodes list
  const nodes = [];
  collectNodesList(treeData, nodes);
  currentTreeNodes = nodes;

  // 合成樹本體範圍（含名稱文字與切換公式按鈕），捲動範圍以此為準
  // 下方多留空間：最下層寵物可以捲到底部按鈕列（專注／小地圖／資訊卡）上方，看起來不擠（2026-12-14 由 60 加到 160）
  const BOUND_MARGIN_X = 100, BOUND_MARGIN_TOP = 70, BOUND_MARGIN_BOTTOM = 160;
  // 節點數可能非常多（數十萬），不用 Math.min(...陣列)（會超過呼叫參數上限而丟出 RangeError），改用迴圈求最小、最大值
  let loX = Infinity, hiX = -Infinity, loY = Infinity, hiY = -Infinity;
  for (const n of nodes) {
    if (n.x < loX) loX = n.x;
    if (n.x > hiX) hiX = n.x;
    if (n.y < loY) loY = n.y;
    if (n.y > hiY) hiY = n.y;
  }
  const minX = loX - BOUND_MARGIN_X;
  const maxX = hiX + BOUND_MARGIN_X;
  const minY = loY - BOUND_MARGIN_TOP;
  const maxY = hiY + BOUND_MARGIN_BOTTOM;
  treeBounds = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };

  treeContent.style.width = `${maxX}px`;
  treeContent.style.height = `${maxY}px`;
  treeSvgLayer.setAttribute('width', `${maxX}`);
  treeSvgLayer.setAttribute('height', `${maxY}`);
  applyCanvasTransform();

  // 強化寵物與它下方整個分支：紫色底色；強化寵物本身、每段主副寵公式各框一個方框（展開後呈金字塔形）
  (function mark(n, inBranch) {
    n.enhTop = !!n.enhance && !inBranch;
    n.enhBranch = inBranch || !!n.enhance;
    (n.children || []).forEach(c => mark(c, n.enhBranch));
  })(treeData, false);
  const enhFrame = (x1, x2, ns) => {
    const top = Math.min(...ns.map(c => c.y - (c.hasMultipleFormulas ? 54 : 30)));
    const bottom = Math.max(...ns.map(c => c.y + 54));
    const r = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    r.setAttribute('x', x1); r.setAttribute('y', top);
    r.setAttribute('width', x2 - x1); r.setAttribute('height', bottom - top);
    r.setAttribute('rx', 3);
    r.setAttribute('class', 'tree-enh-frame');
    treeSvgLayer.appendChild(r);
  };
  nodes.forEach(node => {
    if (node.enhTop) enhFrame(node.x - 66, node.x + 66, [node]);
    if (node.enhBranch && node.children && node.children.length === 2) {
      enhFrame(node.children[0].x - 66, node.children[1].x + 66, node.children);
    }
  });

  // Draw SVG orthogonal (elbow) connections:
  // 父節點名稱下方 → 垂直線到中線 → 水平線連接兩個子節點 → 垂直線到子節點上方
  nodes.forEach(node => {
    if (node.children && node.children.length === 2) {
      const parentX = node.x;
      const parentBottomY = node.y + TREE_NODE_BOTTOM_OFFSET;
      const midY = node.y + TREE_ELBOW_OFFSET;
      const [leftChild, rightChild] = node.children;
      const childTopY = (child) => child.y - (child.hasMultipleFormulas ? TREE_NODE_TOP_OFFSET_SWITCH : TREE_NODE_TOP_OFFSET);

      const d = [
        `M ${parentX} ${parentBottomY} V ${midY}`,
        `M ${leftChild.x} ${midY} H ${rightChild.x}`,
        `M ${leftChild.x} ${midY} V ${childTopY(leftChild)}`,
        `M ${rightChild.x} ${midY} V ${childTopY(rightChild)}`
      ].join(' ');

      const pathEl = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      pathEl.setAttribute('d', d);
      pathEl.setAttribute('stroke', '#64748b');
      pathEl.setAttribute('stroke-width', '2.5');
      pathEl.setAttribute('fill', 'none');
      pathEl.setAttribute('stroke-linecap', 'square');
      pathEl.setAttribute('stroke-linejoin', 'miter');
      pathEl.dataset.path = node.nodePath; // 這組連線屬於哪個父節點（hud.js 的動畫與路線高亮用）
      treeSvgLayer.appendChild(pathEl);
    }
  });

  // 每個子節點在上一層公式裡要用的階具
  const mixItems = new Map();
  nodes.forEach(n => {
    const groups = n.monster && n.monster.formula_groups;
    if (!groups || !n.children || n.children.length !== 2) return;
    const same = (g) => g && g.length === 2 && g.every((x, i) => x.name.toLowerCase() === String(n.children[i].petName).toLowerCase());
    const group = same(groups[n.selectedFormulaIndex]) ? groups[n.selectedFormulaIndex] : groups.find(same);
    if (group) n.children.forEach((c, i) => { if (group[i].mix_item_name) mixItems.set(c.nodePath, group[i]); });
  });
  const mixBadge = (ing) => {
    if (!ing) return '';
    const icon = /^https:\/\//.test(ing.mix_item_icon) ? ing.mix_item_icon : '';
    const num = parseInt(pmMixItemGrade(ing), 10);
    const tier = num ? num + (['st', 'nd', 'rd'][num - 1] || 'th') : '';
    if (!icon && !tier) return '';
    return `<span class="tree-item-badge" title="${I18N.tA('pm.026', {1: escapeHtml(ing.mix_item_name)})}">${icon ? `<img src="${escapeHtml(icon)}" alt="" onerror="this.style.display='none'">` : ''}${tier}</span>`;
  };

  // Render HTML Node Elements
  nodes.forEach(node => {
    const nodeEl = document.createElement('div');
    nodeEl.className = 'tree-node-element';
    nodeEl.dataset.path = node.nodePath;
    nodeEl.style.left = `${node.x}px`;
    nodeEl.style.top = `${node.y}px`;

    let switchBtnHtml = '';
    if (node.hasMultipleFormulas && !node.subtreeId) {
      switchBtnHtml = `<div class="switch-formula-btn" title="${I18N.tA('fusion.021', {1: node.selectedFormulaIndex + 1, 2: node.formulaCount})}">⇄</div>`;
    }

    const dropableClass = node.monster && node.monster.dropable ? 'dropable' : '';
    const collapsedClass = (node.hasFormula && node.isCollapsed && !node.cycle) ? 'collapsed' : ''; // 循環節點不畫成收合（它不能展開）
    const imgUrl = node.monster ? node.monster.img : 'database/photo/class/dragon.gif';
    const levelStr = node.monster ? `Lv.${node.monster.level}` : '';

    const petDone = !!(checkState && checkState.processed.has(pmPath(node.nodePath)));
    const pmNode = pmView ? (pmFindNode(pmView.calc.tree, pmPath(node.nodePath)) || { path: pmPath(node.nodePath), w: node.weight }) : null;
    const nodeLocked = !!(activeTab.lockedNodes || {})[node.nodePath];      // 這隻是鎖定的起點
    const nodeInLock = !nodeLocked && treeInLockedBranch(activeTab, node.nodePath); // 位在上層鎖定的分支內
    const circleTitle = node.hasFormula 
      ? (node.isCollapsed ? I18N.t('fusion.022') : I18N.t('fusion.023'))
      : `${escapeHtml(petDisplayName(node.petName))}`;

    nodeEl.innerHTML = `
      ${switchBtnHtml}
      <div class="tree-node-circle ${dropableClass} ${collapsedClass} ${petDone ? 'done-pet' : ''}" title="${node.cycle ? CYCLE_TITLE : circleTitle}">
        <img src="${imgUrl}" onerror="this.src='database/photo/class/dragon.gif'">
      </div>
      ${mixBadge(mixItems.get(node.nodePath))}
      ${node.enhance ? `<span class="enh-badge" title="${I18N.tA('fusion.024', {1: node.enhance.tier, 2: node.enhance.mult, 3: node.enhance.stones, 4: UPGRADE_STONE.name, 5: node.enhance.mult})}">×${node.enhance.mult}</span>` : ''}
      ${boundPm ? ('<button class="tree-find-btn" title="' + I18N.tA('fusion.025') + '' + '"><i class="bi bi-search"></i></button>') : ''}
      ${node.routeExpanded ? `<span class="route-badge" title="${I18N.tA('fusion.026', {1: node.selectedFormulaIndex + 1})}"><i class="bi bi-signpost-split"></i></span>` : ''}
      ${node.cycle ? `<span class="cycle-badge" title="${CYCLE_TITLE}"><i class="bi bi-arrow-repeat"></i></span>` : ''}
      ${node.hasFormula && !node.cycle && !node.subtreeId ? `<button class="tree-lock-btn ${nodeLocked ? 'on' : nodeInLock ? 'on inherited' : ''}" title="${nodeLocked ? I18N.t('fusion.028') : nodeInLock ? I18N.t('fusion.029') : I18N.t('fusion.030')}"><i class="bi bi-${nodeLocked || nodeInLock ? 'lock-fill' : 'unlock'}"></i></button>` : ''}
      ${canRecordRoute(node) ? `<button class="tree-route-btn ${routeFavorites[node.petName] === node.selectedFormulaIndex ? 'on' : ''}" title="${routeFavorites[node.petName] === node.selectedFormulaIndex ? (I18N.t('fusion.031') + " ") + (node.selectedFormulaIndex + 1) + (" " + I18N.t('fusion.032')) : I18N.t('fusion.033')}"><i class="bi bi-bookmark-${routeFavorites[node.petName] === node.selectedFormulaIndex ? 'check-fill' : 'plus'}"></i></button>` : ''}
      ${pmNode ? pmCheckSlotsHtml(pmView.calc, pmNode, 'tree-check-btn', checkState) : ''}
      <div class="tree-node-label">${levelStr} ${escapeHtml(petDisplayName(node.petName))}${node.nodePath === '0' && activeTab.targetQty > 1 ? ` <b class="target-qty-tag">×${activeTab.targetQty}</b>` : ''}</div>
    `;

    nodeEl.addEventListener('contextmenu', (e) => e.preventDefault()); // 右鍵只用在子樹管理器的「選擇寵物」

    // Click switch button ⇄ handler
    if (node.hasMultipleFormulas && !node.subtreeId) {
      const switchBtn = nodeEl.querySelector('.switch-formula-btn');
      switchBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openFormulaModal(node.petName, node.nodePath, node.selectedFormulaIndex, node.formulaGroups, activeTab.id);
      });
    }

    // 勾選鈕（滑鼠指著寵物時出現）：與做寵神器左區的勾選相同，寫入綁定的做寵神器頁籤
    if (pmNode) pmBindChecks(nodeEl, 'tree-check-btn', pmView.calc, checkState, () => pmNode, () => {
      renderActiveSynthesisTree();
      renderMaterialSummary();
    });

    // 頭像右邊的放大鏡（所有寵物）→ 前往做寵神器中對應的寵物（已處理的優先找已完成區，其餘優先找作業區）
    const findBtn = nodeEl.querySelector('.tree-find-btn');
    if (findBtn) {
      findBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        petMakerActiveId = boundPm.id;
        document.querySelector('.nav-btn[data-tab="pet-maker"]').click();
        pmGotoPath(pmPath(node.nodePath), petDone);
      });
    }

    // 記錄常用路線：這隻與下方已展開的寵物，目前用的公式
    const routeBtn = nodeEl.querySelector('.tree-route-btn');
    if (routeBtn) {
      routeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        recordRouteFromNode(node);
      });
    }

    // 鎖定／解除：鎖定時記下整個分支目前的展開狀態，之後點頭像不收放、刷新展開時保留
    const lockBtn = nodeEl.querySelector('.tree-lock-btn');
    if (lockBtn) {
      lockBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        activeTab.lockedNodes = activeTab.lockedNodes || {};
        activeTab.collapsedNodes = activeTab.collapsedNodes || {};
        if (nodeInLock) return; // 上層已鎖定：到上層解除
        if (activeTab.lockedNodes[node.nodePath]) delete activeTab.lockedNodes[node.nodePath];
        else {
          // 鎖定當下的展開：分支內每隻有公式的寵物都記下目前是展開或收合，層數／等級的規則不再影響它們
          activeTab.lockedNodes[node.nodePath] = true;
          nodes.forEach(n => {
            if (n.hasFormula && (n.nodePath === node.nodePath || n.nodePath.startsWith(node.nodePath + '-'))) {
              activeTab.collapsedNodes[n.nodePath] = !n.isExpanded;
            } else if (node.nodePath.startsWith(n.nodePath + '-')) {
              activeTab.collapsedNodes[n.nodePath] = false; // 上層保持展開：層數大幅減少時鎖定的分支也不會被收起來
            }
          });
        }
        renderActiveSynthesisTree();
      });
    }

    // Toggle formula collapse/expand on icon click
    const circle = nodeEl.querySelector('.tree-node-circle');
    circle.addEventListener('click', (e) => {
      e.stopPropagation();
      if (node.subtreeId) { switchSynthTab(node.subtreeId); return; } // 子合成樹錨點：點擊前往子樹
      if (node.hasFormula && !node.cycle) { // 循環節點不能收放（上層已有這隻寵物）
        if (activeTab && !treeInLockedBranch(activeTab, node.nodePath)) { // 鎖定的分支內不收放
          if (!activeTab.collapsedNodes) activeTab.collapsedNodes = {};
          // If currently expanded (isExpanded = true), set collapsedNodes[nodePath] = true to collapse.
          // If currently collapsed (isExpanded = false), set collapsedNodes[nodePath] = false to expand.
          activeTab.collapsedNodes[node.nodePath] = node.isExpanded;
          renderActiveSynthesisTree();
          renderMaterialSummary();
        }
      }
    });

    treeNodesContainer.appendChild(nodeEl);
  });

  if (treeCenterTab === tabId && treeViewport.clientWidth > 0) {
    treeCenterTab = null;
    resetCanvasView();
  }
  if (keepLocate) restoreTreeLocate(keepLocate);
  if (typeof renderTreeNotes === 'function') renderTreeNotes();
  return { tabId, data: treeData };
}

// Build recursive tree node data. Manual collapse/expand always takes precedence
// over default depth limit.
// parentWeight：上層強化寵物累積的倍數；weight＝這個位置實際需要的本體數量
let expandControlsTabId = null; // 工具列展開方式控制項目前對應的頁籤

// 是否位在鎖定的分支內（鎖定的寵物本身或它下方）
function treeInLockedBranch(tab, nodePath) {
  return Object.keys(tab.lockedNodes || {}).some(p => nodePath === p || nodePath.startsWith(p + '-'));
}

// 是否為鎖定分支的上層（通往鎖定寵物的路徑；刷新展開時保留展開，讓鎖定的分支一直看得到）
function treeAboveLockedBranch(tab, nodePath) {
  return Object.keys(tab.lockedNodes || {}).some(p => p.startsWith(nodePath + '-'));
}

// 展開規則（合成樹專用）：依層數，或依等級（主副寵的初等都 ≥ minLevel 才展開，所以不會出現低於設定值的寵物）；層數上限 TREE_MAX_DEPTH，循環公式不展開
function treeExpandRule(tab) {
  return { mode: tab.expandMode === 'level' ? 'level' : 'depth', maxDepth: tab.maxDepth || 4, minLevel: tab.minLevel || 100, routes: tab.routeFavorites || {} };
}

// -------------------------------------------------------------
// 子合成樹（S1）：子頁籤的 parentId＋anchorPath 指向上層樹中的一個位置（錨點）
// 錨點位置在上層樹中不展開，由子樹接手；子樹根的 weight＝錨點的 weight、祖先名單＝錨點以上的寵物（循環防護）
// -------------------------------------------------------------
function synthTabById(id) {
  return synthesisTabs.find(t => t.id === id) || null;
}

// 直接子樹（依頁籤順序）與所有子孫（遞迴）
function synthChildrenOf(tabId) {
  return synthesisTabs.filter(t => t.parentId === tabId);
}
function synthDescendantsOf(tabId) {
  const out = [];
  (function walk(id) {
    synthChildrenOf(id).forEach(c => { out.push(c); walk(c.id); });
  })(tabId);
  return out;
}

// 錨點對照表（路徑 → { id, name }），只給 buildTreeNodeData 使用
function synthAnchorsOf(tab) {
  const anchors = {};
  synthChildrenOf(tab.id).forEach(s => { if (s.anchorPath) (anchors[s.anchorPath] = anchors[s.anchorPath] || []).push({ id: s.id, name: s.rootPetName }); });
  return anchors;
}

// 子樹的脈絡：祖先名單與根的 parentWeight；上層錨點不存在、寵物已改、或被折疊到看不到時 valid 為 false（失效）
function synthContext(tab) {
  if (!tab.parentId) return { valid: true, ancestors: [], parentWeight: tab.targetQty || 1 }; // 目標數量：整棵樹需要的隻數跟著乘
  const parent = synthTabById(tab.parentId);
  if (!parent || !parent.rootPetName || !tab.anchorPath) return { valid: false };
  const pTree = synthTreeData(parent);
  if (!pTree) return { valid: false };
  const segs = tab.anchorPath.split('-');
  const pathNodes = [pTree];
  let cur = pTree;
  for (let i = 1; i < segs.length && cur; i++) {
    cur = cur.children ? cur.children[Number(segs[i])] || null : null;
    if (cur) pathNodes.push(cur);
  }
  if (!cur || pathNodes.length !== segs.length) return { valid: false };
  if (cur.subtreeId !== tab.id) return { valid: false }; // 錨點不是這個子樹（名稱改了、或已不是錨點）
  const parentCtx = synthContext(parent);
  if (!parentCtx.valid) return { valid: false };
  const ancestors = parentCtx.ancestors.concat(pathNodes.slice(0, -1).map(n => n.petName.toLowerCase()));
  const mult = cur.enhance ? cur.enhance.mult : 1;
  return { valid: true, ancestors, parentWeight: cur.weight / mult };
}

// 頁籤的合成樹資料（主樹與子樹共用）；子樹失效時回傳 null
// 重畫期間（withSynthCache 裡）同一棵樹只建一次：子樹很多時，每棵子樹都要用到上層的樹。
// 只能包住「不會改動合成樹」的同步工作；離開後就丟掉，所以不會用到舊資料
let synthCache = null;
function withSynthCache(fn) {
  if (synthCache) return fn();
  synthCache = new Map();
  try { return fn(); } finally { synthCache = null; }
}

function synthTreeData(tab) {
  if (!synthCache) return buildSynthTreeData(tab);
  if (!synthCache.has(tab.id)) synthCache.set(tab.id, buildSynthTreeData(tab));
  return synthCache.get(tab.id);
}

function buildSynthTreeData(tab) {
  if (!tab.rootPetName) return null;
  const ctx = synthContext(tab);
  if (!ctx.valid) return null;
  const rule = { ...treeExpandRule(tab), anchors: synthAnchorsOf(tab) };
  return buildTreeNodeData(tab.rootPetName, 1, '0', tab.formulaSelections, tab.nodeOverrides, tab.collapsedNodes || {}, rule, ctx.parentWeight, ctx.ancestors);
}

// -------------------------------------------------------------
// 子樹位置與子樹清單
// 群組路徑＝以主樹根為 '0' 的位置（子樹中的位置接在錨點後面）；清單各樹自己一份（見 subListAdd）
// 公式改動使位置不存在時，清單項目與子樹只是不顯示（資料保留），公式換回來就恢復；
// 只因層數／收合而暫時看不到的仍顯示（未展開）
// -------------------------------------------------------------
const SUB_LIST_MAX = 20000;
const SUB_PATH_RE = /^0(-[01])+$/;

function synthGroupPath(tab, localPath) {
  const parent = tab.parentId ? synthTabById(tab.parentId) : null;
  return parent ? synthGroupPath(parent, synthGroupPath.local(tab.anchorPath, localPath)) : localPath;
}
synthGroupPath.local = (anchorPath, localPath) => anchorPath + localPath.slice(1);

// 沒有展開出來的位置用哪一組公式（與 buildTreeNodeData 的一般選法相同）
function synthFormulaIndex(tab, petName, localPath, count) {
  let i = 0;
  if (tab.nodeOverrides[localPath] !== undefined) i = tab.nodeOverrides[localPath];
  else if (tab.formulaSelections[petName] !== undefined) i = tab.formulaSelections[petName];
  return i < count ? i : 0;
}

// 沿群組路徑往下走：回傳 { tab（擁有該位置的頁籤）, local, name, node（畫面上有展開出來時）, parentName, subTabId }
// 目前公式下沒有這個位置時回傳 null。cache：同一次重畫中各頁籤的樹資料只建一次
function synthResolvePosition(rootTab, groupPath, cache = new Map()) {
  if (!rootTab || !rootTab.rootPetName) return null;
  const treeOf = (t) => { if (!cache.has(t.id)) cache.set(t.id, synthTreeData(t)); return cache.get(t.id); };
  let tab = rootTab, local = '0', name = tab.rootPetName, node = treeOf(tab), parentName = '', subTabId = null;
  for (const seg of groupPath.split('-').slice(1)) {
    const monster = nameToMonsterMap[name.toLowerCase()];
    const groups = (monster && monster.formula_groups) || [];
    if (!groups.length) return null;
    const child = node && node.children.length === 2 ? node.children[Number(seg)] : null;
    const index = child ? 0 : node ? node.selectedFormulaIndex : synthFormulaIndex(tab, name, local, groups.length);
    if (!child && (!groups[index] || groups[index].length !== 2)) return null;
    parentName = name;
    name = child ? child.petName : groups[index][Number(seg)].name;
    local += '-' + seg;
    node = child;
    subTabId = null;
    const sub = synthChildrenOf(tab.id).find(s => s.anchorPath === local && s.rootPetName === name);
    if (sub) { tab = sub; local = '0'; node = treeOf(sub); subTabId = sub.id; }
  }
  return { tab, local, name, node, parentName, subTabId };
}

// 子樹的錨點位置在目前公式下已不存在（不顯示在下拉選單；資料保留）
function synthSubGone(sub, cache) {
  const parent = synthTabById(sub.parentId);
  if (!parent) return false;
  if (parent.parentId && synthSubGone(parent, cache)) return true;
  const r = synthResolvePosition(synthRootOf(sub), synthGroupPath(parent, sub.anchorPath), cache);
  return !r || r.name !== sub.rootPetName;
}

function synthVisibleSubs(rootTab) {
  const cache = new Map();
  return synthDescendantsOf(rootTab.id).filter(s => !synthSubGone(s, cache));
}

// 路徑排序：先上後下，同層由左到右
const subPathCompare = (a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);

// 每棵樹（主樹、子樹）各有自己的清單 tab.subList = [{ path, name }]，path＝該頁籤自己的路徑，只記這棵樹自己的位置；
// 子樹不使用別棵樹的清單。群組路徑（synthGroupPath）只用在判斷子樹是否因公式改動而消失

// 這隻寵物能不能建立子合成樹：不行時回傳原因
function subListEligible(node) {
  if (node.subtreeId) return I18N.t('fusion.043');
  if (node.nodePath === '0') return I18N.t('fusion.036');
  if (node.cycle) return I18N.t('fusion.037');
  if (!node.hasFormula) return I18N.t('fusion.038');
  return null;
}

// 清單：加入。tabId＝該寵物所在的頁籤（主樹或子樹）、nodePath＝該頁籤內路徑，記進該頁籤自己的清單
// 回傳 { ok: true, entry } 或 { ok: false, reason }
function subListAdd(tabId, nodePath) {
  const tab = synthTabById(tabId);
  if (!tab || !tab.rootPetName) return { ok: false, reason: I18N.t('fusion.044') };
  let node = synthTreeData(tab);
  for (const seg of String(nodePath).split('-').slice(1)) node = node && node.children[Number(seg)];
  if (!node || node.nodePath !== nodePath) return { ok: false, reason: I18N.t('fusion.045') };
  const why = subListEligible(node);
  if (why) return { ok: false, reason: why };
  tab.subList = tab.subList || [];
  if (tab.subList.some(e => e.path === nodePath && e.name === node.petName)) return { ok: false, reason: I18N.t('fusion.046') };
  if (tab.subList.length >= SUB_LIST_MAX) return { ok: false, reason: I18N.t('fusion.047', {1: SUB_LIST_MAX}) };
  const entry = { path: nodePath, name: node.petName };
  tab.subList.push(entry);
  return { ok: true, entry };
}

// 把一棵子合成樹的位置記入它上層頁籤的清單（已有就不重複）
function subListRecord(sub) {
  const parent = synthTabById(sub.parentId);
  if (!parent) return;
  parent.subList = parent.subList || [];
  if (parent.subList.length < SUB_LIST_MAX && !parent.subList.some(e => e.path === sub.anchorPath && e.name === sub.rootPetName)) parent.subList.push({ path: sub.anchorPath, name: sub.rootPetName });
}

// 新子樹建立時：上層清單裡位在這個錨點底下的項目，改歸這棵子樹自己的清單（路徑換成子樹內的路徑，不刪除）
function subListAdopt(parent, sub) {
  const prefix = sub.anchorPath + '-';
  const moved = (parent.subList || []).filter(e => e.path.startsWith(prefix));
  if (!moved.length) return;
  parent.subList = parent.subList.filter(e => !e.path.startsWith(prefix));
  sub.subList = sub.subList || [];
  moved.forEach(e => {
    const path = '0' + e.path.slice(sub.anchorPath.length);
    if (sub.subList.length < SUB_LIST_MAX && !sub.subList.some(x => x.path === path && x.name === e.name)) sub.subList.push({ path, name: e.name });
  });
}

// 舊版清單（整個群組一份、記群組路徑）→ 分到各子樹自己的清單。root＝主頁籤
function subListMigrate(root) {
  if (!(root.subList || []).length) return;
  const subs = synthDescendantsOf(root.id).map(s => ({ s, full: synthGroupPath(s, '0') }));
  const moved = [];
  root.subList = root.subList.filter(e => {
    const owner = subs.filter(x => e.path.startsWith(x.full + '-')).sort((a, b) => b.full.length - a.full.length)[0];
    if (!owner) return true;
    moved.push([owner.s, { path: '0' + e.path.slice(owner.full.length), name: e.name }]);
    return false;
  });
  moved.forEach(([s, e]) => {
    s.subList = s.subList || [];
    if (s.subList.length < SUB_LIST_MAX && !s.subList.some(x => x.path === e.path && x.name === e.name)) s.subList.push(e);
  });
}

// 清單：跳到該位置（只定位，不生成）。子樹的清單開那棵子樹的浮動視窗；沒展開到時停在最近的上層。回傳是否有定位
function subListLocate(tabId, path) {
  const tab = synthTabById(tabId);
  if (!tab) return false;
  const locate = () => {
    let local = path, node;
    while (!(node = currentTreeNodes.find(n => n.nodePath === local)) && local.includes('-')) local = local.slice(0, local.lastIndexOf('-'));
    if (!node) return false;
    const paths = findTreeNodePaths(node.petName);
    treeLocate = { petName: node.petName, paths, index: paths.indexOf(local), tabId: canvasTabId() };
    focusTreeLocate();
    return true;
  };
  if (tab.parentId) {
    if (!(subWin.visible && subWin.tabId === tab.id)) openSubWindow(tab.id);
    return inSubWinCanvas(locate);
  }
  if (tab.id !== activeTabId) switchSynthTab(tab.id);
  const found = locate();
  if (found) minimizeSubIfCovering();
  return found;
}

// 清單：列出這個頁籤自己的清單。依先上後下、同層左到右排序；公式改動後不存在的位置不列出
// 回傳 [{ path, name, depth, parentName, status: 'ready'|'generated'|'unexpanded', subTabId, tabId, nodePath }]
function subListEntries(tabId, cache = new Map()) {
  const tab = synthTabById(tabId);
  if (!tab) return [];
  const out = [];
  (tab.subList || []).forEach(({ path, name }) => {
    const r = synthResolvePosition(tab, path, cache);
    if (!r || r.name !== name) return;
    out.push({ path, name, depth: path.split('-').length, parentName: r.parentName,
      status: r.subTabId ? 'generated' : r.node ? 'ready' : 'unexpanded',
      subTabId: r.subTabId, tabId: tab.id, nodePath: path });
  });
  return out.sort((a, b) => subPathCompare(a.path, b.path));
}

// 清單：移除（name 省略時移除該位置目前顯示的那一筆）。回傳是否有移除
function subListRemove(tabId, path, name) {
  const tab = synthTabById(tabId);
  if (!tab) return false;
  const target = name || (subListEntries(tabId).find(e => e.path === path) || {}).name;
  const before = (tab.subList || []).length;
  tab.subList = (tab.subList || []).filter(e => !(e.path === path && (!target || e.name === target)));
  return tab.subList.length < before;
}

// maxDepth：層數（數字），或展開規則（treeExpandRule）；手動展開／收合永遠優先
// ancestors：從根到父節點的寵物名稱（小寫）。循環公式（這隻寵物已在上層出現）不展開，即使手動展開也不展開，節點標 cycle: true
function buildTreeNodeData(petName, currentDepth, nodePath, formulaSelections, nodeOverrides, collapsedNodes, maxDepth, parentWeight = 1, ancestors = []) {
  const rule = typeof maxDepth === 'object' ? maxDepth : { mode: 'depth', maxDepth };
  const monster = nameToMonsterMap[petName.toLowerCase()];
  const enhance = petEnhance(petName);
  const formulaGroups = monster && monster.formula_groups ? monster.formula_groups : [];
  const formulaCount = formulaGroups.length;
  const hasMultipleFormulas = formulaCount > 1;

  let selectedFormulaIndex = 0;
  if (nodeOverrides[nodePath] !== undefined) {
    selectedFormulaIndex = nodeOverrides[nodePath];
  } else if (formulaSelections[petName] !== undefined) {
    selectedFormulaIndex = formulaSelections[petName];
  }

  if (selectedFormulaIndex >= formulaCount) selectedFormulaIndex = 0;

  const hasFormula = formulaCount > 0;
  const hasManualState = collapsedNodes && collapsedNodes[nodePath] !== undefined;
  const nameKey = petName.toLowerCase();
  const cycle = ancestors.includes(nameKey); // 循環公式：上層已有這隻寵物

  // 子合成樹錨點：這個位置由子合成樹接手（只在名稱相符、有公式、非循環時成立）→ 不在這棵樹展開
  const anchorInfo = rule.anchors && Object.prototype.hasOwnProperty.call(rule.anchors, nodePath) ? rule.anchors[nodePath].find(a => a.name === petName) : null;
  const anchored = !!(anchorInfo && hasFormula && !cycle);

  let isExpanded = false;
  if (hasFormula && !cycle && !anchored) {
    if (hasManualState) {
      isExpanded = !collapsedNodes[nodePath];
    } else {
      isExpanded = rule.mode === 'level'
        ? currentDepth < TREE_MAX_DEPTH && formulaGroups[selectedFormulaIndex].every(ing => {
            const m = nameToMonsterMap[ing.name.toLowerCase()];
            return !!m && m.level >= rule.minLevel; // 主副寵初等都達到設定值才展開：低於設定值的寵物不會出現
          })
        : currentDepth < rule.maxDepth;
    }
  }
  // 常用路線：照原本條件判斷後仍停在最後一層（沒有手動展開／收合）的寵物，用記錄的公式額外展開一層；
  // 展開出來的主副寵照原本條件判斷，若也停在最後一層且也在常用路線中，會接著展開（使用者確認）
  let routeExpanded = false;
  if (hasFormula && !cycle && !anchored && !isExpanded && !hasManualState && rule.routes && Object.prototype.hasOwnProperty.call(rule.routes, petName) && currentDepth < TREE_MAX_DEPTH) {
    isExpanded = true;
    routeExpanded = true;
    if (nodeOverrides[nodePath] === undefined) selectedFormulaIndex = rule.routes[petName] < formulaCount ? rule.routes[petName] : 0;
  }
  const isCollapsed = hasFormula && !isExpanded && !anchored;

  const node = {
    petName: petName,
    monster: monster,
    depth: currentDepth,
    nodePath: nodePath,
    hasFormula: hasFormula,
    hasMultipleFormulas: hasMultipleFormulas,
    formulaCount: formulaCount,
    selectedFormulaIndex: selectedFormulaIndex,
    formulaGroups: formulaGroups,
    isExpanded: isExpanded,
    isCollapsed: isCollapsed,
    routeExpanded,
    enhance,
    weight: parentWeight * (enhance ? enhance.mult : 1),
    children: [],
    subtreeWidth: 150
  };
  if (cycle) node.cycle = true; // 只有循環節點才有這個欄位
  if (anchored) node.subtreeId = anchorInfo.id; // 子合成樹錨點（只有這個位置才有這個欄位）

  if (isExpanded && hasFormula) {
    const selectedGroup = formulaGroups[selectedFormulaIndex];
    if (selectedGroup && selectedGroup.length === 2) {
      const childAncestors = ancestors.concat([nameKey]);
      const child0 = buildTreeNodeData(selectedGroup[0].name, currentDepth + 1, `${nodePath}-0`, formulaSelections, nodeOverrides, collapsedNodes, maxDepth, node.weight, childAncestors);
      const child1 = buildTreeNodeData(selectedGroup[1].name, currentDepth + 1, `${nodePath}-1`, formulaSelections, nodeOverrides, collapsedNodes, maxDepth, node.weight, childAncestors);
      
      if (child0) node.children.push(child0);
      if (child1) node.children.push(child1);
    }
  }

  return node;
}

// Symmetrical compact layout
// 每個分岔的兩個子節點與父節點等距（左右對稱），子樹之間依各層輪廓靠攏，避免多餘空白
const MIN_NODE_GAP = 150; // 同一層相鄰節點圓心的最小距離（容納名稱文字）

// 連線端點相對節點圓心的偏移（需與 index.css 的節點尺寸一致）
const TREE_NODE_BOTTOM_OFFSET = 46;       // 圓心 → 名稱文字下緣
const TREE_ELBOW_OFFSET = 66;             // 圓心 → 水平連接線
const TREE_NODE_TOP_OFFSET = 22;          // 圓心 → 圓形上緣
const TREE_NODE_TOP_OFFSET_SWITCH = 47;   // 圓心 → 切換公式按鈕上緣

// 計算每個節點的子節點水平偏移(childOffset)與輪廓(contour：各層相對於本節點的最左、最右 x)
function calculateSubtreeWidths(node) {
  if (!node) return 0;

  if (!node.children || node.children.length !== 2) {
    node.childOffset = 0;
    node.contour = [{ min: 0, max: 0 }];
  } else {
    const [left, right] = node.children;
    calculateSubtreeWidths(left);
    calculateSubtreeWidths(right);

    // 兩棵子樹在每一層都至少相隔 MIN_NODE_GAP
    let sep = MIN_NODE_GAP;
    const common = Math.min(left.contour.length, right.contour.length);
    for (let i = 0; i < common; i++) {
      sep = Math.max(sep, left.contour[i].max - right.contour[i].min + MIN_NODE_GAP);
    }
    node.childOffset = sep / 2;

    node.contour = [{ min: 0, max: 0 }];
    const depth = Math.max(left.contour.length, right.contour.length);
    for (let i = 0; i < depth; i++) {
      const l = left.contour[i], r = right.contour[i];
      const mins = [], maxs = [];
      if (l) { mins.push(l.min - node.childOffset); maxs.push(l.max - node.childOffset); }
      if (r) { mins.push(r.min + node.childOffset); maxs.push(r.max + node.childOffset); }
      node.contour.push({ min: Math.min(...mins), max: Math.max(...maxs) });
    }
  }

  // 整棵子樹寬度（以本節點為中心，左右取較寬的一側）
  // 輪廓長度＝子樹深度（層數不限制，可能很大），不用展開參數，改用迴圈（結果相同：每層的值都 ≥ 0，起點 0 即可）
  let extent = 0;
  for (const c of node.contour) extent = Math.max(extent, -c.min, c.max);
  node.subtreeWidth = extent * 2 + MIN_NODE_GAP;
  return node.subtreeWidth;
}

// Symmetrical Position Placement
function calculateNodePositions(node, x, y, verticalSpacing) {
  node.x = x;
  node.y = y;

  if (node.children && node.children.length === 2) {
    // 左右對稱：兩個子節點與父節點等距
    calculateNodePositions(node.children[0], x - node.childOffset, y + verticalSpacing, verticalSpacing);
    calculateNodePositions(node.children[1], x + node.childOffset, y + verticalSpacing, verticalSpacing);
  }
}

function collectNodesList(node, list) {
  if (!node) return;
  list.push(node);
  if (node.children) {
    node.children.forEach(c => collectNodesList(c, list));
  }
}

// 有子樹的主頁籤左邊的 >：打開管理器（合成樹＝子樹管理器；做寵神器＝子樹材料管理器）
function addTabSubToggle(tabEl, kind, rootId, count) {
  if (!count) return;
  const btn = document.createElement('span');
  btn.className = 'tab-sub-toggle';
  btn.dataset.kind = kind;
  btn.dataset.root = rootId;
  btn.title = I18N.t('fusion.050', {1: kind === 'synth' ? I18N.t('fusion.048') : I18N.t('fusion.049'), 2: count});
  btn.innerHTML = '<i class="bi bi-chevron-right"></i>';
  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (kind === 'synth') { if (rootId !== activeTabId) switchSynthTab(rootId); openSubManager(); return; }
    if (rootId !== petMakerActiveId) { petMakerActiveId = rootId; renderPetMaker(); }
    else if (pmNav.open) { pmNav.show(false); return; }
    pmNav.show(true);
  });
  tabEl.prepend(btn);
}

// -------------------------------------------------------------
// 子合成樹浮動視窗：一次一個，可縮小；功能與主畫布相同。
// 視窗＝子樹管理器（submgr.js）的右半；subWin.visible＝右邊正在顯示某棵子樹。每棵子樹各自記住縮放與捲動位置（只在程式開著時保留）
// -------------------------------------------------------------
const subWin = { tabId: null, visible: false };
const subWinStates = new Map(); // 子樹頁籤 id → { zoom, offset, scrollLeft, scrollTop }
let canvasIsSubWin = false;
let subWinCanvas = null; // 視窗畫布的元素與檢視狀態

const canvasTabId = () => (canvasIsSubWin ? subWin.tabId : activeTabId);
const canvasEl = (id) => document.getElementById(canvasIsSubWin ? `subwin-${id}` : id);

function canvasSnapshot() {
  return { treeViewport, treeContent, treeSvgLayer, treeNodesContainer, treeActiveInfo, inputTreeDepth, canvasZoom, treeOffset, treeBounds, currentTreeNodes, treeLocate, expandControlsTabId };
}
function canvasRestore(s) {
  ({ treeViewport, treeContent, treeSvgLayer, treeNodesContainer, treeActiveInfo, inputTreeDepth, canvasZoom, treeOffset, treeBounds, currentTreeNodes, treeLocate, expandControlsTabId } = s);
}

// 讓畫布函式改作用在浮動視窗上
function inSubWinCanvas(fn) {
  if (canvasIsSubWin) return fn();
  if (!subWinCanvas) {
    const el = (id) => document.getElementById(`subwin-${id}`);
    subWinCanvas = {
      treeViewport: el('tree-viewport'), treeContent: el('tree-content'), treeSvgLayer: el('tree-svg-layer'), treeNodesContainer: el('tree-nodes-container'),
      treeActiveInfo: el('tree-active-info'), inputTreeDepth: el('input-tree-depth'), canvasZoom: 1, treeOffset: { x: 0, y: 0 },
      treeBounds: { x: 0, y: 0, w: 0, h: 0 }, currentTreeNodes: [], treeLocate: null, expandControlsTabId: null
    };
  }
  const main = canvasSnapshot();
  canvasRestore(subWinCanvas);
  canvasIsSubWin = true;
  try { return fn(); }
  finally { subWinCanvas = canvasSnapshot(); canvasRestore(main); canvasIsSubWin = false; }
}

function saveSubWindowState() {
  if (!subWin.visible || !subWin.tabId) return;
  inSubWinCanvas(() => subWinStates.set(subWin.tabId, {
    zoom: canvasZoom, offset: { ...treeOffset }, scrollLeft: treeViewport.scrollLeft, scrollTop: treeViewport.scrollTop
  }));
}

// 右邊不再顯示子樹（換成別棵前、子樹不存在了）：記住檢視位置；管理器視窗本身不關
function hideSubWindow() {
  if (!subWin.visible) return;
  saveSubWindowState();
  subWin.visible = false;
  document.getElementById('sub-window').classList.add('no-sub');
}

function minimizeSubWindow() {
  hideSubWindow();
  showSubManager(false);
  renderSynthesisTabs();
}

// 在管理器右邊打開某棵子樹；主畫布切到它的主樹（已經是這棵主樹時不重畫主畫布，切換才快）
function openSubWindow(subTabId) {
  const sub = synthTabById(subTabId);
  if (!sub || !sub.parentId) return;
  hideSubWindow();
  const rootId = synthRootOf(sub).id;
  if (activeTabId !== rootId) {
    activeTabId = rootId;
    renderActiveSynthesisTree();
    renderMaterialSummary();
  }
  const state = treeCenterTab === subTabId ? null : subWinStates.get(subTabId); // 剛重新展開：置中，不回到舊位置
  showSubManager(true);
  subWin.tabId = subTabId;
  subWin.visible = true;
  document.getElementById('sub-window').classList.remove('no-sub');
  withSynthCache(() => inSubWinCanvas(() => {
    expandControlsTabId = null;
    clearTreeLocate();
    renderTreeCanvas();
    if (state) {
      canvasZoom = state.zoom;
      treeOffset = { ...state.offset };
      applyCanvasTransform();
      treeViewport.scrollLeft = state.scrollLeft;
      treeViewport.scrollTop = state.scrollTop;
    } else resetCanvasView();
  }));
  renderSynthesisTabs();
  renderSubManager(true);
}

function setupSubWindow(refreshExpand) {
  const win = document.getElementById('sub-window');
  const el = (id) => document.getElementById(`subwin-${id}`);
  const tab = () => synthTabById(subWin.tabId);
  const depthInput = el('input-tree-depth');
  const updateDepth = (value) => {
    const t = tab();
    if (!t) return;
    t.maxDepth = Math.max(1, Math.min(TREE_MAX_DEPTH, parseInt(value, 10) || 4));
    t.expandMode = 'depth';
    depthInput.value = t.maxDepth;
    refreshExpand(t);
  };
  el('btn-depth-dec').addEventListener('click', () => updateDepth(parseInt(depthInput.value, 10) - 1));
  el('btn-depth-inc').addEventListener('click', () => updateDepth(parseInt(depthInput.value, 10) + 1));
  depthInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') updateDepth(depthInput.value); });
  el('tree-expand-mode').addEventListener('change', (e) => {
    el('expand-by-depth').classList.toggle('hidden', e.target.value !== 'depth');
    el('expand-by-level').classList.toggle('hidden', e.target.value !== 'level');
  });
  el('input-tree-min-level').addEventListener('keydown', (e) => {
    const t = tab();
    if (e.key !== 'Enter' || !t) return;
    t.expandMode = 'level';
    const v = parseInt(e.target.value, 10);
    t.minLevel = Number.isInteger(v) ? Math.max(1, Math.min(999, v)) : (t.minLevel || 100);
    e.target.value = t.minLevel;
    refreshExpand(t);
  });

  el('btn-tree-reset-view').addEventListener('click', () => inSubWinCanvas(resetCanvasView));
  el('btn-locate-prev').addEventListener('click', () => stepLocateOn(true, -1));
  el('btn-locate-next').addEventListener('click', () => stepLocateOn(true, 1));
  el('btn-locate-close').addEventListener('click', () => inSubWinCanvas(clearTreeLocate));
  el('btn-find-pending').addEventListener('click', () => { if (subWin.tabId) locatePendingFormula(subWin.tabId); });
  setupLocateSearch('subwin-tree-locate-search',
    () => locateSearchItems(synthScopeNodes(subWin.tabId).map(h => h.name)),
    (name) => locateInGroup(subWin.tabId, name));
  el('minimize').addEventListener('click', minimizeSubWindow);

  const viewport = el('tree-viewport');
  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    const rect = viewport.getBoundingClientRect();
    inSubWinCanvas(() => setCanvasZoom(canvasZoom * (e.deltaY < 0 ? 1.08 : 0.92), e.clientX - rect.left, e.clientY - rect.top));
  }, { passive: false });

  // 拖曳畫布、拖曳標題列移動視窗
  let pan = null, move = null;
  viewport.addEventListener('mousedown', (e) => {
    if (e.target.closest('.tree-node-element')) return;
    const rect = viewport.getBoundingClientRect();
    if (e.clientX - rect.left >= viewport.clientWidth || e.clientY - rect.top >= viewport.clientHeight) return;
    inSubWinCanvas(() => { pan = { x: e.clientX, y: e.clientY, sl: viewport.scrollLeft, st: viewport.scrollTop, off: { ...treeOffset } }; });
  });
  el('titlebar').addEventListener('mousedown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault();
    move = { x: e.clientX - win.offsetLeft, y: e.clientY - win.offsetTop };
  });
  window.addEventListener('mousemove', (e) => {
    if (move) {
      const host = win.parentElement;
      win.style.left = `${Math.max(0, Math.min(e.clientX - move.x, host.clientWidth - 80))}px`;
      win.style.top = `${Math.max(0, Math.min(e.clientY - move.y, host.clientHeight - 40))}px`;
    }
    if (pan) inSubWinCanvas(() => {
      const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
      const free = treeFreeSpace();
      if (free.x > 0) treeOffset.x = pan.off.x + dx; else viewport.scrollLeft = pan.sl - dx;
      if (free.y > 0) treeOffset.y = pan.off.y + dy; else viewport.scrollTop = pan.st - dy;
      applyCanvasTransform();
    });
  });
  window.addEventListener('mouseup', () => { pan = null; move = null; });
}

// -------------------------------------------------------------
// FORMULA SELECTION MODAL LOGIC (Matching Screenshot 2)
// -------------------------------------------------------------
let currentModalPetName = null;
let currentModalNodePath = null;

// 公式視窗的星號狀態（實心＝這組是常用公式）
function updateFormulaFavStars(container, petName) {
  container.querySelectorAll('.formula-fav-btn').forEach(btn => {
    const on = formulaFavorites[petName] === Number(btn.dataset.idx);
    btn.classList.toggle('on', on);
    btn.innerHTML = `<i class="bi bi-star${on ? '-fill' : ''}"></i>`;
    btn.title = on ? I18N.t('fusion.051') : I18N.t('fusion.052');
  });
}

// tabId：公式寫入哪個合成樹頁籤；onApplied(tab)：套用後的畫面更新（省略時重畫合成樹與寵物一覽）
function openFormulaModal(petName, nodePath, selectedIndex, formulaGroups, tabId = activeTabId, onApplied = null) {
  const applied = (tab) => {
    closeFormulaModal();
    if (onApplied) { if (tab) onApplied(tab); return; }
    renderSynthesisTabs(); // 公式改動可能讓子合成樹消失或恢復
    renderActiveSynthesisTree();
    renderMaterialSummary();
  };
  currentModalPetName = petName;
  currentModalNodePath = nodePath;

  const modalTitle = document.getElementById('formula-modal-title');
  const modalOptions = document.getElementById('formula-modal-options');
  const overlay = document.getElementById('formula-modal-overlay');

  modalTitle.textContent = petDisplayName(petName);
  modalOptions.innerHTML = '';

  formulaGroups.forEach((group, idx) => {
    const ing0 = group[0];
    const ing1 = group[1];

    const ing0M = nameToMonsterMap[ing0.name.toLowerCase()];
    const ing1M = nameToMonsterMap[ing1.name.toLowerCase()];

    const img0 = ing0M ? ing0M.img : ing0.img;
    const img1 = ing1M ? ing1M.img : ing1.img;

    const row = document.createElement('div');
    row.className = 'formula-option-row';
    row.innerHTML = `
      <input type="radio" name="formula_radio_opt" value="${idx}" class="formula-option-radio" ${idx === selectedIndex ? 'checked' : ''}>
      <div class="formula-option-content">
        <img src="${img0}" onerror="this.src='database/photo/class/dragon.gif'">
        <span>${escapeHtml(petDisplayName(ing0.name))}</span>
        <span style="font-weight: bold; font-size: 1.1rem; margin: 0 4px;">+</span>
        <img src="${img1}" onerror="this.src='database/photo/class/dragon.gif'">
        <span>${escapeHtml(petDisplayName(ing1.name))}</span>
      </div>
      <button class="formula-fav-btn" data-idx="${idx}"></button>
    `;

    row.addEventListener('click', () => {
      const radio = row.querySelector('input[type="radio"]');
      radio.checked = true;
    });

    // 星號：加入常用公式（之後新增的合成樹預設使用），再點一次取消
    row.querySelector('.formula-fav-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (formulaFavorites[petName] === idx) delete formulaFavorites[petName];
      else formulaFavorites[petName] = idx;
      saveUserStore('formulaFavorites', formulaFavorites);
      updateFormulaFavStars(modalOptions, petName);
    });

    modalOptions.appendChild(row);
  });
  updateFormulaFavStars(modalOptions, petName);

  // Apply button (Applies formula to current node)
  const btnApply = document.getElementById('btn-formula-apply');
  btnApply.onclick = () => {
    const selectedRadio = modalOptions.querySelector('input[name="formula_radio_opt"]:checked');
    if (!selectedRadio) return;
    const idx = parseInt(selectedRadio.value, 10);

    const activeTab = synthTabById(tabId);
    if (activeTab) {
      activeTab.nodeOverrides[currentModalNodePath] = idx;
      // 換公式後下方位置對到不同寵物：清掉下方舊的手動展開／鎖定記錄
      [activeTab.collapsedNodes, activeTab.lockedNodes].forEach(map => {
        if (map) Object.keys(map).forEach(p => { if (p.startsWith(currentModalNodePath + '-')) delete map[p]; });
      });
    }

    applied(activeTab);
  };

  // Apply ALL button (Applies formula to all instances of this pet in active tab)
  const btnApplyAll = document.getElementById('btn-formula-apply-all');
  btnApplyAll.classList.remove('hidden'); // 子樹管理器的批次換公式會隱藏它
  btnApplyAll.onclick = () => {
    const selectedRadio = modalOptions.querySelector('input[name="formula_radio_opt"]:checked');
    if (!selectedRadio) return;
    const idx = parseInt(selectedRadio.value, 10);

    const activeTab = synthTabById(tabId);
    if (activeTab) {
      activeTab.formulaSelections[currentModalPetName] = idx;
      activeTab.nodeOverrides = {};
    }

    applied(activeTab);
  };

  overlay.classList.remove('hidden');
}

function closeFormulaModal() {
  document.getElementById('formula-modal-overlay').classList.add('hidden');
}

// -------------------------------------------------------------
// RIGHT PANEL MATERIAL SUMMARY & INDIVIDUAL SUB-TABS (Requirement 3)
// -------------------------------------------------------------
function renderMaterialSummary() {
  withSynthCache(() => renderMaterialSummaryNow());
  if (typeof subPickDecorate === 'function') subPickDecorate(); // 選擇寵物中：放回選取方塊
}
function renderMaterialSummaryNow() {
  // v86（使用者要求）：
  // - 合併清單：所有已有合成樹的分頁逐格往下列，每一格＝一個分頁與它所需的寵物
  // - 個別清單：只顯示左區目前的分頁，切換分頁時同步
  // - 上方分頁按鈕：合併清單中跳到該分頁那一格的最上方（個別清單時隱藏）
  const tabs = synthesisTabs.filter(t => t.rootPetName && !t.parentId); // 一格＝一個群組（主樹含子樹）
  const activeTab = synthTabById(activeTabId);
  const currentId = activeTab ? synthRootOf(activeTab).id : activeTabId;
  const merged = summaryListMode === 'merged';
  materialsTabCheckboxes.closest('.materials-tab-selector-wrapper').classList.toggle('hidden', !merged || !tabs.length);
  materialsTabCheckboxes.innerHTML = '';
  if (merged) tabs.forEach(tab => {
    const btn = document.createElement('button');
    btn.className = 'tab-checkbox-pill tab-jump-pill' + (tab.id === currentId ? ' current' : '');
    btn.title = I18N.t('fusion.053', {1: tab.title});
    btn.innerHTML = `<i class="bi bi-arrow-down-short"></i><span>${escapeHtml(tab.title)}</span>`;
    btn.addEventListener('click', () => {
      const sec = materialsListContainer.querySelector(`.material-section[data-tab-id="${tab.id}"]`);
      if (sec) scrollListTo(materialsListContainer, sec);
    });
    materialsTabCheckboxes.appendChild(btn);
  });

  materialsListContainer.innerHTML = '';
  const shown = merged ? tabs : tabs.filter(t => t.id === currentId);
  if (!shown.length) {
    materialsListContainer.innerHTML = `<p style="color: var(--text-muted); font-size: 0.85rem; text-align: center; padding: 20px;">${merged ? I18N.t('fusion.054') : I18N.t('fusion.055')}</p>`;
    return;
  }
  shown.forEach(tab => {
    const counts = {}, done = {};
    accumulateTabOverview(tab, counts, done);
    const sec = renderMaterialSection(I18N.t('fusion.056', {1: tab.title, 2: petDisplayName(tab.rootPetName)}), counts, materialsListContainer, done);
    if (sec) { sec.dataset.tabId = tab.id; sec.classList.toggle('current', merged && tab.id === currentId); }
  });
}

// 合成樹寵物一覽：合成樹內除了目標寵物以外的所有寵物；做寵神器中已處理的寵物另計（顯示在已完成區）
// 子合成樹群組合計一次：錨點算一次（與沒拆開時相同），再接著算子樹根以下的寵物
function accumulateTabOverview(tab, countsMap, doneMap) {
  if (!tab.rootPetName) return;
  const pm = pmTabOfSynth(tab.id);
  const view = pm ? pmViewOf(pm) : null;
  const cs = view ? pmCheckState(view.calc) : null;
  const treeData = synthTreeData(tab);
  if (!treeData) return;
  (function walk(n, prefix) {
    const path = pmJoinPath(prefix, n.nodePath); // 在群組樹中的路徑
    if (n.nodePath !== '0') {
      // ×N 的寵物只勾了一部分：已勾的隻數算已完成，其餘留在一覽
      const k = petMaterialName(n.petName);
      const rem = cs ? pmRemainOf(cs, { path, w: n.weight }) : n.weight;
      if (rem > 0) countsMap[k] = (countsMap[k] || 0) + rem;
      if (n.weight - rem > 0) doneMap[k] = (doneMap[k] || 0) + n.weight - rem;
    }
    if (n.subtreeId) {
      const sub = synthTabById(n.subtreeId);
      const data = sub ? synthTreeData(sub) : null;
      if (data && data.isExpanded) data.children.forEach(c => walk(c, path));
      return;
    }
    if (n.isExpanded) n.children.forEach(c => walk(c, prefix));
  })(treeData, view ? view.prefix : '0');
}

// 這個頁籤自己的合成樹上（不含子樹）有沒有這隻寵物（目標寵物不算）
function synthTreeHasPet(tab, petName) {
  const data = synthTreeData(tab);
  if (!data) return false;
  return (function walk(n) {
    if (n.nodePath !== '0' && petMaterialName(n.petName) === petName) return true;
    return !!n.isExpanded && n.children.some(walk);
  })(data);
}

function renderMaterialSection(title, countsMap, container, doneMap = {}) {
  if (!Object.keys(countsMap).length && !Object.keys(doneMap).length) return null;

  const section = document.createElement('div');
  section.className = 'material-section';

  const levelOf = (name) => { const m = nameToMonsterMap[name.toLowerCase()]; return m ? m.level : 0; };
  const rowsHtml = (map, done) => Object.keys(map)
    .sort((a, b) => levelOf(b) - levelOf(a) || a.localeCompare(b))
    .map(petName => {
      const m = nameToMonsterMap[petName.toLowerCase()];
      const imgUrl = m ? m.img : 'database/photo/class/dragon.gif';
      const lvlStr = m ? `Lv.${m.level}` : '';
      return `
      <div class="material-item-row ${done ? 'done' : ''}" data-pet="${escapeHtml(petName)}" title="${I18N.tA('fusion.057')}">
        <div class="material-item-left">
          <img src="${imgUrl}" onerror="this.src='database/photo/class/dragon.gif'" class="material-item-img">
          <span class="material-item-name">${lvlStr} ${escapeHtml(petDisplayName(petName))}</span>
        </div>
        <span class="material-item-count">x${map[petName]}</span>
      </div>`;
    }).join('');
  const doneTotal = Object.values(doneMap).reduce((s, c) => s + c, 0);

  section.innerHTML = `
    <div class="material-section-title">${escapeHtml(title)}</div>
    <div>${rowsHtml(countsMap, false)}</div>
    <div class="material-done-title">${I18N.t('fusion.058', {1: Object.keys(doneMap).length, 2: doneTotal})}</div>
    <div>${rowsHtml(doneMap, true)}</div>
  `;

  section.querySelectorAll('.material-item-row').forEach(row => {
    row.addEventListener('click', () => locateTreePet(row.dataset.pet));
  });

  container.appendChild(section);
  return section;
}

// -------------------------------------------------------------
// HELPER FUNCTIONS
// -------------------------------------------------------------
function raceLabel(race) {
  const map = {
    dragon: I18N.t('race.dragon'),
    devil: I18N.t('race.devil'),
    animal: I18N.t('race.animal'),
    bird: I18N.t('race.bird'),
    insect: I18N.t('race.insect'),
    plant: I18N.t('race.plant'),
    mystery: I18N.t('race.mystery'),
    metal: I18N.t('race.metal')
  };
  return map[race] ? I18N.t('race.' + race) : race;
}

// -------------------------------------------------------------
// 共用：詳情區塊、寵物連結對應
// -------------------------------------------------------------
const detailEmptyHtml = () => `<p class="detail-empty">${I18N.t('dex.none')}</p>`;

function detailSectionHtml(title, body) {
  return `
    <div class="detail-section">
      <h4 class="detail-section-title">${title}</h4>
      ${body}
    </div>
  `;
}

// 以編號找寵物；找不到時才退回名稱，且只接受沒有編號的舊格式寵物（避免同名寵物對錯）。
// (A)/(B) 寵物不提供連結
function resolvePetRef(refId, name) {
  let target = refId ? targetIdToMonsterMap[refId] : null;
  if (!target) {
    const byName = nameToMonsterMap[(name || '').toLowerCase()];
    if (byName && (!refId || byName.target_id == null)) target = byName;
  }
  return target || null;
}

// 由圖片網址中的地圖代碼（例如 mm015）找到地圖；[x] 地圖不在清單內，不會有連結
function findMapByImgUrl(url) {
  const m = /\/(mm\d+)\.\w+/i.exec(url || '');
  return m ? (mapsByCode[m[1].toLowerCase()] || null) : null;
}

function mapLinkAttrs(url) {
  const mp = findMapByImgUrl(url);
  return mp ? `data-map-code="${mp.code.toLowerCase()}" title="${I18N.tA('map.link.tip', { name: escapeHtml(mp.name) })}"` : '';
}

// -------------------------------------------------------------
// 地圖資訊：資料載入
// -------------------------------------------------------------
let maps = [];
let mapsByCode = {}; // 地圖代碼(小寫) -> map
let filteredMaps = [];
let mapCurrentPage = 1;

function loadMapsData() {
  const mapDir = path.join(__dirname, 'database', 'map');
  const list = [];

  // 打包版用解密後的地圖資料；開發模式讀 database/map 的 JSON 檔
  const sources = packedAppData ? packedAppData.maps
    : fs.existsSync(mapDir) ? fs.readdirSync(mapDir).filter(f => f.toLowerCase().endsWith('.json')).map(filename => ({ filename, data: null })) : [];
  if (sources.length) {
    sources.forEach(({ filename, data: packedData }) => {
      try {
        const data = packedData || JSON.parse(fs.readFileSync(path.join(mapDir, filename), 'utf8'));
        const name = (data['地圖名稱'] || '').trim();
        if (!name) {
          console.warn(`Map file ${filename} has no name, skipped`);
          return;
        }
        if (name.startsWith('[x]')) return; // [x] 地圖不顯示

        const idMatch = /\/map\/(\d+)/.exec(data['地圖網址'] || '');
        list.push({
          id: idMatch ? parseInt(idMatch[1], 10) : null,
          code: data['地圖代碼'] || '',
          name: name,
          img: data['地圖圖片'] || '',
          npcs: (data['NPC列表'] || []).map(n => ({
            name: n['名稱'] || '',
            pos: n['位置'] || '',
            type: n['類型'] || '',
            img: n['圖片網址'] || ''
          })),
          monsters: (data['怪物列表'] || []).map(mo => ({
            name: mo['名稱'] || '',
            level: mo['等級'] || '',
            img: mo['圖片網址'] || '',
            ref_id: petIdFromUrl(mo['怪獸網址']),
            drops: (mo['掉落物'] || []).map(d => ({
              name: d['掉落物名稱'] || '',
              img: d['掉落物圖片網址'] || ''
            }))
          }))
        });
      } catch (e) {
        console.error(`Error parsing map file ${filename}:`, e);
      }
    });
  }

  // 依編號排列（沒有編號的排最後）
  list.sort((a, b) => (a.id ?? Infinity) - (b.id ?? Infinity));

  maps = list;
  mapsByCode = {};
  maps.forEach(mp => {
    if (mp.code) mapsByCode[mp.code.toLowerCase()] = mp;
  });
  console.log(`Loaded ${maps.length} maps.`);
}

// -------------------------------------------------------------
// 地圖資訊：別名、索引、搜尋（v83）
// -------------------------------------------------------------
// 共用別名操作：store＝別名物件、storeKey＝存檔欄位、key＝地圖代碼或物品名稱
function simpleAliasAdd(store, storeKey, key, alias) {
  const a = String(alias || '').trim();
  if (!a) return I18N.t('alias.err.empty');
  if (a.length > 30) return I18N.t('alias.err.long');
  const list = store[key] || [];
  if (list.some(x => x.toLowerCase() === a.toLowerCase())) return I18N.t('alias.err.dup', { alias: a });
  if (list.length >= 10) return I18N.t('map.err.max');
  store[key] = [...list, a];
  saveUserStore(storeKey, store);
  return null;
}
function simpleAliasRemove(store, storeKey, key, alias) {
  const list = (store[key] || []).filter(x => x !== alias);
  if (list.length) store[key] = list; else delete store[key];
  saveUserStore(storeKey, store);
}
const mapAliasesOf = (mp) => mapAliases[(mp.code || '').toLowerCase()] || [];
const itemAliasesOf = (name) => itemAliases[name] || [];
const mapNameHit = (mp, q) => mp.name.toLowerCase().includes(q) || mapAliasesOf(mp).some(a => a.toLowerCase().includes(q));
const itemNameHit = (name, q) => name.toLowerCase().includes(q) || itemAliasesOf(name).some(a => a.toLowerCase().includes(q));
const mobLevel = (mo) => parseInt(String(mo.level || '').replace(/\D+/g, ''), 10) || 0;
// 別名編輯區（地圖詳細頁、掉落物索引共用）：Enter 或離開欄位儲存（輸入法選字的 Enter 不算）、× 刪除
function aliasEditorHtml(list, placeholder) {
  return `<div class="detail-alias-box">
    <div class="detail-alias-list">${list.map(a => `<span class="detail-alias-chip">${escapeHtml(a)}<button class="detail-alias-del" data-alias="${escapeHtml(a)}" title="${escapeHtml(I18N.t('dex.alias.del.tip'))}">&times;</button></span>`).join('')}</div>
    <input type="text" class="detail-alias-input" maxlength="30" placeholder="${placeholder}" autocomplete="off">
    <div class="detail-alias-msg"></div>
  </div>`;
}
function bindAliasEditor(box, add, remove, changed) {
  const inp = box.querySelector('.detail-alias-input');
  const save = () => {
    if (!inp.value.trim()) return;
    const err = add(inp.value);
    if (err) { box.querySelector('.detail-alias-msg').textContent = err; return; }
    changed(true);
  };
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing && e.keyCode !== 229) save(); });
  inp.addEventListener('blur', save);
  box.querySelectorAll('.detail-alias-del').forEach(btn => btn.addEventListener('click', (e) => { e.stopPropagation(); remove(btn.dataset.alias); changed(false); }));
}

// 掉落物索引：物品 → 哪些地圖的哪些怪物會掉；NPC 索引：名稱＋類型 → 所在地圖與座標
let dropIndex = null, npcIndex = null;
function buildMapIndexes() {
  if (dropIndex) return;
  const drops = new Map(), npcs = new Map();
  maps.forEach(mp => {
    mp.monsters.forEach(mo => mo.drops.forEach(d => {
      if (!d.name) return;
      const it = drops.get(d.name) || { name: d.name, img: d.img, entries: [] };
      it.entries.push({ mp, mo });
      drops.set(d.name, it);
    }));
    mp.npcs.forEach(n => {
      if (!n.name) return;
      const k = `${n.name}|${n.type}`;
      const it = npcs.get(k) || { name: n.name, type: n.type, img: n.img, places: [] };
      it.places.push({ mp, pos: n.pos });
      npcs.set(k, it);
    });
  });
  dropIndex = [...drops.values()].sort((a, b) => a.name.localeCompare(b.name));
  npcIndex = [...npcs.values()].sort((a, b) => a.name.localeCompare(b.name) || a.type.localeCompare(b.type));
}

let mapView = 'maps';          // maps＝地圖卡片、items＝掉落物索引、npcs＝NPC 索引
let mapDropOnly = false;       // 地圖檢視：只列有可掉落寵物的地圖（不存檔）
let mapFavOnly = false;        // 地圖檢視：只列我的最愛地圖（不存檔）
let mapDropSort = 'id';        // id＝地圖編號、asc／desc＝依地圖中最高等級的可掉落寵物

// 地圖中可掉落的寵物（同名只算一次），依寵物初等由高到低；第一次用到時算好存在地圖上
function mapDropPets(mp) {
  if (mp._dropPets) return mp._dropPets;
  const seen = new Map();
  mp.monsters.forEach(mo => {
    const pet = resolvePetRef(mo.ref_id, mo.name);
    if (pet && pet.dropable && !seen.has(pet.name)) seen.set(pet.name, pet);
  });
  mp._dropPets = [...seen.values()].sort((a, b) => (Number(b.level) || 0) - (Number(a.level) || 0) || a.name.localeCompare(b.name));
  return mp._dropPets;
}
const mapDropTop = (mp) => { const d = mapDropPets(mp); return d.length ? Number(d[0].level) || 0 : 0; };
const mapFavKey = (mp) => (mp.code || '').toLowerCase();
const isMapFav = (mp) => !!mapFavs[mapFavKey(mp)];
function toggleMapFav(mp) {
  const k = mapFavKey(mp);
  if (!k) return;
  if (mapFavs[k]) delete mapFavs[k]; else mapFavs[k] = 1;
  saveUserStore('mapFavs', mapFavs);
}
// 開關按鈕的外觀（可掉落、我的最愛共用）
function setToggleBtn(btn, on, iconOn, iconOff) {
  btn.classList.toggle('on', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.querySelector('i').className = `bi ${on ? iconOn : iconOff}`;
}
let mapExpandedItem = null;    // 掉落物索引中展開的物品
let filteredIndex = [];

function setupMapsTab() {
  document.getElementById('map-search').addEventListener('input', applyMapFilters);
  document.getElementById('map-search-scope').addEventListener('change', applyMapFilters);
  document.querySelectorAll('#map-view-switch button').forEach(btn => btn.addEventListener('click', () => setMapView(btn.dataset.view)));
  const dropBtn = document.getElementById('map-drop-only'), favBtn = document.getElementById('map-fav-only');
  dropBtn.addEventListener('click', () => {
    mapDropOnly = !mapDropOnly;
    setToggleBtn(dropBtn, mapDropOnly, 'bi-check-square-fill', 'bi-square');
    document.getElementById('map-drop-sort').classList.toggle('hidden', !mapDropOnly);
    applyMapFilters();
  });
  favBtn.addEventListener('click', () => {
    mapFavOnly = !mapFavOnly;
    setToggleBtn(favBtn, mapFavOnly, 'bi-star-fill', 'bi-star');
    applyMapFilters();
  });
  document.querySelectorAll('#map-drop-sort button').forEach(btn => btn.addEventListener('click', () => {
    mapDropSort = btn.dataset.sort;
    document.querySelectorAll('#map-drop-sort button').forEach(b => b.classList.toggle('active', b === btn));
    applyMapFilters();
  }));

  document.getElementById('btn-map-detail-back').addEventListener('click', () => {
    document.getElementById('map-detail-embedded').classList.add('hidden');
    document.getElementById('map-grid-container').classList.remove('hidden');
  });

  document.getElementById('btn-close-detail-modal').addEventListener('click', closeDetailModal);
  document.getElementById('btn-detail-modal-back').addEventListener('click', () => {
    if (detailModalStack.length > 1) {
      detailModalStack.pop();
      renderDetailModal();
    }
  });
}

function setMapView(view) {
  mapView = view;
  document.querySelectorAll('#map-view-switch button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  document.getElementById('map-search-scope').classList.toggle('hidden', view !== 'maps');
  document.getElementById('map-filter-bar').classList.toggle('hidden', view !== 'maps');
  document.getElementById('map-search').placeholder = view === 'items' ? I18N.t('map.search.ph.items') : view === 'npcs' ? I18N.t('map.search.ph.npcs') : I18N.t('map.search.ph.maps');
  applyMapFilters();
}

// 從掉落物（地圖詳細頁的物品）跳到掉落物索引並展開
function gotoDropItem(name) {
  closeDetailModal();
  const nav = document.querySelector('.nav-btn[data-tab="maps"]');
  if (nav && !nav.classList.contains('active')) nav.click();
  document.getElementById('map-detail-embedded').classList.add('hidden');
  document.getElementById('map-grid-container').classList.remove('hidden');
  document.getElementById('map-search').value = ''; // 不把物品名稱填進搜尋框：之後切到地圖／NPC 才不會只剩相關資料
  mapExpandedItem = name;
  setMapView('items');
  const at = filteredIndex.findIndex(it => it.name === name);
  if (at < 0) return;
  mapCurrentPage = Math.floor(at / itemsPerPage) + 1; // 翻到這個物品所在的那一頁
  renderMaps();
  const row = document.querySelector('#maps-list-container .map-index-row.open');
  if (row) row.scrollIntoView({ block: 'start' });
}

// 一張地圖符合搜尋的原因（依搜尋範圍）；不符合回傳 null
function mapHitReasons(mp, q, scope) {
  const out = [];
  const take = (arr, n = 3) => arr.slice(0, n).join('、') + (arr.length > n ? I18N.t('map.hit.more.mon', {count: arr.length}) : '');
  if ((scope === 'all' || scope === 'map') && mapNameHit(mp, q)) out.push(mp.name.toLowerCase().includes(q) ? I18N.t('map.hit.name') : I18N.t('dex.card.alias.tip', {alias: mapAliasesOf(mp).join('、')}));
  if (scope === 'all' || scope === 'monster') {
    const mobs = mp.monsters.filter(mo => mo.name.toLowerCase().includes(q) || petDisplayAliasHit(mo.name, q));
    if (mobs.length) out.push(I18N.t('map.hit.monster', {list: take(mobs.map(mo => mo.name))}));
  }
  if (scope === 'all' || scope === 'drop') {
    const byItem = new Map();
    mp.monsters.forEach(mo => mo.drops.forEach(d => { if (itemNameHit(d.name, q)) byItem.set(d.name, [...(byItem.get(d.name) || []), mo.name]); }));
    byItem.forEach((mobs, item) => out.push(I18N.t('map.hit.drop', {item: item, list: take(mobs)})));
  }
  if (scope === 'all' || scope === 'npc') {
    const ns = mp.npcs.filter(n => n.name.toLowerCase().includes(q) || n.type.toLowerCase().includes(q));
    if (ns.length) out.push(`NPC：${ns.slice(0, 3).map(n => `${n.name}（${n.pos}）`).join('、')}${ns.length > 3 ? I18N.t('map.hit.more.npc', {count: ns.length}) : ''}`);
  }
  return out.length ? out : null;
}

function applyMapFilters(keepPage = false) {
  const query = document.getElementById('map-search').value.toLowerCase().trim();
  const container = document.getElementById('maps-list-container');
  container.classList.toggle('map-index-list', mapView !== 'maps');
  if (mapView === 'items' || mapView === 'npcs') {
    buildMapIndexes();
    filteredIndex = mapView === 'items'
      ? dropIndex.filter(it => !query || itemNameHit(it.name, query) || it.entries.some(e => mapNameHit(e.mp, query)))
      : npcIndex.filter(n => !query || n.name.toLowerCase().includes(query) || n.type.toLowerCase().includes(query) || n.places.some(pl => mapNameHit(pl.mp, query)));
    mapCurrentPage = 1;
    renderMaps();
    return;
  }
  const scope = document.getElementById('map-search-scope').value;
  filteredMaps = [];
  maps.forEach(mp => {
    mp._hit = null;
    if (mapFavOnly && !isMapFav(mp)) return;
    if (mapDropOnly && !mapDropPets(mp).length) return;
    if (!query) { filteredMaps.push(mp); return; }
    const r = mapHitReasons(mp, query, scope);
    if (r) { mp._hit = r; filteredMaps.push(mp); }
  });
  // 依最高等級的可掉落寵物排序；同等級照地圖編號（maps 本來就依編號排好，sort 是穩定的）
  if (mapDropOnly && mapDropSort !== 'id') filteredMaps.sort((a, b) => mapDropSort === 'asc' ? mapDropTop(a) - mapDropTop(b) : mapDropTop(b) - mapDropTop(a));
  // 事件監聽器會傳入 Event，只有明確傳 true 才留在目前頁（超出時取最後一頁）
  mapCurrentPage = keepPage === true ? Math.min(mapCurrentPage, Math.max(1, Math.ceil(filteredMaps.length / itemsPerPage))) : 1;
  renderMaps();
}

function renderMapPager(total, rerender) {
  const pager = document.getElementById('maps-pagination');
  const totalPages = Math.ceil(total / itemsPerPage);
  if (totalPages <= 1) return;
  const makeBtn = (html, enabled, targetPage) => {
    const btn = document.createElement('button');
    btn.className = `page-btn ${enabled ? '' : 'disabled'}`;
    btn.innerHTML = html;
    if (enabled) btn.addEventListener('click', () => { mapCurrentPage = targetPage; rerender(); });
    return btn;
  };
  const info = pageInfoEl(mapCurrentPage, totalPages, I18N.t(mapView === 'maps' ? 'map.page.count.maps' : 'map.page.count.items', { count: total }), (p) => { mapCurrentPage = p; rerender(); });
  pager.appendChild(makeBtn('<<', mapCurrentPage > 1, 1));
  pager.appendChild(makeBtn('<i class="bi bi-chevron-left"></i>', mapCurrentPage > 1, mapCurrentPage - 1));
  pager.appendChild(info);
  pager.appendChild(makeBtn('<i class="bi bi-chevron-right"></i>', mapCurrentPage < totalPages, mapCurrentPage + 1));
  pager.appendChild(makeBtn('>>', mapCurrentPage < totalPages, totalPages));
}

const MAP_EMPTY = (msg) => `<div class="empty-message" style="grid-column: 1/-1; padding: 40px; text-align: center;"><i class="bi bi-search" style="font-size: 2rem;"></i><p style="margin-top: 10px;">${msg}</p></div>`;

function renderMaps() {
  const listContainer = document.getElementById('maps-list-container');
  document.getElementById('maps-pagination').innerHTML = '';
  listContainer.innerHTML = '';
  if (mapView === 'items') return renderDropIndex(listContainer);
  if (mapView === 'npcs') return renderNpcIndex(listContainer);

  if (filteredMaps.length === 0) {
    listContainer.innerHTML = MAP_EMPTY(mapFavOnly && !Object.keys(mapFavs).length ? I18N.t('map.fav.empty') : I18N.t('map.empty.maps'));
    return;
  }
  const startIdx = (mapCurrentPage - 1) * itemsPerPage;
  filteredMaps.slice(startIdx, startIdx + itemsPerPage).forEach(mp => {
    const card = document.createElement('div');
    card.className = 'monster-card map-card';
    const al = mapAliasesOf(mp);
    const fav = isMapFav(mp);
    const dp = mapDropOnly ? mapDropPets(mp) : [];
    const DROP_SHOW = 8;
    card.innerHTML = `
      <button class="btn-card-fav ${fav ? 'on' : ''}" title="${fav ? I18N.t('map.fav.remove') : I18N.t('map.fav.add')}" aria-pressed="${fav}"><i class="bi ${fav ? 'bi-star-fill' : 'bi-star'}"></i></button>
      <img src="${mp.img}" alt="${escapeHtml(mp.name)}" class="map-card-img" onerror="this.style.visibility='hidden'" loading="lazy">
      <div class="monster-card-name" title="${escapeHtml(mp.name)}">${escapeHtml(mp.name)}</div>
      ${al.length ? `<div class="monster-card-alias" title="${I18N.tA('dex.card.alias.tip', {alias: escapeHtml(al.join('、'))})}">${escapeHtml(al.join('、'))}</div>` : ''}
      <div class="monster-card-lvl">${I18N.t('map.card.meta', {id: mp.id ?? '-', npc: mp.npcs.length, mon: mp.monsters.length})}</div>
      ${mp._hit ? `<div class="map-card-hit" title="${escapeHtml(mp._hit.join('\n'))}">${mp._hit.map(h => escapeHtml(h)).join('<br>')}</div>` : ''}
      ${dp.length ? `<div class="map-card-drops" title="${escapeHtml(dp.map(p => `${petDisplayName(p.name)} Lv.${p.level}`).join('\n'))}">
        <div class="map-card-drops-head"><span>${I18N.t('map.drops.count', {1: dp.length})}</span><span>${I18N.t('map.drops.top', {1: dp[0].level})}</span></div>
        <div class="map-card-drops-list">${dp.slice(0, DROP_SHOW).map(p => `<span class="map-drop-pet" data-id="${p.id}" title="${I18N.tA('map.drops.pet.tip', {1: escapeHtml(petDisplayName(p.name)), 2: p.level})}"><img src="${escapeHtml(p.img)}" onerror="this.src='database/photo/class/${p.race_name}.gif'" loading="lazy"><b>${p.level}</b></span>`).join('')}${dp.length > DROP_SHOW ? `<span class="map-drop-more">+${dp.length - DROP_SHOW}</span>` : ''}</div>
      </div>` : ''}
    `;
    const favBtn = card.querySelector('.btn-card-fav');
    favBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleMapFav(mp);
      if (mapFavOnly) { applyMapFilters(true); return; } // 只看我的最愛時，取消的地圖直接從清單拿掉
      const on = isMapFav(mp);
      favBtn.classList.toggle('on', on);
      favBtn.setAttribute('aria-pressed', String(on));
      favBtn.title = on ? I18N.t('map.fav.remove') : I18N.t('map.fav.add');
      favBtn.querySelector('i').className = `bi ${on ? 'bi-star-fill' : 'bi-star'}`;
    });
    card.querySelectorAll('.map-drop-pet').forEach(el => el.addEventListener('click', (e) => {
      e.stopPropagation();
      openDetailModal({ type: 'pet', id: parseInt(el.dataset.id, 10) });
    }));
    card.addEventListener('click', () => showMapDetails(mp));
    listContainer.appendChild(card);
  });
  renderMapPager(filteredMaps.length, renderMaps);
}

// 掉落物索引：每列物品；點擊展開「地圖 → 會掉的怪物（等級）」與別名
function renderDropIndex(container) {
  if (!filteredIndex.length) { container.innerHTML = MAP_EMPTY(I18N.t('map.empty.items')); return; }
  const startIdx = (mapCurrentPage - 1) * itemsPerPage;
  filteredIndex.slice(startIdx, startIdx + itemsPerPage).forEach(it => {
    const byMap = new Map();
    it.entries.forEach(e => byMap.set(e.mp, [...(byMap.get(e.mp) || []), e.mo]));
    const al = itemAliasesOf(it.name);
    const row = document.createElement('div');
    row.className = 'map-index-row' + (mapExpandedItem === it.name ? ' open' : '');
    row.innerHTML = `
      <div class="map-index-head">
        ${it.img ? `<img src="${it.img}" class="detail-icon" onerror="this.style.display='none'" loading="lazy">` : ''}
        <span class="map-index-name">${escapeHtml(it.name)}</span>
        ${al.length ? `<span class="pet-alias-line">${escapeHtml(al.join('、'))}</span>` : ''}
        <span class="map-index-meta">${I18N.t('map.item.meta', {maps: byMap.size, mons: new Set(it.entries.map(e => e.mo.name)).size})}</span>
      </div>
      ${mapExpandedItem === it.name ? `<div class="map-index-body">
        ${aliasEditorHtml(al, I18N.t('map.alias.ph.item'))}
        ${[...byMap.entries()].map(([mp, mobs]) => `<div class="map-index-place"><span class="map-index-link" data-code="${escapeHtml((mp.code || '').toLowerCase())}">${escapeHtml(mp.name)}</span>：${mobs.sort((a, b) => mobLevel(a) - mobLevel(b)).map(mo => `${escapeHtml(mo.name)} <span class="map-npc-meta">Lv.${mobLevel(mo) || '-'}</span>`).join('、')}</div>`).join('')}
      </div>` : ''}`;
    row.querySelector('.map-index-head').addEventListener('click', () => { mapExpandedItem = mapExpandedItem === it.name ? null : it.name; renderMaps(); });
    row.querySelectorAll('.map-index-link').forEach(a => a.addEventListener('click', (e) => { e.stopPropagation(); openDetailModal({ type: 'map', code: a.dataset.code }); }));
    const box = row.querySelector('.detail-alias-box');
    if (box) bindAliasEditor(box, (v) => simpleAliasAdd(itemAliases, 'itemAliases', it.name, v), (v) => simpleAliasRemove(itemAliases, 'itemAliases', it.name, v), (refocus) => {
      renderMaps();
      if (refocus) { const again = document.querySelector('.map-index-row.open .detail-alias-input'); if (again) again.focus(); }
    });
    container.appendChild(row);
  });
  renderMapPager(filteredIndex.length, renderMaps);
}

// NPC 索引：名稱、類型、所在地圖與座標（點地圖開啟詳細資料）
function renderNpcIndex(container) {
  if (!filteredIndex.length) { container.innerHTML = MAP_EMPTY(I18N.t('map.empty.npcs')); return; }
  const startIdx = (mapCurrentPage - 1) * itemsPerPage;
  filteredIndex.slice(startIdx, startIdx + itemsPerPage).forEach(n => {
    const row = document.createElement('div');
    row.className = 'map-index-row';
    row.innerHTML = `
      <div class="map-index-head">
        ${n.img ? `<img src="${n.img}" class="map-npc-img-sm" onerror="this.style.display='none'" loading="lazy">` : ''}
        <span class="map-index-name">${escapeHtml(n.name)}</span>
        <span class="map-npc-type">${escapeHtml(n.type || '-')}</span>
      </div>
      <div class="map-index-body">${n.places.map(pl => `<span class="map-index-link" data-code="${escapeHtml((pl.mp.code || '').toLowerCase())}">${escapeHtml(pl.mp.name)}</span> <span class="map-npc-meta">${escapeHtml(pl.pos)}</span>`).join('<span class="map-index-sep">｜</span>')}</div>`;
    row.querySelectorAll('.map-index-link').forEach(a => a.addEventListener('click', () => openDetailModal({ type: 'map', code: a.dataset.code })));
    container.appendChild(row);
  });
  renderMapPager(filteredIndex.length, renderMaps);
}

// -------------------------------------------------------------
// 地圖資訊：詳情（頁面與彈窗共用）
// -------------------------------------------------------------
function showMapDetails(mp) {
  document.getElementById('map-grid-container').classList.add('hidden');
  document.getElementById('map-detail-embedded').classList.remove('hidden');
  renderMapDetailInto(document.getElementById('map-detail-body'), mp);
}

function renderMapDetailInto(container, mp) {
  // NPC 依類型分組（v83）
  const npcTypes = [...new Set(mp.npcs.map(n => n.type || I18N.t('map.npc.other')))];
  const npcHtml = mp.npcs.length
    ? npcTypes.map(t => `<div class="map-npc-group-title">${escapeHtml(t)}（${mp.npcs.filter(n => (n.type || I18N.t('map.npc.other')) === t).length}）</div>
      <div class="map-npc-grid">${mp.npcs.filter(n => (n.type || I18N.t('map.npc.other')) === t).map(n => `
        <div class="map-npc-card">
          ${n.img ? `<img src="${n.img}" onerror="this.style.display='none'" loading="lazy">` : ''}
          <div>
            <div class="map-npc-name">${escapeHtml(n.name)}</div>
            <div class="map-npc-meta">${escapeHtml(n.pos)}</div>
          </div>
        </div>`).join('')}</div>`).join('')
    : detailEmptyHtml();

  // 怪物依等級由低到高（v83）；掉落物可點擊 → 掉落物索引
  const monstersHtml = mp.monsters.length
    ? mp.monsters.slice().sort((a, b) => mobLevel(a) - mobLevel(b)).map(mo => {
        const pet = resolvePetRef(mo.ref_id, mo.name);
        const link = pet ? `class="clickable-pet-link map-mob-name" data-id="${pet.id}" title="${I18N.tA('dex.link.tip', { name: escapeHtml(mo.name) })}"` : 'class="map-mob-name"';
        return `
          <div class="map-mob-row">
            ${mo.img ? `<img src="${mo.img}" class="map-mob-img" onerror="this.style.visibility='hidden'" loading="lazy">` : '<div class="map-mob-img"></div>'}
            <div style="flex: 1;">
              <div><span ${link}>${escapeHtml(mo.name)}</span> <span class="map-npc-meta">${escapeHtml(mo.level)}</span>${pet && pet.dropable ? (' <span class="monster-card-drop inline" title="' + I18N.tA('drop.badge.tip') + '' + '">' + I18N.t('drop.badge') + '' + '</span>') : ''}</div>
              <div>${mo.drops.length
                ? mo.drops.map(d => `<span class="detail-pill map-drop-link" data-item="${escapeHtml(d.name)}" title="${itemAliasesOf(d.name).length ? I18N.tA('map.drop.tip.alias', { item: escapeHtml(d.name), alias: escapeHtml(itemAliasesOf(d.name).join('、')) }) : I18N.tA('map.drop.tip', { item: escapeHtml(d.name) })}">${d.img ? `<img src="${d.img}" class="detail-icon" onerror="this.style.display='none'" loading="lazy">` : ''}${escapeHtml(d.name)}</span>`).join('')
                : ('<span class="map-npc-meta">' + I18N.t('map.nodrop') + '' + '</span>')}</div>
            </div>
          </div>`;
      }).join('')
    : detailEmptyHtml();

  container.innerHTML = `
    <div style="display: flex; gap: 20px; flex-wrap: wrap;">
      <div style="background: rgba(0,0,0,0.2); padding: 15px; border-radius: 12px; text-align: center; width: 300px; align-self: flex-start;">
        ${mp.img ? `<img src="${mp.img}" alt="${escapeHtml(mp.name)}" onerror="this.style.display='none'" style="width: 100%; max-height: 280px; object-fit: contain; border-radius: 8px;">` : ''}
        <h3 style="margin-top: 10px; color: #60a5fa;">${escapeHtml(mp.name)}</h3>
        <button class="map-detail-fav ${isMapFav(mp) ? 'on' : ''}" aria-pressed="${isMapFav(mp)}"><i class="bi ${isMapFav(mp) ? 'bi-star-fill' : 'bi-star'}"></i> ${isMapFav(mp) ? I18N.t('map.fav.added') : I18N.t('map.fav.add')}</button>
        ${aliasEditorHtml(mapAliasesOf(mp), I18N.t('map.alias.ph.map'))}
        <p style="font-size: 0.85rem; color: var(--text-muted); margin-top: 4px;">${I18N.t('map.id', { id: mp.id ?? '-' })}</p>
        <p style="font-size: 0.85rem; color: var(--text-muted);">${I18N.t('map.code', { code: escapeHtml(mp.code || '-') })}</p>
      </div>
      <div style="flex: 1; min-width: 280px;">
        ${detailSectionHtml(I18N.t('map.sec.npcs', {count: mp.npcs.length}), npcHtml)}
        ${detailSectionHtml(I18N.t('map.sec.monsters', {count: mp.monsters.length}), monstersHtml)}
      </div>
    </div>
  `;

  // 地圖別名
  const code = (mp.code || '').toLowerCase();
  bindAliasEditor(container.querySelector('.detail-alias-box'), (v) => code ? simpleAliasAdd(mapAliases, 'mapAliases', code, v) : I18N.t('map.err.nocode'), (v) => simpleAliasRemove(mapAliases, 'mapAliases', code, v), (refocus) => {
    renderMapDetailInto(container, mp);
    if (refocus) container.querySelector('.detail-alias-input').focus();
    if (mapView === 'maps') renderMaps();
  });
  // 我的最愛（地圖卡片的星星同一份資料）
  container.querySelector('.map-detail-fav').addEventListener('click', (e) => {
    e.stopPropagation();
    toggleMapFav(mp);
    renderMapDetailInto(container, mp);
    if (mapView === 'maps') applyMapFilters(true);
  });
  // 掉落物 → 掉落物索引
  container.querySelectorAll('.map-drop-link').forEach(el => el.addEventListener('click', (e) => { e.stopPropagation(); gotoDropItem(el.dataset.item); }));

  // 地圖中的怪物 → 以彈窗開啟寵物詳情
  container.querySelectorAll('.clickable-pet-link').forEach(link => {
    link.addEventListener('click', (e) => {
      e.stopPropagation();
      const petId = parseInt(link.dataset.id, 10);
      if (petId) openDetailModal({ type: 'pet', id: petId });
    });
  });
}

// -------------------------------------------------------------
// 詳情彈窗（寵物 / 地圖），含返回上一步
// -------------------------------------------------------------
let detailModalStack = [];

function openDetailModal(entry) {
  const overlay = document.getElementById('detail-modal-overlay');
  if (overlay.classList.contains('hidden')) detailModalStack = [];
  detailModalStack.push(entry);
  overlay.classList.remove('hidden');
  renderDetailModal();
}

function renderDetailModal() {
  const entry = detailModalStack[detailModalStack.length - 1];
  const body = document.getElementById('detail-modal-body');
  const title = document.getElementById('detail-modal-title');

  if (entry.type === 'pet') {
    const m = monstersMap[entry.id];
    title.textContent = m ? m.name : '';
    if (m) renderMonsterDetailInto(body, m, (petId) => openDetailModal({ type: 'pet', id: petId }));
    else body.innerHTML = detailEmptyHtml();
  } else {
    const mp = mapsByCode[entry.code];
    title.textContent = mp ? mp.name : '';
    if (mp) renderMapDetailInto(body, mp);
    else body.innerHTML = detailEmptyHtml();
  }

  body.scrollTop = 0;
  document.getElementById('btn-detail-modal-back').classList.toggle('hidden', detailModalStack.length <= 1);
}

function closeDetailModal() {
  document.getElementById('detail-modal-overlay').classList.add('hidden');
  detailModalStack = [];
}

// -------------------------------------------------------------
// 做寵神器：等級計算
// -------------------------------------------------------------
// 主進度% = floor(100 × 主目前 ÷ 主最高)（目前 ≥ 最高 時直接 100），副進度% 同理
// 加成 = floor((主進度% + 副進度%) ÷ 20)
// 合成等級 = 加成 + floor((主目前 + 副目前) ÷ 2)
// 目前等級不能大於最高等級，四個數都要大於 0 才會計算（否則回傳 0）
function mixProgress(cur, max) {
  return cur >= max ? 100 : Math.floor(100 * cur / max);
}

function mixResultLevel(mainLv, mainMax, subLv, subMax) {
  if (!(mainLv > 0 && mainMax > 0 && subLv > 0 && subMax > 0)) return 0;
  mainLv = Math.min(mainLv, mainMax);
  subLv = Math.min(subLv, subMax);
  const bonus = Math.floor((mixProgress(mainLv, mainMax) + mixProgress(subLv, subMax)) / 20);
  return bonus + Math.floor((mainLv + subLv) / 2);
}

function pmPetRange(name) {
  const m = nameToMonsterMap[(name || '').toLowerCase()];
  return m ? { base: m.level, max: m.max_level, known: true } : { base: 1, max: 26, known: false };
}

// 練等規則（所有寵物適用）：
// - 練等後的等級最高為「練等上限」pmTrainMax（預設 170，可在做寵神器左區設定，存在使用者設定）：
//   需求等級超過上限只能靠主副寵合成剛好得出，不能合成後再升級
// - 需求等級在上限以下：合不出需求等級時，可合成較低等級後再練等
// - 初等 160 以上、沒有合成公式（只能掉落）的紅圈寵物預設以初等計算，需要時可練等到上限
const PM_NO_TRAIN_MIN_BASE = 160;
let pmTrainMax = 170;

// 上限提升藥水：合成結果的初等超過 160，且主副寵初等相差超過 50 時，
// 用在初等較低的寵物上，最高等級由 初等+25 變為 初等+75（進度也以新的最高等級計算）
const PM_POTION_MIN_RESULT_BASE = 160;
const PM_POTION_MIN_BASE_DIFF = 50;
const PM_POTION_BONUS = 50;

// 主副寵的等級範圍（含上限提升藥水）
function pmChildRanges(node) {
  const r = pmPetRange(node.name);
  const rs = node.children.map(c => ({ ...pmPetRange(c.name), potion: false }));
  if (r.known && rs[0].known && rs[1].known && r.base > PM_POTION_MIN_RESULT_BASE
    && Math.abs(rs[0].base - rs[1].base) > PM_POTION_MIN_BASE_DIFF) {
    const low = rs[0].base < rs[1].base ? rs[0] : rs[1];
    low.natMax = low.max; // 原本的最高等級；藥水多出的等級要練等，受練等上限限制
    low.max += PM_POTION_BONUS;
    low.potion = true;
  }
  return rs;
}

// 固定等級：鎖定的等級優先，其次為已完成寵物完成當下的等級，再其次為手動輸入的等級
function pmFixedLevel(tab, node) {
  if (tab.locked[node.path] !== undefined) return tab.locked[node.path];
  if (tab.doneLv && tab.doneLv[node.path] !== undefined) return tab.doneLv[node.path];
  return tab.pinned[node.path];
}

// v85（使用者重新說明）：練等上限是全域設定。等級只有兩種來源：
//   1. 練等（打怪補經驗）：受練等上限限制
//   2. 合成剛好得出：不受練等上限限制（仍不能超過寵物最高等級）
// 最下層寵物（沒有合成）高於初等的等級一律要練等 → 最高為 max(初等, min(最高等級, 練等上限))
const pmLeafCap = (r) => Math.max(r.base, Math.min(r.max, pmTrainMax));

// 合成結果 x 能否作為練等的起點：在初等～最高之間；
// 或合成結果 160 以下（主副寵本身等級太低，合不到此寵物的初等時，仍可合成後練等）
function pmCanTrainFrom(x, r) {
  return x <= r.max && (x >= r.base || x <= PM_NO_TRAIN_MIN_BASE);
}

// 初等 160 以上、沒有合成公式（只能掉落）的紅圈寵物（目標寵物除外）
function pmIsDropOnlyHigh(node) {
  if (node.path === '0') return false;
  const m = nameToMonsterMap[node.name.toLowerCase()];
  return !!(m && m.dropable && m.level >= PM_NO_TRAIN_MIN_BASE && !(m.formula_groups && m.formula_groups.length));
}

// 截斷寵物：做寵清單中沒有子節點、但資料中有合成公式的寵物（被層數上限、手動收合、或依等級展開時停下）。
// 它的等級超過練等上限時，直接採用上層需要的等級（假定：需另外合成到此等級，不標紅，見 pmAssignCompute）
function pmIsTruncated(node) {
  if (node.path === '0' || node.children.length === 2) return false;
  const m = nameToMonsterMap[node.name.toLowerCase()];
  return !!(m && m.formula_groups && m.formula_groups.length);
}

// 公式材料在資料中找不到（官方資料疏失，名稱不做近似比對）：回傳找不到的材料名稱
function pmMissingOf(node) {
  return node.children.filter(c => !nameToMonsterMap[c.name.toLowerCase()]).map(c => c.name);
}

// 使用了資料中找不到材料的公式（展開後的主副寵有找不到的）：這隻寵物的等級由上層假定，下方不推算
function pmBadFormula(node) {
  return node.children.length === 2 && pmMissingOf(node).length > 0;
}

// 等級由上層假定的寵物（截斷寵物或公式有誤）：手動輸入超過練等上限時也不調整
function pmAssumedNode(node) {
  return pmIsTruncated(node) || pmBadFormula(node);
}

// -------------------------------------------------------------
// 練功成本：整棵樹挑總成本最低的等級組合（盡量低等多練、高等用合的，且分散到多隻）
// - 越高等每一級越貴：(等級/100)^3；150 以上再 ×30、160 以上 ×300
// - 同一隻練越多級越貴（每多 20 級，單價多一倍），避免集中練同一隻
// -------------------------------------------------------------
const pmCostSum = [0], pmCostMoment = [0]; // 前綴和（需要時往上補）
function pmTrainCost(from, to) {
  if (to <= from) return 0;
  for (let lv = pmCostSum.length - 1; lv < to; lv++) {
    const w = Math.pow(lv / 100, 3) * (lv >= 160 ? 300 : lv >= 150 ? 30 : 1);
    pmCostSum.push(pmCostSum[lv] + w);
    pmCostMoment.push(pmCostMoment[lv] + w * lv);
  }
  const sum = pmCostSum[to] - pmCostSum[from];
  return sum + (pmCostMoment[to] - pmCostMoment[from] - from * sum) / 20;
}
// 保留某個等級最好的做法：u（假定等級：截斷寵物超過練等上限、只能假定另外合成的等級數總和）少者優先，相同再比成本。
// v86（使用者要求）：截斷寵物盡量以初等計算，不足的由目前展開範圍內能合成的寵物把等級拉上去；
// 真的補不上才假定，且假定的等級越少越好（原本先比成本，假定的等級成本只算練到上限那段，會被推到最高等級）
function pmKeepCheaper(best, lv, c, u) {
  const o = best.get(lv);
  if (!o || u < o.u || (u === o.u && c < o.c - 1e-6)) best.set(lv, { c, u });
}
// 最下層寵物各等級的成本：高於初等的部分要練；超過練等上限的部分只能假定另外合成（計入 u：超出的等級數）
function pmLeafCosts(levels, r) {
  const cap = pmLeafCap(r);
  return new Map(levels.map(lv => [lv, { c: pmTrainCost(r.base, Math.min(lv, cap)), u: Math.max(0, lv - cap) }]));
}

// -------------------------------------------------------------
// 雙向推算（合成是金字塔結構，目標寵物在頂端）
// 1. 由下往上：算出每隻寵物「能做到的等級」
//    - 最下層：初等～最高等級任選（固定等級則只有該等級）
//    - 合成的寵物：主副寵能做到的等級兩兩組合，合成結果落在初等～最高之間的等級（不需練等）；
//      可再練等到練等上限以內（需求超過上限一律不練等）；只能掉落的 160+ 紅圈寵物以初等為主，需要時練等到上限
// 2. 由上往下：從目標等級開始，每一對主副寵只在「能做到的等級」裡挑選剛好合出需求的組合，
//    下方低等寵物（160 以下）可以先練等、合成出較高等級的寵物，再往上合成
// -------------------------------------------------------------

function pmKeyLess(k1, k2) {
  for (let i = 0; i < k1.length; i++) {
    if (k1[i] !== k2[i]) return k1[i] < k2[i];
  }
  return false;
}

// -------------------------------------------------------------
// 同一分支只計算一次（只在單次 pmComputeLevels 內有效，快取掛在 memo 上，呼叫結束就丟掉）
// 分支的「形狀」＝同一隻寵物、下面每層的寵物名稱與是否展開都相同（shape id 以名稱＋子節點 id 內插編號，形狀相同必得相同 id）。
// 下列條件都成立時，推算結果只取決於 (形狀, 等級範圍 r[, 要求等級 want])，可以沿用，並在每個位置複製一份自己的結果：
//   1. 分支內（含自己）沒有手動等級（tab.pinned）或等級鎖定（tab.locked）→ 否則照原本逐位置計算
//   2. 不是根節點（根的 path 為 '0'，只能掉落的判斷以 path 為準）
// 等級範圍 r 由父節點的 pmChildRanges 決定（會受兄弟寵物影響，上限提升藥水），所以 r 也要相同才沿用
// 相同分支沿用時，memo（pmReach 結果）與 out（pmAssign 結果）都會補上子孫的每個位置
// -------------------------------------------------------------
const PM_CACHE = Symbol('pmCache');
function pmCacheOf(memo) {
  return memo[PM_CACHE] || (memo[PM_CACHE] = { ids: new Map(), shape: new WeakMap(), reach: new Map(), assign: new Map() });
}
// 形狀 id 與是否含手動等級（遞迴，每個節點只算一次）
function pmShapeOf(cache, tab, node) {
  let s = cache.shape.get(node);
  if (s) return s;
  const kids = node.children.map(c => pmShapeOf(cache, tab, c));
  const key = `${node.name}|${kids.map(k => k.id).join(',')}`;
  let id = cache.ids.get(key);
  if (id === undefined) { id = cache.ids.size; cache.ids.set(key, id); }
  const own = ['locked', 'pinned', 'doneLv'].some(m => tab[m] && tab[m][node.path] !== undefined);
  s = { id, fixed: own || kids.some(k => k.fixed) };
  cache.shape.set(node, s);
  return s;
}
// 等級範圍的鍵（pmPetRange／pmChildRanges 產生的欄位）
const pmRangeKey = (r) => `${r.base}|${r.max}|${r.known}|${r.natMax}|${r.potion}`;

// 由下往上：回傳 { all: 能做到的等級（排序）, direct: 不需在此練等的等級集合, best: 各等級的最低成本 }
function pmReach(tab, node, r, memo) {
  if (node.path === '0') return pmReachCompute(tab, node, r, memo);
  const cache = pmCacheOf(memo);
  const sh = pmShapeOf(cache, tab, node);
  if (sh.fixed) return pmReachCompute(tab, node, r, memo);
  const key = `${sh.id}#${pmRangeKey(r)}`;
  const list = cache.reach.get(key);
  if (list) {
    for (const [suf, res] of list) memo[node.path + suf] = res;
    return list[0][1];
  }
  const res = pmReachCompute(tab, node, r, memo);
  const rec = [];
  (function walk(n) {
    if (!memo[n.path]) return; // 公式有誤的寵物下方不推算，其子孫沒有結果
    rec.push([n.path.slice(node.path.length), memo[n.path]]);
    n.children.forEach(walk);
  })(node);
  cache.reach.set(key, rec);
  return res;
}

function pmReachCompute(tab, node, r, memo) {
  const fixed = pmFixedLevel(tab, node);
  let res;
  if (pmBadFormula(node)) {
    // 公式材料找不到：本身不往下推算，等級由上層假定（見 pmAssignCompute），所以初等～最高都可以
    const all = [], direct = new Set();
    for (let lv = r.base; lv <= r.max; lv++) { all.push(lv); if (lv <= pmLeafCap(r)) direct.add(lv); }
    res = fixed !== undefined ? { all: [fixed], direct: new Set([fixed]) } : { all, direct };
    res.best = new Map(res.all.map(lv => [lv, { c: 0, u: Math.max(0, lv - pmLeafCap(r)) }]));
  } else if (node.children.length !== 2) {
    const all = [];
    if (fixed !== undefined) all.push(fixed);
    else if (pmIsDropOnlyHigh(node)) {
      for (let lv = r.base; lv <= pmLeafCap(r); lv++) all.push(lv);
      res = { all, direct: new Set([r.base]) }; // 初等以外的等級視為需要練等
    }
    else if (pmIsTruncated(node)) {
      // 截斷寵物：練等到練等上限以內是需要練等的（direct）；超過上限的等級只能由上層假定（不 direct）
      for (let lv = r.base; lv <= r.max; lv++) all.push(lv);
      res = { all, direct: new Set(all.filter(lv => lv <= pmLeafCap(r))) };
    }
    else for (let lv = r.base; lv <= pmLeafCap(r); lv++) all.push(lv); // v85：高於初等要練等，受練等上限限制（含上限藥水）
    res = res || { all, direct: new Set(all) };
    res.best = pmLeafCosts(res.all, r);
  } else {
    const [r0, r1] = pmChildRanges(node);
    const m0 = pmReach(tab, node.children[0], r0, memo);
    const m1 = pmReach(tab, node.children[1], r1, memo);
    const made = new Map(); // 合成結果 → 做出它的最低成本
    for (const a of m0.all) {
      const e0 = m0.best.get(a);
      for (const b of m1.all) {
        const e1 = m1.best.get(b);
        pmKeepCheaper(made, mixResultLevel(a, r0.max, b, r1.max), e0.c + e1.c, e0.u + e1.u);
      }
    }
    const results = new Set(made.keys());
    const direct = new Set([...results].filter(x => x >= r.base && x <= r.max));
    const all = new Set(direct);
    results.forEach(x => {
      if (!pmCanTrainFrom(x, r)) return;
      for (let y = Math.max(x + 1, r.base); y <= Math.min(pmTrainMax, r.max); y++) all.add(y);
    });
    if (fixed !== undefined) {
      res = { all: [fixed], direct: new Set(direct.has(fixed) ? [fixed] : []) };
    } else if (!all.size) {
      // 怎麼合都落在範圍外：取最接近範圍的合成結果（之後標紅）
      const sorted = [...results].sort((x, y) => x - y);
      let pick = sorted[sorted.length - 1] < r.base ? sorted[sorted.length - 1] : sorted[0];
      if (r.known && pick < r.base) pick = r.base; // v84：低於初等在遊戲中無法合成，以初等計算（仍會標紅）
      res = { all: [pick], direct: new Set([pick]), fallback: true }; // fallback：其實合不出（v85：輸入檢查不當成合成剛好）
    } else {
      res = { all: [...all].sort((x, y) => x - y), direct };
    }
    // 每個能做到的等級的最低成本：剛好合出，或合成較低等級後練等（根不練）
    const best = new Map();
    made.forEach((e, x) => {
      if (x >= r.base && x <= r.max) pmKeepCheaper(best, x, e.c, e.u);
      if (node.path === '0' || !pmCanTrainFrom(x, r)) return;
      for (let y = Math.max(x + 1, r.base); y <= Math.min(pmTrainMax, r.max); y++) pmKeepCheaper(best, y, e.c + pmTrainCost(x, y), e.u);
    });
    res.all.forEach(y => {
      if (best.has(y)) return;
      // 固定等級或合不出：用最接近的合成結果估成本（是否標紅由 pmAssignCompute／pmVerify 決定）
      let near = null, gap = Infinity;
      made.forEach((e, x) => { const d = Math.abs(x - y); if (d < gap || (d === gap && e.c < near.c)) { near = e; gap = d; } });
      best.set(y, near);
    });
    res.best = best;
  }
  memo[node.path] = res;
  return res;
}

// 由上往下：此寵物需要 want 等，選出主副寵等級並往下推算（相同分支沿用，見 pmReach 上方說明）
function pmAssign(tab, node, want, r, memo, out, isRoot) {
  if (isRoot || node.path === '0') return pmAssignCompute(tab, node, want, r, memo, out, isRoot);
  const cache = pmCacheOf(memo);
  const sh = pmShapeOf(cache, tab, node);
  if (sh.fixed) return pmAssignCompute(tab, node, want, r, memo, out, isRoot);
  const key = `${sh.id}#${want}#${pmRangeKey(r)}`;
  const list = cache.assign.get(key);
  if (list) {
    // 每個位置複製一份自己的結果（range 也複製，避免位置之間共用物件）
    for (const [suf, e] of list) out[node.path + suf] = { ...e, range: { ...e.range } };
    return;
  }
  pmAssignCompute(tab, node, want, r, memo, out, isRoot);
  // 在 pmVerify 寫入之前記下快照（之後 pmVerify 會就地改 out 的欄位）
  const rec = [];
  // 後序（與 pmAssignCompute 寫入 out 的順序相同：先子孫、後自己），沿用時 out 的鍵順序也一樣
  (function walk(n) {
    const e = out[n.path];
    if (!e) return; // 公式有誤的寵物下方不推算（見 pmAssignCompute），其子孫沒有結果
    n.children.forEach(walk);
    rec.push([n.path.slice(node.path.length), { ...e, range: { ...e.range } }]);
  })(node);
  cache.assign.set(key, rec);
}

function pmAssignCompute(tab, node, want, r, memo, out, isRoot) {
  const fixed = pmFixedLevel(tab, node);
  const level = fixed !== undefined ? fixed : want;
  const flags = { pinned: tab.pinned[node.path] !== undefined, locked: tab.locked[node.path] !== undefined, potion: !!r.potion };

  if (pmBadFormula(node)) {
    // 公式材料找不到：這隻的等級採用上層需要的等級（假定）；下方的主副寵不推算，只列出（找不到的標示「資料中找不到」）
    out[node.path] = { level, want, range: r, ...flags, assumed: true, badFormula: pmMissingOf(node), warn: level > r.max || level < r.base };
    // 整個分支（含子寵下面展開的各層）都要有一筆，公式清單、畫面、匯出才讀得到
    node.children.forEach(function mark(c) {
      const cr = pmPetRange(c.name);
      out[c.path] = { level: cr.base, want: cr.base, range: cr, real: cr.base, pinned: tab.pinned[c.path] !== undefined, locked: tab.locked[c.path] !== undefined,
        potion: false, notComputed: true, missing: !cr.known, warn: false };
      c.children.forEach(mark);
    });
    return;
  }

  if (node.children.length !== 2) {
    const dropTrain = pmIsDropOnlyHigh(node) && level > r.base; // 只能掉落的 160+ 紅圈寵物需從初等練等
    // 截斷寵物：需要的等級超過練等上限 → 直接採用上層需要的等級（假定，在初等～最高之間），不標紅
    const assumed = pmIsTruncated(node) && level > pmTrainMax && level >= r.base && level <= r.max;
    const overTrain = !assumed && r.known && level > r.base && level > pmTrainMax; // v85：最下層高於初等＝練等，超過練等上限
    out[node.path] = { level, want, range: r, ...flags, dropTrain, overTrain, warn: !r.known || level > r.max || level < r.base || overTrain, ...(assumed ? { assumed: true } : {}) };
    return;
  }

  const [c0, c1] = node.children;
  const [r0, r1] = pmChildRanges(node);
  const m0 = memo[c0.path], m1 = memo[c1.path];
  // 可接受的合成結果：剛好等於需求；需求在練等上限以下時也可合成較低等級後練等
  const canTrain = !isRoot && level <= pmTrainMax;
  let best = null;
  for (const a of m0.all) {
    for (const b of m1.all) {
      const x = mixResultLevel(a, r0.max, b, r1.max);
      const ok = x === level || (canTrain && x < level && pmCanTrainFrom(x, r));
      const miss = ok ? 0 : Math.abs(x - level) + (x < level ? 0.5 : 0); // 合不出時取最接近（偏好略高）
      const e0 = m0.best.get(a), e1 = m1.best.get(b);
      const cost = e0.c + e1.c + (canTrain && x < level && pmCanTrainFrom(x, r) ? pmTrainCost(x, level) : 0);
      // v86：假定等級（e.u）比成本優先，見 pmKeepCheaper
      const key = [miss, e0.u + e1.u, Math.round(cost * 1e4), Math.abs(a - b), -a];
      if (!best || pmKeyLess(key, best.key)) best = { key, a, b, x };
    }
  }
  const { a, b, x } = best;
  pmAssign(tab, c0, a, r0, memo, out, false);
  pmAssign(tab, c1, b, r1, memo, out, false);
  const levelUp = canTrain && x < level && pmCanTrainFrom(x, r);
  out[node.path] = {
    level, want, actual: x, levelUp, range: r, ...flags,
    warn: !r.known || (x !== level && !levelUp) || level > r.max || (!isRoot && level < r.base)
  };
}

// memo 可由呼叫端傳入共用（推薦等級：同一組手動等級／鎖定下只改目標等級多次試算，分支結果可重用）
function pmComputeLevels(tab, memo = {}) {
  const out = {};
  if (!tab || !tab.tree) return out;
  const r = pmPetRange(tab.tree.name);
  const target = tab.target == null ? r.base : tab.tree.children.length === 2 ? tab.target : Math.max(tab.target, r.base); // 預設目標等級為初等，且不得低於初等
  pmReach(tab, tab.tree, r, memo);
  pmAssign(tab, tab.tree, target, r, memo, out, true);
  pmVerify(tab.tree, out, true);
  return out;
}

// 第二次推算（由下往上驗證）：第一次由上往下是「用結果推算過程」，
// 這裡反過來「用過程驗證結果」——從最下層開始，以主副寵實際做得到的等級套公式算出合成結果，
// 一路往上。某隻寵物實際做不到指定等級（例如手動值超出主副寵能合出的範圍）時，
// 上層改用實際做得到的等級計算，不符的地方標紅。
// real：實際做得到的等級（合成結果相符、或可合成後練等時＝指定等級；否則＝實際合成結果）
function pmVerify(node, out, isRoot) {
  const v = out[node.path];
  if (v.badFormula) { v.real = v.level; return v.real; } // 公式有誤：等級由上層假定，下方不再驗證
  if (node.children.length !== 2) {
    v.real = v.level;
    return v.real;
  }
  const [c0, c1] = node.children;
  const [r0, r1] = pmChildRanges(node);
  const a = pmVerify(c0, out, false), b = pmVerify(c1, out, false);
  const r = v.range;
  const x = mixResultLevel(a, r0.max, b, r1.max);
  const levelUp = !isRoot && v.level <= pmTrainMax && x < v.level && pmCanTrainFrom(x, r);
  // v84（使用者更正）：合成結果低於初等在遊戲中無法合成 → 顯示與往上計算都以初等為準，仍標紅並註明原本的結果
  const belowBase = !isRoot && r.known && x < r.base && !levelUp;
  v.belowBase = belowBase;
  v.rawActual = x;
  v.actual = belowBase ? r.base : x;
  v.levelUp = levelUp;
  v.real = x === v.level || levelUp ? v.level : v.actual;
  v.childShort = out[c0.path].real !== out[c0.path].level || out[c1.path].real !== out[c1.path].level; // 主副寵實際等級不足／超出
  v.warn = !r.known || (x !== v.level && !levelUp) || v.level > r.max || (!isRoot && v.level < r.base); // 用原本的合成結果判斷：低於初等一樣標紅
  return v.real;
}

// 等級鎖定：鎖定一隻寵物＝鎖住它和下方整個分支當下的等級（tab.locked 記每隻的等級，tab.lockRoots 記起點），
// 之後改目標、改其他等級或刷新，這段分支的推算都不會變動
function pmLockedAncestor(tab, path) {
  return Object.keys(tab.lockRoots || {}).find(p => path.startsWith(p + '-')) || null;
}

function pmToggleLevelLock(tab, path) {
  tab.lockRoots = tab.lockRoots || {};
  const node = pmFindNode(tab.tree, path);
  if (!node || pmLockedAncestor(tab, path)) return; // 位在上層鎖定的分支內：要到上層解除
  const branch = pmAllNodes(node).map(n => n.path);
  if (tab.lockRoots[path]) {
    delete tab.lockRoots[path];
    branch.forEach(p => { delete tab.locked[p]; });
  } else if (tab.locked[path] !== undefined) {
    delete tab.locked[path]; // 舊存檔的單一鎖定
  } else {
    branch.forEach(p => {
      if (petMakerLevels[p]) tab.locked[p] = petMakerLevels[p].level;
      delete tab.pinned[p];
      delete tab.lockRoots[p]; // 下方原本的鎖定併入這個分支
    });
    tab.lockRoots[path] = true;
  }
}

// 目標等級變動：下方全部跟著重新推算（清除手動值；鎖定的等級保留）
function pmSetTarget(tab, value) {
  tab.target = value;
  tab.pinned = {};
  if (tab.doneLv) delete tab.doneLv['0'];
}

// 中間層等級變動：其下方依新等級重新推算（清除下方手動值；鎖定的等級保留），同層或以下的寵物補償
function pmSetPin(tab, path, value) {
  Object.keys(tab.pinned).forEach(p => { if (p.startsWith(path + '-')) delete tab.pinned[p]; });
  tab.pinned[path] = value;
  if (tab.doneLv) delete tab.doneLv[path];
}

// -------------------------------------------------------------
// 做寵神器：頁籤、導入、保存
// -------------------------------------------------------------
let petMakerTabs = []; // { id, title, tree, target, pinned, locked, qty, doneCount }
let petMakerActiveId = null;
let petMakerTabCounter = 1;
let petMakerLevels = {};

function pmActiveTab() {
  return petMakerTabs.find(t => t.id === petMakerActiveId) || null;
}

// 合成樹頁籤 → 做寵清單（只保留展開的節點）
function buildPetMakerTreeFromTab(tab) {
  const data = synthTreeData(tab);
  if (!data) return null;
  const toPlain = (n) => ({
    path: n.nodePath,
    name: n.petName,
    w: n.weight,
    children: (n.isExpanded && n.children.length === 2) ? n.children.map(toPlain) : []
  });
  return toPlain(data);
}

// -------------------------------------------------------------
// 合成樹 ↔ 做寵神器 資料綁定
// 每個有目標寵物的合成樹頁籤對應一個做寵神器頁籤（pm.synthId）：建立、關閉、改名兩邊同步。
// 合成樹結構改變（切換公式、層數、收合／展開）時重建做寵清單，未變動位置的設定保留。
// -------------------------------------------------------------
function pmTabOfSynth(synthId) {
  return petMakerTabs.find(p => p.synthId === synthId) || null;
}

function synthTabOfPm(pm) {
  return synthesisTabs.find(t => t.id === pm.synthId) || null;
}

// -------------------------------------------------------------
// 子合成樹群組（S2）：把子樹的做寵清單接到上層錨點下面，成為一棵「群組樹」做推算。
// 接上後，錨點就是一般的合成節點：能做到的等級由子樹由下往上算出、子樹目標＝上層分配給錨點的等級、
// 驗證結果回饋給上層、上層勾選涵蓋子樹，全部沿用原本的規則。沒有有效子樹時不建群組（直接用原頁籤）。
// 相同分支快取（pmShapeOf）：簽章＝寵物名稱＋子節點簽章，接了子樹的錨點有子節點、接的子樹不同簽章就不同。
// 狀態歸屬：錨點本身（等級、鎖定、勾選、性別）存上層頁籤；錨點的合成公式（數量、完成數量）與下方存子樹頁籤。
// -------------------------------------------------------------
const PM_STATE_MAPS = ['pinned', 'locked', 'lockRoots', 'checked', 'qty', 'doneCount', 'gender', 'doneLv'];
const PM_FORMULA_MAPS = ['qty', 'doneCount']; // 以結果寵物路徑為鍵：錨點的公式屬於子樹

function synthRootOf(synthTab) {
  let t = synthTab;
  while (t.parentId && synthTabById(t.parentId)) t = synthTabById(t.parentId);
  return t;
}

function pmNodeBySegs(tree, path) {
  let n = tree;
  for (const seg of path.split('-').slice(1)) {
    n = n && n.children[Number(seg)];
  }
  return n || null;
}

const pmJoinPath = (prefix, local) => prefix + local.slice(1);
const pmRelocate = (n, prefix) => ({ path: pmJoinPath(prefix, n.path), name: n.name, w: n.w, children: n.children.map(c => pmRelocate(c, prefix)) });

// 群組成員（上層在前）：{ pm, prefix（在群組樹中的路徑）}；失效的子樹（含其子孫）不列入
function pmGroupMembers(rootPm) {
  return withSynthCache(() => pmGroupMembersNow(rootPm));
}
function pmGroupMembersNow(rootPm) {
  const members = [{ pm: rootPm, prefix: '0' }];
  const rootSynth = synthTabOfPm(rootPm);
  if (!rootSynth) return members;
  (function walk(synth, pm, prefix) {
    synthChildrenOf(synth.id).forEach(sub => {
      const subPm = pmTabOfSynth(sub.id);
      if (!subPm || !synthContext(sub).valid) return;
      const anchor = pmNodeBySegs(pm.tree, sub.anchorPath);
      if (!anchor || anchor.children.length || anchor.name !== subPm.tree.name) return;
      const subPrefix = pmJoinPath(prefix, sub.anchorPath);
      members.push({ pm: subPm, prefix: subPrefix });
      walk(sub, subPm, subPrefix);
    });
  })(rootSynth, rootPm, '0');
  return members;
}

// 群組路徑 key 屬於哪個成員
const pmOwnerCache = new WeakMap(); // members → Map(子樹位置 → 成員編號)
function pmOwnerIndex(members, map, key) {
  let at = pmOwnerCache.get(members);
  if (!at) { at = new Map(members.map((m, i) => [m.prefix, i]).slice(1)); pmOwnerCache.set(members, at); }
  if (PM_FORMULA_MAPS.includes(map) && at.has(key)) return at.get(key);
  for (let k = key.lastIndexOf('-'); k > 0; k = key.lastIndexOf('-', k - 1)) {
    const i = at.get(key.slice(0, k));
    if (i !== undefined) return i;
  }
  return 0;
}

// 群組推算用的物件（格式與做寵頁籤相同）；沒有子樹時回傳原頁籤本身
function pmGroupCalc(rootPm) {
  const members = pmGroupMembers(rootPm);
  if (members.length === 1) return rootPm;
  const tree = pmRelocate(members[0].pm.tree, '0');
  members.slice(1).forEach(m => {
    pmNodeBySegs(tree, m.prefix).children = m.pm.tree.children.map(c => pmRelocate(c, m.prefix));
  });
  const calc = { id: rootPm.id, synthId: rootPm.synthId, title: rootPm.title, tree, target: rootPm.target, members };
  PM_STATE_MAPS.forEach(map => {
    const merged = {};
    members.forEach((m, i) => {
      Object.entries(m.pm[map] || {}).forEach(([k, v]) => {
        if (k.includes('|')) { if (!i) merged[k] = v; return; } // 舊版合併公式的鍵
        const key = pmJoinPath(m.prefix, k);
        if (pmOwnerIndex(members, map, key) === i) merged[key] = v;
      });
    });
    calc[map] = merged;
  });
  return calc;
}

// 把群組推算物件上的改動寫回各成員頁籤（沒有子樹時物件就是原頁籤，不用做事）
function pmCommit(calc) {
  if (!calc || !calc.members) return;
  const members = calc.members;
  members[0].pm.target = calc.target;
  PM_STATE_MAPS.forEach(map => {
    const buckets = members.map(() => ({}));
    Object.entries(calc[map] || {}).forEach(([k, v]) => {
      if (k.includes('|')) { buckets[0][k] = v; return; }
      const i = pmOwnerIndex(members, map, k);
      buckets[i]['0' + k.slice(members[i].prefix.length)] = v;
    });
    members.forEach((m, i) => { m.pm[map] = buckets[i]; });
  });
}

// 某個做寵頁籤的顯示資料：calc＝推算與修改用（整個群組）；show＝要列出的範圍（路徑為群組路徑）：主樹＝含所有已展開的子樹；子樹＝只有那棵子樹
// prefix＝這個頁籤在群組樹中的位置（'0'＝主樹）；detached＝子樹失效（不接在群組上）
function pmViewOf(pm) {
  const synth = synthTabOfPm(pm);
  const rootSynth = synth ? synthRootOf(synth) : null;
  const rootPm = rootSynth ? pmTabOfSynth(rootSynth.id) : null;
  const calc = pmGroupCalc(rootPm || pm);
  if (!calc.members) {
    return { pm, calc: pm, show: pm, prefix: '0', isSub: pm !== (rootPm || pm), detached: pm !== (rootPm || pm) };
  }
  const member = calc.members.find(m => m.pm === pm);
  if (!member) return { pm, calc: pm, show: pm, prefix: '0', isSub: true, detached: true };
  const isSub = member !== calc.members[0];
  const show = isSub ? Object.create(calc) : calc;
  if (isSub) show.tree = pmNodeBySegs(calc.tree, member.prefix);
  return { pm, calc, show, prefix: member.prefix, isSub, detached: false };
}

// 匯出用（PDF、CSV 每棵各一段）：群組中某個成員自己的部分：狀態沿用群組，樹在下一層子樹的錨點截斷
function pmShowOf(calc, member) {
  const anchors = new Set(calc.members.filter(m => m !== member).map(m => m.prefix));
  const prune = (n) => ({ path: n.path, name: n.name, w: n.w, children: n.path !== member.prefix && anchors.has(n.path) ? [] : n.children.map(prune) });
  const show = Object.create(calc);
  show.tree = prune(pmNodeBySegs(calc.tree, member.prefix));
  return show;
}

// 做寵頁籤要統計的範圍：主樹＝整個群組；子樹＝那棵子樹與它的子孫。calc＝推算與勾選狀態、tree＝統計的樹
function pmScopeOf(pm) {
  const view = pmViewOf(pm);
  return { view, calc: view.calc, tree: view.isSub && !view.detached ? pmNodeBySegs(view.calc.tree, view.prefix) : view.calc.tree };
}

let pmViewCached = null; // 目前顯示中頁籤的 pmViewOf（重畫、合成樹同步時重建）
function pmActiveView() {
  const pm = pmActiveTab();
  if (!pm) return null;
  if (!pmViewCached || pmViewCached.pm !== pm) pmViewCached = pmViewOf(pm);
  return pmViewCached;
}
const pmActiveCalc = () => { const v = pmActiveView(); return v ? v.calc : null; };

function pmTreesEqual(a, b) {
  return a.path === b.path && a.name === b.name && (a.w || 1) === (b.w || 1) && a.children.length === b.children.length
    && a.children.every((c, i) => pmTreesEqual(c, b.children[i]));
}

// 目標數量：要做幾隻目標寵物（存在主樹的合成樹頁籤 targetQty）。每個位置需要的隻數 w 一起乘，
// 等級推算不變。已完成的隻數保留（例如做好 1 隻後改成 10 隻＝還差 9 隻）
const TARGET_QTY_MAX = 999;
const pmRootQty = (root) => (root.w || 1) / (petEnhance(root.name) || { mult: 1 }).mult; // 強化倍數不算
function pmSetTargetQty(rootSynth, value) {
  const qty = Math.max(1, Math.min(TARGET_QTY_MAX, Math.round(value) || 1)), old = rootSynth.targetQty || 1;
  if (qty === old) return false;
  [rootSynth, ...synthDescendantsOf(rootSynth.id)].map(t => pmTabOfSynth(t.id)).filter(pm => pm && pm.tree).forEach(pm => pmAllNodes(pm.tree).forEach(n => {
    const p = n.path, w = n.w || 1, next = Math.round(w / old * qty);
    if (pm.checked && pm.checked[p] !== undefined) { const c = pmCheckCount(pm, n); pm.checked[p] = c >= next ? true : c; } // true＝全部勾完：先換成實際隻數
    if (pm.qty[p] !== undefined) { // 手動改過的公式數量：做完的照實際隻數記；沒做完的照比例
      if ((pm.doneCount[p] || 0) >= pm.qty[p]) { delete pm.qty[p]; pm.doneCount[p] = w; }
      else pm.qty[p] = Math.max(1, Math.round(pm.qty[p] / old * qty));
    }
    if (pm.doneCount[p]) pm.doneCount[p] = Math.min(pm.doneCount[p], pm.qty[p] ?? next);
  }));
  rootSynth.targetQty = qty;
  if (typeof track !== 'undefined') track.history.length = 0; // 追蹤的復原記錄是照舊數量記的
  syncPetMakerFromSynthesis(rootSynth);
  return true;
}

// 把舊的做寵設定（state，含 state.tree）套到新的做寵清單 newTree：
// 從目標往下名稱都相同的位置才保留等級、鎖定、性別、勾選；公式（主副寵也相同）才保留完成數量與數量
function pmFilterState(state, newTree) {
  const oldByPath = {};
  pmAllNodes(state.tree).forEach(n => { oldByPath[n.path] = n; });
  const same = new Set(), sameFormula = new Set();
  (function walk(n) {
    const o = oldByPath[n.path];
    if (!o || o.name !== n.name) return; // 這個位置換了寵物，下面也都不同
    same.add(n.path);
    if (n.children.length === 2 && o.children.length === 2 && n.children.every((c, i) => c.name === o.children[i].name)) sameFormula.add(n.path);
    n.children.forEach(walk);
  })(newTree);
  // 值也一併檢查（匯入的檔案可能被改過）：等級、數量只收整數，勾選只收 true 或正整數，性別只收 M／F
  const pick = (map, set, valid, keepLegacy) => Object.fromEntries(Object.entries(map || {})
    .filter(([p, v]) => valid(v) && (set.has(p) || (keepLegacy && p.includes('|'))))); // 舊版合併公式的鍵（名稱|等級…）留給 pmMigrateMergedKeys 轉換
  const isInt = (v) => Number.isInteger(v) && v >= 0;
  return {
    target: same.has(newTree.path) && isInt(state.target) ? state.target : null,
    pinned: pick(state.pinned, same, isInt),
    locked: pick(state.locked, same, isInt),
    lockRoots: pick(state.lockRoots, same, v => v === true), // 鎖定分支的起點（舊存檔沒有：每個鎖定的等級各自獨立）
    checked: pick(state.checked, same, v => v === true || (Number.isInteger(v) && v > 0)), // true＝勾完；整數＝×N 寵物已勾的隻數
    gender: { ...pmDefaultGenders(newTree), ...pick(state.gender, same, v => v === 'M' || v === 'F') },
    qty: pick(state.qty, sameFormula, isInt, true),
    doneCount: pick(state.doneCount, sameFormula, isInt, true),
    doneLv: pick(state.doneLv, same, isInt)
  };
}

function pmApplyState(pm, state) {
  Object.assign(pm, pmFilterState(state, pm.tree));
}

function pmRefreshIfVisible() {
  if (document.getElementById('view-pet-maker').classList.contains('active')) renderPetMaker();
}

function removePetMakerTab(pm) {
  const idx = petMakerTabs.indexOf(pm);
  if (idx < 0) return;
  pmViewCached = null;
  petMakerTabs.splice(idx, 1);
  if (petMakerActiveId === pm.id) {
    const next = petMakerTabs[Math.min(idx, petMakerTabs.length - 1)];
    petMakerActiveId = next ? next.id : null;
  }
  pmRefreshIfVisible();
}

// 依合成樹頁籤建立／更新綁定的做寵神器頁籤。子合成樹群組要一起同步（上層改變會影響子樹是否有效），
// 先子孫、後上層：新建的子樹頁籤才能接收上層原本在那個分支的勾選與等級。回傳指定頁籤的做寵頁籤
function syncPetMakerFromSynthesis(synthTab) {
  pmViewCached = null;
  const root = synthRootOf(synthTab);
  if (!synthChildrenOf(root.id).length) return pmSyncOne(synthTab);
  const had = !!pmTabOfSynth(synthTab.id);
  [root, ...synthDescendantsOf(root.id)].reverse().forEach(pmSyncOne);
  pmViewCached = null;
  const pm = pmTabOfSynth(synthTab.id);
  if (pm && !had) petMakerActiveId = pm.id;
  return pm;
}

// 新建的子樹頁籤：接收上層做寵頁籤在錨點分支原有的設定（拆分時勾選、手動等級不遺失）
function pmSeedFromParent(pm, synthTab) {
  const parent = pmTabOfSynth(synthTab.parentId);
  const anchor = parent && pmNodeBySegs(parent.tree, synthTab.anchorPath);
  if (!anchor || !anchor.children.length) return;
  const at = synthTab.anchorPath;
  const local = (p) => '0' + p.slice(at.length);
  const reloc = (n) => ({ path: local(n.path), name: n.name, w: n.w, children: n.children.map(reloc) });
  const state = { tree: reloc(anchor), target: null };
  PM_STATE_MAPS.forEach(map => {
    state[map] = Object.fromEntries(Object.entries(parent[map] || {})
      .filter(([k]) => k.startsWith(at + '-') || (k === at && PM_FORMULA_MAPS.includes(map)))
      .map(([k, v]) => [local(k), v]));
  });
  pmApplyState(pm, state);
}

// 單一頁籤；沒有目標寵物時移除，子樹失效時保留原本的做寵設定
function pmSyncOne(synthTab) {
  let pm = pmTabOfSynth(synthTab.id);
  if (!synthTab.rootPetName) {
    if (pm) removePetMakerTab(pm);
    return null;
  }
  const tree = buildPetMakerTreeFromTab(synthTab);
  if (!tree) {
    if (pm) pmRefreshIfVisible();
    return pm;
  }
  if (!pm) {
    pm = { id: `pm-${petMakerTabCounter++}`, synthId: synthTab.id, title: synthTab.title, tree, target: null,
      pinned: {}, locked: {}, lockRoots: {}, qty: {}, doneCount: {}, gender: pmDefaultGenders(tree), checked: {}, doneLv: {} };
    if (synthTab.parentId) pmSeedFromParent(pm, synthTab);
    petMakerTabs.push(pm);
    petMakerActiveId = pm.id;
  } else if (!pmTreesEqual(pm.tree, tree)) {
    const state = { ...pm };
    pm.tree = tree;
    pmApplyState(pm, state);
  } else if (pm.title === synthTab.title) {
    return pm; // 沒有變動
  }
  pm.title = synthTab.title;
  pmRefreshIfVisible();
  return pm;
}

// -------------------------------------------------------------
// 匯出檔案內嵌的還原資料（JSON 本身、CSV 最後一行、PDF 內的資料物件）
// -------------------------------------------------------------
function buildTreeFileData(tabs) {
  return {
    type: 'mixtree-tree',
    version: 2,
    tabs: tabs.map(t => {
      const data = {
        title: t.title,
        rootPetName: t.rootPetName,
        maxDepth: t.maxDepth,
        expandMode: t.expandMode === 'level' ? 'level' : 'depth',
        minLevel: t.minLevel || 100,
        lockedNodes: t.lockedNodes || {},
        formulaSelections: t.formulaSelections || {},
        routeFavorites: t.routeFavorites || {},
        nodeOverrides: t.nodeOverrides || {},
        collapsedNodes: t.collapsedNodes || {}
      };
      if (!t.parentId && t.targetQty > 1) data.targetQty = t.targetQty; // 目標數量（1 隻不寫，和舊存檔相同）
      // 子樹清單（這棵樹自己的，清單不是空的才寫入）
      if (t.subList && t.subList.length) data.subList = t.subList.map(e => ({ path: e.path, name: e.name }));
      // 便利貼（notes.js；有才寫入）
      if (t.notes && t.notes.length && typeof treeNotesData === 'function') data.notes = treeNotesData(t);
      // 子合成樹：上層頁籤在同一批資料中的位置（順序）與錨點路徑；主樹沒有這兩個欄位
      if (t.parentId) {
        const pi = tabs.findIndex(p => p.id === t.parentId);
        if (pi >= 0) { data.parentIndex = pi; data.anchorPath = t.anchorPath; }
      }
      return data;
    })
  };
}

function buildPetMakerFileData(tabs) {
  return {
    type: 'mixtree-petmaker-state',
    version: 1,
    tabs: tabs.map(t => ({
      title: t.title, tree: t.tree, target: t.target, pinned: t.pinned,
      locked: t.locked, lockRoots: t.lockRoots || {}, qty: t.qty, doneCount: t.doneCount, gender: t.gender, checked: t.checked, doneLv: t.doneLv || {}
    }))
  };
}

// 匯出檔內嵌的還原資料：合成樹與做寵神器兩部分（兩邊顯示的資訊不同，分開存）
// 做寵神器部分與合成樹頁籤依順序一一對應（沒有綁定時為 null）；看得到的 PDF／Excel 內容不變
function buildBundleFileData(synthTabs) {
  return {
    type: 'mixtree-bundle',
    version: 1,
    synthesis: buildTreeFileData(synthTabs),
    petmaker: {
      type: 'mixtree-petmaker-state',
      version: 1,
      tabs: synthTabs.map(t => { const pm = pmTabOfSynth(t.id); return pm ? buildPetMakerFileData([pm]).tabs[0] : null; })
    }
  };
}

// 匯入（合成樹、做寵神器兩邊的匯入鍵共用）：任何格式匯入後兩邊都會有資料
// - 新版（mixtree-bundle）：還原合成樹，再把做寵神器設定套到綁定的頁籤
// - 舊版合成樹（mixtree-tree）：還原合成樹，做寵神器自動產生
// - 舊版做寵神器（mixtree-petmaker-state / mixtree-petmaker）：由做寵清單建立合成樹，再套用做寵設定
function importMixTreeData(data) {
  expandControlsTabId = null; // 匯入可能沿用目前頁籤：工具列重新同步展開方式
  let restored = []; // [{ synth, pmState }]
  if (data.type === 'mixtree-bundle' && data.synthesis && Array.isArray(data.synthesis.tabs)) {
    const pmStates = (data.petmaker && data.petmaker.tabs) || [];
    restored = restoreSynthesisTabs(data.synthesis.tabs).map((synth, i) => ({ synth, pmState: pmStates[i] }));
  } else if (data.type === 'mixtree-tree' && Array.isArray(data.tabs)) {
    restored = restoreSynthesisTabs(data.tabs).map(synth => ({ synth, pmState: null }));
  } else if (data.type === 'mixtree-petmaker-state' && Array.isArray(data.tabs)) {
    const valid = data.tabs.filter(st => st && isValidPetMakerTree(st.tree));
    if (!valid.length) throw new Error(I18N.t('file.001'));
    restored = valid.map(st => ({ synth: importTreeToSynthesisTab(st.tree, st.title), pmState: st }));
  } else if (data.type === 'mixtree-petmaker' && isValidPetMakerTree(data.tree)) {
    restored = [{ synth: importTreeToSynthesisTab(data.tree, data.title), pmState: null }];
  } else {
    throw new Error(I18N.t('file.002'));
  }
  restored.forEach(({ synth, pmState }) => {
    if (!synth) return;
    const pm = syncPetMakerFromSynthesis(synth);
    if (pm && pmState && isValidPetMakerTree(pmState.tree)) {
      pmApplyState(pm, { gender: pmDefaultGenders(pmState.tree), ...pmState }); // 舊檔沒有性別時套用預設
      if (typeof pmState.title === 'string' && pmState.title) { pm.title = pmState.title; synth.title = pmState.title; }
    }
  });
  const firstPm = restored.map(r => r.synth && pmTabOfSynth(r.synth.id)).find(Boolean);
  if (firstPm) petMakerActiveId = firstPm.id;
  treeCenterTab = activeTabId; // 匯入後的視角：畫完這棵樹就置中並縮到完整可見
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
}

function decodeBase64Utf8(b64) {
  return new TextDecoder('utf-8').decode(Uint8Array.from(atob(b64), c => c.charCodeAt(0)));
}

// 讀取攻略站匯出的檔案並取出還原資料
function readMixTreeFileData(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error(I18N.t('open.err.read')));
    reader.onload = () => {
      try {
        const bytes = new Uint8Array(reader.result);
        const name = file.name.toLowerCase();
        if (name.endsWith('.pdf')) {
          const raw = new TextDecoder('latin1').decode(bytes);
          const m = /\/MixTreeData \(([A-Za-z0-9+/=]+)\)/.exec(raw);
          if (!m) throw new Error(I18N.t('open.err.pdfnodata'));
          resolve(JSON.parse(decodeBase64Utf8(m[1])));
        } else {
          const text = new TextDecoder('utf-8').decode(bytes).replace(/^\uFEFF/, '');
          if (name.endsWith('.json')) { const j = JSON.parse(text); if (!j || j.type !== 'mixtree-bundle') throw new Error(I18N.t('open.err.notbundle')); resolve(j); return; }
          if (!name.endsWith('.csv')) throw new Error(I18N.t('open.err.type'));
          const m = /^MIXTREE_DATA,([A-Za-z0-9+/=]+)\s*$/m.exec(text);
          if (!m) throw new Error(I18N.t('file.003'));
          resolve(JSON.parse(decodeBase64Utf8(m[1])));
        }
      } catch (e) {
        reject(e instanceof SyntaxError ? new Error(I18N.t('open.err.format')) : e);
      }
    };
    reader.readAsArrayBuffer(file);
  });
}

// 匯入的子樹清單：只收格式正確的路徑與存在的寵物，去除重複，最多 SUB_LIST_MAX 筆
function filterSubList(list) {
  const seen = new Set(), out = [];
  (Array.isArray(list) ? list : []).forEach(e => {
    if (out.length >= SUB_LIST_MAX || !e || typeof e.path !== 'string' || typeof e.name !== 'string') return;
    if (e.path.length > 400 || !SUB_PATH_RE.test(e.path) || !Object.prototype.hasOwnProperty.call(nameToMonsterMap, e.name.toLowerCase())) return;
    const key = e.path + '|' + e.name;
    if (!seen.has(key)) { seen.add(key); out.push({ path: e.path, name: e.name }); }
  });
  return out;
}

// 還原合成樹頁籤（第一個可沿用目前的空白頁籤）
// 回傳與 states 依序對應的頁籤（找不到寵物的為 null）
function restoreSynthesisTabs(states) {
  const isValid = (st) => st && typeof st.rootPetName === 'string' && nameToMonsterMap[st.rootPetName.toLowerCase()];
  // 匯入的檔案可能被改過：公式索引只收整數、收合狀態只收布林值
  const filterMap = (map, valid) => Object.fromEntries(Object.entries(map && typeof map === 'object' ? map : {}).filter(([, v]) => valid(v)));
  const isIndex = (v) => Number.isInteger(v) && v >= 0;
  const valid = states.filter(isValid);
  if (!valid.length) throw new Error(I18N.t('file.004'));
  // 子合成樹（S1）：parentIndex 必須指向前面已保留的頁籤（同時保證沒有循環）、anchorPath 格式正確；不合格的子樹連同其子孫丟棄
  const ANCHOR_RE = /^0(-[01])+$/;
  const keepFlag = [];
  states.forEach((st, i) => {
    if (!isValid(st)) { keepFlag[i] = false; return; }
    if (st.parentIndex === undefined) { keepFlag[i] = true; return; }
    keepFlag[i] = Number.isInteger(st.parentIndex) && st.parentIndex >= 0 && st.parentIndex < i && keepFlag[st.parentIndex] === true
      && typeof st.anchorPath === 'string' && ANCHOR_RE.test(st.anchorPath);
  });
  const discarded = states.filter((st, i) => isValid(st) && !keepFlag[i]).length;
  let firstId = null;
  const newIds = [];
  const result = states.map((st, i) => {
    if (!keepFlag[i]) return null;
    const activeTab = synthesisTabs.find(t => t.id === activeTabId);
    const isSub = st.parentIndex !== undefined;
    const tab = (!firstId && !isSub && activeTab && !activeTab.rootPetName) ? activeTab : createNewSynthesisTab(null);
    newIds[i] = tab.id;
    Object.assign(tab, {
      title: typeof st.title === 'string' && st.title ? st.title : petTitleName(st.rootPetName),
      rootPetName: st.rootPetName,
      maxDepth: Number.isInteger(st.maxDepth) && st.maxDepth >= 1 ? Math.min(st.maxDepth, TREE_MAX_DEPTH) : 4, // 須為正整數，超過上限的改成上限
      targetQty: !isSub && Number.isInteger(st.targetQty) ? Math.max(1, Math.min(st.targetQty, TARGET_QTY_MAX)) : 1,
      expandMode: st.expandMode === 'level' ? 'level' : 'depth', // 舊存檔沒有這些欄位：依層數、100、不鎖定
      minLevel: Number.isInteger(st.minLevel) ? Math.max(1, Math.min(st.minLevel, 999)) : 100,
      lockedNodes: filterMap(st.lockedNodes, v => v === true),
      formulaSelections: filterMap(st.formulaSelections, isIndex),
      // 常用路線：只收存在的寵物與整數索引，最多 5000 筆；舊存檔沒有＝不套用
      routeFavorites: Object.fromEntries(Object.entries(filterMap(st.routeFavorites, isIndex)).filter(([k]) => nameToMonsterMap[k.toLowerCase()]).slice(0, 5000)),
      nodeOverrides: filterMap(st.nodeOverrides, isIndex),
      collapsedNodes: filterMap(st.collapsedNodes, v => typeof v === 'boolean'),
      subList: filterSubList(st.subList),
      notes: typeof filterTreeNotes === 'function' ? filterTreeNotes(st.notes) : []
    });
    if (isSub) { tab.parentId = newIds[st.parentIndex]; tab.anchorPath = st.anchorPath; }
    if (!firstId) firstId = tab.id;
    return tab;
  });
  result.forEach(t => { if (t && !t.parentId) subListMigrate(t); }); // 舊版清單（整組一份）分到各子樹
  result.forEach(t => { if (t && t.parentId) subListRecord(t); });   // 舊存檔的子樹可能沒有清單項目
  activeTabId = firstId;
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
  resetCanvasView();
  const skipped = states.length - valid.length;
  if (skipped) showAppDialog(I18N.t('file.005', {1: skipped}));
  if (discarded) showAppDialog(I18N.t('file.006', {1: discarded}));
  return result;
}

// 做寵清單（只含展開的節點）→ 合成樹頁籤：依子節點名稱找回配方，展開的節點強制展開，其餘有配方的節點收合
function importTreeToSynthesisTab(tree, title) {
  if (!nameToMonsterMap[tree.name.toLowerCase()]) throw new Error(I18N.t('file.007', {1: petDisplayName(tree.name)}));
  const nodeOverrides = {}, collapsedNodes = {}, unmatched = [];
  let depth = 1;
  (function walk(n, d) {
    depth = Math.max(depth, d);
    const m = nameToMonsterMap[n.name.toLowerCase()];
    const groups = (m && m.formula_groups) || [];
    if (n.children.length === 2) {
      const [c0, c1] = n.children.map(c => c.name.toLowerCase());
      const idx = groups.findIndex(g => g.length === 2 && g[0].name.toLowerCase() === c0 && g[1].name.toLowerCase() === c1);
      if (idx < 0) {
        unmatched.push(`${petDisplayName(n.name)}（${petDisplayName(n.children[0].name)} + ${petDisplayName(n.children[1].name)}）`);
        collapsedNodes[n.path] = true; // 找不到對應配方：收合，不往下展開
        return;
      }
      nodeOverrides[n.path] = idx;
      collapsedNodes[n.path] = false;
      n.children.forEach(c => walk(c, d + 1));
    } else if (groups.length) {
      collapsedNodes[n.path] = true;
    }
  })(tree, 1);

  const activeTab = synthesisTabs.find(t => t.id === activeTabId);
  const tab = (activeTab && !activeTab.rootPetName) ? activeTab : createNewSynthesisTab(null);
  Object.assign(tab, {
    title: title || petTitleName(tree.name),
    rootPetName: tree.name,
    maxDepth: Math.min(depth, TREE_MAX_DEPTH),
    formulaSelections: {},
    routeFavorites: {}, // 照做寵清單的結構，不額外展開
    nodeOverrides,
    collapsedNodes,
    subList: []
  });
  activeTabId = tab.id;
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
  resetCanvasView();

  if (unmatched.length) {
    showAppDialog(I18N.t('file.008', {1: unmatched.join('\n')}));
  }
  return tab;
}

function isValidPetMakerTree(t) {
  return t && typeof t.path === 'string' && typeof t.name === 'string' && Array.isArray(t.children)
    && t.children.every(isValidPetMakerTree);
}

function setupPetMaker() {
  document.getElementById('btn-find-pending').addEventListener('click', () => { if (activeTabId) locatePendingFormula(activeTabId); });

  // 合成樹：匯入「儲存檔案」存的檔案（PDF / Excel CSV；舊版匯出的檔案也可以），兩邊一起還原
  const treeFileInput = document.getElementById('tree-import-file-input');
  document.getElementById('btn-open-file').addEventListener('click', () => treeFileInput.click());
  treeFileInput.addEventListener('change', async () => {
    const file = treeFileInput.files[0];
    treeFileInput.value = '';
    if (!file) return;
    try {
      importMixTreeData(await readMixTreeFileData(file));
      document.querySelector('.nav-btn[data-tab="fusion"]').click();
    } catch (e) {
      showAppDialog(I18N.t('open.fail', { error: e.message }));
    }
  });

  // 到達已完成區：做寵神器左區、材料清單；合成樹寵物一覽
  document.getElementById('btn-pm-goto-done').addEventListener('click', () =>
    scrollListTo(document.getElementById('petmaker-work-list'), document.querySelector('#petmaker-work-list .pm-done-area')));
  document.getElementById('pm-mat-scope').addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scope]');
    if (!btn || btn.dataset.scope === pmMatScope) return;
    pmMatScope = btn.dataset.scope;
    btn.parentElement.querySelectorAll('button').forEach(b => b.classList.toggle('active', b === btn));
    renderPetMaker();
  });
  document.getElementById('btn-pm-mat-goto-done').addEventListener('click', () =>
    scrollListTo(document.getElementById('petmaker-mat-list'), document.getElementById('petmaker-mat-done')));
  document.getElementById('btn-overview-goto-done').addEventListener('click', () =>
    scrollListTo(document.getElementById('materials-list-container'), document.querySelector('#materials-list-container .material-done-title')));

  // 等級需求表、材料清單搜尋
  document.getElementById('petmaker-pet-search').addEventListener('input', () => pmApplySideFilter());
  document.getElementById('petmaker-mat-search').addEventListener('input', () => pmApplyMatFilter());

  // 警示：開關清單；點清單外關閉
  document.getElementById('btn-petmaker-alerts').addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('petmaker-alert-panel').classList.toggle('hidden');
  });
  document.addEventListener('click', (e) => {
    const panel = document.getElementById('petmaker-alert-panel');
    if (!panel.classList.contains('hidden') && !panel.contains(e.target) && !(e.target.closest && e.target.closest('#formula-modal-overlay'))) panel.classList.add('hidden');
  });

  // 推薦等級：先顯示「計算中…」，讓畫面先重畫再試算
  document.getElementById('btn-pm-recommend').addEventListener('click', (e) => {
    e.stopPropagation();
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = I18N.t('pm.001');
    setTimeout(() => runPetMakerRecommend(btn), 30);
  });
  document.addEventListener('click', (e) => {
    const panel = document.getElementById('pm-recommend-panel');
    if (!panel.classList.contains('hidden') && !panel.contains(e.target)) panel.classList.add('hidden');
  });


  // 儲存檔案（標題列磁碟圖示）：選擇頁籤與格式
  document.getElementById('btn-save-file').addEventListener('click', openPetMakerExportModal);

  // 寵物定位：上一個 / 下一個 / 關閉
  document.getElementById('btn-pm-locate-prev').addEventListener('click', () => pmStepLocate(-1));
  document.getElementById('btn-pm-locate-next').addEventListener('click', () => pmStepLocate(1));
  document.getElementById('btn-pm-locate-close').addEventListener('click', pmClearLocate);
  document.getElementById('btn-petmaker-export-cancel').addEventListener('click', closePetMakerExportModal);
  document.getElementById('btn-close-petmaker-export').addEventListener('click', closePetMakerExportModal);
  document.querySelectorAll('#btn-petmaker-export-confirm, #btn-petmaker-export-pdf').forEach(b => b.addEventListener('click', async (ev) => {
    const tabs = pmExportSelectedTabs();
    if (!tabs.length) { showAppDialog(I18N.t('save.err.notabs')); return; }
    const format = ev.currentTarget.dataset.format === 'pdf' ? 'pdf' : 'json';
    const name = pmCleanExportName(document.getElementById('petmaker-export-name').value, tabs);
    closePetMakerExportModal();
    await savePetMakerFile(tabs, format, name);
  }));
  // 檔名：勾選頁籤或切換格式時更新預設檔名與副檔名；手動輸入後保留
  document.getElementById('petmaker-export-tabs').addEventListener('change', pmUpdateExportName);
  document.querySelectorAll('input[name="save_format_opt"]').forEach(r => r.addEventListener('change', pmUpdateExportName));
  document.getElementById('petmaker-export-name').addEventListener('input', (e) => { e.target.dataset.edited = '1'; });
}

// 依層數由上而下套用（目標先套用，避免清除手動值時蓋掉同次輸入的下層數值）
// after：套用後要重畫的畫面（預設做寵神器；製作追蹤傳自己的）
function applyPetMakerInputs(inputs, after = renderPetMaker) {
  const tab = pmActiveCalc();
  if (!tab || !inputs.length) return;
  const depthOf = (p) => p.split('-').length;
  inputs.sort((a, b) => depthOf(a.dataset.path) - depthOf(b.dataset.path));

  const below = [];
  for (const input of inputs) {
    const p = input.dataset.path;
    if (tab.locked[p] !== undefined) continue; // 已鎖定的等級不套用
    const raw = input.value.trim();
    let v = parseInt(raw, 10);
    const isRoot = p === tab.tree.path;
    const node = pmFindNode(tab.tree, p);
    const range = petMakerLevels[p] ? petMakerLevels[p].range : node ? pmPetRange(node.name) : { base: 1, max: Infinity }; // 含上限提升藥水
    if (raw !== '' && !Number.isNaN(v) && v < range.base && !(isRoot && node && node.children.length === 2 && v >= 1)) {
      below.push(I18N.t('pm.002', {1: petDisplayName(node.name), 2: range.base}));
      v = range.base; // 每隻寵物不得低於初等
    } else if (raw !== '' && !Number.isNaN(v) && v > range.max) {
      below.push(I18N.t('pm.003', {1: petDisplayName(node.name), 2: range.max}));
      v = range.max; // 目前等級不能大於最高等級
    }
    // v85：練等上限。要練等才能到的等級不得超過練等上限（目標寵物不練等，不檢查）
    // 截斷寵物／公式有誤的寵物：超過練等上限的手動等級視為假定（上層需要的等級），不調整
    if (raw !== '' && !Number.isNaN(v) && !isRoot && node && range.known && !pmAssumedNode(node) && v > pmTrainMax && v > range.base) {
      if (node.children.length !== 2) {
        const cap = pmLeafCap(range);
        below.push(I18N.t('pm.004', {1: petDisplayName(node.name), 2: v, 3: pmTrainMax, 4: cap}));
        v = cap;
      } else {
        // 合成剛好得出的等級不受限制；合不出、要合成後練等的才受練等上限限制。
        // 套用後這隻下方的手動等級會被清除（pmSetPin），所以檢查時也不看下方的手動等級（鎖定仍算）
        const pinned = Object.fromEntries(Object.entries(tab.pinned).filter(([k]) => !k.startsWith(p + '-')));
        const rr = pmReach({ ...tab, pinned: { ...pinned, [p]: undefined }, doneLv: { ...tab.doneLv, [p]: undefined } }, { ...node }, range, {});
        const direct = rr.fallback ? new Set() : rr.direct;
        if (!direct.has(v)) {
          const ok = [...direct].filter(x => x <= v && x >= range.base);
          const trainTop = Math.min(range.max, pmTrainMax);
          const cap = Math.max(trainTop >= range.base ? trainTop : range.base, ...ok);
          if (cap !== v) {
            below.push(I18N.t('pm.006', {1: petDisplayName(node.name), 2: v, 3: pmTrainMax, 4: cap, 5: ok.length && cap === Math.max(...ok) && cap > trainTop ? I18N.t('pm.005') : ''}));
            v = cap;
          }
        }
      }
    }
    if (below.length && v !== parseInt(raw, 10)) input.value = v;
    if (raw === '') {
      if (isRoot) pmSetTarget(tab, null); else { delete tab.pinned[p]; if (tab.doneLv) delete tab.doneLv[p]; }
    } else if (Number.isNaN(v) || v < 1) {
      showAppDialog(I18N.t('pm.007'));
      pmCommit(tab);
      return;
    } else if (isRoot) {
      pmSetTarget(tab, v);
    } else {
      pmSetPin(tab, p, v);
    }
  }
  pmCommit(tab);
  after();
  if (below.length) showAppDialog(I18N.t('pm.008', {1: below.join('\n')}));
}

// 套用等級後重新推算：保留兩區捲動位置、游標留在同一隻寵物的等級欄，並短暫標示該列
function pmApplyAndRefocus(input) {
  const path = input.dataset.path;
  const side = pmBox('side');
  const work = pmBox('work');
  const sideTop = side.scrollTop, workTop = work.scrollTop;
  // 這一格，加上其他改過但還沒套用的欄位
  applyPetMakerInputs([...side.querySelectorAll('.pm-level-input')].filter(i => i === input || i.value.trim() !== i.dataset.current));
  side.scrollTop = sideTop;
  work.scrollTop = workTop;
  // 左區跟著捲到這隻寵物當主副寵的那一筆公式，顯示改動後的結果
  const tab = pmActiveCalc();
  if (tab && path !== tab.tree.path) {
    const parent = pmFindNode(tab.tree, path.slice(0, path.lastIndexOf('-')));
    if (parent) pmGotoFormula(pmStepKey(parent));
  }
  pmLazyRow(side, path);
  const next = side.querySelector(`.pm-level-input[data-path="${path}"]`);
  if (!next) return;
  next.focus();
  const row = next.closest('.pm-row');
  row.classList.add('pm-row-applied');
  setTimeout(() => row.classList.remove('pm-row-applied'), 1200);
}

// 合成步驟的識別：每個公式獨立，以結果寵物在合成樹中的位置（路徑）識別
function pmStepKey(n) {
  return n.path;
}

// 做寵神器的清單：work＝作業區、side＝等級需求表、mat＝材料清單。
// pmPane＝最後操作的是主頁（main）或子樹材料管理器（nav）；show＝順便切到那一頁（視窗一次只看得到一頁）
let pmPane = 'main';
const PM_BOX = { work: 'petmaker-work-list', side: 'petmaker-pet-list', mat: 'petmaker-mat-list' };
function pmBox(key, show = false) {
  if (pmPane !== 'nav') return document.getElementById(PM_BOX[key]);
  if (show) pmNav.setTab(key);
  return pmNav.body(key);
}

const pmSearchBox = (key) => (pmPane === 'nav' ? pmNav.win.querySelector(`[data-search="${key}"]`) : document.getElementById(key === 'side' ? 'petmaker-pet-search' : 'petmaker-mat-search'));

// 左區：捲動到指定合成步驟並標示
function pmGotoFormula(key) {
  const list = pmBox('work', true);
  pmLazyFill(list, g => g.key === key);
  const step = [...list.querySelectorAll('.pm-step')].find(el => el.dataset.key === key);
  if (!step) return;
  list.querySelectorAll('.pm-step.pm-step-hit').forEach(el => el.classList.remove('pm-step-hit'));
  step.classList.add('pm-step-hit');
  const r = step.getBoundingClientRect(), lr = list.getBoundingClientRect();
  list.scrollTop += (r.top + r.height / 2) - (lr.top + lr.height / 2);
}

// 做寵清單的 path → 節點對照表：以樹的根物件為 key 快取（WeakMap），第一次查詢時建立，之後 O(1)。
// 原本每次都從樹頂線性搜尋，畫面上每個位置都查一次，節點多時會是平方級的時間。
// 樹被換成新物件（pm.tree = 新樹）時會自動重建；做寵清單的結構不會就地修改，所以快取不會過期。
// 回傳值與原本相同：找到回傳節點，找不到回傳 null；相同 path 取先找到的那個。
const pmPathIndexCache = new WeakMap();
function pmPathIndex(root) {
  let idx = pmPathIndexCache.get(root);
  if (!idx) {
    idx = new Map();
    (function walk(n) {
      if (!idx.has(n.path)) idx.set(n.path, n);
      n.children.forEach(walk);
    })(root);
    pmPathIndexCache.set(root, idx);
  }
  return idx;
}
function pmFindNode(node, p) {
  return pmPathIndex(node).get(p) || null;
}

// -------------------------------------------------------------
// 做寵神器：畫面
// -------------------------------------------------------------
function pmCollectByDepth(node, depth, map) {
  (map[depth] = map[depth] || []).push(node);
  node.children.forEach(c => pmCollectByDepth(c, depth + 1, map));
  return map;
}

// 舊版（相同公式合併）的完成數量鍵為「名稱|等級|…」：轉成各公式自己的路徑鍵，
// 依完成數量把相同公式依序標為完成；舊的合併數量不再使用
function pmMigrateMergedKeys(tab, levels) {
  const oldDone = Object.keys(tab.doneCount).filter(k => k.includes('|'));
  const oldQty = Object.keys(tab.qty).filter(k => k.includes('|'));
  if (!oldDone.length && !oldQty.length) return;
  const oldKeyOf = (n) => [n.children[0].name, levels[n.children[0].path].level, n.children[1].name, levels[n.children[1].path].level, n.name, levels[n.path].level].join('|');
  const formulas = pmAllNodes(tab.tree).filter(n => n.children.length === 2);
  oldDone.forEach(k => {
    let left = tab.doneCount[k];
    formulas.filter(n => oldKeyOf(n) === k).forEach(n => { if (left > 0) { tab.doneCount[n.path] = 1; left--; } });
    delete tab.doneCount[k];
  });
  oldQty.forEach(k => delete tab.qty[k]);
}

// 每個合成公式獨立一筆（不合併相同公式，避免同種寵物的公式等級互相綁住）；
// 以結果寵物的路徑為鍵，數量預設 1 可編輯，完成數量依編輯後的數量判斷
// 寵物勾選（已收集／處理完畢）：tab.checked[路徑]（見 pmCheckCount；×2／×4 的寵物可逐一勾選）
// - remain：每個位置還需要的隻數＝上層剩餘需求換算到這一層－這裡勾選的隻數（上層勾了幾隻，下方就少做幾份）
// - covered：剩餘 0 的寵物（勾滿，或上層已勾滿）
// - 公式由勾選完成的次數（checkCount）：結果寵物已勾的隻數；達到數量＝公式完成
//   （v82 使用者更正：主副寵都勾只代表材料備齊、還沒合成，結果寵物也勾才算完成）
// - processed：剩餘 0 的寵物＋已完成公式的主副寵 → 從需求（等級需求表、材料清單、警示）移除並變暗
function pmCheckState(tab) {
  const covered = new Set(), doneFormula = new Set(), checkDone = new Set(), processed = new Set();
  const remain = {}, needOf = {}, checkCount = {};
  (function walk(n, need) {
    const rem = need - Math.min(pmCheckCount(tab, n), need);
    needOf[n.path] = need;
    remain[n.path] = rem;
    if (rem === 0) { covered.add(n.path); processed.add(n.path); }
    // 公式已按完成的那幾隻：主副寵已經用掉，下方不再需要（下方的公式一起算完成）
    const left = Math.min(rem, (n.w || 1) - pmMadeCount(tab, n));
    n.children.forEach(c => walk(c, left * (c.w || 1) / (n.w || 1)));
  })(tab.tree, tab.tree.w || 1);
  pmAllNodes(tab.tree).forEach(n => {
    if (n.children.length !== 2) return;
    const [a, b] = n.children;
    const w = n.w || 1;
    const qty = tab.qty[n.path] ?? w;
    const byCheck = w - remain[n.path]; // 結果寵物已完成的隻數（自己勾的＋上層涵蓋的）
    if (byCheck >= w) checkDone.add(n.path);
    checkCount[n.path] = checkDone.has(n.path) ? qty : Math.min(byCheck, qty);
    if (checkDone.has(n.path) || Math.min(tab.doneCount[n.path] || 0, qty) >= qty) {
      doneFormula.add(n.path);
      processed.add(a.path);
      processed.add(b.path);
    }
  });
  return { covered, doneFormula, checkDone, processed, remain, needOf, checkCount };
}

// 公式用「完成」鈕做出、可視為材料已用掉的隻數：做滿數量＝全部。
// 只做一部分時，數量不超過需求隻數才按完成數計；數量調高（多做幾次）時要全部做完，下方才算完成
function pmMadeCount(tab, n) {
  if (n.children.length !== 2) return 0;
  const w = n.w || 1, qty = tab.qty[n.path] ?? w, done = Math.min(tab.doneCount[n.path] || 0, qty);
  if (done <= 0) return 0;
  return done >= qty ? w : qty <= w ? done : 0;
}

// 已完成的寵物（勾選、公式已做出的結果與主副寵、被上層帶完成的）：等級固定在完成當下
function pmDonePaths(tab) {
  const cs = pmCheckState(tab), done = new Set(cs.processed);
  pmAllNodes(tab.tree).forEach(n => {
    if (pmCheckCount(tab, n)) done.add(n.path);
    if (cs.doneFormula.has(n.path) || pmMadeCount(tab, n)) { done.add(n.path); n.children.forEach(c => done.add(c.path)); }
  });
  return done;
}

// 完成取消後解除固定（要在推算等級之前呼叫）
function pmReleaseDoneLevels(tab) {
  const done = pmDonePaths(tab);
  Object.keys(tab.doneLv || {}).forEach(p => { if (!done.has(p)) delete tab.doneLv[p]; });
}

// 新完成的寵物記下目前推算出的等級
function pmRecordDoneLevels(tab, levels) {
  tab.doneLv = tab.doneLv || {};
  pmDonePaths(tab).forEach(p => {
    if (tab.doneLv[p] === undefined && levels[p] && !levels[p].notComputed) tab.doneLv[p] = levels[p].level;
  });
}

// 這個位置還需要的隻數（已處理的為 0）
function pmRemainOf(cs, n) {
  return cs.processed.has(n.path) ? 0 : Math.min(cs.remain[n.path] ?? (n.w || 1), n.w || 1);
}

// 勾選隻數：true＝全部勾完（舊存檔、數量 1 的寵物都存 true）；整數＝已勾選的隻數
function pmCheckCount(tab, n) {
  const v = tab && tab.checked ? tab.checked[n.path] : undefined;
  const w = n.w || 1;
  return v === true ? w : Number.isInteger(v) ? Math.max(0, Math.min(v, w)) : 0;
}

function pmSetCheckCount(tab, n, count) {
  tab.checked = tab.checked || {};
  if (count <= 0) delete tab.checked[n.path];
  else tab.checked[n.path] = count >= (n.w || 1) ? true : count;
}

// 「合好」（製作追蹤或做寵神器的完成鈕，tab.doneCount）取消一次
function pmUndoMade(tab, n) {
  const qty = tab.qty[n.path] ?? (n.w || 1);
  const d = Math.min(tab.doneCount[n.path] || 0, qty);
  if (d <= 0) return false;
  if (d > 1) tab.doneCount[n.path] = d - 1; else delete tab.doneCount[n.path];
  return true;
}
// 由上層帶入完成的原因：最近一個已完成（勾選或公式合好）的上層
function pmCoverAncestor(tab, n) {
  let p = n.path;
  while (p.includes('-')) {
    p = p.slice(0, p.lastIndexOf('-'));
    const a = pmFindNode(tab.tree, p);
    if (a && (pmCheckCount(tab, a) > 0 || pmMadeCount(tab, a) > 0)) return a;
  }
  return null;
}

// 亮燈隻數（上層帶入＋自己勾的＋合好的）
function pmLitCount(tab, n, cs) {
  const w = n.w || 1, lit = w - pmRemainOf(cs, n);
  return lit + Math.max(0, Math.min(pmMadeCount(tab, n), w - lit));
}

// 只取消一隻「因為公式完成而完成」的寵物（材料未完成＝用到它的公式也是未完成）。上層的完成涵蓋整個分支，所以做法是：
// 1. 取消蓋住它的完成（合好與勾選；fromAbove＝由上層帶入時，從最上層往下取消到它熄燈為止；否則只取消它自己的那次合好）
// 2. 其他原本亮著的寵物照原本的狀態補回：已完成的記成勾選，只有公式合好的記成合好
// 結果：這一隻少一隻，用到它的上層也各少一隻（材料少了，上層不可能還是合好的），其餘都不變。回傳是否有取消
function pmCancelOne(tab, n, fromAbove, k = 1) { // k：一次取消幾隻（大量製作時直接改數量）
  const keep = { doneCount: { ...tab.doneCount }, checked: { ...tab.checked } };
  const nodes = pmAllNodes(tab.tree); // 上層在前
  const onPath = (m) => m.path === n.path || n.path.startsWith(m.path + '-');
  let cs = pmCheckState(tab);
  const got = (m) => (m.w || 1) - pmRemainOf(cs, m); // 已完成（不用再準備）的隻數，不含「只有公式合好」的
  const before = new Map(nodes.map(m => [m.path, pmLitCount(tab, m, cs)]));
  const gotBefore = new Map(nodes.map(m => [m.path, got(m)]));
  const off = () => pmLitCount(tab, n, cs) <= before.get(n.path) - k;
  const uncheckOne = () => {
    if (!pmCheckCount(tab, n)) return false;
    pmSetCheckCount(tab, n, pmCheckCount(tab, n) - 1);
    cs = pmCheckState(tab);
    return true;
  };
  for (let i = 0; i < k && uncheckOne(); i++); // 自己也勾過（備好）：先扣自己的，扣了就熄燈的話上層不用動
  for (const a of fromAbove ? nodes.filter(onPath) : [n]) {
    while (!off() && pmUndoMade(tab, a)) cs = pmCheckState(tab);
    while (a !== n && !off() && pmCheckCount(tab, a)) { // 上層是直接勾選完成的：一樣取消
      pmSetCheckCount(tab, a, pmCheckCount(tab, a) - 1);
      cs = pmCheckState(tab);
    }
    if (off()) break;
  }
  while (!off() && uncheckOne()); // 扣到熄燈為止
  if (off()) nodes.forEach(m => {
    const w = m.w || 1, had = before.get(m.path), leftN = before.get(n.path) - k;
    const target = m === n ? leftN : fromAbove && onPath(m) ? Math.max(0, Math.min(had - 1, Math.floor(leftN * w / (n.w || 1)))) : had; // 上層最多算到剩下的材料夠做的隻數
    // 原本是已完成的補成已完成（另一個材料維持完成，不會又列進需要的材料）
    const gotTarget = Math.min(gotBefore.get(m.path), target);
    if (gotTarget === w && !onPath(m)) { const lost = got(m) < w; pmSetCheckCount(tab, m, w); if (lost) cs = pmCheckState(tab); } // 各自記錄：之後再取消它的上層，它仍維持完成
    while (got(m) < gotTarget && pmCheckCount(tab, m) < w) {
      const d = gotTarget - got(m);
      pmSetCheckCount(tab, m, Math.min(w, pmCheckCount(tab, m) + (w > PM_SLOT_MAX ? d : 1))); // 隻數多時一次補齊
      cs = pmCheckState(tab);
    }
    let miss = target - pmLitCount(tab, m, cs); // 原本只是公式合好的：補成合好
    if (miss > 0 && m.children.length === 2 && (tab.qty[m.path] ?? w) === w) {
      tab.doneCount[m.path] = Math.min(w, (tab.doneCount[m.path] || 0) + miss);
      cs = pmCheckState(tab);
      miss = target - pmLitCount(tab, m, cs);
    }
    if (miss > 0) {
      pmSetCheckCount(tab, m, Math.min(w, pmCheckCount(tab, m) + miss));
      cs = pmCheckState(tab);
    }
    // ×N 寵物：上層補回的隻數可能和它自己的記錄重複算，多出來的扣掉
    while (pmLitCount(tab, m, cs) > target) {
      if (pmCheckCount(tab, m) && (got(m) > gotTarget || !tab.doneCount[m.path])) pmSetCheckCount(tab, m, pmCheckCount(tab, m) - 1);
      else if (!pmUndoMade(tab, m)) break;
      cs = pmCheckState(tab);
    }
  });
  if (off()) return true;
  Object.assign(tab, keep); // 沒辦法讓它熄燈：不動
  return false;
}

// ×N 寵物的勾選格狀態：lit＝已完成隻數（亮燈）＝上層涵蓋（inherited，鎖定）＋自己勾的（own，最多到還需要的數量）
// made＝自己這個公式已「合好」的隻數（製作追蹤／做寵神器的完成鈕；不影響 lit，接在後面亮燈，點一下取消一次合好）
// coverBy＝帶入完成的那隻上層（勾選或合好；點上層涵蓋的格子＝只取消這一隻，用到它的上層變回未完成）
function pmSlotState(tab, n, cs) {
  const w = n.w || 1;
  const need = Math.min(cs.needOf[n.path] ?? w, w);
  const own = Math.min(pmCheckCount(tab, n), need);
  const lit = w - pmRemainOf(cs, n);
  const inherited = Math.max(0, lit - own);
  const made = Math.max(0, Math.min(pmMadeCount(tab, n), w - lit));
  return { w, need, own, lit, inherited, made, on: lit + made, coverBy: inherited ? pmCoverAncestor(tab, n) : null };
}

// 隻數超過這個數就不畫一格一格的勾選格，改成輸入已完成幾隻
const PM_SLOT_MAX = 8;

// 直接設定已完成幾隻（大量製作）：增加＝勾選；減少＝照「取消」的規則（上層帶入的，用到它的上層一起減少）
function pmSetOnCount(tab, n, target, cs) {
  const st = pmSlotState(tab, n, cs), to = Math.max(0, Math.min(st.w, target)), diff = to - st.on;
  if (diff > 0) pmSetCheckCount(tab, n, pmCheckCount(tab, n) + diff);
  else if (diff < 0 && to >= st.inherited && !pmMadeCount(tab, n)) pmSetCheckCount(tab, n, st.own + diff);
  else if (diff < 0) pmCancelOne(tab, n, to < st.inherited, -diff);
}

// 勾選鈕、已完成隻數欄（做寵神器與合成樹共用）：getNode(el)＝這個鈕的寵物，after()＝改完重畫
function pmBindChecks(box, cls, tab, cs, getNode, after) {
  const run = (el, fn) => { const node = getNode(el); if (!node) return; fn(node); pmCommit(tab); after(); };
  box.querySelectorAll(`.${cls}`).forEach(btn => btn.addEventListener('click', (e) => {
    e.stopPropagation();
    run(btn, (n) => {
      if (btn.dataset.slot !== 'all') { pmToggleCheckSlot(tab, n, Number(btn.dataset.slot) || 0, cs); return; }
      pmSetOnCount(tab, n, pmSlotState(tab, n, cs).on >= (n.w || 1) ? 0 : n.w, cs);
    });
  }));
  box.querySelectorAll('.check-count').forEach(input => {
    ['click', 'mousedown', 'dblclick'].forEach(t => input.addEventListener(t, e => e.stopPropagation()));
    input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); input.blur(); } });
    input.addEventListener('change', () => {
      const v = parseInt(input.value, 10);
      if (!Number.isInteger(v)) { input.value = input.defaultValue; return; }
      run(input, (n) => pmSetOnCount(tab, n, v, cs));
    });
  });
}

// 點第 i 個勾選格：上層涵蓋的格子＝只取消這一隻，用到它的上層公式跟著變回未完成；
// 點自己勾的取消一隻；點「合好」亮的取消一隻（材料維持完成）；點未亮的多勾一隻
function pmToggleCheckSlot(tab, n, i, cs) {
  const st = pmSlotState(tab, n, cs);
  if (i < st.inherited) { pmCancelOne(tab, n, true); return; }
  if (i < st.lit && pmMadeCount(tab, n)) { pmCancelOne(tab, n, false); return; } // 勾選與合好都有記：一次取消，不用點兩下
  if (st.w === 1) {
    if (st.own) pmSetCheckCount(tab, n, 0);
    else if (st.made) pmCancelOne(tab, n, false);
    else pmSetCheckCount(tab, n, 1);
    return;
  }
  if (i < st.lit) pmSetCheckCount(tab, n, st.own - 1);
  else if (i < st.on) pmCancelOne(tab, n, false);
  else if (st.own + st.made < st.need) pmSetCheckCount(tab, n, st.own + 1);
}

// 每一格的樣式與說明
function pmSlotKind(st, i) {
  if (i < st.inherited) return { cls: 'on inherited', tip: I18N.t('pm.010', {1: st.coverBy ? I18N.t('pm.009', {1: petDisplayName(st.coverBy.name)}) : ''}) };
  if (i < st.lit) return { cls: 'on', tip: st.w === 1 ? I18N.t('pm.011') : I18N.t('pm.012') };
  if (i < st.on) return { cls: 'on made', tip: I18N.t('pm.013') };
  return { cls: '', tip: st.w === 1 ? I18N.t('pm.014') : I18N.t('pm.015') };
}

// 勾選鈕：數量 1 的寵物維持單一勾選鈕；×N 的寵物顯示 N 個勾選格（有亮燈時一直顯示）
function pmCheckSlotsHtml(tab, n, cls, cs) {
  const w = n.w || 1;
  const st = pmSlotState(tab, n, cs);
  if (w === 1) {
    const k = pmSlotKind(st, 0);
    return `<button class="${cls} ${k.cls}" data-slot="0" title="${escapeHtml(k.tip)}"><i class="bi bi-check-lg"></i></button>`;
  }
  if (w > PM_SLOT_MAX) {
    const full = st.on >= w;
    return `<span class="check-slots check-many ${cls}-slots ${st.on ? 'partial' : ''}" title="${I18N.tA('pm.018', {1: st.on, 2: w})}">
      <input type="number" class="check-count" min="0" max="${w}" value="${st.on}" aria-label="${I18N.tA('pm.019')}"><span>/${w}</span><button class="${cls} slot ${full ? 'on' : ''}" data-slot="all" title="${full ? I18N.t('pm.016') : I18N.t('pm.017', {1: w})}"><i class="bi bi-check-lg"></i></button></span>`;
  }
  return `<span class="check-slots ${cls}-slots ${st.on ? 'partial' : ''}" title="${I18N.tA('pm.021', {1: st.on, 2: w})}">${Array.from({ length: w }, (_, i) => {
    const k = pmSlotKind(st, i);
    return `<button class="${cls} slot ${k.cls}" data-slot="${i}" title="${I18N.tA('pm.020', {1: i + 1, 2: st.on, 3: w, 4: escapeHtml(k.tip)})}"><i class="bi bi-check-lg"></i></button>`;
  }).join('')}</span>`;
}

// 強化寵物與它下方整個分支的路徑（紫色底色）
function pmEnhBranchSet(tree) {
  const set = new Set();
  (function walk(n, inBranch) {
    const b = inBranch || !!petEnhance(n.name);
    if (b) set.add(n.path);
    n.children.forEach(c => walk(c, b));
  })(tree, false);
  return set;
}

function pmGroupSteps(tab, levels, cs = pmCheckState(tab)) {
  const groups = [];
  (function walk(n) {
    if (n.children.length === 2) {
      const [a, b] = n.children;
      groups.push({ key: pmStepKey(n), node: n, a, b, count: n.w || 1 }); // 強化寵物下方的公式預設數量＝倍數
    }
    n.children.forEach(walk);
  })(tab.tree);

  return groups.map(g => {
    const qty = tab.qty[g.key] ?? g.count;
    const checkDone = cs.checkDone.has(g.node.path); // 結果寵物已勾選（或上層已涵蓋）＝完成
    const checkCount = cs.checkCount[g.node.path] || 0; // 由勾選完成的次數（×N 的寵物只勾了一部分時）
    const done = checkDone ? qty : Math.min(Math.max(tab.doneCount[g.key] || 0, checkCount), qty);
    const lvA = levels[g.a.path].level, lvB = levels[g.b.path].level;
    return { ...g, qty, done, checkDone, checkCount, zone: pmZoneOf(Math.max(lvA, lvB)), sortLv: Math.max(lvA, lvB) };
  });
}

// 等級分區：依主副寵（A、B）中較高的等級，每 20 等一區
function pmZoneOf(level) {
  return Math.floor((Math.max(level, 1) - 1) / 20);
}

function pmZoneLabel(zone) {
  return `Lv.${zone * 20 + 1}～${zone * 20 + 20}`;
}

// 依等級分區排列（高等級區在上），區內依等級由高到低
function pmGroupsByZone(groups) {
  const zones = {};
  groups.forEach(g => (zones[g.zone] = zones[g.zone] || []).push(g));
  return Object.keys(zones).map(Number).sort((a, b) => b - a)
    .map(z => ({ zone: z, groups: zones[z].sort((x, y) => y.sortLv - x.sortLv) }));
}

// 同名寵物合併計數（不分等級，避免同一種寵物因等級不同被分開計算；材料清單、PDF 小寵清單、蛋寵清單用）
// 附上寵物初等，依初等由高到低排列，初等相同依名稱排序
// gender（可省略）：{ 路徑: 'M' | 'F' }，同一隻寵物內分別計算男、女、未設定的數量
// wOf（可省略）：每個位置計入的隻數，預設＝倍數；清單用剩餘隻數（pmRemainOf）
// assumedOf(n)：這個位置的假定等級（截斷寵物超過練等上限、需另外合成），沒有回傳 undefined；
// 有傳入時，同名寵物的假定等級記在 p.assumed（Map：等級 → 隻數），顯示「需另外合成到 Lv.X」（pmAssumedNote）
function pmCountPets(nodes, gender = {}, wOf = (n) => n.w || 1, assumedOf = null) {
  const map = new Map();
  nodes.forEach(n => {
    const name = petMaterialName(n.name), w = wOf(n); // 強化寵物以本體計算，數量乘上倍數
    if (w <= 0) return;
    if (!map.has(name)) map.set(name, { name, base: pmPetRange(name).base, count: 0, M: 0, F: 0, none: 0 });
    const p = map.get(name);
    p.count += w;
    p[gender[n.path] || 'none'] += w;
    const alv = assumedOf ? assumedOf(n) : undefined;
    if (alv !== undefined) (p.assumed || (p.assumed = new Map())).set(alv, (p.assumed.get(alv) || 0) + w);
  });
  return [...map.values()].sort((a, b) => b.base - a.base || a.name.localeCompare(b.name));
}

// 假定等級（截斷寵物：下方未展開、需要的等級超過練等上限，需另外合成）；公式資料有誤的另有橘字，不算；
// 剛好是初等、又能捕捉的（直接抓就有這個等級）不需另外合成，也不算
function pmAssumedLevel(li, name) {
  if (!li || !li.assumed || li.badFormula) return undefined;
  const m = li.level === li.range.base && name ? nameToMonsterMap[name.toLowerCase()] : null;
  return m && m.dropable ? undefined : li.level;
}
// 材料清單／PDF 的註記：assumed＝Map（等級 → 隻數）
function pmAssumedNote(assumed) {
  if (!assumed || !assumed.size) return '';
  const lv = [...assumed].sort((a, b) => a[0] - b[0]).map(([l, c]) => `Lv.${l}${c > 1 ? `×${c}` : ''}`).join('、');
  return I18N.t('pm.022', {1: lv});
}

function pmAllNodes(tree) {
  const list = [];
  (function walk(n) { list.push(n); n.children.forEach(walk); })(tree);
  return list;
}


// isResult：公式的結果欄。
// 合成結果低於需求（中間層）：顯示需求等級，註明「合成 Lv.x 後升級」；
// 目標寵物合不出目標、或合成結果高於指定等級：顯示實際等級並以紅字註明需求
// -------------------------------------------------------------
// 性別（做寵神器）：每隻寵物（合成樹中的位置）可設定 ♂／♀，存在 tab.gender[路徑]
// 合成樹建立做寵神器頁籤時設定一次預設值：公式左邊（主寵）為男、右邊（副寵）為女（目標寵物不設定）；
// 之後只用存下來的值，重新推算或刷新都不會改變
// -------------------------------------------------------------
const PM_GENDER_SVG = {
  M: '<svg viewBox="0 0 24 24" class="pm-gender-svg male"><circle cx="9.5" cy="14.5" r="5.5" fill="none" stroke="currentColor" stroke-width="3"/><path d="M13.5 10.5 20 4M14 4h6v6" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  F: '<svg viewBox="0 0 24 24" class="pm-gender-svg female"><circle cx="12" cy="8.5" r="5.5" fill="none" stroke="currentColor" stroke-width="3"/><path d="M12 14v8M8 18.5h8" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>'
};
const __mk_PM_GENDER_LABEL = () => ({ M: I18N.t('pm.023'), F: I18N.t('pm.024') });
let PM_GENDER_LABEL = __mk_PM_GENDER_LABEL();
document.addEventListener('langprep', () => { PM_GENDER_LABEL = __mk_PM_GENDER_LABEL(); });

function pmDefaultGenders(tree) {
  const gender = {};
  pmAllNodes(tree).forEach(n => {
    if (n.path.endsWith('-0')) gender[n.path] = 'M';
    else if (n.path.endsWith('-1')) gender[n.path] = 'F';
  });
  return gender;
}

function pmGenderOf(path) {
  const tab = pmActiveCalc();
  return tab && tab.gender ? tab.gender[path] : undefined;
}

function pmSetGender(path, g) {
  const tab = pmActiveCalc();
  if (!tab) return;
  tab.gender = tab.gender || {};
  tab.gender[path] = g;
  pmCommit(tab);
  const work = pmBox('work');
  const side = pmBox('side');
  const workTop = work.scrollTop, sideTop = side.scrollTop;
  renderPetMaker();
  work.scrollTop = workTop;
  side.scrollTop = sideTop;
}

// 性別下拉選單（點左區寵物右方的性別鈕開啟）
function pmOpenGenderMenu(btn) {
  let menu = document.getElementById('pm-gender-menu');
  if (!menu) {
    menu = document.createElement('div');
    menu.id = 'pm-gender-menu';
    menu.className = 'pm-gender-menu';
    document.body.appendChild(menu);
    document.addEventListener('click', (e) => { if (!menu.contains(e.target)) menu.classList.add('hidden'); });
  }
  const path = btn.dataset.path;
  const cur = pmGenderOf(path);
  menu.innerHTML = ['M', 'F'].map(g => `<button data-g="${g}" class="${cur === g ? 'active' : ''}">${PM_GENDER_SVG[g]} ${PM_GENDER_LABEL[g]}</button>`).join('');
  menu.querySelectorAll('button').forEach(b => b.addEventListener('click', (e) => {
    e.stopPropagation();
    menu.classList.add('hidden');
    pmSetGender(path, b.dataset.g);
  }));
  const r = btn.getBoundingClientRect();
  menu.classList.remove('hidden');
  menu.style.left = `${Math.min(r.left, window.innerWidth - menu.offsetWidth - 8)}px`;
  menu.style.top = `${Math.min(r.bottom + 4, window.innerHeight - menu.offsetHeight - 8)}px`;
}

// 階具：此寵物在上一層公式中要用的階具（目標寵物沒有）；圖示讀官網圖片，沒網路時隱藏
function pmMixItemOf(path, tab = pmActiveCalc()) {
  if (!tab || !path.includes('-')) return null;
  const parent = pmFindNode(tab.tree, path.slice(0, path.lastIndexOf('-')));
  const m = parent && nameToMonsterMap[parent.name.toLowerCase()];
  if (!m || !m.formula_groups || parent.children.length !== 2) return null;
  const [c0, c1] = parent.children.map(c => c.name.toLowerCase());
  const group = m.formula_groups.find(g => g.length === 2 && g[0].name.toLowerCase() === c0 && g[1].name.toLowerCase() === c1);
  const ing = group && group[Number(path.slice(path.lastIndexOf('-') + 1))];
  return ing && ing.mix_item_name ? ing : null;
}

// 階具的階級：優先用資料的 mix_item_grade（例如 3rd），沒有時從說明文字找「1st Stage」；都沒有回傳空字串
function pmMixItemGrade(ing) {
  const m = String(ing.mix_item_grade || '').match(/\d+/) || String(ing.mix_item_desc || '').match(/(\d+)(?:st|nd|rd|th) Stage/i);
  return m ? I18N.t('pm.025', {1: m[1] || m[0]}) : '';
}

function pmMixItemHtml(path) {
  const ing = pmMixItemOf(path);
  if (!ing) return '';
  const icon = /^https:\/\//.test(ing.mix_item_icon) ? ing.mix_item_icon : '';
  return `<span class="pm-item-badge" title="${I18N.tA('pm.026', {1: escapeHtml(ing.mix_item_name)})}">${icon
    ? `<img src="${escapeHtml(icon)}" alt="" onerror="this.style.display='none'">` : ''}</span>`;
}

// 強化寵物：頭像右上 ×2／×4；階具右邊顯示需要的 Magical Upgrade Stone 數量（A ×1、B ×3）
function pmEnhanceHtml(name) {
  const e = petEnhance(name);
  if (!e) return '';
  return `<span class="enh-badge pm-enh" title="${I18N.tA('fusion.024', {1: e.tier, 2: e.mult, 3: e.stones, 4: UPGRADE_STONE.name, 5: e.mult})}">×${e.mult}</span>
      <span class="pm-stone-badge" title="${UPGRADE_STONE.name} ×${e.stones}"><img src="${UPGRADE_STONE.icon}" alt="" onerror="this.replaceWith('石')">×${e.stones}</span>`;
}

function pmPetCellHtml(node, isResult = false) {
  const m = nameToMonsterMap[node.name.toLowerCase()];
  const gender = pmGenderOf(node.path);
  const info = petMakerLevels[node.path] || {};
  const img = m ? m.img : 'database/photo/class/dragon.gif';
  const showLevelUp = isResult && info.levelUp;
  const showActual = isResult && !info.levelUp && info.actual !== undefined && info.actual !== info.level;
  // 主副寵：由下往上驗證後實際做得到的等級與指定不同時，以實際等級顯示（公式結果也是用它算的）
  const showReal = !isResult && info.real !== undefined && info.real !== info.level;
  const tab = pmActiveCalc();
  const slot = tab && petMakerCS ? pmSlotState(tab, node, petMakerCS) : null;
  const checked = !!slot && (slot.w === 1 ? pmCheckCount(tab, node) > 0 : slot.lit >= slot.w); // ×N 的寵物全部亮燈才變暗
  return `
    <div class="pm-pet ${info.warn ? 'warn' : ''} ${checked ? 'checked' : ''} ${petEnhance(node.name) ? 'enh-pet' : ''}" data-pet-name="${escapeHtml(petMaterialName(node.name))}" data-path="${node.path}">
      <div class="tree-node-circle ${m && m.dropable ? 'dropable' : ''} ${!isResult && node.children.length === 2 ? 'pm-goto-formula' : ''}"
        title="${!isResult ? (node.children.length === 2 ? I18N.t('pm.027') : I18N.t('pm.028')) : ''}">
        <img src="${img}" onerror="this.src='database/photo/class/dragon.gif'">
      </div>
      <button class="pm-find-btn" title="${I18N.tA('pm.036')}"><i class="bi bi-search"></i></button>
      <button class="pm-jump-btn" title="${I18N.tA('pm.037')}"><i class="bi bi-diagram-3"></i></button>
      ${slot ? pmCheckSlotsHtml(tab, node, 'pm-check-btn', petMakerCS) : ''}
      <button class="pm-gender-btn ${gender ? 'set' : ''}" data-path="${node.path}" title="${gender ? I18N.t('pm.029', {1: PM_GENDER_LABEL[gender]}) : I18N.t('pm.030')}">${gender ? PM_GENDER_SVG[gender] : '<span class="pm-gender-unset">?</span>'}</button>
      ${pmMixItemHtml(node.path)}
      ${pmEnhanceHtml(node.name)}
      <div class="pm-pet-label">Lv.${showActual ? info.actual : showReal ? info.real : (info.level ?? '-')} ${escapeHtml(petDisplayName(node.name))}</div>
      ${showReal ? `<div class="pm-pet-need">${I18N.t('pm.031', {1: info.real, 2: info.level})}</div>` : ''}
      ${showActual ? `<div class="pm-pet-need">${I18N.t('pm.032', {1: info.level})}</div>` : ''}
      ${showLevelUp ? `<div class="pm-pet-levelup">${I18N.t('pm.033', {1: info.actual})}</div>` : ''}
      ${!isResult && info.potion ? `<div class="pm-pet-levelup">${I18N.t('pm.034')}</div>` : ''}
      ${info.dropTrain ? `<div class="pm-pet-levelup">${I18N.t('pm.035', {1: info.range.base})}</div>` : ''}
    </div>
  `;
}

// -------------------------------------------------------------
// 做寵神器：點擊右區寵物名稱 → 定位到左區（右下角顯示 第幾個/總數，由上而下）
// -------------------------------------------------------------
let pmLocate = null; // { name, index, tabId }

// 搜尋框定位：整個群組（含子樹）
function pmLocateInGroup(name) {
  const pm = pmActiveTab();
  if (!pm) return;
  const paths = new Set(pmAllNodes(pmScopeOf(pm).tree).filter(n => n.name === name).map(n => n.path));
  const pages = [{ pmId: pm.id, title: pm.title, paths }]; // 主樹頁籤已包含子樹
  const found = pages.filter(p => p.paths.size);
  if (!found.length) return;
  pmLocate = { name, index: 0, tabId: petMakerActiveId, perPet: true, pages: found, page: 0 };
  pmShowLocatePage(0, 0);
}

function pmShowLocatePage(page, index) {
  const locate = pmLocate;
  const target = locate.pages[page];
  if (!petMakerTabs.some(t => t.id === target.pmId)) { pmClearLocate(); return; }
  if (petMakerActiveId !== target.pmId) {
    petMakerActiveId = target.pmId;
    renderPetMaker(); // 換頁籤會清掉定位，下面重新設定
  }
  pmLocate = { ...locate, tabId: target.pmId, page, index };
  pmFocusLocate(true);
}

function pmLocateMatches(name) {
  const page = pmLocate && pmLocate.pages && pmLocate.pages[pmLocate.page];
  const material = page ? petMaterialName(name) : name; // 畫面上的強化寵物以本體名稱標記
  const lazy = pmLazyOf(document.getElementById('petmaker-work-list'));
  const els = (lazy ? pmCellRefs(lazy).map(x => ({ ...x, dataset: { petName: x.name, path: x.path } })) : [...document.querySelectorAll('#petmaker-work-list .pm-pet')])
    .filter(el => el.dataset.petName === material && (!page || page.paths.has(el.dataset.path)));
  if (!pmLocate || !pmLocate.perPet) return els;
  // 搜尋：同一隻寵物（同一個位置）可能同時出現在「當結果」和「當主副寵」兩處，只取第一處
  const seen = new Set();
  return els.filter(el => !seen.has(el.dataset.path) && seen.add(el.dataset.path));
}

function pmClearLocate() {
  pmLocate = null;
  document.getElementById('petmaker-locate-nav').classList.add('hidden');
  document.querySelectorAll('#petmaker-work-list .pm-pet.locate').forEach(el => el.classList.remove('locate'));
}

function pmLocatePet(name, perPet = false) {
  if (pmPane === 'nav') { pmNavLocate(name); return; }
  pmLocate = { name, index: 0, tabId: petMakerActiveId, perPet };
  pmFocusLocate(true);
}

// 子樹材料管理器裡點寵物名稱：切到「要合的公式」並標示，再點一次換下一個
function pmNavLocate(name) {
  const list = pmBox('work', true);
  const seen = new Set();
  const lazy = pmLazyOf(list);
  const els = (lazy ? pmCellRefs(lazy).map(x => ({ ...x, dataset: { petName: x.name, path: x.path } })) : [...list.querySelectorAll('.pm-pet')]).filter(el => [name, petMaterialName(name)].includes(el.dataset.petName) && !seen.has(el.dataset.path) && seen.add(el.dataset.path));
  if (!els.length) return;
  const now = list.querySelector('.pm-pet.locate');
  const el = pmRefEl(els[(els.findIndex(x => now && x.dataset.path === now.dataset.path) + 1) % els.length]);
  if (!el) return;
  list.querySelectorAll('.pm-pet.locate').forEach(x => x.classList.remove('locate'));
  el.classList.add('locate');
  const r = el.getBoundingClientRect(), lr = list.getBoundingClientRect();
  list.scrollTop += (r.top + r.height / 2) - (lr.top + lr.height / 2);
}

function pmFocusLocate(scroll) {
  const els = pmLocateMatches(pmLocate.name);
  document.querySelectorAll('#petmaker-work-list .pm-pet.locate').forEach(el => el.classList.remove('locate'));
  if (!els.length) { pmClearLocate(); return; }
  pmLocate.index = Math.min(pmLocate.index, els.length - 1);
  const el = pmRefEl(els[pmLocate.index]);
  if (!el) return;
  el.classList.add('locate');

  if (scroll) {
    // 只捲動左區清單，把寵物移到清單中央
    const list = document.getElementById('petmaker-work-list');
    const r = el.getBoundingClientRect(), lr = list.getBoundingClientRect();
    list.scrollTop += (r.top + r.height / 2) - (lr.top + lr.height / 2);
  }
  let number = pmLocate.index + 1, total = els.length, where = '';
  const { pages, page } = pmLocate;
  if (pages && pages.length > 1) {
    number += pages.slice(0, page).reduce((sum, p) => sum + p.paths.size, 0);
    total = pages.reduce((sum, p) => sum + p.paths.size, 0);
    where = `・${pages[page].title}`;
  }
  document.getElementById('petmaker-locate-info').textContent = `${petDisplayName(pmLocate.name)}　${number} / ${total}${where}`;
  document.getElementById('petmaker-locate-nav').classList.remove('hidden');
}

// 前往左區指定位置的寵物（優先找已完成區），捲到中央並標示
// preferDone：true（已處理的寵物）優先找已完成區；false 優先找作業區
function pmGotoPath(path, preferDone = true, mark = null) {
  const workList = document.getElementById('petmaker-work-list'), holds = (g) => [g.a, g.b, g.node].some(n => n.path === path);
  pmLazyFill(workList, (g, c) => c.done === preferDone && holds(g));
  pmLazyFill(workList, (g, c) => c.done !== preferDone && holds(g));
  const cells = [...document.querySelectorAll(`#petmaker-work-list .pm-pet[data-path="${path}"]`)];
  const cell = (mark && cells.find(c => c.querySelector(mark))) || cells.find(c => !!c.closest('.pm-done-area') === preferDone) || cells[0];
  if (!cell) return;
  pmClearLocate();
  cell.classList.add('locate');
  const list = document.getElementById('petmaker-work-list');
  const r = cell.getBoundingClientRect(), lr = list.getBoundingClientRect();
  list.scrollTop += (r.top + r.height / 2) - (lr.top + lr.height / 2);
}

// 捲動清單到指定元素（到達已完成區用）
function scrollListTo(list, el) {
  if (!list || !el) return;
  list.scrollTop += el.getBoundingClientRect().top - list.getBoundingClientRect().top - 4;
}

function pmStepLocate(delta) {
  if (!pmLocate) return;
  const n = pmLocateMatches(pmLocate.name).length;
  if (!n) { pmClearLocate(); return; }
  const next = pmLocate.index + delta;
  const { pages, page } = pmLocate;
  if (pages && pages.length > 1 && (next < 0 || next >= n)) {
    pmShowLocatePage((page + delta + pages.length) % pages.length, delta > 0 ? 0 : Infinity); // Infinity＝那一頁的最後一個
    return;
  }
  pmLocate.index = (next + n) % n;
  pmFocusLocate(true);
}

// 子樹頁籤排在它的主樹頁籤後面（依合成樹頁籤順序）
function pmTabsInGroupOrder() {
  const out = [];
  petMakerTabs.forEach(pm => {
    const synth = synthTabOfPm(pm);
    if (synth && synth.parentId) return;
    out.push(pm);
    if (synth) synthDescendantsOf(synth.id).forEach(s => { const p = pmTabOfSynth(s.id); if (p) out.push(p); });
  });
  return out;
}

function renderPetMakerTabs() {
  const list = document.getElementById('petmaker-tabs-list');
  list.innerHTML = '';
  const build = (tab, container) => {
    const tabEl = document.createElement('div');
    tabEl.className = `tree-tab ${tab.id === petMakerActiveId ? 'active' : ''}`;
    tabEl.innerHTML = `
      <span class="tree-tab-title" title="${I18N.tA('fusion.004')}">${escapeHtml(tab.title)}</span>
      <span class="tree-tab-close" title="${I18N.tA('fusion.006')}">&times;</span>
    `;
    const titleSpan = tabEl.querySelector('.tree-tab-title');
    const closeBtn = tabEl.querySelector('.tree-tab-close');

    tabEl.addEventListener('click', (e) => {
      if (e.target === closeBtn || e.target.classList.contains('tab-rename-input')) return;
      petMakerActiveId = tab.id;
      renderPetMaker();
    });

    closeBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const nDesc = synthTabOfPm(tab) ? synthDescendantsOf(tab.synthId).length : 0;
      if (!(await showAppDialog(I18N.t('pm.038', {1: tab.title, 2: nDesc ? I18N.t('fusion.007', {1: nDesc}) : ''}), { confirm: true }))) return;
      const synth = synthTabOfPm(tab);
      if (synth) closeSynthesisTab(synth.id); else removePetMakerTab(tab);
      renderPetMaker();
    });

    titleSpan.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'tab-rename-input';
      input.value = tab.title;
      titleSpan.replaceWith(input);
      input.focus();
      input.select();
      const finish = () => {
        if (input.value.trim()) {
          tab.title = input.value.trim();
          const synth = synthTabOfPm(tab); // 合成樹頁籤同步改名
          if (synth) { synth.title = tab.title; renderSynthesisTabs(); renderMaterialSummary(); }
        }
        renderPetMakerTabs();
      };
      input.addEventListener('blur', finish);
      input.addEventListener('keydown', (evt) => {
        if (evt.key === 'Enter') { evt.preventDefault(); input.blur(); }
        else if (evt.key === 'Escape') renderPetMakerTabs();
      });
    });

    container.appendChild(tabEl);
    return tabEl;
  };

  pmTabsInGroupOrder().filter(pm => !(synthTabOfPm(pm) || {}).parentId).forEach(pm => {
    const el = build(pm, list);
    const synth = synthTabOfPm(pm);
    addTabSubToggle(el, 'pm', pm.id, synth ? synthVisibleSubs(synth).length : 0);
  });
}

function renderPetMaker() {
  return withSynthCache(() => renderPetMakerNow());
}
function renderPetMakerNow() {
  const work = document.getElementById('petmaker-work-list');
  const side = document.getElementById('petmaker-pet-list');
  const info = document.getElementById('petmaker-target-info');
  // 主頁一定是主樹（已包含子樹）；從子樹跳過來時換成它的主樹，子樹自己的範圍在子樹材料管理器看
  const asked = pmActiveTab(), askedSynth = asked && synthTabOfPm(asked);
  if (askedSynth && askedSynth.parentId) {
    const rootPm = pmTabOfSynth(synthRootOf(askedSynth).id);
    if (rootPm) petMakerActiveId = rootPm.id;
  }
  const pm = pmActiveTab();
  renderPetMakerTabs();
  pmViewCached = pm ? pmViewOf(pm) : null;
  const view = pmViewCached;
  const recBtn = document.getElementById('btn-pm-recommend');
  if (recBtn) recBtn.classList.toggle('hidden', !!(view && view.isSub)); // 推薦等級以整個群組計算，只在主樹頁籤

  const qtyInput = document.getElementById('pm-target-qty'), rootSynth = pm && synthTabOfPm(pm);
  qtyInput.disabled = !rootSynth;
  if (document.activeElement !== qtyInput) qtyInput.value = rootSynth ? rootSynth.targetQty || 1 : 1;
  if (!pm || view.detached) {
    pmClearLocate();
    info.textContent = I18N.t('pm.039');
    work.innerHTML = pm ? `
      <div class="pm-empty">
        <i class="bi bi-exclamation-triangle" style="font-size: 3rem; color: #f97316;"></i>
        <h3 style="margin-top: 10px;">${I18N.t('fusion.019')}</h3>
        <p style="font-size: 0.88rem; margin-top: 6px;">${I18N.t('pm.040')}</p>
      </div>` : `
      <div class="pm-empty">
        <i class="bi bi-hammer" style="font-size: 3rem;"></i>
        <h3 style="margin-top: 10px;">${I18N.t('pm.041')}</h3>
        <p style="font-size: 0.88rem; margin-top: 6px;">${I18N.t('pm.042')}</p>
      </div>`;
    side.innerHTML = '';
    renderPetMakerAlerts(null);
    renderPetMakerMaterials(null);
    if (typeof pmNav !== 'undefined') pmNav.render();
    return;
  }

  const tab = view.calc;   // 推算與修改：整個群組（沒有子樹時就是頁籤本身）
  const show = view.show;  // 顯示：這個頁籤自己的部分
  pmReleaseDoneLevels(tab);
  petMakerLevels = pmComputeLevels(tab);
  const rootInfo = petMakerLevels[show.tree.path];
  info.textContent = I18N.t('pm.044', {1: rootInfo.level, 2: petDisplayName(show.tree.name), 3: view.isSub ? I18N.t('pm.043') : ''});

  // 作業區：依等級分區（每 20 等），相同公式合併並可編輯數量；右側打勾完成
  pmMigrateMergedKeys(tab, petMakerLevels);
  pmRecordDoneLevels(tab, petMakerLevels);
  pmCommit(tab);
  // 已完成公式的主副寵、勾選的寵物（含它下方）：從等級需求表、材料清單、警示中移除（撤回就會加回來）
  petMakerCS = pmCheckState(tab);
  petMakerConsumed = petMakerCS.processed;
  pmDrawPanels({ view, work, side });

  // 重畫後保留定位（仍有結果時），不捲動畫面
  if (pmLocate) {
    if (pmLocate.tabId === pm.id) pmFocusLocate(false); else pmClearLocate();
  }

  renderPetMakerAlerts(show);
  pmApplySideFilter();
  renderPetMakerMaterials(tab, petMakerCS); // 主樹的材料以整個群組計算
  if (typeof pmNav !== 'undefined') pmNav.render();
}

// 大樹重畫加速：記住每一列排版後的實際高度，下次重畫時看不到的列不重新排版（高度照記住的留，捲動位置不會跑掉）。
// 沒量過的列、視窗寬度變了，都照常排版
function pmFastRows(list) {
  const rows = [...list.querySelectorAll('.pm-step, .pm-row')];
  const keyOf = (el) => { const x = el.dataset.key || (el.querySelector('[data-path]') || { dataset: {} }).dataset.path; return x && (el.closest('.pm-done-area') ? 'd' : '') + x; };
  // 寬度的記號：只讀設定值，不在這裡量畫面（量一次就等於整頁重新排版）
  const win = list.closest('.subnav');
  const width = [innerWidth, devicePixelRatio, ...(win ? [win.style.width, win.className, win.querySelector('.sm-side').style.width] : [])].join('|');
  const old = list._rowH && list._rowH.width === width ? list._rowH.map : null;
  if (rows.length < 60) { list._rowH = null; return; }
  if (old) rows.forEach(el => { const h = old.get(keyOf(el)); if (h) { el.style.contentVisibility = 'auto'; el.style.containIntrinsicHeight = `auto ${h}px`; } });
  cancelAnimationFrame(list._rowRaf);
  list._rowRaf = requestAnimationFrame(() => {
    if (!list.clientWidth) return;
    const map = new Map(), pad = new Map(); // 留的高度不含內距（同一種列的內距都一樣，只量一次）
    rows.forEach(el => {
      const k = keyOf(el), h = el.isConnected && el.clientHeight;
      if (!k || !h) return;
      if (!pad.has(el.className)) { const c = getComputedStyle(el); pad.set(el.className, parseFloat(c.paddingTop) + parseFloat(c.paddingBottom)); }
      map.set(k, h - pad.get(el.className));
    });
    list._rowH = { width, map };
  });
}

// 畫作業區（要合的公式）與等級需求表。主頁與子樹材料管理器共用：view.show＝要列出的範圍，work／side＝畫在哪裡
// 公式完成數加／減一次（作業區的 ✔ 與 ↩）
function pmStepChange(tab, g, delta, cs) {
  const key = g.key, undo = delta < 0;
  if (undo && cs.needOf[g.node.path] === 0) {
    pmCancelOne(tab, g.node, true); // 由上層帶入完成：取消這一隻，用到它的上層跟著變回未完成
  } else if (undo && pmCheckCount(tab, g.node) && pmMadeCount(tab, g.node)) {
    pmCancelOne(tab, g.node, false); // 勾選與合好都有記：一次取消
  } else if (undo && g.checkDone && (g.node.w || 1) <= PM_SLOT_MAX) {
    // 由勾選完成的公式：撤回時取消結果與其上層的勾選（主副寵的勾選保留＝材料仍是備齊的）
    const p = g.node.path;
    Object.keys(tab.checked || {}).forEach(c => { if (p === c || p.startsWith(c + '-')) delete tab.checked[c]; });
  } else if (undo && (g.checkDone || g.checkCount > (tab.doneCount[key] || 0))) {
    // 由部分勾選完成的公式（隻數多時全部勾完的也是）：只取消一隻
    const on = pmSlotState(tab, g.node, cs).on;
    if ((g.node.w || 1) > PM_SLOT_MAX) { if (on) pmSetOnCount(tab, g.node, on - 1, cs); return; }
    const c0 = pmCheckCount(tab, g.node);
    if (c0 > 0) pmSetCheckCount(tab, g.node, c0 - 1);
  } else {
    tab.doneCount[key] = Math.max(0, Math.min(g.qty, g.done + delta));
    if (!tab.doneCount[key]) delete tab.doneCount[key];
  }
}

// 直接設定公式合好幾次：增加記成合好；減少時，只記在合好的直接改，其他照「取消」的規則
function pmSetStepDone(tab, g, v) {
  if (v === g.done) return;
  const cs = pmCheckState(tab), n = g.node;
  if (v > g.done || (!pmCheckCount(tab, n) && cs.needOf[n.path] === (n.w || 1))) {
    if (v) tab.doneCount[g.key] = v; else delete tab.doneCount[g.key];
  } else pmSetOnCount(tab, n, Math.min(pmSlotState(tab, n, cs).on, v), cs);
}

function pmDrawPanels({ view, work, side }) {
  const tab = view.calc, show = view.show;
  const byDepth = pmCollectByDepth(show.tree, 1, {});
  const depths = Object.keys(byDepth).map(Number).sort((a, b) => a - b);
  const groups = pmGroupSteps(show, petMakerLevels, petMakerCS);
  const pending = groups.filter(g => g.done < g.qty);
  const finished = groups.filter(g => g.done > 0);

  const enhBranch = pmEnhBranchSet(tab.tree); // 強化寵物的公式：紫色底色
  const doneInput = (g) => `<input type="number" class="pm-qty-input pm-made-input" min="0" max="${g.qty}" value="${g.done}" title="${I18N.tA('pm.045')}">`;
  const stepHtml = (g, isDoneArea) => `
    <div class="pm-step ${isDoneArea ? 'done' : ''} ${enhBranch.has(g.node.path) ? 'enh-step' : ''}" data-key="${escapeHtml(g.key)}">
      ${pmPetCellHtml(g.a)}
      <span class="pm-op">+</span>
      ${pmPetCellHtml(g.b)}
      <span class="pm-op">→</span>
      ${pmPetCellHtml(g.node, true)}
      <div class="pm-step-side">
        ${isDoneArea
          ? (g.qty > 1 ? `<label class="pm-qty-label">${I18N.t('pm.046', {1: doneInput(g), 2: g.qty})}</label>` : `<span class="pm-qty-label">${I18N.t('pm.047', {1: g.done})}</span>`)
          : `<label class="pm-qty-label">${I18N.t('pm.049')}<input type="number" min="1" class="pm-qty-input" value="${g.qty}" title="${I18N.tA('pm.048')}"></label>
             ${g.qty > 1 ? `<label class="pm-progress">${I18N.t('pm.046', {1: doneInput(g), 2: g.qty})}</label>` : ''}`}
        <button class="pm-done-btn ${isDoneArea ? 'undo' : ''}" title="${!isDoneArea ? I18N.t('pm.050') : petMakerCS.needOf[g.node.path] === 0 ? I18N.t('pm.051') : I18N.t('pm.052')}">${isDoneArea ? '↩' : '✔'}</button>
      </div>
    </div>`;

  const workSections = pmGroupsByZone(pending).map(z => ({ cls: 'pm-layer', title: `<div class="pm-layer-title">${pmZoneLabel(z.zone)}</div>`, items: z.groups, html: g => stepHtml(g, false) }))
    .concat([{ cls: 'pm-layer pm-done-area', title: `<div class="pm-layer-title">${I18N.t('pm.054', {1: finished.reduce((s, g) => s + g.done, 0)})}</div>`, items: finished, html: g => stepHtml(g, true), empty: ('<p class="detail-empty">' + I18N.t('pm.053') + '' + '</p>'), done: true }]);

  // 勾選鈕（滑鼠指著寵物時出現）→ 標記／取消已收集、處理完畢
  const keepScroll = (fn) => { const a = work.scrollTop, b = side.scrollTop; fn(); work.scrollTop = a; side.scrollTop = b; };
  const bindWork = (work) => {
  pmBindChecks(work, 'pm-check-btn', tab, petMakerCS, el => pmFindNode(tab.tree, el.closest('.pm-pet').dataset.path), () => keepScroll(renderPetMaker));

  // 性別鈕 → 下拉選單選擇男／女
  work.querySelectorAll('.pm-gender-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      pmOpenGenderMenu(btn);
    });
  });

  // 放大鏡（滑鼠指著寵物時出現）→ 跳到等級需求表的該寵物
  work.querySelectorAll('.pm-find-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const pet = btn.closest('.pm-pet');
      // 已處理的寵物不在等級需求表：改跳到材料清單已完成區的這隻寵物
      if (!pmGotoLevelRow(pet.dataset.path)) pmGotoMaterialRow(pet.dataset.petName);
    });
  });

  // 合成樹鈕（滑鼠指著寵物時出現）→ 跳到合成樹中的同一個位置
  work.querySelectorAll('.pm-jump-btn').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      pmJumpToTreeNode(btn.closest('.pm-pet').dataset.path);
    });
  });

  // 點擊主寵 / 副寵頭像 → 前往該寵物的合成公式（以它為結果的那一筆）
  work.querySelectorAll('.pm-goto-formula').forEach(circle => {
    circle.addEventListener('click', (e) => {
      e.stopPropagation();
      const node = pmFindNode(tab.tree, circle.closest('.pm-pet').dataset.path);
      if (node) pmGotoFormula(pmStepKey(node));
    });
  });

  work.querySelectorAll('.pm-step').forEach(el => {
    const key = el.dataset.key;
    const g = groups.find(x => x.key === key);
    el.querySelector('.pm-done-btn').addEventListener('click', () => {
      pmStepChange(tab, g, el.classList.contains('done') ? -1 : 1, petMakerCS);
      pmCommit(tab);
      renderPetMaker();
    });
    const madeInput = el.querySelector('.pm-made-input');
    if (madeInput) {
      madeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); madeInput.blur(); } });
      madeInput.addEventListener('change', () => {
        const v = parseInt(madeInput.value, 10);
        if (!Number.isInteger(v) || v < 0) { madeInput.value = g.done; return; }
        pmSetStepDone(tab, g, Math.min(v, g.qty));
        pmCommit(tab);
        keepScroll(renderPetMaker);
      });
    }
    const qtyInput = el.querySelector('.pm-qty-input:not(.pm-made-input)');
    if (qtyInput) {
      const applyQty = () => {
        const v = parseInt(qtyInput.value, 10);
        if (Number.isNaN(v) || v < 1) { qtyInput.value = g.qty; return; }
        if (v === g.qty) return;
        tab.qty[key] = v;
        if ((tab.doneCount[key] || 0) > v) tab.doneCount[key] = v;
        pmCommit(tab);
        renderPetMaker();
      };
      qtyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); applyQty(); } });
      qtyInput.addEventListener('blur', applyQty);
    }
  });

  };
  pmLazy(work, workSections, bindWork, 74);

  // 表列區：依層數列出目前頁籤的寵物，等級可編輯（按 Enter 套用）
  const rowHtml = (n) => {
    const li = petMakerLevels[n.path];
    const isRoot = n.path === '0';
    const isSubRoot = view.isSub && n.path === view.prefix; // 子樹根＝上層錨點：等級由上層決定
    if (li.notComputed) { // 上層公式有誤：這隻不推算，沒有可編輯的等級
      return `
      <div class="pm-row">
        <div class="pm-row-name pm-locatable" data-name="${escapeHtml(n.name)}" title="${I18N.tA('pm.057', {1: escapeHtml(petDisplayName(n.name))})}">${escapeHtml(petDisplayName(n.name))}</div>
        <div class="pm-row-range">${li.range.known ? `${li.range.base}～${li.range.max}` : I18N.t('dex.none')}</div>
        <div class="pm-row-orange">${li.missing ? I18N.t('pm.055') : I18N.t('pm.056')}</div>
      </div>`;
    }
    const manual = isRoot ? tab.target != null : li.pinned;
    const actualNote = li.belowBase ? `<div class="pm-row-note">${I18N.t('pm.058', {1: li.rawActual, 2: li.range.base - li.rawActual, 3: li.range.base})}</div>`
      : isRoot && li.actual !== li.level ? `<div class="pm-row-note">${I18N.t('pm.059', {1: li.actual})}</div>`
      : li.levelUp ? `<div class="pm-row-levelup">${I18N.t('pm.060', {1: li.actual, 2: li.level})}</div>`
      : (li.actual !== undefined && li.actual > li.level) ? `<div class="pm-row-note">${I18N.t('pm.061', {1: li.actual})}</div>`
      : (li.actual !== undefined && li.actual < li.level) ? `<div class="pm-row-note">${I18N.t('pm.062', {1: li.actual})}</div>`
      : (li.range.known && li.level < li.range.base) ? `<div class="pm-row-note">${I18N.t('pm.063', {1: li.level, 2: li.range.base - li.level})}</div>` : '';
    const verifyNote = li.childShort ? `<div class="pm-row-note">${I18N.t('pm.064')}</div>` : '';
    const badNote = li.badFormula ? `<div class="pm-row-orange">${I18N.t('pm.065', {1: escapeHtml(li.badFormula.join('」、「'))})}</div>` : '';
    const potionNote = (li.potion ? `<div class="pm-row-levelup">${I18N.t('pm.066', {1: li.range.max})}</div>` : '')
      + (li.dropTrain ? `<div class="pm-row-levelup">${I18N.t('pm.067', {1: li.range.base, 2: li.level})}</div>` : '')
      + (li.overTrain ? `<div class="pm-row-note">${I18N.t('pm.068', {1: li.level, 2: pmTrainMax})}</div>` : '')
      + (pmAssumedLevel(li, n.name) !== undefined ? `<div class="pm-row-levelup">${I18N.t('pm.069', {1: li.level, 2: pmTrainMax})}</div>` : '');
    return `
      <div class="pm-row ${li.warn ? 'warn' : ''}">
        <div class="pm-row-name pm-locatable" data-name="${escapeHtml(n.name)}" title="${I18N.tA('pm.057', {1: escapeHtml(petDisplayName(n.name))})}">${escapeHtml(petDisplayName(n.name))}${pmGenderOf(n.path) ? ` <span class="pm-gender-icon" title="${PM_GENDER_LABEL[pmGenderOf(n.path)]}">${PM_GENDER_SVG[pmGenderOf(n.path)]}</span>` : ''}${isRoot ? (' <span class="pm-tag">' + I18N.t('pm.070') + '' + '</span>') : ''}${isSubRoot ? (' <span class="pm-tag">' + I18N.t('pm.071') + '' + '</span>') : ''}</div>
        <div class="pm-row-range">${li.range.known ? `${li.range.base}～${li.range.max}` : I18N.t('dex.none')}</div>
        ${isSubRoot ? `<div class="pm-level-wrap pm-from-parent" data-path="${n.path}" title="${I18N.tA('pm.072')}">${I18N.t('pm.073', {1: li.level})}</div>` : `<div class="pm-level-wrap ${li.locked ? 'locked' : ''}">
          <input type="number" class="pm-level-input ${manual ? 'manual' : ''}" data-path="${n.path}" data-current="${li.level}" value="${li.level}" ${li.locked ? 'readonly' : ''} title="${li.locked ? I18N.t('pm.074') : isRoot ? I18N.t('pm.075') : I18N.t('pm.076') + (li.range.known ? (n.children.length !== 2 ? I18N.t('pm.077', {1: pmLeafCap(li.range), 2: pmTrainMax}) : I18N.t('pm.078', {1: pmTrainMax})) : '')}">
          ${isRoot ? '' : pmLockedAncestor(tab, n.path)
            ? `<button class="pm-lock-btn inherited" data-path="${n.path}" disabled title="${I18N.tA('pm.079')}">🔒</button>`
            : `<button class="pm-lock-btn" data-path="${n.path}" title="${li.locked ? I18N.t('pm.080') : I18N.t('pm.081')}">${li.locked ? '🔒' : '🔓'}</button>`}
        </div>`}
        ${actualNote}
        ${verifyNote}
        ${potionNote}
      </div>`;
  };

  const sideSections = depths.map(d => ({ cls: 'pm-side-layer', title: `<div class="pm-layer-title">${I18N.t('pm.082', {1: d})}</div>`, items: byDepth[d].filter(n => !petMakerConsumed.has(n.path)), html: rowHtml })).filter(s => s.items.length);
  const bindSide = (side) => {

  // 點擊寵物名稱 → 定位到左區
  side.querySelectorAll('.pm-locatable').forEach(el => {
    el.addEventListener('click', () => pmLocatePet(el.dataset.name));
  });

  // 鎖定 / 解除鎖定等級
  side.querySelectorAll('.pm-lock-btn').forEach(btn => {
    btn.addEventListener('mousedown', (e) => e.preventDefault()); // 不讓輸入框失去焦點時誤套用
    btn.addEventListener('click', () => {
      pmToggleLevelLock(tab, btn.dataset.path);
      pmCommit(tab);
      renderPetMaker();
    });
  });

  // 按 Enter：套用等級並立即重新推算，標示該列並保留游標
  side.querySelectorAll('.pm-level-input').forEach(input => {
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        pmApplyAndRefocus(input);
      }
    });
  });
  };
  side._q = '';
  side._src = sideSections.reduce((s, x) => s + x.items.length, 0) > PM_LAZY_MIN ? { sections: sideSections, bind: bindSide } : null;
  pmLazy(side, sideSections, bindSide, 34);
  [work, side].forEach(l => { if (l._lazy) l._rowH = null; else pmFastRows(l); });
}

let pmMatScope = 'current'; // 材料清單範圍：'current'＝目前頁籤的群組；'all'＝所有做寵頁籤
// 材料清單的範圍：[{ calc, cs, key, lv, top }]（一棵樹一筆）
// tree：只算這個範圍（子樹材料管理器）；不給＝目前頁籤整棵或所有頁籤
function pmMatParts(tab, groupCS, tree = null) {
  if (tree) return [{ calc: tab, cs: groupCS, key: '', lv: petMakerLevels, top: tree }];
  if (pmMatScope !== 'all') return [{ calc: tab, cs: groupCS || pmCheckState(tab), key: '', lv: petMakerLevels, top: tab.tree }];
  // 每棵主樹（含接在上面的子樹）各自計算；子樹併在主樹裡，不重複計
  return pmTabsInGroupOrder().filter(pm => !(synthTabOfPm(pm) || {}).parentId).map((pm, i) => {
    const calc = pmGroupCalc(pm);
    return { calc, cs: pmCheckState(calc), key: `${i}:`, lv: pmComputeLevels(calc), top: calc.tree };
  });
}

// 要列入材料清單的最下層寵物：{ path（不重複的鍵）, name, w, gender, remain }
function pmMatLeaves(parts) {
  // assumedLv：假定等級（需另外合成），材料清單加註；目前頁籤沿用畫面已算好的 petMakerLevels（renderPetMaker 以同一個 tab 計算）
  return parts.flatMap(({ calc, cs, key, lv, top }) => pmAllNodes(top).filter(n => n.path !== top.path && n.children.length === 0)
    .map(n => ({ path: key + n.path, name: n.name, w: n.w || 1, gender: (calc.gender || {})[n.path], remain: pmRemainOf(cs, n), assumedLv: lv && pmAssumedLevel(lv[n.path], n.name) })));
}

// 強化石：total＝範圍內的強化寵物（含目標自己）總共要幾個；used＝已經做好的強化寵物用掉的
// 位置的隻數 w 是本體隻數，除以倍數才是強化寵物的隻數；本體沒湊滿一隻強化寵物的不算用掉
function pmStoneCount(parts) {
  let used = 0, total = 0;
  parts.forEach(({ calc, cs, top }) => pmAllNodes(top).forEach(n => {
    const e = petEnhance(n.name);
    if (!e) return;
    total += (n.w || 1) / e.mult * e.stones;
    used += Math.floor(pmSlotState(calc, n, cs).on / e.mult) * e.stones;
  }));
  return { used, total };
}

// 材料清單：只列出合成樹最下層的主副寵（沒有再往下展開的寵物），同名合併（不分等級）並顯示數量；
// 已處理（勾選、已完成公式用掉）的寵物移到最下方的「已完成」區；點名稱定位到左區
function renderPetMakerMaterials(tab, groupCS, sub = null) { // sub：{ list, tree, total, stone, search }＝子樹材料管理器
  const list = sub ? sub.list : document.getElementById('petmaker-mat-list');
  const stoneEl = sub ? sub.stone : document.getElementById('petmaker-mat-stone');
  if (!tab) { list.innerHTML = ''; stoneEl.classList.add('hidden'); return; }
  const parts = pmMatParts(tab, groupCS, sub && sub.tree);
  const leaves = pmMatLeaves(parts);
  const stone = pmStoneCount(parts);
  stoneEl.classList.toggle('hidden', !stone.total); // 沒有強化寵物就不顯示
  stoneEl.classList.toggle('full', stone.used >= stone.total);
  stoneEl.title = I18N.t('mat.stone.title', {1: UPGRADE_STONE.name, 2: stone.used, 3: stone.total});
  stoneEl.innerHTML = `<img src="${UPGRADE_STONE.icon}" alt="${I18N.tA('mat.stone.alt')}" onerror="this.replaceWith('石')">${stone.used}/${stone.total}`;
  const genders = Object.fromEntries(leaves.map(n => [n.path, n.gender]));
  const countOf = (wOf, assumedOf) => pmCountPets(leaves, genders, wOf, assumedOf);
  // 部分勾選的寵物：已勾的隻數算在已完成區，其餘留在清單；還沒完成的假定等級寵物加註「需另外合成到 Lv.X」
  const items = countOf(n => n.remain, n => n.assumedLv);
  const doneItems = countOf(n => n.w - n.remain);
  const total = items.reduce((s, p) => s + p.count, 0);
  const doneTotal = doneItems.reduce((s, p) => s + p.count, 0);
  (sub ? sub.total : document.getElementById('petmaker-mat-total')).textContent = I18N.t('pm.083', {1: items.length, 2: total});
  const rowHtml = (p, done) => {
    const m = nameToMonsterMap[p.name.toLowerCase()];
    return `
      <div class="pm-mat-row ${done ? 'done' : ''}" data-name="${escapeHtml(p.name)}">
        <div class="tree-node-circle pm-mat-circle ${m && m.dropable ? 'dropable' : ''}">
          <img src="${m ? m.img : 'database/photo/class/dragon.gif'}" onerror="this.src='database/photo/class/dragon.gif'">
        </div>
        <div class="pm-mat-name pm-locatable" title="${I18N.tA('pm.084', {1: p.base, 2: escapeHtml(petDisplayName(p.name))})}"><span class="pm-mat-base">${p.base}</span> ${escapeHtml(petDisplayName(p.name))}</div>
        <div class="pm-mat-count">${pmGenderCountHtml(p)}</div>
        ${!done && p.assumed ? `<div class="pm-mat-note">${pmAssumedNote(p.assumed)}</div>` : ''}
      </div>`;
  };
  list.innerHTML = items.map(p => rowHtml(p, false)).join('') + `
    <div class="pm-mat-done-title" ${sub ? '' : 'id="petmaker-mat-done"'}>${I18N.t('fusion.058', {1: doneItems.length, 2: doneTotal})}</div>
    ${doneItems.map(p => rowHtml(p, true)).join('')}`;
  list.querySelectorAll('.pm-mat-name').forEach(el => {
    el.addEventListener('click', () => pmLocateMaterial(el.closest('.pm-mat-row').dataset.name));
  });
  if (sub) pmApplyMatFilter(list, sub.search); else pmApplyMatFilter();
}

// 材料清單點寵物：定位到左區；目前頁面沒有時，切到有這隻寵物的頁籤（同群組優先；「所有頁籤」時再找其他群組）
function pmLocateMaterial(name) {
  pmLocatePet(name, true);
  if (pmLocate || pmPane === 'nav') return;
  const others = pmMatScope === 'all' ? pmTabsInGroupOrder().filter(pm => !(synthTabOfPm(pm) || {}).parentId) : [];
  if (!others.length) return;
  const from = petMakerActiveId;
  for (const pm of others) {
    if (pm.id === from) continue;
    petMakerActiveId = pm.id;
    renderPetMaker();
    pmLocatePet(name, true);
    if (pmLocate) return;
  }
  petMakerActiveId = from;
  renderPetMaker();
}

// 材料數量：有設定性別時分別顯示 ♂×n ♀×n，未設定的顯示 ×n
function pmGenderCountHtml(p) {
  if (!p.M && !p.F) return `×${p.count}`;
  return [['M', p.M], ['F', p.F]].filter(([, c]) => c).map(([g, c]) => `<span class="pm-gender-count">${PM_GENDER_SVG[g]}×${c}</span>`).join('')
    + (p.none ? `<span class="pm-gender-count" title="${I18N.tA('pm.085')}">×${p.none}</span>` : '');
}

// 材料清單：依名稱篩選（與等級需求表相同邏輯）
function pmApplyMatFilter(list = document.getElementById('petmaker-mat-list'), input = document.getElementById('petmaker-mat-search')) {
  const q = input.value.trim().toLowerCase();
  let shown = 0;
  list.querySelectorAll('.pm-mat-row').forEach(row => {
    const hit = !q || row.dataset.name.toLowerCase().includes(q) || petAliasHit(row.dataset.name, q) || petDisplayAliasHit(petDisplayName(row.dataset.name), q);
    row.classList.toggle('hidden', !hit);
    if (hit) shown++;
  });
  list.querySelector('.pm-side-empty')?.remove();
  if (q && !shown) list.insertAdjacentHTML('beforeend', ('<div class="pm-side-empty">' + I18N.t('fusion.001') + '' + '</div>'));
}

// 等級需求表：依名稱篩選（不分大小寫，重新推算後保留搜尋條件）
function pmApplySideFilter(side = document.getElementById('petmaker-pet-list'), input = document.getElementById('petmaker-pet-search')) {
  const q = input.value.trim().toLowerCase();
  if (side._src && side.childElementCount) return pmLazyFilter(side, q, ('<div class="pm-side-empty">' + I18N.t('fusion.001') + '' + '</div>'));
  side.querySelectorAll('.pm-side-layer').forEach(layer => {
    let shown = 0;
    layer.querySelectorAll('.pm-row').forEach(row => {
      const rn = row.querySelector('.pm-row-name').dataset.name;
      const hit = !q || rn.toLowerCase().includes(q) || petAliasHit(rn, q) || petDisplayAliasHit(petDisplayName(rn), q);
      row.classList.toggle('hidden', !hit);
      if (hit) shown++;
    });
    layer.classList.toggle('hidden', shown === 0);
  });
  side.querySelector('.pm-side-empty')?.remove();
  if (q && !side.querySelector('.pm-side-layer:not(.hidden)')) {
    side.insertAdjacentHTML('beforeend', ('<div class="pm-side-empty">' + I18N.t('fusion.001') + '' + '</div>'));
  }
}

// -------------------------------------------------------------
// 做寵神器：警示（紅字：合不出需求或超出範圍；練等提醒＝黃色：需練等、使用上限藥水、假定等級）
// 紅字／公式有誤 → 跳到該寵物的等級欄手動調整；練等提醒 → 跳到左區的寵物
// -------------------------------------------------------------
// 已處理的寵物路徑（已完成公式的主副寵、勾選的寵物與其下方），見 pmCheckState
let petMakerConsumed = new Set();
let petMakerCS = null; // 目前頁籤的 pmCheckState（勾選格顯示用）

function pmAlertList(tab, levels) {
  const list = [];
  pmAllNodes(tab.tree).forEach(n => {
    if (petMakerConsumed.has(n.path)) return;
    const li = levels[n.path];
    if (!li || li.notComputed) return; // 上層公式有誤時下方不推算：不產生警示（找不到的材料在表列區標示）
    const isRoot = n.path === '0';
    const base = { path: n.path, name: n.name, level: li.level, depth: n.path.split('-').length };
    if (li.badFormula) {
      list.push({ ...base, type: 'orange', msg: I18N.t('pm.086', {1: li.badFormula.join('」、「')}) });
    }
    if (pmAssumedLevel(li, n.name) !== undefined && li.level > pmTrainMax) { // 剛好初等又能捕捉的不提醒（見 pmAssumedLevel）
      list.push({ ...base, type: 'yellow', msg: I18N.t('pm.087', {1: li.level, 2: pmTrainMax}) });
    }
    if (li.warn) {
      const msg = !li.range.known ? I18N.t('pm.088')
        : li.belowBase ? I18N.t('pm.058', {1: li.rawActual, 2: li.range.base - li.rawActual, 3: li.range.base})
        : isRoot && li.actual !== li.level ? I18N.t('pm.059', {1: li.actual})
        : li.actual !== undefined && li.actual < li.level ? I18N.t('pm.062', {1: li.actual})
        : li.actual !== undefined && li.actual > li.level ? I18N.t('pm.061', {1: li.actual})
        : li.level < li.range.base ? I18N.t('pm.063', {1: li.level, 2: li.range.base - li.level})
        : li.overTrain ? I18N.t('pm.068', {1: li.level, 2: pmTrainMax})
        : I18N.t('pm.089', {1: li.range.base, 2: li.range.max});
      list.push({ ...base, type: 'red', msg: msg + (li.childShort ? I18N.t('pm.090') : '') });
    }
    if (li.levelUp) list.push({ ...base, type: 'yellow', msg: I18N.t('pm.060', {1: li.actual, 2: li.level}) });
    if (li.dropTrain) list.push({ ...base, type: 'yellow', msg: I18N.t('pm.067', {1: li.range.base, 2: li.level}) });
    if (li.potion) list.push({ ...base, type: 'yellow', msg: I18N.t('pm.066', {1: li.range.max}) });
  });
  const rank = (t) => (t === 'red' ? 0 : t === 'orange' ? 1 : 2); // 紅字 → 橘字（公式有誤）→ 黃字
  return list.sort((a, b) => (rank(a.type) - rank(b.type)) || a.depth - b.depth);
}

// -------------------------------------------------------------
// 推薦等級：從目前的目標往上找「整棵樹沒有紅字」的目標等級（只看紅字；試算不改動頁籤狀態）
// 手動等級（pinned）、鎖定（locked）照原樣保留，只改目標等級來試
// -------------------------------------------------------------
function pmRedsAtTarget(tab, T, memo) {
  const trial = { ...tab, target: T }; // 複本：不改動頁籤
  const savedConsumed = petMakerConsumed; // pmAlertList 讀取的全域：試算時用這個頁籤正確的值，用完還原
  petMakerConsumed = pmCheckState(tab).processed;
  try {
    const lv = pmComputeLevels(trial, memo);
    return pmAlertList(trial, lv).filter(a => a.type === 'red');
  } finally {
    petMakerConsumed = savedConsumed;
  }
}

function pmRecommendTarget(tab) {
  const r = pmPetRange(tab.tree.name);
  const cur = tab.target != null ? Math.max(tab.target, r.base) : r.base;
  const memo = {}; // 這次試算共用：只有目標等級變動，分支的推算可重用
  const curReds = pmRedsAtTarget(tab, tab.target, memo);
  if (!curReds.length) return { kind: 'current', target: cur };
  let best = null;
  for (let T = cur; T <= r.max; T++) {
    const reds = T === cur ? curReds : pmRedsAtTarget(tab, T, memo);
    if (!reds.length) return { kind: 'found', target: T }; // 由低到高，第一個無紅字的就是最低的推薦
    if (!best || reds.length < best.reds.length) best = { target: T, reds }; // 紅字最少（同數量取較低）
  }
  if (!best) return { kind: 'none', target: cur, reds: curReds }; // 目標超過範圍：不試算
  return { kind: 'none', target: best.target, reds: best.reds };
}

function renderPetMakerRecommend(res, ms) {
  const panel = document.getElementById('pm-recommend-panel');
  const timing = `<div class="pm-rec-time">${I18N.t('pm.091', {1: ms})}</div>`;
  let body;
  if (res.kind === 'current') {
    body = `<div class="pm-rec-msg">${I18N.t('pm.092')}</div>`;
  } else if (res.kind === 'found') {
    body = `<div class="pm-rec-msg">${I18N.t('pm.093', {1: res.target})}</div>
      <button class="btn-export pm-rec-apply" data-target="${res.target}">${I18N.t('pm.094')}</button>`;
  } else {
    const list = res.reds.slice(0, 5).map(a => `<div class="pm-alert-msg red">${escapeHtml(petDisplayName(a.name || ''))} ${escapeHtml(a.msg)}</div>`).join('');
    const more = res.reds.length > 5 ? `<div class="pm-rec-msg">${I18N.t('pm.095', {1: res.reds.length - 5, 2: res.reds.length})}</div>` : '';
    body = `<div class="pm-rec-msg">${I18N.t('pm.096', {1: res.target, 2: res.reds.length})}</div>
      ${list}${more}
      <button class="btn-export pm-rec-apply" data-target="${res.target}">${I18N.t('pm.097', {1: res.target})}</button>`;
  }
  panel.innerHTML = body + timing;
  panel.classList.remove('hidden');
  panel.querySelectorAll('.pm-rec-apply').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const tab = pmActiveTab();
      if (!tab) return;
      tab.target = Number(el.dataset.target); // 套用：只改目標等級，手動等級保留（與試算一致）
      panel.classList.add('hidden');
      renderPetMaker();
    });
  });
}

function runPetMakerRecommend(btn) {
  pmViewCached = null;
  const view = pmActiveView();
  const tab = view && !view.isSub ? view.calc : null; // 群組的紅字（含所有子樹）
  if (!tab || !tab.tree) { btn.disabled = false; btn.innerHTML = ('<i class="bi bi-magic"></i> <span data-i18n="pm.098">' + I18N.t('pm.098') + '' + '</span>'); return; }
  const t0 = performance.now();
  const res = pmRecommendTarget(tab);
  renderPetMakerRecommend(res, Math.round(performance.now() - t0));
  btn.disabled = false;
  btn.innerHTML = ('<i class="bi bi-magic"></i> <span data-i18n="pm.098">' + I18N.t('pm.098') + '' + '</span>');
}

function renderPetMakerAlerts(tab) {
  const btn = document.getElementById('btn-petmaker-alerts');
  const panel = document.getElementById('petmaker-alert-panel');
  const list = tab ? pmAlertList(tab, petMakerLevels) : [];
  const reds = list.filter(a => a.type === 'red'), oranges = list.filter(a => a.type === 'orange'), yellows = list.filter(a => a.type === 'yellow');
  document.getElementById('petmaker-alert-count').textContent = list.length;
  btn.classList.toggle('has-red', reds.length > 0);
  btn.classList.toggle('has-yellow', !reds.length && (oranges.length > 0 || yellows.length > 0));

  const itemHtml = (a) => `
    <button class="pm-alert-item ${a.type}" data-path="${a.path}">${I18N.t('pm.101', {1: a.depth, 2: a.level, 3: escapeHtml(petDisplayName(a.name))})}<span class="pm-alert-msg">${escapeHtml(a.msg)}</span>
      ${a.type === 'orange' ? `<span class="pm-alert-actions"><span class="pm-alert-act" data-act="synth" data-path="${a.path}">${I18N.t('pm.099')}</span><span class="pm-alert-act" data-act="formula" data-path="${a.path}">${I18N.t('pm.100')}</span></span>` : ''}
    </button>`;
  const alertHead = (x) => (x === reds ? `<div class="pm-alert-group red">${I18N.t('pm.103', {1: reds.length})}</div>` : x === oranges ? `<div class="pm-alert-group orange">${I18N.t('pm.104', {1: oranges.length})}</div>` : `<div class="pm-alert-group yellow">${I18N.t('pm.105', {1: yellows.length})}</div>`);
  const drawAlerts = () => {
  panel.innerHTML = !list.length ? ('<div class="pm-alert-empty">' + I18N.t('pm.102') + '' + '</div>')
    : (reds.length ? `<div class="pm-alert-group red">${I18N.t('pm.103', {1: reds.length})}</div>${reds.map(itemHtml).join('')}` : '')
    + (oranges.length ? `<div class="pm-alert-group orange">${I18N.t('pm.104', {1: oranges.length})}</div>${oranges.map(itemHtml).join('')}` : '')
    + (yellows.length ? `<div class="pm-alert-group yellow">${I18N.t('pm.105', {1: yellows.length})}</div>${yellows.map(itemHtml).join('')}` : '');
  };
  const bind = (root) => {
  root.querySelectorAll('.pm-alert-item').forEach(el => {
    el.addEventListener('click', () => {
      panel.classList.add('hidden');
      // 練等提醒：停在左區有「合成後升級／使用上限藥水」標示的那一格
      if (el.classList.contains('yellow')) pmGotoPath(el.dataset.path, false, '.pm-pet-levelup');
      else pmGotoLevelRow(el.dataset.path);
    });
  });
  // 橘色警告的按鈕：「切到合成樹」跳到所在頁籤；「換公式」留在目前頁面直接開換公式視窗（面板保持開啟）
  root.querySelectorAll('.pm-alert-act').forEach(el => {
    el.addEventListener('click', (e) => {
      e.stopPropagation(); // 不要觸發外層按鈕（那會跳到等級欄）
      if (el.dataset.act === 'formula') { pmOpenFormula(tab, el.dataset.path); return; }
      panel.classList.add('hidden');
      pmJumpToSynth(tab, el.dataset.path);
    });
  });
  };
  if (list.length <= PM_LAZY_MIN) { panel._lazy?.io.disconnect(); panel._lazy = null; drawAlerts(); bind(panel); }
  else pmLazy(panel, [reds, oranges, yellows].filter(x => x.length).map(x => ({ cls: 'pm-alert-chunks', title: alertHead(x), items: x, html: itemHtml })), bind, 52);
}

// 做寵清單中的位置 → 擁有它公式的合成樹頁籤與該頁籤中的路徑（子樹錨點的公式在子樹根）
function pmSynthPosition(pm, path) {
  const view = pmViewCached;
  if (view && view.calc.members) {
    const m = view.calc.members[pmOwnerIndex(view.calc.members, 'qty', path)];
    pm = m.pm;
    path = '0' + path.slice(m.prefix.length);
  }
  const synth = synthTabOfPm(pm);
  return synth ? { synth, path } : null;
}

// 公式有誤的寵物 → 切到它所在的合成樹（子樹會開浮動視窗）
function pmJumpToSynth(pm, path) {
  const pos = pmSynthPosition(pm, path);
  if (!pos) return;
  document.querySelector('.nav-btn[data-tab="fusion"]').click();
  switchSynthTab(pos.synth.id);
}

// 做寵清單的位置 → 合成樹上的同一個位置（置中並標示幾秒；不出現定位列）
function pmJumpToTreeNode(path) {
  const view = pmActiveView();
  if (!view) return;
  let pm = view.pm, local = path;
  if (view.calc.members) {
    const m = view.calc.members[pmOwnerIndex(view.calc.members, 'checked', path)]; // 子樹接點本身畫在上層
    pm = m.pm;
    local = '0' + path.slice(m.prefix.length);
  }
  const synth = synthTabOfPm(pm);
  if (!synth) return;
  const root = synthRootOf(synth);
  const all = synthScopeNodes(root.id);
  const target = all.find(h => h.tabId === synth.id && h.path === local);
  if (!target) { showAppDialog(I18N.t('pm.106')); return; }
  document.querySelector('.nav-btn[data-tab="fusion"]').click();
  switchSynthTab(root.id);
  groupLocate = { petName: target.name, scopeId: root.id, hits: [target], index: 0 };
  showGroupHit();
  groupLocate = null;
  // 只留黃框：收起定位列，黃框幾秒後消失
  const markOnly = () => {
    const el = treeNodesContainer.querySelector('.tree-node-element.locate');
    treeLocate = null;
    canvasEl('tree-locate-nav').classList.add('hidden');
    if (el) setTimeout(() => {
      const nav = el.closest('#sub-window') ? 'subwin-tree-locate-nav' : 'tree-locate-nav';
      if (document.getElementById(nav).classList.contains('hidden')) el.classList.remove('locate'); // 期間使用者開始搜尋定位就不動
    }, JUMP_MARK_MS);
  };
  if (synth.parentId) inSubWinCanvas(markOnly); else markOnly();
}
const JUMP_MARK_MS = 5000;

// 不離開做寵神器，直接打開換公式視窗；套用後同步該群組並重畫做寵神器（警示與計算結果立即更新）。回傳是否有開啟
function pmOpenFormula(pm, path) {
  const pos = pmSynthPosition(pm, path);
  if (!pos) return false;
  let node = synthTreeData(pos.synth);
  for (const seg of pos.path.split('-').slice(1)) node = node && node.children[Number(seg)];
  if (!node || !node.hasFormula) { showAppDialog(I18N.t('pm.107')); return false; }
  openFormulaModal(node.petName, node.nodePath, node.selectedFormulaIndex, node.formulaGroups, pos.synth.id, (tab) => {
    const keep = petMakerActiveId;
    syncPetMakerFromSynthesis(tab);
    if (petMakerTabs.some(t => t.id === keep)) petMakerActiveId = keep;
    pmViewCached = null;
    renderSynthesisTabs();
    renderMaterialSummary();
    renderPetMaker();
  });
  return true;
}

// 跳到右區該寵物的等級欄：捲動到清單中央、標示並選取輸入框
// 材料清單：捲到這隻寵物的那一列並標示（已處理的優先找已完成區）
function pmGotoMaterialRow(name) {
  const list = pmBox('mat');
  const rows = [...list.querySelectorAll('.pm-mat-row')].filter(r => r.dataset.name === name);
  const row = rows.find(r => r.classList.contains('done')) || rows[0];
  if (!row) {
    showAppDialog(I18N.t('pm.108', {1: petDisplayName(name)}));
    return false;
  }
  pmBox('mat', true);
  if (row.classList.contains('hidden')) { // 被搜尋條件隱藏時先清除搜尋
    pmSearchBox('mat').value = '';
    pmApplyMatFilter(list, pmSearchBox('mat'));
  }
  list.querySelectorAll('.pm-mat-row.alert-hit').forEach(el => el.classList.remove('alert-hit'));
  row.classList.add('alert-hit');
  const r = row.getBoundingClientRect(), lr = list.getBoundingClientRect();
  list.scrollTop += (r.top + r.height / 2) - (lr.top + lr.height / 2);
  return true;
}

function pmGotoLevelRow(path) {
  const list = pmBox('side');
  pmLazyRow(list, path);
  const input = list.querySelector(`.pm-level-input[data-path="${path}"]`)
    || list.querySelector(`.pm-from-parent[data-path="${path}"]`); // 子樹根沒有輸入框
  if (!input) return false;
  pmBox('side', true);
  const row = input.closest('.pm-row');
  if (row.classList.contains('hidden')) { // 被搜尋條件隱藏時先清除搜尋
    pmSearchBox('side').value = '';
    pmApplySideFilter(list, pmSearchBox('side'));
  }
  list.querySelectorAll('.pm-row.alert-hit').forEach(el => el.classList.remove('alert-hit'));
  row.classList.add('alert-hit');
  const r = row.getBoundingClientRect(), lr = list.getBoundingClientRect();
  list.scrollTop += (r.top + r.height / 2) - (lr.top + lr.height / 2);
  if (input.select) { input.focus(); input.select(); }
  return true;
}

// -------------------------------------------------------------
// 儲存檔案：內容依做寵神器（PDF：頁籤為第一層書籤、各層為第二層書籤；Excel：CSV），
// 兩種格式都內嵌合成樹與做寵神器的還原資料
// -------------------------------------------------------------
// 預設檔名（不含副檔名）：頁籤名稱，多個頁籤為「N個頁籤」
function pmDefaultExportName(tabs) {
  return (tabs.length === 1 ? String(tabs[0].title) : I18N.t('pm.109', {1: tabs.length})).replace(/[\\/:*?"<>|]/g, '_');
}

// 使用者輸入的檔名：去掉 Windows 不允許的字元與結尾的點、空白；空白時用預設檔名
function pmCleanExportName(name, tabs) {
  const cleaned = String(name || '').replace(/[\\/:*?"<>|]/g, '_').replace(/[. ]+$/, '').trim().slice(0, 150);
  return cleaned || pmDefaultExportName(tabs);
}

function openPetMakerExportModal() {
  if (!petMakerTabs.length) { showAppDialog(I18N.t('save.err.notree')); return; }
  document.getElementById('petmaker-export-tabs').innerHTML = petMakerTabs.filter(t => !(synthTabOfPm(t) || {}).parentId).map(t => `
    <label><input type="checkbox" value="${t.id}" ${t.id === petMakerActiveId ? 'checked' : ''}> ${escapeHtml(t.title)}</label>
  `).join('');
  // 檔名：預設依勾選的頁籤；使用者改過之後就不再自動更新
  const nameInput = document.getElementById('petmaker-export-name');
  nameInput.dataset.edited = '';
  pmUpdateExportName();
  document.getElementById('petmaker-export-overlay').classList.remove('hidden');
}

function pmExportSelectedTabs() {
  const ids = [...document.querySelectorAll('#petmaker-export-tabs input:checked')].map(i => i.value);
  return petMakerTabs.filter(t => ids.includes(t.id));
}

function pmUpdateExportName() {
  const nameInput = document.getElementById('petmaker-export-name');
  const tabs = pmExportSelectedTabs();
  if (!nameInput.dataset.edited && tabs.length) nameInput.value = pmDefaultExportName(tabs);
  const format = (document.querySelector('input[name="save_format_opt"]:checked') || {}).value;
  document.getElementById('petmaker-export-ext').textContent = '.json / .pdf';
}

function closePetMakerExportModal() {
  document.getElementById('petmaker-export-overlay').classList.add('hidden');
}

// PDF：第 1 頁封面（左上程式名稱＋圖示、中間檔案名稱、右下建立時間）、第 2 頁目錄（各頁籤的章節與頁碼，可點擊跳轉），
// 接著每個頁籤：
//   1. 材料清單（左）＋蛋寵清單（右）並列（只列尚未完成的數量；蛋寵＝只能掉落、沒有合成公式的寵物）
//   2. 新的一頁：合成公式（待完成依等級區分＋已完成）→ 成本表（材料清單 × 價格表售價）→ 總成本（目錄與書籤可直接跳到）
// （合成樹圖已移除，使用者決定）
// 分頁在轉 PDF 的視窗裡由頁面內的程式完成（表格跨頁時重複表頭），所以目錄頁碼與頁尾頁碼是實際頁數
const PDF_APP_ICON = `<svg xmlns="http://www.w3.org/2000/svg" class="cover-icon" fill="#1f3a5f" viewBox="0 0 16 16">
  <path d="M11.5 6.027a.5.5 0 1 1-1 0 .5.5 0 0 1 1 0m-1.5 1.5a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1m2.5-.5a.5.5 0 1 1-1 0 .5.5 0 0 1 1 0m-1.5 1.5a.5.5 0 1 0 0-1 .5.5 0 0 0 0 1m-6.5-3h1v1h1v1h-1v1h-1v-1h-1v-1h1z"/>
  <path d="M3.051 3.26a.5.5 0 0 1 .354-.613l1.932-.518a.5.5 0 0 1 .62.39c.655-.079 1.35-.117 2.043-.117.72 0 1.443.041 2.12.126a.5.5 0 0 1 .622-.399l1.932.518a.5.5 0 0 1 .306.729q.211.136.373.297c.408.408.78 1.05 1.095 1.772.32.733.599 1.591.805 2.466s.34 1.78.364 2.606c.024.816-.059 1.602-.328 2.21a1.42 1.42 0 0 1-1.445.83c-.636-.067-1.115-.394-1.513-.773-.245-.232-.496-.526-.739-.808-.126-.148-.25-.292-.368-.423-.728-.804-1.597-1.527-3.224-1.527s-2.496.723-3.224 1.527c-.119.131-.242.275-.368.423-.243.282-.494.575-.739.808-.398.38-.877.706-1.513.773a1.42 1.42 0 0 1-1.445-.83c-.27-.608-.352-1.395-.329-2.21.024-.826.16-1.73.365-2.606.206-.875.486-1.733.805-2.466.315-.722.687-1.364 1.094-1.772a2.3 2.3 0 0 1 .433-.335l-.028-.079zm2.036.412c-.877.185-1.469.443-1.733.708-.276.276-.587.783-.885 1.465a14 14 0 0 0-.748 2.295 12.4 12.4 0 0 0-.339 2.406c-.022.755.062 1.368.243 1.776a.42.42 0 0 0 .426.24c.327-.034.61-.199.929-.502.212-.202.4-.423.615-.674.133-.156.276-.323.44-.504C4.861 9.969 5.978 9.027 8 9.027s3.139.942 3.965 1.855c.164.181.307.348.44.504.214.251.403.472.615.674.318.303.601.468.929.503a.42.42 0 0 0 .426-.241c.18-.408.265-1.02.243-1.776a12.4 12.4 0 0 0-.339-2.406 14 14 0 0 0-.748-2.295c-.298-.682-.61-1.19-.885-1.465-.264-.265-.856-.523-1.733-.708-.85-.179-1.877-.27-2.913-.27s-2.063.091-2.913.27"/>
</svg>`;

const PDF_CN_NUM = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二', '十三', '十四', '十五', '十六', '十七', '十八', '十九', '二十'];

function pmBuildPdfHtml(tabs, filename) {
  const imgSrc = (name) => {
    const m = nameToMonsterMap[name.toLowerCase()];
    return m ? new URL(m.img.split('/').map(encodeURIComponent).join('/'), document.baseURI).href : ''; // 圖片在程式資料夾內，轉成這個頁面旁邊的完整網址
  };
  const imgTag = (name) => {
    const src = imgSrc(name);
    return src ? `<img src="${escapeHtml(src)}">` : '';
  };
  const petText = (n, levels) => `Lv.${levels[n.path].level} ${escapeHtml(petDisplayName(n.name))}`;

  // 合成公式表（原本的樣式）：主寵＋副寵→結果，每列一個公式；待完成依等級區分，另列已完成
  // tab＝要列公式的部分（主樹或某棵子樹）；calc＝整個群組；heading＝子樹標題（與第一個小標題放在一起，換頁時不分開）
  // 寵物名稱右邊：這隻寵物在上一層公式要用的階具（圖示、名稱、階級）；目標寵物沒有
  const pdfMixItemTag = (n, calc) => {
    const ing = pmMixItemOf(n.path, calc);
    if (!ing) return '';
    const icon = /^https:\/\//.test(ing.mix_item_icon) ? `<img class="mix-icon" src="${escapeHtml(ing.mix_item_icon)}" alt="">` : '';
    const grade = pmMixItemGrade(ing);
    return `<span class="mix-item">${icon}${escapeHtml(ing.mix_item_name)}${grade ? `（${grade}）` : ''}</span>`;
  };

  const formulaSection = (tab, calc, cs, levels, heading = '') => {
    // 寵物名稱右邊：這隻寵物在上一層公式要用的階具（圖示、名稱、階級）；目標寵物沒有
    const mixItemTag = (n) => pdfMixItemTag(n, calc);
    const petCell = (n, isResult = false) => {
      const li = levels[n.path];
      const showLevelUp = isResult && li.levelUp;
      const showActual = isResult && !li.levelUp && li.actual !== undefined && li.actual !== li.level;
      const showReal = !isResult && li.real !== li.level;
      const showAssumed = !isResult && pmAssumedLevel(li, n.name) !== undefined; // 假定等級：下層未展開，需另外合成到此等級
      return `<td class="${li.warn ? 'warn' : ''}">${imgTag(n.name)} Lv.${showActual ? li.actual : showReal ? li.real : li.level} ${escapeHtml(petDisplayName(n.name))}${mixItemTag(n)}${showReal ? I18N.t('pdf.001', {1: li.level}) : ''}${showActual ? I18N.t('pdf.002', {1: li.level}) : ''}${showLevelUp ? I18N.t('pdf.003', {1: li.actual}) : ''}${!isResult && li.potion ? I18N.t('pdf.004') : ''}${showAssumed ? ('<span class="anote">' + I18N.t('pdf.005') + '' + '</span>') : ''}</td>`;
    };
    const stepCells = (n) => `${petCell(n.children[0])}<td class="op">+</td>${petCell(n.children[1])}<td class="op">→</td>${petCell(n, true)}`;
    const groupTable = (gs, countLabel, countOf) => `<table class="split steps"><thead><tr><th>${I18N.t('pdf.006')}</th><th></th><th>${I18N.t('pdf.007')}</th><th></th><th>${I18N.t('pdf.008')}</th><th class="cnt">${countLabel}</th></tr></thead><tbody>${gs.map(g =>
      `<tr>${stepCells(g.node)}<td class="num">${countOf(g)}</td></tr>`).join('')}</tbody></table>`;
    const groups = pmGroupSteps(tab, levels, cs);
    const pendingZones = pmGroupsByZone(groups.filter(g => g.done < g.qty));
    const finished = groups.filter(g => g.done > 0);
    const zoneTitle = (z, zi) => {
      const h = `<h3 class="blk keep">${pmZoneLabel(z.zone)}</h3>`;
      return heading && !zi ? `<div class="blk keep">${heading}${h}</div>` : h;
    };
    return `${heading && !pendingZones.length ? `<div class="blk keep">${heading}</div>` : ''}
      ${pendingZones.map((z, zi) => `${zoneTitle(z, zi)}${groupTable(z.groups, I18N.t('pm.049'), g => `${g.qty - g.done}${g.done ? I18N.t('pdf.009', {1: g.done, 2: g.qty}) : ''}`)}`).join('')}
      ${pendingZones.length ? '' : ('<p class="blk">' + I18N.t('pdf.010') + '' + '</p>')}
      <h3 class="blk keep">${I18N.t('pdf.012')}</h3>
      ${finished.length ? groupTable(finished, I18N.t('pdf.011'), g => g.done) : ('<p class="blk">' + I18N.t('pm.053') + '' + '</p>')}`;
  };

  // 材料收集推薦：左＝最低階的小寵物（要抓或準備的），右＝用它們合上去的寵物（依製作追蹤的推薦順序）；做完的排最下面
  const collectSection = (pm, tab, levels, cs, i) => {
    const plan = trackPlan(pm, tab, levels, cs);
    const lvText = (m) => [...m].sort((a, b) => a[0] - b[0]).map(([l, c]) => `${l}${c > 1 ? `×${c}` : ''}`).join('、');
    const small = new Map();
    pmAllNodes(tab.tree).forEach(n => {
      if (n === tab.tree || n.children.length) return;
      const name = petMaterialName(n.name), w = n.w || 1, left = pmRemainOf(cs, n);
      if (!small.has(name)) {
        const m = nameToMonsterMap[name.toLowerCase()];
        small.set(name, { name, base: pmPetRange(name).base, get: m && m.dropable ? I18N.t('pdf.013') : I18N.t('pdf.014'), need: 0, left: 0, lv: new Map() });
      }
      const e = small.get(name);
      e.need += w;
      e.left += left;
      if (left > 0) e.lv.set(levels[n.path].level, (e.lv.get(levels[n.path].level) || 0) + left);
      const alv = pmAssumedLevel(levels[n.path], n.name);
      if (left > 0 && alv !== undefined) (e.assumed || (e.assumed = new Map())).set(alv, (e.assumed.get(alv) || 0) + left);
    });
    const smalls = [...small.values()].sort((a, b) => !a.left - !b.left || b.left - a.left || a.base - b.base);
    const bigs = trackBuildBatches([plan]).sort((a, b) => !a.left - !b.left || trackOrder(a, b));
    const bigLv = (b) => {
      const m = new Map();
      b.steps.forEach(({ s }) => { const k = trackLeft(s); if (k > 0) m.set(levels[s.key].level, (m.get(levels[s.key].level) || 0) + k); });
      return m;
    };
    const sum = (list, k) => list.reduce((t, e) => t + e[k], 0);
    const sNeed = sum(smalls, 'need'), sLeft = sum(smalls, 'left');
    const bNeed = sum(bigs, 'total'), bLeft = sum(bigs, 'left');
    const pct = (done, all) => all ? Math.floor(100 * done / all) : 100;
    const all = pct(sNeed - sLeft + bNeed - bLeft, sNeed + bNeed);
    const bar = (label, done, total) => `<div class="pg-row"><span>${label}</span><i><b style="width:${pct(done, total)}%"></b></i><em>${I18N.t('pdf.015', {1: done, 2: total, 3: pct(done, total)})}</em></div>`;
    // 左欄窄（讓右欄公式排成一行）：寵物一行、捕捉／初等一行，最後一行左邊是還要的等級、右邊是進度
    const sCell = (e) => e ? `<td class="small ${e.left ? '' : 'done'}">${imgTag(e.name)} ${escapeHtml(petDisplayName(e.name))}<span class="sub">${I18N.t('pdf.017', {1: e.get, 2: e.base})}</span>
      <div class="sl"><span class="lv">${e.left ? `Lv ${lvText(e.lv)}` : I18N.t('pdf.016')}</span><span class="num ${e.left ? '' : 'done'}">${e.left ? `${e.need - e.left}／${e.need}` : '✓'}</span></div>${e.assumed ? `<span class="anote">${pmAssumedNote(e.assumed)}</span>` : ''}</td>` : '<td></td>';
    const recipePet = (n, op = '') => `<span class="rp">${op ? `<i>${op}</i>` : ''}${imgTag(n.name)}${escapeHtml(petDisplayName(n.name))}${pdfMixItemTag(n, tab)}</span>`;
    // 右欄三格合成一格：第一行寵物／還要的等級／進度（對齊表頭），第二行公式用整個右欄寬度排成一行
    const bCell = (b) => b ? `<td colspan="3" class="big ${b.left ? '' : 'done'}"><div class="bl"><span class="bn">${imgTag(b.node.name)} ${escapeHtml(petDisplayName(b.node.name))}</span>
      <span class="lv">${b.left ? lvText(bigLv(b)) : I18N.t('pdf.018')}</span><span class="num ${b.left ? '' : 'done'}">${b.left ? `${b.total - b.left}／${b.total}` : '✓'}</span></div>
      <div class="recipe">${recipePet(b.a)}${recipePet(b.b, '＋')}</div></td>` : '<td colspan="3"></td>';
    const rows = Array.from({ length: Math.max(smalls.length, bigs.length, 1) }, (_, k) => `<tr>${sCell(smalls[k])}<td class="gap"></td>${bCell(bigs[k])}</tr>`).join('');
    return `<h2 id="t${i}-collect" data-newpage class="blk keep">${I18N.t('pdf.021')}</h2>
      <div class="blk progress"><div class="pg-all"><strong>${all}<small>%</small></strong><span>${I18N.t('pdf.022')}</span></div><div class="pg-bars">
        ${bar(I18N.t('pdf.019'), sNeed - sLeft, sNeed)}${bar(I18N.t('pdf.020'), bNeed - bLeft, bNeed)}</div></div>
      <p class="blk lead">${I18N.t('pdf.023')}</p>
      <table class="split collect"><colgroup><col style="width:32mm"><col style="width:3mm"><col><col style="width:18mm"><col style="width:14mm"></colgroup><thead>
        <tr><th>${I18N.t('pdf.024', {1: smalls.length})}</th><th class="gap"></th><th colspan="3">${I18N.t('pdf.025', {1: bigs.length})}</th></tr>
        <tr><th><div class="sl"><span>${I18N.t('pdf.026')}</span><span class="num">${I18N.t('pdf.027')}</span></div></th><th class="gap"></th><th>${I18N.t('pdf.028')}</th><th>${I18N.t('pdf.029')}</th><th>${I18N.t('pdf.027')}</th></tr>
      </thead><tbody>${rows}</tbody></table>`;
  };

  const tabSection = (pm, i) => {
    const tab = pmViewOf(pm).calc; // 有子合成樹時以整個群組計算
    const levels = pmComputeLevels(tab);
    const cs = pmCheckState(tab), processed = cs.processed;
    const allNodes = pmAllNodes(tab.tree).filter(n => !processed.has(n.path));
    const remain = n => pmRemainOf(cs, n);
    // 材料清單：最下層寵物；蛋寵清單：只能掉落、沒有合成公式（做不出來）的寵物；都只算尚未完成的數量
    const mats = pmCountPets(allNodes.filter(n => n !== tab.tree && n.children.length === 0), {}, remain, n => pmAssumedLevel(levels[n.path], n.name));
    const eggs = pmCountPets(allNodes.filter(n => {
      const m = nameToMonsterMap[n.name.toLowerCase()];
      return n !== tab.tree && m && m.dropable && !(m.formula_groups && m.formula_groups.length);
    }), {}, remain);
    const half = (p) => p ? `<td class="num">${p.base}</td><td>${imgTag(p.name)} ${escapeHtml(petDisplayName(p.name))}${p.assumed ? `<span class="anote">${pmAssumedNote(p.assumed)}</span>` : ''}</td><td class="num">${p.count}</td>` : '<td></td><td></td><td></td>';
    const listRows = Array.from({ length: Math.max(mats.length, eggs.length, 1) }, (_, r) =>
      `<tr>${half(mats[r])}<td class="gap"></td>${half(eggs[r])}</tr>`).join('');
    const matTotal = mats.reduce((s, p) => s + p.count, 0), eggTotal = eggs.reduce((s, p) => s + p.count, 0);

    // 成本表：材料清單 × 價格表售價（GP 計算器）
    let costTotal = 0, missing = 0;
    const costRows = mats.map(p => {
      const key = petDisplayName(p.name);
      const has = gpHasPrice(key);
      if (has) costTotal += gpPrices[key] * p.count; else missing++;
      return `<tr><td>${imgTag(p.name)} ${escapeHtml(key)}</td><td class="money">${has ? gpMoneyHtml(gpPrices[key]) : ('<span class="miss">' + I18N.t('pdf.030') + '' + '</span>')}</td><td class="num">${p.count}</td><td class="money">${has ? gpMoneyHtml(gpPrices[key] * p.count) : '—'}</td></tr>`;
    }).join('');

    const root = tab.tree;
    return `
      <h1 id="t${i}" data-newpage class="blk chapter"><span class="chap-no">${I18N.t('pdf.035', {1: (I18N.getLang().startsWith('zh') ? PDF_CN_NUM[i + 1] : 0) || i + 1})}</span>${escapeHtml(tab.title)}<small>${petText(root, levels)}${pmRootQty(root) > 1 ? (" " + I18N.t('pdf.031', {1: pmRootQty(root)})) : ''}</small></h1>
      <h2 id="t${i}-list" class="blk keep">${I18N.t('pdf.036')}</h2>
      <table class="split list"><thead>
        <tr><th colspan="3">${I18N.t('pdf.037', {1: mats.length, 2: matTotal})}</th><th class="gap"></th><th colspan="3">${I18N.t('pdf.038', {1: eggs.length, 2: eggTotal})}</th></tr>
        <tr><th>${I18N.t('pdf.039')}</th><th>${I18N.t('pdf.028')}</th><th>${I18N.t('pm.049')}</th><th class="gap"></th><th>${I18N.t('pdf.039')}</th><th>${I18N.t('pdf.028')}</th><th>${I18N.t('pm.049')}</th></tr>
      </thead><tbody>${listRows}</tbody></table>
      ${collectSection(pm, tab, levels, cs, i)}
      <h2 id="t${i}-formula" data-newpage class="blk keep">${I18N.t('pdf.058')}</h2>
      ${formulaSection(tab.members ? pmShowOf(tab, tab.members[0]) : tab, tab, cs, levels)}${(tab.members || []).slice(1).map(m => {
        const show = pmShowOf(tab, m);
        return formulaSection(show, tab, cs, levels, `<h3 class="subtree-title">${I18N.t('pdf.032', {1: escapeHtml(petDisplayName(show.tree.name))})}</h3>`);
      }).join('')}
      <h2 id="t${i}-cost" class="blk keep">${I18N.t('pdf.040')}</h2>
      <table class="split cost"><thead><tr><th>${I18N.t('pdf.028')}</th><th>${I18N.t('pdf.041')}</th><th>${I18N.t('pm.049')}</th><th>${I18N.t('pdf.042')}</th></tr></thead><tbody>${costRows || ('<tr><td colspan="4">' + I18N.t('pdf.033') + '' + '</td></tr>')}</tbody></table>
      <h3 id="t${i}-total" class="blk cost-total">${I18N.t('pdf.043')}<b>${gpMoneyHtml(costTotal)}</b></h3>
      ${missing ? `<p class="blk miss cost-miss">${I18N.t('pdf.034', {1: missing})}</p>` : ''}`;
  };

  const now = new Date();
  const pad = (v) => String(v).padStart(2, '0');
  const created = `${now.getFullYear()}/${pad(now.getMonth() + 1)}/${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
  const tocEntry = (id, label, cls = '') => `<tr class="${cls}"><td><a href="#${id}"><span>${label}</span></a></td><td class="pg"><a href="#${id}" data-pg="${id}"></a></td></tr>`;
  const docTitle = escapeHtml(filename.replace(/\.pdf$/i, ''));
  const toc = tabs.map((tab, i) => [
    tocEntry(`t${i}`, I18N.t('pdf.044', {1: (I18N.getLang().startsWith('zh') ? PDF_CN_NUM[i + 1] : 0) || i + 1, 2: escapeHtml(tab.title), 3: escapeHtml(petDisplayName(tab.tree.name))}), 'toc-tab'),
    tocEntry(`t${i}-list`, I18N.t('pdf.036'), 'toc-sub'),
    tocEntry(`t${i}-collect`, I18N.t('pdf.021'), 'toc-sub'),
    tocEntry(`t${i}-formula`, I18N.t('pdf.058'), 'toc-sub'),
    tocEntry(`t${i}-cost`, I18N.t('pdf.040'), 'toc-sub'),
    tocEntry(`t${i}-total`, I18N.t('pdf.045'), 'toc-sub')
  ].join('')).join('');

  return `<!DOCTYPE html><html lang="zh-TW"><head><meta charset="UTF-8"><title>${escapeHtml(filename.replace(/\.pdf$/i, ''))}</title>
    <style>
      @page { size: A4; margin: 0; }
      * { box-sizing: border-box; }
      html, body { margin: 0; padding: 0; }
      :root { --ink: #23262d; --soft: #6b6458; --line: #ddd4c2; --gold: #a07c3e; --gold-deep: #7d5f2a; --navy: #1f3a5f; --paper: #fffdf8; --band: #f8f3e8; --warn: #a12d2d; }
      body { font-family: "Noto Serif TC", "PMingLiU", "MingLiU", "Microsoft JhengHei", serif; color: var(--ink); font-size: 11px; line-height: 1.45; }
      .page { width: 210mm; height: 296.5mm; padding: 14mm 14mm 17mm; position: relative; overflow: hidden; break-after: page; background: var(--paper); }
      .page:last-child { break-after: auto; }
      .page-body { height: 100%; overflow: hidden; }
      .page-foot { position: absolute; bottom: 8mm; left: 14mm; right: 14mm; display: flex; justify-content: space-between; padding-top: 4px;
        border-top: 1px solid var(--line); color: var(--soft); font-size: 9.5px; letter-spacing: 0.06em; }
      #src { position: absolute; left: -10000px; top: 0; width: 182mm; }
      /* 封面：雙線框、置中 */
      .cover { height: 100%; position: relative; border: 1px solid var(--gold); outline: 1px solid var(--gold); outline-offset: -5px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center; padding: 0 16mm; }
      .cover-app { position: absolute; top: 12mm; left: 0; right: 0; display: flex; align-items: center; justify-content: center; gap: 8px; font-size: 13px; color: var(--navy); letter-spacing: 0.12em; }
      .cover-icon { width: 24px; height: 24px; }
      .cover-kicker { font-size: 12px; color: var(--gold-deep); letter-spacing: 0.5em; margin-bottom: 14px; }
      .cover-title { font-size: 30px; font-weight: 700; color: var(--navy); line-height: 1.3; word-break: break-all; }
      .cover-rule { width: 46mm; height: 0; border-top: 3px double var(--gold); margin: 16px auto; position: relative; }
      .cover-rule::after { content: "◆"; position: absolute; left: 50%; top: -9px; transform: translateX(-50%); background: var(--paper); color: var(--gold); padding: 0 6px; font-size: 10px; }
      .cover-trees { font-size: 13px; color: var(--ink); line-height: 1.9; }
      .cover-time { position: absolute; bottom: 12mm; left: 0; right: 0; font-size: 11px; color: var(--soft); letter-spacing: 0.08em; }
      /* 標題 */
      h1 { color: var(--navy); font-size: 18px; margin: 0 0 8px; font-weight: 700; }
      h1.chapter { font-size: 22px; padding-bottom: 8px; border-bottom: 3px double var(--gold); margin-bottom: 10px; }
      h1.chapter .chap-no { display: block; font-size: 11px; color: var(--gold-deep); letter-spacing: 0.4em; font-weight: 600; margin-bottom: 2px; }
      h1.chapter small { display: block; font-size: 12.5px; color: var(--soft); font-weight: 500; margin-top: 3px; }
      h1.toc-title { font-size: 22px; letter-spacing: 0.4em; text-align: center; padding-bottom: 8px; border-bottom: 3px double var(--gold); margin-bottom: 8px; }
      h2 { color: var(--navy); font-size: 15px; font-weight: 700; margin: 16px 0 7px; padding-bottom: 4px; border-bottom: 1px solid var(--line); letter-spacing: 0.06em; }
      h2::before { content: "◆"; color: var(--gold); font-size: 10px; margin-right: 7px; vertical-align: 2px; }
      h3 { font-size: 12.5px; margin: 10px 0 5px; color: var(--gold-deep); font-weight: 700; padding-left: 7px; border-left: 3px solid var(--gold); }
      h3.subtree-title { color: var(--navy); border-left-color: var(--navy); }
      p.blk { color: var(--soft); }
      /* 表格：只留橫線 */
      table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
      th, td { border: 0; border-bottom: 1px solid var(--line); padding: 4px 6px; text-align: left; vertical-align: middle; }
      th { color: var(--navy); font-weight: 700; font-size: 10.5px; letter-spacing: 0.05em; border-bottom: 1.5px solid var(--navy); background: none; }
      thead tr:first-child th { border-top: 1.5px solid var(--navy); }
      thead tr + tr th { border-bottom-width: 1px; }
      tbody tr:nth-child(even) td:not(.gap) { background: var(--band); }
      td.num { text-align: center; font-weight: 700; font-variant-numeric: tabular-nums; } td.money { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
      td img { width: 22px; height: 22px; object-fit: contain; vertical-align: middle; }
      .list th.gap, .list td.gap, .collect th.gap, .collect td.gap { border: none; width: 12px; background: none !important; }
      .list th[colspan], .collect th[colspan] { font-size: 11.5px; }
      /* 目錄 */
      .toc { margin-top: 6px; } .toc td { border: none; padding: 5px 2px; background: none !important; }
      .toc a { color: var(--ink); text-decoration: none; }
      .toc td:first-child a { display: flex; align-items: baseline; gap: 6px; }
      .toc td:first-child a::after { content: ""; flex: 1; border-bottom: 1px dotted #b9ae98; transform: translateY(-3px); }
      .toc td.pg { text-align: right; width: 40px; color: var(--gold-deep); font-weight: 700; } .toc td.pg a { color: inherit; }
      .toc-tab td { font-weight: 700; font-size: 13px; padding-top: 12px; } .toc-tab a { color: var(--navy) !important; } .toc-sub td:first-child { padding-left: 24px; }
      /* 合成公式 */
      td.op { text-align: center; width: 18px; color: var(--gold); font-weight: 700; }
      td.warn { color: var(--warn); font-weight: 700; }
      .anote { display: block; margin-top: 1px; color: #9a6a00; font-size: 8.5px; font-weight: normal; line-height: 1.3; }
      .mix-item { display: inline-block; margin-left: 4px; padding: 0 5px; border: 1px solid #e2d5b8; border-radius: 3px; background: #fbf6ea; color: #6b5532; font-size: 9px; font-weight: normal; white-space: nowrap; vertical-align: middle; }
      td img.mix-icon { width: 14px; height: 14px; margin-right: 2px; }
      /* 成本 */
      .cost-total { text-align: right; font-size: 13px; margin: 6px 0 0; padding: 6px 0 0; font-weight: normal; color: var(--ink); border: 0; border-top: 3px double var(--gold); padding-left: 0; }
      .cost-miss { text-align: right; margin: 2px 0 0; } .cost-total b { color: var(--gold-deep); font-size: 16px; }
      .miss { color: #b7791f; font-size: 10px; margin-left: 6px; }
      img.gp-coin-icon { width: 14px; height: 14px; vertical-align: middle; }
      /* 材料收集推薦 */
      .progress { display: flex; align-items: center; gap: 16px; padding: 9px 12px; margin: 4px 0 6px; border: 1px solid var(--line); border-left: 3px solid var(--gold); background: var(--band); }
      .pg-all { text-align: center; min-width: 74px; } .pg-all strong { display: block; font-size: 28px; line-height: 1; color: var(--navy); font-variant-numeric: tabular-nums; }
      .pg-all strong small { font-size: 13px; margin-left: 1px; } .pg-all span { font-size: 10px; color: var(--soft); letter-spacing: 0.2em; }
      .pg-bars { flex: 1; display: flex; flex-direction: column; gap: 6px; }
      .pg-row { display: flex; align-items: center; gap: 8px; } .pg-row span { width: 64px; color: var(--navy); font-weight: 700; }
      .pg-row i { flex: 1; height: 7px; background: #ebe3d2; border-radius: 4px; overflow: hidden; } .pg-row b { display: block; height: 100%; background: var(--gold); }
      .pg-row em { font-style: normal; width: 118px; text-align: right; color: var(--soft); font-variant-numeric: tabular-nums; }
      p.lead { margin: 0 0 6px; font-size: 10.5px; }
      th.cnt { white-space: nowrap; width: 1%; text-align: center; }
      .collect tbody tr td:empty { background: none !important; border-bottom-color: transparent; }
      .collect td { vertical-align: top; } .collect td img { margin-right: 2px; }
      .collect .sub { display: block; font-size: 9.5px; color: var(--soft); padding-left: 26px; margin-top: -3px; }
      .collect td.big { padding-right: 0; }
      .collect .bl { display: flex; align-items: flex-start; } .collect .bl .bn { flex: 1; min-width: 0; }
      .collect .bl .lv { width: 18mm; flex: none; font-size: 10px; padding: 0 6px; } .collect .bl .num { width: 14mm; flex: none; text-align: center; font-weight: 700; white-space: nowrap; }
      .collect .bl .num.done { color: #3d7a4a; }
      .collect .recipe { display: block; padding-left: 0; margin-top: 1px; font-size: 10px; color: var(--soft); }
      .collect .rp { white-space: nowrap; }
      .collect .sl { display: flex; align-items: flex-start; gap: 4px; margin-top: 2px; } .collect .sl .lv { flex: 1; min-width: 0; font-size: 10px; }
      .collect .sl .num { flex: none; font-weight: 700; white-space: nowrap; } .collect .sl .num.done { color: #3d7a4a; } .collect th .sl { margin: 0; } .collect th .sl span:first-child { flex: 1; }
      .collect td.small .sub { padding-left: 26px; }
      .collect { table-layout: fixed; } .collect .rp { display: inline; line-height: 1.5; } .collect .rp i { font-style: normal; color: var(--gold); margin: 0 5px; }
      .collect .rp img { width: 22px; height: 22px; margin-right: 3px; } .collect .rp img.mix-icon { width: 14px; height: 14px; margin-right: 2px; }
      .collect .rp .mix-item { margin-left: 4px; }
      .collect td.lv { font-size: 10px; color: var(--ink); }
      .collect td.num { vertical-align: middle; white-space: nowrap; padding: 4px 2px; }
      .collect td.done { color: #9a927f; } .collect td.done img { opacity: 0.55; } .collect td.num.done { color: #3d7a4a; }
    </style></head><body>
    <div id="pages" data-title="${docTitle}"></div>
    <div id="src">
      <div class="blk cover" data-newpage>
        <div class="cover-app">${PDF_APP_ICON}<span>Loli Tree ~~ Mixmaster wiki</span></div>
        <div class="cover-kicker">${I18N.t('pdf.046')}</div>
        <div class="cover-title">${docTitle}</div>
        <div class="cover-rule"></div>
        <div class="cover-trees">${tabs.map(t => { const lv = (pmComputeLevels(pmViewOf(t).calc)[t.tree.path] || {}).level; return `${escapeHtml(petDisplayName(t.tree.name))}${lv ? `　Lv.${lv}` : ''}`; }).join('<br>')}</div>
        <div class="cover-time">${I18N.t('pdf.047', {1: created})}</div>
      </div>
      <h1 data-newpage class="blk keep toc-title">${I18N.t('pdf.048')}</h1>
      <table class="split toc"><tbody>${toc}</tbody></table>
      ${tabs.map(tabSection).join('')}
    </div>
    <script>
      // 分頁：依序把內容放進固定大小（A4）的頁面，放不下就換頁；表格逐列放，換頁時重複表頭；
      // 標題（.keep）不留在頁尾，跟著下一個內容換頁。完成後填入目錄頁碼與頁尾頁碼
      (function () {
        var src = document.getElementById('src'), out = document.getElementById('pages');
        var body = null, pageNo = 0, pageOf = {};
        function newPage() {
          var p = document.createElement('div'); p.className = 'page';
          body = document.createElement('div'); body.className = 'page-body';
          p.appendChild(body); out.appendChild(p); pageNo++;
        }
        function over() { return body.scrollHeight > body.clientHeight + 1; }
        function record(el) { if (el.id) pageOf[el.id] = pageNo; }
        // el 放不下時換頁；前一個若是 .keep 標題就一起帶到新頁
        function moveToNewPage(el) {
          var prev = el.previousElementSibling, carry = prev && prev.classList.contains('keep') && body.children.length > 2 ? prev : null;
          body.removeChild(el);
          if (carry) body.removeChild(carry);
          newPage();
          if (carry) { body.appendChild(carry); record(carry); }
          body.appendChild(el);
        }
        Array.prototype.slice.call(src.children).forEach(function (el) {
          if (el.tagName === 'SCRIPT') return;
          if (!body || el.hasAttribute('data-newpage')) newPage();
          if (el.tagName === 'TABLE' && el.classList.contains('split')) {
            var rows = Array.prototype.slice.call(el.tBodies[0].rows);
            var shell = function () {
              var t = el.cloneNode(false);
              Array.prototype.slice.call(el.children).forEach(function (c) { if (c.tagName !== 'TBODY') t.appendChild(c.cloneNode(true)); });
              t.appendChild(document.createElement('tbody'));
              return t;
            };
            var t = shell();
            body.appendChild(t);
            rows.forEach(function (r) {
              t.tBodies[0].appendChild(r);
              if (!over()) return;
              t.tBodies[0].removeChild(r);
              if (!t.tBodies[0].rows.length) { // 表頭加第一列放不下：整個表格（連同標題）換頁
                t.tBodies[0].appendChild(r);
                moveToNewPage(t);
              } else {
                newPage(); t = shell(); body.appendChild(t); t.tBodies[0].appendChild(r);
              }
            });
          } else {
            body.appendChild(el);
            if (over() && body.children.length > 1) moveToNewPage(el);
            record(el);
          }
        });
        Array.prototype.slice.call(document.querySelectorAll('[data-pg]')).forEach(function (a) { a.textContent = pageOf[a.getAttribute('data-pg')] || ''; });
        var pages = out.children;
        for (var i = 1; i < pages.length; i++) {
          var f = document.createElement('div'); f.className = 'page-foot';
          var t = document.createElement('span'); t.textContent = out.getAttribute('data-title');
          var n = document.createElement('span'); n.textContent = (i + 1) + ' / ' + pages.length;
          f.appendChild(t); f.appendChild(n);
          pages[i].appendChild(f);
        }
        src.parentNode.removeChild(src);
      })();
    </script>
  </body></html>`;
}

// Excel（CSV）：與 PDF 相同的內容（小寵清單、蛋寵清單、待完成公式、已完成公式）
function pmBuildCsv(tabs) {
  const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [];
  const push = (...cells) => rows.push(cells.map(cell).join(','));
  tabs.forEach((pm, i) => {
    const tab = pmViewOf(pm).calc; // 有子合成樹時以整個群組計算
    const levels = pmComputeLevels(tab);
    const cs = pmCheckState(tab), processed = cs.processed;
    const allNodes = pmAllNodes(tab.tree).filter(n => !processed.has(n.path));
    const pet = (n) => [petDisplayName(n.name), levels[n.path].level];
    const countRows = (title, items) => {
      push(title);
      push(I18N.t('pdf.039'), I18N.t('pdf.028'), I18N.t('pm.049'));
      items.forEach(p => push(p.base, petDisplayName(p.name), p.count));
      rows.push('');
    };
    if (i) rows.push('');
    push(I18N.t('pdf.049'), tab.title, I18N.t('pm.070'), `Lv.${levels[tab.tree.path].level} ${petDisplayName(tab.tree.name)}`);
    rows.push('');
    countRows(I18N.t('pdf.050'), pmCountPets(allNodes.filter(n => n.children.length === 0), {}, n => pmRemainOf(cs, n)));
    countRows(I18N.t('pdf.051'), pmCountPets(allNodes.filter(n => { const m = nameToMonsterMap[n.name.toLowerCase()]; return m && m.dropable; }), {}, n => pmRemainOf(cs, n)));
    const formulaRows = (part) => {
      const groups = pmGroupSteps(part, levels, cs);
      push(I18N.t('pdf.052'));
      push(I18N.t('pdf.053'), I18N.t('pdf.006'), I18N.t('pdf.054'), I18N.t('pdf.007'), I18N.t('pdf.055'), I18N.t('pdf.008'), I18N.t('pdf.056'), I18N.t('pm.049'));
      pmGroupsByZone(groups.filter(g => g.done < g.qty)).forEach(z => z.groups.forEach(g =>
        push(pmZoneLabel(z.zone), ...pet(g.a), ...pet(g.b), ...pet(g.node), g.qty - g.done)));
      rows.push('');
      push(I18N.t('pdf.057'));
      push(I18N.t('pdf.006'), I18N.t('pdf.054'), I18N.t('pdf.007'), I18N.t('pdf.055'), I18N.t('pdf.008'), I18N.t('pdf.056'), I18N.t('pdf.011'));
      groups.filter(g => g.done > 0).forEach(g => push(...pet(g.a), ...pet(g.b), ...pet(g.node), g.done));
    };
    formulaRows(tab.members ? pmShowOf(tab, tab.members[0]) : tab);
    (tab.members || []).slice(1).forEach(m => {
      const show = pmShowOf(tab, m);
      rows.push('');
      push(I18N.t('fusion.003'), petDisplayName(show.tree.name));
      formulaRows(show);
    });
  });
  return rows.join('\r\n');
}

// -------------------------------------------------------------
// 自動存檔：每隔設定的秒數，把所有合成樹頁籤（含做寵神器設定）存到 savecache（主程式決定檔名與位置）；
// 內容沒變就不存。啟動時不詢問；要回復時按「回檔」從清單選一份
// -------------------------------------------------------------
let autosaveTimer = null;
let autosaveLast = null;

function autosaveData() {
  const tabs = synthesisTabs.filter(t => t.rootPetName);
  return tabs.length ? JSON.stringify(buildBundleFileData(tabs)) : null;
}

async function autosaveTick() {
  const data = autosaveData();
  if (!data || data === autosaveLast) return true;
  const res = await ipcRenderer.invoke('autosave-write', data);
  const ctrl = document.getElementById('autosave-ctrl');
  ctrl.classList.toggle('error', !res.success);
  if (res.success) {
    autosaveLast = data;
    ctrl.title = `上次自動存檔：savecache/${res.filename}`;
  } else {
    ctrl.title = `自動存檔失敗：${res.error}`;
  }
  return res.success;
}

function autosaveRestart(settings) {
  clearInterval(autosaveTimer);
  autosaveTimer = settings.enabled ? setInterval(autosaveTick, settings.seconds * 1000) : null;
}

async function setupAutosave() {
  const enabledEl = document.getElementById('autosave-enabled');
  const secondsEl = document.getElementById('autosave-seconds');
  const settings = await ipcRenderer.invoke('get-autosave-settings');
  enabledEl.checked = settings.enabled;
  secondsEl.value = settings.seconds;

  const apply = async () => {
    const saved = await ipcRenderer.invoke('set-autosave-settings', { enabled: enabledEl.checked, seconds: parseInt(secondsEl.value, 10) });
    enabledEl.checked = saved.enabled;
    secondsEl.value = saved.seconds; // 超出範圍（10～3600 秒）會被調整
    autosaveRestart(saved);
  };
  enabledEl.addEventListener('change', apply);
  secondsEl.addEventListener('change', apply);
  secondsEl.addEventListener('keydown', (e) => { if (e.key === 'Enter') secondsEl.blur(); });

  setupRestoreMenu();
  autosaveRestart(settings);
}

// 回檔：下拉選單列出 savecache 裡的存檔（新的在前），選一份後取代目前所有合成樹
function autosaveTimeText(filename) {
  const t = filename.match(/^(\d{4})(\d{2})(\d{2})_(\d{2})(\d{2})(\d{2})/);
  return t ? `${t[1]}/${t[2]}/${t[3]} ${t[4]}:${t[5]}:${t[6]}` : filename;
}

function setupRestoreMenu() {
  const btn = document.getElementById('btn-restore');
  let menu = null;
  const close = () => {
    if (!menu) return;
    menu.remove();
    menu = null;
    btn.setAttribute('aria-expanded', 'false');
  };
  btn.addEventListener('click', async () => {
    if (menu) { close(); return; }
    const box = menu = document.createElement('div');
    box.className = 'tree-ctx-menu restore-menu';
    box.innerHTML = '<div class="restore-empty">讀取中…</div>';
    document.body.appendChild(box);
    btn.setAttribute('aria-expanded', 'true');
    const r = btn.getBoundingClientRect();
    box.style.top = `${r.bottom + 6}px`;
    box.style.right = `${Math.max(8, window.innerWidth - r.right)}px`;
    const files = (await ipcRenderer.invoke('autosave-list')) || [];
    if (menu !== box) return; // 讀取時已關掉
    box.innerHTML = '<div class="restore-head">選一份存檔回復（savecache）</div>' + (files.length ? files.map(f => {
      const n = f.titles ? f.titles.length : 0;
      const names = f.titles ? f.titles.join('、') : '檔案讀不出來';
      return `<button type="button" class="restore-item" data-file="${escapeHtml(f.filename)}" ${n ? '' : 'disabled'} title="${escapeHtml(names)}">
        <span class="restore-time">${escapeHtml(autosaveTimeText(f.filename))}</span><span class="restore-size">${n} 棵樹・${f.size >= 1048576 ? `${(f.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`}</span>
        <span class="restore-names">${escapeHtml(names)}</span></button>`;
    }).join('') : '<div class="restore-empty">還沒有自動存檔</div>');
    const first = box.querySelector('.restore-item:not(:disabled)');
    if (first) first.focus();
    box.addEventListener('click', (e) => {
      const item = e.target.closest('.restore-item');
      if (!item) return;
      close();
      restoreAutosave(item.dataset.file);
    });
    box.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const items = [...box.querySelectorAll('.restore-item:not(:disabled)')];
      const next = items[items.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) next.focus();
    });
  });
  document.addEventListener('mousedown', (e) => { if (menu && !menu.contains(e.target) && !btn.contains(e.target)) close(); }, true);
  document.addEventListener('keydown', (e) => { if (menu && e.key === 'Escape') { e.stopPropagation(); close(); btn.focus(); } }, true);
  window.addEventListener('resize', close);
}

async function restoreAutosave(filename) {
  const file = await ipcRenderer.invoke('autosave-read', filename); // 先讀好：下面存目前進度時，最舊的存檔可能被刪
  let data = null;
  try { data = file && JSON.parse(file.content); } catch (e) { /* 下面一併處理 */ }
  if (!data) { showAppDialog('這份存檔讀不出來。'); return; }
  const hasTree = synthesisTabs.some(t => t.rootPetName);
  if (hasTree && !(await showAppDialog(`回到 ${autosaveTimeText(filename)} 的存檔？\n目前所有合成樹會換成那一份；現在的進度會先存一份到回檔清單。`, { confirm: true, okText: '回檔' }))) return;
  if (hasTree && !(await autosaveTick()) && !(await showAppDialog('目前的進度存檔失敗，仍要回檔嗎？現在的進度會不見。', { confirm: true, okText: '仍要回檔' }))) return;
  const old = new Set(synthesisTabs.map(t => t.id));
  const blank = synthesisTabs.find(t => t.id === activeTabId && !t.rootPetName); // 空白的目前頁籤會被匯入沿用
  try {
    importMixTreeData(data);
  } catch (e) {
    showAppDialog(`回檔失敗: ${e.message}`);
    return;
  }
  if (blank && blank.rootPetName) old.delete(blank.id);
  // 移除回檔前的頁籤
  if (old.has(subWin.tabId)) { hideSubWindow(); subWin.tabId = null; }
  synthesisTabs = synthesisTabs.filter(t => !old.has(t.id));
  old.forEach(id => {
    subWinStates.delete(id);
    const pm = pmTabOfSynth(id);
    if (pm) removePetMakerTab(pm);
  });
  renderSynthesisTabs();
  renderActiveSynthesisTree();
  renderMaterialSummary();
  pmRefreshIfVisible();
  autosaveLast = autosaveData();
}

async function savePetMakerFile(tabs, format, baseName = pmDefaultExportName(tabs)) {
  const filename = `${baseName}.${format === 'pdf' ? 'pdf' : format === 'json' ? 'json' : 'csv'}`;
  if (!(await confirmOverwrite(filename))) return;
  const synths = tabs.map(synthTabOfPm).filter(Boolean).flatMap(t => [t, ...synthDescendantsOf(t.id)]);
  const embedData = JSON.stringify(buildBundleFileData(synths));
  let payload;
  if (format === 'pdf') {
    payload = { filename, format: 'pdf', htmlContent: pmBuildPdfHtml(tabs, filename), embedData };
  } else if (format === 'json') {
    payload = { filename, format: 'json', embedData };
  } else {
    payload = { filename, format: 'excel', csvContent: pmBuildCsv(tabs), embedData };
  }
  const res = await ipcRenderer.invoke('export-file', payload);
  showAppDialog(res.success ? (res.kind ? I18N.t('save.ok.' + res.kind, { name: res.name }) : `✓ 儲存成功！\n\n檔案位置：\n${res.filePath}`) : I18N.t('save.fail', { error: res.error }));
}

// -------------------------------------------------------------
// 使用者資料（常用公式、GP 售價、GP 顯示方式）：存在主程式的 settings.json（store-get／store-set，主程式會檢查格式）
// -------------------------------------------------------------
let formulaFavorites = {};                 // 寵物名稱 → 預設公式索引（之後新增的合成樹套用）
let routeFavorites = {};                   // 常用路線：寵物名稱 → 公式索引（寵物在最後一層時額外展開；之後新增的合成樹套用）
let petAliases = {};                       // 寵物別名：寵物內部名稱 → 別名陣列（搜尋時可用別名找到寵物）
let mapAliases = {};                       // 地圖別名：地圖代碼（小寫）→ 別名陣列
let itemAliases = {};                      // 掉落物別名：物品名稱 → 別名陣列
let mapFavs = {};                          // 我的最愛地圖：地圖代碼（小寫）→ 1
let wordAliases = {};                      // 名稱片段別名：英文單字（小寫）→ 別名陣列（例：garugon → 卡龍、neo → 超；整個系列適用）
let gpPrices = {};                         // 寵物顯示名稱 → 售價 GP（同名寵物同一個價格）
let gpDisplay = { kk: false, coin: false }; // GP 顯示方式

async function loadUserStore() {
  try {
    formulaFavorites = (await ipcRenderer.invoke('store-get', 'formulaFavorites')) || {};
    routeFavorites = (await ipcRenderer.invoke('store-get', 'routeFavorites')) || {};
    petAliases = (await ipcRenderer.invoke('store-get', 'petAliases')) || {};
    wordAliases = (await ipcRenderer.invoke('store-get', 'wordAliases')) || {};
    mapAliases = (await ipcRenderer.invoke('store-get', 'mapAliases')) || {};
    itemAliases = (await ipcRenderer.invoke('store-get', 'itemAliases')) || {};
    mapFavs = (await ipcRenderer.invoke('store-get', 'mapFavs')) || {};
    gpPrices = (await ipcRenderer.invoke('store-get', 'gpPrices')) || {};
    gpDisplay = (await ipcRenderer.invoke('store-get', 'gpDisplay')) || gpDisplay;
    pmTrainMax = (await ipcRenderer.invoke('store-get', 'trainMax')) || pmTrainMax;
  } catch (e) {
    console.error('讀取使用者資料失敗', e);
  }
}

function saveUserStore(key, value) {
  ipcRenderer.invoke('store-set', key, value).catch(e => console.error('儲存使用者資料失敗', e));
}

// -------------------------------------------------------------
// 寵物別名（使用者自訂的中文叫法等）：一隻寵物最多 10 個、每個 1～30 字；所有寵物搜尋框都可用別名找到寵物
// -------------------------------------------------------------
const petAliasesOf = (name) => petAliases[name] || [];
// 名稱片段：寵物名稱拆成英文單字（空白、大小寫交界、. 都算分隔；KingGarugon → king、garugon）
const petNameWords = (name) => petDisplayName(name).replace(/\(.*?\)/g, ' ').replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
// 把搜尋文字中的片段別名換回英文單字（長的先換）；沒有換到任何片段 → null
function petWordTranslate(q) {
  const pairs = [];
  Object.entries(wordAliases).forEach(([w, list]) => list.forEach(a => pairs.push([a.toLowerCase(), w])));
  if (!pairs.length) return null;
  pairs.sort((a, b) => b[0].length - a[0].length);
  let t = String(q || '').toLowerCase(), hit = false;
  for (const [a, w] of pairs) if (t.includes(a)) { t = t.split(a).join(` ${w} `); hit = true; }
  return hit ? t.replace(/\s+/g, ' ').trim() : null;
}
// 片段別名比對：換回英文後，與「名稱」或「拆開的名稱單字」做部分比對（超卡龍 → neo garugon → Neo Garugon）
function petWordHit(name, q) {
  const t = petWordTranslate(q);
  if (!t) return false;
  return petDisplayName(name).toLowerCase().includes(t) || petNameWords(name).join(' ').includes(t);
}
const petAliasHit = (name, q) => petAliasesOf(name).some(a => a.toLowerCase().includes(q)) || petWordHit(name, q);
// 依顯示名稱比對（同名寵物的別名一起算；給只有顯示名稱的清單用）
const petDisplayAliasHit = (displayName, q) => {
  const d = String(displayName || '').toLowerCase();
  return petWordHit(displayName, q) || Object.keys(petAliases).some(k => petDisplayName(k).toLowerCase() === d && petAliasHit(k, q));
};
const petAliasText = (name) => petAliasesOf(name).join('、');
function petAliasAdd(name, alias) {
  const a = String(alias || '').trim();
  if (!a) return I18N.t('alias.err.empty');
  if (a.length > 30) return I18N.t('alias.err.long');
  const list = petAliasesOf(name);
  if (list.some(x => x.toLowerCase() === a.toLowerCase())) return I18N.t('alias.err.dup', { alias: a });
  if (list.length >= 10) return I18N.t('alias.err.max');
  petAliases[name] = [...list, a];
  saveUserStore('petAliases', petAliases);
  return null;
}
function wordAliasAdd(word, alias) {
  const w = String(word || '').toLowerCase().trim(), a = String(alias || '').trim();
  if (!/^[a-z0-9]{1,30}$/.test(w)) return I18N.t('word.err.format');
  if (!a) return I18N.t('alias.err.empty');
  if (a.length > 30) return I18N.t('alias.err.long');
  const list = wordAliases[w] || [];
  if (list.some(x => x.toLowerCase() === a.toLowerCase())) return I18N.t('word.err.dup', { word: w, alias: a });
  if (list.length >= 10) return I18N.t('word.err.max');
  wordAliases[w] = [...list, a];
  saveUserStore('wordAliases', wordAliases);
  return null;
}
function wordAliasRemove(word, alias) {
  const list = (wordAliases[word] || []).filter(x => x !== alias);
  if (list.length) wordAliases[word] = list; else delete wordAliases[word];
  saveUserStore('wordAliases', wordAliases);
}
function petAliasRemove(name, alias) {
  const list = petAliasesOf(name).filter(x => x !== alias);
  if (list.length) petAliases[name] = list; else delete petAliases[name];
  saveUserStore('petAliases', petAliases);
}
const petAliasLineHtml = (name) => petAliasesOf(name).length ? `<div class="pet-alias-line">${escapeHtml(petAliasText(name))}</div>` : '';

// 寵物搜尋下拉（名稱、代碼或別名，最多 10 筆；filter 可限制候選）
function setupPetSearchInput(input, dropdown, onPick, filter = () => true) {
  input.addEventListener('input', () => {
    const q = input.value.toLowerCase().trim();
    if (!q) { dropdown.classList.add('hidden'); return; }
    const matches = monsters.filter(m => filter(m) && (m.name.toLowerCase().includes(q) || (m.code && m.code.toLowerCase().includes(q)) || petAliasHit(m.name, q))).slice(0, 10);
    dropdown.innerHTML = matches.length ? matches.map(m => `
      <div class="search-dropdown-item" data-name="${escapeHtml(m.name)}">
        <img src="${escapeHtml(m.img)}" onerror="this.src='database/photo/class/dragon.gif'">
        <div>
          <div style="font-weight: bold; font-size: 0.88rem;">${escapeHtml(petDisplayName(m.name))}</div>
          <div style="font-size: 0.78rem; color: var(--text-muted);">Lv.${m.level} | ${raceLabel(m.race_name)}</div>
          ${petAliasLineHtml(m.name)}
        </div>
      </div>`).join('') : `<div style="padding: 10px; color: var(--text-muted); font-size: 0.85rem;">${I18N.t('fusion.002')}</div>`;
    dropdown.querySelectorAll('.search-dropdown-item').forEach(item => item.addEventListener('click', () => {
      onPick(item.dataset.name);
      input.value = '';
      dropdown.classList.add('hidden');
    }));
    dropdown.classList.remove('hidden');
  });
  document.addEventListener('click', (e) => {
    if (!input.contains(e.target) && !dropdown.contains(e.target)) dropdown.classList.add('hidden');
  });
}

// -------------------------------------------------------------
// 常用公式：選寵物 → 勾選一組公式為預設（再點一次取消）
// 只套用到之後新增的合成樹：新頁籤建立、或空白頁籤選定寵物時，複製一份到該頁籤的 formulaSelections
// -------------------------------------------------------------
let favPetName = null;

function setupFormulaFavorites() {
  const overlay = document.getElementById('favorite-modal-overlay');
  document.getElementById('btn-formula-favorites').addEventListener('click', () => {
    favPetName = null;
    renderFavoriteModal();
    overlay.classList.remove('hidden');
  });
  document.getElementById('btn-close-favorite').addEventListener('click', () => overlay.classList.add('hidden'));
  setupPetSearchInput(document.getElementById('fav-search-input'), document.getElementById('fav-search-dropdown'),
    (name) => { favPetName = name; renderFavoriteModal(); },
    m => !!(m.formula_groups && m.formula_groups.length));
  document.getElementById('fav-formula-list').addEventListener('click', (e) => {
    const row = e.target.closest('.fav-formula-row');
    if (!row || !favPetName) return;
    const idx = Number(row.dataset.idx);
    // 右側按鈕＝常用路線；點其他位置＝常用公式（再點一次取消）
    const [store, key] = e.target.closest('.fav-route-btn') ? [routeFavorites, 'routeFavorites'] : [formulaFavorites, 'formulaFavorites'];
    if (store[favPetName] === idx) delete store[favPetName];
    else store[favPetName] = idx;
    saveUserStore(key, store);
    if (key === 'routeFavorites') applyRoutesToTab(activeTabId); // 目前頁籤馬上依新的路線展開
    renderFavoriteModal();
  });
  document.getElementById('route-saved-list').addEventListener('click', (e) => {
    const item = e.target.closest('.fav-saved-item');
    if (!item) return;
    if (e.target.closest('.fav-remove')) {
      delete routeFavorites[item.dataset.name];
      saveUserStore('routeFavorites', routeFavorites);
      applyRoutesToTab(activeTabId);
    } else {
      favPetName = item.dataset.name;
    }
    renderFavoriteModal();
  });
  document.getElementById('fav-saved-list').addEventListener('click', (e) => {
    const item = e.target.closest('.fav-saved-item');
    if (!item) return;
    if (e.target.closest('.fav-remove')) {
      delete formulaFavorites[item.dataset.name];
      saveUserStore('formulaFavorites', formulaFavorites);
    } else {
      favPetName = item.dataset.name; // 點項目：在上方列出它的公式
    }
    renderFavoriteModal();
  });
}

function favPetImg(name, fallback) {
  const m = nameToMonsterMap[(name || '').toLowerCase()];
  return escapeHtml(m ? m.img : (fallback || 'database/photo/class/dragon.gif'));
}

function favFormulaHtml(group) {
  return group.slice(0, 2).map(ing => `
    <img src="${favPetImg(ing.name, ing.img)}" onerror="this.src='database/photo/class/dragon.gif'">
    <span>${escapeHtml(petDisplayName(ing.name))}</span>`).join('<b class="fav-plus">+</b>');
}

function renderFavoriteModal() {
  const list = document.getElementById('fav-formula-list');
  const m = favPetName ? nameToMonsterMap[favPetName.toLowerCase()] : null;
  const groups = m && m.formula_groups ? m.formula_groups : [];
  list.innerHTML = !m ? ('<div class="fav-empty">' + I18N.t('fusion.059') + '' + '</div>') : `
    <div class="fav-pet-title"><img src="${favPetImg(favPetName)}" onerror="this.src='database/photo/class/dragon.gif'"> ${escapeHtml(petDisplayName(favPetName))}</div>
    ${groups.map((g, i) => `
      <div class="formula-option-row fav-formula-row ${formulaFavorites[favPetName] === i ? 'on' : ''}" data-idx="${i}" title="${I18N.tA('fusion.062')}">
        <input type="checkbox" class="formula-option-radio" ${formulaFavorites[favPetName] === i ? 'checked' : ''} tabindex="-1">
        <span class="fav-group-no">${I18N.t('fusion.063', {1: i + 1})}</span>
        <div class="formula-option-content">${favFormulaHtml(g)}</div>
        <button class="fav-route-btn ${routeFavorites[favPetName] === i ? 'on' : ''}" title="${routeFavorites[favPetName] === i ? I18N.t('fusion.060') : I18N.t('fusion.061')}"><i class="bi bi-signpost-split"></i>${I18N.t('fusion.064')}</button>
      </div>`).join('')}`;
  const savedHtml = (store, removeTitle) => {
    const saved = Object.keys(store).filter(n => nameToMonsterMap[n.toLowerCase()])
      .sort((a, b) => petDisplayName(a).localeCompare(petDisplayName(b)));
    return saved.length ? saved.map(n => {
      const fg = nameToMonsterMap[n.toLowerCase()].formula_groups || [];
      const g = fg[store[n]];
      return `
      <div class="fav-saved-item ${n === favPetName ? 'active' : ''}" data-name="${escapeHtml(n)}" title="${I18N.tA('fusion.067')}">
        <img src="${favPetImg(n)}" onerror="this.src='database/photo/class/dragon.gif'">
        <span class="fav-saved-name">${escapeHtml(petDisplayName(n))}</span>
        <span class="fav-saved-formula">${g ? I18N.t('fusion.065', {1: store[n] + 1, 2: favFormulaHtml(g)}) : I18N.t('fusion.066')}</span>
        <button class="fav-remove" title="${removeTitle}"><i class="bi bi-x-lg"></i></button>
      </div>`;
    }).join('') : ('<div class="fav-empty">' + I18N.t('fusion.068') + '' + '</div>');
  };
  document.getElementById('fav-saved-list').innerHTML = savedHtml(formulaFavorites, I18N.t('fusion.069'));
  document.getElementById('route-saved-list').innerHTML = savedHtml(routeFavorites, I18N.t('fusion.070'));
}

// -------------------------------------------------------------
// GP 計算器（左區計算清單、中區售價與成本、右區價格表）
// - 價格表＝gpPrices（同名寵物同一個價格，key＝顯示名稱，強化寵物 (A)／(B) 各自記），永久保存；
//   加入價格表但還沒輸入售價的寵物放在 gpBookPending（只在這次執行期間）
// - 每棵主樹一個頁籤，自動帶入材料清單尚未完成的數量；頁籤、調整、公式比對在 gp.js；售價自動從價格表帶入
// - 加入價格表的入口：右區搜尋、左區寵物旁的 $、寵物圖鑑卡片左上角的 $
// - 顯示：純數字／KK（K、KK、KKK，最多 2 位小數、無條件捨去）；Coin（1KKK 以上：2 coin + 350KK）
// -------------------------------------------------------------
const GP_COIN = 1e9;
const GP_COIN_ICON = 'https://joyplegames.com/_gamedata/mixmaster/data/img/spr/item_icon/111317.webp?v=1';
const GP_COIN_NAME = 'Coin of artreia bank [1 Billion]';
let gpList = [];                 // 目前頁籤的清單 { name：內部名稱（圖片用）, key：售價 key（顯示名稱）, qty }；頁籤見 gp.js
const gpBookPending = new Map(); // 價格表中尚未輸入售價的寵物：key → 內部名稱

// n ÷ unit，最多 2 位小數、無條件捨去（unit ÷ 100 為整數，避免浮點誤差）
function gpUnitText(n, unit) {
  return (Math.floor(n / (unit / 100)) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });
}

function gpFormatKK(n) {
  if (n >= 1e9) return gpUnitText(n, 1e9) + 'KKK';
  if (n >= 1e6) return gpUnitText(n, 1e6) + 'KK';
  if (n >= 1e3) return gpUnitText(n, 1e3) + 'K';
  return n.toLocaleString('en-US');
}

function gpFormat(n, opt = gpDisplay) {
  const fmt = (v) => opt.kk ? gpFormatKK(v) : v.toLocaleString('en-US');
  if (opt.coin && n >= GP_COIN) {
    const c = Math.floor(n / GP_COIN), rem = n - c * GP_COIN;
    return `${c.toLocaleString('en-US')} coin` + (rem ? ` + ${fmt(rem)}` : '');
  }
  return fmt(n);
}

// 解析售價輸入：1500000、1,500,000、1.5kk、300k、2kkk、2coin、2 coin + 350KK（可加 gp）；格式錯誤回傳 null
function gpParse(str) {
  const parts = String(str).toLowerCase().replace(/[,\s]/g, '').replace(/gp/g, '').split('+');
  let total = 0;
  for (const p of parts) {
    const m = p.match(/^(\d+(?:\.\d+)?)(kkk|kk|k|coin)?$/);
    if (!m) return null;
    total += parseFloat(m[1]) * ({ k: 1e3, kk: 1e6, kkk: 1e9, coin: GP_COIN }[m[2]] || 1);
  }
  total = Math.round(total);
  return Number.isSafeInteger(total) ? total : null;
}

function gpMoneyHtml(n) {
  return escapeHtml(gpFormat(n)).replace(/ coin\b/, ` <img src="${GP_COIN_ICON}" class="gp-coin-icon" title="${GP_COIN_NAME}" alt=""> coin`);
}

function gpHasPrice(key) {
  return Number.isSafeInteger(gpPrices[key]);
}

function gpCircleHtml(key, name) {
  const m = nameToMonsterMap[(name || key).toLowerCase()] || monsters.find(x => petDisplayName(x.name) === key);
  return `<div class="tree-node-circle pm-mat-circle ${m && m.dropable ? 'dropable' : ''}"><img src="${escapeHtml(m ? m.img : 'database/photo/class/dragon.gif')}" onerror="this.src='database/photo/class/dragon.gif'"></div>`;
}

function gpAdd(name, qty = 1) {
  const key = petDisplayName(name);
  const it = gpList.find(x => x.key === key);
  gpSetQty(it ? it.name : name, key, (it ? it.qty : 0) + qty);
}

// 加入價格表（已有售價的不變），右區捲動到該寵物；在 GP 計算器畫面時直接進入售價欄位
function gpBookAdd(name) {
  const key = petDisplayName(name);
  if (!gpHasPrice(key)) gpBookPending.set(key, name);
  renderGpBook(key);
  renderGpList();
}

function gpInBook(name) {
  const key = petDisplayName(name);
  return gpHasPrice(key) || gpBookPending.has(key);
}

// 練等上限：做寵神器左區「已完成」旁的輸入框，按 Enter 套用並重新推算等級，存在使用者設定（更新版本也保留）
function setupTrainMaxInput() {
  const input = document.getElementById('pm-train-max');
  input.value = pmTrainMax;
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const v = parseInt(input.value, 10);
    if (!Number.isInteger(v) || v < 1 || v > 999) { input.value = pmTrainMax; return; }
    pmTrainMax = v;
    saveUserStore('trainMax', v);
    input.blur();
    renderPetMaker();
  });
  input.addEventListener('blur', () => { input.value = pmTrainMax; }); // 沒按 Enter 就離開：恢復目前的設定
}

// 目標數量：要做幾隻目標寵物，按 Enter 或離開欄位套用
function setupTargetQtyInput() {
  const input = document.getElementById('pm-target-qty');
  const current = () => { const pm = pmActiveTab(), s = pm && synthTabOfPm(pm); return s ? synthRootOf(s) : null; };
  const apply = () => {
    const root = current();
    if (!root) return;
    const v = parseInt(input.value, 10);
    const changed = Number.isInteger(v) && v >= 1 && pmSetTargetQty(root, v);
    input.value = root.targetQty || 1;
    if (changed) renderPetMaker();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); apply(); input.select(); }
    else if (e.key === 'Escape') { const root = current(); input.value = root ? root.targetQty || 1 : 1; input.blur(); }
  });
  input.addEventListener('change', apply); // 上下箭頭、離開欄位
}

function setupGpCalculator() {
  setupPetSearchInput(document.getElementById('gp-add-search'), document.getElementById('gp-search-dropdown'),
    (name) => { gpAdd(name); renderGpCalculator(); });
  setupPetSearchInput(document.getElementById('gp-book-search'), document.getElementById('gp-book-dropdown'), gpBookAdd);

  const kk = document.getElementById('gp-opt-kk'), coin = document.getElementById('gp-opt-coin');
  kk.checked = gpDisplay.kk;
  coin.checked = gpDisplay.coin;
  [kk, coin].forEach(el => el.addEventListener('change', () => {
    gpDisplay = { kk: kk.checked, coin: coin.checked };
    saveUserStore('gpDisplay', gpDisplay);
    renderGpCalculator();
  }));

  document.getElementById('btn-gp-clear').addEventListener('click', gpResetTab);

  // 一鍵加入價格表：清單中所有寵物（已有售價的不變）
  document.getElementById('btn-gp-book-all').addEventListener('click', () => {
    if (!gpList.length) { showAppDialog(I18N.t('gp.001')); return; }
    gpList.forEach(it => { if (!gpHasPrice(it.key)) gpBookPending.set(it.key, it.name); });
    renderGpBook();
    renderGpList();
  });

  // 名稱導引：左區名稱 → 中區、中區名稱 → 右區、右區名稱 → 左區
  document.getElementById('gp-cost-list').addEventListener('click', (e) => {
    const row = e.target.closest('.gp-cost-row');
    if (row && e.target.closest('.gp-name')) gpGoto('gp-book-list', '.gp-book-row', row.dataset.key, I18N.t('gp.002'));
  });

  // 左區：數量、移除、$（加入價格表）
  const list = document.getElementById('gp-list');
  list.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.matches('input')) e.target.blur(); });
  list.addEventListener('change', (e) => {
    const it = gpList[Number(e.target.closest('.gp-row')?.dataset.i)];
    if (!it || !e.target.classList.contains('gp-qty')) return;
    const q = parseInt(e.target.value, 10);
    if (!Number.isInteger(q) || q < 1) { e.target.value = it.qty; return; }
    gpSetQty(it.name, it.key, Math.min(q, 99999));
    renderGpTabs();
    renderGpList();
    renderGpCost();
    renderGpTotal();
  });
  list.addEventListener('click', (e) => {
    const row = e.target.closest('.gp-row');
    const it = row && gpList[Number(row.dataset.i)];
    if (!it) return;
    if (e.target.closest('.gp-remove')) {
      gpSetQty(it.name, it.key, 0);
      renderGpTabs();
      renderGpList();
      renderGpCost();
      renderGpTotal();
    } else if (e.target.closest('.gp-book-btn')) {
      gpBookAdd(it.name);
    } else if (e.target.closest('.gp-name')) {
      gpGoto('gp-cost-list', '.gp-cost-row', it.key);
    }
  });

  // 右區：售價（按 Enter 或離開欄位時套用，不重畫價格表，焦點可以繼續往下填）、單位按鈕、刪除
  // 鍵盤：Tab／Shift+Tab 循環 K、KK、KKK；↑↓ 切換上下欄位
  const book = document.getElementById('gp-book-list');
  book.addEventListener('keydown', (e) => {
    const input = e.target;
    if (!input.classList.contains('gp-price') || e.isComposing || e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.key === 'Enter') {
      gpCommitPrice(input);
      input.select();
    } else if (e.key === 'Tab') {
      e.preventDefault();
      gpApplyUnit(input, null, e.shiftKey ? -1 : 1);
    } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.shiftKey) {
      e.preventDefault();
      const inputs = [...book.querySelectorAll('.gp-price')];
      const next = inputs[inputs.indexOf(input) + (e.key === 'ArrowDown' ? 1 : -1)];
      if (!next) return;
      next.focus();
      next.select();
      next.scrollIntoView({ block: 'nearest' });
    }
  });
  // 用程式改過的值（單位按鈕、Tab）不會觸發 change，所以在離開欄位時套用
  book.addEventListener('focusout', (e) => { if (e.target.classList.contains('gp-price')) gpCommitPrice(e.target); });
  book.addEventListener('mousedown', (e) => {
    const btn = e.target.closest('.gp-unit-btn');
    if (!btn) return;
    e.preventDefault(); // 焦點留在輸入框
    gpApplyUnit(btn.closest('.gp-book-row').querySelector('.gp-price'), btn.dataset.unit);
  });
  // 查未設定
  document.getElementById('btn-gp-unset').addEventListener('click', () => { gpSetUnset(!gpUnset.on); renderGpBook(); });
  document.getElementById('gp-unset-scope').addEventListener('click', (e) => {
    const btn = e.target.closest('button');
    if (btn) { gpUnset.scope = btn.dataset.scope; renderGpBook(); }
  });
  document.getElementById('gp-unset-search').addEventListener('input', (e) => { gpUnset.query = e.target.value; renderGpUnset(); });
  book.addEventListener('scroll', () => {
    if (gpUnset.on && gpUnset.shown < gpUnset.rows.length && book.scrollTop + book.clientHeight > book.scrollHeight - 300) gpUnsetMore();
  });
  book.addEventListener('click', async (e) => {
    const row = e.target.closest('.gp-book-row');
    if (row && e.target.closest('.gp-goto')) { gpGoto('gp-list', '.gp-row', row.dataset.key, I18N.t('gp.003')); return; }
    if (!row || !e.target.closest('.gp-remove')) return;
    const key = row.dataset.key;
    if (gpHasPrice(key) && !(await showAppDialog(I18N.t('gp.004', {1: key}), { confirm: true }))) return; // 網頁內的確認視窗（不用瀏覽器內建的）
    delete gpPrices[key];
    gpBookPending.delete(key);
    saveUserStore('gpPrices', gpPrices);
    renderGpCalculator();
  });
}

const GP_UNITS = ['K', 'KK', 'KKK'];

// 售價欄位加／換單位：unit 指定單位；省略時依 K → KK → KKK 循環（step -1 反向）。
// 只處理「數字」或「數字＋K 類單位」，其他寫法（空白、coin）不動
function gpApplyUnit(input, unit, step = 1) {
  const m = input.value.trim().match(/^(\d[\d,]*(?:\.\d*)?)\s*(k{0,3})$/i);
  if (!m) return;
  if (!unit) {
    const at = m[2].length - 1;
    unit = GP_UNITS[at < 0 ? (step > 0 ? 0 : 2) : (at + step + 3) % 3];
  }
  input.value = m[1].replace(/\.$/, '') + unit;
  input.classList.remove('invalid');
}

// 套用售價欄位：內容和上次套用的不同才儲存（避免用顯示的捨去值蓋掉原本的售價）
function gpCommitPrice(input) {
  const row = input.closest('.gp-book-row');
  if (!row || input.value === input.defaultValue) { input.classList.remove('invalid'); return; }
  const key = row.dataset.key;
  const text = input.value.trim();
  const v = text === '' ? null : gpParse(text);
  if (text !== '' && v === null) { input.classList.add('invalid'); return; }
  input.classList.remove('invalid');
  if (v === null) {
    if (gpHasPrice(key)) gpBookPending.set(key, (gpList.find(x => x.key === key) || {}).name || key);
    delete gpPrices[key];
  } else {
    gpPrices[key] = v;
    gpBookPending.delete(key);
  }
  saveUserStore('gpPrices', gpPrices);
  input.defaultValue = input.value = v === null ? '' : gpFormat(v);
  row.classList.toggle('pending', v === null);
  renderGpBookCount();
  renderGpList();
  renderGpCost();
  renderGpTotal();
}

// 名稱導引：在目標區域捲動到同名寵物並閃一下；找不到時顯示提示
function gpGoto(listId, rowSel, key, missingMsg) {
  const row = [...document.getElementById(listId).querySelectorAll(rowSel)].find(r => r.dataset.key === key);
  if (!row) { if (missingMsg) showAppDialog(missingMsg); return; }
  row.scrollIntoView({ block: 'center', behavior: 'smooth' });
  row.classList.remove('flash');
  void row.offsetWidth; // 重新觸發動畫
  row.classList.add('flash');
}

function renderGpList() {
  document.getElementById('gp-list').innerHTML = gpList.length ? gpList.map((it, i) => `
    <div class="gp-row" data-i="${i}" data-key="${escapeHtml(it.key)}">
      ${gpCircleHtml(it.key, it.name)}
      <button class="gp-book-btn ${gpHasPrice(it.key) ? 'priced' : ''}" title="${gpHasPrice(it.key) ? I18N.t('gp.005') : I18N.t('gp.006')}"><i class="bi bi-currency-dollar"></i></button>
      <span class="gp-name gp-goto" title="${I18N.tA('gp.008', {1: escapeHtml(it.key)})}">${escapeHtml(it.key)}</span>
      <input class="gp-qty ${it.edited ? 'edited' : ''}" type="number" min="1" step="1" value="${it.qty}" title="${I18N.tA('gp.009', {1: it.edited ? I18N.t('gp.007', {1: it.auto}) : ''})}">
      <button class="gp-remove" title="${I18N.tA('gp.010')}"><i class="bi bi-x-lg"></i></button>
    </div>`).join('') : `<div class="pm-side-empty">${gpPmOf(gpTabs.active) ? I18N.t('gp.011') : I18N.t('gp.012')}</div>`;
}

// 中區：每項單價、數量與成本（成本＝單價×數量）
function renderGpCost() {
  document.getElementById('gp-cost-list').innerHTML = gpList.length ? gpList.map(it => {
    const p = gpPrices[it.key];
    return gpHasPrice(it.key) ? `
      <div class="gp-cost-row" data-key="${escapeHtml(it.key)}">
        <span class="gp-name gp-goto" title="${I18N.tA('gp.013', {1: escapeHtml(it.key)})}">${gpCircleHtml(it.key, it.name)}<span>${escapeHtml(it.key)}</span></span>
        <span class="gp-unit">${gpMoneyHtml(p)}</span>
        <span class="gp-times">× ${it.qty}</span>
        <span class="gp-line">${gpMoneyHtml(p * it.qty)}</span>
      </div>` : `
      <div class="gp-cost-row missing" data-key="${escapeHtml(it.key)}">
        <span class="gp-name gp-goto" title="${I18N.tA('gp.013', {1: escapeHtml(it.key)})}">${gpCircleHtml(it.key, it.name)}<span>${escapeHtml(it.key)}</span></span>
        <span class="gp-missing">${I18N.t('pdf.030')}</span>
        <span class="gp-times">× ${it.qty}</span>
        <span class="gp-missing">—</span>
      </div>`;
  }).join('') : ('<div class="pm-side-empty">' + I18N.t('gp.014') + '' + '</div>');
  renderGpCompare(); // 售價變了，公式比對也跟著算
}

// 左區右上角：總成本（未設定售價的不計入）
function renderGpTotal() {
  let total = 0, missing = 0, count = 0;
  gpList.forEach(it => {
    count += it.qty;
    if (gpHasPrice(it.key)) total += gpPrices[it.key] * it.qty; else missing++;
  });
  document.getElementById('gp-total').innerHTML = gpList.length ? `
    <span class="gp-total-count">${I18N.t('pm.083', {1: gpList.length, 2: count})}</span>
    <span class="gp-total-sum">${I18N.t('pdf.045')}<b>${gpMoneyHtml(total)}</b></span>
    ${missing ? `<span class="gp-missing" title="${I18N.tA('gp.015')}">${I18N.t('gp.016', {1: missing})}</span>` : ''}` : '';
}

function renderGpBookCount() {
  document.getElementById('gp-book-count').textContent = I18N.t('gp.017', {1: Object.keys(gpPrices).length});
  if (!gpUnset.on) return;
  document.querySelectorAll('#gp-unset-scope button').forEach(b => {
    b.classList.toggle('active', b.dataset.scope === gpUnset.scope);
    b.querySelector('b').textContent = gpUnsetPets(b.dataset.scope).length;
  });
}

// 查未設定：價格表改列出還沒有售價的寵物，直接填價格（填好的那一列留著，重新開啟或換範圍後才消失）
// scope：list＝左區清單與價格表中還沒填的；all＝全部寵物（同名寵物同一個價格，只列一次）
const gpUnset = { on: false, scope: 'list', query: '', rows: [], shown: 0 };
const GP_UNSET_CHUNK = 120; // 可能上千筆：先畫一段，往下捲再接著畫

function gpUnsetPets(scope) {
  const out = new Map(); // key → 內部名稱
  const add = (key, name) => { if (!gpHasPrice(key) && !out.has(key)) out.set(key, name); };
  gpList.forEach(it => add(it.key, it.name));
  gpBookPending.forEach((name, key) => add(key, name));
  if (scope === 'all') monsters.forEach(m => add(petDisplayName(m.name), m.name));
  return [...out].map(([k, name]) => ({ k, name, lv: gpLevelOf(k, name) }));
}

function gpSetUnset(on) {
  gpUnset.on = on;
  gpUnset.query = document.getElementById('gp-unset-search').value = '';
  if (on) gpUnset.scope = gpUnsetPets('list').length ? 'list' : 'all';
  const btn = document.getElementById('btn-gp-unset');
  btn.classList.toggle('active', on);
  btn.setAttribute('aria-pressed', String(on));
  btn.innerHTML = on ? ('<i class="bi bi-arrow-left"></i> ' + I18N.t('gp.018') + '' + '') : ('<i class="bi bi-question-circle"></i> ' + I18N.t('gp.019') + '' + '');
  document.getElementById('gp-unset-bar').classList.toggle('hidden', !on);
  document.getElementById('gp-book-search-box').classList.toggle('hidden', on);
}

function renderGpUnset() {
  const q = gpUnset.query.trim().toLowerCase();
  gpUnset.rows = gpUnsetPets(gpUnset.scope)
    .filter(({ k, name, lv }) => !q || k.toLowerCase().includes(q) || String(lv) === q || petAliasesOf(name).some(a => a.toLowerCase().includes(q)) || petWordHit(name, q))
    .sort((a, b) => a.lv - b.lv || a.k.localeCompare(b.k));
  gpUnset.shown = 0;
  const book = document.getElementById('gp-book-list');
  book.innerHTML = gpUnset.rows.length ? '' : `<div class="pm-side-empty">${q ? I18N.t('gp.020') : gpUnset.scope === 'list' ? I18N.t('gp.021') : I18N.t('gp.022')}</div>`;
  gpUnsetMore();
  book.scrollTop = 0;
}

function gpUnsetMore() {
  const next = gpUnset.rows.slice(gpUnset.shown, gpUnset.shown + GP_UNSET_CHUNK);
  gpUnset.shown += next.length;
  document.getElementById('gp-book-list').insertAdjacentHTML('beforeend', next.map(x => gpBookRowHtml(x.k, x.name, true)).join(''));
}

// 價格表的一列
function gpBookRowHtml(k, name, unset = false) {
  const lv = gpLevelOf(k, name);
  return `
    <div class="gp-book-row ${gpHasPrice(k) ? '' : 'pending'}" data-key="${escapeHtml(k)}">
      ${gpCircleHtml(k, name)}
      <span class="gp-lv">${Number.isFinite(lv) ? lv : ''}</span>
      <span class="gp-name ${unset ? '' : 'gp-goto'}" title="${escapeHtml(k)}${unset ? '' : I18N.t('gp.023')}">${escapeHtml(k)}</span>
      <span class="gp-units">${GP_UNITS.map(u => `<button type="button" class="gp-unit-btn" data-unit="${u}" tabindex="-1">${u}</button>`).join('')}</span>
      <input class="gp-price" spellcheck="false" value="${gpHasPrice(k) ? escapeHtml(gpFormat(gpPrices[k])) : ''}" placeholder="${I18N.tA('gp.026')}" title="${I18N.tA('gp.027')}">
      ${unset ? ('<i class="bi bi-check-lg gp-saved" title="' + I18N.tA('gp.024') + '' + '"></i>') : ('<button class="gp-remove" title="' + I18N.tA('gp.025') + '' + '"><i class="bi bi-x-lg"></i></button>')}
    </div>`;
}

// 寵物初等（價格表排序用；找不到資料的排最後）
function gpLevelOf(key, name) {
  const m = nameToMonsterMap[(name || key).toLowerCase()] || monsters.find(x => petDisplayName(x.name) === key);
  return m ? m.level : Infinity;
}

// 右區價格表：依初等由低到高（同等級依名稱），尚未輸入售價的以黃框標示；focusKey：捲動到該寵物並進入售價欄位
function renderGpBook(focusKey) {
  if (gpUnset.on && focusKey) gpSetUnset(false); // 加入價格表：回到價格表才看得到
  if (gpUnset.on) { renderGpUnset(); renderGpBookCount(); return; }
  const book = document.getElementById('gp-book-list');
  const keys = [...new Set([...gpBookPending.keys(), ...Object.keys(gpPrices)])]
    .map(k => ({ k, lv: gpLevelOf(k, gpBookPending.get(k)) }))
    .sort((a, b) => a.lv - b.lv || a.k.localeCompare(b.k))
    .map(x => x.k);
  book.innerHTML = keys.length ? keys.map(k => gpBookRowHtml(k, gpBookPending.get(k))).join('') : ('<div class="pm-side-empty">' + I18N.t('gp.028') + '' + '</div>');
  renderGpBookCount();
  if (!focusKey) return;
  const row = [...book.querySelectorAll('.gp-book-row')].find(r => r.dataset.key === focusKey);
  if (!row) return;
  row.scrollIntoView({ block: 'nearest' });
  row.classList.add('flash');
  if (document.getElementById('view-gp').classList.contains('active')) row.querySelector('.gp-price').focus();
}

function renderGpCalculator() {
  gpLoadTab();
  renderGpTabs();
  renderGpList();
  renderGpCost();
  renderGpTotal();
  renderGpBook();
}

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

// Start application when DOM is ready
document.addEventListener('DOMContentLoaded', init);

// -------------------------------------------------------------
// 使用說明（提示）：右上角燈泡圖示，點擊後針對目前分頁的各區域顯示說明對話框（含箭頭）
// 說明層不攔截滑鼠，作業區可照常操作；再按一次燈泡或 Esc 關閉
// -------------------------------------------------------------
// sides：對話框放在區域的哪一側（依序嘗試，放不下或與其他對話框重疊就換下一個）
// inside-*：大型作業區放在區域內側角落，盡量不擋到內容
// 寫法：每點只講一件事，用沒用過的人看得懂的話。detail／視窗類的區塊只有打開時才會顯示
const __mk_TIP_INTRO = () => ({ // 這一頁在做什麼（顯示在畫面下方）
  monsters: I18N.t('tip.001'),
  maps: I18N.t('tip.002'),
  fusion: I18N.t('tip.003'),
  'pet-maker': I18N.t('tip.004'),
  tracker: I18N.t('tip.005'),
  gp: I18N.t('tip.006'),
});
let TIP_INTRO = __mk_TIP_INTRO();
document.addEventListener('langprep', () => { TIP_INTRO = __mk_TIP_INTRO(); });
const __mk_TIP_DEFS = () => ({
  monsters: [
    { sel: '.tab-navigation', sides: ['right'], title: I18N.t('tip.007'),
      items: [('<b>' + I18N.t('nav.fusion') + '' + '</b>' + I18N.t('tip.008') + '' + ''), ('<b>' + I18N.t('nav.petmaker') + '' + '</b>' + I18N.t('tip.009') + '' + ''), ('<b>' + I18N.t('nav.tracker') + '' + '</b>' + I18N.t('tip.010') + '' + ''), ('<b>' + I18N.t('nav.gp') + '' + '</b>' + I18N.t('tip.011') + '' + ''), I18N.t('tip.012')] },
    { sel: '.header-status', sides: ['bottom'], title: I18N.t('tip.013'),
      items: [('<b>' + I18N.t('header.note') + '' + '</b>' + I18N.t('tip.014') + '' + '<b>' + I18N.t('tip.015') + '' + '</b>' + I18N.t('tip.016') + '' + ''), ('<b>' + I18N.t('header.dataio') + '' + '</b>' + I18N.t('tip.dataio') + '' + ''), ('<b>' + I18N.t('header.settings') + '' + '</b>' + I18N.t('tip.settingsfile') + '' + ''), ('<b>' + I18N.t('tip.019') + '' + '</b>' + I18N.t('tip.020') + '' + '')] },
    { sel: '#view-monsters .monsters-search-box', sides: ['bottom', 'left'], title: I18N.t('tip.021'),
      items: [I18N.t('tip.022'), ('' + I18N.t('tip.drop.a') + '' + '<b>' + I18N.t('drop.badge') + '' + '</b>' + I18N.t('tip.drop.c') + '' + '')] },
    { sel: '#monsters-list-container', sides: ['inside-bottom-left', 'inside-top-right'], title: I18N.t('tip.024'),
      items: [I18N.t('tip.025'), I18N.t('tip.026'), ('' + I18N.t('tip.card.a') + '' + '<b>' + I18N.t('drop.badge') + '' + '</b>' + I18N.t('tip.card.c') + '' + ''), I18N.t('tip.027')] },
    { sel: '#monster-detail-embedded', sides: ['inside-top-right', 'inside-bottom-left'], title: I18N.t('tip.028'),
      items: [I18N.t('tip.029'), ('<b>' + I18N.t('tip.030') + '' + '</b>' + I18N.t('tip.031') + '' + ''), ('<b>' + I18N.t('dex.word.title') + '' + '</b>' + I18N.t('tip.032') + '' + '')] },
  ],
  fusion: [
    { sel: '#view-fusion .fusion-search-add', sides: ['bottom', 'left'], title: I18N.t('tip.033'),
      items: [I18N.t('tip.034')] },
    { sel: '#fusion-tabs-bar', sides: ['bottom'], title: I18N.t('pdf.049'),
      items: [I18N.t('tip.035'), ('' + I18N.t('tip.036') + ' ' + '<b>&gt;</b>' + I18N.t('tip.037') + '' + '')] },
    { sel: '#view-fusion .canvas-controls', sides: ['bottom', 'right'], title: I18N.t('tip.038'),
      items: [('<b>' + I18N.t('tip.039') + '' + '</b>' + I18N.t('tip.040') + '' + ''), ('' + I18N.t('tip.041') + ' ' + '<b>Enter</b> ' + I18N.t('tip.042') + '' + ''), ('<b>' + I18N.t('tip.043') + '' + '</b>' + I18N.t('tip.044') + '' + ''), ('<b>' + I18N.t('tip.045') + '' + '</b>' + I18N.t('tip.046') + '' + ''), ('<b>' + I18N.t('open.btn.tree') + '' + '</b>' + I18N.t('tip.047') + '' + ''), ('<b>' + I18N.t('tip.048') + '' + '</b>' + I18N.t('tip.049') + '' + ''), ('<b>' + I18N.t('fusion.048') + '' + '</b>' + I18N.t('tip.050') + '' + '')] },
    { sel: '#tree-viewport', sides: ['inside-bottom-left', 'inside-top-left'], title: I18N.t('tip.051'),
      items: [I18N.t('tip.052'), I18N.t('tip.053'), ('' + I18N.t('tip.w01') + '' + '<b>' + I18N.t('fusion.048') + '' + '</b>' + I18N.t('tip.w02') + '' + ''), ('<b>' + I18N.t('tip.056') + '' + '</b>' + I18N.t('tip.057') + '' + '')] },
    { sel: '#sub-window', sides: ['inside-top-right', 'inside-bottom-left'], title: I18N.t('fusion.048'),
      items: [I18N.t('tip.058'), I18N.t('tip.059'), ('' + I18N.t('tip.060') + ' ' + '<b>↑↓</b> ' + I18N.t('tip.061') + '' + ''), ('<b>' + I18N.t('tip.062') + '' + '</b>' + I18N.t('tip.063') + '' + ''), ('' + I18N.t('tip.064') + '' + '<b>' + I18N.t('tip.015') + '' + '</b>' + I18N.t('tip.065') + '' + ''), I18N.t('tip.066')] },
    { sel: '#view-fusion .fusion-workspace > .materials-panel', sides: ['inside-top-left', 'left'], title: I18N.t('tip.067'),
      items: [I18N.t('tip.068'), I18N.t('tip.069'), ('<b>' + I18N.t('tip.070') + '' + '</b>' + I18N.t('tip.071') + '' + '<b>' + I18N.t('tip.072') + '' + '</b>' + I18N.t('tip.073') + '' + '')] },
    { sel: '.hud-corner-buttons', sides: ['top', 'right'], title: I18N.t('tip.074'),
      items: [('<b>' + I18N.t('tip.075') + '' + '</b>' + I18N.t('tip.076') + '' + ''), ('<b>' + I18N.t('tip.077') + '' + '</b>' + I18N.t('tip.078') + '' + ''), ('<b>' + I18N.t('tip.079') + '' + '</b>' + I18N.t('tip.080') + '' + '')] },
    { sel: '#sub-window', sides: ['left', 'right', 'inside-top-right'], title: I18N.t('tip.081'),
      items: [I18N.t('tip.082'), I18N.t('tip.083'), ('<b>—</b> ' + I18N.t('tip.084') + ' ' + '<b>&gt;</b> ' + I18N.t('tip.085') + '' + '')] },
  ],
  maps: [
    { sel: '#map-view-switch', sides: ['bottom'], title: I18N.t('tip.086'),
      items: [('<b>' + I18N.t('map.view.maps') + '' + '</b>' + I18N.t('tip.087') + '' + ''), ('<b>' + I18N.t('map.view.items') + '' + '</b>' + I18N.t('tip.088') + '' + ''), ('<b>NPC</b>' + I18N.t('tip.089') + '' + '')] },
    { sel: '#view-maps .monsters-search-box', sides: ['bottom', 'left'], title: I18N.t('tip.090'),
      items: [I18N.t('tip.091'), I18N.t('tip.092')] },
    { sel: '#maps-list-container', sides: ['inside-bottom-left', 'inside-top-right'], title: I18N.t('tip.093'),
      items: [I18N.t('tip.094'), ('<b>' + I18N.t('map.drop.btn') + '' + '</b>' + I18N.t('tip.map.a') + '' + ''), ('<b>☆</b>' + I18N.t('tip.map.b') + '' + '<b>' + I18N.t('map.fav.btn') + '' + '</b>' + I18N.t('tip.map.c') + '' + ''), I18N.t('tip.027')] },
    { sel: '#map-detail-embedded', sides: ['inside-top-right', 'inside-bottom-left'], title: I18N.t('tip.095'),
      items: [I18N.t('tip.096'), I18N.t('tip.097'), I18N.t('tip.098')] },
  ],
  gp: [
    { sel: '#gp-tabs-bar', sides: ['bottom'], title: I18N.t('pdf.049'),
      items: [('' + I18N.t('tip.099') + '' + '<b>' + I18N.t('tip.100') + '' + '</b>' + I18N.t('tip.101') + '' + '')] },
    { sel: '#gp-list-panel', sides: ['inside-bottom-left', 'inside-top-right'], title: I18N.t('tip.102'),
      items: [I18N.t('tip.103'), ('' + I18N.t('tip.104') + '' + '<b>' + I18N.t('tip.105') + '' + '</b>' + I18N.t('tip.106') + '' + ''), ('<b>' + I18N.t('tip.107') + '' + '</b>' + I18N.t('tip.108') + '' + ''), ('<b>' + I18N.t('tip.109') + '' + '</b>' + I18N.t('tip.110') + '' + ''), ('<b>' + I18N.t('tip.111') + '' + '</b>' + I18N.t('tip.112') + '' + '')] },
    { sel: '#gp-cost-panel', sides: ['inside-bottom-left', 'inside-top-left'], title: I18N.t('tip.113'),
      items: [I18N.t('tip.114'), I18N.t('tip.115'), ('<b>' + I18N.t('tip.116') + '' + '</b>' + I18N.t('tip.117') + '' + '')] },
    { sel: '#gp-book-panel', sides: ['left', 'inside-top-left'], title: I18N.t('tip.118'),
      items: [I18N.t('tip.119'), I18N.t('tip.120'), ('' + I18N.t('tip.121') + ' ' + '<b>Tab</b> ' + I18N.t('tip.122') + ' ' + '<b>↑↓</b> ' + I18N.t('tip.123') + '' + ''), I18N.t('tip.124'), ('<b>' + I18N.t('gp.019') + '' + '</b>' + I18N.t('tip.125') + '' + '')] },
  ],
  tracker: [
    { sel: '.track-top', sides: ['bottom'], title: I18N.t('tip.126'),
      items: [I18N.t('tip.127'), ('<b>' + I18N.t('tip.128') + '' + '</b>' + I18N.t('tip.129') + '' + ''), I18N.t('tip.130'), ('<b>' + I18N.t('tip.131') + '' + '</b>' + I18N.t('tip.132') + '' + '')] },
    { sel: '#track-now', sides: ['inside-bottom-left', 'inside-top-right'], title: I18N.t('tip.133'),
      items: [('' + I18N.t('tip.134') + ' ' + '<b>✔</b>' + I18N.t('tip.135') + '' + ''), ('' + I18N.t('tip.136') + ' ' + '<b>Enter</b> ' + I18N.t('tip.137') + '' + ''), I18N.t('tip.138'), I18N.t('tip.139')] },
    { sel: '#track-side-panel', sides: ['inside-top-right', 'left'], title: I18N.t('tip.140'),
      items: [('<b>' + I18N.t('tip.141') + '' + '</b>' + I18N.t('tip.142') + '' + ''), ('<b>' + I18N.t('tip.143') + '' + '</b>' + I18N.t('tip.144') + ' ' + '<i class="bi bi-grip-vertical"></i> ' + I18N.t('tip.145') + '' + ''), ('<b>' + I18N.t('tip.146') + '' + '</b>' + I18N.t('tip.147') + '' + ''), ('<b>' + I18N.t('tip.148') + '' + '</b>' + I18N.t('tip.149') + '' + '')] },
  ],
  'pet-maker': [
    { sel: '#view-pet-maker .pm-top-actions', sides: ['bottom', 'left'], title: I18N.t('tip.150'),
      items: [('<b>' + I18N.t('pm.098') + '' + '</b>' + I18N.t('tip.151') + '' + ''), ('<b>' + I18N.t('tip.152') + '' + '</b>' + I18N.t('tip.153') + '' + ''), ('<b>' + I18N.t('tip.154') + '' + '</b>' + I18N.t('tip.155') + '' + ''), ('<b>' + I18N.t('tip.043') + '' + '</b>' + I18N.t('tip.156') + '' + '')] },
    { sel: '#petmaker-tabs-list', sides: ['bottom', 'right'], title: I18N.t('pdf.049'),
      items: [I18N.t('tip.157'), ('' + I18N.t('tip.036') + ' ' + '<b>&gt;</b>' + I18N.t('tip.158') + '' + '')] },
    { sel: '#petmaker-work-list', sides: ['inside-bottom-left', 'inside-top-right'], title: I18N.t('tip.159'),
      items: [I18N.t('tip.160'), ('' + I18N.t('tip.161') + '' + '<b>' + I18N.t('tip.162') + '' + '</b>' + I18N.t('tip.163') + '' + ''), ('' + I18N.t('tip.164') + ' ' + '<b>✔</b>' + I18N.t('tip.165') + '' + ''), I18N.t('tip.166')] },
    { sel: '#pm-level-panel', sides: ['inside-top-left', 'left'], title: I18N.t('tip.167'),
      items: [I18N.t('tip.168'), ('' + I18N.t('tip.169') + ' ' + '<b>Enter</b> ' + I18N.t('tip.137') + '' + ''), I18N.t('tip.170'), I18N.t('tip.171')] },
    { sel: '#pm-material-panel', sides: ['inside-top-right', 'left'], title: I18N.t('tip.172'),
      items: [I18N.t('tip.173'), ('' + I18N.t('tip.stone.a') + '' + '<b>' + I18N.t('tip.stone.b') + '' + '</b>' + I18N.t('tip.stone.c') + '' + ''), I18N.t('tip.174')] },
  ],
});
let TIP_DEFS = __mk_TIP_DEFS();
document.addEventListener('langprep', () => { TIP_DEFS = __mk_TIP_DEFS(); });

// 圖示說明（說明模式時固定在右下角，格式「圖示：說明」；超過 8 個排成兩欄）
const __mk_TIC = () => ({
  check: '<span class="tic tic-btn tic-check"><i class="bi bi-check-lg"></i></span>',
  slots: '<span class="tic tic-slots"><i class="on dim"></i><i class="on"></i><i></i></span>',
  find: '<span class="tic tic-btn tic-find"><i class="bi bi-search"></i></span>',
  toTree: '<span class="tic tic-btn tic-find"><i class="bi bi-diagram-3"></i></span>',
  lock: '<span class="tic tic-btn tic-lock"><i class="bi bi-lock-fill"></i></span>',
  switch: '<span class="tic tic-switch">⇄</span>',
  star: '<span class="tic tic-star"><i class="bi bi-star-fill"></i></span>',
  red: '<span class="tic tic-ring red"></span>',
  done: '<span class="tic tic-ring green"></span>',
  more: '<span class="tic tic-btn tic-more">+</span>',
  enh: '<span class="tic tic-enh">×2</span>',
  purple: '<span class="tic tic-purple"></span>',
  cycle: '<span class="tic tic-cycle"><i class="bi bi-arrow-repeat"></i></span>',
  dollar: '<span class="tic tic-btn tic-dollar"><i class="bi bi-currency-dollar"></i></span>',
  addTree: ('<span class="tic tic-tag">' + I18N.t('tip.175') + '' + '</span>'),
  stone: `<span class="tic tic-stone"><img src="${UPGRADE_STONE.icon}" alt="">×1</span>`,
  coin: `<span class="tic"><img src="${GP_COIN_ICON}" class="gp-coin-icon" alt=""></span>`,
});
let TIC = __mk_TIC();
document.addEventListener('langprep', () => { TIC = __mk_TIC(); });
const __mk_TIP_ICONS = () => ({
  monsters: [
    [TIC.addTree, I18N.t('tip.176')],
    [TIC.dollar, I18N.t('tip.177')],
  ],
  fusion: [
    [TIC.switch, I18N.t('tip.178')],
    [TIC.more, I18N.t('tip.179')],
    [TIC.find, I18N.t('tip.180')],
    [TIC.check, I18N.t('tip.181')],
    [TIC.slots, I18N.t('tip.182')],
    [TIC.lock, I18N.t('tip.183')],
    ['<span class="tic tic-btn tic-find"><i class="bi bi-bookmark-plus"></i></span>', I18N.t('tip.184')],
    ['<span class="tic tic-route"><i class="bi bi-signpost-split"></i></span>', I18N.t('tip.185')],
    [TIC.cycle, I18N.t('tip.187')],
    [TIC.red, I18N.t('tip.188')],
    [TIC.done, I18N.t('tip.189')],
    [TIC.enh, I18N.t('tip.190')],
    [TIC.purple, I18N.t('tip.191')],
  ],
  maps: [],
  gp: [
    [TIC.dollar, I18N.t('tip.192')],
    ['<span class="tic"><i class="bi bi-x-lg"></i></span>', I18N.t('tip.193')],
    [TIC.coin, I18N.t('tip.194')],
  ],
  tracker: [
    ['<span class="tic tic-btn tic-check">✔</span>', I18N.t('tip.195')],
    ['<span class="tic tic-btn tic-find"><i class="bi bi-hammer"></i></span>', I18N.t('tip.196')],
    [TIC.toTree, I18N.t('tip.197')],
  ],
  'pet-maker': [
    ['<span class="tic tic-btn tic-check">✔</span>', I18N.t('tip.198')],
    ['<span class="tic tic-btn tic-find">↩</span>', I18N.t('tip.199')],
    [TIC.check, I18N.t('tip.200')],
    [TIC.slots, I18N.t('tip.182')],
    [TIC.find, I18N.t('tip.201')],
    [TIC.toTree, I18N.t('tip.197')],
    ['<span class="tic tic-gender"><b class="m">♂</b><b class="f">♀</b></span>', I18N.t('tip.202')],
    ['<span class="tic">🔒</span>', I18N.t('tip.203')],
    [TIC.enh, I18N.t('tip.190')],
    [TIC.stone, I18N.t('tip.204')],
    [('<span class="tic tic-text y">' + I18N.t('tip.205') + '' + '</span>'), I18N.t('tip.206')],
    [('<span class="tic tic-text r">' + I18N.t('tip.207') + '' + '</span>'), I18N.t('tip.208')],
  ],
});
let TIP_ICONS = __mk_TIP_ICONS();
document.addEventListener('langprep', () => { TIP_ICONS = __mk_TIP_ICONS(); });
const TIP_GAP = 12;

let tipsActive = false;
let tipRelayoutTimer = null;

function tipActiveView() {
  const btn = document.querySelector('.nav-btn.active');
  return btn ? btn.dataset.tab : null;
}

function tipVisibleRect(el) {
  if (!el || !el.offsetParent) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4 || r.bottom < 0 || r.top > window.innerHeight) return null;
  return r;
}

// 依 side 算出對話框位置與箭頭位置
function tipPlace(side, r, w, h) {
  const vw = window.innerWidth, vh = window.innerHeight;
  const clampX = (x) => Math.min(Math.max(x, 8), vw - w - 8);
  const clampY = (y) => Math.min(Math.max(y, 8), vh - h - 8);
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  let x, y, arrow = null, arrowPos = 0;
  if (side === 'bottom') { x = clampX(cx - w / 2); y = r.bottom + TIP_GAP; arrow = 'top'; arrowPos = cx - x; }
  else if (side === 'top') { x = clampX(cx - w / 2); y = r.top - h - TIP_GAP; arrow = 'bottom'; arrowPos = cx - x; }
  else if (side === 'right') { x = r.right + TIP_GAP; y = clampY(cy - h / 2); arrow = 'left'; arrowPos = cy - y; }
  else if (side === 'left') { x = r.left - w - TIP_GAP; y = clampY(cy - h / 2); arrow = 'right'; arrowPos = cy - y; }
  else { // inside-（top|bottom）-（left|right）：放在區域內側角落，箭頭指向區域邊緣
    const [, v, hz] = side.split('-');
    const top = Math.max(r.top, 0), bottom = Math.min(r.bottom, vh);
    x = hz === 'left' ? r.left + 16 : r.right - w - 16;
    y = v === 'top' ? top + 16 : bottom - h - 16;
  }
  const fits = x >= 4 && y >= 4 && x + w <= vw - 4 && y + h <= vh - 4;
  return { x, y, arrow, arrowPos: Math.min(Math.max(arrowPos, 14), (arrow === 'left' || arrow === 'right' ? h : w) - 14), fits };
}

function tipOverlaps(a, list) {
  return list.some(b => a.x < b.x + b.w + 6 && a.x + a.w + 6 > b.x && a.y < b.y + b.h + 6 && a.y + a.h + 6 > b.y);
}

// 指定的幾側都放不下時：在畫面上找離這個區域最近、不蓋到其他說明的空位
function tipFreeSpot(r, w, h, placed) {
  const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
  const avoid = r.height < 120 ? [...placed, { x: r.left, y: r.top, w: r.width, h: r.height }] : placed; // 小區域：也不要蓋住它自己
  let best = null, bestD = Infinity;
  for (let y = 8; y + h <= window.innerHeight - 8; y += 12) {
    for (let x = 8; x + w <= window.innerWidth - 8; x += 12) {
      const d = Math.hypot(x + w / 2 - cx, y + h / 2 - cy);
      if (d < bestD && !tipOverlaps({ x, y, w, h }, avoid)) { best = { x, y, arrow: null }; bestD = d; }
    }
  }
  return best;
}

function renderTips() {
  let layer = document.getElementById('tip-layer');
  document.querySelectorAll('.tip-target').forEach(el => el.classList.remove('tip-target'));
  if (!tipsActive) { if (layer) layer.remove(); return; }
  if (!layer) {
    layer = document.createElement('div');
    layer.id = 'tip-layer';
    document.body.appendChild(layer);
  }
  const intro = TIP_INTRO[tipActiveView()];
  layer.innerHTML = `<div class="tip-hint">${I18N.t('tip.209', {1: intro ? `<b>${intro}</b>` : ''})}</div>`;

  const placed = [];
  // 圖示說明：固定在右下角，區塊說明避開這個位置
  const icons = TIP_ICONS[tipActiveView()] || [];
  if (icons.length) {
    const lg = document.createElement('div');
    lg.className = `tip-legend${icons.length > 8 ? ' wide' : ''}`;
    lg.innerHTML = `<h5>${I18N.t('tip.210')}</h5><ul>${icons.map(([ic, text]) => `<li>${ic}<span class="tic-sep">：</span><span>${text}</span></li>`).join('')}</ul>`;
    layer.appendChild(lg);
    const lr = lg.getBoundingClientRect();
    placed.push({ x: lr.left, y: lr.top, w: lr.width, h: lr.height });
  }
  const hintBox = layer.firstChild.getBoundingClientRect(); // 圖示說明加入後再量（窄視窗時會改靠左）
  placed.push({ x: hintBox.left, y: hintBox.top, w: hintBox.width, h: hintBox.height });
  (TIP_DEFS[tipActiveView()] || []).forEach((def, i) => {
    const target = document.querySelector(def.sel);
    const r = tipVisibleRect(target);
    if (!r) return;
    const el = document.createElement('div');
    el.className = 'tip-bubble';
    el.innerHTML = `<h5><span class="tip-num">${i + 1}</span>${def.title}</h5><ul>${def.items.map(t => `<li>${t}</li>`).join('')}</ul>`;
    el.style.visibility = 'hidden';
    layer.appendChild(el);
    const w = el.offsetWidth, h = el.offsetHeight;
    let pos = null;
    for (const side of def.sides) {
      const p = tipPlace(side, r, w, h);
      if (p.fits && !tipOverlaps({ x: p.x, y: p.y, w, h }, placed)) { pos = p; break; }
    }
    if (!pos) pos = tipFreeSpot(r, w, h, placed) || def.sides.map(s => tipPlace(s, r, w, h)).find(p => p.fits);
    if (!pos) { el.remove(); return; }
    el.style.left = `${pos.x}px`;
    el.style.top = `${pos.y}px`;
    if (pos.arrow) {
      el.classList.add(`arrow-${pos.arrow}`);
      el.style.setProperty('--arrow', `${pos.arrowPos}px`);
    }
    el.style.visibility = '';
    placed.push({ x: pos.x, y: pos.y, w, h });
    target.classList.add('tip-target');
    // 區域左上角標同一個編號，說明框離得遠也對得起來
    const mark = document.createElement('span');
    mark.className = 'tip-num tip-mark';
    mark.textContent = i + 1;
    mark.style.left = `${Math.max(2, r.left - 9)}px`;
    mark.style.top = `${Math.max(2, r.top - 9)}px`;
    layer.appendChild(mark);
  });
}

function setTipsActive(on) {
  tipsActive = on;
  document.getElementById('btn-tips').classList.toggle('active', on);
  renderTips();
}

// 畫面變動（切換分頁、開啟詳細頁、捲動、縮放視窗）時重新擺放
function scheduleTipRelayout() {
  if (!tipsActive) return;
  clearTimeout(tipRelayoutTimer);
  tipRelayoutTimer = setTimeout(renderTips, 60);
}

function setupTips() {
  document.getElementById('btn-tips').addEventListener('click', (e) => {
    e.stopPropagation();
    setTipsActive(!tipsActive);
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && tipsActive) setTipsActive(false); });
  document.addEventListener('click', scheduleTipRelayout);
  // 滑鼠移到對話框上時淡出（對話框不攔截滑鼠，底下仍可點）
  let dimFrame = null;
  document.addEventListener('mousemove', (e) => {
    if (!tipsActive || dimFrame) return;
    dimFrame = requestAnimationFrame(() => {
      dimFrame = null;
      document.querySelectorAll('.tip-bubble, .tip-legend').forEach(b => {
        const r = b.getBoundingClientRect();
        b.classList.toggle('tip-dim', e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
      });
    });
  });
  window.addEventListener('resize', scheduleTipRelayout);
  document.addEventListener('scroll', scheduleTipRelayout, true);
}

setupTips();

document.addEventListener('langchange', () => {
  try {
    if (typeof applyMonsterFilters === 'function') applyMonsterFilters(true);
    const cur = currentDetailsMonsterId && monstersMap[currentDetailsMonsterId];
    if (cur) renderMonsterDetailInto(embeddedDetailBody, cur, (petId) => showMonsterDetails(petId));
  } catch (e) { console.error(e); }
});

// -------------------------------------------------------------
// 做寵神器大清單：只畫捲到附近的部分（建置時接在 renderer.js 後面）
// 合成樹很大時，作業區與等級需求表會有上萬列；全部畫出來要幾十萬個元素，整頁會卡住。
// 超過 PM_LAZY_MIN 列就分段：每段先用空白撐出高度，捲到附近才畫；
// 搜尋、定位、警示跳轉要找的列，先用資料找到是哪一段再畫出來。
// -------------------------------------------------------------
const PM_LAZY_MIN = 150, PM_CHUNK = 20;

// sections: [{ cls, title, items, html(item), empty, done }]；bind(root)：替 root 裡的元素掛事件
function pmLazy(list, sections, bind, rowPx) {
  const at = list.scrollTop, old = list._lazy;
  // 重畫時各段沿用原本的高度，畫面才會停在原位
  const kept = old ? old.chunks.map(c => (c.el.isConnected ? c.el.offsetHeight : 0)) : [];
  if (old) {
    old.io.disconnect();
    const drawn = old.chunks.filter(c => c.filled && c.el.offsetHeight);
    rowPx = drawn.length ? drawn.reduce((s, c) => s + c.el.offsetHeight, 0) / drawn.reduce((s, c) => s + c.items.length, 0) : old.px;
  }
  list._lazy = null;
  if (sections.reduce((s, x) => s + x.items.length, 0) <= PM_LAZY_MIN) {
    list.innerHTML = sections.map(s => `<div class="${s.cls}">${s.title}${s.items.map(s.html).join('') || s.empty || ''}</div>`).join('');
    bind(list);
    return;
  }
  const chunks = [];
  list.innerHTML = sections.map(s => {
    let body = '';
    for (let i = 0; i < s.items.length; i += PM_CHUNK) {
      const items = s.items.slice(i, i + PM_CHUNK);
      const was = old && old.chunks[chunks.length];
      const h = was && was.items.length === items.length && kept[chunks.length] || Math.round(items.length * rowPx);
      body += `<div class="pm-chunk" data-c="${chunks.length}" style="height:${h}px"></div>`;
      chunks.push({ items, html: s.html, done: !!s.done, filled: false });
    }
    return `<div class="${s.cls}">${s.title}${body || s.empty || ''}</div>`;
  }).join('');
  const state = list._lazy = { chunks, bind, px: rowPx };
  chunks.forEach(c => { c.state = state; });
  state.io = new IntersectionObserver(entries => entries.forEach(e => { if (e.isIntersecting) pmFill(state, state.chunks[e.target.dataset.c]); }), { root: list, rootMargin: '700px 0px' });
  list.querySelectorAll('.pm-chunk').forEach((el, i) => { chunks[i].el = el; state.io.observe(el); });
  list.scrollTop = at;
  if (!list.clientHeight) return; // 沒顯示：出現時再畫
  const box = list.getBoundingClientRect(); // 目前看得到的部分立刻畫好，不閃空白
  for (const c of chunks) {
    const r = c.el.getBoundingClientRect();
    if (r.top > box.bottom + 300) break;
    if (r.bottom > box.top - 300) pmFill(state, c);
  }
  list.scrollTop = at;
}

function pmFill(state, chunk) {
  if (!chunk || chunk.filled) return;
  chunk.filled = true;
  state.io.unobserve(chunk.el);
  chunk.el.innerHTML = chunk.items.map(chunk.html).join('');
  chunk.el.style.height = '';
  state.bind(chunk.el);
}

const pmLazyOf = (list) => (list._lazy && list._lazy.chunks.length && list._lazy.chunks[0].el.isConnected ? list._lazy : null);

// 把含有符合項目的那一段（和前後段）畫出來
function pmLazyFill(list, test) {
  const state = pmLazyOf(list);
  if (!state) return;
  const i = state.chunks.findIndex(c => c.items.some(item => test(item, c)));
  if (i >= 0) [i - 1, i, i + 1].forEach(n => pmFill(state, state.chunks[n]));
}

// 作業區裡所有寵物格（依畫面順序），不用先畫出來
function pmCellRefs(state) {
  return state.chunks.flatMap(chunk => chunk.items.flatMap(g => [g.a, g.b, g.node].map(n => ({ chunk, path: n.path, name: petMaterialName(n.name) }))));
}
function pmRefEl(x) {
  if (!x || !x.chunk) return x;
  const state = x.chunk.state, i = state.chunks.indexOf(x.chunk);
  [i - 1, i, i + 1].forEach(n => pmFill(state, state.chunks[n]));
  return x.chunk.el.querySelector(`.pm-pet[data-path="${x.path}"]`);
}

// 等級需求表的搜尋：清單很大時，用資料篩選後重畫
function pmLazyFilter(side, q, emptyHtml) {
  if (q === side._q) return;
  side._q = q;
  const src = side._src;
  const hit = (n) => !q || n.name.toLowerCase().includes(q) || petAliasHit(n.name, q) || petDisplayAliasHit(petDisplayName(n.name), q);
  const sections = src.sections.map(s => ({ ...s, items: s.items.filter(hit) })).filter(s => s.items.length);
  side.scrollTop = 0;
  pmLazy(side, sections, src.bind, side._lazy ? side._lazy.px : 34);
  if (!sections.length) side.innerHTML = emptyHtml;
}

// 跳到等級需求表的某一列前：被搜尋條件濾掉時清除搜尋，再把那一段畫出來
function pmLazyRow(list, path) {
  if (!list._src) return;
  if (list._q && !list.querySelector(`[data-path="${path}"]`) && !(pmLazyOf(list) || { chunks: [] }).chunks.some(c => c.items.some(n => n.path === path))) {
    pmSearchBox('side').value = '';
    pmApplySideFilter(list, pmSearchBox('side'));
  }
  pmLazyFill(list, n => n.path === path);
}
