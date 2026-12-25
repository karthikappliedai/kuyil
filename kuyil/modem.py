"""Bytes to sound and back.

A message is a rising whistle, then a string of chords. Eight voices sing at once and each picks one of
sixteen notes, so a chord carries 32 bits. Whoever listens finds the whistle, then asks of each voice:
which of your sixteen notes is loudest?
"""

import zlib
from dataclasses import dataclass

import numpy as np

from . import reed_solomon as rs

VOICES, NOTES = 8, 16
LOWEST, STEP = 1500.0, 45.0  # Hz; 128 notes up to 7,215 Hz, which phone speakers and microphones handle
CHORD, GUARD, RAMP = 0.064, 0.016, 0.004  # seconds; echoes get GUARD to die down before we listen
WHISTLE, SWEEP, GAP = 0.1, (1500.0, 6500.0), 0.02
HEADER = 2  # chords that say which kind of message follows
INVITE, PAYMENT, RECEIPT = 1, 2, 3
SIZES = {INVITE: (36, 24), PAYMENT: (116, 60), RECEIPT: (64, 36)}  # payload bytes, parity bytes
CHECK = 4  # bytes of CRC-32


@dataclass(frozen=True)
class Heard:
    kind: int
    payload: bytes
    start: float  # seconds
    end: float
    repaired: int  # bytes that arrived wrong and were put right


def header_note(kind: int, chord: int, voice: int) -> int:
    return (5 * kind + 3 * voice + 7 * chord + 1) % NOTES


