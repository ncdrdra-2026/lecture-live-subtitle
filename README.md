# Lecture Live Subtitle — 線上講課簡報即時翻譯字幕工具（含 Antigravity Skill）

純前端、零後端伺服器、跨電腦即開即用的 **線上講課簡報與即時雙語翻譯字幕工具**，由 **Google Gemini API** 驅動，同時完整封裝為 **Antigravity Skill**，支援一鍵上架 **GitHub Pages**。

## 核心特色

- **跨電腦零安裝**：純靜態 Web App，部署至 GitHub Pages 後自帶 HTTPS，任何電腦打開瀏覽器填入自己的 Gemini API Key（僅存於該電腦 `localStorage`，支援公用電腦一鍵清除）即可開講。
- **簡報上傳＋翻譯語境增強（Context-Aware）**：
  - 支援 **PDF**（`PDF.js` 高解析渲染＋自動抽文字）、**圖片集（PNG/JPG/WebP）** 與內建互動範例簡報。
  - 支援拖入 **`.pptx`** 自動抽取每頁投影片文字、**講者備忘錄（Speaker Notes）**與候選專有名詞表，翻頁時自動同步給 Gemini，大幅提升專業術語辨識與翻譯準確率。
- **Gemini 雙引擎即時語音翻譯**：
  - **Gemini Flash 智慧切段（推薦主力）**：前端 `AudioWorklet` 16kHz PCM + VAD 靜音切段，搭配選配 Web Speech 零延遲草稿，極穩支援長時授課與中英夾雜。
  - **Gemini Live API 即時串流（Beta）**：直連 `BidiGenerateContent` WebSocket，內建自動偵測 `native-audio` / `TEXT` 模式與每 9 分鐘自動續連。
  - 內建「**偵測模型**」按鈕，自動查詢當前 API Key 可用模型，不怕模型版本更迭。
- **專業講課介面與獨立字幕視窗**：
  - 全螢幕簡報＋可拖曳高度雙語字幕區（支援譯文優先／原文優先／僅譯文／高對比黃字）。
  - 一鍵開啟 **獨立彈出字幕視窗（Pop-out）**，透過 `BroadcastChannel` 毫秒級同步，內建 **綠幕去背（Chroma Key）** 方便 OBS / Zoom / Google Meet 疊加。
- **課後一鍵匯出**：支援 **`.srt` 雙語字幕檔**、**`.md` 逐頁講義** 與 **`.json` 原始時間軸紀錄**。

---

## 快速開始

### 方式一：本機一鍵啟動（免裝任何套件）

只需要 Python 3（標準函式庫即可，不需 `npm install`）：

```bash
python scripts/start_local.py
```

自動開啟 `http://localhost:8765/` 後：
1. 點擊右上角 **⚙ 設定**，貼上你的 [Google AI Studio](https://aistudio.google.com/apikey) Gemini API Key 並點擊 **偵測模型** → **儲存設定**。
2. 拖入 PDF / 圖片簡報（或先點「**載入互動範例簡報**」體驗），再按 **開始即時翻譯**。

### 方式二：部署到 GitHub Pages（跨電腦開網址即用）

- **線上網址**：https://ncdrdra-2026.github.io/lecture-live-subtitle/

1. 將本專案推送至 GitHub Repository（預設分支 `main`）。
2. 前往 GitHub 專案的 **Settings → Pages → Build and deployment**，將 **Source** 改為 **GitHub Actions**。
3. Workflow（`.github/workflows/deploy-pages.yml`）會自動將 `web/` 部署至上述 HTTPS 網址。

### 方式三：安裝為 Antigravity Skill

將整個 Repository 複製到你的專案或全域 Skill 目錄：

```bash
# 全域安裝（所有專案皆可使用）
git clone https://github.com/ncdrdra-2026/lecture-live-subtitle.git ~/.gemini/config/skills/lecture-live-subtitle

# 或僅安裝於單一工作區
git clone https://github.com/ncdrdra-2026/lecture-live-subtitle.git .agents/skills/lecture-live-subtitle
```

安裝後即可直接對 Antigravity 下指令：
- 「幫我從 `slides.pptx` 抽出講課術語表並啟動即時翻譯字幕工具」
- 「把剛才匯出的 `lecture-transcript-2026-12-11.json` 整理成雙語課程講義」

---

## Skill 輔助腳本說明

| 腳本 | 用途 | 範例指令 |
| :--- | :--- | :--- |
| `scripts/start_local.py` | 啟動本機 HTTP 伺服器（`localhost` 支援麥克風） | `python scripts/start_local.py` |
| `scripts/prepare_glossary.py` | 課前從 `.pptx` / `.pdf` 抽取每頁文字、講者備忘錄與術語表 `glossary.json` | `python scripts/prepare_glossary.py talk.pptx -o glossary.json --domain "AI 架構"` |
| `scripts/format_notes.py` | 課後將匯出的 `.json` 逐字稿轉成含簡報頁碼表格的雙語 Markdown 講義 | `python scripts/format_notes.py lecture-transcript.json -o handout.md` |

---

## 專案目錄結構

```text
lecture-live-subtitle/
├── SKILL.md                           # Antigravity Skill 主設定檔
├── README.md                          # 專案說明文件
├── .github/workflows/deploy-pages.yml # GitHub Pages 自動部署工作流程
├── scripts/                           # Skill 課前／課中／課後輔助腳本
│   ├── start_local.py
│   ├── prepare_glossary.py
│   └── format_notes.py
├── references/                        # 進階設定與視訊會議實戰指南
│   ├── gemini-api-setup.md
│   └── presentation-tips.md
└── web/                               # 純靜態 Web App 本體（部署根目錄）
    ├── index.html
    ├── subtitle-window.html
    ├── styles/main.css
    └── js/
        ├── app.js
        ├── config.js
        ├── audio/
        ├── gemini/
        ├── slides/
        ├── ui/
        └── utils/
```
