import { runCode } from "./judge-engine.js";
import { ERROR_MARKER, buildBatchStdin, decodeBatchStdout, encodeBatchStdin, extractBatchStats, isolateDriverOutput, splitBatchStdout } from "./batch.js";

/**
 * Runs user code against ALL test cases in a single engine execution
 * (1 compile + 1 run regardless of case count) and judges the outputs
 * server-side. See src/lib/batch.ts for the stdin/stdout protocol.
 */

export interface BatchCase {
  input: string;
  expectedOutput: string;
}

export interface CaseVerdict {
  passed: boolean;
  /** Human-readable per-case status shown in the UI. */
  status: string;
  /** Machine verdict: ACCEPTED | WRONG_ANSWER | RUNTIME_ERROR | TIME_LIMIT_EXCEEDED | COMPILATION_ERROR */
  verdict: string;
  actualOutput: string | null;
  stderr: string | null;
  compile_output: string | null;
}

export interface BatchRunResult {
  perCase: CaseVerdict[];
  runtimeMs: number;
  memoryKb: number;
  /** What the user's own code printed, kept apart from the judged block. */
  userStdout: string | null;
}

const normalize = (v: string | null | undefined) => (v ?? "").trim();

/**
 * A suite runs in one execution unless its answers are too big for one.
 * Until 2026-12-03 every large suite was split into chunks sized for the
 * public engines' caps (Paiza returned at most 100,000 characters of stdout),
 * each chunk paying its own compile and run. The self-hosted judge
 * (lib/judge-engine) takes 32 MB of output and every suite but one answers in
 * under 2.3 MB — so the split now happens only past CHUNK_OUTPUT_BYTES of
 * expected output: maximum-split-of-positive-even-integers expects 121.5 MB
 * and came back Wrong Answer when its one run was cut at 32 MB. The chunks
 * share one compile (the engine caches it) and run side by side.
 */
const CHUNK_OUTPUT_BYTES = 8 * 1024 * 1024;

/** Split cases so no run's expected answers exceed CHUNK_OUTPUT_BYTES. Order kept. */
export function chunkByOutput<C extends { expectedOutput: string }>(cases: C[], cap = CHUNK_OUTPUT_BYTES): C[][] {
  const chunks: C[][] = [];
  let current: C[] = [];
  let bytes = 0;
  for (const c of cases) {
    // The answer plus its sentinel line; a case alone over the cap still runs.
    const size = c.expectedOutput.length + 32;
    if (current.length > 0 && bytes + size > cap) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(c);
    bytes += size;
  }
  if (current.length > 0 || chunks.length === 0) chunks.push(current);
  return chunks;
}

export async function runBatch(
  code: string,
  language: string,
  cases: BatchCase[],
  limits: { timeLimitMs: number; memoryLimitMb: number }
): Promise<BatchRunResult> {
  const chunks = chunkByOutput(cases);
  if (chunks.length === 1) return runChunk(code, language, cases, limits);
  const all = await Promise.all(chunks.map((chunk) => runChunk(code, language, chunk, limits)));
  const printed = all.map((b) => b.userStdout).filter((s): s is string => Boolean(s));
  return {
    perCase: all.flatMap((b) => b.perCase),
    runtimeMs: all.reduce((sum, b) => sum + b.runtimeMs, 0),
    memoryKb: Math.max(...all.map((b) => b.memoryKb)),
    userStdout: printed.length ? printed.join("\n") : null,
  };
}

async function runChunk(
  code: string,
  language: string,
  cases: BatchCase[],
  limits: { timeLimitMs: number; memoryLimitMb: number }
): Promise<BatchRunResult> {
  const n = cases.length;
  // One budget for the whole run: generous enough for N quick cases, capped
  // at 15 s of CPU so one submission cannot hold a judge slot for long.
  const cpuSeconds = Math.min(15, Math.max(limits.timeLimitMs / 1000, Math.ceil(n * 0.1) + 2));
  // The wall clock must not be the tighter of the two.
  const wallSeconds = Math.min(20, cpuSeconds + 5);

  const result = await runCode(
    {
      source_code: code,
      stdin: encodeBatchStdin(buildBatchStdin(cases.map((c) => c.input)), language),
      // No expected_output: judging happens here, per case.
      cpu_time_limit: cpuSeconds,
      wall_time_limit: wallSeconds,
      memory_limit: limits.memoryLimitMb * 1024,
    },
    language
  );

  // The user's own prints come off the front first: they are theirs to see,
  // not the judge's to grade, and a gzipped block is only recognisable once
  // they are gone. Then the driver's self-reported stats, which time the
  // cases alone rather than the process start.
  const { driver: driverStdout, user: userStdout } = isolateDriverOutput(result.stdout);
  const stats = extractBatchStats(decodeBatchStdout(driverStdout));
  const engineRuntimeMs = result.time ? Math.round(parseFloat(result.time) * 1000) : 0;
  const totalRuntimeMs = stats.runtimeMs ?? engineRuntimeMs;
  const memoryKb = stats.memoryKb || result.memory || 0;

  // Whole-run compile failure → every case is a compilation error.
  // (Only status 6: compile_output alone can be mere compiler warnings.)
  if (result.status.id === 6) {
    // Some setups report compiler diagnostics on stderr instead of compile_output
    const compileOutput = (result.compile_output || result.stderr || result.message || "Compilation failed").trim();
    return {
      perCase: cases.map(() => ({
        passed: false,
        status: "Compilation Error",
        verdict: "COMPILATION_ERROR",
        actualOutput: null,
        stderr: null,
        compile_output: compileOutput,
      })),
      runtimeMs: totalRuntimeMs,
      memoryKb,
      userStdout,
    };
  }

  const chunks = splitBatchStdout(stats.stdout);
  const wholeRunTimedOut = result.status.id === 5;
  const stderrText = normalize(result.stderr) || null;

  const perCase: CaseVerdict[] = cases.map((tc, i) => {
    if (i >= chunks.length) {
      // The run ended before this case produced output: timeout, crash — or,
      // if the run itself exited cleanly, stdout was cut short.
      if (wholeRunTimedOut) {
        return { passed: false, status: "Time Limit Exceeded", verdict: "TIME_LIMIT_EXCEEDED", actualOutput: null, stderr: stderrText, compile_output: null };
      }
      if (result.status.id === 3) {
        return { passed: false, status: "Output Limit Exceeded", verdict: "RUNTIME_ERROR", actualOutput: null, stderr: "The output was cut short before this test case", compile_output: null };
      }
      return { passed: false, status: "Runtime Error", verdict: "RUNTIME_ERROR", actualOutput: null, stderr: stderrText || "Execution ended before this test case ran", compile_output: null };
    }
    const chunk = chunks[i];
    if (chunk.startsWith(ERROR_MARKER)) {
      return {
        passed: false,
        status: "Runtime Error",
        verdict: "RUNTIME_ERROR",
        actualOutput: null,
        stderr: chunk.slice(ERROR_MARKER.length).trim(),
        compile_output: null,
      };
    }
    const passed = normalize(chunk) === normalize(tc.expectedOutput);
    return {
      passed,
      status: passed ? "Accepted" : "Wrong Answer",
      verdict: passed ? "ACCEPTED" : "WRONG_ANSWER",
      actualOutput: chunk,
      stderr: null,
      compile_output: null,
    };
  });

  return { perCase, runtimeMs: totalRuntimeMs, memoryKb, userStdout };
}
