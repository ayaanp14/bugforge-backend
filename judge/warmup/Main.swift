import Foundation

func twoSum(_ nums: [Int], _ target: Int) -> [Int] {
    var seen: [Int: Int] = [:]
    for i in 0..<nums.count {
        let need = target - nums[i]
        if let j = seen[need] { return [j, i] }
        seen[nums[i]] = i
    }
    return []
}

// ---- driver (do not edit below) ----
func parseIntArray(_ s: String) -> [Int] {
    let t = s.trimmingCharacters(in: .whitespaces)
        .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
    if t.isEmpty { return [] }
    return t.split(separator: ",").compactMap { Int($0.trimmingCharacters(in: .whitespaces)) }
}
func parseStringArray(_ s: String) -> [String] {
    var out: [String] = []
    var current = ""
    var inQuotes = false
    for ch in s {
        if ch == "\"" {
            if inQuotes { out.append(current); current = "" }
            inQuotes = !inQuotes
        } else if inQuotes {
            current.append(ch)
        }
    }
    return out
}
func parseStringValue(_ s: String) -> String {
    var t = s.trimmingCharacters(in: .whitespaces)
    if t.count >= 2 && t.hasPrefix("\"") && t.hasSuffix("\"") {
        t.removeFirst()
        t.removeLast()
    }
    return t
}
func fmtIntArray(_ a: [Int]) -> String { return "[" + a.map(String.init).joined(separator: ",") + "]" }
func fmtStringArray(_ a: [String]) -> String { return "[" + a.map { "\"" + $0 + "\"" }.joined(separator: ",") + "]" }
func parseIntMatrix(_ s: String) -> [[Int]] {
    var rows: [[Int]] = []
    var depth = 0
    var cur = ""
    for ch in s {
        if ch == "[" {
            depth += 1
            if depth == 2 { cur = "[" }
        } else if ch == "]" {
            if depth == 2 { cur.append("]"); rows.append(parseIntArray(cur)) }
            depth -= 1
        } else if depth == 2 {
            cur.append(ch)
        }
    }
    return rows
}
func fmtIntMatrix(_ m: [[Int]]) -> String { return "[" + m.map(fmtIntArray).joined(separator: ",") + "]" }

let __t0 = Date()
var __out = ""
var allLines: [String] = []
while let line = readLine() {
    allLines.append(line.trimmingCharacters(in: .whitespaces))
}
var cases: [[String]] = []
var cur: [String] = []
for l in allLines {
    if l == "__CODEKAIRO_CASE__" {
        if !cur.isEmpty { cases.append(cur); cur = [] }
    } else if !l.isEmpty {
        cur.append(l)
    }
}
if !cur.isEmpty { cases.append(cur) }
for lines in cases {
    let nums = parseIntArray(lines[0])
    let target = Int(lines[1].trimmingCharacters(in: .whitespaces)) ?? 0
    __out += fmtIntArray(twoSum(nums, target)) + "\n"
    __out += "__CODEKAIRO_CASE__\n"
}
__out += "__CODEKAIRO_STATS__ \(Int(Date().timeIntervalSince(__t0) * 1000)) 0\n"
print("__CODEKAIRO_BEGIN__")
print(__out, terminator: "")
fflush(stdout)