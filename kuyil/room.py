"""A pretend room, to find out when the singing stops being understood."""

import numpy as np


def through_a_room(
    sound: np.ndarray,
    rate: int,
    *,
    snr_db: float = 60,
    echo: float = 0.0,
    reverb: float = 0.3,
    drift_ppm: float = 0,
    dull_hz: float | None = None,
    seed: int = 0,
) -> np.ndarray:
    """Adds echo, a cheap speaker, a slightly wrong clock and background noise.

    snr_db   loudness of the message over the noise, both measured between 1,200 and 7,500 Hz
    echo     energy of the echoes compared with the direct sound (1 = just as loud)
    reverb   seconds for the echoes to fade by 60 dB
    """
    rng = np.random.default_rng(seed)
    out = np.concatenate([np.zeros(int(0.3 * rate)), np.asarray(sound, float), np.zeros(int(0.4 * rate))])
    if drift_ppm:
        t = np.arange(len(out)) * (1 + drift_ppm * 1e-6)
        out = np.interp(t, np.arange(len(out)), out)
    if echo:
        n = int(reverb * rate)
        tail = rng.standard_normal(n) * 10 ** (-3 * np.arange(n) / n)
        tail[: int(0.002 * rate)] = 0
        tail *= np.sqrt(echo / np.sum(tail**2))
        tail[0] = 1
        size = 1 << (len(out) + n).bit_length()
        out = np.fft.irfft(np.fft.rfft(out, size) * np.fft.rfft(tail, size), size)[: len(out)]
    if dull_hz:
        spectrum, f = np.fft.rfft(out), np.fft.rfftfreq(len(out), 1 / rate)
        out = np.fft.irfft(spectrum / np.sqrt(1 + (f / dull_hz) ** 4), len(out))
    noise = rng.standard_normal(len(out))
    noise *= np.sqrt(band_power(out, rate, len(sound)) / band_power(noise, rate, len(noise)) / 10 ** (snr_db / 10))
    return out + noise


def band_power(sound: np.ndarray, rate: int, over: int) -> float:
    spectrum, f = np.abs(np.fft.rfft(sound)) ** 2, np.fft.rfftfreq(len(sound), 1 / rate)
    return float(spectrum[(f > 1200) & (f < 7500)].sum() / over)
