import { STRUCTURED_DRIVER_MARK } from "./driver-structures.js";

/**
 * The thirteen languages the judge runs, and what every caller shares about
 * them: the types of a submission and its result, and wrapCode, which bolts
 * the stdin/stdout harness onto a JavaScript/Python function stub (and the
 * Java, C and C++ wrappers). How each language is compiled and run on the
 * judge is lib/judge-engine.ts.
 *
 * This file was lib/judge0.ts until 2026-12-03, when the self-hosted judge
 * (backend/judge, go-judge) replaced Judge0, Paiza, Wandbox and Piston. The
 * result keeps Judge0's shape — numeric status ids included — because every
 * consumer (batch-judge, program-judge, the routes) reads it that way.
 */

/**
 * Every route validates a language with isJudgeLanguage, so the set must
 * answer false for anything that is not one of the thirteen. An object
 * literal once did not: `map["constructor"]` is `Object`, truthy, and the
 * request went on to the driver, which crashed on a language it had never
 * heard of (QA-003). A Set has no inherited members.
 */
export const JUDGE_LANGUAGES: ReadonlySet<string> = new Set([
  "javascript",
  "typescript",
  "python",
  "java",
  "cpp",
  "c",
  "go",
  "csharp",
  "kotlin",
  "swift",
  "rust",
  "php",
  "ruby",
]);

export function isJudgeLanguage(value: unknown): value is string {
  return typeof value === "string" && JUDGE_LANGUAGES.has(value);
}

export interface ExecSubmission {
  source_code: string;
  stdin?: string;
  /** When set, a clean exit is judged against it (trimmed); otherwise the caller judges. */
  expected_output?: string;
  /** CPU budget for the run, in seconds. */
  cpu_time_limit?: number;
  /** Wall-clock ceiling for the run, in seconds; set alongside the CPU budget (lib/batch-judge.ts). */
  wall_time_limit?: number;
  /** In KB. The engine raises it to a per-language floor (a JVM cannot start in 64 MB). */
  memory_limit?: number;
  /**
   * The source is a complete program (a class Main, a script with its own
   * stdin handling) and must run exactly as written. Without this the
   * JavaScript and Python paths go through wrapCode, which recognises a
   * top-level function and bolts the sentinel driver onto it — the study
   * plans' program judge (lib/program-judge.ts) found its output ending in
   * __CODEKAIRO_BEGIN__ that way.
   */
  raw?: boolean;
}

/**
 * Status ids are Judge0's: 3 Accepted, 4 Wrong Answer, 5 Time Limit
 * Exceeded, 6 Compilation Error, 7–12 runtime errors, 13 Internal Error.
 */
export interface ExecResult {
  stdout: string | null;
  stderr: string | null;
  compile_output: string | null;
  message: string | null;
  status: {
    id: number;
    description: string;
  };
  time: string; // CPU time in seconds
  memory: number; // peak memory in KB
}

function stripAssignedInput(rawInput: string): string {
  if (rawInput.includes("=")) {
    const parts = rawInput.split("=");
    if (parts[0].length < 20 && !parts[0].includes("{") && !parts[0].includes("[")) {
      return parts.slice(1).join("=");
    }
  }
  return rawInput;
}