def chords_in(kind: int) -> int:
    size = sum(SIZES[kind]) + CHECK
    return 2 * -(-size // VOICES)


def score(kind: int, payload: bytes) -> np.ndarray:
    """The sheet music: one row per chord, one note per voice.

    Both halves of a byte stay in one voice, so a pitch the room swallows damages few bytes.
    """
    data, parity = SIZES[kind]
    if len(payload) != data:
        raise ValueError(f"kind {kind} carries {data} bytes, not {len(payload)}")
    word = rs.encode(payload + zlib.crc32(payload).to_bytes(CHECK, "big"), parity)
    notes = np.zeros((HEADER + chords_in(kind), VOICES), dtype=int)
    for c in range(HEADER):
        notes[c] = [header_note(kind, c, v) for v in range(VOICES)]
    for i, byte in enumerate(word):
        row = HEADER + 2 * (i // VOICES)
        notes[row, i % VOICES], notes[row + 1, i % VOICES] = byte >> 4, byte & 15
    return notes


def whistle(rate: int) -> np.ndarray:
    t = np.arange(round(WHISTLE * rate)) / rate
    low, high = SWEEP
    return np.sin(2 * np.pi * (low * t + (high - low) * t**2 / (2 * WHISTLE))) * np.sin(np.pi * t / WHISTLE) ** 0.5


def edges(n: int, ramp: int) -> np.ndarray:
    shape = np.ones(n)
    shape[:ramp] = np.sin(np.pi / 2 * np.arange(ramp) / ramp) ** 2
    shape[-ramp:] = shape[:ramp][::-1]
    return shape


def sing(kind: int, payload: bytes, rate: int = 48000) -> np.ndarray:
    """The message as samples between -1 and 1."""
    notes = score(kind, payload)
    start = lambda c: round((WHISTLE + GAP + c * CHORD) * rate)  # noqa: E731
    out = np.zeros(start(len(notes)))
    out[: round(WHISTLE * rate)] = 0.8 * whistle(rate)
    phases = 2 * np.pi * np.arange(VOICES) ** 2 / (2 * VOICES)  # spread out, so the voices never all peak at once
    for c, row in enumerate(notes):
        n = start(c + 1) - start(c)
        t = np.arange(n) / rate
        pitch = LOWEST + STEP * (np.arange(VOICES) * NOTES + row)
        chord = np.sin(2 * np.pi * pitch[:, None] * t + phases[:, None]).sum(axis=0)
        out[start(c) : start(c + 1)] = chord * edges(n, round(RAMP * rate)) * 0.9 / (VOICES * 0.62)
    return np.clip(out, -1, 1).astype(np.float32)


def find_whistles(sound: np.ndarray, rate: int, threshold: float = 0.18) -> list[tuple[int, float]]:
    """Places where the sound matches the whistle, loudness aside. Strongest first."""
    pattern = whistle(rate)
    pattern = pattern / np.linalg.norm(pattern)
    n, m = len(sound), len(pattern)
    if n < m:
        return []
    size = 1 << (n + m).bit_length()
    match = np.fft.irfft(np.fft.rfft(sound, size) * np.conj(np.fft.rfft(pattern, size)), size)[: n - m + 1]
    power = np.concatenate([[0.0], np.cumsum(sound.astype(float) ** 2)])
    loudness = np.sqrt(np.maximum(power[m:] - power[:-m], 1e-12))
    match = np.abs(match) / np.maximum(loudness, 1e-4)
    found = []
    while len(found) < 12:
        at = int(np.argmax(match))
        if match[at] < threshold:
            break
        found.append((at, float(match[at])))
        match[max(0, at - m // 2) : at + m // 2] = 0
    return found


class Ear:
    """Measures how loud every note is within one chord."""

    def __init__(self, rate: int):
        self.rate, self.n = rate, round((CHORD - GUARD) * rate)
        t = np.arange(self.n) / rate
        window = 0.5 - 0.5 * np.cos(2 * np.pi * np.arange(self.n) / self.n)
        pitch = LOWEST + STEP * np.arange(VOICES * NOTES)
        self.table = np.exp(-2j * np.pi * pitch[:, None] * t) * window

    def chord(self, sound: np.ndarray, whistle_at: int, c: int) -> np.ndarray | None:
        # Listen a little before the chord ends, so a small timing error stays inside it.
        at = whistle_at + round((WHISTLE + GAP + c * CHORD + GUARD - RAMP) * self.rate)
        piece = sound[at : at + self.n]
        if len(piece) < self.n:
            return None
        return (np.abs(self.table @ piece) ** 2).reshape(VOICES, NOTES)


def read_message(sound: np.ndarray, rate: int, at: int, ear: Ear | None = None) -> Heard | None:
    ear = ear or Ear(rate)
    header = [ear.chord(sound, at, c) for c in range(HEADER)]
    if any(h is None for h in header):
        return None
    share = [h / (h.sum(axis=1, keepdims=True) + 1e-12) for h in header]
    fit = {k: np.mean([share[c][v, header_note(k, c, v)] for c in range(HEADER) for v in range(VOICES)]) for k in SIZES}
    kind = max(fit, key=fit.get)
    if fit[kind] < 0.2:
        return None
    word, trust = [], []
    for row in range(chords_in(kind) // 2):
        high, low = (ear.chord(sound, at, HEADER + 2 * row + half) for half in (0, 1))
        if high is None or low is None:
            return None
        for v in range(VOICES):
            word.append(int(high[v].argmax()) << 4 | int(low[v].argmax()))
            trust.append(min(_margin(high[v]), _margin(low[v])))
    data, parity = SIZES[kind]
    size = data + CHECK + parity
    word, doubtful = bytes(word[:size]), np.argsort(trust[:size], kind="stable")
    # First trust every note. If that fails, treat the least certain bytes as missing: twice as cheap to repair.
    for share_missing in (0, 0.35, 0.6, 0.85):
        missing = tuple(int(i) for i in doubtful[: int(parity * share_missing)])
        try:
            message, repaired = rs.decode(word, parity, missing)
        except rs.Unrepairable:
            continue
        payload, check = message[:data], message[data:]
        if zlib.crc32(payload).to_bytes(CHECK, "big") == check:
            end = at / rate + WHISTLE + GAP + (HEADER + chords_in(kind)) * CHORD
            return Heard(kind, payload, at / rate, end, repaired)
    return None


def _margin(energy: np.ndarray) -> float:
    second, first = np.partition(energy, -2)[-2:]
    return float(first / (second + 1e-12))


def listen(sound: np.ndarray, rate: int) -> list[Heard]:
    """Every message in a recording, in the order it was sung."""
    sound = np.asarray(sound, dtype=float)
    ear, heard = Ear(rate), []
    for at, _ in find_whistles(sound, rate):
        if any(h.start <= at / rate < h.end for h in heard):
            continue
        message = read_message(sound, rate, at, ear)
        if message and all(message.end <= h.start or message.start >= h.end for h in heard):
            heard.append(message)
    return sorted(heard, key=lambda h: h.start)
