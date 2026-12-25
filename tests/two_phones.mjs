// Real browsers pay each other. Whatever one plays through its speaker arrives at the other one's microphone.
// Usage: node tests/two_phones.mjs <address> [scenario number ...]      CHROME=/path/to/chrome SHOTS=folder WORKERS=3
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { Listener, sing, PAYMENT, RECEIPT } from '../docs/modem.js';
import { makeWallet, signReceipt } from '../docs/wallet.js';

const [, , site, ...wanted] = process.argv, shots = process.env.SHOTS;
const PLACES = { darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' };
const CHROME = process.env.CHROME || PLACES[process.platform] || '/usr/bin/google-chrome';
if (shots) mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
const toText = (floats) => Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength).toString('base64');
const toFloats = (text) => { const b = Buffer.from(text, 'base64'); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
const launch = () => puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-sandbox', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] });

async function phone(name, air, { browser = null, address = `${site}/phone.html` } = {}) {
  browser = browser || await launch();
  const page = await browser.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => d.accept());
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await page.exposeFunction('__sung', (sound, rate) => air(name, sound, rate));
  await page.evaluateOnNewDocument(() => {
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (!this.fromTheAir) {
        const bytes = new Uint8Array(this.buffer.getChannelData(0).slice().buffer);
        let text = '';
        for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
        window.__sung(btoa(text), this.buffer.sampleRate);
      }
      return start.apply(this, args);
    };
    const verify = crypto.subtle.verify.bind(crypto.subtle);
    window.__verified = []; // what each signature check said
    crypto.subtle.verify = async (...args) => { const genuine = await verify(...args); window.__verified.push(genuine); return genuine; };
    navigator.mediaDevices.getUserMedia = async () => {
      if (window.__deny) throw new DOMException('no', 'NotAllowedError');
      const room = new AudioContext(), microphone = room.createMediaStreamDestination(), hiss = room.createBuffer(1, room.sampleRate, room.sampleRate);
      hiss.getChannelData(0).forEach((_, i, all) => { all[i] = (Math.random() - 0.5) * 0.02; });
      const noise = room.createBufferSource();
      noise.fromTheAir = true; noise.buffer = hiss; noise.loop = true; noise.connect(microphone); noise.start();
      window.__hear = (text, rate) => {
        const bytes = Uint8Array.from(atob(text), (c) => c.charCodeAt(0)), buffer = room.createBuffer(1, bytes.length / 4, rate), source = room.createBufferSource(), quiet = room.createGain();
        buffer.copyToChannel(new Float32Array(bytes.buffer), 0);
        quiet.gain.value = 0.1; source.fromTheAir = true; source.buffer = buffer;
        source.connect(quiet).connect(microphone); source.start();
      };
      window.__microphone = microphone.stream;
      return microphone.stream;
    };
  });
  await page.goto(address);
  await page.waitForFunction(() => document.getElementById('name').textContent !== '…');
  const text = (id) => page.$eval(`#${id}`, (e) => (e.checkVisibility() ? e.textContent.trim() : ''));
  return {
    name, page, browser, errors, text,
    tap: (id) => page.$eval(`#${id}`, (e) => e.click()),
    until: async (id, pattern, ms = 25000) => {
      try { await page.waitForFunction((i, p) => { const e = document.getElementById(i); return e.checkVisibility() && new RegExp(p).test(e.textContent); }, { timeout: ms, polling: 100 }, id, pattern); }
      catch { throw new Error(`${name}: waited for ${id} to say "${pattern}", but it says "${await text(id)}"`); }
    },
    hear: (sound, rate) => page.evaluate((s, r) => window.__hear?.(s, r), sound, rate).catch(() => {}),
    book: () => page.evaluate(() => new Promise((done) => {
      const open = indexedDB.open('kuyil-wallet');
      open.onsuccess = () => { const get = open.result.transaction('wallet').objectStore('wallet').get('book'); get.onsuccess = () => { open.result.close(); done(get.result); }; };
    })),
    shot: async (n) => { if (shots) await page.screenshot({ path: `${shots}/${n}.png` }); },
  };
}

