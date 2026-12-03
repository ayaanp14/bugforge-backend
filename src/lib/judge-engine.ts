// JUDGE_URL and JUDGE_TOKEN are read at module load; scripts that reach the
// judge without touching lib/prisma (which loads .env too) would otherwise
// run against the localhost default. dotenv never overrides a set variable.
import "dotenv/config";
import { createHash } from "node:crypto";
import { ExecutionEngineError } from "./engine-error.js";
import { wrapCode, type ExecResult, type ExecSubmission } from "./judge-languages.js";

/**
 * The code-execution engine: CodeKairo's own judge server, go-judge
 * (github.com/criyle/go-judge) with the thirteen toolchains, built from
 * backend/judge and run on its own instance beside the API (backend/judge/
 * README.md has the box, the network rules and why). It replaced Judge0,
 * Paiza, Wandbox and Piston on 2026-12-03.
 *
 * Every run of every feature comes through runCode: the problem judge
 * (lib/batch-judge), the whole-program judge (lib/program-judge — study
 * plans and the online compiler), bug hunts and the assessments.
 *
 * Shape of a run: a compiled language is compiled once (POST /run with the
 * source copied in, the artefact kept in go-judge's file store) and then run
 * against the stdin (a second POST /run that copies the artefact in by id).
 * go-judge answers each when the program has finished, so there is no
 * polling. An interpreted language is one request.
 *
 * The compiled artefact is remembered by sha256(language, source) for a few
 * minutes, and concurrent compiles of the same source share one request: a
 * Run followed by a Submit, the study plans' one-submission-per-case
 * judging and a content gate's thousands of runs all compile once.
 *
 * What the judge is trusted with: the program, its stdin and its limits.
 * Never an expected answer the caller judges itself, never a secret — the
 * box holds none, and the API treats everything it sends back as hostile
 * (lib/batch.ts caps and parses it).
 */

const JUDGE_URL = (process.env["JUDGE_URL"] || "http://localhost:5050").replace(/\/+$/, "");
/** go-judge's bearer token (its -auth-token). Required in production; a local judge may run without one. */
const JUDGE_TOKEN = process.env["JUDGE_TOKEN"] ?? "";

const MAX_STDOUT_BYTES = 32 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;
const MAX_COMPILE_OUTPUT_CHARS = 64 * 1024;
/**
 * Processes and threads (the pids cgroup): a JVM, Go's runtime and Mono start
 * a few dozen, and the concurrency lessons start more. 200 is what Paiza
 * allowed (RLIMIT_NPROC, probed 2026-12-03); a fork bomb stops there.
 */
const RUN_PROC_LIMIT = 200;
/** A compiler driver forks its front end, assembler and linker. */
const COMPILE_PROC_LIMIT = 256;
/** RLIMIT_STACK while compiling. A run's is per language (LanguageSpec.stack). */
const STACK_LIMIT_BYTES = 256 * 1024 * 1024;
const MAX_MEMORY_MB = 2048;
const DEFAULT_CPU_S = 5;
/** How long an artefact is reused. Under the server's ES_FILE_TIMEOUT (15m), so a cached id never outlives its file. */
const ARTEFACT_TTL_MS = 10 * 60 * 1000;
const ARTEFACT_CACHE_MAX = 500;
/**
 * The HTTP request outlives the program's own clock by this much: the
 * request may wait in go-judge's queue (it runs `parallelism` programs at
 * once) before the clock starts. Past it the judge is treated as down.
 */
const QUEUE_SLACK_MS = 45_000;
/** How long a refused or dropped connection is retried — a judge restart takes ~5 s once its image is pulled. */
const RESTART_WINDOW_MS = 20_000;
/** What fetch (undici) reports when the judge is restarting, as opposed to slow or broken. */
const RESTART_ERRORS = new Set(["ECONNREFUSED", "ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED"]);

