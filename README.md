# 台灣串流即將下架雷達（TW Streaming Leaving Radar）

純靜態網頁 MVP（v0.1），追蹤台灣區 4 大串流平台 **HBO Max**、**Netflix**、**Disney+**、**Apple TV+** 未來 30 天內即將下架的熱門影集與電影。

## 功能特色

- **即時篩選與搜尋**：依平台（全部 / HBO Max / Netflix / Disney+ / Apple TV+）、類型（全部 / 影集 / 電影）篩選，支援中英文片名即時搜尋。
- **下架倒數與急迫提醒**：依台灣時間（UTC+8）自動計算剩餘天數並由近到遠排序；`<= 7 天` 紅標急迫、`<= 14 天` 橘標提醒。
- **免登入個人追劇清單**：以瀏覽器 `localStorage` 標記「我在追 / 待看」，可一鍵切換只看已收藏片單。
- **一鍵加入行事曆（`.ics`）**：自動產生標準 `.ics` 檔案，預設於預計下架日前 3 天晚間 20:00（台灣時間）提醒。
- **資料透明度**：每筆片單均附消息來源連結，若平台當期查無台灣區公開公告下架日，會如實顯示「本期暫無公開公告下架片單」。

## 專案結構

```text
.
├── index.html               # 主頁面
├── styles.css               # 深色高對比 RWD 樣式（支援 360px 以上）
├── app.js                   # 篩選、搜尋、倒數、localStorage 與 .ics 匯出邏輯
├── favicon.svg              # 網站圖示
└── data/
    └── leaving-soon.json    # 獨立片單資料檔（每週更新只需改這支檔案）
```

## 每週更新 `data/leaving-soon.json` 最簡步驟

本專案為純靜態架構，**不需建置步驟（No build step）**。更新資料只需編輯 [`data/leaving-soon.json`](./data/leaving-soon.json)：

1. 更新頂層 `"lastUpdated"` 為當天日期（格式 `YYYY-MM-DD`）。
2. 在 `"items"` 陣列中新增或替換已查證的下架片單（過期項目網頁會自動隱藏，也可順手清除舊資料）：
   ```json
   {
     "id": "netflix-example-20270201",
     "titleZh": "中文片名",
     "titleEn": "English Title",
     "platform": "Netflix",
     "type": "電影",
     "leaveDate": "2027-02-01",
     "year": 2024,
     "note": "選填簡短說明",
     "sourceName": "來源名稱",
     "sourceUrl": "https://來源網址"
   }
   ```
   - `platform` 支援：`"HBO Max"`、`"Netflix"`、`"Disney+"`、`"Apple TV+"`
   - `type` 支援：`"影集"`、`"電影"`
3. 若某平台新增了公開下架片單，將 `"platformStatus.<平台>.hasData"` 改為 `true` 並更新 `"note"` 與 `"checkedDate"`。
4. Commit 並 Push 到 `main` 分支（或直接在 GitHub 網頁版編輯 Commit），Cloudflare Pages 即會自動重新部署上線。

## 本機預覽

```bash
python3 -m http.server 8788
```

開啟 `http://localhost:8788` 即可預覽。

## 免責聲明

本站資料彙整自公開串流追蹤網站與媒體報導，台灣區實際下架時間與片單異動請以各平台 App 內官方公告為準。
