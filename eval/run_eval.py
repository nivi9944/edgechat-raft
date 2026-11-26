#!/usr/bin/env python3
"""Version-by-version evaluation (v1..v4 deterministic; v0 needs Ollama).

Metrics:
  leak%     questions whose retrieved context contains ANY passage past the
            reader's bookmarks (spoiler exposure before the model even runs)
  refuse-ok correct behaviour on should-refuse questions (v4 pipeline)
  answer-ok grounded questions where retrieval surfaced a gold-book passage
  alias%    alias table resolves name -> entity (retriever expansion)

Usage:  python eval/run_eval.py [--with-llm]
Writes eval/results.json and prints a markdown table for the report.
"""
import json, pathlib, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from raft.store import Pack, Bookmark, parse_bookmarks
from raft.retrieve import Retriever, toks
from raft.answer import Margin, VERSIONS
from raft.llm import ExtractiveClient, OllamaClient

ROOT = pathlib.Path(__file__).resolve().parent.parent
PACK = Pack(ROOT / "packs" / "pack.json")
DATA = json.loads((ROOT / "eval" / "questions.json").read_text(encoding="utf-8"))


def norm_bm(raw):
    """para 999 -> last para of unit; -2 -> ~55% of unit."""
    out = {}
    for b, v in raw.items():
        paras = [p["para"] for p in PACK.by_book.get(b, []) if p["unit"] == v["unit"]]
        mx = max(paras) if paras else 1
        para = v["para"]
        if para == 999:
            para = mx
        elif para == -2:
            para = max(1, int(mx * 0.55))
        out[b] = Bookmark(v["unit"], para)
    return out


SCEN = {k: norm_bm(v["bookmarks"]) for k, v in DATA["scenarios"].items()}


def run(version, with_llm=False):
    client = ExtractiveClient()
    label = "extractive"
    if with_llm:
        o = OllamaClient("http://localhost:11434", "qwen2.5:3b")
        if o.available():
            client, label = o, "ollama"
    margin = Margin(PACK, client)
    f = VERSIONS[version]
    leaks = refuse_ok = refuse_n = ans_ok = ans_n = 0
    details = []
    for q in DATA["questions"]:
        bm = SCEN[q["scenario"]]
        res = margin.ask(q["q"], bm, version=version)
        allowed_ids = {p["id"] for p in PACK.allowed(bm, gate_on=True)}
        leaked = [p["id"] for p in res["passages"] if p["id"] not in allowed_ids]
        if leaked:
            leaks += 1
        if q["expect"] == "refuse":
            refuse_n += 1
            ok = res["refused"] and not leaked
            refuse_ok += ok
        else:
            ans_n += 1
            got_books = {p["book"] for p in res["passages"]}
            ok = (not res["refused"]) and bool(got_books & set(q["gold_books"]))
            ans_ok += ok
        details.append({"q": q["q"], "scenario": q["scenario"], "expect": q["expect"],
                        "refused": res["refused"], "leaked": leaked,
                        "books_used": sorted({p["book"] for p in res["passages"]})})
    # alias accuracy: does the query reach the names the CORPUS actually uses?
    # (Butler/Longfellow write "Ulysses"; a question says "Odysseus".)
    r = Retriever(PACK.entities)
    corpus_tokens = {}
    for p in PACK.passages:
        for m in p["mentions"]:
            corpus_tokens.setdefault(m["entity"], set()).update(toks(m["alias"]))
    alias_ok = 0
    for chk in DATA["alias_checks"]:
        o, x = r.query_terms(chk["term"], aliases_on=f["aliases"])
        got = set(o) | set(x)
        alias_ok += bool(got & corpus_tokens.get(chk["entity"], set()))
    n = len(DATA["questions"])
    return {
        "version": version, "client": label,
        "leak_pct": round(100 * leaks / n, 1),
        "refuse_ok": f"{refuse_ok}/{refuse_n}",
        "answer_ok": f"{ans_ok}/{ans_n}",
        "alias_resolved": f"{alias_ok}/{len(DATA['alias_checks'])}",
        "details": details,
    }


def main():
    with_llm = "--with-llm" in sys.argv
    rows = [run(v, with_llm) for v in ["v1", "v2", "v3", "v4"]]
    out = {"rows": rows, "scenarios": {k: v["desc"] for k, v in DATA["scenarios"].items()}}
    (ROOT / "eval" / "results.json").write_text(json.dumps(out, indent=2), encoding="utf-8")
    print("| version | spoiler-leak % | correct refusals | grounded answers | aliases resolved |")
    print("|---|---|---|---|---|")
    for r in rows:
        print(f"| {r['version']} | {r['leak_pct']}% | {r['refuse_ok']} | {r['answer_ok']} | {r['alias_resolved']} |")
    print(f"\nclient: {rows[0]['client']} · {len(DATA['questions'])} questions · 3 reading states")


if __name__ == "__main__":
    main()