// `lose(from, songNumber)` says which songs never arrive. Songs are counted per side, from 1.
async function pair(lose = () => false, payerTabs = 1) {
  const sung = { payer: [], stall: [] }, rates = {}, two = { sung, rates, tabs: [] };
  const air = (from, sound, rate) => {
    sung[from].push(sound); rates[from] = rate;
    if (lose(from, sung[from].length)) return;
    for (const other of from === 'payer' ? [two.stall] : two.tabs) other?.hear(sound, rate);
  };
  const browser = await launch();
  for (let i = 0; i < payerTabs; i++) two.tabs.push(await phone('payer', air, { browser }));
  two.payer = two.tabs[0];
  two.stall = await phone('stall', air);
  two.all = [...two.tabs, two.stall];
  return two;
}
async function ask(payer, amount) {
  await payer.tap('to-pay');
  await payer.page.$eval('#amount', (e, a) => { e.value = a; }, String(amount));
  await payer.page.$eval('#ask', (e) => e.requestSubmit());
  await payer.until('title', 'Listening');
}
async function pay({ payer, stall }, amount, from = payer) {
  await ask(from, amount);
  await stall.tap('to-earn');
  await from.until('title', '^Pay ₹');
  assert.ok((await from.text('title')).endsWith(`to ${await stall.text('name')}?`), 'the payer sees the name of the stall');
  await from.shot('phone-2-confirm');
  await from.tap('act');
}
const numbers = (book) => book.history.filter((h) => !h.got).map((h) => parseInt(h.raw.slice(96, 104), 16));

