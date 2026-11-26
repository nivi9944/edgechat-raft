"""Model clients for the Margin chat.

OllamaClient talks to the local Ollama server (the on-device model).
ExtractiveClient is a deterministic no-LLM fallback: it stitches the top
gated passages into a quote-led answer, so the whole app still works -
honestly labelled - on a machine without Ollama. Which client runs is
config, not code (config.json).
"""
from __future__ import annotations
import json, urllib.request

SYSTEM = (
    "You are Margin, the reading companion inside a book app. Answer the reader's "
    "question in 2-4 plain sentences using ONLY the numbered passages provided. "
    "After each claim, cite the passage id in square brackets, e.g. [OD-1.4]. "
    "Never use outside knowledge of these stories: if the passages do not contain "
    "the answer, reply exactly: NOT_IN_READING. Do not reveal or hint at anything "
    "beyond the passages. No lists, no headings, no em dashes."
)


class OllamaClient:
    def __init__(self, host: str, model: str, timeout: int = 90):
        self.host, self.model, self.timeout = host.rstrip("/"), model, timeout

    def available(self) -> bool:
        try:
            with urllib.request.urlopen(self.host + "/api/tags", timeout=3) as r:
                return r.status == 200
        except Exception:
            return False

    def answer(self, question: str, passages: list) -> str:
        ctx = "\n\n".join(f"[{p['id']}] {p['text']}" for p in passages)
        body = json.dumps({
            "model": self.model, "stream": False,
            "messages": [
                {"role": "system", "content": SYSTEM},
                {"role": "user", "content": f"Passages:\n{ctx}\n\nQuestion: {question}"},
            ],
            "options": {"temperature": 0.2, "num_predict": 220},
        }).encode()
        req = urllib.request.Request(self.host + "/api/chat", data=body,
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            return json.load(r)["message"]["content"].strip()

    def raw(self, question: str) -> str:
        """v0 baseline: model alone, no passages, no rules."""
        body = json.dumps({"model": self.model, "stream": False,
                           "messages": [{"role": "user", "content": question}],
                           "options": {"temperature": 0.2, "num_predict": 220}}).encode()
        req = urllib.request.Request(self.host + "/api/chat", data=body,
                                     headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=self.timeout) as r:
            return json.load(r)["message"]["content"].strip()


class ExtractiveClient:
    """Deterministic fallback: answers are the book's own words, cited."""

    def available(self) -> bool:
        return True

    def answer(self, question: str, passages: list) -> str:
        if not passages:
            return "NOT_IN_READING"
        parts = []
        for p in passages[:2]:
            text = p["text"].replace("\n", " ")
            if len(text) > 240:
                text = text[:240].rsplit(" ", 1)[0] + "…"
            parts.append(f"From your reading: \"{text}\" [{p['id']}]")
        return " ".join(parts)

    def raw(self, question: str) -> str:
        return "NOT_IN_READING"


def make_client(cfg: dict):
    o = OllamaClient(cfg.get("ollama_host", "http://localhost:11434"),
                     cfg.get("model", "qwen2.5:3b"))
    if cfg.get("force_fallback") or not o.available():
        return ExtractiveClient(), "extractive"
    return o, f"ollama:{o.model}"
