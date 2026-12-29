import base64
import json

from app.pow_solver import _keccak512, _python_solve, _sha256_solve, solve_pow_response


def test_keccak512_known_vector():
    # Keccak-512("") reference digest
    assert _keccak512(b"").hex() == (
        "0eab42de4c3ceb9235fc91acffe746b29c29a8c366b7c60e4e67c466f36a4304"
        "c00fa9caf9d87976ba469bcbe06713b435f091ef2769fb160cdab33d3670680e"
    )


def test_python_solve_finds_answer_at_low_difficulty():
    challenge = {
        "algorithm": "DeepSeekHashV1",
        "challenge": "abc123",
        "salt": "xyz",
        "difficulty": 4,
        "expire_at": 9999999999,
        "signature": "sig",
    }
    answer = _python_solve(challenge)
    assert answer is not None
    digest = _keccak512(f"xyz_9999999999_{answer}abc123".encode())
    assert int.from_bytes(digest, "big") < (1 << (512 - 4))


def test_sha256_solve():
    challenge = {"algorithm": "sha256", "challenge": "ch", "salt": "sa", "difficulty": 4, "signature": "s"}
    answer = _sha256_solve(challenge)
    assert isinstance(answer, int) and answer >= 0


def test_pow_response_base64_roundtrip():
    challenge = {
        "algorithm": "sha256",
        "challenge": "ch",
        "salt": "sa",
        "difficulty": 4,
        "signature": "sig",
    }
    encoded = solve_pow_response(challenge, "/api/v0/chat/completion")
    decoded = json.loads(base64.b64decode(encoded))
    assert decoded["algorithm"] == "sha256"
    assert decoded["challenge"] == "ch"
    assert decoded["salt"] == "sa"
    assert decoded["signature"] == "sig"
    assert decoded["target_path"] == "/api/v0/chat/completion"
    assert isinstance(decoded["answer"], int)
