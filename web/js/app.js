/**
 * Lecture Live Subtitle — 主應用程式控制器
 */

import {
  loadSettings,
  saveSettings,
  loadApiKey,
  saveApiKey,
  clearApiKey,
  exportSettingsPayload,
  parseImportedSettings,
} from './config.js';
import { PdfSlideDeck } from './slides/pdf-loader.js';
import { ImageSlideDeck, DemoSlideDeck } from './slides/image-loader.js';
import { PptxSlideDeck, parsePptxContext, extractCandidateTerms } from './slides/pptx-context.js';
import {
  buildTranslationContext,
  mergeGlossaryTerms,
  exportGlossaryJson,
} from './utils/glossary-builder.js';
import { MicCapture, listAudioInputDevices } from './audio/mic-capture.js';
import { discoverGeminiModels } from './gemini/model-discovery.js';
import { GeminiLiveClient } from './gemini/live-client.js';
import { GeminiChunkTranslator } from './gemini/chunk-translator.js';
import { HybridSpeechTranslator } from './gemini/hybrid-translator.js';
import { BroadcastSync } from './ui/broadcast-sync.js';
import { SubtitleRenderer } from './ui/subtitle-renderer.js';
import {
  triggerDownload,
  buildSrtContent,
  buildMarkdownContent,
  buildTranscriptJson,
} from './ui/exporter.js';

const $ = (id) => document.getElementById(id);

const state = {
  settings: loadSettings(),
  apiKey: loadApiKey(),
  deck: null,
  currentPage: 0,
  subtitleOnly: false,
  isRecording: false,
  sessionStartTs: 0,
  transcript: [],
  mic: null,
  engine: null,
};

const broadcastSync = new BroadcastSync();
const subtitleRenderer = new SubtitleRenderer({
  displayEl: $('subtitleDisplay'),
  prevBlockEl: $('prevSubtitleBlock'),
  activeBlockEl: $('activeSubtitleBlock'),
  interimIndicatorEl: $('interimIndicator'),
  statusPillEl: $('engineStatusText'),
  broadcastSync,
});

/* ==================== Toast 通知 ==================== */
function showToast(message, type = 'info', durationMs = 3400) {
  const container = $('toastContainer');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.25s';
    setTimeout(() => el.remove(), 260);
  }, durationMs);
}

/* ==================== UI 狀態同步 ==================== */
function applySettingsToUi() {
  const s = state.settings;
  $('sourceLangSelect').value = s.sourceLang;
  $('targetLangSelect').value = s.targetLang;
  $('engineModeSelect').value = s.engineMode;
  $('displayModeSelect').value = s.displayMode;
  $('fontSizeLabel').textContent = `${s.fontSize}px`;
  $('highContrastBtn').classList.toggle('active', s.highContrast);
  $('glossaryInput').value = s.glossaryText;
  $('domainHintInput').value = s.domainHint;

  // Modal fields
  $('apiKeyInput').value = state.apiKey;
  $('flashModelInput').value = s.flashModel;
  $('liveModelInput').value = s.liveModel;
  $('micSensitivitySelect').value = s.micSensitivity || 'normal';
  $('vadSilenceRange').value = s.vadSilenceMs;
  $('vadSilenceVal').textContent = String(s.vadSilenceMs);
  $('useWebSpeechDraftCheckbox').checked = s.useWebSpeechDraft;
  $('autoInjectContextCheckbox').checked = s.autoInjectContext;

  subtitleRenderer.setStyle({
    displayMode: s.displayMode,
    fontSize: s.fontSize,
    highContrast: s.highContrast,
  });
}

function persistSettings() {
  saveSettings(state.settings);
}

