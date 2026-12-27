"use strict";

// The sums behind compare.js. A row is one model's answer to one meal:
//
//   { meal, group: "phone" | "weighed" | "typed", truth: { kcal, … },
//     guess: { kcal, … } | null, seconds, usage: { in, out }, … }
//
// `guess` is null when the model gave nothing the app could use.

const sum = (numbers) => numbers.reduce((total, n) => total + n, 0);

function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

const miss = (row, nutrient) =>
  Math.abs(row.guess[nutrient] - row.truth[nutrient]);

/**
 * How much was missed for every 100 really eaten. A big meal counts for more
 * than a snack, as it does in somebody's day.
 */
function missPer100(rows, nutrient = "kcal") {
  return (
    (100 * sum(rows.map((r) => miss(r, nutrient)))) /
    sum(rows.map((r) => r.truth[nutrient]))
  );
}

/** Above zero when the guesses run high, below when they run low. */
function lean(rows) {
  const truth = sum(rows.map((r) => r.truth.kcal));
  return (100 * (sum(rows.map((r) => r.guess.kcal)) - truth)) / truth;
}

const isWithin20 = (row) => miss(row, "kcal") <= 0.2 * row.truth.kcal;

/** Repeatable, so the same answers always print the same table. */
function seededRandom(seed) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * How much further off [rows] are than [best] on the same meals in the same
 * order, and the range that could be down to which meals were picked: the meals
 * are drawn again at random, thousands of times, and 95 in 100 of the gaps land
 * between `low` and `high`.
 */
function gapTo(best, rows, { draws = 5000 } = {}) {
  const random = seededRandom(1);
  const extra = rows.map((r, i) => miss(r, "kcal") - miss(best[i], "kcal"));
  const truth = rows.map((r) => r.truth.kcal);
  const gaps = Array.from({ length: draws }, () => {
    let extraDrawn = 0;
    let truthDrawn = 0;
    for (let i = 0; i < rows.length; i++) {
      const pick = Math.floor(random() * rows.length);
      extraDrawn += extra[pick];
      truthDrawn += truth[pick];
    }
    return (100 * extraDrawn) / truthDrawn;
  }).sort((a, b) => a - b);
  return {
    gap: (100 * sum(extra)) / sum(truth),
    low: gaps[Math.floor(0.025 * draws)],
    high: gaps[Math.floor(0.975 * draws)],
  };
}

module.exports = { gapTo, isWithin20, lean, median, miss, missPer100, sum };
