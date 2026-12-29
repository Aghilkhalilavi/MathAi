import asyncio
import os
import tempfile

os.environ.setdefault("HOST", "127.0.0.1")
os.environ["API_KEY"] = ""
os.environ["WEB2API_DB_PATH"] = os.path.join(tempfile.gettempdir(), "web2api_test.db")
if os.path.exists(os.environ["WEB2API_DB_PATH"]):
    os.remove(os.environ["WEB2API_DB_PATH"])

from fastapi.testclient import TestClient

from app import db
from app.main import app

client = TestClient(app)


def test_health():
    r = client.get("/health")
    assert r.status_code == 200
    assert r.json()["status"] == "ok"


def test_models():
    r = client.get("/v1/models")
    assert r.status_code == 200
    ids = [m["id"] for m in r.json()["data"]]
    assert "deepseek-chat" in ids
    assert "deepseek-reasoner" in ids
    assert "deepseek-search" in ids


def test_admin_page():
    r = client.get("/admin")
    assert r.status_code == 200
    assert "web2api" in r.text


def test_completions_without_accounts_returns_503():
    r = client.post(
        "/v1/chat/completions",
        json={"model": "deepseek-chat", "messages": [{"role": "user", "content": "hi"}]},
    )
    assert r.status_code == 503
    assert r.json()["error"]["message"]


def test_code_mode_accepted_by_schema():
    # بدون حساب فعال هنوز 503 می‌گیریم، ولی مهم این است که فیلد mode رد نشود (422 نگیریم)
    r = client.post(
        "/v1/chat/completions",
        json={"model": "deepseek-chat", "mode": "code", "messages": [{"role": "user", "content": "hi"}]},
    )
    assert r.status_code == 503


def test_completions_empty_prompt_returns_400():
    acc = db.add_account("deepseek-web", "test", "fake-token-xyz")
    try:
        r = client.post(
            "/v1/chat/completions",
            json={"model": "deepseek-chat", "messages": [{"role": "user", "content": ""}]},
        )
        assert r.status_code == 400
    finally:
        db.remove_account(acc.id)


def test_add_and_remove_account():
    r = client.post("/admin/api/accounts", json={"secret": "invalid-token"})
    assert r.status_code == 200
    acc_id = r.json()["id"]
    assert r.json()["status"] == "invalid"
    r2 = client.delete(f"/admin/api/accounts/{acc_id}")
    assert r2.status_code == 200


def test_multi_token_round_robin_and_json_wrapper():
    first = db.add_account("deepseek-web", "one", '{"value":"fake-token-one","__version":"0"}')
    duplicate = db.add_account("deepseek-web", "duplicate", "fake-token-one")
    second = db.add_account("deepseek-web", "two", "fake-token-two")
    try:
        assert first.secret == "fake-token-one"
        assert duplicate.id == first.id
        db.mark_ok(first.id)
        db.mark_ok(second.id)
        assert db.pick_account("deepseek-web").id == first.id
        assert db.pick_account("deepseek-web").id == second.id
        assert db.pick_account("deepseek-web", first.id).id == first.id
    finally:
        db.remove_account(first.id)
        db.remove_account(second.id)


def test_create_user_and_multiuser_auth():
    r = client.post("/admin/api/users", json={"name": "alice"})
    assert r.status_code == 200
    user = r.json()
    assert user["api_key"].startswith("w2a-")

    # با کاربر ساخته‌شده، درخواست بدون هدر Authorization باید رد شود
    r2 = client.post(
        "/v1/chat/completions",
        json={"model": "deepseek-chat", "messages": [{"role": "user", "content": "hi"}]},
    )
    assert r2.status_code == 401

    # با کلید معتبر کاربر، باید رد نشود روی 401 (بلکه چون حساب DeepSeek نداریم 503 می‌گیریم)
    r3 = client.post(
        "/v1/chat/completions",
        headers={"Authorization": f"Bearer {user['api_key']}"},
        json={"model": "deepseek-chat", "messages": [{"role": "user", "content": "hi"}]},
    )
    assert r3.status_code == 503

    r4 = client.get("/admin/api/users")
    assert any(u["id"] == user["id"] for u in r4.json())

    r5 = client.delete(f"/admin/api/users/{user['id']}")
    assert r5.status_code == 200


def test_failover_to_another_account(monkeypatch):
    from app import main
    from app.providers.base import BaseProvider, ProviderError

    bad = db.add_account("deepseek-web", "bad", "BAD")
    good = db.add_account("deepseek-web", "good", "GOOD")
    used = []

    class Fake(BaseProvider):
        last_session_id = ""
        last_message_id = None

        async def completion(self, messages, model, chat_session_id="", parent_message_id=None):
            used.append(self.secret)
            if self.secret == "BAD":
                raise ProviderError("boom", status=502)
            yield "content", "ok"

    monkeypatch.setattr(main, "build_provider", lambda pid, secret, **kw: Fake(secret))
    monkeypatch.setattr(main.db, "pick_account", lambda provider, preferred=None: next(
        (a for a in db.list_accounts(provider) if a.available and a.status != "invalid"), None))
    try:
        r = client.post("/v1/chat/completions", json={"model": "deepseek-chat", "messages": [{"role": "user", "content": "hi"}]})
        assert r.status_code == 200
        assert r.json()["choices"][0]["message"]["content"] == "ok"
        assert used == ["BAD", "GOOD"]
        assert db.get_account(bad.id).status == "cooldown"
    finally:
        db.remove_account(bad.id)
        db.remove_account(good.id)


