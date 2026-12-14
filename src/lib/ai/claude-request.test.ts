import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { claudeModelFor, claudeUsage, takesServerFallback, toClaudePrompt, type ChatMessage } from "./claude-request.js";
import { ai } from "./provider.js";

/**
 * The Claude provider's request rules, without a key: where each of the
 * site's system messages lands, which model a task runs on, and what a call
 * cost. The live path is smoked by scratch/claude-smoke.mts.
 */

/** The tutor's and the assistant's shape: rules first, a note before the question. */
const TUTOR_SHAPE: ChatMessage[] = [
  { role: "system", content: "rules" },
  { role: "system", content: "problem" },
  { role: "user", content: "first question" },
  { role: "assistant", content: "first reply" },
  { role: "system", content: "work" },
  { role: "system", content: "reminder" },
  { role: "user", content: "second question" },
];

describe("toClaudePrompt", () => {
  it("lifts the leading system messages and sends a late note right after the user's turn", () => {
    const { system, messages } = toClaudePrompt(TUTOR_SHAPE, "claude-opus-5-5");
    assert.deepEqual(system.map((b) => b.text), ["rules", "problem"]);
    assert.deepEqual(messages, [
      { role: "user", content: "first question" },
      { role: "assistant", content: "first reply" },
      { role: "user", content: "second question" },
      { role: "system", content: "work\n\nreminder" },
    ]);
  });

  it("folds the note into the user's turn on a model that refuses a mid-conversation system message", () => {
    const { messages } = toClaudePrompt(TUTOR_SHAPE, "claude-sonnet-5");
    assert.deepEqual(messages.at(-1), {
      role: "user",
      content: [
        { type: "text", text: "second question" },
        { type: "text", text: "work\n\nreminder" },
      ],
    });
    assert.ok(messages.every((m) => (m.role as string) !== "system"));
  });

  it("appends the JSON rule after the caller's system and marks the first and last blocks for the cache", () => {
    const { system } = toClaudePrompt([{ role: "system", content: "review rules" }, { role: "system", content: "context" }, { role: "user", content: "code" }], "claude-opus-5-5", "reply in JSON");
    assert.deepEqual(system.map((b) => b.text), ["review rules", "context", "reply in JSON"]);
    assert.deepEqual(system.map((b) => Boolean(b.cache_control)), [true, false, true]);
  });

  it("opens with a user turn even when the history opens with the model's reply", () => {
    const { messages } = toClaudePrompt([{ role: "system", content: "s" }, { role: "assistant", content: "hello" }, { role: "user", content: "hi" }], "claude-opus-5-5");
    assert.equal(messages[0]!.role, "user");
    assert.equal(messages[1]!.role, "assistant");
  });

  it("never puts a system message after the model's reply", () => {
    const { system, messages } = toClaudePrompt([{ role: "user", content: "q" }, { role: "system", content: "late" }, { role: "assistant", content: "a" }], "claude-opus-5-5");
    assert.deepEqual(messages.map((m) => m.role), ["user", "assistant"]);
    assert.deepEqual(system.map((b) => b.text), ["late"]);
  });
});

describe("claudeModelFor", () => {
  it("puts each task on its own default: Haiku for the assistant, Sonnet for the tutor and reviews, Opus for resumes", () => {
    assert.equal(claudeModelFor("assistant", {}), "claude-haiku-5-5");
    assert.equal(claudeModelFor("tutor", {}), "claude-sonnet-5-5");
    assert.equal(claudeModelFor("review", {}), "claude-sonnet-5-5");
    assert.equal(claudeModelFor("resume", {}), "claude-opus-5-5");
  });

  it("takes the task's own model, then CLAUDE_MODEL, then the default — never the Nemotron overrides", () => {
    assert.equal(claudeModelFor("tutor", { TUTOR_MODEL: "nvidia/nemotron" }), "claude-sonnet-5-5");
    assert.equal(claudeModelFor("tutor", { CLAUDE_MODEL: "claude-sonnet-5-5" }), "claude-sonnet-5-5");
    assert.equal(claudeModelFor("tutor", { CLAUDE_MODEL: "claude-sonnet-5-5", CLAUDE_TUTOR_MODEL: "claude-haiku-5-5" }), "claude-haiku-5-5");
  });

  it("offers the refusal fallback only where the API takes it", () => {
    assert.equal(takesServerFallback("claude-opus-5-5"), true);
    assert.equal(takesServerFallback("claude-sonnet-5-5"), true);
    assert.equal(takesServerFallback("claude-haiku-5-5"), false);
  });
});

describe("claudeUsage", () => {
  it("counts the cached parts into the prompt and prices each at its own rate", () => {
    const usage = claudeUsage("claude-opus-5-5", { input_tokens: 1_000, cache_read_input_tokens: 10_000, cache_creation_input_tokens: 2_000, output_tokens: 500 });
    assert.equal(usage.promptTokens, 13_000);
    assert.equal(usage.cachedTokens, 10_000);
    assert.equal(usage.completionTokens, 500);
    // $4 × 1k + $0.20 × 10k + $5 × 2k + $20 × 500, per million tokens, in micro-dollars.
    assert.equal(usage.costMicros, 4_000 + 2_000 + 10_000 + 10_000);
  });
});

describe("the provider choice", () => {
  const withEnv = (env: Record<string, string | undefined>, read: () => string) => {
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    try {
      return read();
    } finally {
      for (const [k, v] of Object.entries(saved)) v === undefined ? delete process.env[k] : (process.env[k] = v);
    }
  };

  it("is Claude with a key, Nemotron without one or when forced back", () => {
    assert.equal(withEnv({ ANTHROPIC_API_KEY: "k", AI_PROVIDER: undefined }, () => ai.name), "claude");
    assert.equal(withEnv({ ANTHROPIC_API_KEY: undefined, AI_PROVIDER: undefined }, () => ai.name), "nvidia");
    assert.equal(withEnv({ ANTHROPIC_API_KEY: "k", AI_PROVIDER: "nvidia" }, () => ai.name), "nvidia");
  });
});
