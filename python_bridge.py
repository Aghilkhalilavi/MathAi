#!/usr/bin/env python3
"""
python_bridge.py — stdio JSON bridge between Node.js and Python AI pipeline
Node.js sends:  {"action": "...", "payload": {...}}\n
Python replies: {"ok": true/false, "result": ...}\n

Supported actions:
  ping        — health check
  clarify     — clarify_and_correct(query)
  analyze     — analyze_problem(query, wikipedia_summary="")
  solve       — solve_problem(problem, analysis)
  zero_shot   — solve_task_lean(query)  (full pipeline, Lean mode)
  explain     — explain topic (via solve_problem with explain prompt)
  translate   — translate math text between languages
  validate    — validate LaTeX expression
  generate_pdf — generate PDF from LaTeX (requires pdflatex)
"""

import sys
import os
import json
import logging
import traceback
import time
from typing import Dict, Any, Optional

# Silence all Python logging so stdout stays clean JSON
logging.disable(logging.CRITICAL)

# Ensure the project root is on the path
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# Cache for heavy resources
_processor = None
_processor_last_loaded = 0
_PROCESSOR_CACHE_TTL = 300  # 5 minutes

# Rate limiting for Python side
_request_timestamps = []
_MAX_REQUESTS_PER_MINUTE = 60
_RATE_LIMIT_WINDOW = 60  # seconds


def _check_rate_limit() -> bool:
    """Simple rate limiting for Python side."""
    now = time.time()
    global _request_timestamps
    # Clean old timestamps
    _request_timestamps = [t for t in _request_timestamps if now - t < _RATE_LIMIT_WINDOW]
    if len(_request_timestamps) >= _MAX_REQUESTS_PER_MINUTE:
        return False
    _request_timestamps.append(now)
    return True


def _load_processor():
    """Lazy-load AIProcessor with caching."""
    global _processor, _processor_last_loaded
    
    # Check if we need to reload
    now = time.time()
    if _processor is not None and (now - _processor_last_loaded) < _PROCESSOR_CACHE_TTL:
        return _processor
    
    try:
        from services.ai_processor import AIProcessor
        api_key = os.environ.get("MISTRAL_API_KEY", "")
        if not api_key:
            raise RuntimeError("MISTRAL_API_KEY environment variable not set")
        
        model = os.environ.get("MISTRAL_MODEL", "mistral-large-latest")
        temperature = float(os.environ.get("AI_TEMPERATURE", "0.7"))
        max_tokens = int(os.environ.get("AI_MAX_TOKENS", "2000"))
        
        _processor = AIProcessor(
            provider_name="mistral",
            api_key=api_key,
            model_name=model,
            temperature=temperature,
            max_tokens=max_tokens,
        )
        _processor_last_loaded = now
        
        # Log to stderr (not stdout) for debugging
        sys.stderr.write(f"✅ AIProcessor loaded: {model}\n")
        sys.stderr.flush()
        
        return _processor
    except Exception as e:
        sys.stderr.write(f"❌ Failed to load AIProcessor: {e}\n")
        sys.stderr.flush()
        raise


def get_processor():
    """Get or initialize the AI processor."""
    return _load_processor()


