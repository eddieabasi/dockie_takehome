/**
 * AudioWorklet processor for microphone capture.
 * Matches the ADK bidi-demo reference implementation:
 * https://github.com/google/adk-samples/blob/a1424562/python/agents/bidi-demo/app/static/js/pcm-recorder-processor.js
 *
 * Runs in the audio thread; posts Float32Array chunks to the main thread
 * where they are converted to Int16 PCM and sent to the server.
 */
class PCMRecorderProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
  }

  process(inputs) {
    if (inputs.length > 0 && inputs[0].length > 0) {
      // Copy to avoid recycled-buffer issues
      const copy = new Float32Array(inputs[0][0]);
      this.port.postMessage(copy);
    }
    return true;
  }
}

registerProcessor("pcm-recorder-processor", PCMRecorderProcessor);