function wrapJavaCode(code: string): string {
  if (/public\s+static\s+void\s+main\s*\(/.test(code) || /class\s+Main\b/.test(code)) {
    return code;
  }

  const methodMatch = code.match(/public\s+([A-Za-z0-9_<>\[\],\s?]+)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)/);
  if (!methodMatch) return code;

  const [, returnTypeRaw, methodName, paramsRaw] = methodMatch;
  const returnType = returnTypeRaw.trim();
  const params = paramsRaw.trim();
  if (!/^String\s+[A-Za-z_][A-Za-z0-9_]*$/.test(params)) {
    return code;
  }

  const hasSolutionClass = /class\s+Solution\b/.test(code);
  const normalizedCode = hasSolutionClass
    ? code.replace(/public\s+class\s+Solution\b/, "class Solution")
    : `class Solution {\n${code}\n}`;
  const printResult = returnType === "boolean"
    ? 'System.out.println(result ? "true" : "false");'
    : "System.out.println(String.valueOf(result));";

  return `
import java.io.*;

${normalizedCode}

public class Main {
    private static String normalizeInput(String input) {
        if (input == null) return "";
        input = input.trim();
        if (input.contains("=")) {
            String[] parts = input.split("=", 2);
            if (parts[0].length() < 20 && !parts[0].contains("{") && !parts[0].contains("[")) {
                input = parts[1];
            }
        }
        if (input.length() >= 2 && input.startsWith("\\"") && input.endsWith("\\"")) {
            input = input.substring(1, input.length() - 1)
                .replace("\\\\\\\\", "\\\\")
                .replace("\\\\\\"", "\\"")
                .replace("\\\\n", "\\n")
                .replace("\\\\t", "\\t");
        }
        return input;
    }

    public static void main(String[] args) throws Exception {
        BufferedReader br = new BufferedReader(new InputStreamReader(System.in));
        String input = br.readLine();
        String arg = normalizeInput(input == null ? "" : input);
        Solution solution = new Solution();
        ${returnType} result = solution.${methodName}(arg);
        ${printResult}
    }
}
`;
}