def handle(action: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    """Handle incoming requests with proper error handling."""
    start_time = time.time()
    
    try:
        # Rate limiting
        if not _check_rate_limit():
            return {
                "ok": False, 
                "error": "Rate limit exceeded on Python side. Please try again later.",
                "retry_after": _RATE_LIMIT_WINDOW
            }
        
        # Health check
        if action == "ping":
            return {
                "ok": True, 
                "result": "pong",
                "timestamp": time.time(),
                "processor_loaded": _processor is not None
            }

        # Get processor for all other actions
        proc = get_processor()

        # ── Clarify ──────────────────────────────────────────
        if action == "clarify":
            query = payload.get("query", "").strip()
            if not query:
                return {"ok": False, "error": "Query is required"}
            
            result = proc.clarify_and_correct(query)
            return {"ok": True, "result": result}

        # ── Analyze ──────────────────────────────────────────
        if action == "analyze":
            query = payload.get("query", "").strip()
            wiki = payload.get("wikipedia_summary", "")
            
            if not query:
                return {"ok": False, "error": "Query is required"}
            
            result = proc.analyze_problem(query, wiki)
            return {"ok": True, "result": result}

        # ── Solve ────────────────────────────────────────────
        if action == "solve":
            problem = payload.get("query", "").strip()
            analysis = payload.get("analysis", {})
            
            if not problem:
                return {"ok": False, "error": "Problem is required"}
            
            # Handle analysis as string or dict
            if isinstance(analysis, str):
                try:
                    analysis = json.loads(analysis)
                except:
                    analysis = {}
            
            result = proc.solve_problem(problem, analysis)
            return {"ok": True, "result": result}

        # ── Zero-shot (Lean mode) ──────────────────────────
        if action == "zero_shot":
            query = payload.get("query", "").strip()
            if not query:
                return {"ok": False, "error": "Query is required"}
            
            result = proc.solve_task_lean(query)
            return {"ok": True, "result": result}

        # ── Explain ──────────────────────────────────────────
        if action == "explain":
            from prompts import get_prompt
            topic = payload.get("topic", "").strip()
            if not topic:
                return {"ok": False, "error": "Topic is required"}
            
            prompt = get_prompt("explain", topic=topic)
            result = proc._generate_llm_response(prompt)
            return {"ok": True, "result": result}

        # ── Translate ────────────────────────────────────────
        if action == "translate":
            text = payload.get("text", "").strip()
            from_lang = payload.get("from", "auto")
            to_lang = payload.get("to", "fa")
            
            if not text:
                return {"ok": False, "error": "Text is required"}
            
            # Simple translation via LLM
            prompt = f"Translate the following mathematical text from {from_lang} to {to_lang}. Keep all mathematical expressions (LaTeX) unchanged:\n\n{text}"
            result = proc._generate_llm_response(prompt)
            return {"ok": True, "result": result}

        # ── Validate LaTeX ──────────────────────────────────
        if action == "validate_latex":
            latex = payload.get("latex", "").strip()
            if not latex:
                return {"ok": False, "error": "LaTeX is required"}
            
            # Check for dangerous commands
            dangerous = ['\\write18', '\\input{', '\\include{', '\\immediate']
            for cmd in dangerous:
                if cmd in latex:
                    return {"ok": False, "error": f"Dangerous LaTeX command detected: {cmd}"}
            
            # Check brace balance
            brace_count = 0
            in_comment = False
            i = 0
            while i < len(latex):
                if latex[i] == '%' and not in_comment:
                    in_comment = True
                elif latex[i] == '\n':
                    in_comment = False
                elif not in_comment:
                    if latex[i] == '{':
                        brace_count += 1
                    elif latex[i] == '}':
                        brace_count -= 1
                        if brace_count < 0:
                            return {"ok": False, "error": "Unbalanced braces: too many '}'"}
                i += 1
            
            if brace_count != 0:
                return {"ok": False, "error": f"Unbalanced braces: {brace_count} unmatched '{{'"}
            
            return {"ok": True, "result": {"valid": True, "message": "LaTeX is valid"}}

        # ── Generate PDF ─────────────────────────────────────
        if action == "generate_pdf":
            latex = payload.get("latex", "").strip()
            if not latex:
                return {"ok": False, "error": "LaTeX is required"}
            
            # Import PDF generator
            try:
                from services.latex_service import PDFGenerator
                generator = PDFGenerator()
                
                # Build full document
                from services.latex_service import build_latex_document
                document = build_latex_document({
                    'query': payload.get('title', 'Math Solution'),
                    'solution': latex
                })
                
                # Generate PDF
                pdf_bytes = generator.generate_pdf(document)
                if pdf_bytes:
                    import base64
                    return {
                        "ok": True, 
                        "result": base64.b64encode(pdf_bytes).decode('ascii'),
                        "size": len(pdf_bytes)
                    }
                else:
                    return {"ok": False, "error": "Failed to generate PDF"}
            except Exception as e:
                return {"ok": False, "error": f"PDF generation error: {str(e)}"}

        # ── Get model info ──────────────────────────────────
        if action == "model_info":
            return {
                "ok": True,
                "result": {
                    "model": os.environ.get("MISTRAL_MODEL", "mistral-large-latest"),
                    "temperature": float(os.environ.get("AI_TEMPERATURE", "0.7")),
                    "max_tokens": int(os.environ.get("AI_MAX_TOKENS", "2000")),
                    "processor_loaded": _processor is not None,
                    "python_version": sys.version,
                    "platform": sys.platform,
                }
            }

        # ── Unknown action ──────────────────────────────────
        return {"ok": False, "error": f"Unknown action: {action}"}

    except Exception as exc:
        # Log error to stderr for debugging
        sys.stderr.write(f"❌ Error handling action '{action}': {exc}\n")
        sys.stderr.write(traceback.format_exc())
        sys.stderr.flush()
        
        return {
            "ok": False, 
            "error": str(exc),
            "traceback": traceback.format_exc() if os.environ.get("DEBUG") else None
        }


def main():
    """Main loop - read JSON lines from stdin, write responses to stdout."""
    # Write startup info to stderr (not stdout)
    sys.stderr.write("🚀 Python Bridge started\n")
    sys.stderr.write(f"   Python: {sys.version}\n")
    sys.stderr.write(f"   Platform: {sys.platform}\n")
    sys.stderr.flush()
    
    while True:
        try:
            raw_line = sys.stdin.readline()
            if not raw_line:
                # EOF
                break
            
            raw_line = raw_line.strip()
            if not raw_line:
                continue
            
            # Parse JSON
            try:
                msg = json.loads(raw_line)
            except json.JSONDecodeError as e:
                sys.stderr.write(f"❌ Invalid JSON: {raw_line[:100]}...\n")
                sys.stderr.flush()
                response = {"ok": False, "error": f"Invalid JSON: {str(e)}"}
                sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
                sys.stdout.flush()
                continue
            
            action = msg.get("action", "")
            payload = msg.get("payload", {})
            
            # Handle request
            try:
                result = handle(action, payload)
            except Exception as e:
                result = {"ok": False, "error": f"Handler error: {str(e)}"}
            
            # Write response
            sys.stdout.write(json.dumps(result, ensure_ascii=False) + "\n")
            sys.stdout.flush()
            
        except KeyboardInterrupt:
            sys.stderr.write("\n⏹️  Bridge stopped by user\n")
            sys.stderr.flush()
            break
        except Exception as e:
            sys.stderr.write(f"❌ Fatal error in main loop: {e}\n")
            sys.stderr.write(traceback.format_exc())
            sys.stderr.flush()
            # Try to recover
            time.sleep(0.1)
            continue


if __name__ == "__main__":
    main()