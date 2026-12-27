"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  SYSTEM_PROMPT,
  URL,
  askGemini,
  descriptionInput,
  photoInput,
} = require("../src/gemini.js");

const REPLY = {
  status: "completed",
  steps: [
    { type: "thought", content: [{ type: "text", text: "Two eggs, so…" }] },
    { type: "model_output", content: [{ type: "text", text: '{"kcal":' }] },
    { type: "model_output", content: [{ type: "text", text: "140}" }] },
  ],
  usage: {
    total_input_tokens: 1500,
    total_output_tokens: 400,
    total_thought_tokens: 90,
  },
};

/** A fetch that answers with [body] and remembers what it was asked. */
function fakeFetch(body, status = 200) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, ...init, body: JSON.parse(init.body) });
    return new Response(
      typeof body === "string" ? body : JSON.stringify(body),
      { status },
    );
  };
  return { calls, fetchImpl };
}

const ask = (over) =>
  askGemini({
    apiKey: "secret-key",
    model: "gemini-3.8-flash",
    thinkingLevel: "low",
    input: photoInput("/9j/AAAA"),
    timeoutMs: 1000,
    ...over,
  });

test("sends the photo with the prompt, and asks Google not to keep it", async () => {
  const { calls, fetchImpl } = fakeFetch(REPLY);
  await ask({ fetchImpl });
  const [{ url, headers, body }] = calls;
  assert.equal(url, URL);
  assert.equal(body.system_instruction, SYSTEM_PROMPT);
  assert.deepEqual(body.input[0], {
    type: "image",
    data: "/9j/AAAA",
    mime_type: "image/jpeg",
  });
  assert.equal(body.store, false);
  assert.equal(body.generation_config.thinking_level, "low");
  assert.equal(headers["x-goog-api-key"], "secret-key");
  assert.ok(!JSON.stringify([url, body]).includes("secret-key"));
});

test("a typed meal goes as text, with no picture", async () => {
  const { calls, fetchImpl } = fakeFetch(REPLY);
  await ask({ fetchImpl, input: descriptionInput("2 eggs and toast") });
  const { input } = calls[0].body;
  assert.equal(input.length, 1);
  assert.match(input[0].text, /meal description: 2 eggs and toast\./);
});

test("a model with no thinking level set is left to its own", async () => {
  const { calls, fetchImpl } = fakeFetch(REPLY);
  await ask({ fetchImpl, thinkingLevel: undefined });
  assert.ok(!("thinking_level" in calls[0].body.generation_config));
});

test("reads the answer and leaves the thinking out", async () => {
  const { fetchImpl } = fakeFetch(REPLY);
  assert.deepEqual(await ask({ fetchImpl }), {
    text: '{"kcal":140}',
    status: "completed",
    usage: { in: 1500, out: 400, thought: 90 },
  });
});

test("an error keeps its status, and never carries the key", async () => {
  const { fetchImpl } = fakeFetch(
    { error: { code: "invalid_argument", message: "bad image" } },
    400,
  );
  await assert.rejects(ask({ fetchImpl }), (err) => {
    assert.equal(err.status, 400);
    assert.match(err.message, /bad image/);
    assert.ok(!err.message.includes("secret-key"));
    return true;
  });
});

test("a web page in place of an answer counts as no answer", async () => {
  const { fetchImpl } = fakeFetch("<html>hello</html>");
  await assert.rejects(ask({ fetchImpl }), (err) => err.status === undefined);
});

test("a slow model is given up on", async () => {
  const fetchImpl = (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  // AbortSignal.timeout doesn't keep Node running by itself.
  const alive = setTimeout(() => {}, 5000);
  await assert.rejects(
    ask({ fetchImpl, timeoutMs: 20 }),
    (err) => err.name === "TimeoutError" && typeof err.status !== "number",
  );
  clearTimeout(alive);
});

test("without a key it fails like a wrong one, before calling Google", async () => {
  const { calls, fetchImpl } = fakeFetch(REPLY);
  await assert.rejects(ask({ fetchImpl, apiKey: "" }), { status: 401 });
  assert.equal(calls.length, 0);
});
