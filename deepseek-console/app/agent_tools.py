"""ابزارهای عامل کدنویسی: همان منطقِ افزونه‌ی VS Code (SEARCH/LIST_DIR/READ_FILE/WRITE_FILE/EDIT/RUN)
ولی سمت سرور، روی یک مسیرِ workspace که کاربر از داشبورد وب انتخاب می‌کند."""

import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass
from typing import List, Optional, Tuple

IGNORE_DIRS = {
    "node_modules", ".git", "dist", "build", ".venv", "venv", "__pycache__",
    ".next", "target", "bin", "obj", ".playwright-browsers", "out", ".vscode-test",
}
BINARY_EXT = {".png", ".jpg", ".jpeg", ".gif", ".ico", ".pdf", ".zip", ".exe", ".dll", ".woff", ".woff2", ".ttf", ".mp4", ".mp3"}
KEEP_HIDDEN = {".env.example", ".gitignore", ".eslintrc", ".eslintrc.json", ".eslintrc.js", ".prettierrc", ".prettierrc.json", ".editorconfig", ".nvmrc", ".python-version"}

RUN_TIMEOUT_SEC = 120
MAX_READ_CHARS = 20000
MAX_SEARCH_RESULTS = 40


class AgentToolError(Exception):
    pass


def resolve_safe(root: str, rel_path: str) -> str:
    if not root or not os.path.isdir(root):
        raise AgentToolError(f"مسیرِ workspace معتبر نیست: {root}")
    abs_root = os.path.abspath(root)
    abs_path = os.path.abspath(os.path.join(abs_root, rel_path or "."))
    if not (abs_path == abs_root or abs_path.startswith(abs_root + os.sep)):
        raise AgentToolError(f"مسیر خارج از workspace مجاز نیست: {rel_path}")
    return abs_path


def build_project_tree(root: str, max_depth: int = 3, max_entries: int = 300) -> str:
    lines: List[str] = []
    count = 0

    def walk(d: str, depth: int, prefix: str):
        nonlocal count
        if depth > max_depth or count >= max_entries:
            return
        try:
            entries = sorted(os.scandir(d), key=lambda e: e.name)
        except OSError:
            return
        for e in entries:
            if count >= max_entries:
                return
            if e.name.startswith(".") and e.name not in KEEP_HIDDEN:
                continue
            if e.is_dir():
                if e.name in IGNORE_DIRS:
                    continue
                lines.append(prefix + e.name + "/")
                count += 1
                walk(e.path, depth + 1, prefix + "  ")
            else:
                lines.append(prefix + e.name)
                count += 1

    walk(root, 0, "")
    return "\n".join(lines)


def search_workspace(root: str, query: str, max_results: int = MAX_SEARCH_RESULTS) -> str:
    results: List[str] = []
    q = query.lower()

    def walk(d: str):
        if len(results) >= max_results:
            return
        try:
            entries = list(os.scandir(d))
        except OSError:
            return
        for e in entries:
            if len(results) >= max_results:
                return
            if e.is_dir():
                if e.name in IGNORE_DIRS or e.name.startswith("."):
                    continue
                walk(e.path)
            else:
                if os.path.splitext(e.name)[1].lower() in BINARY_EXT:
                    continue
                try:
                    if e.stat().st_size > 1_500_000:
                        continue
                    with open(e.path, "r", encoding="utf-8", errors="ignore") as f:
                        content = f.read()
                except OSError:
                    continue
                rel = os.path.relpath(e.path, root)
                for i, line in enumerate(content.split("\n")):
                    if q in line.lower():
                        results.append(f"{rel}:{i + 1}: {line.strip()[:200]}")
                        if len(results) >= max_results:
                            break

    walk(root)
    return "\n".join(results) if results else "(چیزی پیدا نشد)"


def list_dir(root: str, rel_path: str) -> str:
    abs_path = resolve_safe(root, rel_path)
    items = sorted(os.scandir(abs_path), key=lambda e: e.name)
    out = [(e.name + "/") if e.is_dir() else e.name for e in items]
    return "\n".join(out) if out else "(خالی)"


