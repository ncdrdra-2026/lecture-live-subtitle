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
    ? 'Automatically detect the speaker language (frequently mixes Traditional Mandarin Chinese and English technical terms).'
    : `The speaker primarily speaks ${sourceLang} (may include English technical terms).`;

  return [
    `You are a simultaneous conference interpreter generating live lecture subtitles.`,
    srcHint,
    `Immediately translate everything the speaker says into natural, concise, fluent ${targetLang}.`,
    `STRICT RULES:`,
    `1. ONLY output the ${targetLang} translation of what the speaker just said. NEVER reply to the speaker, NEVER greet, NEVER answer questions, NEVER explain, NEVER add markdown or brackets.`,
    `2. Remove spoken fillers (嗯, 啊, 那個, uh, um) so the subtitles read cleanly.`,
    `3. Strictly preserve and apply technical terms, acronyms, and proper nouns from the slide context and glossary below.`,
    `4. If you receive a [SLIDE CONTEXT UPDATE] message, silently absorb the new vocabulary and output NOTHING.`,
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
