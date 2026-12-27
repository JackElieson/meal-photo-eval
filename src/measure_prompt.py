#!/usr/bin/env python3
"""Measures how far the food-analysis prompt's estimates sit from known values.

Runs a fixed set of meals with published nutrition through a local model
and reports the error. Run it before and after a prompt change on the same set, and
the difference is the change's effect rather than an impression of it.

    python3 src/measure_prompt.py                 # the current prompt
    python3 src/measure_prompt.py --prompt x.txt  # a candidate prompt
    python3 src/measure_prompt.py --only ranch    # one item, for iterating

Text descriptions only, on purpose. A photo adds a second error — how much is
on the plate — that the prompt can shift but not fix. Text isolates the part it
can: what the model believes a named food is worth.

Truth values are label or published-menu numbers. Labels are legally allowed
±20%, so the signal is direction and size of the miss, not the last digit.
"""

import argparse
import json
import os
import statistics
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENDPOINT = os.environ.get("ENDPOINT", "http://localhost:11434/v1/chat/completions")
MODEL = os.environ.get("MODEL", "qwen3.8:27b")
PROMPT = ROOT / "src/food_prompt.txt"

# Chosen to span the failure modes worth knowing about: plain whole foods, fats and
# dressings, restaurant items with published menus, drinks, and composite plates.
# Fat is the diagnostic: 9 kcal a gram, and the thing most easily left out.
CASES = [
    (m["id"], m["text"], m["kcal"], m["fat"], m["source"])
    for m in json.loads((ROOT / "data/typed_meals.json").read_text())
]


def load_prompt(path: Path | None) -> str:
    return (path or PROMPT).read_text().strip()


def user_text(description: str) -> str:
    return (f"Estimate nutrition for this meal description: {description}. "
            "Return only the JSON.")


def ask(system: str, description: str) -> dict:
    body = json.dumps({
        "model": MODEL,
        "messages": [
            {"role": "system", "content": system},
            {"role": "user", "content": user_text(description)},
        ],
        "temperature": 0,
        "max_tokens": 8192,
        "response_format": {"type": "json_object"},
    }).encode()
    req = urllib.request.Request(ENDPOINT, data=body,
                                 headers={"content-type": "application/json"})
    with urllib.request.urlopen(req, timeout=400) as r:
        d = json.load(r)
    text = d["choices"][0]["message"].get("content") or ""
    text = text.strip()
    if text.startswith("```"):
        text = "\n".join(text.split("\n")[1:-1]).strip()
    return json.loads(text)


def pct(model: float, truth: float) -> float:
    return (model - truth) / truth * 100


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--prompt", type=Path, help="candidate system prompt file")
    ap.add_argument("--only", help="run just the case with this key")
    ap.add_argument("--json", type=Path, help="write raw results here")
    args = ap.parse_args()

    system = load_prompt(args.prompt)
    cases = [c for c in CASES if not args.only or c[0] == args.only]

    print(f"prompt: {'current' if not args.prompt else args.prompt}  "
          f"({len(system)} chars)  model: {MODEL}\n")
    print(f"{'item':<10} {'truth':>6} {'model':>6} {'err':>7}   "
          f"{'fat':>5} {'model':>5} {'err':>7}   name the model gave")
    print("-" * 96)

    rows = []
    for key, desc, kcal_t, fat_t, _src in cases:
        t0 = time.time()
        try:
            out = ask(system, desc)
        except Exception as e:  # noqa: BLE001
            print(f"{key:<10} {kcal_t:>6} {'ERR':>6}   {str(e)[:60]}")
            continue
        kcal_m = float(out.get("kcal") or 0)
        fat_m = float(out.get("fat") or 0)
        ke = pct(kcal_m, kcal_t)
        fe = pct(fat_m, fat_t) if fat_t else float("nan")
        fe_s = f"{fe:+6.0f}%" if fat_t else "     -"
        print(f"{key:<10} {kcal_t:>6} {kcal_m:>6.0f} {ke:+6.0f}%   "
              f"{fat_t:>5} {fat_m:>5.0f} {fe_s}   {str(out.get('name'))[:36]}"
              f"  ({time.time()-t0:.0f}s)")
        rows.append({"key": key, "kcal_truth": kcal_t, "kcal_model": kcal_m,
                     "kcal_err_pct": ke, "fat_truth": fat_t, "fat_model": fat_m,
                     "fat_err_pct": None if not fat_t else fe,
                     "ingredients": out.get("ingredients")})

    if not rows:
        return
    errs = [r["kcal_err_pct"] for r in rows]
    fat_errs = [r["fat_err_pct"] for r in rows if r["fat_err_pct"] is not None]
    within = sum(1 for e in errs if abs(e) <= 15)
    low = sum(1 for e in errs if e < -15)
    high = sum(1 for e in errs if e > 15)
    print("-" * 96)
    print(f"calories  mean signed error {statistics.mean(errs):+.0f}%   "
          f"mean |error| {statistics.mean(abs(e) for e in errs):.0f}%   "
          f"within ±15%: {within}/{len(errs)}   low: {low}   high: {high}")
    if fat_errs:
        print(f"fat       mean signed error {statistics.mean(fat_errs):+.0f}%   "
              f"mean |error| {statistics.mean(abs(e) for e in fat_errs):.0f}%")

    if args.json:
        args.json.write_text(json.dumps(rows, indent=2))
        print(f"\nraw results → {args.json}")


if __name__ == "__main__":
    main()
