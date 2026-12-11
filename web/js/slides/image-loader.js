/**
 * 圖片集簡報載入（自然排序 + 記憶體清理）
 */

const naturalCollator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export class ImageSlideDeck {
  constructor(items, deckName) {
    this.type = 'images';
    this.name = deckName;
    this.items = items; // [{ name, url }]
    this.pageCount = items.length;
    this.pageTexts = new Array(this.pageCount).fill('');
    this.pageNotes = new Array(this.pageCount).fill('');
  }

  static fromFiles(files) {
    const sorted = Array.from(files).sort((a, b) => naturalCollator.compare(a.name, b.name));
    const items = sorted.map((file) => ({
      name: file.name,
      url: URL.createObjectURL(file),
    }));
    const deckName = items.length === 1 ? items[0].name : `圖片簡報（${items.length} 頁）`;
    return new ImageSlideDeck(items, deckName);
  }

  getImageUrl(pageIndex) {
    return this.items[pageIndex]?.url || '';
  }

  getPageContext(pageIndex) {
    const text = this.pageTexts[pageIndex] || '';
    const note = this.pageNotes[pageIndex] || '';
    const title = this.items[pageIndex]?.name?.replace(/\.[^.]+$/, '') || '';
    return [text || title, note ? `[備忘錄] ${note}` : ''].filter(Boolean).join('\n');
  }

  getPageTitle(pageIndex) {
    return this.items[pageIndex]?.name || `圖片 ${pageIndex + 1}`;
  }

  dispose() {
    for (const item of this.items) {
      try {
        URL.revokeObjectURL(item.url);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * 內建互動範例簡報（免上傳檔案即可體驗翻頁語境 + 雙語翻譯）
 */
export class DemoSlideDeck {
  constructor() {
    this.type = 'demo';
    this.name = '互動範例簡報（AI 講課示範）';
    this.slides = [
      {
        tag: 'SLIDE 01 · INTRODUCTION',
        title: 'AI 即時雙語講課系統設計',
        bullets: [
          '純前端零後端架構：部署於 GitHub Pages，任何電腦打開瀏覽器即可上課',
          '簡報語境增強（Context-Aware）：自動將當頁專業術語注入 Gemini 翻譯引擎',
          '獨立彈出字幕視窗：支援雙螢幕投影、Zoom / Meet 與 OBS 綠幕去背',
        ],
        note: '講者開場：歡迎大家參加今天的分享，我們將示範如何透過 Gemini API 建立低延遲的雙語字幕講課系統。',
      },
      {
        tag: 'SLIDE 02 · ARCHITECTURE',
        title: '雙引擎低延遲語音翻譯管線',
        bullets: [
          '模式 A（Gemini Flash 智慧切段）：前端 VAD 偵測語句停頓，精準辨識中英夾雜',
          '模式 B（Gemini Live API WebSocket）：16kHz PCM 原生音訊串流直出字幕',
          '搭配瀏覽器 Web Speech API 零延遲草稿，大幅降低聽眾閱讀等待感',
        ],
        note: '重點術語：VAD (Voice Activity Detection)、PCM 16kHz、BidiGenerateContent、BroadcastChannel。',
      },
      {
        tag: 'SLIDE 03 · SKILL PACKAGING',
        title: '封裝為 Antigravity Skill 與課後知識沉澱',
        bullets: [
          '課前：執行 prepare_glossary.py 自動抽取 PPTX/PDF 專業術語表',
          '課中：一鍵啟動本機伺服器或開啟 GitHub Pages 線上版即時講課',
          '課後：匯出雙語 SRT 字幕與 JSON 紀錄，由 Agent 自動產出結構化課程講義',
        ],
        note: '結尾示範：按下右上角逐字稿分頁即可匯出 .srt、.md 與 .json。',
      },
    ];
    this.pageCount = this.slides.length;
    this.pageTexts = this.slides.map((s) => `${s.title}\n${s.bullets.join('\n')}`);
    this.pageNotes = this.slides.map((s) => s.note);
  }

  getSlideData(pageIndex) {
    return this.slides[pageIndex];
  }

  getPageContext(pageIndex) {
    const s = this.slides[pageIndex];
    if (!s) return '';
    return `${s.title}\n${s.bullets.join('\n')}\n[備忘錄] ${s.note}`;
  }

  getPageTitle(pageIndex) {
    return this.slides[pageIndex]?.title || `範例第 ${pageIndex + 1} 頁`;
  }

  dispose() {}
}
