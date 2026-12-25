import tempfile
from dataclasses import replace
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from hypothesis import given, settings
from hypothesis import strategies as st

from kuyil import offline
from kuyil.server import OPENING, SETTLED, WAITING, create_server
from kuyil.wallet import Wallet, receipt_is_genuine


@pytest.fixture
def server(tmp_path):
    return TestClient(create_server(str(tmp_path / "test.db")))


def settle(server, *payments):
    return server.post("/api/settle", json={"payments": [p.to_bytes().hex() for p in payments]}).json()["results"]


def account(server, wallet):
    return server.get(f"/api/wallets/{wallet.address.hex()}").json()


def balance(server, wallet):
    return account(server, wallet)["balance"]


def test_a_payment_heard_twice_counts_once():
    stall, customer = Wallet(), Wallet()
    raw = customer.pay(stall.invite(), 500_00).to_bytes()
    assert stall.receive(raw) == stall.receive(raw)
    assert [p.amount for p in stall.received.values()] == [500_00]


def test_only_the_stall_can_make_the_receipt():
    stall, customer, listener = Wallet(), Wallet(), Wallet()
    invitation = stall.invite()
    payment = customer.pay(invitation, 500_00)
    receipt = stall.receive(payment.to_bytes())
    assert receipt_is_genuine(payment, receipt, invitation[:32])

    listener._invited.add(payment.nonce)
    forged = listener._key.sign(b"kuyil-receipt-1" + payment.to_bytes())
    assert not receipt_is_genuine(payment, forged, invitation[:32])
    assert not receipt_is_genuine(payment, forged, listener.public_key)  # right signature, wrong stall
    assert not receipt_is_genuine(customer.pay(invitation, 500_00), receipt, invitation[:32])  # another payment
    assert not receipt_is_genuine(payment, payment.signature, invitation[:32])


def test_a_recording_is_worthless_to_anyone_else():
    stall, customer, thief = Wallet(), Wallet(), Wallet()
    raw = customer.pay(stall.invite(), 500_00).to_bytes()
    thief.invite()
    with pytest.raises(ValueError, match="someone else"):
        thief.receive(raw)


def test_a_payment_for_an_invitation_the_stall_never_sang_is_refused():
    stall, customer = Wallet(), Wallet()
    with pytest.raises(ValueError, match="someone else"):
        stall.receive(customer.pay(stall.public_key + b"\0\0\0\0", 500_00).to_bytes())


def test_every_changed_byte_is_noticed():
    stall, customer = Wallet(), Wallet()
    raw = customer.pay(stall.invite(), 500_00).to_bytes()
    for i in range(len(raw)):
        changed = raw[:i] + bytes([raw[i] ^ 1]) + raw[i + 1 :]
        with pytest.raises(ValueError):
            stall.receive(changed)


def test_settling_moves_money_once(server):
    stall, customer = Wallet(), Wallet()
    p = customer.pay(stall.invite(), 500_00)
    assert settle(server, p, p) == [SETTLED, SETTLED]
    assert settle(server, p) == [SETTLED]
    assert (balance(server, customer), balance(server, stall)) == (1500_00, 2500_00)
    assert server.get(f"/api/payments/{p.id().hex()}").json() == {"state": SETTLED}
    assert server.get(f"/api/payments/{'0' * 64}").status_code == 404


def test_the_order_people_come_online_in_does_not_matter(server):
    """Z pays A, A pays B with that money, B pays C. C hands in first, when nobody further up has any money yet."""
    z, a, b, c = Wallet(), Wallet(), Wallet(), Wallet()
    z_to_a, a_to_b, b_to_c = z.pay(a.invite(), 2000_00), a.pay(b.invite(), 4000_00), b.pay(c.invite(), 6000_00)
    assert settle(server, b_to_c) == [WAITING]
    assert settle(server, a_to_b) == [WAITING]
    assert account(server, b)["unpaid"] == [{"to": c.address.hex(), "amount": 6000_00, "counter": 1}]
    assert settle(server, z_to_a) == [SETTLED]  # and now everything behind it can be paid
    assert [balance(server, w) for w in (z, a, b, c)] == [0, 0, 0, 8000_00]
    assert settle(server, b_to_c, a_to_b) == [SETTLED, SETTLED]
    assert account(server, b)["unpaid"] == []


@settings(max_examples=60, deadline=None)
@given(story=st.lists(st.tuples(st.integers(0, 3), st.integers(0, 3), st.integers(1, 100)), max_size=9), data=st.data())
def test_honest_payments_all_settle_in_any_order(story, data):
    """People pay each other back and forth, never more than their phone shows. Then they come online in any order."""
    wallets, has, payments = [Wallet() for _ in range(4)], [OPENING] * 4, []
    for payer, payee, share in story:
        amount = has[payer] * share // 100
        if amount:
            payments.append(wallets[payer].pay(wallets[payee].invite(), amount))
            has[payer] -= amount
            has[payee] += amount
    with tempfile.TemporaryDirectory() as folder:
        server = TestClient(create_server(str(Path(folder) / "test.db")))
        for p in data.draw(st.permutations(payments)):
            settle(server, p)
        assert settle(server, *payments) == [SETTLED] * len(payments)
        for wallet, should_have in zip(wallets, has, strict=True):
            seen = server.get(f"/api/wallets/{wallet.address.hex()}")
            assert seen.status_code == 404 or (seen.json()["balance"], seen.json()["cheated"]) == (should_have, False)


