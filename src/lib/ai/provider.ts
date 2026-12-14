import { completeJson, providerConfig, providerInfo } from "../../services/interview-ai.js";
import { claude } from "./claude.js";
import { AIStreamError, type AIMessage, type AIProvider, type AIStreamOptions, type AITask } from "./types.js";

export { AIStreamError } from "./types.js";
export type { AIJsonOptions, AIMessage, AIProvider, AIStreamOptions, AITask } from "./types.js";

/**
 * The one door the site's AI features go through — the assistant, both
 * tutors, every review (failed submissions, hunts, postmortems, design
 * practice) and the resume analyzer. Callers name their task and get back
 * the parsed object or the streamed text; the provider behind the door is
 * chosen here, at call time:
 *
 * - **Claude** (lib/ai/claude.ts) whenever ANTHROPIC_API_KEY is set — the
 *   owner's call, 2026-12-15: Claude for all of it.
 * - **NVIDIA's hosted Nemotron** otherwise, through the interview module's
 *   `completeJson` and the stream below — what ran before, and what a
 *   deployment without the key still runs. `AI_PROVIDER=nvidia` forces it
 *   back with the key set, a switch for an incident, not a mode.
 *
 * The mock interviews are not behind this door: the written round calls
 * services/interview-ai.ts itself and stays on Nemotron, the voice round on
 * Gemini Live. No OpenAI-style SDK — see CLAUDE.md; Anthropic's own SDK is
 * the provider's official client, not a compatibility layer.
 */

/** Nemotron's per-task overrides, unchanged: unset means the interviews' model. */
function nvidiaModelFor(task: AITask = "review"): string {
  const own = { assistant: process.env["ASSISTANT_MODEL"], tutor: process.env["TUTOR_MODEL"], resume: process.env["RESUME_MODEL"], review: undefined }[task];
  return own || providerInfo().model;
}

const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);

/**
 * One streamed request: OpenAI-style SSE, `data: {json}` lines and
 * `data: [DONE]`. A chunk can split a line, so the tail is carried between
 * reads. The provider's overload notice arrives *inside* a 200 stream as
 * `{"error": …}`, so it is returned rather than thrown, for the caller to
 * retry while nothing has been shown.
 */
async function attemptStream(body: Record<string, unknown>, signal: AbortSignal, onToken: (text: string) => void): Promise<{ text: string; inBandError: string | null }> {
  const { baseUrl, key } = providerConfig();
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if ((err as Error).name === "AbortError") throw new AIStreamError("The model took too long to answer.", 504);
    throw new AIStreamError(`The model is unreachable: ${(err as Error).message}`, 503);
  }
  if (!response.ok || !response.body) {
    const detail = await response.text().catch(() => "");
    throw new AIStreamError(`The model answered ${response.status}: ${detail.slice(0, 160) || response.statusText}`, response.status);
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let carry = "";
  let text = "";
  let inBandError: string | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    carry += decoder.decode(value, { stream: true });
    const lines = carry.split("\n");
    carry = lines.pop() ?? "";
    for (const raw of lines) {
      const line = raw.trim();
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") continue;
      let json: { choices?: Array<{ delta?: { content?: string | null } }>; error?: { message?: string; code?: number | string } };
      try {
        json = JSON.parse(data);
      } catch {
        continue;
      }
      if (json.error) {
        inBandError = `${json.error.message ?? "provider error"} (${json.error.code ?? "?"})`;
        continue;
      }
      const delta = json.choices?.[0]?.delta?.content;
      if (delta) {
        text += delta;
        onToken(delta);
      }
    }
  }
  return { text, inBandError };
}

/**
 * Retried while no token has reached the caller — an HTTP refusal or the
 * in-band overload notice — five times over ~4 s; once a token is out the
 * answer is what it is. Reasoning off: a teaching turn that takes ten
 * seconds to say its first word reads as broken.
 */
async function streamNvidia(messages: AIMessage[], options: AIStreamOptions, onToken: (text: string) => void): Promise<{ text: string; model: string }> {
  const model = nvidiaModelFor(options.task ?? "tutor");
  const body = {
    model,
    messages,
    stream: true,
    max_tokens: options.maxTokens ?? 1200,
    temperature: options.temperature ?? 0.3,
    reasoning_effort: "none",
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 90_000);
  let text = "";
  try {
    let last: AIStreamError | null = null;
    for (let attempt = 0; attempt < 5 && !text; attempt++) {
      if (attempt > 0) await new Promise((r) => setTimeout(r, 400 * attempt));
      let outcome: { text: string; inBandError: string | null };
      try {
        outcome = await attemptStream(body, controller.signal, (t) => {
          text += t;
          onToken(t);
        });
      } catch (err) {
        if (!(err instanceof AIStreamError) || !RETRY_STATUS.has(err.status) || text) throw err;
        last = err;
        continue;
      }
      if (outcome.text.trim()) break;
      last = new AIStreamError(outcome.inBandError ? `The model is busy: ${outcome.inBandError}` : "The model returned an empty answer.", 503);
    }
    if (!text.trim()) throw last ?? new AIStreamError("The model is unavailable.", 503);
  } finally {
    clearTimeout(timer);
  }
  return { text, model };
}

const nvidia: AIProvider = {
  name: "nvidia",
  available: () => Boolean(process.env["NVIDIA_API_KEY"]),
  model: nvidiaModelFor,
  json: (messages, schema, name, options = {}) =>
    // Not `structured`: strict json_schema decoding on nested schemas ran to
    // the token ceiling emitting whitespace (lib/resume-ai.ts measured it);
    // the prompt asks for the shape and `coerce` + Zod hold it to it.
    // Not hedged: one call, not two racing, for a job nobody is waiting on.
    completeJson(messages, schema, name, {
      structured: false,
      hedge: false,
      model: nvidiaModelFor(options.task ?? "review"),
      maxTokens: options.maxTokens,
      temperature: options.temperature,
      coerce: options.coerce,
    }),
  stream: streamNvidia,
};

/** Read per call, so a key added to the environment needs only a restart. */
function current(): AIProvider {
  if (process.env["AI_PROVIDER"] === "nvidia") return nvidia;
  return claude.available() ? claude : nvidia;
}

export const ai: AIProvider = {
  get name() {
    return current().name;
  },
  available: () => current().available(),
  model: (task) => current().model(task),
  json: (messages, schema, name, options) => current().json(messages, schema, name, options),
  stream: (messages, options, onToken) => current().stream(messages, options, onToken),
};