const BASE_ENV = ["PATH=/usr/local/bin:/usr/bin:/bin", "HOME=/tmp", "TMPDIR=/tmp", "LANG=C.UTF-8", "LC_ALL=C.UTF-8"];

const JVM_RUN_FLAGS = ["-Dfile.encoding=UTF-8", "-Xss512m", "-Xmx512m", "-Xms1m"];

interface CompileStep {
  args: string[];
  /** The file the compiler leaves behind, which the run copies in. */
  artefact: string;
  env?: string[];
  memoryMb: number;
  cpuSeconds: number;
  /** A quicker way to the same artefact, using something the image prepared (see "Compiler shortcuts"). */
  fast?: FastPath;
}

interface FastPath {
  args: string[];
  /**
   * What the compiler says when the shortcut does not fit (a header built with
   * other flags, a module the cache lacks): the plain compile then runs. A
   * shortcut costs a slower compile when it fails, never a compile error the
   * learner would read as theirs.
   */
  refused: RegExp;
  /** Only for some programs; every program when unset. */
  when?: (source: string, submission: ExecSubmission) => boolean;
}

interface LanguageSpec {
  /** The source file's name; drivers write `class Main` / `fun main` to match. */
  file: string;
  compile?: CompileStep;
  run: string[];
  env?: string[];
  /**
   * The least memory a run gets; a problem's own limit is raised to it. 512 MB
   * is what Paiza gave every program (its memory cgroup, probed 2026-12-03), so
   * no answer accepted there runs out here; the JVMs get more for their 512 MB
   * heap plus metaspace and threads.
   */
  memoryFloorMb: number;
  /**
   * RLIMIT_STACK for the run. Unset means "as large as the memory limit":
   * Paiza ran with an unlimited stack, and a recursive DFS a million deep is
   * an accepted C++ answer there (its pages still count as memory). "default"
   * leaves the kernel's 8 MB — for Ruby, which sizes and touches its machine
   * stack from the limit: at 256 MB it used 256 MB to print its version.
   */
  stack?: "default";
}

// ── Compiler shortcuts ───────────────────────────────────────────────
//
// Work the image does once (backend/judge/Dockerfile) so a compile does not
// repeat it. Each was measured on the production judge on 2026-12-03 with
// Two Sum's generated program, and none changes the program that comes out —
// only how quickly the compiler starts and what it re-reads.
const PREPARED = "/usr/local/lib/codekairo";

// ── C++: the precompiled standard library ───────────────────────────
//
// Every C++ problem program opens with `#include <bits/stdc++.h>` (the
// drivers in lib/driver-codegen and lib/driver-structures put it on line 1),
// which under C++20 is 164,352 lines for a 100-line program: 2.2 of a Two Sum
// compile's 2.8 CPU seconds were spent parsing it, measured on the judge on
// 2026-12-03. The image parses it once (backend/judge/Dockerfile) with these
// exact flags; -include-pch then loads that instead — 2.8 s → 1.2 s.
//
// Only for a program whose first line is that include: the header then comes
// first either way, so nothing about the program changes, not even its line
// numbers. A whole program written by a learner (raw: study plans, the online
// compiler) is left alone — it chose its own headers, and handing it the
// entire library could clash with its own names.
const CPP_PCH = `${PREPARED}/stdc++.h.pch`;
const STDCPP_FIRST = /^(?:\s*(?:\/\/[^\n]*)?\n)*\s*#include\s*<bits\/stdc\+\+\.h>/;
/** What clang says when a PCH does not fit (other flags, a changed header). */
const PCH_REFUSED = /precompiled header|\.pch\b|PCH file/i;
export function usesPch(language: string, submission: ExecSubmission, source: string): boolean {
  return language === "cpp" && !submission.raw && STDCPP_FIRST.test(source);
}

function withPch(args: string[]): string[] {
  // clang++-18 -std=c++20 -O2 -include-pch <pch> -o Main Main.cpp
  return [...args.slice(0, 3), "-include-pch", CPP_PCH, ...args.slice(3)];
}

