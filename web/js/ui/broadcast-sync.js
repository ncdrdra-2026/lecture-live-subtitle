/**
 * 主視窗與獨立彈出字幕視窗（Pop-out）即時同步（BroadcastChannel）
 */

const CHANNEL_NAME = 'lecture-live-subtitle-channel';

export class BroadcastSync {
  constructor() {
    this.channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(CHANNEL_NAME) : null;
    this.lastPayload = null;
    this.popoutRef = null;

    if (this.channel) {
      this.channel.onmessage = (event) => {
        if (event.data?.type === 'POPOUT_READY' && this.lastPayload) {
          this.channel.postMessage(this.lastPayload);
        }
      };
    }
  }

  openPopoutWindow() {
    if (this.popoutRef && !this.popoutRef.closed) {
      this.popoutRef.focus();
      return this.popoutRef;
    }
    const features = 'width=1080,height=280,menubar=no,toolbar=no,location=no,status=no,resizable=yes';
    this.popoutRef = window.open('./subtitle-window.html', 'LectureLiveSubtitlePopout', features);
    return this.popoutRef;
  }

  publishSubtitle({ prevText = '', primary = '', secondary = '', isInterim = false, slideLabel = '' }) {
    const payload = {
      type: 'SUBTITLE_UPDATE',
      prevText,
      primary,
      secondary,
      isInterim,
      slideLabel,
    };
    this.lastPayload = payload;
    this.channel?.postMessage(payload);
  }

  clear() {
    this.lastPayload = { type: 'CLEAR' };
    this.channel?.postMessage(this.lastPayload);
  }
}
