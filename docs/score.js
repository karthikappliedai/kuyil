// Draws a song as sheet music: time runs right, pitch runs up, one dash per note.
import { VOICES, NOTES } from './modem.js';

const ROWS = VOICES * NOTES;
export class ScoreView {
  constructor(canvas) {
    this.canvas = canvas; this.songs = [];
    new ResizeObserver(() => this.draw()).observe(canvas);
  }
  // songs: [{ chords, notes?, heard? }]; notes are what was sung, heard is what was understood so far
  show(songs) { this.songs = songs; this.draw(); }
  draw() {
    const { canvas } = this, ratio = Math.min(3, devicePixelRatio || 1), w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w) return;
    if (canvas.width !== Math.round(w * ratio) || canvas.height !== Math.round(h * ratio)) { canvas.width = Math.round(w * ratio); canvas.height = Math.round(h * ratio); }
    const g = canvas.getContext('2d');
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, w, h);
    const lead = 2.4, total = this.songs.reduce((n, s) => n + s.chords + lead, 0), step = w / total, tall = Math.max(2.5, (h - 8) / ROWS * 1.7);
    const y = (voice, note) => 4 + (h - 8) * (1 - (voice * NOTES + note + .5) / ROWS);
    let x = 0;
    for (const s of this.songs) {
      const begun = s.heard && s.heard.length > 0;
      g.strokeStyle = begun ? '#ffe7b8' : '#454d7c'; g.lineWidth = 2.5; g.lineCap = 'round';
      g.beginPath(); g.moveTo(x + step * .4, h - 8); g.quadraticCurveTo(x + step * 1.5, h * .8, x + step * 1.9, 8); g.stroke(); // the whistle
      for (let c = 0; c < s.chords; c++) for (let v = 0; v < VOICES; v++) {
        const left = x + (lead + c) * step + step * .08, sung = s.notes && s.notes[c][v], heard = s.heard && s.heard[c] && s.heard[c][v];
        const dash = (note, colour, big = 1) => { g.fillStyle = colour; g.beginPath(); g.roundRect(left, y(v, note) - tall * big / 2, step * .84, tall * big, tall / 2); g.fill(); };
        if (heard === undefined || heard === null) { if (sung !== undefined) dash(sung, '#3b4371'); continue; }
        if (sung !== undefined && heard !== sung) { dash(sung, '#59629b'); dash(heard, '#ff5a6b', 1.25); } else dash(heard, c >= s.heard.length - 1 && s.live ? '#ffffff' : '#ffb52e', 1.15);
      }
      x += (lead + s.chords) * step;
    }
  }
}
