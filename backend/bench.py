"""Run the evaluation set against the local model and print a Markdown results table.

Usage (from the backend folder): python bench.py [model]
Each question is checked with a regular expression against the final "Answer:" line
(or the whole answer for questions marked check_whole_answer). A pass means the expected
result appears; it does not prove the explanation is correct.
"""
from __future__ import annotations

import json
import re
import sys
import threading
from pathlib import Path

from study_backend import config, hardware, models, solver
from study_backend.ollama_client import OllamaClient

EVALS = Path(__file__).resolve().parents[1] / "evals" / "questions.json"


def final_answer(text: str) -> str:
    idx = text.rfind("Answer:")
    return text[idx:] if idx >= 0 else text


def main() -> None:
    cfg = config.load()
    client = OllamaClient(cfg["ollama_url"], timeout_s=cfg["timeout_s"])
    hw = hardware.detect(config.data_dir())
    model = sys.argv[1] if len(sys.argv) > 1 else models.choose_model(cfg, models.list_models(client), hw["ram_total_gb"])[0]
    print(f"Machine: {hw['cpu']}, {hw['ram_total_gb']} GB RAM ({hw['ram_available_gb']} GB free at start), "
          f"GPU: {', '.join(g['name'] for g in hw['gpus']) or 'none'}")
    print(f"Model: {model}, think={cfg['think']}, num_ctx={cfg['num_ctx']}\n")
    print("| Question | Pass | Seconds | First Token (s) | Tokens/s | GPU Share |")
    print("| :---- | :---- | :---- | :---- | :---- | :---- |")
    passed = 0
    questions = json.loads(EVALS.read_text(encoding="utf-8"))
    for q in questions:
        msgs = solver.build_messages(q["question"], "", [])
        r = solver.solve(client, model, msgs, num_ctx=cfg["num_ctx"], think=cfg["think"],
                         cancel=threading.Event(), emit=lambda *_: None)
        target = r["answer"] if q.get("check_whole_answer") else final_answer(r["answer"])
        ok = bool(re.search(q["expect"], target))
        passed += ok
        share = models.gpu_share(client, model)
        print(f"| {q['id']} | {'Yes' if ok else 'No'} | {r['seconds']} | {r['first_token_seconds']} | "
              f"{r['tokens_per_second']} | {share if share is not None else '?'} |", flush=True)
    print(f"\nPassed {passed} of {len(questions)}.")


if __name__ == "__main__":
    main()
