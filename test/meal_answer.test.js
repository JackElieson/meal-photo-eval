"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { readAnswer } = require("../src/meal_answer.js");

const read = (value, options) => readAnswer(JSON.stringify(value), options);

test("reads a meal, with or without a code fence", () => {
  const meal = { name: "Eggs", kcal: 140 };
  assert.deepEqual(read(meal), { meal });
  assert.deepEqual(
    readAnswer("```json\n" + JSON.stringify(meal) + "\n```"),
    { meal },
  );
});

test("nothing usable is a failure, never a meal of 0 kcal", () => {
  for (const text of ["", "  ", undefined, '{"kcal": 1', "sorry", "12", "null"]) {
    assert.equal(readAnswer(text).reason, "unreadable-answer", String(text));
  }
  for (const value of [{}, [], [1, 2], { name: "Air", kcal: 0, fat: 0 }]) {
    assert.equal(read(value).reason, "not-food", JSON.stringify(value));
  }
});

test("the model saying there is no food is passed on", () => {
  const none = { error: "No recognizable food detected" };
  assert.deepEqual(read(none), {
    reason: "not-food",
    message: "No recognizable food detected",
  });
  assert.equal(read([none]).message, "No recognizable food detected");
});

test("the advice for an empty answer fits what was sent", () => {
  assert.match(read({}).message, /that photo.*a clearer shot/);
  assert.match(read({}, { typed: true }).message, /that meal.*more detail/);
});

test("numbers on the ingredients alone are enough", () => {
  assert.ok(read({ kcal: 0, ingredients: [{ name: "Egg", kcal: 70 }] }).meal);
});

test("several items become one meal that adds up", () => {
  const { meal } = read([
    {
      name: "Burger",
      kcal: 500,
      protein: 25,
      confidence: "high",
      ingredients: [
        { name: "Bun", kcal: 150 },
        { name: "Patty", kcal: 350 },
      ],
    },
    { name: "Cola", kcal: "140", sugars: 39, confidence: "low" },
    { error: "a napkin" },
  ]);
  assert.equal(meal.name, "Burger + Cola");
  assert.equal(meal.kcal, 640);
  assert.equal(meal.sugars, 39);
  assert.equal(meal.confidence, "low");
  assert.deepEqual(
    meal.ingredients.map((i) => i.name),
    ["Bun", "Patty", "Cola"],
  );
  assert.equal(meal.ingredients[2].kcal, 140);
});
