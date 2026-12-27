#!/usr/bin/env python3
"""Get the meals for compare.js, once: 60 phone photos, 60 weighed plates and
the 20 typed meals in typed_meals.json.

Phone photos are from the January Food Benchmark: everyday meals snapped in an
app, with calories a person checked. They look like what a food app is sent, but
nobody weighed the food. Weighed plates are from Google's Nutrition5k: canteen
dishes shot from above, every ingredient on a scale. The calories are right, the
photos are less like real ones. Nutrition5k is CC BY 4.0. January's
repository is MIT and names no separate license for its photos. Neither set goes
in git.

macOS only: it resizes with sips.

    python3 data/photos.py
"""

from __future__ import annotations

import csv
import io
import json
import random
import shutil
import subprocess
import tarfile
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT = HERE / "photos"
RAW = OUT / "raw"

JANUARY = ("https://january-food-image-dataset-public.s3.amazonaws.com/"
           "food-scan-benchmark-dataset.tar.gz")
NUTRITION5K = ("https://storage.googleapis.com/nutrition5k_dataset/"
               "nutrition5k_dataset")

PER_SET = 60
SEED = 20261223


def download(url: str, path: Path) -> Path:
    if not path.exists():
        part = path.with_suffix(".part")
        urllib.request.urlretrieve(url, part)
        part.rename(path)
    return path


def usable(truth: dict) -> bool:
    """A meal worth scanning, with a label that adds up. A side of 40 kcal turns
    a small miss into a huge percentage."""
    from_macros = 4 * truth["protein"] + 4 * truth["carbs"] + 9 * truth["fat"]
    return (truth["kcal"] >= 100
            and abs(from_macros - truth["kcal"]) <= 0.2 * truth["kcal"])


def shrink(raw: Path, name: str) -> str:
    """What the app does before it sends a photo: the short
    side down to 768 px, never up, as JPEG 85."""
    sizes = subprocess.run(
        ["sips", "-g", "pixelWidth", "-g", "pixelHeight", str(raw)],
        check=True, capture_output=True, text=True).stdout.split()
    width, height = int(sizes[-3]), int(sizes[-1])
    side = "--resampleWidth" if width <= height else "--resampleHeight"
    resize = [side, "768"] if min(width, height) > 768 else []
    subprocess.run(
        ["sips", "-s", "format", "jpeg", "-s", "formatOptions", "85", *resize,
         str(raw), "--out", str(OUT / name)],
        check=True, capture_output=True)
    return name


def phone_photos(rng: random.Random) -> list[dict]:
    archive = download(JANUARY, RAW / "january.tar.gz")
    with tarfile.open(archive) as tar:
        # The slash matters: the archive also has macOS's "._" twin of each file.
        table = next(m for m in tar
                     if m.name.endswith("/food_scan_bench_v1.csv"))
        rows = csv.DictReader(io.TextIOWrapper(tar.extractfile(table), "utf-8"))
        meals = [{
            "id": row["image_id"], "group": "phone", "name": row["meal_name"],
            "truth": {"kcal": float(row["total_calories"]),
                      "protein": float(row["total_protein"]),
                      "carbs": float(row["total_carbs"]),
                      "fat": float(row["total_fat"])},
        } for row in rows]
        chosen = {f"{m['id']}.jpg": m for m in rng.sample(
            [m for m in meals if usable(m["truth"])], PER_SET)}
        for member in tar:
            name = Path(member.name).name
            if name in chosen:
                (RAW / name).write_bytes(tar.extractfile(member).read())
    for name, meal in chosen.items():
        meal["photo"] = name
    return list(chosen.values())


def weighed_plates(rng: random.Random) -> list[dict]:
    split = download(f"{NUTRITION5K}/dish_ids/splits/depth_test_ids.txt",
                     RAW / "depth_test_ids.txt").read_text().split()
    dishes = {}
    for cafe in ("cafe1", "cafe2"):
        table = download(f"{NUTRITION5K}/metadata/dish_metadata_{cafe}.csv",
                         RAW / f"{cafe}.csv")
        for row in csv.reader(table.open(encoding="utf-8")):
            kcal, _grams, fat, carbs, protein = map(float, row[1:6])
            dishes[row[0]] = {
                "id": row[0], "group": "weighed",
                "name": ", ".join(row[7::7][:6]),
                "truth": {"kcal": kcal, "protein": protein, "carbs": carbs,
                          "fat": fat},
            }

    # Most dishes are one plate photographed again after each thing was added.
    # Scans under two minutes apart count as one plate, and its fullest is kept.
    plates: list[list[dict]] = []
    last = 0
    for dish_id in sorted(split, key=lambda d: int(d.split("_")[1])):
        at = int(dish_id.split("_")[1])
        if at - last >= 120:
            plates.append([])
        plates[-1].append(dishes[dish_id])
        last = at
    fullest = [max(p, key=lambda d: d["truth"]["kcal"]) for p in plates]
    chosen = rng.sample([d for d in fullest if usable(d["truth"])], PER_SET)

    def fetch(dish: dict) -> None:
        dish["photo"] = f"{dish['id']}.jpg"
        download(f"{NUTRITION5K}/imagery/realsense_overhead/{dish['id']}/rgb.png",
                 RAW / f"{dish['id']}.png")

    with ThreadPoolExecutor(8) as pool:
        list(pool.map(fetch, chosen))
    return chosen


def typed_meals() -> list[dict]:
    meals = json.loads((HERE / "typed_meals.json").read_text())
    return [{"id": m["id"], "group": "typed", "name": m["text"],
             "typed": m["text"], "truth": {"kcal": m["kcal"], "fat": m["fat"]}}
            for m in meals]


def main() -> None:
    RAW.mkdir(parents=True, exist_ok=True)
    print("downloading about 270 MB of photos")
    rng = random.Random(SEED)
    photos = phone_photos(rng) + weighed_plates(rng)
    with ThreadPoolExecutor(8) as pool:
        list(pool.map(lambda m: shrink(
            next(RAW.glob(f"{m['id']}.*")), m["photo"]), photos))

    # Shuffled, so a run that stops early at its spending limit has still seen a
    # fair mix.
    meals = photos + typed_meals()
    rng.shuffle(meals)
    (OUT / "meals.json").write_text(json.dumps(meals, indent=1))
    shutil.rmtree(RAW)
    print(f"{len(meals)} meals in {OUT}")


if __name__ == "__main__":
    main()
