// Helper for test_browser.py: the browser's code listens to Python, then sings and signs for Python to check.
import { readFileSync, writeFileSync } from 'node:fs';
import { Listener, sing, INVITE, PAYMENT, RECEIPT } from '../docs/modem.js';
import { checkReceipt, hex, invitation, makeWallet, paymentId, readInvitation, readPayment, signPayment, signReceipt } from '../docs/wallet.js';

const [, , input, output, rateText] = process.argv, rate = Number(rateText);
const floats = (path) => { const b = readFileSync(path); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)); };
const heard = [], sound = floats(input);
const ear = new Listener(rate, { onMessage: (m) => heard.push(m) });
for (let i = 0; i < sound.length; i += 1000) ear.push(sound.subarray(i, i + 1000));

const me = await makeWallet(), someone = await makeWallet(), nonce = Uint8Array.of(1, 2, 3, 4);
const find = (kind) => heard.find((m) => m.kind === kind && m.payload);
const stall = await readInvitation(find(INVITE).payload), paid = find(PAYMENT).payload, receipt = find(RECEIPT).payload;
const payment = await signPayment(me, stall, 12345, 7);
const paidToMe = await signPayment(someone, await readInvitation(invitation(me, nonce)), 700, 1);
const songs = [sing(INVITE, invitation(me, nonce), rate), sing(PAYMENT, payment, rate), sing(RECEIPT, await signReceipt(me, paidToMe), rate)];
const gap = new Float32Array(rate / 5), all = [gap, ...songs.flatMap((s) => [s, gap])];
writeFileSync(output, Buffer.concat(all.map((s) => Buffer.from(s.buffer))));
console.log(JSON.stringify({
  heard: heard.map((m) => [m.kind, m.payload && hex(m.payload)]),
  genuine: (await readPayment(paid, me, [nonce])).genuine,
  receiptGenuine: await checkReceipt(paid, receipt, stall.key),
  forgedReceiptGenuine: await checkReceipt(paid, await signReceipt(me, paid), stall.key) || await checkReceipt(paid, await signReceipt(me, paid), me.publicKey),
  address: hex(me.address), payment: hex(payment), id: hex(await paymentId(payment)), paidToMe: hex(paidToMe),
}));
