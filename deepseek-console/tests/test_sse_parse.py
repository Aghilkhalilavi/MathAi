from app.deepseek_client import DeepSeekClient, build_prompt, resolve_model, sanitize_text


def make_client():
    return DeepSeekClient("fake-token", "ua")


def test_parse_fragment_array_event():
    client = make_client()
    out = client._parse_event(
        {"p": "response/fragments", "o": "APPEND", "v": [{"type": "RESPONSE", "content": "Hello"}]},
        "content",
    )
    assert out == [("content", "Hello")]


def test_parse_think_then_answer():
    client = make_client()
    out = client._parse_event(
        {"p": "response/fragments", "v": [{"type": "THINK", "content": "hmm"}]},
        "content",
    )
    assert out == [("thinking", "hmm")]
    out = client._parse_event(
        {"p": "response/fragments", "v": [{"type": "ANSWER", "content": "42"}]},
        "thinking",
    )
    assert out == [("content", "42")]


def test_parse_full_response_object():
    client = make_client()
    out = client._parse_event(
        {"v": {"response": {"thinking_enabled": True, "fragments": [{"content": "ponder"}]}}},
        "content",
    )
    assert out == [("thinking", "ponder")]


def test_parse_string_patch():
    client = make_client()
    out = client._parse_event({"p": "response/fragments/0/content", "v": " world"}, "content")
    assert out == [("content", " world")]


def test_resolve_model():
    assert resolve_model("deepseek-reasoner") == {"thinking_enabled": True, "search_enabled": False}
    assert resolve_model("deepseek-search") == {"thinking_enabled": False, "search_enabled": True}
    assert resolve_model("deepseek-chat") == {"thinking_enabled": False, "search_enabled": False}


def test_build_prompt_single_user():
    msgs = [{"role": "user", "content": "hi"}]
    assert build_prompt(msgs) == "hi"


def test_build_prompt_multiturn():
    msgs = [
        {"role": "system", "content": "be terse"},
        {"role": "user", "content": "hi"},
        {"role": "assistant", "content": "hello"},
        {"role": "user", "content": "bye"},
    ]
    prompt = build_prompt(msgs)
    assert prompt.startswith("be terse")
    assert "User: hi" in prompt
    assert "Assistant: hello" in prompt
    assert "User: bye" in prompt


def test_build_prompt_content_blocks():
    msgs = [{"role": "user", "content": [{"type": "text", "text": "describe"}, {"type": "image_url", "image_url": {"url": "x"}}]}]
    prompt = build_prompt(msgs)
    assert "describe" in prompt


def test_sanitize_text():
    assert sanitize_text("answer [[1,2]] here") == "answer  here"
    assert sanitize_text("![img](http://x) text") == " text"


def test_capture_message_id_from_ready_event():
    client = make_client()
    client._capture_message_id({"request_message_id": 1, "response_message_id": 2})
    assert client.last_message_id == 2
    client._capture_message_id({"v": {"response": {"message_id": 4, "parent_id": 3}}})
    assert client.last_message_id == 4
    client._capture_message_id({"p": "response/status", "v": "FINISHED"})
    assert client.last_message_id == 4
