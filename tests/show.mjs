// The front page, watched in a real browser. Usage: node tests/show.mjs <address>      CHROME=... SHOTS=folder
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer-core';

const [, , site] = process.argv, shots = process.env.SHOTS;
const PLACES = { darwin: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', win32: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe' };
const CHROME = process.env.CHROME || PLACES[process.platform] || '/usr/bin/google-chrome';
if (shots) mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });

async function visit(name, width, height, noise, check, before = null) {
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio', '--no-sandbox'] });
  try {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    await page.goto(site, { waitUntil: 'networkidle0' });
    const text = (id) => page.$eval(`#${id}`, (e) => e.textContent);
    const shot = async (n, fullPage = false) => { if (shots) await page.screenshot({ path: `${shots}/${name}-${n}.png`, fullPage }); };
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'no sideways scrolling');
    await shot('top'); await shot('full', true);
    await page.$eval('#noise', (e, v) => { e.value = v; e.dispatchEvent(new Event('input')); }, noise);
    if (before) await before(page, text);
    await page.click('#hear');
    await sleep(3200);
    await shot('playing');
    await page.waitForFunction(() => document.getElementById('play').textContent === 'Play it again', { timeout: 25000 });
    await shot('done');
    await check(text);
    assert.deepEqual(errors, []);
    console.log(`ok    ${name}`);
    return true;
  } catch (e) { console.log(`FAIL  ${name}: ${e.message}`); return false; } finally { await browser.close(); }
}
const paid = async (text) => {
  assert.match(await text('ravi-says'), /₹500 received\. Signature is genuine\./);
  assert.match(await text('meena-says'), /^Paid\. The stall sang back a signed receipt\.$/);
  assert.deepEqual([await text('meena'), await text('ravi')], ['₹1,500', '₹840']);
};
const results = await Promise.all([
  visit('desktop', 1280, 800, 0, paid),
  visit('phone', 390, 844, 2, paid),
  visit('noisy', 1280, 800, 4, async (text) => { await paid(text); assert.match(await text('ravi-says'), /repaired/); }),
  visit('drill', 1280, 800, 5, async (text) => {
    assert.match(`${await text('meena-says')} ${await text('ravi-says')}`, /Too noisy/);
    assert.deepEqual([await text('meena'), await text('ravi')], ['₹2,000', '₹340'], 'no money moves when a song is lost');
  }),
  visit('stopped', 1280, 800, 0, paid, async (page, text) => { // stopping in the middle of the payment must not lose money
    await page.click('#play');
    await page.waitForFunction(() => /Signing and singing/.test(document.getElementById('meena-says').textContent), { timeout: 10000 });
    await sleep(900);
    await page.click('#play');
    assert.deepEqual([await text('meena'), await text('ravi')], ['₹2,000', '₹340']);
  }),
]);
process.exit(results.every(Boolean) ? 0 : 1);
