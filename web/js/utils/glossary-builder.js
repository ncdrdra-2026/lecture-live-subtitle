/**
 * 翻譯語境（Context）與專有名詞表（Glossary）組裝工具
 */

export function buildTranslationContext({
  currentSlideText = '',
  nextSlideText = '',
  glossaryText = '',
  domainHint = '',
  recentHistory = [],
  autoInjectContext = true,
}) {
  const sections = [];

  if (domainHint.trim()) {
    sections.push(`Topic / Domain: ${domainHint.trim()}`);
  }

  if (glossaryText.trim()) {
    const trimmedGlossary = glossaryText
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 60)
      .join('\n');
    sections.push(`Preferred Terminology / Glossary (strictly follow these translations when mentioned):\n${trimmedGlossary}`);
  }

  if (autoInjectContext && currentSlideText.trim()) {
    sections.push(`Current Slide Content (for accurate technical terms & context):\n${currentSlideText.trim().slice(0, 1200)}`);
  }

  if (autoInjectContext && nextSlideText.trim()) {
    sections.push(`Upcoming Slide Preview:\n${nextSlideText.trim().slice(0, 400)}`);
  }

  if (recentHistory.length > 0) {
    const recent = recentHistory
      .slice(-2)
      .map((h) => `- ${h.sourceText} => ${h.translatedText}`)
      .join('\n');
    sections.push(`Previous Sentences (maintain terminology consistency):\n${recent}`);
  }

  return sections.join('\n\n');
}

export function buildLiveSystemInstruction({ sourceLang, targetLang, contextBlock }) {
  const srcHint = sourceLang === 'auto'
    ? 'Automatically detect the speaker language (may include code-switching, e.g., Mandarin Chinese mixed with English technical terms).'
    : `The speaker primarily speaks ${sourceLang} (may include code-switching with English technical terms).`;

  return [
    `You are a professional real-time lecture interpreter generating live subtitles.`,
    srcHint,
    `Translate everything the speaker says into natural, concise, publication-grade ${targetLang} subtitles.`,
    `STRICT RULES:`,
    `1. Output ONLY the translated ${targetLang} subtitle text. Never reply to the speaker, never answer questions, never add commentary, timestamps, or markdown.`,
    `2. Preserve technical terms, acronyms, and proper nouns accurately based on the provided slide context and glossary.`,
    `3. If the audio is silent, background noise, or unintelligible, output nothing.`,
    contextBlock ? `\n--- LECTURE CONTEXT ---\n${contextBlock}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

export function mergeGlossaryTerms(existingText, newTerms = []) {
  const existingLines = (existingText || '')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const existingSet = new Set(existingLines.map((l) => l.toLowerCase()));

  const added = [];
  for (const term of newTerms) {
    const clean = (term || '').trim();
    if (!clean) continue;
    if (!existingSet.has(clean.toLowerCase())) {
      existingSet.add(clean.toLowerCase());
      added.push(clean);
    }
  }

  return [...existingLines, ...added].join('\n');
}

export function exportGlossaryJson({ deckName, domainHint, glossaryText, slides }) {
  return JSON.stringify(
    {
      format: 'lecture-live-subtitle-glossary',
      version: 1,
      generatedAt: new Date().toISOString(),
      deckName: deckName || '',
      domainHint: domainHint || '',
      terms: (glossaryText || '')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean),
      slides: slides || [],
    },
    null,
    2
  );
}
