/**
 * 純前端 PPTX 解析與投影片放映引擎（使用 JSZip）
 * - 解析每一頁文字、結構化標題/項目、講者備忘錄（Notes）
 * - 解析每頁關聯的內嵌圖片（ppt/media/*）轉成瀏覽器 ObjectURL
 * - 支援直接作為 PptxSlideDeck 在主舞台翻頁放映，同時提供翻譯語境與候選術語
 */

function extractSlideNumber(path) {
  const match = path.match(/(\d+)\.xml$/i);
  return match ? parseInt(match[1], 10) : 0;
}

function getElementsByLocalName(root, localName) {
  const all = root.getElementsByTagName('*');
  const result = [];
  for (let i = 0; i < all.length; i += 1) {
    if (all[i].localName === localName) result.push(all[i]);
  }
  return result;
}

function extractLinesFromDrawingXml(xmlString) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlString, 'application/xml');
  const paragraphs = getElementsByLocalName(doc, 'p');
  if (paragraphs.length > 0) {
    return paragraphs
      .map((p) => {
        const runs = getElementsByLocalName(p, 't');
        return runs.map((t) => t.textContent || '').join('').trim();
      })
      .filter(Boolean);
  }
  const nodes = getElementsByLocalName(doc, 't');
  const joined = nodes.map((n) => n.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
  return joined ? [joined] : [];
}

function resolveMediaPath(target) {
  if (!target) return null;
  const clean = target.replace(/^(\.\.\/)+/, '').replace(/^\/+/, '');
  if (clean.startsWith('ppt/')) return clean;
  if (clean.startsWith('media/')) return `ppt/${clean}`;
  return null;
}

function mimeFromExt(path) {
  const ext = (path.split('.').pop() || '').toLowerCase();
  const map = {
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    svg: 'image/svg+xml',
    bmp: 'image/bmp',
  };
  return map[ext] || null;
}

export function extractCandidateTerms(allText) {
  if (!allText) return [];
  const terms = new Set();

  const techMatches = allText.match(/\b[A-Z][A-Za-z0-9.+-]{1,24}\b/g) || [];
  const stopWords = new Set([
    'The', 'This', 'That', 'With', 'From', 'Into', 'About', 'Slide', 'Page',
    'And', 'For', 'Are', 'Was', 'Were', 'Have', 'Has', 'Will', 'Can', 'All',
    'Not', 'But', 'You', 'Your', 'Our', 'New', 'Use', 'Using', 'How', 'Why',
  ]);
  for (const w of techMatches) {
    if (!stopWords.has(w) && w.length >= 2) {
      terms.add(w);
    }
  }

  const pairedRegex = /([\u4e00-\u9fff]{2,16})\s*[（(]\s*([A-Za-z0-9][A-Za-z0-9\s._-]{1,32})\s*[）)]/g;
  const pairs = [];
  let match;
  while ((match = pairedRegex.exec(allText)) !== null) {
    pairs.push(`${match[2].trim()} = ${match[1].trim()}`);
    terms.delete(match[2].trim());
  }

  const singleTerms = Array.from(terms).slice(0, 30);
  return [...pairs, ...singleTerms];
}

