"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const Anthropic = require("@anthropic-ai/sdk");

const {
  SYSTEM_PROMPT,
  photoInput,
} = require("../src/gemini.js");
const { compare, readGuess, report } = require("../src/compare.js");
const { createModels, dollars } = require("../src/models.js");
const { gapTo, isWithin20, lean, missPer100 } = require("../src/score.js");

const row = (truth, guess) => ({ truth: { kcal: truth }, guess: { kcal: guess } });

const reply = (body) =>
  new Response(JSON.stringify(body), {
    headers: { "content-type": "application/json" },
  });

const answer = (kcal, protein = 10) =>
  JSON.stringify({ name: "Meal", kcal, protein, ingredients: [{ kcal }] });

/** Typed meals stand in for photos here: nothing to read from disk. */
const meals = (count) =>
  Array.from({ length: count }, (_, i) => ({
    id: `meal${i}`,
    group: i % 2 ? "phone" : "weighed",
    typed: `meal number ${i}`,
    truth: { kcal: 300 + 10 * i, protein: 10 },
  }));

/** Says whatever [guess] makes of the meal's real calories. */
function fakeModel(name, model, guess, usage = { in: 3000, out: 500 }) {
  return {
    name,
    model,
    ask: async ([part]) => {
      const i = Number(part.text.match(/meal number (\d+)/)[1]);
      return { text: guess(300 + 10 * i), status: "completed", usage };
    },
  };
}

async function run(list, models, options = {}) {
  const rows = [];
  const result = await compare(list, models, {
    maxDollars: 100,
    onRow: (r) => rows.push(r),
    wait: async () => {},
    ...options,
  });
  return { rows, ...result };
}

test("the sums match ones worked out by hand", () => {
  // 100 off on 500, and 60 off on 300: 160 missed of 800 eaten.
  const rows = [row(500, 600), row(300, 240)];
  assert.equal(missPer100(rows), 20);
  assert.equal(lean(rows), 5);
  assert.deepEqual(rows.map(isWithin20), [true, true]);
  assert.equal(isWithin20(row(500, 601)), false);
});

test("the gap between two models says whether it could be luck", () => {
  const truths = Array.from({ length: 100 }, (_, i) => 300 + i);
  const exact = truths.map((t) => row(t, t));
  const wayOff = truths.map((t) => row(t, 1.3 * t));
  const mixed = truths.map((t, i) => row(t, t + (i % 2 ? 100 : 0)));
  const mixedToo = truths.map((t, i) => row(t, t + (i % 2 ? 0 : 100)));

  assert.deepEqual(gapTo(exact, exact), { gap: 0, low: 0, high: 0 });
  const clear = gapTo(exact, wayOff);
  assert.ok(Math.abs(clear.gap - 30) < 0.01 && clear.low > 29);
  const luck = gapTo(mixed, mixedToo);
  assert.ok(luck.low < 0 && luck.high > 0);
});

test("Claude gets the same prompt and words, photo first", async () => {
  let sent;
  const claude = new Anthropic({
    apiKey: "test",
    fetch: async (_url, init) => {
      sent = JSON.parse(init.body);
      return reply({
        type: "message",
        role: "assistant",
        model: sent.model,
        stop_reason: "end_turn",
        content: [
          { type: "thinking", thinking: "", signature: "x" },
          { type: "text", text: answer(250) },
        ],
        usage: { input_tokens: 3156, output_tokens: 1188 },
      });
    },
  });
  const [, , low, medium] = createModels({ claude });
  const got = await low.ask(photoInput("QUJD"));

  assert.equal(got.text, answer(250));
  assert.equal(sent.model, "claude-haiku-5-5");
  assert.equal(sent.system, SYSTEM_PROMPT);
  assert.equal(sent.output_config.effort, "low");
  assert.equal("temperature" in sent, false);
  assert.deepEqual(sent.messages, [
    {
      role: "user",
      content: [
        {
          type: "image",
          source: { type: "base64", media_type: "image/jpeg", data: "QUJD" },
        },
        { type: "text", text: photoInput("QUJD")[1].text },
      ],
    },
  ]);
  await medium.ask(photoInput("QUJD"));
  assert.equal(sent.output_config.effort, "medium");
});

