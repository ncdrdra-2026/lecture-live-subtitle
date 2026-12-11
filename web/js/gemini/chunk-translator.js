/**
 * Gemini Flash 智慧切段語音翻譯引擎（高穩定主力模式）
 * - 前端 VAD（RMS 音量門檻 + 靜音停頓偵測 + 句首前導緩衝）將語音切成自然短句
 * - 直傳輕量 16kHz WAV 至 Gemini Flash generateContent，一次回傳精準原文 + 專業譯文
 * - 可選配瀏覽器原生 Web Speech API 在講者發聲當下即時顯示 0 延遲草稿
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
    useWebSpeechDraft = true,
    getContextBlock,
    onStatus,
    onInterim,
    onFinal,
    onError,
  }) {
    this.apiKey = apiKey;
    this.model = model || 'gemini-3.5-flash-lite';
    this.sourceLang = sourceLang;
    this.targetLang = targetLang;
    this.vadSilenceMs = vadSilenceMs;
    this.useWebSpeechDraft = useWebSpeechDraft;
    this.getContextBlock = getContextBlock;
    this.onStatus = onStatus;
    this.onInterim = onInterim;
    this.onFinal = onFinal;
    this.onError = onError;

    this.active = false;
    this.preRollChunks = []; // 保留前 300ms（3 chunks）避免切掉句首音節
    this.speechChunks = [];
    this.isSpeaking = false;
    this.silenceMs = 0;
    this.speechDurationMs = 0;
    this.rmsThreshold = 0.014;
    this.maxSegmentMs = 7500; // 最多 7.5 秒強制切段，確保低延遲

    this.pendingQueue = [];
    this.processing = false;
    this.recognition = null;
    this.latestDraftText = '';
  }

  start() {
    this.active = true;
    this.preRollChunks = [];
    this.speechChunks = [];
    this.isSpeaking = false;
    this.silenceMs = 0;
    this.speechDurationMs = 0;
    this.latestDraftText = '';
    this.onStatus?.('live', 'Gemini Flash 智慧切段收音中');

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

      rec.onerror = () => {
        // Web Speech 僅作為草稿輔助，失敗不影響 Gemini 主引擎
      };

      rec.onend = () => {
        if (this.active && this.useWebSpeechDraft) {
          try {
            rec.start();
          } catch {
            // ignore restart race
          }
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
    const chunkMs = 100; // 1600 samples @ 16kHz

    if (rms >= this.rmsThreshold) {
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

      if (this.silenceMs >= this.vadSilenceMs) {
        this._flushSpeechSegment();
      }
    } else {
      this.preRollChunks.push(int16Array);
      if (this.preRollChunks.length > 3) {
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

    // 過濾小於 450ms 的極短雜音（咳嗽、敲鍵盤）
    if (chunks.length === 0 || duration < 450) return;

    this.pendingQueue.push({ chunks, draftHint: this.latestDraftText });
    this.latestDraftText = '';
    this._drainQueue();
  }

  async _drainQueue() {
    if (this.processing || this.pendingQueue.length === 0) return;
    this.processing = true;

    while (this.pendingQueue.length > 0 && this.active) {
      const item = this.pendingQueue.shift();
      try {
        this.onStatus?.('busy', 'Gemini 辨識與翻譯中…');
        const result = await this._translateAudioSegment(item.chunks);
        if (this.active && result && (result.sourceText || result.translatedText)) {
          this.onFinal?.(result);
        }
        if (this.active) {
          this.onStatus?.('live', 'Gemini Flash 智慧切段收音中');
        }
      } catch (err) {
        console.error('Gemini Flash 翻譯片段錯誤:', err);
        this.onError?.(err.message || '翻譯呼叫失敗');
        if (this.active) {
          this.onStatus?.('error', '翻譯發生錯誤，等待下一段語音');
        }
      }
    }

    this.processing = false;
  }

  async _translateAudioSegment(chunks, allowRetry = true) {
    const wavBase64 = encodePcmChunksToWavBase64(chunks, 16000);
    const contextBlock = this.getContextBlock?.() || '';
    const srcHint = this.sourceLang === 'auto'
      ? 'Auto-detect spoken language (may mix Mandarin Chinese and English technical terms).'
      : `Primary speaker language: ${this.sourceLang} (may include English technical terms).`;

    const prompt = [
      `Listen to the presenter's audio clip and produce accurate bilingual lecture subtitles.`,
      srcHint,
      `Target translation language: ${this.targetLang}.`,
      `Rules:`,
      `- Transcribe accurately into "sourceText" (use Traditional Chinese if Mandarin is spoken).`,
      `- Translate naturally and concisely into ${this.targetLang} in "translatedText".`,
      `- Strictly apply technical terms from the Lecture Context and Glossary when spoken.`,
      `- If the clip contains only silence, breathing, applause, or background noise, return empty strings for both fields.`,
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
        temperature: 0.15,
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
      // 若模型已停用且 Google 回傳推薦新模型，自動切換並立即重試一次
      if (allowRetry && /no longer available|not found/i.test(msg)) {
        const match = msg.match(/use\s+models\/([a-zA-Z0-9._-]+)/i);
        const suggested = match?.[1] || (modelId !== 'gemini-3.5-flash-lite' ? 'gemini-3.5-flash-lite' : '');
        if (suggested && suggested !== modelId) {
          this.model = suggested;
          this.onStatus?.('busy', `已自動切換至新模型 ${suggested} 重試中…`);
          return this._translateAudioSegment(chunks, false);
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
