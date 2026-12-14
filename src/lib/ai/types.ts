import type { z } from "zod";
import type { Usage } from "../../services/interview-ai.js";
import type { AITask, ChatMessage } from "./claude-request.js";

/**
 * The shapes every provider implements (provider.ts chooses one). Apart
 * from provider.ts so that a provider module can import them without
 * importing the chooser that imports it.
 */

export type { AITask } from "./claude-request.js";
export type AIMessage = ChatMessage;

export interface AIJsonOptions {
  /** Which job this is — picks the model and, on Claude, the effort. Default "review". */
  task?: AITask;
  maxTokens?: number;
  /** Nemotron only: Opus 5.5 refuses a temperature. */
  temperature?: number;
  /** Repair a reply into the schema's shape before it is validated. */
  coerce?: (raw: unknown) => unknown;
}

export interface AIStreamOptions {
  /** Which job this is — picks the model and, on Claude, the effort. Default "tutor". */
  task?: AITask;
  maxTokens?: number;
  /** Nemotron only: Opus 5.5 refuses a temperature. */
  temperature?: number;
  /** The whole answer's budget, retries included. */
  timeoutMs?: number;
}

/** A streamed answer that could not be had; `status` is what the route answers with. */
export class AIStreamError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "AIStreamError";
  }
}

export interface AIProvider {
  readonly name: string;
  /** Configured on this deployment (a key is set). */
  available(): boolean;
  /** The model a task will run on — recorded beside its answer. */
  model(task?: AITask): string;
  json<S extends z.ZodType>(messages: AIMessage[], schema: S, name: string, options?: AIJsonOptions): Promise<{ parsed: z.infer<S>; usage: Usage }>;
  /** Free text, token by token through `onToken`; resolves with the whole answer and the model that wrote it. */
  stream(messages: AIMessage[], options: AIStreamOptions, onToken: (text: string) => void): Promise<{ text: string; model: string }>;
}
