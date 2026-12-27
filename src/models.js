"use strict";

// The models compare.js asks, each with the same prompt and the same words.

const {
  SYSTEM_PROMPT,
  askGemini,
} = require("./gemini.js");

// Dollars per million tokens, [in, out]. Thinking is billed as output by both.
// https://ai.google.dev/gemini-api/docs/pricing
// https://platform.claude.com/docs/en/about-claude/pricing
const PRICES = {
  "gemini-3.8-flash": { in2026: [0.75, 3.75], from2027: [1.5, 7.5] },
  "gemini-3.5-flash-lite": { in2026: [0.3, 2.5], from2027: [0.3, 2.5] },
  "claude-haiku-5-5": { in2026: [0.1, 0.5], from2027: [0.1, 0.5] },
};

const TIMEOUT_MS = 60_000;

function dollars(model, usage, when) {
  const [input, output] = PRICES[model][when];
  return (usage.in * input + usage.out * output) / 1e6;
}

function gemini(name, { model, thinkingLevel }, { geminiKey, fetchImpl }) {
  return {
    name,
    model,
    ask: async (input) => {
      const { text, status, usage } = await askGemini({
        apiKey: geminiKey,
        model,
        thinkingLevel,
        input,
        timeoutMs: TIMEOUT_MS,
        fetchImpl,
      });
      return {
        text,
        status,
        usage: { in: usage.in, out: usage.out + (usage.thought ?? 0) },
      };
    },
  };
}

const claudeBlock = (part) =>
  part.type === "image"
    ? {
        type: "image",
        source: {
          type: "base64",
          media_type: part.mime_type,
          data: part.data,
        },
      }
    : { type: "text", text: part.text };

function haiku(name, effort, { claude }) {
  const model = "claude-haiku-5-5";
  return {
    name,
    model,
    ask: async (input) => {
      const reply = await claude.messages.create(
        {
          model,
          system: SYSTEM_PROMPT,
          messages: [{ role: "user", content: input.map(claudeBlock) }],
          output_config: { effort },
          // Thinking counts towards this; the answer itself is about 600.
          max_tokens: 16_000,
        },
        // compare.js does the retrying, to keep waits out of the timings.
        { timeout: TIMEOUT_MS, maxRetries: 0 },
      );
      return {
        text: reply.content
          .filter((block) => block.type === "text")
          .map((block) => block.text)
          .join(""),
        status: reply.stop_reason,
        usage: {
          in: reply.usage.input_tokens,
          out: reply.usage.output_tokens,
        },
      };
    },
  };
}

/** Two settings for each company, so neither gets more shots at a good score. */
function createModels(connections) {
  return [
    gemini(
      "Gemini 3.8 Flash",
      { model: "gemini-3.8-flash", thinkingLevel: "low" },
      connections,
    ),
    gemini(
      "Gemini 3.5 Flash-Lite",
      { model: "gemini-3.5-flash-lite" },
      connections,
    ),
    haiku("Haiku 5.5, low", "low", connections),
    haiku("Haiku 5.5, medium", "medium", connections),
  ];
}

module.exports = { PRICES, createModels, dollars };
