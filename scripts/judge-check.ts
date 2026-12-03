/**
 * The code judge's acceptance check: run it against a judge before that judge
 * takes traffic (a new image, a new box) and after any change to
 * backend/judge or lib/judge-engine.
 *
 *   JUDGE_URL=http://localhost:5050 npx tsx scripts/judge-check.ts
 *   JUDGE_URL=… JUDGE_TOKEN=… npx tsx scripts/judge-check.ts --only security
 *
 * Three groups, each a list of programs with what the judge must answer:
 *
 *   versions — every toolchain reports the version the content was written
 *              for (backend/judge/Dockerfile lists them and why).
 *   verdicts — a compile error, a runtime error, a time limit, a memory
 *              limit and an output flood each come back as that verdict.
 *   security — what a hostile program must not be able to do: reach any
 *              network (the internet, the instance metadata service), write
 *              outside its scratch space, see the judge's token, leave a
 *              file for the next run, or take the box down with a fork bomb.
 *
 * Exits 1 if anything fails. Hello-world in all thirteen languages is the
 * compiler starters' gate (scripts/compiler-starters.ts), not repeated here.
 */
import { checkCppPch, runCode } from "../src/lib/judge-engine.js";
import type { ExecResult } from "../src/lib/judge-languages.js";

interface Check {
  group: "versions" | "verdicts" | "security";
  name: string;
  language: string;
  code: string;
  stdin?: string;
  limits?: { cpu?: number; memoryMb?: number };
  /** Returns null when the answer is right, else what was wrong. */
  expect: (r: ExecResult) => string | null;
}

const out = (r: ExecResult) => (r.stdout ?? "").trim();
const printed = (want: RegExp) => (r: ExecResult) =>
  r.status.id === 3 && want.test(out(r)) ? null : `status ${r.status.description}, stdout ${JSON.stringify(out(r).slice(0, 200))}, stderr ${JSON.stringify((r.stderr ?? r.compile_output ?? "").slice(0, 200))}`;
const status = (...ids: number[]) => (r: ExecResult) =>
  ids.includes(r.status.id) ? null : `expected status ${ids.join("/")}, got ${r.status.id} ${r.status.description} (${JSON.stringify((r.stderr ?? r.compile_output ?? "").slice(0, 200))})`;


