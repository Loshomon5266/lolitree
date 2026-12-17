// 語言切換後重畫畫面（各功能的畫面是用程式動態產生的，要再畫一次才會換成新語言）
(() => {
  'use strict';
  const run = (fn) => { try { fn(); } catch (e) { console.error('[i18n refresh]', e); } };
  const shown = (id) => { const el = document.getElementById(id); return !!el && !el.classList.contains('hidden'); };
  document.addEventListener('langchange', () => {
    // 寵物圖鑑／地圖頁
    run(() => applyMonsterFilters(true));
    run(() => { const cur = currentDetailsMonsterId && monstersMap[currentDetailsMonsterId]; if (cur) renderMonsterDetailInto(embeddedDetailBody, cur, (petId) => showMonsterDetails(petId)); });
    run(() => applyMapFilters());
    run(() => { if (shown('detail-modal-overlay')) renderDetailModal(); });
    // 合成樹
    run(() => renderSynthesisTabsNow()); run(() => renderActiveSynthesisTreeNow()); run(() => renderMaterialSummaryNow());
    run(() => { if (shown('favorite-modal-overlay')) renderFavoriteModal(); });
    run(() => { const w = document.getElementById('sub-window'); if (w && !w.classList.contains('hidden')) renderSubManager(); });
    // 做寵神器／製作追蹤／GP
    run(() => renderPetMakerTabs()); run(() => renderPetMakerNow());
    run(() => { pmNav.relabel(); if (pmNav.open) pmNav.render(); });
    run(() => renderTracker(false));
    run(() => { trackNav.relabel(); if (trackNav.open) trackNav.render(); });
    run(() => renderGpTabs()); run(() => renderGpCalculator());
    // 便利貼、使用說明
    run(() => renderAllNotes()); run(() => renderNoteList());
    run(() => { if (tipsActive) renderTips(); });
  });
})();
