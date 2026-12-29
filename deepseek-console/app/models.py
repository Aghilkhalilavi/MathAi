from typing import Any, Dict, List, Optional, Union

from pydantic import BaseModel


class ChatMessage(BaseModel):
    role: str
    content: Optional[Union[str, List[Dict[str, Any]]]] = None
    name: Optional[str] = None
    tool_call_id: Optional[str] = None
    tool_calls: Optional[List[Dict[str, Any]]] = None


class ChatCompletionRequest(BaseModel):
    model: str = "deepseek-chat"
    messages: List[ChatMessage]
    stream: bool = False
    temperature: Optional[float] = None
    max_tokens: Optional[int] = None
    top_p: Optional[float] = None
    session_id: Optional[str] = None
    mode: Optional[str] = None  # "chat" (پیش‌فرض) یا "code" — فقط لحن/دستورالعمل پاسخ را تغییر می‌دهد
