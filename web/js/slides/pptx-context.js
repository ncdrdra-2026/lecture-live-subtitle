/**
 * 純前端 PPTX XML 解析器（使用 JSZip）
 * 自動抽出每一頁投影片文字、講者備忘錄（Notes）與候選專有名詞
 */

function extractSlideNumber(path) {
  const match = path.match(/(\d+)\.xml$/i);
  return match ? parseInt(match[1], 10) : 0;
}

function extractTextFromDrawingXml(xmlString) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlString, 'application/xml');
  // DrawingML 文字節點皆為 <a:t>
  const paragraphs = Array.from(doc.getElementsByTagName('a:p'));
  if (paragraphs.length > 0) {
    return paragraphs
      .map((p) => {
        const runs = Array.from(p.getElementsByTagName('a:t'));
        return runs.map((t) => t.textContent || '').join('').trim();
      })
      .filter(Boolean)
      .join('\n');
  }
  const nodes = Array.from(doc.getElementsByTagName('a:t'));
  return nodes.map((n) => n.textContent || '').join(' ').replace(/\s+/g, ' ').trim();
}

export function extractCandidateTerms(allText) {
  if (!allText) return [];
  const terms = new Set();

  // 1. 英文縮寫與專有技術詞（例如 RAG, NCDR, PDF.js, AudioWorklet, GPT-4o）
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

  // 2. 括號內常見雙語術語對照：例如「國家災害防救科技中心（NCDR）」或「檢索增強生成 (RAG)」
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

export async function parsePptxContext(file) {
  if (!window.JSZip) {
    throw new Error('JSZip 尚未載入，無法解析 PPTX 檔案。');
  }

  const zip = await window.JSZip.loadAsync(file);
  const slideFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
    .sort((a, b) => extractSlideNumber(a) - extractSlideNumber(b));

  const noteFiles = Object.keys(zip.files)
    .filter((name) => /^ppt\/notesSlides\/notesSlide\d+\.xml$/i.test(name))
    .sort((a, b) => extractSlideNumber(a) - extractSlideNumber(b));

  const slides = [];
  for (const slidePath of slideFiles) {
    const num = extractSlideNumber(slidePath);
    const xml = await zip.files[slidePath].async('string');
    const text = extractTextFromDrawingXml(xml);
    slides.push({ page: num, text, note: '' });
  }

  for (const notePath of noteFiles) {
    const num = extractSlideNumber(notePath);
    const xml = await zip.files[notePath].async('string');
    const noteText = extractTextFromDrawingXml(xml);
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
  };
}
