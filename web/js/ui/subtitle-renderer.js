/**
 * 雙語字幕兩段式渲染器（Interim 暫態 + Final 定稿）與互動調整
 */

export class SubtitleRenderer {
  constructor({
    displayEl,
    prevBlockEl,
    activeBlockEl,
    interimIndicatorEl,
    statusPillEl,
    broadcastSync,
  }) {
    this.displayEl = displayEl;
    this.prevBlockEl = prevBlockEl;
    this.activeBlockEl = activeBlockEl;
    this.interimIndicatorEl = interimIndicatorEl;
    this.statusPillEl = statusPillEl;
    this.broadcastSync = broadcastSync;

    this.displayMode = 'bilingual-trans-first';
    this.fontSize = 28;
    this.highContrast = false;
    this.lastFinal = null;
    this.prevFinal = null;
    this.slideLabel = '';
  }

  setStyle({ displayMode, fontSize, highContrast }) {
    if (displayMode) this.displayMode = displayMode;
    if (typeof fontSize === 'number') {
      this.fontSize = Math.max(16, Math.min(56, fontSize));
      this.displayEl.style.setProperty('--sub-size', `${this.fontSize}px`);
    }
    if (typeof highContrast === 'boolean') {
      this.highContrast = highContrast;
      this.displayEl.classList.toggle('high-contrast', highContrast);
    }
    if (this.lastFinal) {
      this._renderBlock(this.lastFinal, false);
    }
  }

  setSlideLabel(label) {
    this.slideLabel = label;
  }

  setStatus(state, message) {
    this.statusPillEl.textContent = message;
    this.statusPillEl.className = `status-pill status-${state}`;
  }

  showInterim({ sourceText = '', translatedText = '' }) {
    this.interimIndicatorEl.classList.remove('hidden');
    const prevSummary = this.lastFinal ? this._formatSingleLine(this.lastFinal) : '';
    this.prevBlockEl.textContent = prevSummary;

    const { primary, secondary } = this._pickLines({
      sourceText,
      translatedText: translatedText || (sourceText ? '…' : ''),
    });

    this.activeBlockEl.innerHTML = '';
    const p = document.createElement('div');
    p.className = 'sub-primary sub-interim';
    p.textContent = primary;
    this.activeBlockEl.appendChild(p);

    if (secondary) {
      const s = document.createElement('div');
      s.className = 'sub-secondary sub-interim';
      s.textContent = secondary;
      this.activeBlockEl.appendChild(s);
    }

    this.broadcastSync?.publishSubtitle({
      prevText: prevSummary,
      primary,
      secondary,
      isInterim: true,
      slideLabel: this.slideLabel,
    });
  }

  showFinal(entry) {
    this.interimIndicatorEl.classList.add('hidden');
    this.prevFinal = this.lastFinal;
    this.lastFinal = entry;
    this._renderBlock(entry, false);
  }

  _renderBlock(entry, isInterim) {
    const prevSummary = this.prevFinal ? this._formatSingleLine(this.prevFinal) : '';
    this.prevBlockEl.textContent = prevSummary;

    const { primary, secondary } = this._pickLines(entry);
    this.activeBlockEl.innerHTML = '';

    const p = document.createElement('div');
    p.className = `sub-primary${isInterim ? ' sub-interim' : ''}`;
    p.textContent = primary;
    this.activeBlockEl.appendChild(p);

    if (secondary) {
      const s = document.createElement('div');
      s.className = `sub-secondary${isInterim ? ' sub-interim' : ''}`;
      s.textContent = secondary;
      this.activeBlockEl.appendChild(s);
    }

    this.broadcastSync?.publishSubtitle({
      prevText: prevSummary,
      primary,
      secondary,
      isInterim,
      slideLabel: this.slideLabel,
    });
  }

  _pickLines({ sourceText = '', translatedText = '' }) {
    switch (this.displayMode) {
      case 'bilingual-src-first':
        return { primary: sourceText || translatedText, secondary: translatedText };
      case 'translation-only':
        return { primary: translatedText || sourceText, secondary: '' };
      case 'source-only':
        return { primary: sourceText || translatedText, secondary: '' };
      case 'bilingual-trans-first':
      default:
        return { primary: translatedText || sourceText, secondary: sourceText };
    }
  }

  _formatSingleLine(entry) {
    if (this.displayMode === 'source-only') return entry.sourceText || '';
    return entry.translatedText || entry.sourceText || '';
  }

  clearScreen() {
    this.prevFinal = null;
    this.lastFinal = null;
    this.prevBlockEl.textContent = '';
    this.activeBlockEl.innerHTML = '';
    this.interimIndicatorEl.classList.add('hidden');
    this.broadcastSync?.clear();
  }
}
