# Kuyil

**Turn off the internet. Now pay me.**

Two phones in airplane mode. One chirps for three seconds, and the other one gets paid. There is no data, no Bluetooth and no QR code: the payment travels through the air as sound.

**Live demo: https://karthikappliedai.github.io/kuyil/** (turn the volume up). To try it with two phones, open [the phone app](https://karthikappliedai.github.io/kuyil/phone.html) on both.

It is a working demo with play money. It is not connected to any bank or to UPI.

![A payment drawn as sheet music: each dash is a note, and the red ones were misheard and repaired](docs/preview.png)

*Kuyil (குயில்) is Tamil for the koel, a bird that is heard long before it is seen.*

## Tech stack

| Part | Built with |
|---|---|
| Sound engine, which turns bytes into sound and back | Python 3.12 and NumPy, and the same engine again in plain JavaScript |
| Error correction | Reed-Solomon and CRC-32, written from scratch |
| Signatures | Ed25519: `cryptography` in Python, Web Crypto in the browser |
| Settlement server | FastAPI, Pydantic, SQLite |
| Phone app | JavaScript modules with no framework and no build step, Web Audio (AudioWorklet), IndexedDB, and a service worker so it installs and opens offline |
| Tests | pytest, Hypothesis, Puppeteer driving real Chrome, ruff |
| CI | GitHub Actions |

## How does it do that?

1. **The stall sings first.** Its song carries its public key and a random number that it will never use again.
2. **The customer's phone signs a payment** with Ed25519, made out to that stall and that number.
3. **The 116 bytes become music.** Eight voices sing at once, and each picks one of sixteen notes, so every chord carries 32 bits. A rising whistle at the start tells the listener exactly where to begin.
4. **The stall repairs what it misheard.** A third of the song is spare information (Reed-Solomon parity). It fixes up to 30 wrong bytes, or more when the listener can tell which bytes sounded doubtful.
5. **The stall sings a signed receipt.** Only the stall can make it, so the customer's phone knows that the money arrived. If no receipt comes, the phone sings the very same payment again. However often it is heard, it counts once.
6. **Back online, a server moves the money.** Either phone hands in the signed payments. The server checks every signature again and pays each one once.

| Song | Carries | Lasts |
|---|---|---|
| Invitation | 36 bytes: public key and random number | 1.3 s |
| Payment | 116 bytes: payer's key, stall, random number, amount, payment number, signature | 3.2 s |
| Receipt | 64 bytes: the stall's signature | 1.9 s |

## What had to be right

- **Nothing is sung before it is saved.** The phone takes the next payment number and stores the signed payment before the first note. A crash, a dead battery or a second open tab cannot produce two different payments with one number.
- **An unconfirmed payment is never paid twice.** If no receipt came back, the phone keeps the payment and offers to sing the same bytes again, even after a restart. The stall accepts it late and counts it once.
- **The order people come online in does not matter.** Suppose Asha pays Ravi with money that Meena paid her, and Ravi goes online first. His payment waits at the server and is paid the moment Meena's arrives. People who paid each other in a circle are settled together.
- **Stopping halfway never loses money.** Money and history change in one step, on disk, or not at all.

Each of these has a test, and most of them started as a bug that a review found.

## Run it

You need Python 3.11 or later. The browser tests also need Node 20 or later and Google Chrome. If Chrome is not found, set `CHROME` to its path.

```bash
python3 -m venv .venv && . .venv/bin/activate
pip install -e '.[dev]'

python -m kuyil demo --snr -2 --save payment.wav   # a whole payment, with noise louder than the song
python -m kuyil listen payment.wav                 # read it back from the recording

uvicorn --factory kuyil.server:from_env            # the web app, on http://localhost:8000
```

To use two real phones, the page has to come from an `https` address, because browsers only allow the microphone there. The live demo above is one. Open the phone app on both once, switch both to airplane mode, and hold them about a hand apart.

```bash
pytest                                        # 37 tests: sound, signatures, money, Python against JavaScript
npm install
npm run test:page http://localhost:8000       # these two need the web app running
npm run test:phones http://localhost:8000     # real browsers pay each other while songs go missing
```

## How noisy can it get?

`python bench.py` sings payments through simulated rooms and counts how many are understood on the first try:

| Room | Payments understood, of 40 |
|---|---|
| Noise a quarter as loud as the song (+6 dB) | 40 |
| Noise as loud as the song (0 dB) | 40 |
| Noise twice as loud (-3 dB) | 40 |
| Noise four times as loud (-6 dB) | 2 |
| Echo with a third of the song's energy | 40 |
| Echo as strong as the song | 37 |
| Echo twice as strong as the song | 17 |

So noise is not the problem, but echo is. Keep the phones close together.

## What it can't do

- **It can't stop overspending while offline.** An offline payment is a signed promise. The stall can check the signature but not the balance, so a modified app could promise the same ₹2,000 to ten stalls. The server pays every promise that the wallet's money covers, lowest number first, and leaves the rest as unpaid promises against that wallet's name. An unpaid promise is not proof of cheating, because the payer may be owed money that nobody has handed in yet. Two different payments with the same number are proof, since only a copied or wound-back wallet can make them, and the server keeps both. Real offline payments limit the damage with small spending limits and secure chips.
- **Listening in.** Nobody else can collect a recorded payment, and nobody else can make the receipt. But everyone in the room learns who paid whom and how much, and this demo's server shows any wallet's balance to anyone who knows its address.
- **The name check is weak.** Someone could sing their own invitation louder than the stall does, so the customer is shown the stall's name before paying. There are only about 92,000 names, and a laptop can find a key with a given name in seconds. The check catches mistakes, not a prepared thief. A real product would have the bank sign the stall's name.
- **Real phones differ.** The numbers above come from simulated rooms. The tests send sound between real browsers, but not through real speakers and microphones.

## Not the first to sing

Paying by sound is not new. ToneTag sends payments by sound, Google Tez used sound to find the phone next to you and then paid over the internet, and [ggwave](https://github.com/ggerganov/ggwave) is a good general library for data over sound. [Research from 2017](https://cse.buffalo.edu/faculty/xmi/files/sec17_tab.pdf) showed that one-way sound payments can be overheard and spent by someone else. That is why the stall sings first here, and why each payment names one stall and one random number.

## Licence

All rights reserved. You may read the code and run it to evaluate it, and nothing else: see [LICENSE](LICENSE). The fonts, Arima and Mukta Malar, are under the [SIL Open Font License](docs/fonts).