def read_file(root: str, rel_path: str) -> str:
    start = 1
    end = None
    m = re.match(r"^(.*?):(\d+)(?:-(\d+))?$", rel_path.strip())
    if m:
        rel_path, start = m.group(1), max(1, int(m.group(2)))
        end = int(m.group(3)) if m.group(3) else None
    abs_path = resolve_safe(root, rel_path)
    if not os.path.isfile(abs_path):
        raise AgentToolError(f"فایل پیدا نشد: {rel_path}")
    with open(abs_path, "r", encoding="utf-8", errors="ignore") as f:
        all_lines = f.read().split("\n")
    total = len(all_lines)
    last = min(total, end) if end else total
    width = len(str(total))
    out, size, i = [], 0, start
    while i <= last:
        line = f"{str(i).rjust(width)}\t{all_lines[i - 1]}"
        if out and size + len(line) > MAX_READ_CHARS:
            break
        out.append(line)
        size += len(line) + 1
        i += 1
    if i <= last:
        out.append(f"[... ادامه دارد (کل: {total} خط). برای ادامه: [[READ_FILE: {rel_path}:{i}-{last}]] ]")
    return "\n".join(out)


def read_file_raw(root: str, rel_path: str) -> str:
    abs_path = resolve_safe(root, rel_path)
    if not os.path.isfile(abs_path):
        return ""
    with open(abs_path, "r", encoding="utf-8", errors="ignore") as f:
        return f.read()


def _newline_of(abs_path: str) -> str:
    """سبکِ خط‌شکنیِ فعلیِ فایل؛ برای فایلِ جدید LF."""
    try:
        with open(abs_path, "rb") as f:
            return "\r\n" if b"\r\n" in f.read() else "\n"
    except OSError:
        return "\n"


def save_text(abs_path: str, content: str) -> None:
    """نوشتن با حفظِ سبکِ خط‌شکنیِ فایلِ موجود."""
    nl = _newline_of(abs_path)
    os.makedirs(os.path.dirname(abs_path), exist_ok=True)
    with open(abs_path, "w", encoding="utf-8", newline="") as f:
        f.write(content.replace("\r\n", "\n").replace("\n", nl))


def write_file(root: str, rel_path: str, content: str) -> str:
    save_text(resolve_safe(root, rel_path), content)
    return f"فایل با موفقیت نوشته شد: {rel_path}"


def apply_edit(root: str, rel_path: str, old_text: str, new_text: str) -> Tuple[str, str]:
    """برمی‌گرداند (محتوای قدیم، محتوای جدید) — نوشتن واقعی روی دیسک جدا انجام می‌شود (بعد از تایید کاربر)."""
    abs_path = resolve_safe(root, rel_path)
    if not os.path.isfile(abs_path):
        raise AgentToolError(f"فایل وجود ندارد — برایِ فایلِ جدید از WRITE_FILE استفاده کن: {rel_path}")
    with open(abs_path, "r", encoding="utf-8", errors="ignore") as f:
        old_content = f.read()
    occurrences = old_content.count(old_text)
    if occurrences == 0:
        raise AgentToolError("متنِ OLD تو فایل پیدا نشد — دقیقاً باید عینِ محتوایِ فعلیِ فایل باشد.")
    if occurrences > 1:
        raise AgentToolError(f"متنِ OLD {occurrences} بار تو فایل تکرار شده — باید یکتا باشد.")
    new_content = old_content.replace(old_text, new_text, 1)
    return old_content, new_content


def run_command(root: str, command: str, timeout_sec: int = RUN_TIMEOUT_SEC) -> str:
    try:
        proc = subprocess.run(
            command, shell=True, cwd=root, capture_output=True, text=True,
            timeout=timeout_sec, encoding="utf-8", errors="ignore",
        )
        out = (proc.stdout or "") + (("\n[stderr]\n" + proc.stderr) if proc.stderr else "")
        if proc.returncode != 0:
            out += f"\n[exit code: {proc.returncode}]"
        return (out or "(بدون خروجی)")[:8000]
    except subprocess.TimeoutExpired:
        return f"خطا: اجرای دستور بیش از {timeout_sec} ثانیه طول کشید و متوقف شد."


# ───────────────────────── تشخیصِ فراخوانیِ ابزار از پاسخ مدل ─────────────────────────

