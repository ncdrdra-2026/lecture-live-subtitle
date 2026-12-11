/**
 * 麥克風擷取、裝置列舉、16kHz PCM 串流與輕量 WAV 封裝工具
 */

export async function listAudioInputDevices() {
  if (!navigator.mediaDevices?.enumerateDevices) return [];
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices
      .filter((d) => d.kind === 'audioinput')
      .map((d, idx) => ({
        deviceId: d.deviceId,
        label: d.label || `麥克風 ${idx + 1}`,
      }));
  } catch {
    return [];
  }
}

export function int16ToBase64(int16Array) {
  const bytes = new Uint8Array(int16Array.buffer, int16Array.byteOffset, int16Array.byteLength);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

/**
 * 將多段 16kHz mono Int16 PCM 封裝成標準 WAV Base64（44-byte header）
 */
export function encodePcmChunksToWavBase64(chunks, sampleRate = 16000) {
  let totalSamples = 0;
  for (const c of chunks) totalSamples += c.length;
  const dataByteLength = totalSamples * 2;
  const buffer = new ArrayBuffer(44 + dataByteLength);
  const view = new DataView(buffer);

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i += 1) {
      view.setUint8(offset + i, str.charCodeAt(i));
    }
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataByteLength, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true); // byte rate
  view.setUint16(32, 2, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeStr(36, 'data');
  view.setUint32(40, dataByteLength, true);

  let offset = 44;
  for (const chunk of chunks) {
    for (let i = 0; i < chunk.length; i += 1) {
      view.setInt16(offset, chunk[i], true);
      offset += 2;
    }
  }

  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

export class MicCapture {
  constructor({ deviceId = '', onPcmChunk, onLevel }) {
    this.deviceId = deviceId;
    this.onPcmChunk = onPcmChunk;
    this.onLevel = onLevel;
    this.stream = null;
    this.audioCtx = null;
    this.workletNode = null;
    this.sourceNode = null;
    this.running = false;
  }

  async start() {
    if (this.running) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('此瀏覽器不支援麥克風存取，請改用 HTTPS 或 localhost 並使用 Chrome / Edge。');
    }

    const audioConstraints = {
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      channelCount: 1,
    };
    if (this.deviceId) {
      audioConstraints.deviceId = { ideal: this.deviceId };
    }

    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
    } catch (err) {
      // 若指定裝置失效（例如換電腦後舊 deviceId 不存在），自動退回系統預設麥克風重試
      if (this.deviceId && (err.name === 'OverconstrainedError' || err.name === 'NotFoundError')) {
        delete audioConstraints.deviceId;
        this.stream = await navigator.mediaDevices.getUserMedia({ audio: audioConstraints });
      } else {
        throw err;
      }
    }
    this.audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (this.audioCtx.state === 'suspended') {
      await this.audioCtx.resume();
    }

    const processorUrl = new URL('./pcm-processor.js', import.meta.url);
    await this.audioCtx.audioWorklet.addModule(processorUrl);

    this.sourceNode = this.audioCtx.createMediaStreamSource(this.stream);
    this.workletNode = new AudioWorkletNode(this.audioCtx, 'pcm-16k-processor');

    this.workletNode.port.onmessage = (event) => {
      if (!this.running) return;
      const { pcm, rms } = event.data;
      const int16 = new Int16Array(pcm);
      this.onLevel?.(rms);
      this.onPcmChunk?.(int16, rms);
    };

    // 連接到靜音節點確保 AudioWorklet 穩定觸發，同時不產生麥克風回授
    const silentGain = this.audioCtx.createGain();
    silentGain.gain.value = 0;
    this.sourceNode.connect(this.workletNode);
    this.workletNode.connect(silentGain);
    silentGain.connect(this.audioCtx.destination);

    this.running = true;
  }

  async stop() {
    this.running = false;
    try {
      this.workletNode?.disconnect();
      this.sourceNode?.disconnect();
    } catch {
      // ignore
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) track.stop();
    }
    if (this.audioCtx && this.audioCtx.state !== 'closed') {
      try {
        await this.audioCtx.close();
      } catch {
        // ignore
      }
    }
    this.stream = null;
    this.audioCtx = null;
    this.workletNode = null;
    this.sourceNode = null;
    this.onLevel?.(0);
  }
}
