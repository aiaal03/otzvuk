"use strict";

class EchoRecorder extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.signal = options.processorOptions.signal;
    this.offset = Math.round(sampleRate * 0.12);
    this.pcm = new Float32Array(this.offset + this.signal.length + Math.ceil(sampleRate * 0.40));
    this.cursor = 0;
  }

  process(inputs, outputs) {
    const output = outputs[0][0];
    output.fill(0);
    if (!this.pcm) return false;
    const mic = inputs[0][0];
    if (!mic) {
      if (!this.cursor) return true;
      this.pcm = null;
      this.port.postMessage(null);
      return false;
    }
    const length = Math.min(mic.length, this.pcm.length - this.cursor);
    for (let i = 0; i < length; i++, this.cursor++) {
      this.pcm[this.cursor] = mic[i];
      const index = this.cursor - this.offset;
      if (index >= 0 && index < this.signal.length) output[i] = this.signal[index];
    }
    if (this.cursor < this.pcm.length) return true;
    this.port.postMessage(this.pcm, [this.pcm.buffer]);
    this.pcm = null;
    return false;
  }
}

registerProcessor("echo-recorder", EchoRecorder);
