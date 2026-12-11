/**
 * Gemini Live API (BidiGenerateContent) 即時雙向 WebSocket 客戶端（2026 升級版）
 * - 自動透過 API Key 探測帳號可用的真實 Live 模型（如 gemini-3.1-flash-live-preview / native-audio）
 * - 支援 AUDIO + outputAudioTranscription + inputAudioTranscription（最新原生音訊 Live 模型標準）
 * - 自動過濾 thinking / thought 內部思考片段，確保字幕只顯示純淨譯文
 * - 支援翻頁即時語境注入、低延遲 VAD 設定、自動降級相容協定與 9 分鐘無縫續連
 */

import { int16ToBase64 } from '../audio/mic-capture.js';
import { buildLiveSystemInstruction } from '../utils/glossary-builder.js';
import { discoverGeminiModels } from './model-discovery.js';

const WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export class GeminiLiveClient {
  constructor({
    apiKey,
    model,
    sourceLang,
    targetLang,
    vadSilenceMs = 650,
    getContextBlock,
    onStatus,
    onInterim,
    onFinal,
    onError,
    onModelResolved,
  }) {
    this.apiKey = apiKey;
    this.model = model || 'gemini-3.1-flash-live-preview';
    this.sourceLang = sourceLang;
    this.targetLang = targetLang;
    this.vadSilenceMs = vadSilenceMs;
    this.getContextBlock = getContextBlock;
    this.onStatus = onStatus;
    this.onInterim = onInterim;
    this.onFinal = onFinal;
    this.onError = onError;
    this.onModelResolved = onModelResolved;

    this.ws = null;
    this.setupComplete = false;
    this.active = false;
    this.keepAliveTimer = null;
    this.reconnectAttempts = 0;

    this.currentInputText = '';
    this.currentOutputText = '';

    // 2026 Live 模型（3.1-flash-live / native-audio / 4-live）皆以 AUDIO + outputAudioTranscription 為主
    this.useAudioModality = true;
    this.includeVadConfig = true;
    this.candidateModels = [];
    this.candidateIndex = 0;
  }

  async start() {
    this.active = true;
    this.reconnectAttempts = 0;
    this.includeVadConfig = true;

    // 啟動前動態探測此 API Key 真正支援 bidiGenerateContent 的 Live 模型清單
    this.onStatus?.('busy', '偵測帳號可用的 Gemini Live 模型…');
    try {
      const { liveModels } = await discoverGeminiModels(this.apiKey);
      const list = [];
      if (this.model && liveModels.includes(this.model.replace(/^models\//, ''))) {
        list.push(this.model.replace(/^models\//, ''));
      }
      for (const m of liveModels) {
        if (!list.includes(m)) list.push(m);
      }
      if (list.length > 0) {
        this.candidateModels = list;
        this.candidateIndex = 0;
        this.model = list[0];
        this.onModelResolved?.(this.model);
      } else {
        this.candidateModels = [this.model.replace(/^models\//, '')];
        this.candidateIndex = 0;
      }
    } catch {
      this.candidateModels = [this.model.replace(/^models\//, '')];
      this.candidateIndex = 0;
    }

    this.useAudioModality = !/^gemini-2\.0-flash-live/i.test(this.model);
    await this._connectWithFallback();
  }

  async _connectWithFallback() {
    let lastError = null;

    while (this.active && this.candidateIndex < this.candidateModels.length) {
      this.model = this.candidateModels[this.candidateIndex];
      this.useAudioModality = !/^gemini-2\.0-flash-live/i.test(this.model);
      this.includeVadConfig = true;

      try {
        await this._connect();
        this.onModelResolved?.(this.model);
        return;
      } catch (err) {
        lastError = err;
        const msg = err?.message || '';

        // 嘗試 1：若是 realtimeInputConfig 欄位不相容，拿掉 VAD 設定重試同一模型
        if (this.includeVadConfig && /realtimeInputConfig|unknown|invalid/i.test(msg)) {
          this.includeVadConfig = false;
          try {
            await this._connect();
            this.onModelResolved?.(this.model);
            return;
          } catch (err2) {
            lastError = err2;
          }
        }

        // 嘗試 2：切換 AUDIO / TEXT modality 重試同一模型
        this.useAudioModality = !this.useAudioModality;
        try {
          await this._connect();
          this.onModelResolved?.(this.model);
          return;
        } catch (err3) {
          lastError = err3;
        }

        // 換下一個候選 Live 模型
        this.candidateIndex += 1;
      }
    }

    throw lastError || new Error('找不到可用的 Gemini Live 模型，請確認 API Key 權限或切換為「極速雙語」模式。');
  }

  async _connect() {
    if (!this.active) return;
    this.setupComplete = false;
    this.currentInputText = '';
    this.currentOutputText = '';
    this.onStatus?.('busy', `連線 Gemini Live (${this.model})…`);

    const url = `${WS_BASE}?key=${encodeURIComponent(this.apiKey)}`;

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { ws.close(); } catch { /* ignore */ }
          reject(new Error(`Gemini Live (${this.model}) 連線逾時。`));
        }
      }, 12000);

      ws.onopen = () => {
        const contextBlock = this.getContextBlock?.() || '';
        const systemText = buildLiveSystemInstruction({
          sourceLang: this.sourceLang,
          targetLang: this.targetLang,
          contextBlock,
        });

        const modelPath = this.model.startsWith('models/') ? this.model : `models/${this.model}`;
        const setup = {
          model: modelPath,
          generationConfig: {
            responseModalities: this.useAudioModality ? ['AUDIO'] : ['TEXT'],
            temperature: 0.2,
          },
          systemInstruction: {
            parts: [{ text: systemText }],
          },
          inputAudioTranscription: {},
        };

        if (this.useAudioModality) {
          setup.outputAudioTranscription = {};
        }

        if (this.includeVadConfig) {
          setup.realtimeInputConfig = {
            automaticActivityDetection: {
              disabled: false,
              silenceDurationMs: Math.max(400, Math.min(1500, this.vadSilenceMs || 650)),
            },
          };
        }

        ws.send(JSON.stringify({ setup }));
      };

      ws.onmessage = async (event) => {
        try {
          const text = typeof event.data === 'string' ? event.data : await event.data.text();
          const msg = JSON.parse(text);

          if (msg.setupComplete) {
            this.setupComplete = true;
            this.reconnectAttempts = 0;
            this.onStatus?.('live', `Gemini Live 即時翻譯中 (${this.model})`);
            this._scheduleKeepAliveRotation();
            if (!settled) {
              settled = true;
              clearTimeout(timeout);
              resolve();
            }
            return;
          }

          this._handleServerContent(msg.serverContent);
        } catch (err) {
          console.warn('解析 Gemini Live 訊息失敗:', err);
        }
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timeout);
          reject(new Error(`Gemini Live (${this.model}) WebSocket 連線失敗。`));
        }
      };

      ws.onclose = (ev) => {
        clearTimeout(timeout);
        this.setupComplete = false;
        this._clearKeepAliveTimer();

        if (!settled) {
          settled = true;
          const reason = ev.reason || `代碼 ${ev.code}`;
          reject(new Error(`Gemini Live (${this.model}) 拒絕連線：${reason}`));
          return;
        }

        if (this.active) {
          this._flushCurrentTurn();
          this._scheduleReconnect(ev.reason);
        }
      };
    });
  }

  _handleServerContent(content) {
    if (!content) return;

    // 1. 講者即時原文逐字稿（inputTranscription）
    if (content.inputTranscription?.text) {
      this.currentInputText += content.inputTranscription.text;
      this.onInterim?.({
        sourceText: this.currentInputText.trim(),
        translatedText: this.currentOutputText.trim(),
      });
    }

    // 2. 譯文串流（AUDIO 模式的 outputTranscription）
    if (content.outputTranscription?.text) {
      this.currentOutputText += content.outputTranscription.text;
      this.onInterim?.({
        sourceText: this.currentInputText.trim(),
        translatedText: this.currentOutputText.trim(),
      });
    }

    // 3. 譯文串流（TEXT 模式的 modelTurn.parts，嚴格過濾 thought 內部思考文字）
    if (!this.useAudioModality && content.modelTurn?.parts) {
      let appended = false;
      for (const part of content.modelTurn.parts) {
        if (part.thought) continue;
        if (part.text) {
          this.currentOutputText += part.text;
          appended = true;
        }
      }
      if (appended) {
        this.onInterim?.({
          sourceText: this.currentInputText.trim(),
          translatedText: this.currentOutputText.trim(),
        });
      }
    }

    // 4. 若講者插話打斷（interrupted）或該句話輪結束（turnComplete），立即定稿
    if (content.turnComplete || content.generationComplete || content.interrupted) {
      this._flushCurrentTurn();
    }
  }

  _flushCurrentTurn() {
    const src = this.currentInputText.replace(/\s+/g, ' ').trim();
    const trans = this.currentOutputText.replace(/\s+/g, ' ').trim();
    this.currentInputText = '';
    this.currentOutputText = '';
    if (src || trans) {
      this.onFinal?.({
        sourceText: src || '（即時語音）',
        translatedText: trans || src,
      });
    }
  }

  sendPcmChunk(int16Array) {
    if (!this.active || !this.setupComplete || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const base64 = int16ToBase64(int16Array);
    this.ws.send(
      JSON.stringify({
        realtimeInput: {
          audio: {
            mimeType: 'audio/pcm;rate=16000',
            data: base64,
          },
        },
      })
    );
  }

  /**
   * 講者翻頁時將新的投影片文字背景即時注入目前 Session
   */
  updateSlideContext(contextSummary) {
    if (!this.active || !this.setupComplete || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return;
    }
    if (!contextSummary?.trim()) return;
    this.ws.send(
      JSON.stringify({
        clientContent: {
          turns: [
            {
              role: 'user',
              parts: [
                {
                  text: `[SLIDE CONTEXT UPDATE - DO NOT SPEAK OR TRANSLATE THIS MESSAGE] Upcoming slide terms and notes:\n${contextSummary.slice(0, 900)}`,
                },
              ],
            },
          ],
          turnComplete: false,
        },
      })
    );
  }

  _scheduleKeepAliveRotation() {
    this._clearKeepAliveTimer();
    // 每 9 分鐘自動無縫續連以突破單次 WebSocket 時間上限
    this.keepAliveTimer = setTimeout(() => {
      if (!this.active) return;
      this.onStatus?.('busy', '自動無縫續連 Gemini Live…');
      this._flushCurrentTurn();
      try {
        this.ws?.close(1000, 'keepalive-rotation');
      } catch {
        // ignore
      }
    }, 9 * 60 * 1000);
  }

  _clearKeepAliveTimer() {
    if (this.keepAliveTimer) {
      clearTimeout(this.keepAliveTimer);
      this.keepAliveTimer = null;
    }
  }

  _scheduleReconnect(reason) {
    if (this.reconnectAttempts >= 4) {
      this.active = false;
      this.onError?.(`Gemini Live 多次斷線（${reason || '連線中斷'}），可切換為「極速雙語」模式繼續講課。`);
      return;
    }
    this.reconnectAttempts += 1;
    const delay = Math.min(3500, this.reconnectAttempts * 900);
    this.onStatus?.('busy', `連線重整中，${(delay / 1000).toFixed(1)} 秒後自動重連…`);
    setTimeout(() => {
      if (this.active) {
        this._connect().catch((err) => {
          this.onError?.(err.message);
        });
      }
    }, delay);
  }

  stop() {
    this.active = false;
    this._clearKeepAliveTimer();
    this._flushCurrentTurn();
    if (this.ws) {
      try {
        this.ws.close(1000, 'user-stop');
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.setupComplete = false;
  }
}
