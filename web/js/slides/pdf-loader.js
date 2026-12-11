/**
 * PDF.js 簡報載入、高畫質 Canvas 渲染與逐頁文字抽取
 */

const PDF_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

function ensurePdfJs() {
  if (!window.pdfjsLib) {
    throw new Error('PDF.js 尚未載入，請確認網路連線或重新整理頁面。');
  }
  if (!window.pdfjsLib.GlobalWorkerOptions.workerSrc) {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL;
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
  }

  static async fromFile(file) {
    const pdfjsLib = ensurePdfJs();
    const arrayBuffer = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({ data: arrayBuffer });
    const pdfDoc = await loadingTask.promise;
    const deck = new PdfSlideDeck(pdfDoc, file.name);
    await deck.extractAllTexts();
    return deck;
  }

  async extractAllTexts() {
    for (let i = 1; i <= this.pageCount; i += 1) {
      try {
        const page = await this.pdfDoc.getPage(i);
        const textContent = await page.getTextContent();
        const text = textContent.items
          .map((item) => item.str || '')
          .join(' ')
          .replace(/\s+/g, ' ')
          .trim();
        this.pageTexts[i - 1] = text;
      } catch (err) {
        console.warn(`PDF 第 ${i} 頁文字抽取失敗:`, err);
      }
    }
  }

  async renderPageToCanvas(pageIndex, canvas, containerWidth, containerHeight) {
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
    const scaleX = Math.max(100, containerWidth - 28) / baseViewport.width;
    const scaleY = Math.max(100, containerHeight - 28) / baseViewport.height;
    const fitScale = Math.min(scaleX, scaleY);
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
    try {
      this.pdfDoc?.destroy();
    } catch {
      // ignore
    }
  }
}
