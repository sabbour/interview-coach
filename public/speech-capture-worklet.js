class Pcm16CaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.position = 0;
    this.previousSample = 0;
    this.pending = [];
    this.stopping = false;
    this.port.onmessage = ({ data }) => {
      if (data === 'stop') this.stopping = true;
    };
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (input?.length && sampleRate === 16_000) {
      for (const sample of input) this.pending.push(sample);
    } else if (input?.length) {
      let position = this.position;
      while (position < input.length) {
        const leftIndex = Math.floor(position);
        const rightIndex = leftIndex + 1;
        if (rightIndex >= input.length) break;
        const left = leftIndex < 0 ? this.previousSample : input[leftIndex];
        const fraction = position - leftIndex;
        this.pending.push(left + (input[rightIndex] - left) * fraction);
        position += sampleRate / 16_000;
      }
      this.position = position - input.length;
      this.previousSample = input[input.length - 1];
    }

    while (this.pending.length >= 1_600) this.sendFrame(this.pending.splice(0, 1_600));
    if (this.stopping) {
      if (this.pending.length) this.sendFrame(this.pending.splice(0));
      this.port.postMessage({ type: 'stopped' });
      return false;
    }
    return true;
  }

  sendFrame(samples) {
    const pcm = new Int16Array(samples.length);
    for (let index = 0; index < samples.length; index += 1) {
      const sample = Math.max(-1, Math.min(1, samples[index]));
      pcm[index] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    }
    this.port.postMessage({ pcm }, [pcm.buffer]);
  }
}

registerProcessor('interview-coach-pcm16-capture', Pcm16CaptureProcessor);
