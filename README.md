# Meal photo eval

This measures how well AI models read the calories in a photo of a meal, and what each answer costs. I wrote it to pick the model for a food tracking app.

The hard part of a question like this is not calling the models. It is knowing if a cheaper model is really worse, or if it only got a harder set of photos. This README covers the test set, how the scoring works, the results, and how to run it.

## The test set

There are 140 meals, picked with a fixed seed so the set can be rebuilt.

| Group | Meals | Where the right answer comes from |
|---|---|---|
| Phone photos | 60 | The January Food Benchmark. A person checked the calories, but nobody weighed the food. |
| Weighed plates | 60 | Google's Nutrition5k. Every ingredient was on a scale. |
| Typed meals | 20 | Labels, published menus and USDA figures. |

The photos are not in this repository, and `data/photos.py` downloads them. [Nutrition5k](https://github.com/google-research-datasets/Nutrition5k) is under CC BY 4.0. The [January Food Benchmark](https://github.com/January-ai/food-scan-benchmarks) is in an MIT repository that does not name a separate license for its photos, so check with them before you reuse those. The saved results include the calorie labels from both.

## How it scores

- **Every model gets the same meals and the same prompt.** Accuracy only counts meals that every model could read, so skipping the hard ones does not help a model.
- **The rule was set before the first run.** The cheapest model wins unless it is more than 5 calories per 100 further off than the best one, or fails more than 2 extra scans in 100.
- **The gap comes with a range.** The meals are drawn again at random 5,000 times. If the range crosses the limit, the verdict is "not settled" instead of a winner.
- **There is a baseline with no skill.** It guesses the same middling number for every photo. A model that cannot beat it has learned nothing from the picture.
- **An unreadable answer is a failure.** It never counts as a meal with 0 calories.

It also has a spending limit. The first meal is sent alone, so a wrong key fails for under a cent. After that it stops before it would pass the limit.

## Results

I ran this on December 27, 2026. All four models were sent all 140 meals, for $1.14 in total. Accuracy is measured on the 118 photos that every model could read.

| | Gemini 3.8 Flash | Gemini 3.5 Flash-Lite | Haiku 5.5, low effort | Haiku 5.5, medium effort | Same guess every time |
|---|---|---|---|---|---|
| Calories off, per 100 eaten | **23.7** | 26.6 | 33.2 | 35.0 | 39.3 |
| Phone photos | 22.2 | 23.4 | 27.6 | 29.0 | |
| Weighed plates | 25.6 | 30.5 | 40.3 | 42.5 | |
| Photos within 20% of the truth | 51% | 41% | 40% | 36% | 32% |
| Further off than the best (95% range) | | 0.6 to 5.3 | 4.8 to 14.4 | 5.8 to 17.2 | |
| Cost of 1,000 scans | $4.50 | $2.35 | **$1.03** | $1.29 | |
| Cost from January 1, 2027 | $9.00 | $2.35 | **$1.03** | $1.29 | |
| Usual wait | 4.3 s | **1.8 s** | 3.2 s | 6.8 s | |
| No usable answer | 0% | 0% | 1.4% | 0% | |
| Verdict | most accurate | not settled | not settled | too far off | |

By the rule, the answer is Gemini 3.8 Flash. This is what I take from it:

- **Flash-Lite almost won.** Its range ends at 5.3 and the limit was 5. It costs about a quarter as much from January and answers in less than half the time, so it is the one to test again with more photos.
- **More thinking did not help Haiku.** Medium effort took twice as long as low and was no more accurate.
- **No model is good at this yet.** The best one is off by about 24 calories in every 100, and only half of its answers land within 20%. Because of this, an app has to let people correct the numbers.
- **Typed meals are much easier.** Every model was within about 5 per 100 on those. Most of the error comes from judging how much food is in the picture.

There are limits. This is one run, the phone photos were never weighed, and the prompt was tuned on a different model. The table and every reply are in [results](results).

## Tuning the prompt

Before comparing models, I measured the prompt on the 20 typed meals with a local model (Qwen 3.8 27B).

| | Before | After |
|---|---|---|
| Within 15% of the real calories | 17 of 20 | 19 of 20 |
| Average miss, calories | 5% | 3% |
| Average miss, fat | 21% | 19% |
| Four tablespoons of ranch | 31% low | 8% high |

One of the "before" meals came back as an answer that could not be read, and it counts as a miss in the first row only.

These numbers have a real limit. I tuned the prompt on the same 20 meals, and several of its examples are foods from that list, including the ranch dressing. This shows that the prompt fixed the problems I found. It does not show how it does on new meals, which is why the photo test uses a separate set. The full output is in [results](results).

## Run it

You need Node 22 or newer, Python 3 and a Mac, because the photos are resized with `sips`.

```bash
npm install
npm test                            # no keys and no network needed
python3 data/photos.py              # downloads about 270 MB, once
export GEMINI_API_KEY=... ANTHROPIC_API_KEY=...
node src/compare.js --max-dollars 2
```

Every reply is saved, so `node src/compare.js --rescore results/2026-12-27T221854.jsonl` prints the table again for free.

## Built with

I built this with [Claude Code](https://claude.com/claude-code). The code is under the [MIT License](LICENSE).
