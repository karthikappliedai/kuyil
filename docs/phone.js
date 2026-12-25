import { Air } from './air.js';
import { INVITE, PAYMENT, RECEIPT, chordStart, duration, score } from './modem.js';
import { checkReceipt, fromHex, hex, invitation, makeWallet, nameOf, newKeys, newNonce, paymentId, readInvitation, readPayment, same, signPayment, signReceipt } from './wallet.js';
import * as store from './store.js';
import { ScoreView } from './score.js';

const $ = (id) => document.getElementById(id);
const rupees = (paise) => '₹' + (paise / 100).toLocaleString('en-IN');
const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });
const view = new ScoreView($('score'));
let wallet, book = store.fresh(), air, run = 0, on = {}, starting = null;

/* Money. Every change is safely stored before anything is sung, and no other tab can change it in between. */
async function load() {
  const kept = await store.open(newKeys);
  wallet = await makeWallet(kept.keys); book = kept.book;
  $('unsaved').hidden = kept.saved;
  show();
}
async function change(edit) { book = await store.change(edit); show(); return book; }
const refresh = async () => { if (wallet) { book = await store.read(); show(); } };
store.watch((what) => (what === 'wiped' ? location.reload() : refresh())); // another tab did something
addEventListener('pageshow', (e) => { if (e.persisted) refresh(); });

const unsure = (h) => !h.got && !h.receipt && !h.seen; // sung, but nobody confirmed it
function describe(h) {
  if (h.got) return h.settled ? 'Received and settled' : h.waiting ? 'Received. Waiting for the payer’s money' : 'Received, signature genuine';
  if (h.receipt) return h.settled ? 'Paid and settled' : 'Paid, signed receipt heard';
  return h.seen ? 'Paid. The other phone handed it in' : 'No receipt heard';
}
function show() {
  $('name').textContent = nameOf(wallet.address);
  $('balance').textContent = rupees(book.balance);
  $('history').replaceChildren(...book.history.slice(0, 8).map((h) => {
    const li = document.createElement('li'), who = document.createElement('span'), much = document.createElement('b'), note = document.createElement('small');
    who.textContent = h.got ? `From ${h.name}` : `To ${h.name}`;
    note.textContent = describe(h);
    much.textContent = (h.got ? '+' : '−') + rupees(h.amount);
    who.append(note); li.append(who);
    if (unsure(h)) {
      const again = document.createElement('button');
      again.type = 'button'; again.textContent = 'Sing it again';
      again.setAttribute('aria-label', `Sing the ${rupees(h.amount)} to ${h.name} again`);
      again.addEventListener('click', () => resing(h.id));
      li.append(again);
    }
    li.append(much);
    return li;
  }));
}

/* Screens */
function card(title, text, { mood = '', act = null, alt = null, stop = 'Stop' } = {}) {
  $('home').hidden = true; $('ask').hidden = true; $('card').hidden = false; $('tips').hidden = true;
  $('card').className = `card ${mood}`;
  $('title').textContent = title; $('text').textContent = text; $('stop').textContent = stop;
  for (const [id, button] of [['act', act], ['alt', alt]]) {
    $(id).hidden = !button;
    if (button) { $(id).textContent = button.label; $(id).onclick = button.go; }
  }
  if (act) $('act').focus({ preventScroll: true });
  else if (!$('card').contains(document.activeElement)) $('stop').focus({ preventScroll: true }); // keep the keyboard's place
}
// The conversation is over: stop listening, and give back the microphone and the screen lock.
function rest() { on.stop?.(); air?.close(); air = null; }
function home() {
  run++; rest();
  $('score').hidden = true; $('home').hidden = false; $('ask').hidden = true; $('card').hidden = true; $('tips').hidden = book.history.length > 0;
  $('to-pay').focus({ preventScroll: true });
}
for (const b of document.querySelectorAll('[data-home]')) b.addEventListener('click', home);
const notSaved = () => { card('Not saved', 'This phone could not store the payment, so nothing was sung and no money has moved.', { mood: 'failed', stop: 'Back' }); rest(); };

