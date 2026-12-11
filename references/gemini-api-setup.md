# Gemini API Key 設定與雙引擎選擇指南

## 1. 取得 Gemini API Key

1. 前往 [Google AI Studio](https://aistudio.google.com/apikey) 並登入 Google 帳號。
2. 點選 **Create API Key** 產生以 `AIzaSy...` 開頭的金鑰。
3. 打開本工具右上角 **⚙ 設定**，貼上 API Key 並按下 **偵測模型**。
4. 系統會自動查詢此金鑰可使用的最新模型清單並套用最佳預設值。

> **隱私與安全說明**
> - API Key 僅儲存於當前電腦瀏覽器的 `localStorage`，不會上傳至任何第三方後端伺服器。
> - 若在教室或會議室的公用電腦使用，下課後請點選設定內的「**公用電腦：立即清除 API Key**」按鈕。

## 2. 兩種即時語音翻譯引擎比較

| 比較項目 | Gemini Flash 智慧切段（預設推薦） | Gemini Live 即時串流（Beta） |
| :--- | :--- | :--- |
| **技術原理** | 前端 VAD 偵測語句停頓 + 輕量 16kHz WAV 呼叫 `generateContent` | WebSocket (`BidiGenerateContent`) 雙向 16kHz PCM 即時串流 |
| **準確度與中英夾雜** | 極高（完整帶入簡報頁文字與 JSON 結構化原文+譯文） | 高（支援即時流式輸出） |
| **穩定度與長時講課** | 極高，無單次連線時間上限，1–3 小時課程不中斷 | 單次 WS 有約 10–15 分鐘上限（程式已內建每 9 分鐘自動無縫續連） |
| **延遲體感** | 勾選「Web Speech 0 延遲草稿」即可即時看字，停頓後 1 秒內定稿 | 串流即時輸出 |
| **適用情境** | 正式研討會、長時間授課、免費 API Key 帳號 | 追求極低延遲、網路環境穩定且帳號支援 Live 模型 |

## 3. 常見疑難排解

- **按下開始沒有收音 / 麥克風無法啟用**：
  - 請確認網址是 `https://`（例如 GitHub Pages）或 `http://localhost:...`，瀏覽器會封鎖一般 `http://` 網域或 `file://` 直接雙擊開啟的麥克風權限。
- **Gemini Live 連線關閉或報錯**：
  - 請先到設定按「偵測模型」更新 Live 模型 ID，或直接切換至「Gemini Flash 智慧切段（推薦）」。
