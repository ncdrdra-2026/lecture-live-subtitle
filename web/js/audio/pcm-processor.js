/**
 * AudioWorkletProcessor：即時將麥克風 Float32 音訊重採樣為 16kHz Int16 PCM
 * 並以約 100ms（1600 samples）為單位輸出給主執行緒
 */
class Pcm16kProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.targetRate = 16000;
    this.chunkSamples = 1600; // 100ms @ 16kHz
    this.ratio = sampleRate / this.targetRate;
    this.remainder = new Float32Array(0);
    this.buffer = new Int16Array(this.chunkSamples);
    this.bufferOffset = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input[0] || input[0].length === 0) {
      return true;
    }

    const channel = input[0];
    const combined = new Float32Array(this.remainder.length + channel.length);
    combined.set(this.remainder, 0);
    combined.set(channel, this.remainder.length);

    const outLength = Math.floor(combined.length / this.ratio);
    const consumed = Math.floor(outLength * this.ratio);
    this.remainder = combined.slice(consumed);

    for (let i = 0; i < outLength; i += 1) {
      const start = Math.floor(i * this.ratio);
      const end = Math.min(Math.floor((i + 1) * this.ratio), combined.length);
      let sum = 0;
      const count = Math.max(1, end - start);
      for (let j = start; j < end; j += 1) {
        sum += combined[j];
      }
      const avg = Math.max(-1, Math.min(1, sum / count));
      this.buffer[this.bufferOffset] = avg < 0 ? avg * 0x8000 : avg * 0x7fff;
      this.bufferOffset += 1;

      if (this.bufferOffset >= this.chunkSamples) {
        let sqSum = 0;
        for (let k = 0; k < this.chunkSamples; k += 1) {
          const norm = this.buffer[k] / 0x8000;
          sqSum += norm * norm;
        }
        const rms = Math.sqrt(sqSum / this.chunkSamples);

        const copy = this.buffer.slice(0);
        this.port.postMessage({ pcm: copy.buffer, rms }, [copy.buffer]);
        this.bufferOffset = 0;
      }
    }

    return true;
  }
}

registerProcessor('pcm-16k-processor', Pcm16kProcessor);
