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
 * The whole suite runs in one execution. Until 2026-12-03 a large suite was
 * split into chunks sized for the public engines' caps (Paiza returned at most
 * 100,000 characters of stdout and took at most 300,000 of stdin), each chunk
 * paying its own compile and run; the self-hosted judge (lib/judge-engine)
 * takes 32 MB of output, and a suite's answers are a few megabytes at most.
 * A program that prints past that is reported as an output-limit failure.
 */
export async function runBatch(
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
