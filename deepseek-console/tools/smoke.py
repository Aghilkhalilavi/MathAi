import httpx

h = httpx.get("http://localhost:8000/health", timeout=10)
m = httpx.get("http://localhost:8000/v1/models", timeout=10)
a = httpx.get("http://localhost:8000/admin", timeout=10)
c = httpx.post(
    "http://localhost:8000/v1/chat/completions",
    json={"model": "deepseek-chat", "messages": [{"role": "user", "content": "hi"}]},
    timeout=30,
)
out = (
    f"health: {h.status_code} {h.text}\n"
    f"models: {m.status_code} {[x['id'] for x in m.json()['data']]}\n"
    f"admin: {a.status_code} len={len(a.text)}\n"
    f"completions-no-account: {c.status_code} {c.text[:200]}\n"
)
with open(r"D:\web2api\tools\smoke_result.txt", "w", encoding="utf-8") as f:
    f.write(out)
