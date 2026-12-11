/**
 * PDF.js 簡報載入、高畫質 Canvas 渲染與背景逐頁文字抽取
 * - 透過同源 Blob URL 載入 Worker（避免 GitHub Pages 跨網域 Worker 失敗），失敗自動降級
 * - 支援繁體中文 CMap 字型表，避免中文 PDF 簡報缺字
 * - 立刻顯示第 1 頁，其餘頁文字於背景非同步抽取不卡頓
 */

const PDFJS_VERSION = '3.11.174';
const PDF_WORKER_URL = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.worker.min.js`;
const PDF_CMAP_URL = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/cmaps/`;

let resolvedWorkerBlobUrl = null;
let workerInitAttempted = false;

async function ensurePdfJsReady() {
  if (!window.pdfjsLib) {
    throw new Error('PDF.js 尚未載入，請確認網路連線後重新整理頁面。');
  }
  if (!workerInitAttempted) {
    workerInitAttempted = true;
    try {
      const resp = await fetch(PDF_WORKER_URL);
      if (resp.ok) {
        const code = await resp.text();
        const blob = new Blob([code], { type: 'application/javascript' });
        resolvedWorkerBlobUrl = URL.createObjectURL(blob);
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = resolvedWorkerBlobUrl;
      } else {
        window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL;
      }
    } catch {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL;
    }
  }
  return window.pdfjsLib;
}

export class PdfSlideDeck {
  constructor(pdfDoc, fileName) {
    this.type = 'pdf';
    this.pdfDoc = pdfDoc;
    this.name = fileName;
    this.pageCount = pdfDoc.numPages;
    this.pageTexts = new Array(this.pageCount).fill('');
    this.pageNotes = new Array(this.pageCount).fill('');
    this.thumbnails = new Array(this.pageCount).fill(null);
    this._renderTask = null;
    this._disposed = false;
  }

  static async fromFile(file, { onTextReady } = {}) {
    const pdfjsLib = await ensurePdfJsReady();
    const arrayBuffer = await file.arrayBuffer();

    const baseParams = {
      data: arrayBuffer.slice(0),
      cMapUrl: PDF_CMAP_URL,
      cMapPacked: true,
    };

    let pdfDoc;
    try {
      pdfDoc = await pdfjsLib.getDocument(baseParams).promise;
    } catch (workerErr) {
      console.warn('PDF Worker 載入失敗，自動降級為主執行緒解析:', workerErr);
      pdfDoc = await pdfjsLib.getDocument({
        data: arrayBuffer.slice(0),
        cMapUrl: PDF_CMAP_URL,
        cMapPacked: true,
        disableWorker: true,
      }).promise;
    }

    const deck = new PdfSlideDeck(pdfDoc, file.name);
    // 先抽第 1 頁文字讓語境立即可用，其餘頁面在背景抽完回報
    await deck.extractPageText(0);
    deck.extractRemainingTextsInBackground(onTextReady);
    return deck;
  }

  async extractPageText(pageIndex) {
    if (this._disposed || pageIndex < 0 || pageIndex >= this.pageCount) return '';
    if (this.pageTexts[pageIndex]) return this.pageTexts[pageIndex];
    try {
      const page = await this.pdfDoc.getPage(pageIndex + 1);
      const textContent = await page.getTextContent();
      const text = textContent.items
        .map((item) => item.str || '')
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      this.pageTexts[pageIndex] = text;
      return text;
    } catch (err) {
      console.warn(`PDF 第 ${pageIndex + 1} 頁文字抽取失敗:`, err);
      return '';
    }
  }

  async extractRemainingTextsInBackground(onTextReady) {
    for (let i = 1; i < this.pageCount; i += 1) {
      if (this._disposed) return;
      await this.extractPageText(i);
    }
    if (!this._disposed) {
      onTextReady?.(this);
    }
  }

  async renderPageToCanvas(pageIndex, canvas, containerWidth, containerHeight) {
    if (this._disposed) return;
    const pageNum = pageIndex + 1;
    const page = await this.pdfDoc.getPage(pageNum);

    if (this._renderTask) {
      try {
        this._renderTask.cancel();
      } catch {
        // ignore cancel error
      }
    }

    const baseViewport = page.getViewport({ scale: 1 });
    const safeW = Math.max(240, (containerWidth || 800) - 28);
    const safeH = Math.max(180, (containerHeight || 480) - 28);
    const fitScale = Math.min(safeW / baseViewport.width, safeH / baseViewport.height);
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const viewport = page.getViewport({ scale: fitScale * dpr });
    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);
    canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
    canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;

    const ctx = canvas.getContext('2d', { alpha: false });
    this._renderTask = page.render({ canvasContext: ctx, viewport });
    try {
      await this._renderTask.promise;
    } catch (err) {
      if (err?.name !== 'RenderingCancelledException') throw err;
    } finally {
      this._renderTask = null;
    }
  }

  async generateThumbnail(pageIndex) {
    if (this._disposed) return '';
    if (this.thumbnails[pageIndex]) return this.thumbnails[pageIndex];
    const page = await this.pdfDoc.getPage(pageIndex + 1);
    const baseViewport = page.getViewport({ scale: 1 });
    const targetWidth = 144;
    const scale = targetWidth / baseViewport.width;
    const viewport = page.getViewport({ scale });

    const offscreen = document.createElement('canvas');
    offscreen.width = Math.floor(viewport.width);
    offscreen.height = Math.floor(viewport.height);
    const ctx = offscreen.getContext('2d', { alpha: false });
    await page.render({ canvasContext: ctx, viewport }).promise;
    const dataUrl = offscreen.toDataURL('image/jpeg', 0.72);
    this.thumbnails[pageIndex] = dataUrl;
    return dataUrl;
  }

  getPageContext(pageIndex) {
    const text = this.pageTexts[pageIndex] || '';
    const note = this.pageNotes[pageIndex] || '';
    return [text, note ? `[備忘錄] ${note}` : ''].filter(Boolean).join('\n');
  }

  getPageTitle(pageIndex) {
    const text = this.pageTexts[pageIndex] || '';
    return text ? text.slice(0, 42) : `第 ${pageIndex + 1} 頁`;
  }

  dispose() {
    this._disposed = true;
    try {
      this.pdfDoc?.destroy();
    } catch {
      // ignore
    }
  }
}
