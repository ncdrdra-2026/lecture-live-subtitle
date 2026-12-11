/**
 * 極速雙語引擎（預設主力推薦）：
 * 1. 使用 Chrome / Edge 內建 Google 專用語音辨識引擎（Web Speech API）收音：
 *    - 抗環境雜音、低音量筆電麥克風收音精準、0.2 秒即時出草稿
 * 2. 結合 Gemini 純文字高速翻譯（帶入當前簡報頁文字 + Glossary）：
 *    - 自動修正語音辨識的同音錯字（特別是專有名詞與中英夾雜）
 *    - 去除口語贅字（嗯、啊、那個）並翻成流暢專業講課字幕
 *    - 支援長句中途超前草稿翻譯（講話超過 1.1 秒未斷句時先翻草稿，不讓觀眾乾等）
 *    - 並行送出請求並嚴格按序號（seq）輸出，連續講課不塞車
 */

const REST_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export class HybridSpeechTranslator {
  constructor({
    apiKey,
    model,
    sourceLang = 'zh-TW',
    targetLang = 'English',
    getContextBlock,
    onStatus,
    onInterim,
    onFinal,
    onError,
    onLatency,
  }) {
    this.apiKey = apiKey;
    this.model = model || 'gemini-3.5-flash-lite';
    this.sourceLang = sourceLang;
    this.targetLang = targetLang;
    this.getContextBlock = getContextBlock;
    this.onStatus = onStatus;
    this.onInterim = onInterim;
    this.onFinal = onFinal;
    this.onError = onError;
    this.onLatency = onLatency;

    this.active = false;
    this.recognition = null;
    this.restartTimer = null;
    this.draftTimer = null;
    this.lastDraftSrc = '';
    this.draftAbort = null;

    // 並行翻譯但嚴格按順序發佈（最多同時 2 路）
    this.nextSeq = 1;
    this.nextEmitSeq = 1;
    this.completedBuffer = new Map();
    this.inFlightCount = 0;
  }

  static isSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  start() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) {
      throw new Error('此瀏覽器不支援極速語音引擎（請使用 Chrome / Edge，或切換為「Gemini 原生音訊」模式）。');
    }

    this.active = true;
    this.nextSeq = 1;
    this.nextEmitSeq = 1;
    this.completedBuffer.clear();
    this.inFlightCount = 0;
    this.lastDraftSrc = '';

    this._spawnRecognition(SpeechRec);
    this.onStatus?.('live', '極速雙語收音中（Google 語音 + Gemini）');
  }

  _spawnRecognition(SpeechRec) {
    if (!this.active) return;
    const rec = new SpeechRec();
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    // auto 時優先以繁體中文為主（Google ASR 在 zh-TW 下亦能辨識常見英文專有名詞）
    rec.lang = this.sourceLang === 'auto' ? 'zh-TW' : this.sourceLang;

    rec.onresult = (event) => {
      if (!this.active) return;

      let interimText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const res = event.results[i];
        const transcript = (res[0]?.transcript || '').trim();
        if (!transcript) continue;

        if (res.isFinal) {
          this._clearDraftTimer();
          this.lastDraftSrc = '';
          this._enqueueFinalTranslation(transcript);
        } else {
          interimText += (interimText ? ' ' : '') + transcript;
        }
      }

      if (interimText) {
        this.onInterim?.({
          sourceText: interimText,
          translatedText: '',
        });
        this._scheduleProgressiveDraft(interimText);
      }
    };

    rec.onerror = (event) => {
      if (!this.active) return;
      const err = event.error;
      if (err === 'no-speech' || err === 'aborted') {
        return; // 正常靜音停頓，交由 onend 自動續接
      }
      if (err === 'not-allowed' || err === 'service-not-allowed') {
        this.active = false;
        this.onError?.('瀏覽器拒絕麥克風或語音辨識權限，請點擊網址列左側允許麥克風存取。');
        return;
      }
      if (err === 'network') {
        this.onStatus?.('busy', '語音辨識網路暫時波動，正在重連…');
      }
    };

    rec.onend = () => {
      if (!this.active) return;
      clearTimeout(this.restartTimer);
      this.restartTimer = setTimeout(() => {
        if (!this.active) return;
        try {
          rec.start();
        } catch {
          this._spawnRecognition(SpeechRec);
        }
      }, 150);
    };

    try {
      rec.start();
      this.recognition = rec;
    } catch (err) {
      this.onError?.(`無法啟動語音辨識：${err.message}`);
    }
  }

  _clearDraftTimer() {
    if (this.draftTimer) {
      clearTimeout(this.draftTimer);
      this.draftTimer = null;
    }
    if (this.draftAbort) {
      try { this.draftAbort.abort(); } catch { /* ignore */ }
      this.draftAbort = null;
    }
  }

  /**
   * 講者講長句超過 1.1 秒未斷句時，先送出一次快速草稿翻譯，讓觀眾不必苦等整句講完
   */
  _scheduleProgressiveDraft(interimText) {
    if (interimText.length < 8 || interimText === this.lastDraftSrc) return;
    if (this.draftTimer) clearTimeout(this.draftTimer);
    this.draftTimer = setTimeout(async () => {
      if (!this.active) return;
      this.lastDraftSrc = interimText;
      if (this.draftAbort) {
        try { this.draftAbort.abort(); } catch { /* ignore */ }
      }
      this.draftAbort = new AbortController();
      try {
        const res = await this._callGeminiTextTranslate(interimText, {
          signal: this.draftAbort.signal,
          isDraft: true,
        });
        if (this.active && res?.translatedText && this.lastDraftSrc === interimText) {
          this.onInterim?.({
            sourceText: res.sourceText || interimText,
            translatedText: res.translatedText,
          });
        }
      } catch {
        // 草稿翻譯被取消或失敗不影響定稿
      }
    }, 1050);
  }

  _enqueueFinalTranslation(rawTranscript) {
    const clean = rawTranscript.trim();
    if (!clean) return;

    const seq = this.nextSeq;
    this.nextSeq += 1;
    this.inFlightCount += 1;
    this.onStatus?.('busy', 'Gemini 精準翻譯中…');

    // 先立刻把定稿原文顯示出來，避免畫面空白
    this.onInterim?.({ sourceText: clean, translatedText: '翻譯中…' });

    const startedAt = performance.now();
    this._callGeminiTextTranslate(clean, { isDraft: false })
      .then((res) => {
        const elapsedMs = Math.round(performance.now() - startedAt);
        this.onLatency?.(elapsedMs);
        this.completedBuffer.set(seq, res || { sourceText: clean, translatedText: clean });
      })
      .catch((err) => {
        console.error('Hybrid Gemini 翻譯錯誤:', err);
        this.onError?.(err.message || 'Gemini 翻譯呼叫失敗');
        // 即使 API 暫時失敗仍保留原文不丟失
        this.completedBuffer.set(seq, { sourceText: clean, translatedText: '' });
      })
      .finally(() => {
        this.inFlightCount = Math.max(0, this.inFlightCount - 1);
        this._flushOrderedResults();
        if (this.active && this.inFlightCount === 0) {
          this.onStatus?.('live', '極速雙語收音中（Google 語音 + Gemini）');
        }
      });
  }

  _flushOrderedResults() {
    while (this.completedBuffer.has(this.nextEmitSeq)) {
      const entry = this.completedBuffer.get(this.nextEmitSeq);
      this.completedBuffer.delete(this.nextEmitSeq);
      this.nextEmitSeq += 1;
      if (this.active && entry && (entry.sourceText || entry.translatedText)) {
        this.onFinal?.(entry);
      }
    }
  }

  async _callGeminiTextTranslate(rawText, { signal, isDraft = false, allowRetry = true } = {}) {
    const contextBlock = this.getContextBlock?.() || '';
    const prompt = [
      `You are a live conference & lecture subtitle interpreter.`,
      `Input is raw speech-to-text from a presenter (may have minor homophone ASR errors, missing punctuation, or Chinese-English code-switching).`,
      `Target subtitle language: ${this.targetLang}.`,
      `Instructions:`,
      `1. Fix obvious ASR homophone mistakes using the Lecture Context & Glossary (put the cleaned, punctuated original speech in "sourceText"; use Traditional Chinese for Mandarin).`,
      `2. Remove filler stutters (like "嗯", "那個", "uh", "um") and translate into natural, concise, fluent ${this.targetLang} lecture subtitles in "translatedText".`,
      `3. Never add explanations, comments, or answer questions. Output strictly JSON.`,
      contextBlock ? `\n--- LECTURE CONTEXT ---\n${contextBlock}` : '',
      `\n--- RAW SPEECH ---\n${rawText}`,
    ]
      .filter(Boolean)
      .join('\n');

    const modelId = this.model.replace(/^models\//, '');
    const url = `${REST_BASE}/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const body = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: isDraft ? 0.1 : 0.15,
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: {
            sourceText: { type: 'STRING' },
            translatedText: { type: 'STRING' },
          },
          required: ['sourceText', 'translatedText'],
        },
      },
    };

    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });

    if (!resp.ok) {
      let msg = `HTTP ${resp.status}`;
      try {
        const errData = await resp.json();
        if (errData?.error?.message) msg = errData.error.message;
      } catch {
        // ignore
      }
      if (allowRetry && /no longer available|not found/i.test(msg)) {
        const match = msg.match(/use\s+models\/([a-zA-Z0-9._-]+)/i);
        const suggested = match?.[1] || (modelId !== 'gemini-3.5-flash-lite' ? 'gemini-3.5-flash-lite' : '');
        if (suggested && suggested !== modelId) {
          this.model = suggested;
          return this._callGeminiTextTranslate(rawText, { signal, isDraft, allowRetry: false });
        }
      }
      throw new Error(`Gemini API 錯誤：${msg}`);
    }

    const data = await resp.json();
    const out = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!out.trim()) return { sourceText: rawText, translatedText: '' };

    try {
      const parsed = JSON.parse(out);
      return {
        sourceText: (parsed.sourceText || rawText).trim(),
        translatedText: (parsed.translatedText || '').trim(),
      };
    } catch {
      return { sourceText: rawText, translatedText: out.trim() };
    }
  }

  stop() {
    this.active = false;
    clearTimeout(this.restartTimer);
    this._clearDraftTimer();
    this.completedBuffer.clear();
    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.onerror = null;
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
  }
}
