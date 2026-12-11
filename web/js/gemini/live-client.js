/**
 * Gemini Live API (BidiGenerateContent) 即時雙向 WebSocket 客戶端
 * 支援 16kHz PCM 串流、自動適配 TEXT / AUDIO+outputTranscription、翻頁語境更新與自動續連
 */

import { int16ToBase64 } from '../audio/mic-capture.js';
import { buildLiveSystemInstruction } from '../utils/glossary-builder.js';

const WS_BASE = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent';

export class GeminiLiveClient {
  constructor({
    apiKey,
    model,
    sourceLang,
    targetLang,
    getContextBlock,
    onStatus,
    onInterim,
    onFinal,
    onError,
  }) {
    this.apiKey = apiKey;
    this.model = model || 'gemini-2.5-flash-native-audio-preview-12-2025';
    this.sourceLang = sourceLang;
    this.targetLang = targetLang;
    this.getContextBlock = getContextBlock;
    this.onStatus = onStatus;
    this.onInterim = onInterim;
    this.onFinal = onFinal;
    this.onError = onError;

    this.ws = null;
    this.setupComplete = false;
    this.active = false;
    this.keepAliveTimer = null;
    this.reconnectAttempts = 0;

    // 暫存當前話輪累積的原文與譯文
    this.currentInputText = '';
    this.currentOutputText = '';
    this.forceAudioModality = /native-audio/i.test(this.model);
  }

  async start() {
    this.active = true;
    this.reconnectAttempts = 0;
    await this._connect();
  }

  async _connect() {
    if (!this.active) return;
    this.setupComplete = false;
    this.currentInputText = '';
    this.currentOutputText = '';
    this.onStatus?.('busy', '連線 Gemini Live API 中…');

    const url = `${WS_BASE}?key=${encodeURIComponent(this.apiKey)}`;

    return new Promise((resolve, reject) => {
      let settled = false;
      const ws = new WebSocket(url);
      this.ws = ws;

      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          try { ws.close(); } catch { /* ignore */ }
          reject(new Error('Gemini Live 連線逾時，請確認網路與模型名稱。'));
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
        const setupPayload = {
          setup: {
            model: modelPath,
            generationConfig: {
              responseModalities: this.forceAudioModality ? ['AUDIO'] : ['TEXT'],
              temperature: 0.2,
            },
            systemInstruction: {
              parts: [{ text: systemText }],
            },
            inputAudioTranscription: {},
          },
        };

        if (this.forceAudioModality) {
          setupPayload.setup.outputAudioTranscription = {};
        }

        ws.send(JSON.stringify(setupPayload));
      };

      ws.onmessage = async (event) => {
        try {
          const text = typeof event.data === 'string' ? event.data : await event.data.text();
          const msg = JSON.parse(text);

          if (msg.setupComplete) {
            this.setupComplete = true;
            this.reconnectAttempts = 0;
            this.onStatus?.('live', 'Gemini Live 即時翻譯中');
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
          reject(new Error('無法連線 Gemini Live WebSocket，建議切換至「Gemini Flash 智慧切段」或檢查模型名稱。'));
        }
      };

      ws.onclose = (ev) => {
        clearTimeout(timeout);
        this.setupComplete = false;
        this._clearKeepAliveTimer();

        if (!settled) {
          settled = true;
          const reason = ev.reason || `代碼 ${ev.code}`;
          // 若是 modality 不相容錯誤，自動嘗試切換 modality 重連一次
          if (/modality|audio/i.test(reason) && !this.forceAudioModality) {
            this.forceAudioModality = true;
            this._connect().then(resolve).catch(reject);
            return;
          }
          reject(new Error(`Gemini Live 連線關閉（${reason}）`));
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

    // 1. 講者原文即時辨識（inputTranscription）
    if (content.inputTranscription?.text) {
      this.currentInputText += content.inputTranscription.text;
      this.onInterim?.({
        sourceText: this.currentInputText.trim(),
        translatedText: this.currentOutputText.trim(),
      });
    }

    // 2. 譯文輸出（outputTranscription 或 modelTurn TEXT parts）
    if (content.outputTranscription?.text) {
      this.currentOutputText += content.outputTranscription.text;
      this.onInterim?.({
        sourceText: this.currentInputText.trim(),
        translatedText: this.currentOutputText.trim(),
      });
    }

    if (content.modelTurn?.parts) {
      let appended = false;
      for (const part of content.modelTurn.parts) {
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

    // 3. 話輪結束：定稿入紀錄
    if (content.turnComplete || content.generationComplete) {
      this._flushCurrentTurn();
    }
  }

  _flushCurrentTurn() {
    const src = this.currentInputText.trim();
    const trans = this.currentOutputText.trim();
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
          mediaChunks: [
            {
              mimeType: 'audio/pcm;rate=16000',
              data: base64,
            },
          ],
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
                  text: `[CONTEXT UPDATE - DO NOT TRANSLATE THIS MESSAGE] The presenter switched to a new slide. Use these terms for upcoming audio:\n${contextSummary.slice(0, 900)}`,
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
    // Gemini Live WebSocket 單次上限約 10-15 分鐘，每 9 分鐘自動無縫重連續傳語境
    this.keepAliveTimer = setTimeout(() => {
      if (!this.active) return;
      this.onStatus?.('busy', '自動輪換連線以維持長時穩定…');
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
      this.onError?.(`Gemini Live 多次斷線（${reason || '連線中斷'}），建議切換為「Gemini Flash 智慧切段」。`);
      return;
    }
    this.reconnectAttempts += 1;
    const delay = Math.min(4000, this.reconnectAttempts * 1000);
    this.onStatus?.('busy', `連線中斷，${Math.round(delay / 1000)} 秒後自動重連…`);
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