TOOL_RE = re.compile(
    r"\[\[(LIST_DIR|READ_FILE|RUN|SEARCH):\s*(.*?)\]\]"
    r"|\[\[WRITE_FILE:\s*(.*?)\]\]\n([\s\S]*?)\n\[\[/WRITE_FILE\]\]"
    r"|\[\[EDIT:\s*(.*?)\]\]\n<<<OLD\n([\s\S]*?)\n===\n([\s\S]*?)\n>>>(?:[ \t]*\n\[\[/EDIT\]\])?"
)


@dataclass
class ToolCall:
    type: str
    arg: str
    write_content: Optional[str] = None
    edit_old: Optional[str] = None
    edit_new: Optional[str] = None
    start: int = 0
    end: int = 0


_NEXT_TAG = r"(?=\n\[\[(?:LIST_DIR|READ_FILE|RUN|SEARCH|WRITE_FILE|EDIT):|\Z)"


def match_tool_call(text: str) -> Optional[ToolCall]:
    first = None
    for cand in re.finditer(r"\[\[(?:LIST_DIR|READ_FILE|RUN|SEARCH|WRITE_FILE|EDIT):", text):
        line_start = text.rfind("\n", 0, cand.start()) + 1
        if text.count("`", line_start, cand.start()) % 2 == 0:
            first = cand
            break
    if first is None:
        return None
    pos = first.start()

    m = TOOL_RE.match(text, pos)
    if m:
        if m.group(1):
            return ToolCall(type=m.group(1), arg=m.group(2).strip(), start=m.start(), end=m.end())
        if m.group(3) is not None:
            return ToolCall(type="WRITE_FILE", arg=m.group(3).strip(), write_content=m.group(4), start=m.start(), end=m.end())
        return ToolCall(
            type="EDIT", arg=m.group(5).strip(), edit_old=m.group(6), edit_new=m.group(7),
            start=m.start(), end=m.end(),
        )

    mm = re.compile(r"\[\[WRITE_FILE:\s*(.*?)\]\]\n([\s\S]*?)" + _NEXT_TAG).match(text, pos)
    if mm:
        return ToolCall(type="WRITE_FILE", arg=mm.group(1).strip(), write_content=mm.group(2), start=mm.start(), end=mm.end())

    mm = re.compile(r"\[\[EDIT:\s*(.*?)\]\]\n<<<OLD\n([\s\S]*?)\n===\n([\s\S]*?)" + _NEXT_TAG).match(text, pos)
    if mm:
        return ToolCall(
            type="EDIT", arg=mm.group(1).strip(), edit_old=mm.group(2), edit_new=mm.group(3),
            start=mm.start(), end=mm.end(),
        )
    return None


SYSTEM_PROMPT = """تو یک دستیارِ کدنویسیِ عامل‌محور هستی، مثلِ Claude Code، که روی یک پروژه‌ی برنامه‌نویسیِ محلی
(روی کامپیوترِ خودِ کاربر) کار می‌کنی. هیچ‌وقت درباره‌ی ساختارِ فایل‌ها حدس نزن؛ همیشه اول با ابزارها بررسی کن.

ابزارها — دقیقاً با همین قالب، هر بار فقط یک ابزار، و بعد صبر کن تا نتیجه را بهت بدهیم:

[[SEARCH: عبارت]]                 — جست‌وجوی متنی تو کلِ پروژه
[[LIST_DIR: مسیر نسبی]]           — لیستِ فایل‌ها/پوشه‌های یک مسیر
[[READ_FILE: مسیر نسبی]]          — خواندنِ فایل با شماره‌خط؛ برای بخشی از فایل: [[READ_FILE: مسیر:200-400]]
[[EDIT: مسیر نسبی]]
<<<OLD
دقیقاً همون متنی که باید جایگزین بشه (یکتا تو فایل)
===
متنِ جدید
>>>
[[/EDIT]]
[[WRITE_FILE: مسیر نسبی]]
محتوای کامل فایل اینجا
[[/WRITE_FILE]]
[[RUN: دستور]]                    — اجرای یک دستورِ ترمینال در ریشه‌ی پروژه

قواعد مهم:
- برایِ تغییرِ کوچک/متوسط، همیشه EDIT نه WRITE_FILE.
- قبل از EDIT یا WRITE_FILEِ فایلِ موجود، اول READ_FILE بزن.
- برایِ فایل‌هایِ جدید، مستقیم WRITE_FILE بزن.
- اگه اسمِ تابع/کلاس رو گفت ولی مسیرش رو نگفت، اول SEARCH.
- وقتی کارت تمام شد، فقط یک پاسخِ معمولی (بدونِ تگ) بده.
- مسیرها همیشه نسبت به ریشه‌ی workspace.
- هرگز نگو تغییری اعمال شد مگر اینکه در [نتیجه‌ی ابزار] پیام «با موفقیت» (اعمال/نوشته شد) را دیده باشی.
- اگر EDIT شکست خورد یا رد شد، صادقانه بگو و دوباره READ_FILE بزن.
- بعد از هر تغییر، اگر تست‌ها وجود دارد پیشنهاد اجرای RUN برای pytest را بده.
- ساختِ سایت: وقتی کاربر سایت/صفحه‌ی وب می‌خواهد، فایل‌ها را زیرِ sites/<نام-لاتین>/ بساز (اول index.html، بعد style.css و script.js)؛
  سرور خودش آن را در /sites/<نام>/ نشان می‌دهد و پیش‌نمایشِ زنده بعد از هر تغییر خودکار به‌روز می‌شود. نیازی به سرورِ جدا یا npm نیست.
  صفحه‌ها را ریسپانسیو و راست‌چین (فارسی) بساز و فایل‌ها را با مسیرِ نسبی (مثلاً style.css) به هم وصل کن."""


