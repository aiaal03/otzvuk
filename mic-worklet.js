"use strict";

class EchoRecorder extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.signal = options.processorOptions.signal;
    this.offset = Math.round(sampleRate * 0.12);
    this.port.onmessage = ({data: gain}) => {
      if (this.pcm || !Number.isFinite(gain) || gain < 1 || gain > 5) return;
      this.gain = gain;
      this.cursor = 0;
      this.sent = false;
      this.pcm = new Float32Array(this.offset + this.signal.length + Math.ceil(sampleRate * 0.40));
    };
  }

  process(inputs, outputs) {
    const output = outputs[0][0];
    output.fill(0);
    if (!this.pcm) return true;
    const mic = inputs[0][0];
    if (!mic && !this.cursor) return true;
    const length = Math.min(output.length, this.pcm.length - this.cursor);
    for (let i = 0; i < length; i++, this.cursor++) {
      if (mic) this.pcm[this.cursor] = mic[i];
      const index = this.cursor - this.offset;
      if (index >= 0 && index < this.signal.length) output[i] = this.gain * this.signal[index];
      if (!this.sent && output[i] !== 0) {
        this.sent = true;
        this.port.postMessage("sent");
      }
    }
    if (this.cursor < this.pcm.length) return true;
    this.port.postMessage(this.pcm, [this.pcm.buffer]);
    this.pcm = null;
    return true;
  }
}

registerProcessor("echo-recorder", EchoRecorder);
