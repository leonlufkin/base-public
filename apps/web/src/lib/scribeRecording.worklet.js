// Loaded as a same-origin AudioWorklet module, not run in the renderer's JS realm.
class ScribeRecorder extends AudioWorkletProcessor {
  constructor({
    processorOptions: {
      maxSamples,
      meterWindowSamples,
      inputSampleRate = 16000,
      outputSampleRate = 16000,
    },
  }) {
    super();
    this.pcm = new DataView(new ArrayBuffer(maxSamples * 2));
    this.offset = 0;
    this.meterWindowSamples = meterWindowSamples;
    this.meterSamples = 0;
    this.sumSquares = 0;
    this.level = 0;
    this.inputSampleRate = inputSampleRate;
    this.outputSampleRate = outputSampleRate;
    // Fractional accumulator for anti-aliased area-averaging downsampling (inputRate > outputRate)
    // and linear interpolation state for upsampling (inputRate < outputRate).
    this.ratio = inputSampleRate / outputSampleRate;
    this.bucketSum = 0;
    this.bucketWeight = 0;
    this.upPhase = 0;
    this.prevSample = 0;
    this.hasPrevSample = false;
    this.port.onmessage = () => this.finish();
  }

  finish() {
    if (!this.pcm) return;
    const bytes = this.pcm.buffer.transferToFixedLength(this.offset);
    this.pcm = null;
    this.port.postMessage(bytes, [bytes]);
  }

  emitSample(sample) {
    if (!this.pcm) return false;
    const clipped = Math.max(-1, Math.min(1, sample));
    this.sumSquares += clipped * clipped;
    this.pcm.setInt16(this.offset, Math.round(clipped * (clipped < 0 ? 32768 : 32767)), true);
    this.offset += 2;
    this.meterSamples += 1;
    if (this.meterSamples >= this.meterWindowSamples) {
      // Scribe's speech meter: RMS in a -62…-20 dB window, fast attack and smooth release.
      const rms = Math.sqrt(this.sumSquares / this.meterSamples);
      const db = 20 * Math.log10(Math.max(rms, 0.000001));
      const input = Math.min(1, Math.max(0, (db + 62) / 42)) ** 0.65;
      this.level = input >= this.level ? input : this.level + (input - this.level) * 0.28;
      this.port.postMessage(this.level);
      this.meterSamples = 0;
      this.sumSquares = 0;
    }
    if (this.offset < this.pcm.byteLength) return true;
    this.finish();
    return false;
  }

  process(inputs) {
    if (!this.pcm) return false;
    const mono = inputs[0]?.[0];
    if (!mono || mono.length === 0) return true;

    // Fast 1:1 path when hardware runs natively at 16 kHz.
    if (this.inputSampleRate === this.outputSampleRate) {
      const count = Math.min(mono.length, (this.pcm.byteLength - this.offset) / 2);
      for (let i = 0; i < count; i++) {
        const sample = mono[i];
        if (!Number.isFinite(sample)) throw new Error("Invalid microphone sample.");
        if (!this.emitSample(sample)) return false;
      }
      return true;
    }

    // Anti-aliased box-averaging downsampler (e.g. 48 kHz or 44.1 kHz -> 16 kHz).
    if (this.ratio > 1) {
      const ratio = this.ratio;
      for (let i = 0; i < mono.length; i++) {
        const sample = mono[i];
        if (!Number.isFinite(sample)) throw new Error("Invalid microphone sample.");
        const remaining = ratio - this.bucketWeight;
        if (remaining > 1) {
          this.bucketSum += sample;
          this.bucketWeight += 1;
        } else {
          // Complete current output bucket and carry the remainder into the next bucket.
          const averaged = (this.bucketSum + sample * remaining) / ratio;
          const spill = 1 - remaining;
          this.bucketSum = sample * spill;
          this.bucketWeight = spill;
          if (!this.emitSample(averaged)) return false;
        }
      }
      return true;
    }

    // Linear upsampler for rare < 16 kHz input devices (e.g. 8 kHz Bluetooth HFP).
    const step = this.ratio;
    for (let i = 0; i < mono.length; i++) {
      const sample = mono[i];
      if (!Number.isFinite(sample)) throw new Error("Invalid microphone sample.");
      if (!this.hasPrevSample) {
        this.prevSample = sample;
        this.hasPrevSample = true;
        if (!this.emitSample(sample)) return false;
        this.upPhase = step;
        continue;
      }
      while (this.upPhase <= 1) {
        const interpolated = this.prevSample + (sample - this.prevSample) * this.upPhase;
        if (!this.emitSample(interpolated)) return false;
        this.upPhase += step;
      }
      this.upPhase -= 1;
      this.prevSample = sample;
    }
    return true;
  }
}

registerProcessor("scribe-recorder", ScribeRecorder);