/**
 * javac and kotlinc are JVM programs that load the same few thousand classes
 * on every start: C1-only JIT and the serial GC suit a process that lives a
 * few seconds, and a class-data-sharing archive of the compiler's classes
 * (the image makes it by compiling judge/warmup once, with these flags) skips
 * loading them — javac 517 → 298 ms, kotlinc 4.0 → 3.1 s. A JVM that cannot
 * use an archive ignores it (-Xshare:auto), and -Xlog:disable keeps it from
 * saying so in the compiler's output. These are the compiler's own JVM flags;
 * the program runs with JVM_RUN_FLAGS, unchanged.
 */
const JVM_COMPILE_FLAGS = ["-XX:TieredStopAtLevel=1", "-XX:+UseSerialGC", "-Xshare:auto", "-Xlog:disable"];
const javacFlags = [...JVM_COMPILE_FLAGS, `-XX:SharedArchiveFile=${PREPARED}/javac.jsa`].map((flag) => `-J${flag}`).join(" ");
const KOTLINC_JAVA_OPTS = [...JVM_COMPILE_FLAGS, "-Xmx1g", "-Xss4m", `-XX:SharedArchiveFile=${PREPARED}/kotlinc.jsa`].join(" ");
/** The Kotlin runtime a program runs against, so the compile need not pack it into every jar (−0.5 s). */
const KOTLIN_CLASSPATH = ["kotlin-stdlib", "kotlin-stdlib-jdk7", "kotlin-stdlib-jdk8", "kotlin-reflect"].map((jar) => `/opt/kotlinc/lib/${jar}.jar`).join(":");

/**
 * swiftc rebuilt the Foundation and Glibc clang modules into an empty cache
 * on every compile; the image's warm one, read-only, cut 1.58 → 1.10 s. A
 * program importing something the cache lacks cannot write it there, and
 * compiles again with its own.
 */
const SWIFT_CACHE = `${PREPARED}/swift-module-cache`;
const SWIFT_CACHE_REFUSED = /module cache|read-only file system|unable to open output|could not build (?:Objective-C |C )?module|failed to build module|permission denied/i;

/**
 * How each language is compiled and run. The toolchains and their versions
 * are backend/judge/Dockerfile's; the flags are the ones Paiza used, probed
 * from its containers on 2026-12-03 (C17 and C++20 strict ISO, -O2, the JVM's
 * 512 MB heap and stack, Rust with no --edition, TypeScript's default ES5
 * target with @types/node), so code that passed there passes here.
 */
