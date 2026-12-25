// What this phone remembers: its key, its money and its payments.
// They are kept in IndexedDB because a change there is safely on disk before we carry on, and because two open
// tabs have to take turns. So a crash or a second tab can never lead to two payments with the same number.
export const fresh = () => ({ balance: 200000, counter: 0, history: [], nonces: [] }); // ₹2,000 of play money
const news = 'BroadcastChannel' in globalThis ? new BroadcastChannel('kuyil') : null;
let db = null, memory = null; // memory is used when the browser refuses to store anything

const opened = () => new Promise((done, fail) => {
  const ask = indexedDB.open('kuyil-wallet', 1);
  ask.onupgradeneeded = () => ask.result.createObjectStore('wallet');
  ask.onsuccess = () => done(ask.result);
  ask.onerror = () => fail(ask.error);
});

// One step that happens completely or not at all. `work` is given the store, and a way to hand back a result.
function step(mode, work) {
  return new Promise((done, fail) => {
    const t = db.transaction('wallet', mode, { durability: 'strict' });
    let result, problem = null;
    t.oncomplete = () => done(result);
    t.onabort = () => fail(problem || t.error || new Error('not saved'));
    work(t.objectStore('wallet'), (r) => { result = r; }, (e) => { problem = e; t.abort(); });
  });
}
const get = (name) => step('readonly', (s, give) => { s.get(name).onsuccess = (e) => give(e.target.result); });

export async function open(newKeys) {
  try { db = await opened(); } catch { memory = { keys: await newKeys(), book: fresh() }; return { ...memory, saved: false }; }
  let keys = await get('keys');
  if (!keys) {
    const mine = await newKeys();
    // another tab may have made a key in the meantime: whoever stored one first wins
    keys = await step('readwrite', (s, give) => {
      s.get('keys').onsuccess = (e) => {
        if (e.target.result) return give(e.target.result);
        s.put(mine, 'keys'); s.put(fresh(), 'book'); give(mine);
      };
    });
  }
  return { keys, book: await read(), saved: true };
}

export const read = async () => (db ? (await get('book')) || fresh() : structuredClone(memory.book));

// Reads the book, lets `edit` change it and writes it back, all as one step. If `edit` throws, nothing changes.
export async function change(edit) {
  if (!db) { const copy = structuredClone(memory.book); edit(copy); memory.book = copy; return structuredClone(copy); }
  const book = await step('readwrite', (s, give, stop) => {
    s.get('book').onsuccess = (e) => {
      const b = e.target.result || fresh();
      try { edit(b); } catch (problem) { return stop(problem); }
      s.put(b, 'book'); give(b);
    };
  });
  news?.postMessage('changed');
  return book;
}

export async function wipe() {
  if (db) await step('readwrite', (s) => { s.delete('keys'); s.delete('book'); });
  news?.postMessage('wiped');
}
export const watch = (onNews) => { if (news) news.onmessage = (e) => onNews(e.data); };
