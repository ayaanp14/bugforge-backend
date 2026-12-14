import type Anthropic from "@anthropic-ai/sdk";
import type { Usage } from "../../services/interview-ai.js";

/**
 * The pure half of the Claude provider (lib/ai/claude.ts): turning the
 * site's chat-shaped prompts into a Messages request, choosing the model per
 * task, and pricing what came back. Kept free of the SDK client so it can be
 * pinned by claude-request.test.ts without a key.
 */

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/** The jobs the site gives a model. Each can be pointed at its own model. */
export type AITask = "assistant" | "tutor" | "review" | "resume";

/**
 * Each task on the cheapest model that does it well — the owner's call,
 * 2026-12-15, after the first cut put everything on Opus:
 * - assistant: Haiku 5.5 ($0.10 / $0.50 per million). It answers from the
 *   briefing it is handed, in a few sentences; the scope rules do the rest.
 * - tutor: Sonnet 5.5 ($2 / $10). The rung ladder and reading a student's
 *   code need judgement Haiku does not hold to as well.
 * - review: Sonnet 5.5. The volume job — one per failed submission.
 * - resume: Opus 5.5 ($4 / $20). Rare, and the rewrites must not invent.
 */
export const DEFAULT_CLAUDE_MODELS: Record<AITask, string> = {
  assistant: "claude-haiku-5-5",
  tutor: "claude-sonnet-5-5",
  review: "claude-sonnet-5-5",
  resume: "claude-opus-5-5",
};

/**
 * `CLAUDE_<TASK>_MODEL`, then `CLAUDE_MODEL` (every task at once), then the
 * task's default above. Separate names from the Nemotron overrides
 * (TUTOR_MODEL, ASSISTANT_MODEL, RESUME_MODEL): a deployment may still carry
 * an NVIDIA model id in those, and sending one to Anthropic is a 400.
 */
export function claudeModelFor(task: AITask, env: Record<string, string | undefined> = process.env): string {
  return env[`CLAUDE_${task.toUpperCase()}_MODEL`] || env["CLAUDE_MODEL"] || DEFAULT_CLAUDE_MODELS[task];
}

/**
 * Models that take a `role: "system"` message inside `messages`. Claude
 * Sonnet 5 and the 4.x line before Opus 4.8 answer it with a 400, so for them
 * the note is folded into the user's turn instead.
 */
export function takesMidConversationSystem(model: string): boolean {
  return /^claude-(opus-5|opus-4-8|sonnet-5-5|haiku-5-5|fable-|mythos-)/.test(model);
}

/**
 * Models the server-side refusal fallback accepts in its `"default"` form.
 * Haiku 5.5 has none; on older models the parameter is not offered.
 */
export function takesServerFallback(model: string): boolean {
  return /^claude-(opus-5|sonnet-5-5|fable-5|mythos-5)/.test(model);
}

export interface ClaudePrompt {
  system: Anthropic.Beta.BetaTextBlockParam[];
  messages: Anthropic.Beta.BetaMessageParam[];
}

/**
 * The site's prompts are OpenAI-shaped: system messages anywhere. Claude
 * takes the leading ones as the top-level `system` and allows one later only
 * right after a user turn. Every caller here puts its late notes (the
 * tutor's rung reminder, the assistant's scope reminder) just before the
 * student's message, *so that they are the last thing read* — moving them to
 * just after it keeps that, and is where the API allows them.
 *
 * - Leading system messages become `system` blocks, in order; `extraSystem`
 *   (the JSON reply rule) is appended after them. The first and last blocks
 *   carry cache breakpoints: the system is the stable prefix of every turn
 *   of a tutor or assistant conversation.
 * - A later system message waits for the next user message and is sent
 *   right after it (several are joined). On a model that refuses that, it is
 *   folded into the user's turn as a second text block instead.
 * - One left over with no user message after it joins the top-level system.
 * - The conversation must open with a user turn; a history that opens with
 *   the model's reply gets a placeholder user turn before it.
 */
export function toClaudePrompt(messages: ChatMessage[], model: string, extraSystem?: string): ClaudePrompt {
  const systemTexts: string[] = [];
  let i = 0;
  for (; i < messages.length && messages[i]!.role === "system"; i++) systemTexts.push(messages[i]!.content);

  const midSystem = takesMidConversationSystem(model);
  const out: Anthropic.Beta.BetaMessageParam[] = [];
  let pending: string[] = [];
  for (; i < messages.length; i++) {
    const m = messages[i]!;
    if (m.role === "system") {
      pending.push(m.content);
      continue;
    }
    if (m.role === "user" && pending.length) {
      const note = pending.join("\n\n");
      pending = [];
      if (midSystem) {
        out.push({ role: "user", content: m.content });
        out.push({ role: "system", content: note });
      } else {
        out.push({ role: "user", content: [{ type: "text", text: m.content }, { type: "text", text: note }] });
      }
      continue;
    }
    // An assistant turn after pending notes would put a system message after
    // the model's reply, which the API refuses; the notes go to the top.
    if (pending.length) {
      systemTexts.push(...pending);
      pending = [];
    }
    out.push({ role: m.role, content: m.content });
  }
  systemTexts.push(...pending);
  if (extraSystem) systemTexts.push(extraSystem);

  if (out[0]?.role !== "user") out.unshift({ role: "user", content: "(The conversation so far follows.)" });

  const system: Anthropic.Beta.BetaTextBlockParam[] = systemTexts.filter((t) => t.trim()).map((text) => ({ type: "text", text }));
  // Two breakpoints of the four allowed: the first block (the assistant's
  // core, identical for every reader) and the whole system (what the next
  // turn of the same conversation reuses).
  for (const block of new Set([system[0], system[system.length - 1]])) if (block) block.cache_control = { type: "ephemeral" };
  return { system, messages: out };
}

/**
 * US dollars per million tokens: input, output, cache read, cache write
 * (5-minute, 1.25 × input). Opus 5.5's figures stand in for a model not
 * listed, so a cost is never reported as zero.
 */
const PRICES: Array<[RegExp, { input: number; output: number; cacheRead: number; cacheWrite: number }]> = [
  [/^claude-opus-5-5/, { input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }],
  [/^claude-opus-5/, { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 }],
  [/^claude-sonnet-5/, { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
  [/^claude-haiku-5-5/, { input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 }],
];
const FALLBACK_PRICE = PRICES[0]![1];

/**
 * Claude's usage in the site's `Usage` shape. `input_tokens` excludes the
 * cached parts, so the prompt is the sum of the three; thinking is inside
 * `output_tokens` and is not reported apart. Dollars per million tokens are
 * micro-dollars per token, so the rates multiply straight into `costMicros`.
 */
export function claudeUsage(
  model: string,
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null },
): Usage {
  const price = PRICES.find(([re]) => re.test(model))?.[1] ?? FALLBACK_PRICE;
  const read = usage.cache_read_input_tokens ?? 0;
  const written = usage.cache_creation_input_tokens ?? 0;
  return {
    promptTokens: usage.input_tokens + read + written,
    cachedTokens: read,
    completionTokens: usage.output_tokens,
    reasoningTokens: 0,
    costMicros: Math.round(usage.input_tokens * price.input + read * price.cacheRead + written * price.cacheWrite + usage.output_tokens * price.output),
  };
}
