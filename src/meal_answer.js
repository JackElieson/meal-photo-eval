"use strict";

// Reads a model's reply the way the app does.
//
// What it exists to prevent: a reply with nothing usable in it being taken for a
// meal of 0 kcal.

const NUTRIENTS = [
  "kcal",
  "protein",
  "carbs",
  "fat",
  "saturatedFat",
  "sugars",
  "fiber",
  "sodium",
];

/** Drops the ```json fence a model sometimes adds after being told not to. */
function stripJsonFences(text) {
  const t = (text || "").trim();
  if (!t.startsWith("```")) return t;
  const lines = t.split("\n");
  return lines.length > 2 ? lines.slice(1, -1).join("\n").trim() : t;
}

function wholeNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** True when the meal or any ingredient has at least one number above zero. */
function hasNutrition(meal) {
  if (!isObject(meal)) return false;
  const positive = (o) => NUTRIENTS.some((n) => Number(o[n]) > 0);
  const ingredients = Array.isArray(meal.ingredients) ? meal.ingredients : [];
  return positive(meal) || ingredients.some((i) => isObject(i) && positive(i));
}

const CONFIDENCE = ["high", "medium", "low"];

/** The least sure of [values]; anything unknown is ignored. */
function weakestConfidence(values) {
  const ranks = values.map((v) =>
    CONFIDENCE.indexOf(String(v || "").toLowerCase()),
  );
  return CONFIDENCE[Math.max(0, ...ranks)];
}

/**
 * Makes one meal of a list. Two cans, or a sandwich and a drink, can still come
 * back as one object each: every item becomes an ingredient, and the totals add
 * up. A list holding only an error stays that error.
 */
function mergeItems(items) {
  const objects = items.filter(isObject);
  const real = objects.filter((i) => !i.error);
  if (real.length === 0) return objects[0] ?? {};
  if (real.length === 1) return real[0];

  const joined = (field, separator, fallback) =>
    real
      .map((i) => i[field])
      .filter(Boolean)
      .join(separator) || fallback;
  const sum = (field) => real.reduce((s, i) => s + wholeNumber(i[field]), 0);

  return {
    id: joined("id", "+", "meal"),
    name: joined("name", " + ", "Meal"),
    brand: null,
    imageUrl: null,
    source: "photo",
    servingUnit: "meal",
    servingGrams: sum("servingGrams"),
    confidence: weakestConfidence(real.map((i) => i.confidence)),
    confidenceReason:
      real.map((i) => i.confidenceReason).find((r) => r && String(r).trim()) ||
      "",
    servings: [],
    ingredients: real.flatMap((item) => {
      const own = Array.isArray(item.ingredients)
        ? item.ingredients.filter(isObject)
        : [];
      if (own.length > 0) return own;
      return [
        {
          name: item.name || "Item",
          ...Object.fromEntries(
            ["servingGrams", ...NUTRIENTS].map((f) => [f, wholeNumber(item[f])]),
          ),
        },
      ];
    }),
    sourceFatsecretFoodId: null,
    sourceUpc: null,
    ...Object.fromEntries(NUTRIENTS.map((f) => [f, sum(f)])),
  };
}

/**
 * The meal in the AI's reply: `{ meal }`, or `{ reason, message }` when there is
 * none. The app shows `message` as it is for "not-food".
 */
function readAnswer(text, { typed = false } = {}) {
  const unreadable = {
    reason: "unreadable-answer",
    message: "The AI's reply could not be read.",
  };
  let meal;
  try {
    meal = JSON.parse(stripJsonFences(text));
  } catch (_e) {
    return unreadable;
  }
  if (Array.isArray(meal)) meal = mergeItems(meal);
  if (!isObject(meal)) return unreadable;

  // What the prompt tells the model to send when there is no food.
  if (meal.error) return { reason: "not-food", message: String(meal.error) };

  // All zeros would show up as a scan that worked. Water and black coffee are
  // the honest case, so the advice is never only "try another photo".
  if (!hasNutrition(meal)) {
    return {
      reason: "not-food",
      message:
        `We couldn't find any nutrition in that ${typed ? "meal" : "photo"}. ` +
        "If it's a zero-calorie item like water or plain coffee, add it " +
        "manually. Otherwise try " +
        `${typed ? "adding more detail" : "a clearer shot"}.`,
    };
  }
  return { meal };
}

module.exports = {
  hasNutrition,
  mergeItems,
  readAnswer,
  stripJsonFences,
  weakestConfidence,
};