/* Sound. Notes appear on the card as this phone hears or sings them. */
const chordsIn = (kind) => Math.round((duration(kind) - chordStart(0)) / (chordStart(1) - chordStart(0)));
let incoming = null;
function onStart({ kind, at }) { incoming = { at, song: { chords: chordsIn(kind), heard: [], live: true } }; $('score').hidden = false; view.show([incoming.song]); on.start?.(kind); }
function onSound(ear) {
  if (!incoming) return;
  const { at, song } = incoming;
  while (song.heard.length < song.chords && ear.end >= at + chordStart(song.heard.length + 1) * ear.rate) song.heard.push(ear.chord(at, song.heard.length).map((e) => e.indexOf(Math.max(...e))));
  if (song.heard.length === song.chords) { song.live = false; incoming = null; }
  view.draw();
}
async function sing(kind, payload) {
  const notes = score(kind, payload), song = { chords: notes.length, notes, heard: [], live: true }, began = performance.now();
  $('score').hidden = false; view.show([song]);
  const light = setInterval(() => {
    while (song.heard.length < notes.length && performance.now() - began >= chordStart(song.heard.length) * 1000) song.heard.push(notes[song.heard.length]);
    view.draw();
  }, 40);
  try { await air?.sing(kind, payload); } finally { clearInterval(light); }
}
// Starts a new conversation and ends the one before. Gives back its number, or 0 if it could not start.
async function begin() {
  const mine = ++run;
  on.stop?.();
  card('Starting…', '');
  air = air || new Air({ onMessage: (m) => on.message?.(m), onStart, onSound });
  const ear = air;
  try { await ear.open(); } catch (e) {
    if (ear === air) {
      const denied = e.name === 'NotAllowedError';
      card(denied ? 'Kuyil needs the microphone' : 'The microphone did not start', denied ? 'It listens for the other phone, and nothing is recorded or sent anywhere. Allow the microphone for this page, then try again.' : e.message, { mood: 'failed', stop: 'Back' });
      air = null;
    }
    return 0;
  }
  if (ear !== air) { ear.close(); return 0; } // cancelled while the permission question was open
  if (mine !== run) return 0;
  incoming = null; view.show([]); $('score').hidden = true;
  return mine;
}
// Resolves with the next message of one of these kinds, or null when time runs out. Never gives up mid-song.
function hear(kinds, ms) {
  return new Promise((done) => {
    let timer = setTimeout(() => finish(null), ms);
    const mine = {
      start: (kind) => { clearTimeout(timer); timer = setTimeout(() => finish(null), duration(kind) * 1000 + 800); },
      message: (m) => { if (kinds.includes(m.kind)) finish(m); },
      stop: () => finish(null),
    };
    const finish = (m) => { clearTimeout(timer); if (on === mine) on = {}; done(m); };
    on = mine;
  });
}

/* Getting paid */
$('to-earn').addEventListener('click', async () => {
  const mine = await begin();
  if (!mine) return;
  const nonce = newNonce();
  // Remember the invitation, so a payment for it is still welcome if it arrives late.
  try { await change((b) => { b.nonces = [hex(nonce), ...b.nonces].slice(0, 20); }); } catch { return notSaved(); }
  if (mine !== run) return;
  let got = 0, note = 'Hold the other phone close and tap Pay on it.';
  const fresh = new Set(); // payments that brought new money during this invitation
  for (let round = 0; round < 25; round++) {
    if (!got) {
      card('Singing “pay me”', note);
      await sing(INVITE, invitation(wallet, nonce));
      if (mine !== run) return;
      card('Listening for a payment', note);
    }
    const m = await hear([PAYMENT], got ? 12000 : 4500);
    if (mine !== run) return;
    if (!m) { if (got) break; continue; }
    if (!m.payload) { note = 'I heard a payment, but it was too damaged to read. Hold the phones closer.'; continue; }
    const p = await readPayment(m.payload, wallet, book.nonces.map(fromHex));
    if (mine !== run) return;
    if (!p.genuine || !p.forMe) { note = 'I heard a payment, but it was made out to someone else.'; continue; }
    const id = hex(p.id);
    let entry = null;
    try {
      await change((b) => {
        entry = b.history.find((h) => h.got && h.id === id); // the same payment sung twice counts once
        if (entry) return;
        entry = { id, got: true, name: nameOf(p.payer), amount: p.amount, raw: hex(m.payload) };
        b.balance += p.amount; b.history.unshift(entry); fresh.add(id);
      });
    } catch { return notSaved(); }
    if (mine !== run) return;
    if (fresh.has(id)) {
      got++;
      card(`${rupees(entry.amount)} received`, `From ${entry.name}. The signature is genuine.`, { mood: 'done', stop: 'Done' });
    } else if (!got) {
      // An old payment, sung or played again. Answer it, so an honest payer gets the receipt, but make clear it is no new money.
      note = `I heard the ${rupees(entry.amount)} from ${entry.name} again. That was received earlier, so it is no new money.`;
      card('No new money', note, { mood: 'failed' });
    }
    const receipt = await signReceipt(wallet, m.payload);
    await pause(250);
    if (mine !== run) return;
    await sing(RECEIPT, receipt);
    if (mine !== run) return;
  }
  if (!got) card('Nobody paid yet', 'I sang for a while and heard no payment.', { act: { label: 'Try again', go: () => $('to-earn').click() }, stop: 'Back' });
  rest();
});

