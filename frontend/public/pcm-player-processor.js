/**
 * AudioWorklet processor for PCM audio playback.
 * Identical ring-buffer approach used by the ADK bidi-demo reference implementation:
 * https://github.com/google/adk-samples/blob/a1424562/python/agents/bidi-demo/app/static/js/pcm-player-processor.js
 *
 * Receives Int16 PCM data via port.postMessage(arrayBuffer) from the main thread,
 * converts to Float32, stores in a 180-second ring buffer, and outputs continuously.
 */
class PCMPlayerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();

    // 24 kHz × 180 seconds ring buffer
    this.bufferSize = 24000 * 180;
    this.buffer = new Float32Array(this.bufferSize);
    this.writeIndex = 0;
    this.readIndex = 0;

    this.port.onmessage = (event) => {
      if (event.data && event.data.command === "endOfAudio") {
        // Flush: advance read to write to silence the buffer instantly
        this.readIndex = this.writeIndex;
        return;
      }
      // Expect an ArrayBuffer of little-endian int16 samples
      const int16 = new Int16Array(event.data);
      this._enqueue(int16);
    };
  }

  _enqueue(int16Samples) {
    for (let i = 0; i < int16Samples.length; i++) {
      this.buffer[this.writeIndex] = int16Samples[i] / 32768;
      this.writeIndex = (this.writeIndex + 1) % this.bufferSize;
      // Overwrite oldest data on overflow
      if (this.writeIndex === this.readIndex) {
        this.readIndex = (this.readIndex + 1) % this.bufferSize;
      }
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0];
    const frames = out[0].length;
    for (let i = 0; i < frames; i++) {
      const sample = this.buffer[this.readIndex];
      out[0][i] = sample;
      if (out.length > 1) out[1][i] = sample;
      if (this.readIndex !== this.writeIndex) {
        this.readIndex = (this.readIndex + 1) % this.bufferSize;
      }
    }
    return true; // keep processor alive
  }
}

registerProcessor("pcm-player-processor", PCMPlayerProcessor);
