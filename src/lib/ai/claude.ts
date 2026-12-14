import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { unfence } from "../../services/interview-ai.js";
import { claudeModelFor, claudeUsage, takesServerFallback, toClaudePrompt, type AITask, type ChatMessage } from "./claude-request.js";
import { AIStreamError, type AIJsonOptions, type AIProvider, type AIStreamOptions } from "./types.js";

/**
 * Claude, on the Anthropic API, for every model call the site makes except
 * the mock interviews (the written round stays on Nemotron in
 * services/interview-ai.ts, the voice round on Gemini Live) — the owner's
 * call, 2026-12-15. Chosen in provider.ts whenever ANTHROPIC_API_KEY is set.
 *
 * What differs from the Nemotron path, and why:
 * - Models per task (claude-request.ts `DEFAULT_CLAUDE_MODELS`): Haiku 5.5
 *   for the assistant, Sonnet 5.5 for the tutors and reviews, Opus 5.5 for
 *   the resume analyzer.
 * - Thinking is on by default on all three and counts against
 *   `max_tokens`, so each call gets `THINKING_ROOM` on top of the answer
 *   budget its caller chose; a 1,200-token tutor cap would otherwise be spent
 *   thinking and the reply cut off. Output is billed as used, not as capped.
 * - Effort is the speed dial instead: `low` for the two conversations a
 *   person watches arrive (tutor, assistant) — the first word matters more
 *   than depth there — and `medium` for the reviews and the resume.
 * - No `temperature`: Opus 5.5 answers any with a 400, Sonnet and Haiku 5.5
 *   any but the default. Callers still pass one for the Nemotron path; it is
 *   ignored here.
 * - JSON is asked for in the prompt and held by the caller's `coerce` + Zod,
 *   as on the Nemotron path, so every schema and guard keeps working
 *   unchanged. Structured outputs were not used: the site's schemas were
 *   written for prompt-stated JSON and the guards already repair drift.
 * - A policy refusal is re-run on a fallback model inside the same call
 *   (`fallbacks: "default"`, beta server-side-fallback-2026-07-01) on models
 *   that take it; a refusal that survives is an error, never an empty answer.
 * - The SDK retries 408/409/429/5xx/529 itself (MAX_RETRIES); a stream is
 *   also tried again while no word has reached the reader, the shape of the
 *   old loop, since an overload can arrive as a mid-stream error event.
 */

const MAX_RETRIES = 3;
const THINKING_ROOM: Record<"low" | "medium", number> = { low: 4_000, medium: 8_000 };
const EFFORT: Record<AITask, "low" | "medium"> = { assistant: "low", tutor: "low", review: "medium", resume: "medium" };
const JSON_TIMEOUT_MS = 180_000;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  // Lazily, so a process without a key still boots for everything else. A key
  // made outside any workspace is refused (400) unless each request names
  // one; a workspace-scoped key needs no ANTHROPIC_WORKSPACE_ID.
  const workspace = process.env["ANTHROPIC_WORKSPACE_ID"];
  client ??= new Anthropic({
    apiKey: process.env["ANTHROPIC_API_KEY"],
    maxRetries: MAX_RETRIES,
    ...(workspace ? { defaultHeaders: { "anthropic-workspace-id": workspace } } : {}),
  });
  return client;
}

function requestFor(task: AITask, messages: ChatMessage[], answerTokens: number, extraSystem?: string): Anthropic.Beta.MessageCreateParamsStreaming {
  const model = claudeModelFor(task);
  const effort = EFFORT[task];
  const { system, messages: turns } = toClaudePrompt(messages, model, extraSystem);
  const fallback = takesServerFallback(model);
  return {
    model,
    max_tokens: answerTokens + THINKING_ROOM[effort],
    system,
    messages: turns,
    output_config: { effort },
    stream: true,
    ...(fallback ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
  };
}

/** Whether a failure is the transient kind worth another attempt. */
function transient(err: unknown): boolean {
  if (err instanceof Anthropic.APIConnectionError) return true;
  if (err instanceof Anthropic.APIError) return err.status === undefined || err.status === 408 || err.status === 429 || err.status >= 500;
  return false;
}

/**
 * The reader only ever sees a 5xx (or 504 for our own deadline): the tutor
 * and assistant routes pass a status through, and a 401 from a bad key must
 * never read to the SPA as an expired session.
 */
function asStreamError(err: unknown): AIStreamError {
  if (err instanceof AIStreamError) return err;
  if (err instanceof Anthropic.APIUserAbortError) return new AIStreamError("The model took too long to answer.", 504);
  if (transient(err)) return new AIStreamError("The model is busy — try again.", 503);
  console.error("[ai:claude] request refused:", (err as Error).message?.slice(0, 300));
  return new AIStreamError("The model could not answer this request.", 502);
}

async function json<S extends z.ZodType>(messages: ChatMessage[], schema: S, name: string, options: AIJsonOptions = {}) {
  const task = options.task ?? "review";
  const rule =
    `Reply with a single JSON object and nothing else — no prose before or after, no markdown fence. ` +
    `It must validate against this JSON Schema:\n\n${JSON.stringify(z.toJSONSchema(schema), null, 2)}`;
  const params = requestFor(task, messages, options.maxTokens ?? 4_000, rule);

  // A reply that does not parse or validate is asked for once more; the
  // SDK has already retried the transport.
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const message = await anthropic().beta.messages.stream(params, { timeout: JSON_TIMEOUT_MS }).finalMessage();
    if (message.stop_reason === "refusal") throw new Error(`The model declined the ${name}${message.stop_details?.category ? ` (${message.stop_details.category})` : ""}.`);
    if (message.stop_reason === "max_tokens") throw new Error(`The model ran out of output budget writing the ${name}.`);
    const text = message.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    const usage = claudeUsage(message.model, message.usage);
    let candidate: unknown;
    try {
      candidate = JSON.parse(unfence(text));
    } catch {
      lastError = new Error(`The model returned unparsable JSON for the ${name}: ${text.slice(0, 160)}`);
      continue;
    }
    const result = schema.safeParse(options.coerce ? options.coerce(candidate) : candidate);
    if (result.success) return { parsed: result.data as z.infer<S>, usage };
    lastError = new Error(`The model returned a ${name} that failed validation: ${result.error.message.slice(0, 200)}`);
  }
  throw lastError ?? new Error(`The model returned no ${name}.`);
}

async function stream(messages: ChatMessage[], options: AIStreamOptions, onToken: (text: string) => void) {
  const task = options.task ?? "tutor";
  const params = requestFor(task, messages, options.maxTokens ?? 1_200);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 90_000);
  let text = "";
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        const run = anthropic().beta.messages.stream(params, { signal: controller.signal });
        run.on("text", (delta) => {
          text += delta;
          onToken(delta);
        });
        const message = await run.finalMessage();
        if (message.stop_reason === "refusal" && !text.trim()) throw new AIStreamError("The model declined to answer this.", 422);
        if (!text.trim()) throw new AIStreamError("The model returned an empty answer.", 503);
        return { text, model: message.model };
      } catch (err) {
        // Once a word is out the answer is what it is; before that, an
        // overload is tried again, three times over ~2.4 s.
        const retryable = transient(err) || (err instanceof AIStreamError && err.status === 503);
        if (text || attempt >= 2 || !retryable) throw asStreamError(err);
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
  } finally {
    clearTimeout(timer);
  }
}

export const claude: AIProvider = {
  name: "claude",
  available: () => Boolean(process.env["ANTHROPIC_API_KEY"]),
  model: (task = "review") => claudeModelFor(task),
  json,
  stream,
};