/* Paying */
$('to-pay').addEventListener('click', () => { $('home').hidden = true; $('ask').hidden = false; $('ask-problem').hidden = true; $('amount').focus(); $('amount').select(); });
for (const b of document.querySelectorAll('[data-r]')) b.addEventListener('click', () => { $('amount').value = b.dataset.r; });
$('ask').addEventListener('submit', async (e) => {
  e.preventDefault();
  const typed = $('amount').value.trim(), amount = /^\d{1,4}$/.test(typed) ? Number(typed) * 100 : 0;
  const problem = !amount ? 'Type a whole number of rupees.' : amount > book.balance ? `This phone has ${rupees(book.balance)}.` : '';
  $('ask-problem').textContent = problem; $('ask-problem').hidden = !problem;
  if (problem) return;
  const mine = await begin();
  if (!mine) return;
  card('Listening for the other phone', 'Tap Get paid on it, and hold the phones close.');
  let m = null;
  for (let i = 0; i < 12 && !m?.payload; i++) { m = await hear([INVITE], 5000); if (mine !== run) return; }
  if (!m?.payload) { card('I heard nobody', 'Turn up the volume on the other phone and tap Get paid.', { act: { label: 'Listen again', go: () => $('ask').requestSubmit() }, stop: 'Back' }); return rest(); }
  const to = await readInvitation(m.payload), name = nameOf(to.payee);
  if (mine !== run) return;
  const ask = () => card(`Pay ${rupees(amount)} to ${name}?`, 'Check that the other phone shows the same name.', { act: { label: `Pay ${rupees(amount)}`, go: () => send(mine, to, name, amount) }, stop: 'Cancel' });
  const open = book.history.find((h) => unsure(h) && h.to === hex(to.payee));
  if (!open) return ask();
  // Paying again here could pay twice for one thing, so offer the safe way first.
  card(`You already sang ${rupees(open.amount)} to ${name}`, 'No receipt came back that time. If it was for the same thing, sing that payment again: it can only count once.', {
    act: { label: `Sing the ${rupees(open.amount)} again`, go: () => deliver(mine, open) }, alt: { label: `Pay ${rupees(amount)} more`, go: ask }, stop: 'Cancel',
  });
});
async function send(mine, to, name, amount) {
  if (starting === mine || mine !== run) return; // a second tap must not pay twice
  starting = mine;
  let entry;
  try {
    // Take the next payment number first. It is never given out again, whatever happens after this line.
    const { counter } = await change((b) => { b.counter += 1; });
    const raw = await signPayment(wallet, to, amount, counter);
    entry = { id: hex(await paymentId(raw)), got: false, name, to: hex(to.payee), key: hex(to.key), amount, receipt: false, raw: hex(raw) };
    await change((b) => {
      if (b.balance < amount) throw new Error('short'); // another tab spent it in the meantime
      b.balance -= amount; b.history.unshift(entry);
    });
  } catch (e) {
    if (e.message !== 'short') return notSaved();
    await refresh();
    card('Not paid', `This phone has ${rupees(book.balance)}.`, { mood: 'failed', stop: 'Back' });
    return rest();
  }
  await deliver(mine, entry);
}
async function resing(id) {
  const entry = book.history.find((h) => h.id === id && unsure(h));
  if (!entry) return;
  const mine = await begin();
  if (mine) await deliver(mine, entry);
}
// Sings a payment that is already stored, until its signed receipt comes back. Always the very same bytes.
async function deliver(mine, entry) {
  if (mine !== run) return;
  const raw = fromHex(entry.raw), key = fromHex(entry.key);
  for (let i = 0; i < 4; i++) {
    card(`Singing ${rupees(entry.amount)}`, i ? 'No receipt yet, so I am singing the same payment again. It counts once.' : `To ${entry.name}. Keep the phones close.`);
    await sing(PAYMENT, raw);
    if (mine !== run) return;
    card('Waiting for the receipt', `From ${entry.name}.`);
    for (let until = Date.now() + 7000; Date.now() < until;) {
      const m = await hear([RECEIPT, INVITE], until - Date.now());
      if (mine !== run) return;
      if (m?.kind === RECEIPT && m.payload && await checkReceipt(raw, m.payload, key)) {
        try { await change((b) => { const h = b.history.find((x) => x.id === entry.id && !x.got); if (h) h.receipt = true; }); } catch { /* it is paid all the same */ }
        if (mine !== run) return;
        card('Paid', `${entry.name} sang back a signed receipt for ${rupees(entry.amount)}.`, { mood: 'done', stop: 'Done' });
        return rest();
      }
      // The stall is inviting again, so the payment did not get through. Wait until it is listening, then repeat.
      if (m?.kind === INVITE && m.payload && same(m.payload.slice(0, 32), key)) { await pause(300 + 90 * i); break; }
    }
    if (mine !== run) return;
  }
  card('No receipt heard', `${entry.name} may or may not have the money. Look at the other phone. If it shows nothing, sing the same payment again.`, { mood: 'failed', act: { label: 'Sing it again', go: () => resing(entry.id) }, stop: 'Leave it' });
  rest();
}