const LANGUAGES: Record<string, LanguageSpec> = {
  c: {
    file: "Main.c",
    compile: { args: ["clang-14", "-std=c17", "-O2", "-o", "Main", "Main.c", "-lm"], artefact: "Main", memoryMb: 1024, cpuSeconds: 30 },
    run: ["./Main"],
    memoryFloorMb: 512,
  },
  cpp: {
    file: "Main.cpp",
    compile: {
      args: ["clang++-18", "-std=c++20", "-O2", "-o", "Main", "Main.cpp"],
      artefact: "Main",
      memoryMb: 1536,
      cpuSeconds: 45,
      fast: {
        args: withPch(["clang++-18", "-std=c++20", "-O2", "-o", "Main", "Main.cpp"]),
        refused: PCH_REFUSED,
        when: (source, submission) => usesPch("cpp", submission, source),
      },
    },
    run: ["./Main"],
    memoryFloorMb: 512,
  },
  java: {
    file: "Main.java",
    // A program compiles to several class files (each nested class is one),
    // and go-judge keeps named files, so they travel as one archive.
    compile: {
      // The files themselves, not "." — the run unpacks as an unprivileged
      // user, who may not touch the working directory's own timestamp.
      args: ["/bin/sh", "-c", `javac ${javacFlags} -encoding UTF-8 -d classes Main.java && cd classes && tar -cf ../Main.tar *`],
      artefact: "Main.tar",
      memoryMb: 1536,
      cpuSeconds: 45,
    },
    run: ["/bin/sh", "-c", `tar -xmf Main.tar && exec java ${JVM_RUN_FLAGS.join(" ")} -XX:+ShowCodeDetailsInExceptionMessages -cp . Main`],
    memoryFloorMb: 1024,
  },
  kotlin: {
    file: "Main.kt",
    // The jar holds only the program; the run puts the Kotlin runtime on the
    // classpath, and names the main class kotlinc wrote into the manifest
    // (MainKt for a top-level main, or an object's @JvmStatic one).
    compile: {
      args: [
        "/bin/sh",
        "-c",
        // unzip is in the image since 2026-12-03; without it MainClass stays
        // empty and the run assumes MainKt (every problem driver's).
        "kotlinc Main.kt -d Main.jar && { unzip -p Main.jar META-INF/MANIFEST.MF 2>/dev/null | sed -n 's/^Main-Class: *//p' | tr -d '\\r' > MainClass; true; } && tar -cf Main.tar Main.jar MainClass",
      ],
      artefact: "Main.tar",
      env: ["JAVA_HOME=/opt/java/openjdk", `JAVA_OPTS=${KOTLINC_JAVA_OPTS}`],
      memoryMb: 2048,
      cpuSeconds: 90,
    },
    run: ["/bin/sh", "-c", `tar -xmf Main.tar && c="$(cat MainClass)" && exec java ${JVM_RUN_FLAGS.join(" ")} -cp Main.jar:${KOTLIN_CLASSPATH} "\${c:-MainKt}"`],
    memoryFloorMb: 1024,
  },
  csharp: {
    file: "Main.cs",
    compile: { args: ["mcs", "-out:Main.exe", "Main.cs"], artefact: "Main.exe", memoryMb: 1024, cpuSeconds: 30 },
    run: ["mono", "Main.exe"],
    memoryFloorMb: 512,
  },
  go: {
    file: "Main.go",
    compile: {
      args: ["go", "build", "-o", "Main", "Main.go"],
      artefact: "Main",
      // GOPATH mode and no proxy: a build reads nothing but the standard
      // library (there is no network to fetch from anyway).
      env: ["GOCACHE=/tmp/gocache", "GOPATH=/tmp/gopath", "GO111MODULE=off", "GOPROXY=off", "CGO_ENABLED=0"],
      memoryMb: 1536,
      cpuSeconds: 45,
    },
    run: ["./Main"],
    memoryFloorMb: 512,
  },
  rust: {
    file: "Main.rs",
    compile: { args: ["rustc", "-O", "-o", "Main", "Main.rs"], artefact: "Main", memoryMb: 1536, cpuSeconds: 60 },
    run: ["./Main"],
    memoryFloorMb: 512,
  },
  swift: {
    file: "Main.swift",
    compile: {
      args: ["swiftc", "-O", "-module-cache-path", "/tmp/swift-module-cache", "-o", "Main", "Main.swift"],
      artefact: "Main",
      memoryMb: 2048,
      cpuSeconds: 90,
      fast: { args: ["swiftc", "-O", "-module-cache-path", SWIFT_CACHE, "-o", "Main", "Main.swift"], refused: SWIFT_CACHE_REFUSED },
    },
    run: ["./Main"],
    memoryFloorMb: 512,
  },
  typescript: {
    file: "Main.ts",
    compile: {
      // --skipLibCheck: the program is still type-checked in full, but the
      // lib and @types/node declarations are not re-checked on every compile
      // — that was 13 of a compile's 17 CPU seconds with the judge busy.
      args: ["tsc", "--skipLibCheck", "--typeRoots", "/usr/local/lib/node_modules/@types", "--types", "node", "Main.ts"],
      artefact: "Main.js",
      memoryMb: 1024,
      cpuSeconds: 45,
    },
    run: ["node", "Main.js"],
    memoryFloorMb: 512,
  },
  javascript: { file: "Main.js", run: ["node", "Main.js"], memoryFloorMb: 512 },
  python: { file: "Main.py", run: ["python3.11", "Main.py"], memoryFloorMb: 512 },
  php: { file: "Main.php", run: ["php8.1", "Main.php"], memoryFloorMb: 512 },
  ruby: { file: "Main.rb", run: ["ruby", "Main.rb"], memoryFloorMb: 512, stack: "default" },
};