/* ==================== 簡報載入與渲染 ==================== */
async function handleFilesUpload(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  const pdfFile = files.find((f) => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  const pptxFile = files.find((f) => /\.pptx$/i.test(f.name));
  const legacyPptFile = files.find((f) => /\.ppt$/i.test(f.name));
  const imageFiles = files.filter((f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(f.name));

  try {
    if (legacyPptFile && !pdfFile && !pptxFile) {
      showToast('偵測到舊版 .ppt 格式（PowerPoint 97-2003），請先在 PowerPoint 另存為 .pptx 或 .pdf 後再上傳！', 'error', 6500);
      return;
    }

    // 保留舊 PPTX 的備忘錄，若接著補傳 PDF 可自動繼承
    const prevNotes = state.deck?.type === 'pptx' ? [...state.deck.pageNotes] : null;

    if (pdfFile) {
      showToast(`正在載入 PDF：${pdfFile.name}…`, 'info');
      const deck = await PdfSlideDeck.fromFile(pdfFile, {
        onTextReady: (loadedDeck) => {
          if (state.deck !== loadedDeck) return;
          const terms = extractCandidateTerms(loadedDeck.pageTexts.join('\n'));
          if (terms.length > 0) {
            state.settings.glossaryText = mergeGlossaryTerms(state.settings.glossaryText, terms.slice(0, 24));
            $('glossaryInput').value = state.settings.glossaryText;
            persistSettings();
          }
          updateCurrentSlideContextBox();
          buildThumbnails();
        },
      });
      if (prevNotes) {
        prevNotes.forEach((n, idx) => {
          if (idx < deck.pageCount && n) deck.pageNotes[idx] = n;
        });
      }
      mountDeck(deck);

      // 立即抽取第 1 頁候選詞
      const firstTerms = extractCandidateTerms(deck.pageTexts[0] || '');
      if (firstTerms.length > 0) {
        state.settings.glossaryText = mergeGlossaryTerms(state.settings.glossaryText, firstTerms.slice(0, 15));
        $('glossaryInput').value = state.settings.glossaryText;
        persistSettings();
      }
      showToast(`已載入 ${deck.pageCount} 頁 PDF，開始放映並同步語境！`, 'success');
    } else if (imageFiles.length > 0) {
      const deck = ImageSlideDeck.fromFiles(imageFiles);
      mountDeck(deck);
      showToast(`已載入 ${deck.pageCount} 張圖片簡報！`, 'success');
    }

    if (pptxFile) {
      if (pdfFile || imageFiles.length > 0) {
        // 同時有視覺簡報與 PPTX：將 PPTX 作為講者備忘錄與語境附加
        await loadPptxContextFile(pptxFile);
      } else {
        // 直接上傳 PPTX：建立完整可翻頁的 PptxSlideDeck 在舞台直接放映
        showToast(`正在解析 PPTX 簡報：${pptxFile.name}…`, 'info');
        const deck = await PptxSlideDeck.fromFile(pptxFile);
        mountDeck(deck);
        if (deck.candidateTerms.length > 0) {
          state.settings.glossaryText = mergeGlossaryTerms(state.settings.glossaryText, deck.candidateTerms);
          $('glossaryInput').value = state.settings.glossaryText;
          persistSettings();
        }
        showToast(`已載入 ${deck.pageCount} 頁 PPTX 簡報與 ${deck.candidateTerms.length} 個術語！（如需 100% 原始排版可另存 PDF 拖入）`, 'success', 5500);
      }
    }

    if (!pdfFile && !pptxFile && imageFiles.length === 0) {
      showToast('不支援的檔案格式，請上傳 PDF、PPTX 或 PNG/JPG 圖片簡報。', 'error');
    }
  } catch (err) {
    console.error('載入簡報失敗:', err);
    showToast(`載入失敗：${err.message}`, 'error', 6000);
  }
}

async function loadPptxContextFile(pptxFile) {
  showToast(`正在解析 PPTX 文字與講者備忘錄：${pptxFile.name}…`, 'info');
  const parsed = await parsePptxContext(pptxFile, { includeImages: false });

  if (state.deck) {
    parsed.slides.forEach((s, idx) => {
      if (idx < state.deck.pageCount) {
        if (!state.deck.pageTexts[idx] && s.text) state.deck.pageTexts[idx] = s.text;
        if (s.note) state.deck.pageNotes[idx] = s.note;
      }
    });
    updateCurrentSlideContextBox();
  } else {
    const deck = new PptxSlideDeck(await parsePptxContext(pptxFile, { includeImages: true }));
    mountDeck(deck);
  }

  if (parsed.candidateTerms.length > 0) {
    state.settings.glossaryText = mergeGlossaryTerms(state.settings.glossaryText, parsed.candidateTerms);
    $('glossaryInput').value = state.settings.glossaryText;
    persistSettings();
  }

  switchDrawerTab('context');
  showToast(
    `已附加 ${pptxFile.name} 的 ${parsed.pageCount} 頁講者備忘錄與 ${parsed.candidateTerms.length} 個術語！`,
    'success',
    4500
  );
}

function mountDeck(deck) {
  if (state.deck) state.deck.dispose();
  state.deck = deck;
  state.currentPage = 0;
  setSubtitleOnlyMode(false);

  $('emptyDropzone').classList.add('hidden');
  $('slideViewport').classList.remove('hidden');
  $('deckBadge').classList.remove('hidden');
  $('deckName').textContent = deck.name;

  buildThumbnails();
  renderCurrentSlide();
}

function clearDeck() {
  if (state.deck) state.deck.dispose();
  state.deck = null;
  state.currentPage = 0;
  $('slideViewport').classList.add('hidden');
  $('emptyDropzone').classList.remove('hidden');
  $('deckBadge').classList.add('hidden');
  $('thumbnailList').innerHTML = '<div class="empty-pane-hint">尚未載入簡報頁面</div>';
  $('currentSlideContext').value = '';
  subtitleRenderer.setSlideLabel('');
}

function setSubtitleOnlyMode(enabled) {
  state.subtitleOnly = enabled;
  $('slideStage').classList.toggle('subtitle-only-hidden', enabled);
  $('subtitleResizer').classList.toggle('hidden', enabled);
  $('stageSection').classList.toggle('subtitle-only', enabled);
}

async function renderCurrentSlide() {
  if (!state.deck) return;
  const idx = state.currentPage;
  const total = state.deck.pageCount;
  const label = `${idx + 1} / ${total}`;

  $('pageIndicator').textContent = label;
  $('overlayPageText').textContent = label;
  subtitleRenderer.setSlideLabel(`第 ${idx + 1}/${total} 頁`);

  const canvas = $('pdfCanvas');
  const img = $('imageSlide');
  const demoCard = $('demoSlideCard');
  const pptxCard = $('pptxSlideCard');
  canvas.classList.add('hidden');
  img.classList.add('hidden');
  demoCard.classList.add('hidden');
  pptxCard.classList.add('hidden');

  if (state.deck.type === 'pdf') {
    canvas.classList.remove('hidden');
    const rect = $('slideViewport').getBoundingClientRect();
    await state.deck.renderPageToCanvas(idx, canvas, rect.width, rect.height);
    if (!state.deck.pageTexts[idx]) {
      await state.deck.extractPageText(idx);
    }
  } else if (state.deck.type === 'images') {
    img.classList.remove('hidden');
    img.src = state.deck.getImageUrl(idx);
  } else if (state.deck.type === 'demo') {
    demoCard.classList.remove('hidden');
    const slide = state.deck.getSlideData(idx);
    demoCard.innerHTML = '';
    const tag = document.createElement('div');
    tag.className = 'demo-slide-tag';
    tag.textContent = slide.tag;
    const h = document.createElement('h2');
    h.className = 'demo-slide-title';
    h.textContent = slide.title;
    const ul = document.createElement('ul');
    ul.className = 'demo-slide-bullets';
    for (const b of slide.bullets) {
      const li = document.createElement('li');
      li.textContent = b;
      ul.appendChild(li);
    }
    demoCard.append(tag, h, ul);
  } else if (state.deck.type === 'pptx') {
    pptxCard.classList.remove('hidden');
    const slide = state.deck.getSlideData(idx);
    pptxCard.innerHTML = '';

    const header = document.createElement('div');
    header.className = 'pptx-slide-header';
    const titleEl = document.createElement('h2');
    titleEl.className = 'pptx-slide-title';
    titleEl.textContent = slide.title || `第 ${idx + 1} 頁`;
    const badge = document.createElement('span');
    badge.className = 'pptx-slide-badge';
    badge.textContent = `PPTX · SLIDE ${idx + 1}`;
    header.append(titleEl, badge);
    pptxCard.appendChild(header);

    const hasText = slide.bodyLines && slide.bodyLines.length > 0;
    const hasImages = slide.images && slide.images.length > 0;

    const body = document.createElement('div');
    body.className = `pptx-slide-body${hasText && hasImages ? ' has-both' : ''}${!hasText && hasImages ? ' image-only' : ''}`;

    if (hasText) {
      const textCol = document.createElement('div');
      textCol.className = 'pptx-text-col';
      for (const line of slide.bodyLines) {
        const div = document.createElement('div');
        div.className = 'pptx-text-line';
        div.textContent = line;
        textCol.appendChild(div);
      }
      body.appendChild(textCol);
    }

    if (hasImages) {
      const mediaCol = document.createElement('div');
      mediaCol.className = 'pptx-media-col';
      for (const src of slide.images.slice(0, 4)) {
        const pic = document.createElement('img');
        pic.className = 'pptx-media-img';
        pic.src = src;
        pic.alt = `第 ${idx + 1} 頁圖片`;
        mediaCol.appendChild(pic);
      }
      body.appendChild(mediaCol);
    }

    if (!hasText && !hasImages) {
      const empty = document.createElement('div');
      empty.className = 'empty-pane-hint';
      empty.textContent = '此投影片頁僅包含標題或矢量圖形（如需完整版面可另存 PDF 拖入）。';
      body.appendChild(empty);
    }

    pptxCard.appendChild(body);
  }

  // 更新縮圖高亮
  document.querySelectorAll('.thumb-item').forEach((el, i) => {
    el.classList.toggle('active', i === idx);
    if (i === idx) el.scrollIntoView({ block: 'nearest' });
  });

  // 更新當頁語境並通知 Live 引擎
  updateCurrentSlideContextBox();
  if (state.isRecording && state.engine && typeof state.engine.updateSlideContext === 'function') {
    const ctx = getActiveContextBlock();
    state.engine.updateSlideContext(ctx);
  }
}

function updateCurrentSlideContextBox() {
  if (!state.deck) return;
  const ctxText = state.deck.getPageContext(state.currentPage);
  $('currentSlideContext').value = ctxText;
  $('contextSyncBadge').textContent = ctxText ? '當頁語境已就緒' : '純圖片頁（使用術語表）';
}

function buildThumbnails() {
  const list = $('thumbnailList');
  list.innerHTML = '';
  if (!state.deck) return;

  for (let i = 0; i < state.deck.pageCount; i += 1) {
    const item = document.createElement('div');
    item.className = `thumb-item${i === state.currentPage ? ' active' : ''}`;
    item.addEventListener('click', () => goToPage(i));

    const num = document.createElement('div');
    num.className = 'thumb-num';
    num.textContent = String(i + 1);

    const preview = document.createElement('img');
    preview.className = 'thumb-preview';
    preview.alt = `第 ${i + 1} 頁`;
    if (state.deck.type === 'images') {
      preview.src = state.deck.getImageUrl(i);
    } else if (state.deck.type === 'pdf') {
      // 延遲產生縮圖避免卡頓
      state.deck.generateThumbnail(i).then((url) => {
        preview.src = url;
      }).catch(() => {});
    } else if (state.deck.type === 'pptx' && state.deck.getPreviewImage(i)) {
      preview.src = state.deck.getPreviewImage(i);
    } else {
      preview.classList.add('hidden');
    }

    const meta = document.createElement('div');
    meta.className = 'thumb-meta';
    const title = document.createElement('div');
    title.className = 'thumb-title';
    title.textContent = state.deck.getPageTitle(i);
    const sub = document.createElement('div');
    sub.className = 'thumb-sub';
    sub.textContent = state.deck.pageTexts[i] ? '已擷取文字語境' : '圖片投影片';
    meta.append(title, sub);

    item.append(num, preview, meta);
    list.appendChild(item);
  }
}

function goToPage(targetIndex) {
  if (!state.deck) return;
  const clamped = Math.max(0, Math.min(state.deck.pageCount - 1, targetIndex));
  if (clamped === state.currentPage) return;
  state.currentPage = clamped;
  renderCurrentSlide();
}

/* ==================== 翻譯語境組裝 ==================== */
function getActiveContextBlock() {
  const currentText = $('currentSlideContext').value || '';
  const nextText = state.deck && state.currentPage + 1 < state.deck.pageCount
    ? state.deck.getPageContext(state.currentPage + 1)
    : '';

  return buildTranslationContext({
    currentSlideText: currentText,
    nextSlideText: nextText,
    glossaryText: $('glossaryInput').value || '',
    domainHint: $('domainHintInput').value || '',
    recentHistory: state.transcript,
    autoInjectContext: state.settings.autoInjectContext,
  });
}

/* ==================== 即時翻譯啟動與停止 ==================== */
async function toggleLiveTranslation() {
  if (state.isRecording) {
    await stopLiveTranslation();
  } else {
    await startLiveTranslation();
  }
}

function formatStartupError(err) {
  const name = err?.name || '';
  const msg = err?.message || String(err || '未知錯誤');
  if (name === 'NotFoundError' || /Requested device not found/i.test(msg)) {
    return {
      title: '找不到麥克風裝置',
      detail: '這台電腦目前沒有偵測到可用的麥克風，請插入耳機麥克風／外接麥克風，或在 Windows 設定中啟用麥克風後重試。',
    };
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || /Permission denied/i.test(msg)) {
    return {
      title: '麥克風權限被封鎖',
      detail: '請點擊瀏覽器網址列最左側的「鎖頭／設定圖示」→ 將「麥克風」改為「允許」，再按開始即時翻譯。',
    };
  }
  if (name === 'NotReadableError' || /Could not start audio source/i.test(msg)) {
    return {
      title: '麥克風正被其他程式佔用',
      detail: '請先關閉佔用麥克風的會議或錄音軟體，或在 ⚙ 設定中改選另一個麥克風裝置。',
    };
  }
  return {
    title: '啟動失敗',
    detail: msg,
  };
}

async function startLiveTranslation() {
  if (!state.apiKey) {
    showToast('請先設定 Gemini API Key 才能開始即時翻譯。', 'error');
    openSettingsModal();
    return;
  }

  const btn = $('toggleLiveBtn');
  btn.disabled = true;

  try {
    state.sessionStartTs = state.sessionStartTs || Date.now();
    let mode = state.settings.engineMode;

    // 若使用者選了極速雙語但瀏覽器不支援 Web Speech API，自動切換原生音訊模式
    if (mode === 'hybrid' && !HybridSpeechTranslator.isSupported()) {
      mode = 'chunk';
      state.settings.engineMode = 'chunk';
      $('engineModeSelect').value = 'chunk';
      showToast('此瀏覽器不支援極速語音辨識，已自動改用「原生音訊切段」模式。', 'info');
    }

    const updateLatency = (ms) => {
      const el = $('latencyBadge');
      if (!el) return;
      el.textContent = `${(ms / 1000).toFixed(1)}s`;
      el.classList.remove('hidden');
    };

    if (mode === 'live') {
      const liveClient = new GeminiLiveClient({
        apiKey: state.apiKey,
        model: state.settings.liveModel,
        sourceLang: state.settings.sourceLang,
        targetLang: state.settings.targetLang,
        vadSilenceMs: state.settings.vadSilenceMs,
        getContextBlock: getActiveContextBlock,
        onStatus: (st, msg) => subtitleRenderer.setStatus(st, msg),
        onInterim: (data) => subtitleRenderer.showInterim(data),
        onFinal: (data) => recordFinalSubtitle(data),
        onError: (errMsg) => showToast(errMsg, 'error', 5500),
        onModelResolved: (resolvedModel) => {
          if (resolvedModel && resolvedModel !== state.settings.liveModel) {
            state.settings.liveModel = resolvedModel;
            $('liveModelInput').value = resolvedModel;
            persistSettings();
          }
        },
      });
      try {
        await liveClient.start();
        state.engine = liveClient;
      } catch (liveErr) {
        // 若這台電腦網路擋 WebSocket 或帳號暫無 Live 模型，自動降級為 HTTPS 穩定模式不讓講者卡關
        liveClient.stop();
        const fallbackMode = HybridSpeechTranslator.isSupported() ? 'hybrid' : 'chunk';
        console.warn(`Gemini Live 啟動失敗 (${liveErr.message})，自動降級為 ${fallbackMode}`);
        mode = fallbackMode;
        state.settings.engineMode = fallbackMode;
        $('engineModeSelect').value = fallbackMode;
        persistSettings();
        showToast(
          `Gemini Live 在此環境無法連線（${liveErr.message}），已自動切換為「${fallbackMode === 'hybrid' ? '極速雙語' : '原生音訊切段'}」繼續啟動！`,
          'info',
          6500
        );
      }
    }

    if (mode === 'hybrid') {
      const hybridEngine = new HybridSpeechTranslator({
        apiKey: state.apiKey,
        model: state.settings.flashModel,
        sourceLang: state.settings.sourceLang,
        targetLang: state.settings.targetLang,
        getContextBlock: getActiveContextBlock,
        onStatus: (st, msg) => subtitleRenderer.setStatus(st, msg),
        onInterim: (data) => subtitleRenderer.showInterim(data),
        onFinal: (data) => recordFinalSubtitle(data),
        onError: (errMsg) => showToast(errMsg, 'error', 5000),
        onLatency: updateLatency,
      });
      hybridEngine.start();
      state.engine = hybridEngine;
    } else if (mode === 'chunk') {
      const chunkEngine = new GeminiChunkTranslator({
        apiKey: state.apiKey,
        model: state.settings.flashModel,
        sourceLang: state.settings.sourceLang,
        targetLang: state.settings.targetLang,
        vadSilenceMs: state.settings.vadSilenceMs,
        micSensitivity: state.settings.micSensitivity || 'normal',
        useWebSpeechDraft: state.settings.useWebSpeechDraft,
        getContextBlock: getActiveContextBlock,
        onStatus: (st, msg) => subtitleRenderer.setStatus(st, msg),
        onInterim: (data) => subtitleRenderer.showInterim(data),
        onFinal: (data) => recordFinalSubtitle(data),
        onError: (errMsg) => showToast(errMsg, 'error', 5000),
        onLatency: updateLatency,
      });
      chunkEngine.start();
      state.engine = chunkEngine;
    }

    const mic = new MicCapture({
      deviceId: state.settings.micDeviceId,
      onLevel: (rms) => {
        const pct = Math.min(100, Math.round(rms * 520));
        $('vuBar').style.width = `${pct}%`;
      },
      onPcmChunk: (pcm, rms) => {
        if (!state.engine) return;
        if (state.settings.engineMode === 'live') {
          state.engine.sendPcmChunk(pcm);
        } else if (state.settings.engineMode === 'chunk') {
          state.engine.pushPcmChunk(pcm, rms);
        }
      },
    });
    try {
      await mic.start();
      state.mic = mic;
    } catch (micErr) {
      // hybrid 模式靠 Web Speech 獨立收音，若僅音量計初始化失敗不阻斷翻譯
      if (mode !== 'hybrid') throw micErr;
      console.warn('音量計麥克風初始化失敗（不影響極速雙語辨識）:', micErr);
    }

    state.isRecording = true;

    btn.classList.add('btn-recording');
    $('toggleLiveLabel').textContent = '停止收音翻譯';
    const modeLabel = mode === 'live'
      ? `Gemini Live (${state.settings.liveModel})`
      : mode === 'hybrid'
        ? '極速雙語（Google 語音 + Gemini）'
        : 'Gemini 原生音訊切段';
    showToast(`已啟動 ${modeLabel}，請開始講課！`, 'success');
  } catch (err) {
    console.error('啟動翻譯失敗:', err);
    await stopLiveTranslation(true);
    const diag = formatStartupError(err);
    subtitleRenderer.setStatus('error', diag.title);
    // 直接在底部字幕區保留明確診斷說明，避免 Toast 消失後不知道失敗原因
    const activeBox = $('activeSubtitleBlock');
    if (activeBox) {
      activeBox.innerHTML = '';
      const t = document.createElement('div');
      t.className = 'sub-primary';
      t.style.color = '#fca5a5';
      t.style.fontSize = '20px';
      t.textContent = `⚠ ${diag.title}`;
      const d = document.createElement('div');
      d.className = 'sub-secondary';
      d.style.color = '#e2e8f0';
      d.textContent = diag.detail;
      activeBox.append(t, d);
    }
    showToast(`${diag.title}：${diag.detail}`, 'error', 7500);
  } finally {
    btn.disabled = false;
  }
}

async function stopLiveTranslation(silent = false) {
  state.isRecording = false;
  if (state.mic) {
    await state.mic.stop();
    state.mic = null;
  }
  if (state.engine) {
    state.engine.stop();
    state.engine = null;
  }

  $('toggleLiveBtn').classList.remove('btn-recording');
  $('toggleLiveLabel').textContent = '開始即時翻譯';
  $('vuBar').style.width = '0%';
  $('interimIndicator').classList.add('hidden');
  $('latencyBadge')?.classList.add('hidden');
  subtitleRenderer.setStatus('idle', '待機中');

  if (!silent) {
    showToast('已停止收音翻譯。', 'info');
  }
}

function recordFinalSubtitle({ sourceText, translatedText }) {
  const now = Date.now();
  const entry = {
    id: `sub_${now}_${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date(now).toISOString(),
    offsetMs: state.sessionStartTs ? now - state.sessionStartTs : 0,
    slidePage: state.deck ? state.currentPage + 1 : null,
    slideTitle: state.deck ? state.deck.getPageTitle(state.currentPage) : '',
    sourceText: (sourceText || '').trim(),
    translatedText: (translatedText || '').trim(),
  };

  state.transcript.push(entry);
  subtitleRenderer.showFinal(entry);
  appendTranscriptCard(entry);
}

function appendTranscriptCard(entry) {
  const list = $('transcriptList');
  const emptyHint = list.querySelector('.empty-pane-hint');
  if (emptyHint) emptyHint.remove();

  const card = document.createElement('div');
  card.className = 'transcript-card';

  const meta = document.createElement('div');
  meta.className = 'transcript-meta';
  const mins = String(Math.floor(entry.offsetMs / 60000)).padStart(2, '0');
  const secs = String(Math.floor((entry.offsetMs % 60000) / 1000)).padStart(2, '0');
  const left = document.createElement('span');
  left.textContent = `${mins}:${secs}`;
  const right = document.createElement('span');
  right.className = 'transcript-slide-tag';
  right.textContent = entry.slidePage ? `P.${entry.slidePage}` : '純字幕';
  meta.append(left, right);

  const trans = document.createElement('div');
  trans.className = 'transcript-trans';
  trans.textContent = entry.translatedText || entry.sourceText;

  const src = document.createElement('div');
  src.className = 'transcript-src';
  src.textContent = entry.sourceText;

  card.append(meta, trans, src);
  list.appendChild(card);
  list.scrollTop = list.scrollHeight;
  $('transcriptCount').textContent = `共 ${state.transcript.length} 句紀錄`;
}

/* ==================== 右側抽屜與設定彈窗 ==================== */
function switchDrawerTab(tabName) {
  $('sideDrawer').classList.remove('collapsed');
  document.querySelectorAll('.drawer-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.drawer-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === `tab-${tabName}`);
  });
}

async function openSettingsModal() {
  $('settingsModal').classList.remove('hidden');
  applySettingsToUi();

  // 更新麥克風裝置清單
  const devices = await listAudioInputDevices();
  const sel = $('micDeviceSelect');
  sel.innerHTML = '<option value="">系統預設麥克風</option>';
  for (const d of devices) {
    const opt = document.createElement('option');
    opt.value = d.deviceId;
    opt.textContent = d.label;
    sel.appendChild(opt);
  }
  sel.value = state.settings.micDeviceId || '';
}

function closeSettingsModal() {
  $('settingsModal').classList.add('hidden');
}

async function handleTestApiAndDiscover() {
  const key = $('apiKeyInput').value.trim();
  const resultEl = $('apiTestResult');
  resultEl.className = 'field-hint';
  resultEl.textContent = '正在連線 Google Gemini API 偵測可用模型…';

  try {
    const { flashModels, liveModels } = await discoverGeminiModels(key);
    const fillDatalist = (listId, models) => {
      const dl = $(listId);
      dl.innerHTML = '';
      for (const m of models) {
        const opt = document.createElement('option');
        opt.value = m;
        dl.appendChild(opt);
      }
    };

    if (flashModels.length) {
      fillDatalist('flashModelList', flashModels);
      $('flashModelInput').value = flashModels[0];
    }
    if (liveModels.length) {
      fillDatalist('liveModelList', liveModels);
      $('liveModelInput').value = liveModels[0];
    }

    resultEl.className = 'field-hint ok';
    resultEl.textContent = `連線成功！偵測到 ${flashModels.length} 個文字/音訊模型與 ${liveModels.length} 個 Live 模型，已自動帶入最佳選項。`;
  } catch (err) {
    resultEl.className = 'field-hint err';
    resultEl.textContent = err.message;
  }
}

/* ==================== 字幕高度拖曳調整 ==================== */
function initSubtitleResizer() {
  const resizer = $('subtitleResizer');
  const dock = $('subtitleDock');
  let dragging = false;

  resizer.addEventListener('mousedown', (e) => {
    e.preventDefault();
    dragging = true;
    document.body.style.cursor = 'ns-resize';
  });

  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const viewportH = window.innerHeight;
    const newH = Math.max(130, Math.min(viewportH - 220, viewportH - e.clientY));
    dock.style.height = `${newH}px`;
  });

  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    document.body.style.cursor = '';
    if (state.deck?.type === 'pdf') renderCurrentSlide();
  });
}

/* ==================== 事件綁定初始化 ==================== */
function bindEvents() {
  // 檔案上傳（工具列、空狀態區、附加 PPTX）
  $('slideFileInput').addEventListener('change', (e) => {
    handleFilesUpload(e.target.files);
    e.target.value = '';
  });
  $('dropzoneFileInput').addEventListener('change', (e) => {
    handleFilesUpload(e.target.files);
    e.target.value = '';
  });
  $('pptxContextInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) loadPptxContextFile(file);
    e.target.value = '';
  });

  // 全畫面拖放檔案
  const stage = $('slideStage');
  const dragOverlay = $('dragOverlay');
  let dragCounter = 0;

  window.addEventListener('dragenter', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    e.preventDefault();
    dragCounter += 1;
    dragOverlay.classList.remove('hidden');
  });
  window.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
  });
  window.addEventListener('dragleave', (e) => {
    if (!e.dataTransfer?.types?.includes('Files')) return;
    dragCounter = Math.max(0, dragCounter - 1);
    if (dragCounter === 0) dragOverlay.classList.add('hidden');
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragCounter = 0;
    dragOverlay.classList.add('hidden');
    if (e.dataTransfer?.files?.length) {
      handleFilesUpload(e.dataTransfer.files);
    }
  });

  // 範例簡報 & 純字幕模式
  $('loadDemoDeckBtn').addEventListener('click', () => {
    const demo = new DemoSlideDeck();
    mountDeck(demo);
    state.settings.glossaryText = mergeGlossaryTerms(state.settings.glossaryText, [
      'VAD = 語音活動偵測 (Voice Activity Detection)',
      'PCM 16kHz = 16kHz 脈衝編碼調變音訊',
      'Antigravity Skill = Antigravity 技能套件',
      'BroadcastChannel = 瀏覽器跨視窗廣播通道',
    ]);
    $('glossaryInput').value = state.settings.glossaryText;
    persistSettings();
    showToast('已載入互動範例簡報與術語表！可用鍵盤 ← / → 翻頁體驗。', 'success');
  });

  $('subtitleOnlyModeBtn').addEventListener('click', () => {
    setSubtitleOnlyMode(true);
    showToast('已切換為純字幕大畫面模式。隨時可從上方「＋上傳簡報」載入簡報。', 'info');
  });

  $('clearDeckBtn').addEventListener('click', () => {
    clearDeck();
    setSubtitleOnlyMode(false);
  });

  // 翻頁控制
  $('prevSlideBtn').addEventListener('click', () => goToPage(state.currentPage - 1));
  $('nextSlideBtn').addEventListener('click', () => goToPage(state.currentPage + 1));

  // 語言與引擎選擇（錄音中切換會自動無縫套用）
  const restartIfRecording = async () => {
    if (!state.isRecording) return;
    await stopLiveTranslation(true);
    await startLiveTranslation();
  };
  $('sourceLangSelect').addEventListener('change', async (e) => {
    state.settings.sourceLang = e.target.value;
    persistSettings();
    await restartIfRecording();
  });
  $('targetLangSelect').addEventListener('change', async (e) => {
    state.settings.targetLang = e.target.value;
    persistSettings();
    await restartIfRecording();
  });
  $('swapLangBtn').addEventListener('click', async () => {
    const src = state.settings.sourceLang;
    const tgt = state.settings.targetLang;
    const toTargetMap = {
      'zh-TW': 'Traditional Chinese (Taiwan)',
      'en-US': 'English',
      'ja-JP': 'Japanese',
      'ko-KR': 'Korean',
    };
    const toSourceMap = {
      'Traditional Chinese (Taiwan)': 'zh-TW',
      'English': 'en-US',
      'Japanese': 'ja-JP',
      'Korean': 'ko-KR',
    };
    state.settings.sourceLang = toSourceMap[tgt] || 'auto';
    state.settings.targetLang = toTargetMap[src] || 'English';
    applySettingsToUi();
    persistSettings();
    await restartIfRecording();
  });
  $('engineModeSelect').addEventListener('change', async (e) => {
    state.settings.engineMode = e.target.value;
    persistSettings();
    await restartIfRecording();
  });

  // 麥克風翻譯開關
  $('toggleLiveBtn').addEventListener('click', toggleLiveTranslation);

  // 獨立彈出字幕視窗
  $('popoutBtn').addEventListener('click', () => {
    const win = broadcastSync.openPopoutWindow();
    if (!win) {
      showToast('瀏覽器攔截了彈出視窗，請允許此網站開啟彈出視窗。', 'error');
    }
  });

  // 側邊抽屜
  $('toggleDrawerBtn').addEventListener('click', () => {
    $('sideDrawer').classList.toggle('collapsed');
    if (state.deck?.type === 'pdf') setTimeout(() => renderCurrentSlide(), 60);
  });
  document.querySelectorAll('.drawer-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchDrawerTab(btn.dataset.tab));
  });

  // 字幕外觀控制
  $('displayModeSelect').addEventListener('change', (e) => {
    state.settings.displayMode = e.target.value;
    subtitleRenderer.setStyle({ displayMode: e.target.value });
    persistSettings();
  });
  $('fontSmallerBtn').addEventListener('click', () => {
    state.settings.fontSize = Math.max(16, state.settings.fontSize - 2);
    $('fontSizeLabel').textContent = `${state.settings.fontSize}px`;
    subtitleRenderer.setStyle({ fontSize: state.settings.fontSize });
    persistSettings();
  });
  $('fontLargerBtn').addEventListener('click', () => {
    state.settings.fontSize = Math.min(56, state.settings.fontSize + 2);
    $('fontSizeLabel').textContent = `${state.settings.fontSize}px`;
    subtitleRenderer.setStyle({ fontSize: state.settings.fontSize });
    persistSettings();
  });
  $('highContrastBtn').addEventListener('click', () => {
    state.settings.highContrast = !state.settings.highContrast;
    $('highContrastBtn').classList.toggle('active', state.settings.highContrast);
    subtitleRenderer.setStyle({ highContrast: state.settings.highContrast });
    persistSettings();
  });
  $('clearSubtitlesBtn').addEventListener('click', () => subtitleRenderer.clearScreen());

  // 語境術語表即時儲存與匯出入
  $('glossaryInput').addEventListener('input', (e) => {
    state.settings.glossaryText = e.target.value;
    persistSettings();
  });
  $('domainHintInput').addEventListener('input', (e) => {
    state.settings.domainHint = e.target.value;
    persistSettings();
  });
  $('exportGlossaryBtn').addEventListener('click', () => {
    const slides = state.deck
      ? Array.from({ length: state.deck.pageCount }, (_, i) => ({
          page: i + 1,
          text: state.deck.pageTexts[i] || '',
          note: state.deck.pageNotes[i] || '',
        }))
      : [];
    const json = exportGlossaryJson({
      deckName: state.deck?.name,
      domainHint: state.settings.domainHint,
      glossaryText: state.settings.glossaryText,
      slides,
    });
    triggerDownload('glossary.json', json, 'application/json;charset=utf-8');
  });
  $('glossaryFileInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const data = JSON.parse(await file.text());
      if (Array.isArray(data.terms)) {
        state.settings.glossaryText = mergeGlossaryTerms(state.settings.glossaryText, data.terms);
        $('glossaryInput').value = state.settings.glossaryText;
      }
      if (data.domainHint) {
        state.settings.domainHint = data.domainHint;
        $('domainHintInput').value = data.domainHint;
      }
      if (Array.isArray(data.slides) && state.deck) {
        data.slides.forEach((s, idx) => {
          if (idx < state.deck.pageCount) {
            if (s.text) state.deck.pageTexts[idx] = s.text;
            if (s.note) state.deck.pageNotes[idx] = s.note;
          }
        });
        updateCurrentSlideContextBox();
      }
      persistSettings();
      showToast(`已匯入術語檔：${file.name}`, 'success');
    } catch (err) {
      showToast(`匯入 glossary.json 失敗：${err.message}`, 'error');
    }
    e.target.value = '';
  });

  // 逐字稿匯出
  const dateTag = () => new Date().toISOString().slice(0, 10);
  $('exportSrtBtn').addEventListener('click', () => {
    if (!state.transcript.length) return showToast('目前沒有可匯出的逐字稿紀錄。', 'info');
    triggerDownload(`lecture-subtitles-${dateTag()}.srt`, buildSrtContent(state.transcript));
  });
  $('exportMdBtn').addEventListener('click', () => {
    if (!state.transcript.length) return showToast('目前沒有可匯出的逐字稿紀錄。', 'info');
    const md = buildMarkdownContent({
      deckName: state.deck?.name,
      sourceLang: state.settings.sourceLang,
      targetLang: state.settings.targetLang,
      entries: state.transcript,
      glossaryText: state.settings.glossaryText,
    });
    triggerDownload(`lecture-notes-${dateTag()}.md`, md, 'text/markdown;charset=utf-8');
  });
  $('exportJsonBtn').addEventListener('click', () => {
    if (!state.transcript.length) return showToast('目前沒有可匯出的逐字稿紀錄。', 'info');
    const json = buildTranscriptJson({
      deckName: state.deck?.name,
      sourceLang: state.settings.sourceLang,
      targetLang: state.settings.targetLang,
      domainHint: state.settings.domainHint,
      glossaryText: state.settings.glossaryText,
      entries: state.transcript,
    });
    triggerDownload(`lecture-transcript-${dateTag()}.json`, json, 'application/json;charset=utf-8');
  });
  $('clearHistoryBtn').addEventListener('click', () => {
    state.transcript = [];
    state.sessionStartTs = 0;
    $('transcriptList').innerHTML = '<div class="empty-pane-hint">已清空逐字稿紀錄。</div>';
    $('transcriptCount').textContent = '共 0 句紀錄';
  });

  // 設定 Modal
  $('settingsBtn').addEventListener('click', openSettingsModal);
  $('closeSettingsBtn').addEventListener('click', closeSettingsModal);
  $('settingsModal').addEventListener('click', (e) => {
    if (e.target === $('settingsModal')) closeSettingsModal();
  });
  $('toggleApiKeyVisBtn').addEventListener('click', () => {
    const input = $('apiKeyInput');
    const hidden = input.type === 'password';
    input.type = hidden ? 'text' : 'password';
    $('toggleApiKeyVisBtn').textContent = hidden ? '隱藏' : '顯示';
  });
  $('testApiBtn').addEventListener('click', handleTestApiAndDiscover);
  $('vadSilenceRange').addEventListener('input', (e) => {
    $('vadSilenceVal').textContent = e.target.value;
  });

  $('saveSettingsBtn').addEventListener('click', () => {
    state.apiKey = $('apiKeyInput').value.trim();
    saveApiKey(state.apiKey);

    state.settings.flashModel = $('flashModelInput').value.trim() || 'gemini-3.5-flash-lite';
    state.settings.liveModel = $('liveModelInput').value.trim() || 'gemini-3.1-flash-live-preview';
    state.settings.micDeviceId = $('micDeviceSelect').value;
    state.settings.micSensitivity = $('micSensitivitySelect').value || 'normal';
    state.settings.vadSilenceMs = Number($('vadSilenceRange').value) || 650;
    state.settings.useWebSpeechDraft = $('useWebSpeechDraftCheckbox').checked;
    state.settings.autoInjectContext = $('autoInjectContextCheckbox').checked;
    persistSettings();

    // 若引擎正在運作中，即時套用新模型與參數
    if (state.engine) {
      state.engine.apiKey = state.apiKey;
      state.engine.model = state.settings.engineMode === 'live'
        ? state.settings.liveModel
        : state.settings.flashModel;
      if (typeof state.engine.vadSilenceMs === 'number') {
        state.engine.vadSilenceMs = state.settings.vadSilenceMs;
      }
      if ('micSensitivity' in state.engine) {
        state.engine.micSensitivity = state.settings.micSensitivity;
      }
    }

    closeSettingsModal();
    const activeModel = state.settings.engineMode === 'live' ? state.settings.liveModel : state.settings.flashModel;
    showToast(`設定已儲存！目前使用模型：${activeModel}`, 'success');
  });

  $('wipeApiKeyBtn').addEventListener('click', () => {
    clearApiKey();
    state.apiKey = '';
    $('apiKeyInput').value = '';
    showToast('已從這台電腦的瀏覽器永久清除 Gemini API Key。', 'success');
  });

  $('exportConfigBtn').addEventListener('click', () => {
    triggerDownload(
      'lecture-subtitle-config.json',
      exportSettingsPayload(state.settings),
      'application/json;charset=utf-8'
    );
  });
  $('importConfigInput').addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      state.settings = parseImportedSettings(await file.text());
      persistSettings();
      applySettingsToUi();
      showToast('已匯入偏好設定！', 'success');
    } catch (err) {
      showToast(`匯入設定失敗：${err.message}`, 'error');
    }
    e.target.value = '';
  });

  // 全螢幕
  $('fullscreenBtn').addEventListener('click', toggleFullscreen);

  // 鍵盤快捷鍵（避開輸入框）
  window.addEventListener('keydown', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (!$('settingsModal').classList.contains('hidden')) {
      if (e.key === 'Escape') closeSettingsModal();
      return;
    }

    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') {
      if (state.deck) {
        e.preventDefault();
        goToPage(state.currentPage + 1);
      }
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      if (state.deck) {
        e.preventDefault();
        goToPage(state.currentPage - 1);
      }
    } else if (e.key === 'f' || e.key === 'F') {
      e.preventDefault();
      toggleFullscreen();
    } else if (e.key === 'm' || e.key === 'M') {
      e.preventDefault();
      toggleLiveTranslation();
    }
  });

  // 視窗縮放時重新渲染 PDF 以保持銳利
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    if (state.deck?.type !== 'pdf') return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => renderCurrentSlide(), 140);
  });
}

function toggleFullscreen() {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.().catch(() => {});
  } else {
    document.exitFullscreen?.().catch(() => {});
  }
}

/* ==================== 啟動 ==================== */
applySettingsToUi();
initSubtitleResizer();
bindEvents();