/* Back online */
const network = () => { $('net').textContent = navigator.onLine ? 'Online' : 'No internet, and that is fine'; };
const findServer = () => fetch('api/health').then((r) => r.ok && r.json()).then((r) => { $('settle').hidden = !(r && r.ok); }).catch(() => { $('settle').hidden = true; });
addEventListener('online', () => { network(); findServer(); });
addEventListener('offline', network);
network(); findServer();
$('settle').addEventListener('click', async () => {
  $('settle').disabled = true;
  let said = 'The server did not answer. Try again.';
  try {
    // Hand in what we received, and what we paid if the stall confirmed it. A payment nobody confirmed is the stall's to hand in.
    const due = book.history.filter((h) => !h.settled && (h.got || h.receipt)).reverse(), results = [];
    for (let i = 0; i < due.length; i += 100) {
      const group = due.slice(i, i + 100), r = await fetch('api/settle', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ payments: group.map((h) => h.raw) }) });
      if (!r.ok) { said = 'The server refused the request.'; throw new Error(said); }
      const answers = (await r.json()).results;
      results.push(...answers);
      await change((b) => group.forEach((g, j) => {
        const h = b.history.find((x) => x.id === g.id && x.got === g.got);
        if (h) { h.settled = answers[j] === 'settled'; h.waiting = answers[j].startsWith('waiting'); }
      }));
    }
    for (const h of book.history.filter(unsure).slice(0, 20)) { // did the other phone hand in what we were unsure about?
      const r = await fetch(`api/payments/${h.id}`);
      if (r.ok) { const { state } = await r.json(); await change((b) => { const x = b.history.find((y) => y.id === h.id && !y.got); if (x) { x.seen = true; x.settled = state === 'settled'; } }); }
    }
    const count = (test) => results.filter(test).length, settled = count((s) => s === 'settled'), waiting = count((s) => s.startsWith('waiting')), refused = results.length - settled - waiting;
    said = !results.length ? 'Nothing new to settle.' : [settled && `${settled} settled`, waiting && `${waiting} waiting for the payer’s money`, refused && `${refused} refused`].filter(Boolean).join(', ') + '.';
  } catch { /* said already holds the reason */ }
  $('settle-says').textContent = said;
  $('settle').disabled = false;
});
$('reset').addEventListener('click', async () => {
  if (!confirm('Start over? This phone gets a new name, ₹2,000 of play money and an empty history.')) return;
  home();
  try { await store.wipe(); } catch { /* nothing was stored */ }
  location.reload();
});
if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js');
load().catch(() => { card('This browser is too old', 'It cannot make the signatures Kuyil needs. Please update it, or try another browser.', { mood: 'failed' }); $('stop').hidden = true; });