// ── go-judge's wire format (cmd/go-judge/model/model.go) ────────────

interface GoJudgeFile {
  content?: string;
  fileId?: string;
  name?: string;
  max?: number;
}

interface GoJudgeCmd {
  args: string[];
  env: string[];
  files: GoJudgeFile[];
  cpuLimit: number;
  clockLimit: number;
  memoryLimit: number;
  stackLimit: number;
  procLimit: number;
  copyIn?: Record<string, GoJudgeFile>;
  copyOutCached?: string[];
}

interface GoJudgeResult {
  status: string;
  exitStatus: number;
  error?: string;
  time: number; // ns of CPU
  memory: number; // bytes
  runTime: number; // ns of wall clock
  files?: Record<string, string>;
  fileIds?: Record<string, string>;
}

/** The judge no longer holds a compiled artefact this process remembers (post → runCode). */
class ArtefactGone extends Error {}

const S = 1_000_000_000;
const MB = 1024 * 1024;

async function post(cmd: GoJudgeCmd): Promise<GoJudgeResult> {
  const timeoutMs = Math.ceil(cmd.clockLimit / 1_000_000) + QUEUE_SLACK_MS;
  const body = JSON.stringify({ cmd: [cmd] });
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (JUDGE_TOKEN) headers["Authorization"] = `Bearer ${JUDGE_TOKEN}`;

  let response: Response | undefined;
  let lastError: unknown;
  // A judge restarting (a deploy, a crash the unit recovers) refuses or drops
  // connections for a few seconds. Those are retried for up to
  // RESTART_WINDOW_MS, so a deploy shows as a short wait rather than "the
  // judge is down" — safe because a run is pure: running a program again only
  // repeats its output. A timeout is never retried: the program may well be
  // running, and a second copy would only queue behind it.
  const giveUpAt = Date.now() + RESTART_WINDOW_MS;
  for (let attempt = 0; !response; attempt++) {
    try {
      response = await fetch(`${JUDGE_URL}/run`, { method: "POST", headers, body, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      lastError = err;
      const code = (err as { cause?: { code?: string } })?.cause?.code ?? "";
      if (!RESTART_ERRORS.has(code) || Date.now() >= giveUpAt) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(2000, 250 * 2 ** Math.min(attempt, 3))));
    }
  }
  if (!response) {
    const reason = lastError instanceof Error ? (lastError.name === "TimeoutError" ? `no answer in ${timeoutMs} ms` : lastError.message) : String(lastError);
    throw new ExecutionEngineError("judge", reason);
  }
  if (!response.ok) {
    const text = (await response.text().catch(() => "")).replace(/\s+/g, " ").slice(0, 200);
    // A compiled artefact this process remembers but the judge no longer has:
    // its file store is in the container and empties on every restart. Not an
    // outage — runCode compiles again. (Treated as one on 2026-12-03, every
    // Run of code compiled before a judge redeploy answered 503 until its
    // cache entry aged out.)
    if (response.status === 404 && /file does not exist/i.test(text)) throw new ArtefactGone();
    // 401 is a token mismatch between the API and the box — an outage for
    // everyone until someone fixes the configuration.
    throw new ExecutionEngineError("judge", `HTTP ${response.status} ${text}`.trim());
  }
  const results = (await response.json()) as GoJudgeResult[];
  const result = Array.isArray(results) ? results[0] : undefined;
  if (!result || typeof result.status !== "string") throw new ExecutionEngineError("judge", "malformed answer");
  return result;
}