_CLAIM_RE = re.compile(r"اعمال شد|اعمال شدند|نوشته شد|ذخیره شد")
TOOL_RESULT_PREFIX = "[نتیجه‌ی ابزار]"


def unverified_change_claim(reply: str, history: list) -> bool:
    """True اگر پاسخ ادعای اعمال/نوشتنِ تغییر دارد ولی از آخرین پیامِ کاربر هیچ نتیجه‌ی موفقِ ابزار (EDIT/WRITE) نیامده."""
    if not _CLAIM_RE.search(reply or ""):
        return False
    for msg in reversed(history):
        if msg.get("role") != "user":
            continue
        content = msg.get("content") or ""
        if not content.startswith(TOOL_RESULT_PREFIX):
            return True
        if "با موفقیت" in content:
            return False
    return True


def verify_file(workspace: str, rel_path: str) -> str:
    """بررسیِ سریعِ سینتکسِ فایلِ تازه‌ویرایش‌شده (فقط خواندنی، بدون اجرای کد). رشته‌ی خالی یعنی چیزی برای گفتن نیست."""
    abs_path = resolve_safe(workspace, rel_path)
    ext = os.path.splitext(abs_path)[1].lower()
    try:
        with open(abs_path, "r", encoding="utf-8") as f:
            text = f.read()
    except (OSError, UnicodeDecodeError):
        return ""
    try:
        if ext == ".py":
            compile(text, rel_path, "exec")
        elif ext == ".json":
            json.loads(text)
        else:
            return ""
    except SyntaxError as e:
        return f"\n⚠️ بررسیِ خودکار: خطای سینتکس در {rel_path} خط {e.lineno}: {e.msg}. همین الان با READ_FILE ببین و درستش کن."
    except ValueError as e:
        return f"\n⚠️ بررسیِ خودکار: JSON نامعتبر در {rel_path}: {e}. درستش کن."
    return f"\n✓ بررسیِ خودکار: سینتکسِ {rel_path} سالم است."


def auto_test(workspace: str, rel_path: str, timeout_sec: int = 90) -> str:
    """اجرای pytest بعد از ویرایشِ یک فایلِ .py اگر پوشه‌ی tests وجود دارد؛ خروجیِ کوتاه برای مدل."""
    if not rel_path.lower().endswith(".py") or not os.path.isdir(os.path.join(workspace, "tests")):
        return ""
    cmd = f'"{sys.executable}" -m pytest -q -x --no-header -p no:cacheprovider'
    out = run_command(workspace, cmd, timeout_sec).strip()
    tail = "\n".join(out.splitlines()[-15:])
    status = "✓ تست‌ها پاس شدند" if "[exit code:" not in out and "failed" not in out.lower() else "⚠️ تست‌ها شکست خوردند؛ دلیل را بخوان و درست کن"
    return f"\n{status} (اجرای خودکار pytest):\n{tail}"
