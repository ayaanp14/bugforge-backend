import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { usesPch } from "./judge-engine.js";
import { applyDriver } from "./driver-codegen.js";

// The precompiled C++ header is safe only where the program would include the
// whole library first anyway — otherwise it could change what the program means.
describe("usesPch", () => {
  const driver = "#include <bits/stdc++.h>\n#include <sys/resource.h>\nusing namespace std;\nint main() {}\n";

  it("applies to a generated C++ problem program", () => {
    const sig = { funcName: "twoSum", params: [{ name: "nums", type: "int[]" }, { name: "target", type: "int" }], returns: "int[]" } as const;
    const code = applyDriver("cpp", sig as never, "vector<int> twoSum(vector<int>& nums, int target) { return {0, 1}; }");
    assert.equal(usesPch("cpp", { source_code: code }, code), true);
  });

  it("allows blank lines and line comments before the include", () => {
    assert.equal(usesPch("cpp", { source_code: "" }, `\n// header\n\n${driver}`), true);
  });

  it("never applies to a whole program a learner wrote (raw)", () => {
    assert.equal(usesPch("cpp", { source_code: driver, raw: true }, driver), false);
  });

  it("never applies when anything else comes first", () => {
    const macroFirst = `#define int long long\n${driver}`;
    assert.equal(usesPch("cpp", { source_code: macroFirst }, macroFirst), false);
    const otherHeader = "#include <iostream>\nint main() {}\n";
    assert.equal(usesPch("cpp", { source_code: otherHeader }, otherHeader), false);
  });

  it("is C++ only", () => {
    assert.equal(usesPch("c", { source_code: driver }, driver), false);
  });
});
