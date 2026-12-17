# Loli Tree ~~ Mixmaster wiki（網頁版）

Mixmaster 玩家自製的**非官方**輔助網站：寵物圖鑑、地圖資訊、合成樹、做寵神器、製作追蹤、GP 計算器。
支援 繁體中文 / 简体中文 / English / 日本語。

**作者：蘿生門（lolicon）**

> **免責聲明**
> 本站為玩家自製的非官方 Wiki，與遊戲開發商及營運商無關。
> Mixmaster 及相關名稱、圖片、資料的著作權與商標權，均屬各自權利人所有。
> 本站僅供資訊查詢與攻略輔助，不涉及任何商業營利。若有疑慮，請透過 GitHub Issues 聯絡。
>
> *This is an unofficial, fan-made wiki and is not affiliated with the game's developer or operator. Mixmaster and all related names, images, and data are the property of their respective owners. This site is for informational and guide purposes only and is non-commercial. For any concerns, please contact us via GitHub Issues.*

---

## 功能

| 功能 | 說明 |
|---|---|
| 寵物圖鑑 | 搜尋、依種族與條件篩選，查看詳情、棲息地圖、掉落與合成用途 |
| 地圖資訊 | 地圖、道具、NPC 的查詢與關聯 |
| 寵物合成樹 | 展開合成路線、切換公式、鎖定分支、材料統計、子合成樹與子樹管理器 |
| 做寵神器 | 依合成樹產生製作清單，逐步勾選完成 |
| 製作追蹤 | 追蹤實際製作進度 |
| GP 計算器 | 價格表與成本計算 |
| 便利貼 | 隨處可貼的筆記，可貼在合成樹的寵物上 |

## 使用方式

直接用瀏覽器開啟網址即可，不需要安裝、不需要註冊、不需要登入。
建議使用最新版的 Chrome 或 Edge。其他瀏覽器與手機版面尚未完整測試。

### 存檔與開啟

- **儲存檔案**：下載 `.json` 存檔，裡面有你的合成樹、進度、便利貼等資料。要還原資料，請用這個檔案。
- **開啟存檔**：讀回先前存的 `.json`，還原成合成樹頁籤。
- **另存為 PDF**：直接下載 PDF，僅供閱讀與保存合成樹資料（封面、目錄、材料清單、合成公式、成本表）。
  **PDF 無法用來還原資料**；每頁是圖片，文字無法選取。
- 本站沒有自動存檔，也沒有伺服器：你的資料只存在你的瀏覽器與你下載的檔案裡，不會上傳到任何地方。
  清除瀏覽器資料前，請先儲存 `.json`。

### 語言

右上角可切換語言，切換後立即生效。
官方原始資料（寵物、地圖、道具、NPC 的名稱等）**不翻譯**，維持官方原文；介面與本站自製的說明文字則有四種語言。
翻譯內容可能仍有疏漏，歡迎回報。

## 資料與版權

- 寵物、地圖、道具等遊戲資料與圖片，其權利屬於遊戲的權利人，本站只是整理方便查詢。
- 網頁中的遊戲資料已加密後放入倉庫（`data/app-data.*.bin`），瀏覽時在你的瀏覽器中解密。
  這只是避免資料被直接複製或被搜尋引擎收錄，並不是真正的保密機制。
- 若權利人要求下架或修改，請透過下方聯絡方式告知，本站將儘速處理。

## 第三方套件與授權

| 套件 | 用途 | 授權 |
|---|---|---|
| [html2canvas](https://html2canvas.hertzen.com/) 1.4.1 | PDF 匯出時把頁面轉成圖片 | MIT |
| [jsPDF](https://github.com/parallax/jsPDF) 2.5.2 | 組成並下載 PDF | MIT |
| [Bootstrap Icons](https://icons.getbootstrap.com/) | 介面圖示 | MIT |
| [Orbitron](https://fonts.google.com/specimen/Orbitron)、[Outfit](https://fonts.google.com/specimen/Outfit)（透過 Fontsource） | 字型 | SIL Open Font License 1.1 |

## 授權

本站自行撰寫的程式碼為**保留所有權利**（非開源授權），詳見 [LICENSE](LICENSE)：
- 歡迎個人、非商業地使用本站。
- 未經作者書面同意，不得複製、修改、重新發布或商用本站程式。
- 遊戲的資料與圖片不屬於本站，不在授權範圍內。
- 上表的第三方套件仍依各自授權使用。

## 聯絡

問題回報、翻譯修正與下架要求，請至本倉庫的 [Issues](../../issues) 頁面留言。

---

# English summary

Author: 蘿生門 (lolicon)

An unofficial, fan-made companion site for Mixmaster: monster list, map list, MixTree, Hench Maker, Craft Tracker, and GP Calculator, in Traditional Chinese, Simplified Chinese, English, and Japanese.

- **No account, no server.** Your data stays in your browser. Use *Save File* (`.json`) to back up and restore; *Save as PDF* is for reading only and cannot restore data.
- **Official game data** (names, images) is not translated and remains the property of its owners. The data shipped with this site is encrypted only to discourage bulk copying; this is not real secrecy.
- **License:** the site's own code is all-rights-reserved (see [LICENSE](LICENSE)): free to use the website, but no copying, modification, redistribution, or commercial use without written permission.
- **Unofficial and non-commercial.** Not affiliated with the game's developer or operator. Takedown requests are welcome and will be handled promptly; please open an [Issue](../../issues) in this repository.