const pipes = (stdin: string): GoJudgeFile[] => [
  { content: stdin },
  { name: "stdout", max: MAX_STDOUT_BYTES },
  { name: "stderr", max: MAX_STDERR_BYTES },
];

// ── Compilation, cached ──────────────────────────────────────────────

type Compiled = { ok: true; fileId: string } | { ok: false; output: string };

const artefacts = new Map<string, { fileId: string; at: number }>();
const compiling = new Map<string, Promise<Compiled>>();

function rememberArtefact(key: string, fileId: string): void {
  artefacts.delete(key);
  artefacts.set(key, { fileId, at: Date.now() });
  // Insertion order is age order: drop the oldest past the cap. The file
  // itself expires on the server (ES_FILE_TIMEOUT); this only forgets the id.
  while (artefacts.size > ARTEFACT_CACHE_MAX) {
    const oldest = artefacts.keys().next().value;
    if (oldest === undefined) break;
    artefacts.delete(oldest);
  }
}

function compileOutput(result: GoJudgeResult): string {
  if (result.status === "Time Limit Exceeded") return "Compilation timed out.";
  if (result.status === "Memory Limit Exceeded") return "The compiler ran out of memory.";
  const text = [result.files?.["stdout"], result.files?.["stderr"]].filter(Boolean).join("\n").trim();
  const output = text || result.error || "Compilation failed";
  return output.length > MAX_COMPILE_OUTPUT_CHARS ? `${output.slice(0, MAX_COMPILE_OUTPUT_CHARS)}\n… (truncated)` : output;
}

async function compileFresh(spec: LanguageSpec, step: CompileStep, source: string, args: string[]): Promise<Compiled> {
  const result = await post({
    args,
    env: [...BASE_ENV, ...(step.env ?? [])],
    files: pipes(""),
    cpuLimit: step.cpuSeconds * S,
    clockLimit: step.cpuSeconds * 2 * S,
    memoryLimit: step.memoryMb * MB,
    stackLimit: STACK_LIMIT_BYTES,
    procLimit: COMPILE_PROC_LIMIT,
    copyIn: { [spec.file]: { content: source } },
    copyOutCached: [step.artefact],
  });
  if (result.status === "Internal Error") throw new ExecutionEngineError("judge", `compile: ${result.error ?? "internal error"}`);
  const fileId = result.fileIds?.[step.artefact];
  if (result.status !== "Accepted" || !fileId) return { ok: false, output: compileOutput(result) };
  return { ok: true, fileId };
}

function artefactKey(language: string, source: string, fast: boolean): string {
  return createHash("sha256").update(language).update(fast ? "\0fast\0" : "\0").update(source).digest("hex");
}

function takesFastPath(step: CompileStep, source: string, submission: ExecSubmission): boolean {
  return Boolean(step.fast && (!step.fast.when || step.fast.when(source, submission)));
}

const refusalLogged = new Set<string>();

function compile(language: string, spec: LanguageSpec, step: CompileStep, source: string, fast: boolean): Promise<Compiled> {
  const key = artefactKey(language, source, fast);
  const known = artefacts.get(key);
  if (known && Date.now() - known.at < ARTEFACT_TTL_MS) return Promise.resolve({ ok: true, fileId: known.fileId });
  const pending = compiling.get(key);
  if (pending) return pending;
  const shortcut = fast ? step.fast : undefined;
  const job = compileFresh(spec, step, source, shortcut ? shortcut.args : step.args)
    .then((compiled) => {
      if (shortcut && !compiled.ok && shortcut.refused.test(compiled.output)) {
        if (!refusalLogged.has(language)) {
          refusalLogged.add(language);
          console.warn(`[judge] the ${language} compile shortcut was refused; compiling without it. ${compiled.output.slice(0, 200)}`);
        }
        return compileFresh(spec, step, source, step.args);
      }
      return compiled;
    })
    .then((compiled) => {
      if (compiled.ok) rememberArtefact(key, compiled.fileId);
      return compiled;
    })
    .finally(() => compiling.delete(key));
  compiling.set(key, job);
  return job;
}

