#!/usr/bin/env node
"use strict";

// Which AI model should read a photo of a meal? Sends the same meals to each
// model with the same prompt, then prints what a scan costs next to how far off
// its calories are.
//
//   python3 data/photos.py                        the photos, once
//   npm install                                   once
//   node src/compare.js                           the test; stops at $1
//   node src/compare.js --rescore <results file>  free
//
// Keys come from GEMINI_API_KEY and ANTHROPIC_API_KEY. They are never printed.

const fs = require("node:fs");
const path = require("node:path");
const { parseArgs } = require("node:util");
const Anthropic = require("@anthropic-ai/sdk");

const {
  descriptionInput,
  photoInput,
} = require("./gemini.js");
const { readAnswer } = require("./meal_answer.js");
const { createModels, dollars } = require("./models.js");
const { gapTo, isWithin20, lean, median, missPer100, sum } = require("./score.js");

const PHOTOS = path.join(__dirname, "..", "data", "photos");
const RUNS = path.join(__dirname, "..", "results");

// Decided before the first run: the cheapest model wins, unless its calories are
// more than this much further off (per 100 eaten) than the most accurate one's,
// or it leaves this many more scans in 100 without an answer.
const CLOSE_ENOUGH = 5;
const EXTRA_FAILURES = 2;

// How long the app's server waits for a model before it gives up.
const SERVER_LIMIT_SECONDS = 12;

const pricesNow = () => (new Date().getFullYear() < 2027 ? "in2026" : "from2027");

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Tries again when that can help. Only the try that worked is timed. */
async function askPatiently(model, input, wait) {
  for (let tries = 1; ; tries++) {
    const startedAt = performance.now();
    try {
      const reply = await model.ask(input);
      return { ...reply, tries, seconds: (performance.now() - startedAt) / 1000 };
    } catch (err) {
      const refused =
        err.status >= 400 && err.status < 500 && ![408, 429].includes(err.status);
      if (refused || tries === 5) throw err;
      await wait(2 ** tries * 500 * (1 + Math.random()));
    }
  }
}

function inputFor(meal) {
  if (meal.typed) return descriptionInput(meal.typed);
  return photoInput(fs.readFileSync(path.join(PHOTOS, meal.photo), "base64"));
}

/** The numbers the app would show, or null where it would show an error. */
function readGuess(text, meal) {
  const { meal: answer, reason } = readAnswer(text, {
    typed: Boolean(meal.typed),
  });
  if (!answer) return { guess: null, reason };
  const number = (value) => Number(value) || 0;
  const guess = Object.fromEntries(
    ["kcal", "protein", "carbs", "fat"].map((n) => [n, number(answer[n])]),
  );
  const parts = Array.isArray(answer.ingredients) ? answer.ingredients : [];
  const fromParts = sum(parts.map((part) => number(part?.kcal)));
  return {
    guess,
    addsUp: Math.abs(fromParts - guess.kcal) <= 0.05 * guess.kcal,
  };
}

/**
 * Asks every model about every meal, a few meals at a time. Stops before
 * [maxDollars], or once three replies couldn't be had at all.
 */
async function compare(
  meals,
  models,
  { maxDollars, onRow = () => {}, atOnce = 10, wait = sleep },
) {
  const queue = [...meals];
  const failures = [];
  let spent = 0;
  let dearestMeal = 0;
  let asking = 0;

  const askAll = async (meal) => {
    const input = inputFor(meal);
    let cost = 0;
    asking++;
    await Promise.all(
      models.map(async (model) => {
        try {
          const reply = await askPatiently(model, input, wait);
          cost += dollars(model.model, reply.usage, pricesNow());
          onRow({
            meal: meal.id,
            group: meal.group,
            truth: meal.truth,
            model: model.name,
            modelId: model.model,
            ...readGuess(reply.text, meal),
            ...reply,
          });
        } catch (err) {
          failures.push(`${model.name}, ${meal.id}: ${err.message}`);
        }
      }),
    );
    asking--;
    spent += cost;
    dearestMeal = Math.max(dearestMeal, cost);
  };

  // One meal alone, so a wrong key or model name shows up for under a cent.
  await askAll(queue.shift());
  if (failures.length > 0) throw new Error(failures.join("\n"));

  const worker = async () => {
    while (
      queue.length > 0 &&
      failures.length < 3 &&
      spent + (asking + 1) * dearestMeal <= maxDollars
    ) {
      await askAll(queue.shift());
    }
  };
  await Promise.all(Array.from({ length: atOnce }, worker));
  return { spent, failures, notAsked: queue.length };
}

/** Everything the table needs about one model, over [meals]. */
function describe(rows, name, meals, scored) {
  const mine = new Map(
    rows.filter((r) => r.model === name).map((r) => [r.meal, r]),
  );
  const all = meals.map((id) => mine.get(id));
  const good = scored.map((id) => mine.get(id));
  const phone = all.filter((r) => r.group === "phone");
  const cost = (when) =>
    (1000 * sum(phone.map((r) => dollars(r.modelId, r.usage, when)))) /
    phone.length;
  return {
    name,
    all,
    good,
    photos: good.filter((r) => r.group !== "typed"),
    costNow: cost(pricesNow()),
    costFrom2027: cost("from2027"),
    failed: (100 * all.filter((r) => !r.guess).length) / all.length,
  };
}

