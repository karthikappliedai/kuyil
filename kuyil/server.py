"""Back online: settle the payments that were sung.

A payment is a signed promise. The server keeps every genuine one it is given and pays each promise that the
payer's money covers, lowest number first. A promise that cannot be paid yet waits, because the payer may be
owed money that nobody has handed in yet. It is paid as soon as that money arrives. People who paid each other
in a circle are settled together, so honest payments never stay stuck, whatever order they are handed in.

No offline system can stop a determined cheat from promising the same money twice. What the server can do is
make it show. A wallet that promised more than it had is left with unpaid promises against its name. Two
different payments with one number can only come from a wallet that was copied or wound back, so both are kept
as proof, signed by that wallet.
"""

import os
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Annotated

from fastapi import FastAPI, HTTPException
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field, StringConstraints

from .wallet import Payment

OPENING = 2000_00  # paise of play money for every wallet
SETTLED, WAITING = "settled", "waiting for the payer's money"
SCHEMA = """
CREATE TABLE IF NOT EXISTS wallets (
    address TEXT PRIMARY KEY, balance INTEGER NOT NULL CHECK (balance >= 0), cheated INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS promises (
    raw TEXT PRIMARY KEY, id TEXT NOT NULL, payer TEXT NOT NULL, counter INTEGER NOT NULL, payee TEXT NOT NULL,
    amount INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS by_payer ON promises (payer, settled, counter);
CREATE INDEX IF NOT EXISTS by_id ON promises (id);
CREATE TABLE IF NOT EXISTS double_spends (payer TEXT, counter INTEGER, first TEXT, second TEXT UNIQUE);
"""


class Batch(BaseModel):
    payments: list[Annotated[str, StringConstraints(max_length=232)]] = Field(
        max_length=500, description="Each payment as 232 hex digits, exactly as it was sung"
    )


def create_server(database: str) -> FastAPI:
    api = FastAPI(title="Kuyil settlement")

    @api.exception_handler(RequestValidationError)
    async def refuse(request, problem) -> JSONResponse:
        return JSONResponse({"detail": "Send {payments: [...]}, each one 232 hex digits"}, status_code=422)

    @contextmanager
    def transaction():
        db = sqlite3.connect(database, timeout=10, isolation_level=None)
        try:
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.execute("COMMIT")
        except BaseException:
            if db.in_transaction:
                db.execute("ROLLBACK")
            raise
        finally:
            db.close()

    setup = sqlite3.connect(database)
    setup.executescript(SCHEMA)
    setup.close()

    def pay_promises(db: sqlite3.Connection) -> None:
        """Pays every waiting promise that can be paid, alone or together with others."""
        while True:
            waiting = db.execute(
                "SELECT raw, payer, payee, amount FROM promises WHERE settled = 0 ORDER BY counter, rowid"
            ).fetchall()
            balance = dict(db.execute("SELECT address, balance FROM wallets"))
            # First the simple case: the payer has the money.
            pay = next(([p] for p in waiting if p[3] <= balance[p[1]]), None)
            if pay is None:
                # Then a circle: A can pay B only with what B owes A. Take all waiting promises together, and
                # drop the latest promise of anyone who would end below zero, until nobody does.
                pay, after = list(waiting), dict(balance)
                for _, payer, payee, amount in pay:
                    after[payer] -= amount
                    after[payee] += amount
                while short := next((who for who, left in after.items() if left < 0), None):
                    dropped = max(i for i, p in enumerate(pay) if p[1] == short)
                    _, payer, payee, amount = pay.pop(dropped)
                    after[payer] += amount
                    after[payee] -= amount
            if not pay:
                return
            moves = {}
            for raw, payer, payee, amount in pay:
                moves[payer] = moves.get(payer, 0) - amount
                moves[payee] = moves.get(payee, 0) + amount
                db.execute("UPDATE promises SET settled = 1 WHERE raw = ?", (raw,))
            for who, change in sorted(moves.items(), key=lambda move: -move[1]):  # add before taking away
                db.execute("UPDATE wallets SET balance = balance + ? WHERE address = ?", (change, who))

    def settle_one(db: sqlite3.Connection, raw: str) -> str:
        try:
            p = Payment.from_bytes(bytes.fromhex(raw))
        except ValueError:
            return "unreadable"
        if not p.is_genuine():
            return "bad signature"
        raw, payer, payee = p.to_bytes().hex(), p.payer.hex(), p.payee.hex()
        for who in (payer, payee):
            db.execute("INSERT OR IGNORE INTO wallets (address, balance) VALUES (?, ?)", (who, OPENING))
        if not db.execute("SELECT 1 FROM promises WHERE raw = ?", (raw,)).fetchone():
            twin = db.execute(
                "SELECT raw FROM promises WHERE payer = ? AND counter = ? ORDER BY rowid LIMIT 1", (payer, p.counter)
            ).fetchone()
            if twin:
                db.execute("INSERT OR IGNORE INTO double_spends VALUES (?, ?, ?, ?)", (payer, p.counter, twin[0], raw))
                db.execute("UPDATE wallets SET cheated = 1 WHERE address = ?", (payer,))
            db.execute(
                "INSERT INTO promises (raw, id, payer, counter, payee, amount) VALUES (?, ?, ?, ?, ?, ?)",
                (raw, p.id().hex(), payer, p.counter, payee, p.amount),
            )
        pay_promises(db)
        (settled,) = db.execute("SELECT settled FROM promises WHERE raw = ?", (raw,)).fetchone()
        return SETTLED if settled else WAITING

    @api.post("/api/settle")
    def settle(batch: Batch) -> dict:
        """Hand in payments, in any order and as often as you like. Each one moves money once."""
        with transaction() as db:
            return {"results": [settle_one(db, raw) for raw in batch.payments]}

    @api.get("/api/wallets/{who}")
    def wallet(who: str) -> dict:
        who = who.lower()
        with transaction() as db:
            row = db.execute("SELECT balance, cheated FROM wallets WHERE address = ?", (who,)).fetchone()
            proof = db.execute("SELECT counter, first, second FROM double_spends WHERE payer = ?", (who,)).fetchall()
            unpaid = db.execute(
                "SELECT payee, amount, counter FROM promises WHERE payer = ? AND settled = 0 ORDER BY counter, rowid",
                (who,),
            ).fetchall()
        if row is None:
            raise HTTPException(404, "This wallet has not settled anything yet")
        return {
            "address": who,
            "balance": row[0],
            "unpaid": [{"to": to, "amount": amount, "counter": counter} for to, amount, counter in unpaid],
            "cheated": bool(row[1]),
            "evidence": [{"counter": c, "payments": [a, b]} for c, a, b in proof],
        }

    @api.get("/api/payments/{payment_id}")
    def payment(payment_id: str) -> dict:
        """Lets a payer who heard no receipt find out whether the payment was handed in."""
        with transaction() as db:
            row = db.execute("SELECT settled FROM promises WHERE id = ?", (payment_id.lower(),)).fetchone()
        if row is None:
            raise HTTPException(404, "Nobody has handed in this payment")
        return {"state": SETTLED if row[0] else WAITING}

    @api.get("/api/health")
    def health() -> dict:
        return {"ok": True}

    pages = Path(__file__).resolve().parent.parent / "docs"
    if pages.is_dir():
        api.mount("/", StaticFiles(directory=pages, html=True))
    return api


def from_env() -> FastAPI:
    return create_server(os.environ.get("KUYIL_DB", "kuyil.db"))
