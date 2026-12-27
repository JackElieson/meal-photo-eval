"use strict";

// Asks Google Gemini about one meal. The request and the reply are kept apart
// from the rest so both are tested without a network.

const fs = require("node:fs");
const path = require("node:path");

// Every model gets these exact words.
const SYSTEM_PROMPT = fs
  .readFileSync(path.join(__dirname, "food_prompt.txt"), "utf8")
  .trim();

const URL = "https://generativelanguage.googleapis.com/v1beta/interactions";

// Pins the request and reply shape this file was written against.
const API_REVISION = "2026-05-20";

// Thinking counts towards this, so it is well above the 300 to 600 tokens the
// answer itself takes.
const MAX_OUTPUT_TOKENS = 4096;

function photoInput(imageBase64) {
  return [
    { type: "image", data: imageBase64, mime_type: "image/jpeg" },
    { type: "text", text: "Analyze this food image. Return only the JSON." },
  ];
}

function descriptionInput(description) {
  return [
    {
      type: "text",
      text:
        `Estimate nutrition for this meal description: ${description}. ` +
        "Return only the JSON.",
    },
  ];
}

/** The key goes in a header only, so it can't end up in a logged URL. */
function buildRequest({ apiKey, model, thinkingLevel, input }) {
  return {
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
      "Api-Revision": API_REVISION,
    },
    body: {
      model,
      system_instruction: SYSTEM_PROMPT,
      input,
      generation_config: {
        max_output_tokens: MAX_OUTPUT_TOKENS,
        ...(thinkingLevel && { thinking_level: thinkingLevel }),
      },
      response_format: { type: "text", mime_type: "application/json" },
      // Google keeps every request for weeks unless told not to.
      store: false,
    },
  };
}

/** The answer's text and token counts. "thought" steps are skipped. */
function readReply(reply) {
  const text = (Array.isArray(reply?.steps) ? reply.steps : [])
    .filter((s) => s?.type === "model_output" && Array.isArray(s.content))
    .flatMap((s) => s.content)
    .filter((c) => c?.type === "text" && typeof c.text === "string")
    .map((c) => c.text)
    .join("");
  const usage = reply?.usage ?? {};
  return {
    text,
    // "incomplete" is Google's "ran out of output tokens".
    status: String(reply?.status ?? "unknown"),
    usage: {
      in: usage.total_input_tokens,
      out: usage.total_output_tokens,
      thought: usage.total_thought_tokens,
    },
  };
}

/** No status means there was no answer at all: no connection, or a timeout. */
function geminiError(message, status) {
  const err = new Error(message);
  if (status !== undefined) err.status = status;
  return err;
}

/** Resolves to `readReply`'s shape, or throws an error carrying `.status`. */
async function askGemini({
  apiKey,
  model,
  thinkingLevel,
  input,
  timeoutMs,
  fetchImpl = fetch,
}) {
  // Our mistake, not an outage, so it is reported the way a wrong key would be.
  if (!apiKey) throw geminiError("GEMINI_API_KEY is not set", 401);
  const { headers, body } = buildRequest({
    apiKey,
    model,
    thinkingLevel,
    input,
  });
  const res = await fetchImpl(URL, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const raw = await res.text();
  let reply = null;
  try {
    reply = JSON.parse(raw);
  } catch (_e) {
    // Handled below.
  }
  if (!res.ok) {
    const e = reply?.error ?? {};
    throw geminiError(
      `Gemini ${res.status} ${e.code || e.status || ""}: ` +
        `${e.message || raw.slice(0, 200)}`,
      res.status,
    );
  }
  if (!reply) throw geminiError("Gemini returned a body that is not JSON");
  return readReply(reply);
}

module.exports = {
  API_REVISION,
  SYSTEM_PROMPT,
  URL,
  askGemini,
  buildRequest,
  descriptionInput,
  photoInput,
  readReply,
};
