/**
 * Which model to ask when the configured one has been withdrawn.
 *
 * NVIDIA's hosted catalogue retires models: a retired one answers 410 ("has
 * reached its end of life") and one the account may no longer call answers
 * 404 ("Function '…': Not found for account"). Neither recovers by asking
 * again. In December 2026 production's INTERVIEW_MODEL became one of those,
 * and for over a week every written interview failed to start and every
 * finished voice round failed to score, until someone read the error panel.
 *
 * So a withdrawn model is set aside and the next one in line answers. Only
 * those two statuses count: an overloaded model (429, 503) is still the
 * configured model, and the retry policy handles it.
 */

/** Asked in this order after the configured model. Both verified on the interview prompts, 2026-12-26. */
export const BACKUP_MODELS: readonly string[] = [
  "nvidia/nemotron-3.5-super-vl-120b-a12b",
  "nvidia/nemotron-3.5-lightning-30b-a3b",
];

/** How long a withdrawn model is skipped before it is tried again, in case the account gets it back. */
const GONE_MS = 60 * 60 * 1000;

export function isModelGone(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status;
  return status === 404 || status === 410;
}

export class ModelFallback {
  private readonly goneUntil = new Map<string, number>();

  constructor(
    private readonly backups: readonly string[],
    /** Called each time a model is set aside, so the switch is seen rather than silent. */
    private readonly onGone: (model: string, error: unknown) => void = () => {},
    private readonly now: () => number = Date.now,
  ) {}

  /** Runs `call` on the first model that is still served: `wanted`, then the backups. */
  async run<T>(wanted: readonly string[], call: (model: string) => Promise<T>): Promise<T> {
    const chain = [...new Set([...wanted, ...this.backups])];
    const served = chain.filter((model) => (this.goneUntil.get(model) ?? 0) <= this.now());
    let last: unknown;
    // All set aside: ask them anyway rather than fail without asking.
    for (const model of served.length > 0 ? served : chain) {
      try {
        return await call(model);
      } catch (error) {
        if (!isModelGone(error)) throw error;
        last = error;
        this.goneUntil.set(model, this.now() + GONE_MS);
        this.onGone(model, error);
      }
    }
    throw last;
  }
}
