/**
 * 課後雙語逐字稿匯出工具：.srt / .md / .json
 */

function pad2(n) {
  return String(Math.floor(n)).padStart(2, '0');
}

function pad3(n) {
  return String(Math.floor(n)).padStart(3, '0');
}

function formatSrtTime(ms) {
  const safe = Math.max(0, ms);
  const hours = Math.floor(safe / 3600000);
  const mins = Math.floor((safe % 3600000) / 60000);
  const secs = Math.floor((safe % 60000) / 1000);
  const millis = safe % 1000;
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)},${pad3(millis)}`;
}

function formatClock(ms) {
  const safe = Math.max(0, ms);
  const mins = Math.floor(safe / 60000);
  const secs = Math.floor((safe % 60000) / 1000);
  return `${pad2(mins)}:${pad2(secs)}`;
}

export function triggerDownload(filename, content, mimeType = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildSrtContent(entries) {
  if (!entries.length) return '';
  const blocks = entries.map((entry, idx) => {
    const startMs = entry.offsetMs ?? idx * 4000;
    const nextOffset = entries[idx + 1]?.offsetMs;
    const endMs = nextOffset && nextOffset > startMs + 800
      ? Math.min(nextOffset - 100, startMs + 6000)
      : startMs + 4000;

    const lines = [];
    if (entry.translatedText) lines.push(entry.translatedText);
    if (entry.sourceText && entry.sourceText !== entry.translatedText) lines.push(entry.sourceText);

    return `${idx + 1}\n${formatSrtTime(startMs)} --> ${formatSrtTime(endMs)}\n${lines.join('\n')}`;
  });
  return blocks.join('\n\n') + '\n';
}

export function buildMarkdownContent({ deckName, sourceLang, targetLang, entries, glossaryText }) {
  const dateStr = new Date().toLocaleString('zh-TW', { hour12: false });
  const lines = [
    `# 線上講課雙語逐字稿紀錄`,
    ``,
    `- **簡報名稱**：${deckName || '（未載入簡報）'}`,
    `- **匯出時間**：${dateStr}`,
    `- **語言方向**：${sourceLang} → ${targetLang}`,
    `- **總句數**：${entries.length}`,
    ``,
  ];

  // 依簡報頁碼分組輸出
  let currentSlide = null;
  for (const entry of entries) {
    const slideLabel = entry.slidePage ? `第 ${entry.slidePage} 頁${entry.slideTitle ? ` — ${entry.slideTitle}` : ''}` : '一般講解';
    if (slideLabel !== currentSlide) {
      currentSlide = slideLabel;
      lines.push(`## ${slideLabel}`, ``);
    }
    const clock = formatClock(entry.offsetMs || 0);
    lines.push(`- **[${clock}]** ${entry.translatedText || ''}`);
    if (entry.sourceText) {
      lines.push(`  > 原文：${entry.sourceText}`);
    }
  }

  if (glossaryText?.trim()) {
    lines.push(``, `## 課堂專有名詞表（Glossary）`, ``, '```text', glossaryText.trim(), '```');
  }

  return lines.join('\n') + '\n';
}

export function buildTranscriptJson({ deckName, sourceLang, targetLang, domainHint, glossaryText, entries }) {
  return JSON.stringify(
    {
      format: 'lecture-live-subtitle-transcript',
      version: 1,
      exportedAt: new Date().toISOString(),
      deckName: deckName || '',
      sourceLang,
      targetLang,
      domainHint: domainHint || '',
      glossary: (glossaryText || '').split('\n').map((l) => l.trim()).filter(Boolean),
      entries,
    },
    null,
    2
  );
}