// ── Results in the shape every caller reads ──────────────────────────

const SIGNAL_STATUS: Record<number, { id: number; description: string }> = {
  11: { id: 7, description: "Runtime Error (SIGSEGV)" },
  25: { id: 8, description: "Runtime Error (SIGXFSZ)" },
  8: { id: 9, description: "Runtime Error (SIGFPE)" },
  6: { id: 10, description: "Runtime Error (SIGABRT)" },
};

function toResult(result: GoJudgeResult, submission: ExecSubmission): ExecResult {
  const stdout = result.files?.["stdout"] ?? null;
  let stderr = result.files?.["stderr"] || null;
  const base = {
    stdout,
    compile_output: null,
    message: null as string | null,
    time: (result.time / S).toFixed(3),
    memory: Math.round(result.memory / 1024),
  };
  // A runtime error with nothing on stderr still has to say what happened,
  // or the workspace shows a bare "Runtime Error".
  const explained = (why: string) => (stderr ? stderr : why);

  switch (result.status) {
    case "Accepted": {
      if (typeof submission.expected_output === "string" && submission.expected_output.length > 0) {
        const passed = (stdout ?? "").trim() === submission.expected_output.trim();
        return { ...base, stderr, status: passed ? { id: 3, description: "Accepted" } : { id: 4, description: "Wrong Answer" } };
      }
      return { ...base, stderr, status: { id: 3, description: "Accepted" } };
    }
    case "Time Limit Exceeded":
      return { ...base, stderr, message: "Time limit exceeded", status: { id: 5, description: "Time Limit Exceeded" } };
    case "Memory Limit Exceeded":
      return { ...base, stderr: explained("Memory limit exceeded"), message: "Memory limit exceeded", status: { id: 12, description: "Memory Limit Exceeded" } };
    case "Output Limit Exceeded":
      return { ...base, stderr: explained("Output limit exceeded — the program printed too much"), message: "Output limit exceeded", status: { id: 12, description: "Output Limit Exceeded" } };
    case "Nonzero Exit Status":
      return { ...base, stderr: explained(`Exited with status ${result.exitStatus}`), status: { id: 11, description: "Runtime Error (NZEC)" } };
    case "Signalled": {
      const known = SIGNAL_STATUS[result.exitStatus];
      stderr = explained(`Killed by signal ${result.exitStatus}`);
      return { ...base, stderr, status: known ?? { id: 12, description: `Runtime Error (signal ${result.exitStatus})` } };
    }
    case "Dangerous Syscall":
      return { ...base, stderr: explained("The program made a system call the sandbox does not allow"), status: { id: 12, description: "Runtime Error (blocked system call)" } };
    default:
      // "File Error" and "Internal Error": the judge, not the program.
      throw new ExecutionEngineError("judge", `${result.status}: ${result.error ?? ""}`.trim());
  }
}

function compileError(output: string): ExecResult {
  return {
    stdout: null,
    stderr: null,
    compile_output: output,
    message: null,
    status: { id: 6, description: "Compilation Error" },
    time: "0",
    memory: 0,
  };
}

// ── The one entry point ──────────────────────────────────────────────

