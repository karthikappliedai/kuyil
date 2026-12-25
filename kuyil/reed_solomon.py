"""Reed-Solomon error correction over GF(256), written from scratch.

With n parity bytes it repairs any e wrong bytes and s missing bytes as long as 2e + s <= n.
"""

EXP, LOG = [0] * 512, [0] * 256
_x = 1
for _i in range(255):
    EXP[_i] = EXP[_i + 255] = _x
    LOG[_x] = _i
    _x = (_x << 1) ^ (0x11D if _x & 0x80 else 0)


class Unrepairable(ValueError):
    pass


def mul(a: int, b: int) -> int:
    return EXP[LOG[a] + LOG[b]] if a and b else 0


def div(a: int, b: int) -> int:
    return EXP[LOG[a] + 255 - LOG[b]] if a else 0


def poly_mul(p: list[int], q: list[int]) -> list[int]:
    """Polynomials are lists with the constant term first."""
    out = [0] * (len(p) + len(q) - 1)
    for i, a in enumerate(p):
        for j, b in enumerate(q):
            out[i + j] ^= mul(a, b)
    return out


def poly_at(p: list[int], x: int) -> int:
    out = 0
    for c in reversed(p):
        out = mul(out, x) ^ c
    return out


def encode(data: bytes, parity: int) -> bytes:
    generator = [1]
    for i in range(parity):
        generator = poly_mul(generator, [EXP[i], 1])
    rest = [0] * parity  # long division, highest power first
    for byte in data:
        lead = byte ^ rest[0]
        rest = [r ^ mul(lead, g) for r, g in zip(rest[1:] + [0], reversed(generator[:-1]), strict=True)]
    return data + bytes(rest)


def decode(received: bytes, parity: int, missing: tuple[int, ...] = ()) -> tuple[bytes, int]:
    """Returns the data and how many bytes were wrong. Raises Unrepairable if there is too much damage."""
    n = len(received)
    word = list(received)
    syndromes = [poly_at(word[::-1], EXP[i]) for i in range(parity)]
    if not any(syndromes):
        return bytes(word[: n - parity]), 0
    if len(missing) > parity:
        raise Unrepairable("too many missing bytes")

    # Start from the known-missing places, then let Berlekamp-Massey find the unknown errors.
    locator = [1]
    for place in missing:
        locator = poly_mul(locator, [1, EXP[n - 1 - place]])
    previous, length = locator[:], len(missing)
    for k in range(len(missing), parity):
        previous = [0] + previous
        delta = 0
        for i, c in enumerate(locator):
            if i <= k:
                delta ^= mul(c, syndromes[k - i])
        if delta:
            size = max(len(locator), len(previous))
            a, b = locator + [0] * (size - len(locator)), previous + [0] * (size - len(previous))
            updated = [x ^ mul(delta, y) for x, y in zip(a, b, strict=True)]
            if 2 * length <= k + len(missing):
                previous = [div(c, delta) for c in locator]
                length = k + 1 + len(missing) - length
            locator = updated
    while locator[-1] == 0:
        locator.pop()
    count = len(locator) - 1
    if count != length or 2 * (count - len(missing)) + len(missing) > parity:
        raise Unrepairable("too many errors")

    places = [p for p in range(n) if poly_at(locator, EXP[(255 - (n - 1 - p)) % 255]) == 0]
    if len(places) != count:
        raise Unrepairable("could not find every error")
    evaluator = poly_mul(syndromes, locator)[:parity]
    slope = [c if i % 2 else 0 for i, c in enumerate(locator)][1:]  # formal derivative
    fixed = 0
    for p in places:
        inverse = EXP[(255 - (n - 1 - p)) % 255]
        change = mul(EXP[n - 1 - p], div(poly_at(evaluator, inverse), poly_at(slope, inverse)))
        fixed += change != 0
        word[p] ^= change
    if any(poly_at(word[::-1], EXP[i]) for i in range(parity)):
        raise Unrepairable("the repair did not hold")
    return bytes(word[: n - parity]), fixed
