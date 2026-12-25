import random

import numpy as np
import pytest
from hypothesis import given, settings
from hypothesis import strategies as st

from kuyil import modem
from kuyil import reed_solomon as rs
from kuyil.room import through_a_room

RATE = 24000


@settings(max_examples=300, deadline=None)
@given(st.binary(min_size=1, max_size=120), st.integers(2, 60), st.randoms(use_true_random=False))
def test_any_damage_within_the_limit_is_repaired(data, parity, rng):
    word = bytearray(rs.encode(data, parity))
    missing = rng.randint(0, min(parity, len(word)))
    wrong = min((parity - missing) // 2, len(word) - missing)
    places = rng.sample(range(len(word)), missing + wrong)
    for i in places:
        word[i] ^= rng.randrange(1, 256)
    assert rs.decode(bytes(word), parity, tuple(places[:missing]))[0] == data


def test_too_much_damage_is_noticed():
    rng, noticed = random.Random(1), 0
    for _ in range(200):
        word = bytearray(rs.encode(bytes(50), 20))
        for i in rng.sample(range(70), 15):
            word[i] ^= rng.randrange(1, 256)
        try:
            noticed += rs.decode(bytes(word), 20)[0] != bytes(50)
        except rs.Unrepairable:
            noticed += 1
    assert noticed == 200


def message(kind, seed=0):
    return np.random.default_rng(seed).bytes(modem.SIZES[kind][0])


@pytest.mark.parametrize("kind", list(modem.SIZES))
@pytest.mark.parametrize("rate", [16000, 44100, 48000])
def test_a_quiet_room(kind, rate):
    (heard,) = modem.listen(through_a_room(modem.sing(kind, message(kind), rate), rate), rate)
    assert (heard.kind, heard.payload, heard.repaired) == (kind, message(kind), 0)
    assert heard.start == pytest.approx(0.3, abs=0.002)


@pytest.mark.parametrize(
    "room",
    [
        {"snr_db": 0},
        {"snr_db": 15, "echo": 0.3, "reverb": 0.4},
        {"snr_db": 10, "drift_ppm": 200},
        {"snr_db": 15, "dull_hz": 2500},
        {"snr_db": 6, "echo": 0.2, "drift_ppm": -100, "dull_hz": 4000},
    ],
    ids=["noise as loud as the song", "echo", "clocks that disagree", "a dull speaker", "all of it"],
)
def test_a_bad_room(room):
    for seed in range(4):
        payload = message(modem.PAYMENT, seed)
        (heard,) = modem.listen(through_a_room(modem.sing(modem.PAYMENT, payload, RATE), RATE, seed=seed, **room), RATE)
        assert heard.payload == payload


def test_a_shout_over_half_a_second_is_repaired():
    payload = message(modem.PAYMENT)
    sound = through_a_room(modem.sing(modem.PAYMENT, payload, RATE), RATE)
    sound[RATE : RATE + RATE // 2] += 2 * np.random.default_rng(1).standard_normal(RATE // 2)
    (heard,) = modem.listen(sound, RATE)
    assert heard.payload == payload and heard.repaired > 0


def test_nothing_is_heard_in_noise_or_silence():
    for sound in (np.zeros(RATE * 5), np.random.default_rng(2).standard_normal(RATE * 5)):
        assert modem.listen(sound, RATE) == []


def test_a_song_cut_short_is_not_half_accepted():
    sound = modem.sing(modem.PAYMENT, message(modem.PAYMENT), RATE)
    assert modem.listen(sound[: len(sound) - RATE], RATE) == []