export async function runCode(submission: ExecSubmission, language: string): Promise<ExecResult> {
  const spec = LANGUAGES[language];
  if (!spec) throw new Error(`judge: unsupported language "${language}"`);
  const source = submission.raw ? submission.source_code : wrapCode(submission.source_code, language);

  const cpuSeconds = Math.max(1, submission.cpu_time_limit ?? DEFAULT_CPU_S);
  const wallSeconds = Math.max(cpuSeconds + 1, submission.wall_time_limit ?? cpuSeconds * 2 + 2);
  const requestedMb = Math.ceil((submission.memory_limit ?? 256 * 1024) / 1024);
  const memoryMb = Math.min(MAX_MEMORY_MB, Math.max(requestedMb, spec.memoryFloorMb));
  const limits = {
    cpuLimit: Math.round(cpuSeconds * S),
    clockLimit: Math.round(wallSeconds * S),
    memoryLimit: memoryMb * MB,
    // 0 is go-judge for "leave the default" (8 MB).
    stackLimit: spec.stack === "default" ? 0 : memoryMb * MB,
    procLimit: RUN_PROC_LIMIT,
  };
  const env = [...BASE_ENV, ...(spec.env ?? [])];
  const stdin = submission.stdin ?? "";

  if (!spec.compile) {
    const result = await post({ args: spec.run, env, files: pipes(stdin), ...limits, copyIn: { [spec.file]: { content: source } } });
    return toResult(result, submission);
  }

  const fast = takesFastPath(spec.compile, source, submission);
  for (let attempt = 0; ; attempt++) {
    const compiled = await compile(language, spec, spec.compile, source, fast);
    if (!compiled.ok) return compileError(compiled.output);
    let result: GoJudgeResult;
    try {
      result = await post({
        args: spec.run,
        env,
        files: pipes(stdin),
        ...limits,
        copyIn: { [spec.compile.artefact]: { fileId: compiled.fileId } },
      });
    } catch (err) {
      if (!(err instanceof ArtefactGone)) throw err;
      if (attempt > 0) throw new ExecutionEngineError("judge", "a freshly compiled program vanished from the judge's file store");
      artefacts.delete(artefactKey(language, source, fast));
      continue;
    }
    // The artefact is gone (the judge restarted, or its file expired a moment
    // early) — go-judge says so as a 404 above or as a File Error here:
    // compile again, once.
    if (result.status === "File Error" && attempt === 0) {
      artefacts.delete(artefactKey(language, source, fast));
      continue;
    }
    return toResult(result, submission);
  }
}

/** Several runs of one program — compiled once, run side by side. */
export function runCodeMany(submissions: ExecSubmission[], language: string): Promise<ExecResult[]> {
  return Promise.all(submissions.map((submission) => runCode(submission, language)));
}

/**
 * Whether the judge's precompiled C++ header still fits the flags this engine
 * compiles with: "ok", or what clang said. For the boot log and
 * scripts/judge-check.ts — a mismatch costs every C++ compile 1.6 s, silently
 * but for the one warning, so it is worth saying out loud. Never throws.
 */
export async function checkCppPch(): Promise<string> {
  try {
    const result = await post({
      args: withPch(["clang++-18", "-std=c++20", "-O2", "-fsyntax-only", "Main.cpp"]),
      env: BASE_ENV,
      files: pipes(""),
      cpuLimit: 20 * S,
      clockLimit: 40 * S,
      memoryLimit: 1024 * MB,
      stackLimit: STACK_LIMIT_BYTES,
      procLimit: COMPILE_PROC_LIMIT,
      copyIn: { "Main.cpp": { content: "#include <bits/stdc++.h>\nint main() { std::vector<int> v{1}; return (int)v.size() - 1; }\n" } },
    });
    return result.status === "Accepted" ? "ok" : compileOutput(result).slice(0, 300);
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/** The engine's own version line, for the boot log and the deploy check. Never throws. */
export async function judgeVersion(): Promise<string | null> {
  try {
    const headers: Record<string, string> = JUDGE_TOKEN ? { Authorization: `Bearer ${JUDGE_TOKEN}` } : {};
    const response = await fetch(`${JUDGE_URL}/version`, { headers, signal: AbortSignal.timeout(3000) });
    if (!response.ok) return null;
    const body = (await response.json()) as { buildVersion?: string };
    return body.buildVersion ?? "unknown";
  } catch {
    return null;
  }
}
