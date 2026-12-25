// The one-screen show. Real keys, real signatures, real sound: the only pretend part is the air between the phones.
import { Listener, sing, score, duration, chordStart, INVITE, PAYMENT, RECEIPT, VOICES } from './modem.js';
import { checkReceipt, invitation, makeWallet, newNonce, readInvitation, readPayment, signPayment, signReceipt } from './wallet.js';
import { ScoreView } from './score.js';

const $ = (id) => document.getElementById(id), RATE = 48000, KINDS = [INVITE, PAYMENT, RECEIPT];
const chords = (kind) => Math.round((duration(kind) - chordStart(0)) / (chordStart(1) - chordStart(0)));
const ROOMS = [['A quiet room', 30], ['A café', 10], ['A busy street', 4], ['Noise as loud as the song', 0], ['Noise twice as loud as the song', -3], ['Next to a drill', -9]];
const rupees = (paise) => '₹' + (paise / 100).toLocaleString('en-IN');
const view = new ScoreView($('score'));
let audio = null, turn = 0, meena = 200000, ravi = 34000, counter = 0;

const blank = () => KINDS.map((kind) => ({ chords: chords(kind) }));
const say = (who, text, mood = '') => { $(who).textContent = text; $(who).className = `says ${mood}`; };
const purses = () => { $('meena').textContent = rupees(meena); $('ravi').textContent = rupees(ravi); };

function withNoise(song, db) {
  const out = new Float32Array(song.length + RATE * 0.5), start = Math.round(RATE * 0.12);
  const power = song.reduce((s, x) => s + x * x, 0) / song.length;
  const size = Math.sqrt((power / 10 ** (db / 10)) * (RATE / 2 / 6300)); // noise is spread over every pitch; count only ours
  for (let i = 0; i < out.length; i++) {
    const hiss = size * Math.sqrt(-2 * Math.log(1 - Math.random())) * Math.cos(2 * Math.PI * Math.random());
    out[i] = (song[i - start] || 0) + hiss;
  }
  return { sound: out, start };
}

// Plays one song through the noise and resolves with what the other phone understood.
function carry(songs, kind, payload, db, mine) {
  return new Promise((resolve) => {
    const notes = score(kind, payload), { sound, start } = withNoise(sing(kind, payload, RATE), db);
    const view_ = songs[KINDS.indexOf(kind)]; Object.assign(view_, { notes, heard: [], live: true });
    let understood = null, fed = 0;
    const ear = new Listener(RATE, { onMessage: (m) => { if (m.kind === kind && m.payload) understood = m; } });
    const peak = sound.reduce((m, x) => Math.max(m, Math.abs(x)), 0), buffer = audio.createBuffer(1, sound.length, RATE);
    buffer.copyToChannel(sound.map((x) => (x / peak) * 0.5), 0);
    const source = audio.createBufferSource(); source.buffer = buffer; source.connect(audio.destination);
    const began = audio.currentTime + 0.03; source.start(began);
    const tick = () => {
      if (mine !== turn) { source.stop(); return resolve(null); }
      const now = Math.max(0, Math.min(sound.length, Math.round((audio.currentTime - began) * RATE)));
      if (now > fed) { ear.push(sound.subarray(fed, now)); fed = now; }
      while (view_.heard.length < notes.length && fed >= start + chordStart(view_.heard.length + 1) * RATE) {
        view_.heard.push(ear.chord(start, view_.heard.length).map((e) => e.indexOf(Math.max(...e))));
      }
      if (fed >= sound.length) { view_.live = false; view.draw(); return resolve(understood); }
      view.draw();
      setTimeout(tick, 25);
    };
    tick();
  });
}

const repaired = (m) => (m.repaired ? ` ${m.repaired} damaged byte${m.repaired === 1 ? '' : 's'} repaired.` : '');
async function perform() {
  const mine = ++turn, amount = Number($('amount').value) * 100, songs = blank();
  const [, db] = ROOMS[$('noise').value];
  audio = audio || new AudioContext();
  await audio.resume();
  $('play').textContent = 'Stop'; view.show(songs);
  if (meena < amount) { meena = 200000; ravi = 34000; }
  purses();
  try {
    const customer = await makeWallet(), stall = await makeWallet(), nonce = newNonce();
    say('meena-says', 'Listening…'); say('ravi-says', 'Singing: this is who I am.'); purses();
    const invite = await carry(songs, INVITE, invitation(stall, nonce), db, mine);
    if (mine !== turn) return;
    if (!invite) return lost('meena-says', 'Too noisy. Meena’s phone could not make out the invitation, so it sent nothing.');
    const to = await readInvitation(invite.payload), payment = await signPayment(customer, to, amount, ++counter);
    say('meena-says', `Heard the stall. Signing and singing ${rupees(amount)}.`); say('ravi-says', 'Listening…');
    const heard = await carry(songs, PAYMENT, payment, db, mine);
    if (mine !== turn) return;
    if (!heard) { say('meena-says', 'No receipt. In the app, the phone would sing the same payment again.'); return lost('ravi-says', 'Too noisy. A broken payment is never accepted.'); }
    const read = await readPayment(heard.payload, stall, [nonce]);
    if (!read.genuine || !read.forMe) return lost('ravi-says', 'The signature does not match.');
    meena -= read.amount; ravi += read.amount; purses(); // both at once, so stopping now can never lose money
    say('ravi-says', `${rupees(read.amount)} received. Signature is genuine.${repaired(heard)}`, 'good');
    const receipt = await carry(songs, RECEIPT, await signReceipt(stall, heard.payload), db, mine);
    if (mine !== turn) return;
    if (receipt && await checkReceipt(payment, receipt.payload, to.key)) say('meena-says', 'Paid. The stall sang back a signed receipt.', 'good');
    else say('meena-says', 'Paid, but the receipt was lost in the noise. In the app, the phone would sing again and it would count once.', 'bad');
  } catch (e) {
    lost('ravi-says', /Ed25519|algorithm|Unrecognized/i.test(String(e)) ? 'This browser cannot make the signatures. Please update it.' : `Something went wrong: ${e.message}`);
  } finally { if (mine === turn) $('play').textContent = 'Play it again'; }
}
const lost = (who, text) => say(who, text, 'bad');

$('play').addEventListener('click', () => {
  if ($('play').textContent === 'Stop') { turn++; $('play').textContent = 'Play it again'; say('meena-says', ''); say('ravi-says', ''); purses(); } else perform();
});
$('hear').addEventListener('click', () => { $('stage').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }); if ($('play').textContent !== 'Stop') perform(); });
const room = () => { $('room').textContent = ROOMS[$('noise').value][0]; };
$('noise').addEventListener('input', room);
room(); purses();
// Before anyone presses play, show what a payment looks like, with made-up bytes.
view.show(KINDS.map((kind, i) => ({ chords: chords(kind), notes: score(kind, crypto.getRandomValues(new Uint8Array([36, 116, 64][i]))) })));
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js');
