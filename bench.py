"""How much noise and echo can a payment survive? Sings payments through many simulated rooms and counts.

python bench.py [songs per room]
"""

import os
import sys
from concurrent.futures import ProcessPoolExecutor

os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("VECLIB_MAXIMUM_THREADS", "1")

from kuyil import modem  # noqa: E402
from kuyil.room import through_a_room  # noqa: E402

RATE = 48000
ROOMS = {
    "Noise a quarter as loud as the song (+6 dB)": {"snr_db": 6},
    "Noise as loud as the song (0 dB)": {"snr_db": 0},
    "Noise twice as loud (-3 dB)": {"snr_db": -3},
    "Noise four times as loud (-6 dB)": {"snr_db": -6},
    "Echo with a third of the song's energy": {"snr_db": 15, "echo": 0.3},
    "Echo as strong as the song": {"snr_db": 15, "echo": 1.0},
    "Echo twice as strong as the song": {"snr_db": 15, "echo": 2.0},
}


def survives(job: tuple[str, int]) -> bool:
    room, seed = job
    payload = bytes((seed * 31 + i * 17) % 256 for i in range(116))
    heard = modem.listen(through_a_room(modem.sing(modem.PAYMENT, payload, RATE), RATE, seed=seed, **ROOMS[room]), RATE)
    return any(m.payload == payload for m in heard)


if __name__ == "__main__":
    songs = int(sys.argv[1]) if len(sys.argv) > 1 else 40
    with ProcessPoolExecutor(max(1, (os.cpu_count() or 2) - 2)) as pool:
        results = list(pool.map(survives, [(room, seed) for room in ROOMS for seed in range(songs)], chunksize=4))
    print(f"| Room | Payments understood, of {songs} |\n|---|---|")
    for i, room in enumerate(ROOMS):
        print(f"| {room} | {sum(results[i * songs : (i + 1) * songs])} |")