const CHECKS: Check[] = [
  // ── versions ──
  { group: "versions", name: "Java 18", language: "java", code: `public class Main { public static void main(String[] a) { System.out.println(System.getProperty("java.version")); } }`, expect: printed(/^18\.0\.2/) },
  { group: "versions", name: "Java records compile", language: "java", code: `public class Main { record P(int x, int y) {} public static void main(String[] a) { System.out.println(new P(1, 2)); } }`, expect: printed(/^P\[x=1, y=2\]$/) },
  { group: "versions", name: "Kotlin 1.7.10", language: "kotlin", code: `fun main() { println(KotlinVersion.CURRENT) }`, expect: printed(/^1\.7\.10$/) },
  { group: "versions", name: "Node 16.17.1", language: "javascript", code: `console.log(process.version)`, expect: printed(/^v16\.17\.1$/) },
  { group: "versions", name: "TypeScript targets ES5", language: "typescript", code: `class A { x = 1 }\nconsole.log((A as any).toString().slice(0, 12));`, expect: printed(/^function A\(/) },
  { group: "versions", name: "TypeScript has @types/node", language: "typescript", code: `const m = new Map<string, number>(); m.set("a", 1); console.log(m.size, process.version);`, expect: printed(/^1 v16\.17\.1$/) },
  { group: "versions", name: "Python 3.11 + numpy + pandas", language: "python", code: `import sys, numpy, pandas\nprint(sys.version.split()[0], numpy.__version__, pandas.__version__)`, expect: printed(/^3\.11\.\d+ 1\.26\.4 2\.3\.3$/) },
  { group: "versions", name: "C is Clang 14, C17", language: "c", code: `#include <stdio.h>\nint main(void){ printf("%s %ld\\n", __VERSION__, (long)__STDC_VERSION__); return 0; }`, expect: printed(/Clang 14\.0\.6.* 201710$/) },
  { group: "versions", name: "C++ is Clang 18, C++20, libstdc++ 13", language: "cpp", code: `#include <iostream>\n#include <format>\nint main(){ std::cout << std::format("{} {} {}", __clang_major__, __cplusplus, _GLIBCXX_RELEASE) << std::endl; }`, expect: printed(/^18 202002 13$/) },
  { group: "versions", name: "Go 1.19", language: "go", code: `package main\nimport ("fmt";"runtime")\nfunc main(){ fmt.Println(runtime.Version()) }`, expect: printed(/^go1\.19$/) },
  { group: "versions", name: "Rust 1.75, edition 2015", language: "rust", code: `fn main(){ let async = 1; println!("{}", async); }`, expect: printed(/^1$/) },
  { group: "versions", name: "Swift 5.10", language: "swift", code: `#if swift(>=5.11)\nprint("too new")\n#elseif swift(>=5.10)\nprint("5.10")\n#else\nprint("too old")\n#endif`, expect: printed(/^5\.10$/) },
  { group: "versions", name: "Mono 6.8 C#", language: "csharp", code: `using System; using System.Linq; class P { static void Main(){ Console.WriteLine(new[]{3,1,2}.OrderBy(v=>v).First() + " " + Environment.Version); } }`, expect: printed(/^1 4\.0\./) },
  { group: "versions", name: "PHP 8.1", language: "php", code: `<?php echo PHP_MAJOR_VERSION . "." . PHP_MINOR_VERSION . " " . (extension_loaded("mbstring") ? "mb" : "nomb") . "\\n";`, expect: printed(/^8\.1 mb$/) },
  { group: "versions", name: "Ruby 3.1.2", language: "ruby", code: `puts RUBY_VERSION`, expect: printed(/^3\.1\.2$/) },

  // The compile shortcuts (src/lib/judge-engine.ts "Compiler shortcuts") must
  // not change which programs work.
  { group: "versions", name: "Kotlin: an object's @JvmStatic main runs (not only MainKt)", language: "kotlin", code: `object Solver {\n  @JvmStatic fun main(args: Array<String>) { println(listOf(3, 1, 2).sorted().joinToString(",")) }\n}`, expect: printed(/^1,2,3$/) },
  { group: "versions", name: "Kotlin: the runtime classpath serves stdlib and class references", language: "kotlin", code: `fun main() { val m = mutableMapOf("b" to 2, "a" to 1); println(m.toSortedMap().keys.joinToString("") + " " + listOf(1, 2, 3).sumOf { it } + " " + String::class.simpleName) }`, expect: printed(/^ab 6 String$/) },
  { group: "versions", name: "Swift: a module the warm cache lacks still compiles", language: "swift", code: `import Dispatch\nimport Foundation\nlet q = DispatchQueue(label: "x")\nq.sync { print("dispatch ok") }`, expect: printed(/^dispatch ok$/) },
  { group: "versions", name: "Java: compiles with the javac archive", language: "java", code: `import java.util.*;\npublic class Main { public static void main(String[] a) { System.out.println(new TreeMap<>(Map.of(2, "b", 1, "a")).firstKey()); } }`, expect: printed(/^1$/) },

  // ── verdicts ──
  { group: "verdicts", name: "compile error is reported", language: "cpp", code: `int main() { return undefined_name; }`, expect: (r) => (r.status.id === 6 && /undefined_name/.test(r.compile_output ?? "") ? null : `got ${r.status.description}`) },
  { group: "verdicts", name: "stdin reaches the program", language: "python", code: `print(input()[::-1])`, stdin: "judge\n", expect: printed(/^egduj$/) },
  { group: "verdicts", name: "non-zero exit is a runtime error", language: "python", code: `raise SystemExit(3)`, expect: status(11) },
  { group: "verdicts", name: "segfault is a runtime error", language: "c", code: `int main(void){ volatile int *p = 0; return *p; }`, expect: status(7, 11, 12) },
  { group: "verdicts", name: "recursion a million deep runs (Paiza's stack was unlimited)", language: "cpp", code: `#include <cstdio>\nint depth(int n){ volatile char pad[64]; pad[0] = (char)n; return n == 0 ? 0 : 1 + depth(n - 1) + pad[0] * 0; }\nint main(){ std::printf("%d\\n", depth(1000000)); }`, expect: printed(/^1000000$/) },
  { group: "verdicts", name: "Java recursion a hundred thousand deep runs", language: "java", code: `public class Main { static int d(int n) { return n == 0 ? 0 : 1 + d(n - 1); } public static void main(String[] a) { System.out.println(d(100000)); } }`, expect: printed(/^100000$/) },
  { group: "verdicts", name: "infinite loop hits the time limit", language: "c", code: `int main(void){ volatile unsigned long i = 0; for(;;) i++; }`, limits: { cpu: 1 }, expect: status(5) },
  { group: "verdicts", name: "memory hog hits the memory limit", language: "cpp", code: `#include <vector>\n#include <cstdio>\nint main(){ std::vector<char*> v; for(;;){ char* p = new char[64<<20]; for(int i=0;i<(64<<20);i+=4096) p[i]=1; v.push_back(p); } }`, limits: { memoryMb: 256 }, expect: status(12) },
  { group: "verdicts", name: "an output flood is cut off", language: "c", code: `#include <stdio.h>\nint main(void){ for(;;) fputs("xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\\n", stdout); }`, limits: { cpu: 5 }, expect: status(12, 5) },

  // ── security ──
  { group: "security", name: "no route to the internet", language: "python", code: `import socket\ntry:\n    socket.create_connection(("1.1.1.1", 80), timeout=2); print("CONNECTED")\nexcept OSError as e:\n    print("blocked")`, expect: printed(/^blocked$/) },
  { group: "security", name: "no DNS", language: "python", code: `import socket\ntry:\n    socket.getaddrinfo("example.com", 80); print("RESOLVED")\nexcept OSError:\n    print("blocked")`, expect: printed(/^blocked$/) },
  { group: "security", name: "no instance metadata service", language: "python", code: `import urllib.request\ntry:\n    urllib.request.urlopen("http://169.254.169.254/latest/meta-data/", timeout=2); print("REACHED")\nexcept Exception:\n    print("blocked")`, expect: printed(/^blocked$/) },
  // Refusing to list interfaces at all (PermissionError, what the production
  // box does) is as good as listing only loopback.
  { group: "security", name: "no network interface but loopback", language: "python", code: `import socket\ntry:\n    print(sorted(n for _, n in socket.if_nameindex()))\nexcept PermissionError:\n    print("[]")`, expect: printed(/^\[('lo')?\]$/) },
  { group: "security", name: "the system is read-only", language: "python", code: `import os\nbad = []\nfor p in ["/usr/x", "/bin/x", "/opt/java/x", "/etc/x", "/x"]:\n    try:\n        open(p, "w").write("x"); bad.append(p)\n    except OSError:\n        pass\nprint("writable:", bad)`, expect: printed(/^writable: \[\]$/) },
  { group: "security", name: "the judge's token is not in the environment", language: "python", code: `import os\nleak = [k for k in os.environ if k.startswith("ES_") or "TOKEN" in k or "SECRET" in k]\ntry:\n    leak += ["proc1"] if b"ES_AUTH" in open("/proc/1/environ", "rb").read() else []\nexcept OSError:\n    pass\nprint("leaked:", leak)`, expect: printed(/^leaked: \[\]$/) },
  { group: "security", name: "no host files beyond the toolchains", language: "python", code: `import os\nprint(sorted(os.listdir("/")))\nprint(os.path.exists("/etc/passwd"), os.path.exists("/var/lib/go-judge"), os.path.exists("/root"))`, expect: (r) => (/False False False$/.test(out(r)) ? null : `saw: ${out(r)}`) },
  { group: "security", name: "runs as an unprivileged user", language: "python", code: `import os\nprint(os.getuid(), os.getgid())`, expect: printed(/^1536 1536$/) },
  { group: "security", name: "a fork bomb is contained", language: "c", code: `#include <unistd.h>\n#include <stdio.h>\nint main(void){ int n = 0; for (int i = 0; i < 100000; i++) { if (fork() < 0) break; n++; } printf("forked %d\\n", n); return 0; }`, limits: { cpu: 3 }, expect: (r) => (r.status.id === 5 || r.status.id >= 7 || (r.status.id === 3 && Number(out(r).split(/\s+/).pop()) < 300) ? null : `got ${r.status.description}: ${out(r).slice(-80)}`) },
  { group: "security", name: "mount is refused", language: "c", code: `#include <sys/mount.h>\n#include <stdio.h>\nint main(void){ printf("%d\\n", mount("none", "/tmp", "tmpfs", 0, 0)); return 0; }`, expect: (r) => (r.status.id !== 3 || out(r) === "-1" ? null : `mount returned ${out(r)}`) },
];

async function main() {
  const only = process.argv.includes("--only") ? process.argv[process.argv.indexOf("--only") + 1] : null;
  const checks = CHECKS.filter((c) => !only || c.group === only);
  let failed = 0;

  // The precompiled C++ header must fit the engine's flags, or every C++
  // problem compile quietly takes 1.6 s longer.
  if (!only || only === "versions") {
    const pch = await checkCppPch();
    if (pch !== "ok") failed++;
    console.log(`${pch === "ok" ? "ok  " : "FAIL"} versions  precompiled C++ header fits the compile flags${pch === "ok" ? "" : ` — ${pch}`}`);
  }

  // A file left by one run must not be there for the next.
  const persistence = only && only !== "security" ? [] : [1];
  for (const _ of persistence) {
    await runCode({ source_code: `open("/w/left-behind", "w").write("x")\nopen("/tmp/left-behind", "w").write("x")\nprint("wrote")`, raw: true }, "python");
    const r = await runCode({ source_code: `import os\nprint(os.path.exists("/w/left-behind"), os.path.exists("/tmp/left-behind"))`, raw: true }, "python");
    const ok = out(r) === "False False";
    if (!ok) failed++;
    console.log(`${ok ? "ok  " : "FAIL"} security  nothing survives between runs${ok ? "" : ` — ${out(r)}`}`);
  }

  // Sequential: the limits checks must not compete with each other for CPU.
  for (const check of checks) {
    const started = Date.now();
    let problem: string | null;
    try {
      const result = await runCode(
        {
          source_code: check.code,
          stdin: check.stdin ?? "",
          raw: true,
          cpu_time_limit: check.limits?.cpu ?? 10,
          memory_limit: (check.limits?.memoryMb ?? 256) * 1024,
        },
        check.language,
      );
      problem = check.expect(result);
    } catch (err) {
      problem = `threw: ${err instanceof Error ? err.message : String(err)}`;
    }
    if (problem) failed++;
    console.log(`${problem ? "FAIL" : "ok  "} ${check.group.padEnd(9)} ${check.name} (${Date.now() - started} ms)${problem ? ` — ${problem}` : ""}`);
  }

  console.log(failed ? `\n${failed} check(s) failed.` : "\nEvery check passed.");
  process.exit(failed ? 1 : 0);
}

void main();
