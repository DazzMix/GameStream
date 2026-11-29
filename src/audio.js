// Превращает PCM от audiocap в обычную звуковую дорожку
const WORKLET = `registerProcessor('pcm', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Float32Array(96000);  // 1 секунда стерео
    this.read = 0; this.write = 0; this.filled = 0; this.playing = false;
    this.port.onmessage = ({ data }) => {
      for (let i = 0; i < data.length; i++) {
        this.ring[this.write] = data[i];
        this.write = (this.write + 1) % this.ring.length;
      }
      this.filled = Math.min(this.filled + data.length, this.ring.length);
      // не даём задержке накапливаться: держим не больше 200 мс
      if (this.filled > 19200) this.filled = 5760;
      this.read = (this.write - this.filled + this.ring.length) % this.ring.length;
    };
  }
  process(inputs, [[left, right]]) {
    if (!this.playing && this.filled >= 5760) this.playing = true;
    for (let i = 0; i < left.length; i++) {
      if (!this.playing || this.filled < 2) { this.playing = false; left[i] = right[i] = 0; continue; }
      left[i] = this.ring[this.read]; right[i] = this.ring[this.read + 1];
      this.read = (this.read + 2) % this.ring.length;
      this.filled -= 2;
    }
    return true;
  }
});`;

let sink = null;
let listening = false;

export async function createPcmTrack() {
  const context = new AudioContext({ sampleRate: 48000 });
  const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
  await context.audioWorklet.addModule(url);
  URL.revokeObjectURL(url);
  const node = new AudioWorkletNode(context, 'pcm', { numberOfInputs: 0, outputChannelCount: [2] });
  const destination = context.createMediaStreamDestination();
  node.connect(destination);
  await context.resume();
  sink = node;
  if (!listening) {
    listening = true;
    window.desktop.onAudio((bytes) => {
      const pcm = new Int16Array(bytes.slice().buffer);
      const data = Float32Array.from(pcm, (v) => v / 32768);
      sink?.port.postMessage(data, [data.buffer]);
    });
  }
  return { track: destination.stream.getAudioTracks()[0], close: () => { sink = null; context.close(); } };
}