def test_people_who_paid_each_other_in_a_circle_are_settled_together(server):
    w, v, x, y = Wallet(), Wallet(), Wallet(), Wallet()
    w_v, v_x, v_w = w.pay(v.invite(), 2000_00), v.pay(x.invite(), 3000_00), v.pay(w.invite(), 1000_00)
    w_y = w.pay(y.invite(), 1000_00)
    assert settle(server, w_y, v_x, w_v) == [SETTLED, WAITING, WAITING]  # each of the two waits for the other
    assert settle(server, v_w) == [SETTLED]
    assert [balance(server, who) for who in (w, v, x, y)] == [0, 0, 5000_00, 3000_00]


def test_the_same_money_promised_to_ten_stalls_pays_one_and_shows_the_rest(server):
    cheat, stalls = Wallet(), [Wallet() for _ in range(10)]
    payments = [cheat.pay(stall.invite(), 2000_00) for stall in stalls]
    for stall, p in zip(stalls, payments, strict=True):
        assert stall.receive(p.to_bytes())  # offline, nobody can tell
    assert settle(server, *payments) == [SETTLED] + [WAITING] * 9
    seen = account(server, cheat)
    assert seen["balance"] == 0 and len(seen["unpaid"]) == 9
    assert not seen["cheated"], "an unpaid promise is a debt, not proof: the payer may be owed money too"


def test_two_payments_with_one_number_are_kept_as_proof(server):
    customer, early, stall, victim = Wallet(), Wallet(), Wallet(), Wallet()
    honest = customer.pay(early.invite(), 100_00)
    first = customer.pay(stall.invite(), 1500_00)
    customer.counter -= 1  # a cheat puts back an old copy of the wallet
    second = customer.pay(victim.invite(), 1500_00)
    assert victim.receive(second.to_bytes())  # offline, nobody can tell
    assert settle(server, first, second) == [SETTLED, WAITING]
    seen = account(server, customer)
    assert seen["cheated"] and seen["evidence"] == [
        {"counter": 2, "payments": [first.to_bytes().hex(), second.to_bytes().hex()]}
    ]
    assert seen["unpaid"] == [{"to": victim.address.hex(), "amount": 1500_00, "counter": 2}]
    assert settle(server, honest) == [SETTLED], "a stall that was paid honestly must not lose out"
    assert settle(server, second, second) == [WAITING, WAITING]
    assert len(account(server, customer)["evidence"]) == 1


def test_forged_unreadable_and_oversized_requests_are_refused(server):
    stall, customer = Wallet(), Wallet()
    p = customer.pay(stall.invite(), 500_00)
    assert settle(server, replace(p, amount=1), replace(p, payee=customer.address)) == ["bad signature"] * 2
    assert settle(server, replace(customer.pay(stall.invite(), 1), amount=0)) == ["bad signature"]
    assert server.post("/api/settle", json={"payments": ["zz", "00"]}).json()["results"] == ["unreadable"] * 2
    assert server.post("/api/settle", json={"payments": ["00"] * 501}).status_code == 422
    assert server.post("/api/settle", json={"payments": ["0" * 233]}).status_code == 422
    for body in ('{"payments": [1e999]}', '{"payments": ["\\ud83d"]}', '{"payments": ' + "[" * 3000 + "]" * 3000 + "}"):
        assert server.post("/api/settle", content=body, headers={"content-type": "application/json"}).status_code == 422
    assert server.get(f"/api/wallets/{stall.address.hex()}").status_code == 404, "nothing was settled"


@settings(max_examples=40, deadline=None)
@given(
    promises=st.lists(st.tuples(st.integers(0, 3), st.integers(0, 3), st.integers(1, 3000_00)), max_size=10),
    order=st.lists(st.integers(0, 9), max_size=30),
    rewinds=st.sets(st.integers(0, 9)),
)
def test_money_is_never_made_or_lost_whatever_is_handed_in(promises, order, rewinds):
    wallets = [Wallet() for _ in range(4)]
    payments = []
    for i, (payer, payee, amount) in enumerate(promises):
        if i in rewinds and wallets[payer].counter:
            wallets[payer].counter -= 1  # this wallet cheats by using a number twice
        payments.append(wallets[payer].pay(wallets[payee].invite(), amount))
    with tempfile.TemporaryDirectory() as folder:
        server = TestClient(create_server(str(Path(folder) / "test.db")))
        handed_in = [payments[i] for i in order if i < len(payments)]
        assert set(settle(server, *handed_in)) <= {SETTLED, WAITING}
        seen = [server.get(f"/api/wallets/{w.address.hex()}") for w in wallets]
        accounts = [r.json() for r in seen if r.status_code == 200]

        assert sum(a["balance"] for a in accounts) == OPENING * len(accounts)
        for a in accounts:
            assert a["balance"] >= 0
            assert all(p["amount"] > a["balance"] for p in a["unpaid"]), "nothing payable is left waiting"
        assert set(settle(server, *handed_in)) <= {SETTLED, WAITING}
        after = [r.json() for r in (server.get(f"/api/wallets/{w.address.hex()}") for w in wallets)]
        assert [a for a in after if "balance" in a] == accounts, "handing everything in again changes nothing"


def test_the_offline_copy_of_the_app_has_the_right_version():
    worker = (offline.DOCS / "sw.js").read_text(encoding="utf-8")
    assert offline.stamped(worker) == worker, "docs/ changed: run `python -m kuyil stamp`"
    assert "phone.html" in offline.files() and "sw.js" not in offline.files()


def test_the_server_also_serves_the_app(server):
    assert "Kuyil" in server.get("/").text
