/**
 * Gemini 原生音訊智慧切段引擎（中英重度夾雜 / 跨瀏覽器方案）
 * - 自適應環境底噪（Adaptive Noise Floor VAD），自動適配筆電低音量或會議室冷氣底噪
 * - 500ms 句首前導緩衝（防吃字頭）+ 6 秒軟切點 + 12 秒硬上限
 * - 最多 2 路並行翻譯並依序號發佈，避免連續講話延遲越疊越長
 * - 內建 API 模型自動容錯與可選瀏覽器 Web Speech 即時草稿
 */

import { encodePcmChunksToWavBase64 } from '../audio/mic-capture.js';

const REST_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export class GeminiChunkTranslator {
  constructor({
    apiKey,
    model,
    sourceLang,
    targetLang,
    vadSilenceMs = 750,
    micSensitivity = 'normal', // 'high' | 'normal' | 'low'
    useWebSpeechDraft = true,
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
    this.vadSilenceMs = vadSilenceMs;
    this.micSensitivity = micSensitivity;
    this.useWebSpeechDraft = useWebSpeechDraft;
    this.getContextBlock = getContextBlock;
    this.onStatus = onStatus;
    this.onInterim = onInterim;
    this.onFinal = onFinal;
    this.onError = onError;
    this.onLatency = onLatency;

    this.active = false;
    this.preRollChunks = []; // 保留前 500ms（5 chunks）避免吃掉句首音節
    this.speechChunks = [];
    this.isSpeaking = false;
    this.silenceMs = 0;
    this.speechDurationMs = 0;
    this.softSegmentMs = 6000;
    this.maxSegmentMs = 12000;

    // 自適應底噪追蹤
    this.noiseFloor = 0.004;

    // 並行翻譯（最多 2 路）+ 嚴格按序輸出
    this.pendingQueue = [];
    this.inFlight = 0;
    this.maxConcurrent = 2;
    this.nextSeq = 1;
    this.nextEmitSeq = 1;
    this.completedBuffer = new Map();

    this.recognition = null;
    this.latestDraftText = '';
  }

  _getDynamicThreshold() {
    const multMap = { high: 1.8, normal: 2.3, low: 3.2 };
    const floorMinMap = { high: 0.0045, normal: 0.007, low: 0.012 };
    const mult = multMap[this.micSensitivity] || 2.3;
    const minVal = floorMinMap[this.micSensitivity] || 0.007;
    return Math.max(minVal, Math.min(0.04, this.noiseFloor * mult));
  }

  start() {
    this.active = true;
    this.preRollChunks = [];
    this.speechChunks = [];
    this.isSpeaking = false;
    this.silenceMs = 0;
    this.speechDurationMs = 0;
    this.noiseFloor = 0.004;
    this.pendingQueue = [];
    this.inFlight = 0;
    this.nextSeq = 1;
    this.nextEmitSeq = 1;
    this.completedBuffer.clear();
    this.latestDraftText = '';
    this.onStatus?.('live', 'Gemini 原生音訊收音中（自適應降噪）');

    if (this.useWebSpeechDraft) {
      this._startWebSpeechDraft();
    }
  }

  _startWebSpeechDraft() {
    const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRec) return;

    try {
      const rec = new SpeechRec();
      rec.continuous = true;
      rec.interimResults = true;
      rec.lang = this.sourceLang === 'auto' ? 'zh-TW' : this.sourceLang;

      rec.onresult = (event) => {
        if (!this.active) return;
        let interim = '';
        for (let i = event.resultIndex; i < event.results.length; i += 1) {
          interim += event.results[i][0].transcript;
        }
        const clean = interim.trim();
        if (clean) {
          this.latestDraftText = clean;
          this.onInterim?.({
            sourceText: clean,
            translatedText: '',
          });
        }
      };

      rec.onerror = () => {};
      rec.onend = () => {
        if (this.active && this.useWebSpeechDraft) {
          try { rec.start(); } catch { /* ignore */ }
        }
      };

      rec.start();
      this.recognition = rec;
    } catch {
      // ignore if unavailable
    }
  }

  pushPcmChunk(int16Array, rms) {
    if (!this.active) return;
    const chunkMs = 100;
    const threshold = this._getDynamicThreshold();

    if (rms >= threshold) {
      if (!this.isSpeaking) {
        this.isSpeaking = true;
        this.speechChunks = [...this.preRollChunks];
        this.speechDurationMs = this.speechChunks.length * chunkMs;
      }
      this.speechChunks.push(int16Array);
      this.speechDurationMs += chunkMs;
      this.silenceMs = 0;

      if (this.speechDurationMs >= this.maxSegmentMs) {
        this._flushSpeechSegment();
      }
    } else if (this.isSpeaking) {
      this.speechChunks.push(int16Array);
      this.speechDurationMs += chunkMs;
      this.silenceMs += chunkMs;

      // 超過 6 秒後遇到短換氣（350ms）即於自然語意處切段，不硬切字
      const effectiveSilenceLimit = this.speechDurationMs >= this.softSegmentMs
        ? Math.min(350, this.vadSilenceMs)
        : this.vadSilenceMs;

      if (this.silenceMs >= effectiveSilenceLimit) {
        this._flushSpeechSegment();
      }
    } else {
      // 靜音期間持續平滑更新環境底噪基準
      this.noiseFloor = this.noiseFloor * 0.94 + rms * 0.06;
      this.preRollChunks.push(int16Array);
      if (this.preRollChunks.length > 5) {
        this.preRollChunks.shift();
      }
    }
  }

  _flushSpeechSegment() {
    const chunks = this.speechChunks;
    const duration = this.speechDurationMs;
    this.speechChunks = [];
    this.isSpeaking = false;
    this.silenceMs = 0;
    this.speechDurationMs = 0;

    // 過濾純極短雜音（< 500ms）
    if (chunks.length === 0 || duration < 500) return;

    const seq = this.nextSeq;
    this.nextSeq += 1;
    this.pendingQueue.push({ seq, chunks, draftHint: this.latestDraftText });
    this.latestDraftText = '';
    this._pumpQueue();
  }

  _pumpQueue() {
    while (this.active && this.inFlight < this.maxConcurrent && this.pendingQueue.length > 0) {
      const item = this.pendingQueue.shift();
      this.inFlight += 1;
      this.onStatus?.('busy', 'Gemini 原生音訊辨識與翻譯中…');

      const startedAt = performance.now();
      this._translateAudioSegment(item.chunks, item.draftHint)
        .then((res) => {
          this.onLatency?.(Math.round(performance.now() - startedAt));
          this.completedBuffer.set(item.seq, res || null);
        })
        .catch((err) => {
          console.error('Gemini 原生音訊翻譯錯誤:', err);
          this.onError?.(err.message || '翻譯呼叫失敗');
          this.completedBuffer.set(item.seq, null);
        })
        .finally(() => {
          this.inFlight = Math.max(0, this.inFlight - 1);
          this._flushOrderedResults();
          if (this.active && this.inFlight === 0 && this.pendingQueue.length === 0) {
            this.onStatus?.('live', 'Gemini 原生音訊收音中（自適應降噪）');
          }
          this._pumpQueue();
        });
    }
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

  async _translateAudioSegment(chunks, draftHint = '', allowRetry = true) {
    const wavBase64 = encodePcmChunksToWavBase64(chunks, 16000);
    const contextBlock = this.getContextBlock?.() || '';
    const srcHint = this.sourceLang === 'auto'
      ? 'Auto-detect spoken language (frequently mixes Traditional Mandarin Chinese and English technical terms).'
      : `Primary speaker language: ${this.sourceLang} (may mix English technical terms).`;

    const prompt = [
      `Listen carefully to the presenter's audio clip and generate accurate bilingual lecture subtitles.`,
      srcHint,
      `Target translation language: ${this.targetLang}.`,
      `Rules:`,
      `- Transcribe accurately into "sourceText" (use Traditional Chinese for Mandarin, fix homophones using context).`,
      `- Remove filler sounds (嗯/啊/uh/um) and produce fluent, natural, concise ${this.targetLang} subtitles in "translatedText".`,
      `- Strictly apply technical terms from the Lecture Context and Glossary.`,
      `- If the audio contains ONLY silence, keyboard clicks, breathing, or background noise with no clear speech, return {"sourceText": "", "translatedText": ""}. Do NOT hallucinate text.`,
      draftHint ? `\nBrowser live-draft hint (verify against audio): ${draftHint}` : '',
      contextBlock ? `\n--- LECTURE CONTEXT ---\n${contextBlock}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const modelId = this.model.replace(/^models\//, '');
    const url = `${REST_BASE}/${encodeURIComponent(modelId)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;

    const body = {
      contents: [
        {
          role: 'user',
          parts: [
            { text: prompt },
            {
              inlineData: {
                mimeType: 'audio/wav',
                data: wavBase64,
              },
            },
          ],
        },
      ],
      generationConfig: {
        temperature: 0.1,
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
          this.onStatus?.('busy', `已自動切換至新模型 ${suggested} 重試中…`);
          return this._translateAudioSegment(chunks, draftHint, false);
        }
      }
      throw new Error(`Gemini API 錯誤：${msg}`);
    }

    const data = await resp.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!rawText.trim()) return null;

    try {
      const parsed = JSON.parse(rawText);
      const sourceText = (parsed.sourceText || '').trim();
      const translatedText = (parsed.translatedText || '').trim();
      if (!sourceText && !translatedText) return null;
      return { sourceText, translatedText };
    } catch {
      return { sourceText: '', translatedText: rawText.trim() };
    }
  }

  stop() {
    this.active = false;
    this.pendingQueue = [];
    this.completedBuffer.clear();
    this.speechChunks = [];
    this.preRollChunks = [];
    if (this.recognition) {
      try {
        this.recognition.onend = null;
        this.recognition.stop();
      } catch {
        // ignore
      }
      this.recognition = null;
    }
  }
}