test("Gemini gets the same prompt, and pays for its thinking", async () => {
  const sent = [];
  const fetchImpl = async (_url, init) => {
    sent.push(JSON.parse(init.body));
    return reply({
      status: "completed",
      steps: [
        { type: "model_output", content: [{ type: "text", text: answer(250) }] },
      ],
      usage: {
        total_input_tokens: 2760,
        total_output_tokens: 300,
        total_thought_tokens: 50,
      },
    });
  };
  const [flash, lite] = createModels({ geminiKey: "test", fetchImpl });
  const got = await flash.ask(photoInput("QUJD"));
  await lite.ask(photoInput("QUJD"));

  assert.deepEqual(got.usage, { in: 2760, out: 350 });
  assert.deepEqual(
    sent.map((s) => [s.model, s.generation_config.thinking_level]),
    [
      ["gemini-3.8-flash", "low"],
      ["gemini-3.5-flash-lite", undefined],
    ],
  );
  assert.equal(dollars("gemini-3.8-flash", got.usage, "in2026").toFixed(6), "0.003383");
  assert.equal(dollars("gemini-3.8-flash", got.usage, "from2027").toFixed(6), "0.006765");
});

test("a reply the app can't use is no answer, never 0 kcal", () => {
  const photo = { photo: "x.jpg" };
  assert.equal(readGuess("Sorry, I can't tell.", photo).guess, null);
  assert.equal(readGuess("", photo).guess, null);
  assert.equal(readGuess('{"error":"No food"}', photo).guess, null);
  assert.equal(readGuess('{"kcal":0,"ingredients":[]}', photo).guess, null);

  const fenced = readGuess("```json\n" + answer(400) + "\n```", photo);
  assert.equal(fenced.guess.kcal, 400);
  assert.equal(fenced.addsUp, true);
  const wrongSum = '{"kcal":400,"ingredients":[{"kcal":100},{"kcal":200}]}';
  assert.equal(readGuess(wrongSum, photo).addsUp, false);
});

test("a perfect model scores 0 off, and one fixed guess doesn't", async () => {
  const { rows } = await run(meals(40), [
    fakeModel("perfect", "gemini-3.8-flash", (kcal) => answer(kcal)),
    fakeModel("fixed", "claude-haiku-5-5", () => answer(495)),
  ]);
  const line = report(rows)
    .split("\n")
    .find((l) => l.startsWith("calories off"));
  const [perfect, fixed, sameGuess] = line.match(/\d+\.\d/g).map(Number);
  assert.equal(perfect, 0);
  assert.ok(fixed > 15);
  assert.equal(fixed, sameGuess);
});

test("the cheapest model wins only when it's close enough", async () => {
  const best = fakeModel("dear", "gemini-3.8-flash", (kcal) => answer(kcal));
  const winner = async (cheap) =>
    report((await run(meals(40), [best, cheap])).rows).match(/By that rule: (.*)\./)[1];

  const cheap = (guess) => fakeModel("cheap", "claude-haiku-5-5", guess);
  assert.equal(await winner(cheap((kcal) => answer(1.03 * kcal))), "cheap");
  assert.equal(await winner(cheap((kcal) => answer(1.3 * kcal))), "dear");
  // Just as accurate, but one scan in ten comes back empty.
  assert.equal(
    await winner(cheap((kcal) => (kcal % 100 === 0 ? "Sorry." : answer(kcal)))),
    "dear",
  );
});

test("it stops short of the spending limit", async () => {
  // Each reply costs 3,000 × $0.10 + 1,400 × $0.50 per million: a tenth of a cent.
  const model = fakeModel("m", "claude-haiku-5-5", (kcal) => answer(kcal), {
    in: 3000,
    out: 1400,
  });
  const { spent, notAsked, rows } = await run(meals(140), [model], {
    maxDollars: 0.05,
  });
  assert.ok(spent <= 0.05 && spent > 0.035, `spent ${spent}`);
  assert.equal(rows.length + notAsked, 140);
});

test("a wrong key stops it at the first meal", async () => {
  let asked = 0;
  const locked = {
    name: "locked",
    model: "claude-haiku-5-5",
    ask: async () => {
      asked++;
      throw Object.assign(new Error("invalid key"), { status: 401 });
    },
  };
  await assert.rejects(run(meals(10), [locked]), /locked, meal0: invalid key/);
  assert.equal(asked, 1);
});

test("a busy server is asked again, and only the reply is timed", async () => {
  let asked = 0;
  const good = fakeModel("busy", "claude-haiku-5-5", (kcal) => answer(kcal));
  const busy = {
    ...good,
    ask: async (input) => {
      if (++asked < 3) throw Object.assign(new Error("busy"), { status: 429 });
      return good.ask(input);
    },
  };
  const { rows } = await run(meals(1), [busy], {
    wait: () => new Promise((done) => setTimeout(done, 60)),
  });
  assert.equal(rows[0].tries, 3);
  assert.ok(rows[0].seconds < 0.05, `timed ${rows[0].seconds}`);
});
