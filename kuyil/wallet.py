"""Who pays whom, and the proof.

The one being paid sings an invitation: its public key and a random number. The payer answers with a payment
made out to exactly that invitation and signed. The one being paid signs a receipt for it. Anyone in the room
can record all three songs, but they cannot collect the payment or make the receipt.
"""

import hashlib
import os
from dataclasses import dataclass, replace

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey, Ed25519PublicKey

PAYING = b"kuyil-payment-1"  # so a signature made for one purpose can never pass for another
RECEIVING = b"kuyil-receipt-1"


def address(public_key: bytes) -> bytes:
    return hashlib.sha256(public_key).digest()[:8]


def signed_by(public_key: bytes, signature: bytes, message: bytes) -> bool:
    try:
        Ed25519PublicKey.from_public_bytes(public_key).verify(signature, message)
    except (InvalidSignature, ValueError):
        return False
    return True


@dataclass(frozen=True)
class Payment:
    payer_key: bytes  # 32 bytes
    payee: bytes  # 8 bytes: the address of whoever sang the invitation
    nonce: bytes  # 4 bytes: the random number in that invitation
    amount: int  # paise
    counter: int  # goes up by one with every payment this wallet makes
    signature: bytes  # 64 bytes

    @property
    def payer(self) -> bytes:
        return address(self.payer_key)

    def body(self) -> bytes:
        return (
            self.payer_key + self.payee + self.nonce + self.amount.to_bytes(4, "big") + self.counter.to_bytes(4, "big")
        )

    def to_bytes(self) -> bytes:
        return self.body() + self.signature

    @classmethod
    def from_bytes(cls, raw: bytes) -> "Payment":
        if len(raw) != 116:
            raise ValueError("a payment is 116 bytes")
        number = lambda a, b: int.from_bytes(raw[a:b], "big")  # noqa: E731
        return cls(raw[:32], raw[32:40], raw[40:44], number(44, 48), number(48, 52), raw[52:])

    def is_genuine(self) -> bool:
        return self.amount > 0 and signed_by(self.payer_key, self.signature, PAYING + self.body())

    def id(self) -> bytes:
        return hashlib.sha256(self.to_bytes()).digest()


def receipt_is_genuine(payment: Payment, receipt: bytes, payee_key: bytes) -> bool:
    """Only the one who was paid can make the receipt, so hearing one proves that the payment arrived."""
    return address(payee_key) == payment.payee and signed_by(payee_key, receipt, RECEIVING + payment.to_bytes())


class Wallet:
    def __init__(self, key: Ed25519PrivateKey | None = None):
        self._key = key or Ed25519PrivateKey.generate()
        self.public_key = self._key.public_key().public_bytes_raw()
        self.address = address(self.public_key)
        self.counter = 0
        self._invited: set[bytes] = set()
        self.received: dict[bytes, Payment] = {}

    def invite(self) -> bytes:
        nonce = os.urandom(4)
        self._invited.add(nonce)
        return self.public_key + nonce

    def pay(self, invitation: bytes, amount: int) -> Payment:
        self.counter += 1
        draft = Payment(self.public_key, address(invitation[:32]), invitation[32:], amount, self.counter, b"")
        return replace(draft, signature=self._key.sign(PAYING + draft.body()))

    def receive(self, raw: bytes) -> bytes:
        """Returns the signed receipt to sing back. The same payment heard twice counts once."""
        payment = Payment.from_bytes(raw)
        if payment.payee != self.address or payment.nonce not in self._invited:
            raise ValueError("this payment is made out to someone else")
        if not payment.is_genuine():
            raise ValueError("the signature does not match")
        self.received[payment.id()] = payment
        return self._key.sign(RECEIVING + raw)
