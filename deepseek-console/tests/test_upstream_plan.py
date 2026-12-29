from app import db
from app.main import _dialog_turns, _plan_upstream_messages, _turns_fingerprint

SYS = {"role": "system", "content": "sys"}


def _conv(turns, parent=2):
    return db.Conversation(
        id="c", provider="deepseek-web", model="deepseek-chat", upstream_session_id="s",
        parent_message_id=parent, sent_count=len(turns) + 1, sent_hash=_turns_fingerprint(turns),
    )


def test_first_message_sends_everything():
    msgs = [SYS, {"role": "user", "content": "hi"}]
    assert _plan_upstream_messages(msgs, None) == (msgs, None)


def test_continuation_sends_only_new_messages():
    first = [SYS, {"role": "user", "content": "a"}]
    conv = _conv(_dialog_turns(first))
    # پاسخِ مدل را کلاینت ممکن است کوتاه‌شده برگرداند؛ نباید روی تطبیق اثر بگذارد
    msgs = first + [{"role": "assistant", "content": "truncated"}, {"role": "user", "content": "b"}]
    sent, parent = _plan_upstream_messages(msgs, conv)
    assert sent == [{"role": "user", "content": "b"}]
    assert parent == 2


def test_edited_history_falls_back_to_full_prompt_in_same_chat():
    conv = _conv([{"role": "user", "content": "a"}])
    msgs = [{"role": "user", "content": "EDITED"}, {"role": "assistant", "content": "x"}, {"role": "user", "content": "b"}]
    assert _plan_upstream_messages(msgs, conv) == (msgs, 2)


def test_new_task_in_same_project_keeps_same_chat():
    conv = _conv([{"role": "user", "content": "a"}, {"role": "assistant", "content": "x"}, {"role": "user", "content": "b"}])
    msgs = [SYS, {"role": "user", "content": "new task"}]
    assert _plan_upstream_messages(msgs, conv) == (msgs, 2)
