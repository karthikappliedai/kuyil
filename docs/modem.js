// Bytes to sound and back. The same signal as kuyil/modem.py, which explains the design.
import { rsEncode, rsDecode } from './reed-solomon.js';

export const VOICES = 8, NOTES = 16;
export const LOWEST = 1500, STEP = 45;
const CHORD = 0.064, GUARD = 0.016, RAMP = 0.004;
const WHISTLE = 0.1, SWEEP = [1500, 6500], GAP = 0.02, HEADER = 2, CHECK = 4;
export const INVITE = 1, PAYMENT = 2, RECEIPT = 3;
const SIZES = { [INVITE]: [36, 24], [PAYMENT]: [116, 60], [RECEIPT]: [64, 36] };
const KINDS = [INVITE, PAYMENT, RECEIPT];

const headerNote = (kind, chord, voice) => (5 * kind + 3 * voice + 7 * chord + 1) % NOTES;
const chordsIn = (kind) => 2 * Math.ceil((SIZES[kind][0] + SIZES[kind][1] + CHECK) / VOICES);
export const chordStart = (c) => WHISTLE + GAP + c * CHORD;
export const duration = (kind) => chordStart(HEADER + chordsIn(kind));

function crc32(bytes) {
  let c = ~0;
  for (const b of bytes) {
    c ^= b;
    for (let i = 0; i < 8; i++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
  }
  return Uint8Array.of(~c >>> 24, ~c >>> 16, ~c >>> 8, ~c);
}

export function score(kind, payload) {
  const [data, parity] = SIZES[kind];
  if (payload.length !== data) throw new Error(`kind ${kind} carries ${data} bytes, not ${payload.length}`);
  const body = new Uint8Array(data + CHECK);
  body.set(payload);
  body.set(crc32(payload), data);
  const notes = Array.from({ length: HEADER + chordsIn(kind) }, () => new Array(VOICES).fill(0));
  for (let c = 0; c < HEADER; c++) for (let v = 0; v < VOICES; v++) notes[c][v] = headerNote(kind, c, v);
  rsEncode(body, parity).forEach((byte, i) => {
    const row = HEADER + 2 * Math.floor(i / VOICES);
    notes[row][i % VOICES] = byte >> 4;
    notes[row + 1][i % VOICES] = byte & 15;
  });
  return notes;
}

function whistle(rate) {
  const n = Math.round(WHISTLE * rate), out = new Float64Array(n), [low, high] = SWEEP;
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    out[i] = Math.sin(2 * Math.PI * (low * t + ((high - low) * t * t) / (2 * WHISTLE))) * Math.sqrt(Math.sin((Math.PI * t) / WHISTLE));
  }
  return out;
}

export function sing(kind, payload, rate = 48000) {
  const notes = score(kind, payload), start = (c) => Math.round(chordStart(c) * rate);
  const out = new Float32Array(start(notes.length)), ramp = Math.round(RAMP * rate), loud = 0.9 / (VOICES * 0.62);
  whistle(rate).forEach((s, i) => { out[i] = 0.8 * s; });
  notes.forEach((row, c) => {
    const at = start(c), n = start(c + 1) - at;
    row.forEach((note, v) => {
      const w = (2 * Math.PI * (LOWEST + STEP * (v * NOTES + note))) / rate, phase = (Math.PI * v * v) / VOICES;
      for (let i = 0; i < n; i++) out[at + i] += loud * Math.sin(w * i + phase);
    });
    for (let i = 0; i < ramp; i++) {
      const g = Math.sin(((Math.PI / 2) * i) / ramp) ** 2;
      out[at + i] *= g;
      out[at + n - 1 - i] *= g;
    }
  });
  for (let i = 0; i < out.length; i++) out[i] = Math.max(-1, Math.min(1, out[i]));
  return out;
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1, wr = Math.cos((-2 * Math.PI) / size), wi = Math.sin((-2 * Math.PI) / size);
    for (let i = 0; i < n; i += size) {
      let cr = 1, ci = 0;
      for (let k = i; k < i + half; k++) {
        const tr = re[k + half] * cr - im[k + half] * ci, ti = re[k + half] * ci + im[k + half] * cr;
        re[k + half] = re[k] - tr; im[k + half] = im[k] - ti;
        re[k] += tr; im[k] += ti;
        [cr, ci] = [cr * wr - ci * wi, cr * wi + ci * wr];
      }
    }
  }
}