function wrapCppCode(code: string): string {
  if (/\bmain\s*\(/.test(code)) {
    return code;
  }

  const methodMatch = code.match(/(bool|int|long long|double|float|string|std::string)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*(?:const)?\s*\{/);
  if (!methodMatch) return code;

  const [, returnType, methodName, paramsRaw] = methodMatch;
  const params = paramsRaw.trim();
  if (!/^(const\s+)?(std::)?string\s*&?\s+[A-Za-z_][A-Za-z0-9_]*$/.test(params)) {
    return code;
  }

  const callTarget = /class\s+Solution\b/.test(code) ? `Solution solution;\n    auto result = solution.${methodName}(arg);` : `auto result = ${methodName}(arg);`;
  const printResult = returnType === "bool"
    ? 'cout << (result ? "true" : "false") << endl;'
    : "cout << result << endl;";

  return `
#include <iostream>
#include <string>
#include <stack>
#include <vector>
#include <deque>
#include <algorithm>

using namespace std;

${code}

static string normalizeInput(string input) {
    if (input.find('=') != string::npos) {
        size_t pos = input.find('=');
        string lhs = input.substr(0, pos);
        if (lhs.size() < 20 && lhs.find('{') == string::npos && lhs.find('[') == string::npos) {
            input = input.substr(pos + 1);
        }
    }
    if (input.size() >= 2 && input.front() == '"' && input.back() == '"') {
        input = input.substr(1, input.size() - 2);
    }
    return input;
}

int main() {
    string input;
    getline(cin, input);
    string arg = normalizeInput(input);
    ${callTarget}
    ${printResult}
    return 0;
}
`;
}

function wrapCCode(code: string): string {
  if (/\bmain\s*\(/.test(code)) {
    return code;
  }

  const methodMatch = code.match(/(bool|int|char\s*\*)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)\s*\{/);
  if (!methodMatch) return code;

  const [, returnTypeRaw, methodName, paramsRaw] = methodMatch;
  const returnType = returnTypeRaw.replace(/\s+/g, " ").trim();
  const params = paramsRaw.trim();
  if (!/^(const\s+)?char\s*\*\s*[A-Za-z_][A-Za-z0-9_]*$/.test(params)) {
    return code;
  }

  const invocation = returnType === "char *"
    ? `char *result = ${methodName}(arg);\n    if (result != NULL) {\n        printf("%s\\n", result);\n    }`
    : returnType === "bool"
      ? `bool result = ${methodName}(arg);\n    printf("%s\\n", result ? "true" : "false");`
      : `int result = ${methodName}(arg);\n    printf("%d\\n", result);`;

  return `
#include <stdio.h>
#include <string.h>
#include <stdbool.h>

${code}

static void normalize_input(char *input) {
    size_t len = strlen(input);
    while (len > 0 && (input[len - 1] == '\\n' || input[len - 1] == '\\r')) {
        input[--len] = '\\0';
    }
    char *eq = strchr(input, '=');
    if (eq != NULL) {
        size_t lhs_len = (size_t)(eq - input);
        if (lhs_len < 20) {
            int lhs_has_brace = 0;
            int lhs_has_bracket = 0;
            for (size_t i = 0; i < lhs_len; i++) {
                if (input[i] == '{') lhs_has_brace = 1;
                if (input[i] == '[') lhs_has_bracket = 1;
            }
            if (!lhs_has_brace && !lhs_has_bracket) {
            memmove(input, eq + 1, strlen(eq + 1) + 1);
            len = strlen(input);
            }
        }
    }
    if (len >= 2 && input[0] == '"' && input[len - 1] == '"') {
        memmove(input, input + 1, len - 2);
        input[len - 2] = '\\0';
    }
}

int main(void) {
    char input[10000];
    if (!fgets(input, sizeof(input), stdin)) {
        input[0] = '\\0';
    }
    normalize_input(input);
    char *arg = input;
    ${invocation}
    return 0;
}
`;
}

export function wrapCode(code: string, language: string): string {
  // A tree/list/design driver (lib/driver-structures.ts) is already a whole
  // program; wrapping it would bolt a second harness onto it. User code can
  // never carry this marker (containsReservedMarker refuses __CODEKAIRO_).
  if (code.includes(STRUCTURED_DRIVER_MARK)) return code;
  if (language === "javascript") {
    // Match only TOP-LEVEL declarations (anchored to line start) so nested
    // helper functions inside the solution are never mistaken for the entry
    // point. Fall back to unanchored patterns for oddly formatted code.
    const functionMatch =
      code.match(/^(?:var|let|const)\s+([a-zA-Z0-9_]+)\s*=\s*(?:async\s*)?(?:function\s*\(|(?:\([^)]*\)|[a-zA-Z0-9_]+)\s*=>)/m) ||
      code.match(/^(?:async\s+)?function\s+([a-zA-Z0-9_]+)\s*\(/m) ||
      code.match(/function\s+([a-zA-Z0-9_]+)\s*\(/) ||
      code.match(/(?:var|let|const)\s+([a-zA-Z0-9_]+)\s*=\s*(?:function\s*\(|(?:\([^)]*\)|[a-zA-Z0-9_]+)\s*=>)/);
    const functionName = functionMatch ? functionMatch[1] : null;

    if (!functionName) return code;

    // User code occupies wrapped lines 2..userCodeEndLine (the template opens
    // with one newline), letting the harness map stack lines to editor lines.
    const userCodeEndLine = code.split("\n").length + 1;

    return `
${code}

const fs = require('fs');
let input = fs.readFileSync(0, 'utf8').trim();
if (input.startsWith("__CODEKAIRO_GZIN__")) {
  const __zlibIn = require('zlib');
  const __b64 = input.slice("__CODEKAIRO_GZIN__".length).replace(/\\s+/g, "");
  input = __zlibIn.gunzipSync(Buffer.from(__b64, "base64")).toString("utf8").trim();
}

/**
 * Parses input string into an array of arguments.
 * Handles "var1=val1, var2=val2" format or plain JSON values.
 */
const parseArgs = (rawInput) => {
  // The lookbehind starts a match only where a name can start. Without it a
  // long run of letters with no "=" (a string input) was retried from every
  // position, each retry backtracking over the rest of the run: quadratic.
  // A 1,000-letter input cost ~half a million steps before the solution ran
  // (reverse-degree-of-a-string, 2026-10-23: Python 3.2 s -> 0.17 s on its
  // suite). Same matches: one that could start mid-word starts earlier too.
  const varRegex = /(?<![a-zA-Z_])([a-zA-Z_]\\w*)\\s*=/g;
  const matches = [];
  let match;
  while ((match = varRegex.exec(rawInput)) !== null) {
    matches.push(match);
  }
  
  if (matches.length === 0) {
    // No assignments: whole input as one JSON value, else one JSON value per line
    try { return [JSON.parse(rawInput)]; } catch {}
    const lines = rawInput.split(/\\r?\\n/).filter((l) => l.trim() !== "");
    return lines.map((l) => { try { return JSON.parse(l); } catch { return l; } });
  }

  const args = [];
  for (let i = 0; i < matches.length; i++) {
    const start = matches[i].index + matches[i][0].length;
    const end = (i + 1 < matches.length) ? matches[i+1].index : rawInput.length;
    let rawValue = rawInput.substring(start, end).trim();
    if (rawValue.endsWith(',')) rawValue = rawValue.slice(0, -1).trim();
    
    try {
      args.push(JSON.parse(rawValue));
    } catch {
      args.push(rawValue);
    }
  }
  return args;
};

// Batch protocol (see src/lib/batch.ts): one sentinel-separated chunk per case.
// Output is buffered; large results are gzipped so any suite fits the
// engine's stdout cap in a single run.
const __t0 = Date.now();
const __outLines = [];
const __chunks = input.split("__CODEKAIRO_CASE__").map((c) => c.trim()).filter((c) => c !== "");
for (const __chunk of __chunks) {
  try {
    const args = parseArgs(__chunk);
    const result = ${functionName}(...args);
    if (typeof result === "string") {
      __outLines.push(result);
    } else if (typeof result === "bigint") {
      __outLines.push(result.toString());
    } else {
      __outLines.push(JSON.stringify(result, (key, value) =>
        typeof value === "bigint" ? value.toString() : value
      ));
    }
  } catch (err) {
    let lineNote = "";
    const stackText = err && err.stack ? String(err.stack) : "";
    const lineRegex = /:(\\d+):\\d+/g;
    let frame;
    while ((frame = lineRegex.exec(stackText)) !== null) {
      const ln = parseInt(frame[1], 10);
      if (ln >= 2 && ln <= ${userCodeEndLine}) {
        lineNote = " (line " + (ln - 1) + ")";
        break;
      }
    }
    const msg = err && err.message ? err.message : String(err);
    __outLines.push("__CODEKAIRO_ERROR__: Execution error" + lineNote + ": " + msg);
  }
  __outLines.push("__CODEKAIRO_CASE__");
}
__outLines.push("__CODEKAIRO_STATS__ " + (Date.now() - __t0) + " " + Math.round(process.memoryUsage().rss / 1024));
const __joined = __outLines.join("\\n") + "\\n";
// Everything the solution printed on its own sits above this line; the judge
// reads only what follows it (src/lib/batch.ts BEGIN_MARKER).
process.stdout.write("__CODEKAIRO_BEGIN__\\n");
if (__joined.length > 65536) {
  const __zlib = require("zlib");
  process.stdout.write("__CODEKAIRO_GZ__\\n" + __zlib.gzipSync(Buffer.from(__joined)).toString("base64") + "\\n");
} else {
  process.stdout.write(__joined);
}
`;
  }

  if (language === "python") {
    // Anchored to line start so nested (indented) defs inside the solution
    // are never mistaken for the entry point.
    const funcMatch =
      code.match(/^def\s+([a-zA-Z0-9_]+)\s*\(/m) ||
      code.match(/def\s+([a-zA-Z0-9_]+)\s*\(/);
    const funcName = funcMatch ? funcMatch[1] : null;

    if (!funcName) return code;

    // User code occupies wrapped lines 2..userCodeEndLine (the template opens
    // with one newline), letting the harness map traceback lines to editor lines.
    const userCodeEndLine = code.split("\n").length + 1;

    return `
${code}

import sys
import json
import re

def parse_args(input_data):
    # Lookbehind: see the JavaScript harness above (without it a long run of
    # letters with no "=" is scanned in quadratic time).
    var_regex = r'(?<![a-zA-Z_])([a-zA-Z_]\\w*)\\s*='
    matches = list(re.finditer(var_regex, input_data))
    
    if not matches:
        # No assignments: whole input as one JSON value, else one JSON value per line
        try:
            return [json.loads(input_data)]
        except:
            pass
        parsed_lines = []
        for line in input_data.splitlines():
            line = line.strip()
            if not line:
                continue
            try:
                parsed_lines.append(json.loads(line))
            except:
                parsed_lines.append(line)
        return parsed_lines if parsed_lines else [input_data]
            
    parsed_args = []
    for i, match in enumerate(matches):
        start = match.end()
        end = matches[i+1].start() if i + 1 < len(matches) else len(input_data)
        raw_value = input_data[start:end].strip()
        if raw_value.endswith(','):
            raw_value = raw_value[:-1].strip()
            
        try:
            parsed_args.append(json.loads(raw_value))
        except:
            # Handle unquoted strings
            parsed_args.append(raw_value)
    return parsed_args

input_data = sys.stdin.read().strip()
if input_data.startswith("__CODEKAIRO_GZIN__"):
    import gzip
    import base64
    __b64 = "".join(input_data[len("__CODEKAIRO_GZIN__"):].split())
    input_data = gzip.decompress(base64.b64decode(__b64)).decode("utf-8").strip()

# Batch protocol (see src/lib/batch.ts): one sentinel-separated chunk per case.
# Output is buffered; large results are gzipped so any suite fits the
# engine's stdout cap in a single run.
import time as __time_mod
__t0 = __time_mod.time()
__out_lines = []
for __chunk in input_data.split("__CODEKAIRO_CASE__"):
    __chunk = __chunk.strip()
    if __chunk == "":
        continue
    try:
        args = parse_args(__chunk)
        result = ${funcName}(*args)
        if isinstance(result, str):
            __out_lines.append(result)
        elif isinstance(result, bool):
            __out_lines.append(json.dumps(result, separators=(",", ":")))
        elif isinstance(result, (int, float)):
            __out_lines.append(str(result))
        else:
            __out_lines.append(json.dumps(result, separators=(",", ":")))
    except Exception as e:
        import traceback
        line_note = ""
        for frame in reversed(traceback.extract_tb(sys.exc_info()[2])):
            if 2 <= frame.lineno <= ${userCodeEndLine}:
                line_note = " (line %d)" % (frame.lineno - 1)
                break
        __out_lines.append("__CODEKAIRO_ERROR__: Execution error%s: %s" % (line_note, str(e)))
    __out_lines.append("__CODEKAIRO_CASE__")
try:
    import resource as __res_mod
    __peak_kb = __res_mod.getrusage(__res_mod.RUSAGE_SELF).ru_maxrss
except Exception:
    __peak_kb = 0
__out_lines.append("__CODEKAIRO_STATS__ %d %d" % (int((__time_mod.time() - __t0) * 1000), __peak_kb))
__joined = "\\n".join(__out_lines) + "\\n"
# Everything the solution printed on its own sits above this line; the judge
# reads only what follows it (src/lib/batch.ts BEGIN_MARKER).
sys.stdout.write("__CODEKAIRO_BEGIN__\\n")
if len(__joined) > 65536:
    import gzip
    import base64
    sys.stdout.write("__CODEKAIRO_GZ__\\n" + base64.b64encode(gzip.compress(__joined.encode("utf-8"))).decode("ascii") + "\\n")
else:
    sys.stdout.write(__joined)
`;
  }

  if (language === "java") {
    return wrapJavaCode(code);
  }

  if (language === "cpp") {
    return wrapCppCode(code);
  }

  if (language === "c") {
    return wrapCCode(code);
  }

  return code;
}
