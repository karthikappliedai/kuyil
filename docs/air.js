// The real air: the phone's own speaker and microphone.
import { Listener, sing } from './modem.js';

const WORKLET = `registerProcessor('ear', class extends AudioWorkletProcessor {
  constructor() { super(); this.block = new Float32Array(2048); this.n = 0; }
  process([input]) {
    if (input[0]) for (const x of input[0]) {
      this.block[this.n++] = x;
      if (this.n === this.block.length) { this.port.postMessage(this.block, [this.block.buffer]); this.block = new Float32Array(2048); this.n = 0; }
    }
    return true;
  }
});`;
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

export class Air {
  constructor({ onMessage, onStart, onSound = () => {} }) { Object.assign(this, { onMessage, onStart, onSound, deaf: false }); }

  // Call from a tap: browsers only allow sound and the microphone after one.
  async open() {
    if (this.context) return this.context.resume();
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('This page cannot use the microphone. Open it over https.');
    if (navigator.audioSession) navigator.audioSession.type = 'play-and-record';
    const context = new AudioContext();
    let stream = null;
    try {
      // Phone call clean-up would "clean" the song away, so ask for the raw microphone.
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } });
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      await context.audioWorklet.addModule(url);
      URL.revokeObjectURL(url);
      const ear = new AudioWorkletNode(context, 'ear', { numberOfOutputs: 1 });
      this.listener = new Listener(context.sampleRate, { onMessage: (m) => this.onMessage(m), onStart: (s) => this.onStart(s) });
      ear.port.onmessage = ({ data }) => { if (!this.deaf) { this.listener.push(data); this.onSound(this.listener); } };
      context.createMediaStreamSource(stream).connect(ear);
      ear.connect(context.destination); // silent, but keeps the ear running in every browser
    } catch (e) {
      stream?.getTracks().forEach((t) => t.stop()); // a refusal must not leave anything running
      context.close();
      throw e;
    }
    this.stream = stream; this.context = context;
    this.awake = navigator.wakeLock?.request('screen').catch(() => null); // a locked screen would stop the sound
    await context.resume();
  }

  async sing(kind, payload) {
    const { context } = this, sound = sing(kind, payload, context.sampleRate), buffer = context.createBuffer(1, sound.length, context.sampleRate);
    buffer.copyToChannel(sound, 0);
    const source = context.createBufferSource();
    source.buffer = buffer; source.connect(context.destination);
    this.deaf = true; // do not listen to ourselves
    const ended = new Promise((done) => { source.onended = done; });
    source.start();
    await Promise.race([ended, pause(sound.length / context.sampleRate * 1000 + 1500)]);
    await pause(120);
    this.listener.reset();
    this.deaf = false;
  }

  close() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.context?.close();
    this.awake?.then((lock) => lock?.release());
    this.context = null;
  }
}
