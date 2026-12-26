# 台灣串流即將下架雷達（TW Streaming Leaving Radar）

線上網址：**https://lastchance.nocodedaddy.tw**

純靜態網頁 MVP（v0.2），追蹤台灣區 4 大串流平台 **HBO Max**、**Netflix**、**Disney+**、**Apple TV+** 未來 30 天內即將下架的熱門影集與電影。

## 功能特色

- **雙層資料透明度標示**：
  - `台灣確認`：台灣區公開追蹤來源（Netflix 電影與影集，以及台灣 App 確認片單）。
  - `亞太預警 HK/SG`：Movie of the Night 香港／新加坡亞太區同步即將下架預警（HBO Max、Disney+、Apple TV+），附一鍵切換「含亞太預警」開關。
- **即時篩選與搜尋**：依平台（全部 / HBO Max / Netflix / Disney+ / Apple TV+）、類型（全部 / 影集 / 電影）篩選，支援中英文片名即時搜尋。
- **下架倒數與急迫提醒**：依台灣時間（UTC+8）自動計算剩餘天數並由近到遠排序；`<= 7 天` 紅標急迫、`<= 14 天` 橘標提醒。
- **免登入個人追劇清單**：以瀏覽器 `localStorage` 標記「我在追 / 待看」，可一鍵切換只看已收藏片單。
- **一鍵加入 Google 日曆**：點擊自動開啟 Google 日曆並預填片名、預設下架日前 3 天晚間 20:00（台灣時間）提醒與來源連結。

## 專案結構

```text
.
├── index.html                           # 主頁面（含 OG / Twitter Card 與 GA4）
├── styles.css                           # 深色高對比 RWD 樣式（支援 360px 以上）
├── app.js                               # 篩選、搜尋、倒數、localStorage 與 Google 日曆連結
├── favicon.svg                          # 網站圖示
├── og-image.png                         # 1200×630 社群分享封面圖
├── data/
│   ├── leaving-soon.json                # 獨立片單資料檔
│   └── manual-overrides.json            # 手動補充／覆寫片單（自動更新時會保留）
├── scripts/
│   └── update-data.mjs                  # 每日自動更新腳本（零外部依賴）
└── .github/workflows/
    └── update-data.yml                  # 每日台灣時間 08:15 自動更新並推送部署
```

## 啟用全自動每日更新（免費 3 步驟）

GitHub Actions 排程（`.github/workflows/update-data.yml`）已建置完成，**每天台灣時間 08:15** 會自動執行並觸發 Cloudflare Pages 重新部署。

若要讓 **HBO Max / Disney+ / Apple TV+** 每天自動透過 Movie of the Night API 更新，只需設定 1 個免費 Secret：

1. 前往 [Movie of the Night Developers](https://developers.movieofthenight.com/) 免費註冊帳號並取得 API Key（免綁信用卡）。
2. 在本 GitHub Repo 進入 **Settings → Secrets and variables → Actions → New repository secret**：
   - **必填（啟用三平台亞太預警）**：名稱填 `MOTN_API_KEY`，值貼上剛取得的 API Key。
   - **選填（自動翻譯為台灣繁體中文片名）**：名稱填 `TMDB_API_KEY`，值貼上免費的 [TMDB API Key](https://www.themoviedb.org/settings/api)。
   - *（如果你是用 RapidAPI 拿的 Key，多加一個 Secret `MOTN_USE_RAPIDAPI` 設為 `true` 即可）*
3. 到 Repo 的 **Actions → Update Leaving Soon Data → Run workflow** 手動按一次立即執行測試，之後就會每天自動更新！

## 手動補充或覆寫台灣區片單

隨時編輯 [`data/manual-overrides.json`](./data/manual-overrides.json) 加入台灣 App 內看到的下架消息（自動更新合併時會優先保留，不會被覆蓋）：

```json
{
  "id": "hbomax-example-20270201",
  "titleZh": "中文片名",
  "titleEn": "English Title",
  "platform": "HBO Max",
  "type": "影集",
  "regionScope": "TW",
  "leaveDate": "2027-02-01",
  "year": 2024,
  "note": "台灣區 App 標示",
  "sourceName": "平台 App 公告",
  "sourceUrl": "https://www.hbomax.com/tw/zh"
}
```

## 本機預覽

```bash
python3 -m http.server 8788
```

開啟 `http://localhost:8788` 即可預覽。
