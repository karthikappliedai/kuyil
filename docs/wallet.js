// Who pays whom, and the proof. The same rules as kuyil/wallet.py.
const text = (s) => new TextEncoder().encode(s);
const PAYING = text('kuyil-payment-1'), RECEIVING = text('kuyil-receipt-1'); // a signature for one purpose can never pass for another
const ALGORITHM = { name: 'Ed25519' };

export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
export const fromHex = (digits) => Uint8Array.from(digits.match(/../g) || [], (pair) => parseInt(pair, 16));
export const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const join = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};
const number = (n) => Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n);
const sha = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const addressOf = async (publicKey) => (await sha(publicKey)).slice(0, 8);
async function signedBy(publicKey, signature, message) {
  try {
    const key = await crypto.subtle.importKey('raw', publicKey, ALGORITHM, false, ['verify']);
    return await crypto.subtle.verify(ALGORITHM, key, signature, message);
  } catch { return false; } // not a valid key
}

// The private key is made so that it cannot be read out again, not even by this page.
export const newKeys = () => crypto.subtle.generateKey(ALGORITHM, false, ['sign', 'verify']);
export async function makeWallet(saved) {
  const keys = saved || await newKeys();
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', keys.publicKey));
  return { keys, publicKey, address: await addressOf(publicKey) };
}

export const invitation = (wallet, nonce) => join(wallet.publicKey, nonce);
export const newNonce = () => crypto.getRandomValues(new Uint8Array(4));
export async function readInvitation(raw) {
  const key = raw.slice(0, 32);
  return { key, payee: await addressOf(key), nonce: raw.slice(32, 36) };
}

export async function signPayment(wallet, { payee, nonce }, amount, counter) {
  const body = join(wallet.publicKey, payee, nonce, number(amount), number(counter));
  return join(body, new Uint8Array(await crypto.subtle.sign(ALGORITHM, wallet.keys.privateKey, join(PAYING, body))));
}
export const paymentId = sha;

// Reads a payment and says whether it is genuine and made out to this wallet and one of its invitations.
export async function readPayment(raw, wallet, nonces) {
  const view = new DataView(raw.buffer, raw.byteOffset), key = raw.slice(0, 32), amount = view.getUint32(44);
  const genuine = amount > 0 && await signedBy(key, raw.slice(52), join(PAYING, raw.slice(0, 52)));
  const forMe = same(raw.slice(32, 40), wallet.address) && nonces.some((nonce) => same(nonce, raw.slice(40, 44)));
  return { payer: await addressOf(key), amount, counter: view.getUint32(48), genuine, forMe, id: await sha(raw) };
}

// Only the one who was paid can make the receipt, so hearing one proves that the payment arrived.
export const signReceipt = async (wallet, payment) => new Uint8Array(await crypto.subtle.sign(ALGORITHM, wallet.keys.privateKey, join(RECEIVING, payment)));
export const checkReceipt = async (payment, receipt, payeeKey) => same(await addressOf(payeeKey), payment.slice(32, 40)) && signedBy(payeeKey, receipt, join(RECEIVING, payment));

// Friendly names, so people can check they are paying the right phone. Made from the address.
const COLOURS = 'Amber Blue Bronze Copper Coral Crimson Golden Green Grey Indigo Ivory Jade Olive Orange Pink Plum Purple Red Rose Ruby Rust Saffron Sand Scarlet Silver Sky Snow Teal Violet White Wine Yellow'.split(' ');
const BIRDS = 'Babbler Barbet Bulbul Bustard Crane Crow Cuckoo Dove Duck Eagle Egret Falcon Flamingo Hawk Heron Hoopoe Hornbill Ibis Kestrel Kingfisher Kite Lark Mynah Oriole Owl Parakeet Peacock Pelican Quail Robin Stork Swift'.split(' ');
export const nameOf = (address) => `${COLOURS[address[0] % 32]} ${BIRDS[address[1] % 32]} ${address[2] % 90 + 10}`;
