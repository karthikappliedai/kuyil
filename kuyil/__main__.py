"""python -m kuyil demo | listen | stamp"""

import argparse
import sys
import wave

import numpy as np

from . import modem, offline
from .room import through_a_room
from .wallet import Payment, Wallet, receipt_is_genuine


def save(path: str, sound: np.ndarray, rate: int) -> None:
    with wave.open(path, "wb") as f:
        f.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        f.writeframes((np.clip(sound, -1, 1) * 32767).astype("<i2").tobytes())


def load(path: str) -> tuple[np.ndarray, int]:
    with wave.open(path, "rb") as f:
        if f.getsampwidth() != 2:
            raise SystemExit("Only 16-bit WAV files are supported")
        sound = np.frombuffer(f.readframes(f.getnframes()), "<i2").reshape(-1, f.getnchannels()).mean(axis=1) / 32768
        return sound, f.getframerate()


def demo(args) -> None:
    rate, stall, customer = 48000, Wallet(), Wallet()
    air = lambda sound: through_a_room(sound, rate, snr_db=args.snr, echo=0.2)  # noqa: E731

    def carry(kind: int, payload: bytes, what: str) -> tuple[bytes, np.ndarray]:
        sound = air(modem.sing(kind, payload, rate))
        heard = [m for m in modem.listen(sound, rate) if m.kind == kind]
        if not heard:
            raise SystemExit(f"{what}: too noisy to understand. Nothing was accepted, so nothing is lost.")
        print(
            f"{what}: {len(payload)} bytes, {heard[0].end - heard[0].start:.1f} s, {heard[0].repaired} bytes repaired"
        )
        return heard[0].payload, sound

    invitation, one = carry(modem.INVITE, stall.invite(), "Stall sings an invitation")
    raw, two = carry(modem.PAYMENT, customer.pay(invitation, args.rupees * 100).to_bytes(), "Customer sings a payment")
    receipt, three = carry(modem.RECEIPT, stall.receive(raw), "Stall sings a signed receipt")
    genuine = receipt_is_genuine(Payment.from_bytes(raw), receipt, invitation[:32])
    print(f"The receipt is signed by the stall: {genuine}. Paid ₹{args.rupees} with no network.")
    if args.save:
        sound = np.concatenate([one, two, three])
        save(args.save, 0.9 * sound / np.abs(sound).max(), rate)
        print(f"Saved the whole conversation to {args.save}")


def hear(args) -> None:
    names = {modem.INVITE: "invitation", modem.PAYMENT: "payment", modem.RECEIPT: "receipt"}
    for m in modem.listen(*load(args.file)):
        line = f"{m.start:6.2f} s  {names[m.kind]:<11} {m.repaired} bytes repaired"
        if m.kind == modem.PAYMENT:
            p = Payment.from_bytes(m.payload)
            line += f"  ₹{p.amount / 100:,.2f} from {p.payer.hex()} to {p.payee.hex()}, genuine: {p.is_genuine()}"
        print(line)


def main() -> None:
    parser = argparse.ArgumentParser(prog="kuyil", description="Pay someone with no internet, by sound.")
    commands = parser.add_subparsers(required=True)
    p = commands.add_parser("demo", help="one whole payment through a noisy pretend room")
    p.add_argument("--rupees", type=int, default=500)
    p.add_argument(
        "--snr", type=float, default=0, help="message loudness over noise, in dB; below 0 the noise is louder"
    )
    p.add_argument("--save", metavar="FILE.wav")
    p.set_defaults(run=demo)
    p = commands.add_parser("listen", help="find messages in a WAV recording")
    p.add_argument("file")
    p.set_defaults(run=hear)
    p = commands.add_parser("stamp", help="give the offline copy of the app a new version, after changing docs/")
    p.set_defaults(run=lambda _: print("New version stamped." if offline.stamp() else "Nothing had changed."))
    args = parser.parse_args()
    args.run(args)


if __name__ == "__main__":
    sys.exit(main())
