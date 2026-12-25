// Reed-Solomon error correction over GF(256). The same algorithm as kuyil/reed_solomon.py.
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
const div = (a, b) => (a ? EXP[LOG[a] + 255 - LOG[b]] : 0);

// Polynomials are arrays with the constant term first.
function polyMul(p, q) {
  const out = new Array(p.length + q.length - 1).fill(0);
  for (let i = 0; i < p.length; i++) for (let j = 0; j < q.length; j++) out[i + j] ^= mul(p[i], q[j]);
  return out;
}
function polyAt(p, x) {
  let out = 0;
  for (let i = p.length - 1; i >= 0; i--) out = mul(out, x) ^ p[i];
  return out;
}

export function rsEncode(data, parity) {
  let generator = [1];
  for (let i = 0; i < parity; i++) generator = polyMul(generator, [EXP[i], 1]);
  const rest = new Uint8Array(parity);
  for (const byte of data) {
    const lead = byte ^ rest[0];
    rest.copyWithin(0, 1);
    rest[parity - 1] = 0;
    for (let i = 0; i < parity; i++) rest[i] ^= mul(lead, generator[parity - 1 - i]);
  }
  const out = new Uint8Array(data.length + parity);
  out.set(data);
  out.set(rest, data.length);
  return out;
}

// Returns { data, repaired }, or null if there is too much damage.
export function rsDecode(received, parity, missing = []) {
  const n = received.length, word = Uint8Array.from(received);
  const check = () => {
    const back = Array.from(word).reverse();
    return Array.from({ length: parity }, (_, i) => polyAt(back, EXP[i]));
  };
  const syndromes = check();
  if (!syndromes.some(Boolean)) return { data: word.slice(0, n - parity), repaired: 0 };
  if (missing.length > parity) return null;

  let locator = [1];
  for (const place of missing) locator = polyMul(locator, [1, EXP[n - 1 - place]]);
  let previous = locator.slice(), length = missing.length;
  for (let k = missing.length; k < parity; k++) {
    previous.unshift(0);
    let delta = 0;
    for (let i = 0; i < locator.length && i <= k; i++) delta ^= mul(locator[i], syndromes[k - i]);
    if (!delta) continue;
    const updated = Array.from({ length: Math.max(locator.length, previous.length) }, (_, i) => (locator[i] || 0) ^ mul(delta, previous[i] || 0));
    if (2 * length <= k + missing.length) {
      previous = locator.map((c) => div(c, delta));
      length = k + 1 + missing.length - length;
    }
    locator = updated;
  }
  while (locator[locator.length - 1] === 0) locator.pop();
  const count = locator.length - 1;
  if (count !== length || 2 * (count - missing.length) + missing.length > parity) return null;

  const inverse = (p) => EXP[(255 - (n - 1 - p)) % 255], places = [];
  for (let p = 0; p < n; p++) if (polyAt(locator, inverse(p)) === 0) places.push(p);
  if (places.length !== count) return null;
  const evaluator = polyMul(syndromes, locator).slice(0, parity);
  const slope = locator.map((c, i) => (i % 2 ? c : 0)).slice(1);
  let repaired = 0;
  for (const p of places) {
    const change = mul(EXP[n - 1 - p], div(polyAt(evaluator, inverse(p)), polyAt(slope, inverse(p))));
    if (change) repaired++;
    word[p] ^= change;
  }
  return check().some(Boolean) ? null : { data: word.slice(0, n - parity), repaired };
}
