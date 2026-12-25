"""The app keeps a whole copy of itself on the phone, so it opens with no internet.

The copy has a version, which is a fingerprint of the files. It is written into docs/sw.js, and a phone fetches
the files again only when it changes. Run `python -m kuyil stamp` after changing anything in docs/.
"""

import hashlib
import re
from pathlib import Path

DOCS = Path(__file__).resolve().parent.parent / "docs"
NOT_NEEDED_OFFLINE = {"sw.js", "preview.png"}


def files() -> list[str]:
    paths = (p for p in DOCS.rglob("*") if p.is_file() and p.name not in NOT_NEEDED_OFFLINE and p.suffix != ".txt")
    return sorted(p.relative_to(DOCS).as_posix() for p in paths if not p.name.startswith("."))


def fingerprint() -> str:
    seen = hashlib.sha256()
    for name in files():
        seen.update(name.encode() + b"\0" + (DOCS / name).read_bytes())
    return seen.hexdigest()[:12]


def stamped(worker: str) -> str:
    listing = ", ".join(f"'{name}'" for name in ["./", *files()])
    worker = re.sub(r"const VERSION = '[^']*';", f"const VERSION = '{fingerprint()}';", worker)
    return re.sub(r"const FILES = \[[^\]]*\];", f"const FILES = [{listing}];", worker)


def stamp() -> bool:
    """Returns whether anything had changed."""
    path = DOCS / "sw.js"
    old = path.read_text(encoding="utf-8")
    path.write_text(stamped(old), encoding="utf-8", newline="\n")
    return stamped(old) != old