export async function parsePptxContext(file, { includeImages = true } = {}) {
  if (!window.JSZip) {
    throw new Error('JSZip 尚未載入，請重新整理頁面後再試。');
  }

  const zip = await window.JSZip.loadAsync(file);
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => extractSlideNumber(a) - extractSlideNumber(b));

  if (slideFiles.length === 0) {
    throw new Error('此 PPTX 檔案中找不到任何投影片內容，請確認檔案未損毀且未加密。');
  }

  const noteFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(name))
    .sort((a, b) => extractSlideNumber(a) - extractSlideNumber(b));

  // 共用圖片快取，避免同張底圖/Logo 重複建立 Blob URL
  const mediaUrlCache = new Map();
  const createdUrls = [];

  async function getMediaBlobUrl(zipPath) {
    if (!zipPath || !zip.files[zipPath]) return null;
    const mime = mimeFromExt(zipPath);
    if (!mime) return null; // 跳過 EMF/WMF 等瀏覽器不支援格式
    if (mediaUrlCache.has(zipPath)) return mediaUrlCache.get(zipPath);
    const bytes = await zip.files[zipPath].async('uint8array');
    const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
    mediaUrlCache.set(zipPath, url);
    createdUrls.push(url);
    return url;
  }

  const slides = [];
  for (const slidePath of slideFiles) {
    const num = extractSlideNumber(slidePath);
    const xml = await zip.files[slidePath].async('string');
    const lines = extractLinesFromDrawingXml(xml);
    const title = lines[0] || `第 ${num} 頁`;
    const bodyLines = lines.slice(1);
    const text = lines.join('\n');

    const images = [];
    if (includeImages) {
      const relsPath = `ppt/slides/_rels/slide${num}.xml.rels`;
      if (zip.files[relsPath]) {
        try {
          const relsXml = await zip.files[relsPath].async('string');
          const relsDoc = new DOMParser().parseFromString(relsXml, 'application/xml');
          const relNodes = getElementsByLocalName(relsDoc, 'Relationship');
          for (const rel of relNodes) {
            const typeAttr = rel.getAttribute('Type') || '';
            const targetAttr = rel.getAttribute('Target') || '';
            if (/\/image$/i.test(typeAttr)) {
              const mediaPath = resolveMediaPath(targetAttr);
              const blobUrl = await getMediaBlobUrl(mediaPath);
              if (blobUrl && !images.includes(blobUrl)) {
                images.push(blobUrl);
              }
            }
          }
        } catch {
          // ignore rels parse error
        }
      }
    }

    slides.push({
      page: num,
      title,
      bodyLines,
      text,
      note: '',
      images,
    });
  }

  for (const notePath of noteFiles) {
    const num = extractSlideNumber(notePath);
    const xml = await zip.files[notePath].async('string');
    const noteText = extractLinesFromDrawingXml(xml).join('\n');
    const target = slides.find((s) => s.page === num);
    if (target) {
      target.note = noteText;
    }
  }

  const combinedText = slides.map((s) => `${s.text}\n${s.note}`).join('\n');
  const candidateTerms = extractCandidateTerms(combinedText);

  return {
    fileName: file.name,
    pageCount: slides.length,
    slides,
    candidateTerms,
    createdUrls,
  };
}

/**
 * 可直接於主舞台放映與翻頁的 PPTX Deck
 */
export class PptxSlideDeck {
  constructor(parsed) {
    this.type = 'pptx';
    this.name = parsed.fileName;
    this.slides = parsed.slides;
    this.pageCount = parsed.pageCount;
    this.pageTexts = parsed.slides.map((s) => s.text || '');
    this.pageNotes = parsed.slides.map((s) => s.note || '');
    this.candidateTerms = parsed.candidateTerms || [];
    this._createdUrls = parsed.createdUrls || [];
  }

  static async fromFile(file) {
    const parsed = await parsePptxContext(file, { includeImages: true });
    return new PptxSlideDeck(parsed);
  }

  getSlideData(pageIndex) {
    return this.slides[pageIndex];
  }

  getPreviewImage(pageIndex) {
    return this.slides[pageIndex]?.images?.[0] || '';
  }

  getPageContext(pageIndex) {
    const text = this.pageTexts[pageIndex] || '';
    const note = this.pageNotes[pageIndex] || '';
    return [text, note ? `[備忘錄] ${note}` : ''].filter(Boolean).join('\n');
  }

  getPageTitle(pageIndex) {
    return this.slides[pageIndex]?.title?.slice(0, 42) || `第 ${pageIndex + 1} 頁`;
  }

  dispose() {
    for (const url of this._createdUrls) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // ignore
      }
    }
    this._createdUrls = [];
  }
}
