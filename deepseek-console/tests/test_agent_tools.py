from app import agent_tools
from app.agent_tools import match_tool_call


def test_edit_without_closing_tag_does_not_swallow_next_edit():
    # همان حالتی که agent_ui.py را خراب کرد: چند EDIT بدونِ [[/EDIT]] در یک پاسخ
    text = (
        "[[EDIT: a.py]]\n<<<OLD\nx = 1\n===\nx = 2\n>>>\n\nبعدش بقیه:\n\n"
        "[[EDIT: a.py]]\n<<<OLD\ny = 1\n===\ny = 2\n>>>"
    )
    t = match_tool_call(text)
    assert t.type == "EDIT" and t.edit_old == "x = 1" and t.edit_new == "x = 2"
    assert "[[EDIT" not in t.edit_new


def test_edit_with_closing_tag():
    t = match_tool_call("[[EDIT: a.py]]\n<<<OLD\nold\n===\nnew\n>>>\n[[/EDIT]]\nتمام")
    assert (t.edit_old, t.edit_new) == ("old", "new")
    assert t.end == len("[[EDIT: a.py]]\n<<<OLD\nold\n===\nnew\n>>>\n[[/EDIT]]")


def test_unterminated_edit_stops_at_next_tag():
    t = match_tool_call("[[EDIT: a.py]]\n<<<OLD\nold\n===\nnew\n[[RUN: pytest]]")
    assert t.type == "EDIT" and t.edit_new == "new"


def test_unterminated_write_file_stops_at_next_tag():
    t = match_tool_call("[[WRITE_FILE: b.txt]]\nhello\n[[EDIT: a.py]]\n<<<OLD\nx\n===\ny\n>>>")
    assert t.type == "WRITE_FILE" and t.write_content == "hello"


def test_simple_tools():
    t = match_tool_call("let me look [[READ_FILE: app/main.py]]")
    assert (t.type, t.arg) == ("READ_FILE", "app/main.py")


def test_read_file_ranges_and_continuation(tmp_path, monkeypatch):
    from app import agent_tools

    (tmp_path / "f.txt").write_text("\n".join(f"line{i}" for i in range(1, 101)), encoding="utf-8")
    out = agent_tools.read_file(str(tmp_path), "f.txt:10-12")
    assert out.splitlines() == ["10\tline10", " 11\tline11".strip(), "12\tline12"] or out.count("\n") == 2
    assert "line10" in out and "line12" in out and "line13" not in out

    monkeypatch.setattr(agent_tools, "MAX_READ_CHARS", 50)
    out = agent_tools.read_file(str(tmp_path), "f.txt")
    assert "ادامه دارد" in out and "[[READ_FILE: f.txt:" in out


def test_save_text_keeps_line_endings(tmp_path):
    from app import agent_tools

    lf, crlf = tmp_path / "lf.txt", tmp_path / "crlf.txt"
    lf.write_bytes(b"a\nb\n")
    crlf.write_bytes(b"a\r\nb\r\n")
    for p in (lf, crlf):
        old, new = agent_tools.apply_edit(str(tmp_path), p.name, "a", "A")
        agent_tools.save_text(str(p), new)
    assert lf.read_bytes() == b"A\nb\n"
    assert crlf.read_bytes() == b"A\r\nb\r\n"
    agent_tools.write_file(str(tmp_path), "new/n.txt", "x\ny\n")
    assert (tmp_path / "new" / "n.txt").read_bytes() == b"x\ny\n"


def test_unverified_change_claim():
    ok = [{"role": "user", "content": "اصلاح کن"}, {"role": "user", "content": "[نتیجه‌ی ابزار]\nویرایش با موفقیت اعمال شد: a.py"}]
    assert not agent_tools.unverified_change_claim("تغییر اعمال شد", ok)
    no_tool = [{"role": "user", "content": "اصلاح کن"}]
    assert agent_tools.unverified_change_claim("EDIT اعمال شد", no_tool)
    failed = [{"role": "user", "content": "x"}, {"role": "user", "content": "[نتیجه‌ی ابزار]\nکاربر این عملیات را رد کرد."}]
    assert agent_tools.unverified_change_claim("اعمال شد", failed)
    assert not agent_tools.unverified_change_claim("این فایل ۷ خط دارد", no_tool)


def test_verify_file(tmp_path):
    (tmp_path / "ok.py").write_text("x = 1\n", encoding="utf-8")
    (tmp_path / "bad.py").write_text("def f(:\n", encoding="utf-8")
    (tmp_path / "bad.json").write_text("{oops", encoding="utf-8")
    (tmp_path / "a.txt").write_text("hi", encoding="utf-8")
    ws = str(tmp_path)
    assert "سالم" in agent_tools.verify_file(ws, "ok.py")
    assert "خطای سینتکس" in agent_tools.verify_file(ws, "bad.py") and "خط 1" in agent_tools.verify_file(ws, "bad.py")
    assert "JSON نامعتبر" in agent_tools.verify_file(ws, "bad.json")
    assert agent_tools.verify_file(ws, "a.txt") == ""


def test_auto_test_reports_pass_and_fail(tmp_path):
    ws = str(tmp_path)
    (tmp_path / "tests").mkdir()
    (tmp_path / "m.py").write_text("x = 1\n", encoding="utf-8")
    (tmp_path / "tests" / "test_m.py").write_text("def test_a():\n    assert True\n", encoding="utf-8")
    assert "پاس شدند" in agent_tools.auto_test(ws, "m.py")
    (tmp_path / "tests" / "test_m.py").write_text("def test_a():\n    assert False\n", encoding="utf-8")
    assert "شکست خوردند" in agent_tools.auto_test(ws, "m.py")
    assert agent_tools.auto_test(ws, "readme.md") == ""


def test_match_tool_call_ignores_tag_mentioned_in_prose():
    text = "پارسر `[[READ_FILE: x]]` را می‌بیند.\n\n[[LIST_DIR: app]]"
    tc = agent_tools.match_tool_call(text)
    assert tc.type == "LIST_DIR" and tc.arg == "app"
    assert agent_tools.match_tool_call("فقط توضیح `[[RUN: ls]]` بدون ابزار") is None
