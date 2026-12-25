"""The Python engine and the one in the browser must understand each other."""

import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from kuyil import modem
from kuyil.room import through_a_room
from kuyil.wallet import Payment, Wallet, address, receipt_is_genuine


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node 20 or later")
@pytest.mark.parametrize("rate", [16000, 44100, 48000])
def test_python_and_the_browser_understand_each_other(tmp_path, rate):
    stall, customer = Wallet(), Wallet()
    invite = stall.invite()
    paid = customer.pay(invite, 500_00).to_bytes()
    songs = {modem.INVITE: invite, modem.PAYMENT: paid, modem.RECEIPT: stall.receive(paid)}
    sound = np.concatenate(
        [through_a_room(modem.sing(k, p, rate), rate, snr_db=3, echo=0.2, seed=k) for k, p in songs.items()]
    )
    (tmp_path / "in").write_bytes((sound * 0.2).astype("<f4").tobytes())
    script = Path(__file__).with_name("cross.mjs")
    done = subprocess.run(
        ["node", script, tmp_path / "in", tmp_path / "out", str(rate)], capture_output=True, text=True, check=True
    )
    said = json.loads(done.stdout)

    # the browser understood Python, and believed its signatures
    assert said["heard"] == [[k, p.hex()] for k, p in songs.items()]
    assert said["genuine"] is True and said["receiptGenuine"] is True and said["forgedReceiptGenuine"] is False

    # Python understands the browser, and believes its signatures
    heard = modem.listen(np.frombuffer((tmp_path / "out").read_bytes(), "<f4"), rate)
    assert [m.kind for m in heard] == [modem.INVITE, modem.PAYMENT, modem.RECEIPT]
    browser_key = heard[0].payload[:32]
    payment = Payment.from_bytes(heard[1].payload)
    assert payment.to_bytes().hex() == said["payment"]
    assert payment.is_genuine() and (payment.amount, payment.counter, payment.payee) == (12345, 7, stall.address)
    assert payment.payer.hex() == said["address"] == address(browser_key).hex()
    assert payment.id().hex() == said["id"]
    to_the_browser = Payment.from_bytes(bytes.fromhex(said["paidToMe"]))
    assert to_the_browser.is_genuine() and receipt_is_genuine(to_the_browser, heard[2].payload, browser_key)
    assert not receipt_is_genuine(payment, heard[2].payload, browser_key)