// Feed it sound as it arrives; it calls back once for each whole message it understands.
export class Listener {
  constructor(rate, { onMessage, onStart = () => {} }) {
    this.rate = rate; this.onMessage = onMessage; this.onStart = onStart;
    const pattern = whistle(rate), size = Math.sqrt(pattern.reduce((s, x) => s + x * x, 0));
    this.pattern = pattern.map((x) => x / size);
    this.fftSize = 1; while (this.fftSize < 3 * pattern.length) this.fftSize <<= 1;
    this.patternRe = new Float64Array(this.fftSize); this.patternIm = new Float64Array(this.fftSize);
    this.patternRe.set(this.pattern); fft(this.patternRe, this.patternIm);
    this.n = Math.round((CHORD - GUARD) * rate);
    this.window = Float64Array.from({ length: this.n }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / this.n));
    this.keep = Math.ceil((duration(PAYMENT) + 1.5) * rate);
    this.reset();
  }

  reset() {
    this.sound = new Float32Array(this.keep * 2);
    this.first = 0; // position in the whole stream of sound[0]
    this.end = 0; // one past the last sample received
    this.searched = 0;
    this.waiting = []; // whistles whose message has not fully arrived
    this.busyUntil = 0; // end of the last message understood
  }

  push(samples) {
    for (let i = 0; i < samples.length; i += this.keep) this.take(samples.subarray(i, i + this.keep));
  }

  take(samples) {
    if (this.end - this.first + samples.length > this.sound.length) {
      const from = Math.max(this.first, this.end - this.keep);
      this.sound.copyWithin(0, from - this.first, this.end - this.first);
      this.first = from;
    }
    this.sound.set(samples, this.end - this.first);
    this.end += samples.length;
    this.search();
    this.read();
  }

  search() {
    const m = this.pattern.length, hop = this.fftSize - m;
    while (this.end - this.searched >= this.fftSize) {
      const re = new Float64Array(this.fftSize), im = new Float64Array(this.fftSize), at = this.searched - this.first;
      if (at < 0) { this.searched = this.first; continue; }
      re.set(this.sound.subarray(at, at + this.fftSize));
      const power = new Float64Array(this.fftSize + 1);
      for (let i = 0; i < this.fftSize; i++) power[i + 1] = power[i] + re[i] * re[i];
      fft(re, im);
      // correlate: multiply by the conjugate, then an inverse FFT by way of a forward one
      for (let i = 0; i < this.fftSize; i++) {
        const a = re[i], b = im[i], c = this.patternRe[i], d = this.patternIm[i];
        re[i] = a * c + b * d; im[i] = -(b * c - a * d);
      }
      fft(re, im);
      let best = 0, where = -1;
      for (let i = 0; i < hop; i++) {
        const fit = Math.abs(re[i] / this.fftSize) / Math.max(1e-4, Math.sqrt(power[i + m] - power[i]));
        if (fit > best) { best = fit; where = i; }
      }
      if (best > 0.18) this.candidate(this.searched + where, best);
      this.searched += hop;
    }
  }

  candidate(at, fit) {
    const near = this.waiting.find((w) => Math.abs(w.at - at) < this.pattern.length / 2);
    if (!near) this.waiting.push({ at, fit, kind: 0 });
    else if (fit > near.fit) Object.assign(near, { at, fit, kind: 0 });
  }

  chord(at, c) {
    const from = at + Math.round((WHISTLE + GAP + c * CHORD + GUARD - RAMP) * this.rate) - this.first, voices = [];
    for (let v = 0; v < VOICES; v++) {
      const energy = new Float64Array(NOTES);
      for (let note = 0; note < NOTES; note++) {
        // Goertzel: the energy at one pitch
        const k = 2 * Math.cos((2 * Math.PI * (LOWEST + STEP * (v * NOTES + note))) / this.rate);
        let a = 0, b = 0;
        for (let i = 0; i < this.n; i++) { const x = this.sound[from + i] * this.window[i] + k * a - b; b = a; a = x; }
        energy[note] = a * a + b * b - k * a * b;
      }
      voices.push(energy);
    }
    return voices;
  }

  read() {
    const has = (at, chords) => this.end >= at + Math.round(chordStart(chords) * this.rate);
    this.waiting = this.waiting.filter((w) => {
      if (w.at < this.busyUntil || w.at < this.first) return false;
      if (!w.kind) {
        if (!has(w.at, HEADER) || this.searched < w.at + this.pattern.length) return true;
        w.kind = this.kindAt(w.at);
        if (!w.kind) return false;
        this.onStart({ kind: w.kind, at: w.at });
      }
      if (!has(w.at, HEADER + chordsIn(w.kind))) return true;
      const message = this.decode(w.at, w.kind);
      if (message) {
        this.busyUntil = w.at + Math.round(duration(w.kind) * this.rate);
        this.onMessage(message);
      } else this.onMessage({ kind: w.kind, payload: null });
      return false;
    });
  }

  kindAt(at) {
    const fit = Object.fromEntries(KINDS.map((k) => [k, 0]));
    for (let c = 0; c < HEADER; c++) this.chord(at, c).forEach((energy, v) => {
      const sum = energy.reduce((s, x) => s + x, 1e-12);
      for (const k of KINDS) fit[k] += energy[headerNote(k, c, v)] / sum / (HEADER * VOICES);
    });
    const kind = KINDS.reduce((a, b) => (fit[b] > fit[a] ? b : a));
    return fit[kind] < 0.2 ? 0 : kind;
  }

  decode(at, kind) {
    const [data, parity] = SIZES[kind], size = data + CHECK + parity, word = new Uint8Array(size), trust = new Float64Array(size);
    for (let row = 0; row < chordsIn(kind) / 2; row++) {
      const halves = [0, 1].map((half) => this.chord(at, HEADER + 2 * row + half).map((energy) => {
        let best = 0, second = 0, note = 0;
        energy.forEach((e, i) => { if (e > best) { second = best; best = e; note = i; } else if (e > second) second = e; });
        return { note, margin: best / (second + 1e-12) };
      }));
      for (let v = 0; v < VOICES && row * VOICES + v < size; v++) {
        word[row * VOICES + v] = (halves[0][v].note << 4) | halves[1][v].note;
        trust[row * VOICES + v] = Math.min(halves[0][v].margin, halves[1][v].margin);
      }
    }
    const doubtful = Array.from(trust.keys()).sort((a, b) => trust[a] - trust[b]);
    for (const share of [0, 0.35, 0.6, 0.85]) {
      const found = rsDecode(word, parity, doubtful.slice(0, Math.floor(parity * share)));
      if (!found) continue;
      const payload = found.data.slice(0, data), check = crc32(payload);
      if (check.every((b, i) => b === found.data[data + i])) return { kind, payload, repaired: found.repaired };
    }
    return null;
  }
}