const scenarios = {
  async 'a payment goes through, survives a restart and settles'() {
    const two = await pair(), { payer, stall } = two;
    await payer.shot('phone-1-home');
    await pay(two, 500);
    await payer.until('title', 'Singing ₹500'); await sleep(1500);
    await stall.shot('phone-3-hearing');
    await Promise.all([stall.until('title', '₹500 received'), payer.until('title', '^Paid$')]);
    await Promise.all([payer.shot('phone-4-paid'), stall.shot('phone-5-received')]);
    assert.equal(await payer.text('balance'), '₹1,500');
    assert.equal(await stall.text('balance'), '₹2,500');
    assert.ok(await payer.page.evaluate(() => window.__microphone.getTracks().every((t) => t.readyState === 'ended')), 'the microphone is given back');
    await stall.tap('stop'); await stall.tap('to-earn'); // the next customer; someone plays a recording of the old payment
    await stall.until('title', 'Listening for a payment');
    await stall.hear(two.sung.payer[0], two.rates.payer);
    await stall.until('title', '^No new money$');
    assert.equal(await stall.text('balance'), '₹2,500');
    await stall.tap('stop');
    const name = await payer.text('name');
    await payer.page.reload();
    await payer.until('balance', '₹1,500');
    assert.equal(await payer.text('name'), name, 'the key survives a restart');
    for (const one of [payer, stall]) { await one.until('settle', 'Settle'); await one.tap('settle'); await one.until('settle-says', '^1 settled\\.$'); }
    await payer.until('history', 'Paid and settled');
    await stall.until('history', 'Received and settled');
    await stall.tap('settle');
    await stall.until('settle-says', 'Nothing new');
    return two.all;
  },
  async 'a lost payment is sung again, and is the very same payment'() {
    const two = await pair((from, n) => from === 'payer' && n === 1), { payer, stall, sung } = two;
    await pay(two, 20);
    await Promise.all([stall.until('title', '₹20 received', 40000), payer.until('title', '^Paid$', 40000)]);
    assert.ok(sung.payer.length >= 2);
    assert.ok(sung.payer.every((s) => s === sung.payer[0]), 'every repeat is identical');
    assert.equal(await payer.text('balance'), '₹1,980');
    return two.all;
  },
  async 'a lost receipt does not make the payment count twice'() {
    let received = false;
    const two = await pair((from) => from === 'stall' && received && !(received = false)), { payer, stall, sung } = two;
    await pay(two, 100);
    received = true; // the next song from the stall is lost
    await Promise.all([stall.until('title', '₹100 received', 40000), payer.until('title', '^Paid$', 40000)]);
    assert.ok(sung.payer.length >= 2, 'the payer had to repeat');
    assert.equal(await stall.text('balance'), '₹2,100');
    assert.equal((await stall.book()).history.length, 1);
    return two.all;
  },
  async 'a payment that nobody answers is reported honestly, and can be sung again later'() {
    let deaf = true;
    const two = await pair((from, n) => deaf && (from === 'payer' || n > 1)), { payer, stall } = two;
    await pay(two, 100);
    await payer.until('title', 'No receipt heard', 58000);
    await payer.shot('phone-6-no-receipt');
    assert.equal(await payer.text('balance'), '₹1,900');
    assert.equal(await stall.text('balance'), '₹2,000');
    await payer.tap('stop');
    await payer.until('settle', 'Settle'); await payer.tap('settle');
    await payer.until('settle-says', 'Nothing new'); // nobody confirmed it, so the payer does not hand it in
    deaf = false;
    await payer.page.$eval('#history button', (e) => e.click());
    await Promise.all([stall.until('title', '₹100 received', 30000), payer.until('title', '^Paid$', 30000)]);
    assert.deepEqual([await payer.text('balance'), await stall.text('balance')], ['₹1,900', '₹2,100']);
    assert.equal((await payer.book()).history.length, 1);
    return two.all;
  },
  async 'wrong amounts and a refused microphone are explained'() {
    const two = await pair(), { payer } = two;
    await payer.tap('to-pay');
    await payer.shot('phone-7-amount');
    for (const [typed, answer] of [['', 'whole number'], ['0', 'whole number'], ['2001', 'This phone has ₹2,000']]) {
      await payer.page.$eval('#amount', (e, a) => { e.value = a; e.form.noValidate = true; e.form.requestSubmit(); }, typed);
      await payer.until('ask-problem', answer);
    }
    await payer.page.evaluate(() => { window.__deny = true; document.getElementById('amount').value = '5'; document.getElementById('ask').requestSubmit(); });
    await payer.until('title', 'needs the microphone');
    await payer.shot('phone-8-denied');
    return two.all;
  },
  async 'a payment stopped halfway is offered again, even after the stall starts over'() {
    const two = await pair((from, n) => from === 'payer' && n === 1), { payer, stall, sung } = two;
    await pay(two, 100);
    await payer.until('title', 'Singing ₹100');
    await payer.tap('stop'); // the customer gives up, and the stall heard nothing
    await stall.tap('stop'); await stall.tap('to-earn'); // a new invitation, with a new random number
    await ask(payer, 100);
    await payer.until('title', '^You already sang ₹100 to');
    await payer.shot('phone-9-already-sang');
    await payer.tap('act');
    await Promise.all([stall.until('title', '₹100 received'), payer.until('title', '^Paid$')]);
    assert.deepEqual([await payer.text('balance'), await stall.text('balance')], ['₹1,900', '₹2,100']);
    assert.equal(sung.payer[0], sung.payer[1], 'the same payment, not a second one');
    assert.deepEqual(numbers(await payer.book()), [1]);
    return two.all;
  },
  async 'two open tabs never use one payment number'() {
    const two = await pair(() => false, 2), { tabs: [first, second], stall } = two;
    assert.equal(await first.text('name'), await second.text('name'), 'both tabs are the same wallet');
    await first.page.bringToFront();
    await pay(two, 100, first);
    await Promise.all([stall.until('title', '₹100 received'), first.until('title', '^Paid$')]);
    await stall.tap('stop');
    await second.page.bringToFront(); // this tab was opened before the first payment
    await pay(two, 200, second);
    await Promise.all([stall.until('title', '₹200 received'), second.until('title', '^Paid$')]);
    await Promise.all([first.until('balance', '₹1,700'), second.until('balance', '₹1,700')]);
    assert.deepEqual(numbers(await first.book()), [2, 1]);
    assert.equal(await stall.text('balance'), '₹2,300');
    return two.all;
  },
  async 'a receipt that the stall did not sign is not believed'() {
    const two = await pair((from, n) => from === 'payer' || n > 1), { payer, sung, rates } = two;
    await pay(two, 500);
    await payer.until('title', 'Waiting for the receipt');
    // Someone in the room recorded the payment, and answers it with a receipt signed by their own key.
    let payment = null;
    new Listener(rates.payer, { onMessage: (m) => { if (m.kind === PAYMENT) payment = m.payload; } }).push(new Float32Array([...toFloats(sung.payer[0]), ...new Float32Array(rates.payer)]));
    assert.ok(payment, 'the listener could read the payment');
    const checked = await payer.page.evaluate(() => window.__verified.length);
    await payer.hear(toText(sing(RECEIPT, await signReceipt(await makeWallet(), payment), 48000)), 48000);
    await payer.page.waitForFunction((n) => window.__verified.length > n, { timeout: 8000 }, checked);
    assert.equal(await payer.page.evaluate(() => window.__verified.at(-1)), false);
    await sleep(300);
    assert.notEqual(await payer.text('title'), 'Paid');
    assert.equal((await payer.book()).history[0].receipt, false);
    return two.all;
  },
  async 'the app opens with the server gone, from a folder like the one GitHub Pages uses'() {
    const docs = fileURLToPath(new URL('../docs/', import.meta.url));
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
    const server = createServer((request, answer) => {
      const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname), file = path.slice(7) || 'index.html';
      try {
        if (!path.startsWith('/kuyil/') || file.includes('..')) throw new Error('not here');
        const body = readFileSync(join(docs, file));
        answer.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' }).end(body);
      } catch { answer.writeHead(404).end(); }
    }).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${server.address().port}/kuyil`;
    const one = await phone('payer', () => {}, { address: `${base}/phone.html` }), name = await one.text('name');
    await one.page.evaluate(() => navigator.serviceWorker.ready.then(() => 0));
    server.close(); server.closeAllConnections();
    await once(server, 'close');
    await one.page.reload();
    await one.until('balance', '₹2,000');
    assert.equal(await one.text('name'), name);
    assert.equal(await one.text('settle'), '', 'no server, so nothing offers to settle');
    for (const address of [`${base}/`, `${base}/index.html`]) {
      await one.page.goto(address);
      assert.match(await one.page.$eval('h1', (e) => e.textContent), /Turn off the internet/);
      assert.ok(await one.page.evaluate(() => document.fonts.ready.then(() => document.fonts.check('700 20px Arima'))), 'the fonts came from the phone');
    }
    return [one];
  },
};

const chosen = Object.entries(scenarios).filter(([name], i) => !wanted.length || wanted.includes(String(i + 1)) || wanted.includes(name));
const results = [], waiting = [...chosen];
async function worker() {
  for (let next = waiting.shift(); next; next = waiting.shift()) {
    const [name, run] = next, began = Date.now();
    try {
      const phones = await run();
      await Promise.all([...new Set(phones.map((p) => p.browser))].map((b) => b.close()));
      assert.deepEqual(phones.flatMap((p) => p.errors), []);
      results.push(true);
      console.log(`ok    ${name} (${((Date.now() - began) / 1000).toFixed(0)} s)`);
    } catch (e) { results.push(false); console.log(`FAIL  ${name}\n      ${e.message}`); }
  }
}
// A few pairs of browsers at a time: more would starve the sound of computing time.
await Promise.all(Array.from({ length: Number(process.env.WORKERS) || 3 }, worker));
process.exit(results.every(Boolean) ? 0 : 1);