def test_rate_limit_per_user(monkeypatch):
    import pytest
    from fastapi import HTTPException

    from app import main

    monkeypatch.setattr(main.settings, "rate_limit_per_minute", 2)
    main._rate_windows.clear()
    user = db.User(id="u-rl", name="rl", api_key="k")
    main._check_rate_limit(user)
    main._check_rate_limit(user)
    with pytest.raises(HTTPException) as e:
        main._check_rate_limit(user)
    assert e.value.status_code == 429 and int(e.value.headers["Retry-After"]) > 0
    main._check_rate_limit(None)  # مالکِ سرور محدود نمی‌شود
    monkeypatch.setattr(main.settings, "rate_limit_per_minute", 0)
    main._check_rate_limit(user)  # 0 یعنی خاموش


def test_agent_confirm_rejects_stale_edit(tmp_path, monkeypatch):
    from app import main

    f = tmp_path / "a.txt"
    f.write_bytes(b"a\nb\n")
    pending = {"type": "EDIT", "path": "a.txt", "old_content": "a\nb\n", "new_content": "A\nb\n"}
    f.write_bytes(b"a\nb\nlater\n")  # فایل بعد از پیشنهاد عوض شد

    seen = {}

    async def fake_loop(workspace, history, model="x", max_steps=1):
        seen["result"] = history[-1]["content"]
        return {"done": True, "reply": "", "history": history, "actions": [], "pending": None}

    monkeypatch.setattr(main, "_agent_loop", fake_loop)
    r = client.post("/admin/api/agent/confirm", json={"workspace": str(tmp_path), "history": [], "pending": pending, "approved": True})
    assert r.status_code == 200
    assert f.read_bytes() == b"a\nb\nlater\n"
    assert main.STALE_PENDING_MSG in seen["result"]

    f.write_bytes(b"a\nb\n")
    client.post("/admin/api/agent/confirm", json={"workspace": str(tmp_path), "history": [], "pending": pending, "approved": True})
    assert f.read_bytes() == b"A\nb\n"


def test_agent_progress_endpoint_reports_and_clears(tmp_path):
    from app import main

    ws = main._agent_workspace(str(tmp_path))
    main._set_progress(ws, "📄 خواندن: a.py")
    assert asyncio.run(main.api_agent_progress(str(tmp_path)))["step"] == "📄 خواندن: a.py"
    main._set_progress(ws, None)
    assert asyncio.run(main.api_agent_progress(str(tmp_path)))["step"] == ""


def test_v1_errors_use_openai_shape():
    r = client.post("/v1/chat/completions", json={"model": "deepseek-chat", "messages": [{"role": "user", "content": "x"}]})
    assert r.status_code in (401, 503)
    assert r.json()["error"]["message"] and "detail" not in r.json()


def test_root_and_admin_are_same_dashboard():
    r = client.get("/", follow_redirects=False)
    assert r.status_code == 200 and r.text == client.get("/admin").text
    assert client.get("/chat").status_code == 200


def test_sites_served_and_traversal_blocked():
    import os
    from app import main as m
    d = os.path.join(m.SITES_DIR, "pytest-demo")
    os.makedirs(d, exist_ok=True)
    try:
        with open(os.path.join(d, "index.html"), "w", encoding="utf-8") as f:
            f.write("<h1>hello-site</h1>")
        r = client.get("/sites/pytest-demo/")
        assert r.status_code == 200 and "hello-site" in r.text and r.headers["cache-control"] == "no-store"
        assert client.get("/sites/pytest-demo/..%2f..%2f.env").status_code == 404
        assert client.get("/sites/..%2fapp/x").status_code == 404
        assert client.get("/sites/pytest-demo/nope.css").status_code == 404
    finally:
        import shutil
        shutil.rmtree(d, ignore_errors=True)


def test_math_page_embeds_math_solver():
    r = client.get("/math")
    assert r.status_code == 200 and "ریاضی‌یار" in r.text and "<iframe" in r.text


def test_math_status_reports_up_flag():
    j = client.get("/math/status").json()
    assert isinstance(j["up"], bool) and j["port"] == 3000


def test_recheck_account_revives_and_handles_network_error(monkeypatch):
    import asyncio
    from app import main as m, db
    from app.providers.base import ProviderError

    acc = db.add_account("deepseek-web", "pytest-recheck", "tok")
    try:
        db.mark_failure(acc.id, "x", cooldown=0, invalid=True)

        class P:
            def __init__(self, ok): self.ok = ok
            async def check_token(self):
                if isinstance(self.ok, Exception): raise self.ok
                return self.ok
            async def close(self): pass

        monkeypatch.setattr(m, "build_provider", lambda *a, **k: P(True))
        assert asyncio.run(m.recheck_account(db.get_account(acc.id))) == "ok"
        assert db.get_account(acc.id).status == "ok"

        db.mark_failure(acc.id, "x", cooldown=0, invalid=True)
        monkeypatch.setattr(m, "build_provider", lambda *a, **k: P(ProviderError("net", status=502)))
        assert asyncio.run(m.recheck_account(db.get_account(acc.id))) == "unreachable"
        assert db.get_account(acc.id).status == "invalid"
    finally:
        db.remove_account(acc.id)