function report(rows) {
  const names = [...new Set(rows.map((r) => r.model))];
  const ids = [...new Set(rows.map((r) => r.meal))].sort();
  const replies = (id) => rows.filter((r) => r.meal === id);
  // Only meals every model replied to, and for accuracy only those every model
  // could read: skipping the hard ones must not make a model look better.
  const meals = ids.filter((id) => replies(id).length === names.length);
  const scored = meals.filter((id) => replies(id).every((r) => r.guess));
  const models = names.map((n) => describe(rows, n, meals, scored));

  // What no skill at all scores: the same middling number for every photo.
  const middling = median(models[0].photos.map((r) => r.truth.kcal));
  const sameGuess = models[0].photos.map((r) => ({
    ...r,
    guess: { kcal: middling },
  }));

  const best = models.reduce((a, b) =>
    missPer100(a.photos) <= missPer100(b.photos) ? a : b,
  );
  for (const m of models) {
    m.gap = m === best ? null : gapTo(best.photos, m.photos);
    const failsMore = m.failed - best.failed > EXTRA_FAILURES;
    m.verdict =
      m === best
        ? "most accurate"
        : failsMore
          ? "fails too often"
          : m.gap.high <= CLOSE_ENOUGH
            ? "close enough"
            : m.gap.low > CLOSE_ENOUGH
              ? "too far off"
              : "not settled";
  }

  const table = [];
  const line = (label, cell, last = "") =>
    table.push(
      label.padEnd(38) +
        models.map((m) => String(cell(m)).padStart(23)).join("") +
        String(last).padStart(23),
    );
  const group = (m, name) => m.good.filter((r) => r.group === name);
  const off = (list) => (list.length ? missPer100(list).toFixed(1) : "-");
  const share = (list, test) =>
    `${Math.round((100 * list.filter(test).length) / list.length)}%`;

  line("", (m) => m.name, "same guess every time");
  line("1,000 phone-photo scans, today", (m) => `$${m.costNow.toFixed(2)}`);
  line("  from 1 January 2027", (m) => `$${m.costFrom2027.toFixed(2)}`);
  line("calories off, per 100 eaten", (m) => off(m.photos), off(sameGuess));
  line("  phone photos", (m) => off(group(m, "phone")));
  line("  weighed plates", (m) => off(group(m, "weighed")));
  line("  typed meals (not counted above)", (m) => off(group(m, "typed")));
  line(
    "photos within 20% of the truth",
    (m) => share(m.photos, isWithin20),
    share(sameGuess, isWithin20),
  );
  line("guesses run high (+) or low (-)", (m) => {
    const by = lean(m.photos);
    return `${by > 0 ? "+" : ""}${by.toFixed(0)}%`;
  });
  line("protein off, per 100 g", (m) => missPer100(m.photos, "protein").toFixed(1));
  line("total matches its ingredients", (m) => share(m.good, (r) => r.addsUp));
  line("no usable answer", (m) => `${m.failed.toFixed(1)}%`);
  line("usual wait", (m) => `${median(m.all.map((r) => r.seconds)).toFixed(1)} s`);
  line(`over the server's ${SERVER_LIMIT_SECONDS} s limit`, (m) =>
    share(m.all, (r) => r.seconds > SERVER_LIMIT_SECONDS),
  );
  line("further off than the best, per 100", (m) =>
    m.gap
      ? `${m.gap.gap.toFixed(1)} (${m.gap.low.toFixed(1)} to ${m.gap.high.toFixed(1)})`
      : "-",
  );
  line("verdict", (m) => m.verdict);

  const winner = models
    .filter((m) => ["most accurate", "close enough"].includes(m.verdict))
    .reduce((a, b) => (a.costFrom2027 <= b.costFrom2027 ? a : b));
  const unsettled = models.filter(
    (m) => m.verdict === "not settled" && m.costFrom2027 < winner.costFrom2027,
  );
  return [
    `${best.photos.length} photos and ${scored.length - best.photos.length} ` +
      `typed meals that every model could read, of ${meals.length} asked.`,
    "",
    ...table.map((l) => l.trimEnd()),
    "",
    `The rule, set before the first run: the cheapest model wins, unless its ` +
      `calories are\nmore than ${CLOSE_ENOUGH} per 100 further off than the most ` +
      `accurate one's, or it leaves more than\n${EXTRA_FAILURES} more scans in ` +
      `100 without an answer.`,
    `By that rule: ${winner.name}.`,
    ...unsettled.map(
      (m) => `${m.name} is cheaper, but it would take more photos to be sure.`,
    ),
  ].join("\n");
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      "max-dollars": { type: "string", default: "1" },
      "at-once": { type: "string", default: "10" },
      only: { type: "string" },
      rescore: { type: "string" },
    },
  });

  let file = options.rescore;
  if (!file) {
    const list = path.join(PHOTOS, "meals.json");
    if (!fs.existsSync(list)) {
      throw new Error("Run python3 data/photos.py first.");
    }
    const meals = JSON.parse(fs.readFileSync(list, "utf8"));
    const models = createModels({
      geminiKey: process.env.GEMINI_API_KEY,
      claude: new Anthropic(),
    });

    fs.mkdirSync(RUNS, { recursive: true });
    const startedAt = new Date().toISOString().slice(0, 19).replaceAll(":", "");
    file = path.join(RUNS, `${startedAt}.jsonl`);
    let replies = 0;
    const { spent, failures, notAsked } = await compare(
      meals.slice(0, options.only ? Number(options.only) : undefined),
      models,
      {
        maxDollars: Number(options["max-dollars"]),
        atOnce: Number(options["at-once"]),
        onRow: (row) => {
          fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
          if (++replies % 40 === 0) console.error(`${replies} replies`);
        },
      },
    );
    console.error(`$${spent.toFixed(3)} spent. Every reply is in ${file}`);
    if (notAsked > 0) console.error(`Stopped early: ${notAsked} meals not asked.`);
    for (const failure of failures) console.error(`No reply: ${failure}`);
  }
  const rows = fs.readFileSync(file, "utf8").trim().split("\n");
  console.log(report(rows.map((row) => JSON.parse(row))));
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}

module.exports = { compare, readGuess, report };
