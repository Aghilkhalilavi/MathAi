"""DeepSeek PoW solver.

Primary path: the official sha3 WASM module extracted from DeepSeek's web
frontend (wasm_solve export). Fallback: pure-python Keccak-512 sponge that
mirrors the DeepSeekHashV1 algorithm, used when wasmtime is unavailable.
"""

import base64
import hashlib
import json
import logging
import os
import struct
from typing import Optional

log = logging.getLogger("web2api.pow")

WASM_PATH = os.path.join(os.path.dirname(__file__), "wasm", "sha3_wasm_bg.wasm")

_wasm_instance = None
_wasm_lock_error: Optional[Exception] = None


def _get_wasm():
    global _wasm_instance, _wasm_lock_error
    if _wasm_instance is not None:
        return _wasm_instance
    if _wasm_lock_error is not None:
        return None
    try:
        import wasmtime

        engine = wasmtime.Engine()
        with open(WASM_PATH, "rb") as f:
            module = wasmtime.Module(engine, f.read())
        store = wasmtime.Store(engine)
        linker = wasmtime.Linker(engine)
        linker.define_wasi()
        instance = linker.instantiate(store, module)
        _wasm_instance = (store, instance)
        return _wasm_instance
    except Exception as exc:  # pragma: no cover - environment dependent
        log.warning("wasmtime unavailable, falling back to pure-python solver: %s", exc)
        _wasm_lock_error = exc
        return None


def _wasm_solve(challenge: dict) -> Optional[int]:
    got = _get_wasm()
    if not got:
        return None
    store, instance = got
    exports = instance.exports(store)
    memory = exports["memory"]
    alloc = exports["__wbindgen_export_0"]
    stack = exports["__wbindgen_add_to_stack_pointer"]
    solve = exports["wasm_solve"]

    import ctypes

    def base_addr():
        return ctypes.addressof(memory.data_ptr(store).contents)

    def write(text: str):
        data = text.encode("utf-8")
        ptr = alloc(store, len(data), 1)
        ctypes.memmove(base_addr() + ptr, data, len(data))
        return ptr, len(data)

    def read(off: int, length: int) -> bytes:
        return ctypes.string_at(base_addr() + off, length)

    prefix = f"{challenge['salt']}_{challenge['expire_at']}_"
    ptr_c, len_c = write(challenge["challenge"])
    ptr_p, len_p = write(prefix)
    retptr = stack(store, -16)
    try:
        solve(store, retptr, ptr_c, len_c, ptr_p, len_p, float(challenge["difficulty"]))
        status = struct.unpack("<i", read(retptr, 4))[0]
        if status == 0:
            return None
        answer = struct.unpack("<d", read(retptr + 8, 8))[0]
        return int(answer)
    finally:
        stack(store, 16)


_RC = [
    0x0000000000000001, 0x0000000000008082, 0x800000000000808A,
    0x8000000080008000, 0x000000000000808B, 0x0000000080000001,
    0x8000000080008081, 0x8000000000008009, 0x000000000000008A,
    0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
    0x000000008000808B, 0x800000000000008B, 0x8000000000008089,
    0x8000000000008003, 0x8000000000008002, 0x8000000000000080,
    0x000000000000800A, 0x800000008000000A, 0x8000000080008081,
    0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
]
_ROT = [
    0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43,
    25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14,
]
_MASK = (1 << 64) - 1


def _rol(x: int, n: int) -> int:
    n %= 64
    return ((x << n) | (x >> (64 - n))) & _MASK


def _keccak_f(state: list) -> None:
    for rc in _RC:
        c = [state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20] for x in range(5)]
        d = [c[(x - 1) % 5] ^ _rol(c[(x + 1) % 5], 1) for x in range(5)]
        for x in range(5):
            for y in range(5):
                state[x + 5 * y] ^= d[x]
        b = [0] * 25
        for x in range(5):
            for y in range(5):
                b[y + 5 * ((2 * x + 3 * y) % 5)] = _rol(state[x + 5 * y], _ROT[x + 5 * y])
        for x in range(5):
            for y in range(5):
                state[x + 5 * y] = b[x + 5 * y] ^ ((~b[(x + 1) % 5 + 5 * y]) & b[(x + 2) % 5 + 5 * y])
        state[0] ^= rc


def _keccak512(data: bytes) -> bytes:
    rate = 72
    padded = bytearray(data)
    padded.append(0x01)
    while len(padded) % rate != 0:
        padded.append(0x00)
    padded[-1] |= 0x80
    state = [0] * 25
    for off in range(0, len(padded), rate):
        block = padded[off : off + rate]
        for i in range(rate // 8):
            state[i] ^= int.from_bytes(block[i * 8 : i * 8 + 8], "little")
        _keccak_f(state)
    out = b""
    while len(out) < 64:
        for i in range(rate // 8):
            out += state[i].to_bytes(8, "little")
        if len(out) >= 64:
            break
        _keccak_f(state)
    return out[:64]


def _python_solve(challenge: dict) -> Optional[int]:
    prefix = f"{challenge['salt']}_{challenge['expire_at']}_".encode()
    target = challenge["challenge"].encode()
    difficulty = int(challenge["difficulty"])
    nonce = 0
    while nonce < 10_000_000:
        digest = _keccak512(prefix + str(nonce).encode() + target)
        value = int.from_bytes(digest, "big")
        if value < (1 << (512 - difficulty)):
            return nonce
        nonce += 1
    return None


def _sha256_solve(challenge: dict) -> int:
    salt = challenge["salt"]
    target = challenge["challenge"]
    difficulty = int(challenge["difficulty"])
    target_bits = difficulty
    if difficulty > 1000:
        target_bits = difficulty.bit_length() - 1
    nonce = 0
    while nonce < 1_000_000:
        digest = hashlib.sha256(f"{salt}{target}{nonce}".encode()).digest()
        zero_bits = 0
        for byte in digest:
            if byte == 0:
                zero_bits += 8
            else:
                zero_bits += 8 - byte.bit_length()
                break
        if zero_bits >= target_bits:
            return nonce
        nonce += 1
    raise RuntimeError("sha256 PoW: no solution found within 1M iterations")


def solve_pow_response(challenge: dict, target_path: str) -> str:
    algorithm = challenge.get("algorithm", "")
    if algorithm == "sha256":
        answer = _sha256_solve(challenge)
    elif algorithm == "DeepSeekHashV1":
        try:
            answer = _wasm_solve(challenge)
        except Exception as exc:  # pragma: no cover - environment dependent
            log.warning("wasm solve failed, falling back to pure-python solver: %s", exc)
            answer = None
        if answer is None:
            answer = _python_solve(challenge)
        if answer is None:
            raise RuntimeError("DeepSeekHashV1 PoW: no solution found")
    else:
        raise RuntimeError(f"unsupported PoW algorithm: {algorithm}")

    payload = {
        "algorithm": challenge["algorithm"],
        "challenge": challenge["challenge"],
        "salt": challenge["salt"],
        "answer": answer,
        "signature": challenge["signature"],
        "target_path": target_path,
    }
    return base64.b64encode(json.dumps(payload).encode()).decode()
