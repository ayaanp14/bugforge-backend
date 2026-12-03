fun twoSum(nums: IntArray, target: Int): IntArray {
    val seen = HashMap<Int, Int>()
    for (i in nums.indices) {
        val need = target - nums[i]
        if (seen.containsKey(need)) return intArrayOf(seen[need]!!, i)
        seen[nums[i]] = i
    }
    return intArrayOf()
}

// ---- driver (do not edit below) ----
fun parseIntArray(s: String): IntArray {
    val t = s.trim().removePrefix("[").removeSuffix("]").trim()
    if (t.isEmpty()) return intArrayOf()
    return t.split(",").map { it.trim().toInt() }.toIntArray()
}
fun parseStringArray(s: String): Array<String> {
    val out = ArrayList<String>()
    var i = 0
    while (i < s.length) {
        if (s[i] == '"') {
            val j = s.indexOf('"', i + 1)
            out.add(s.substring(i + 1, j))
            i = j + 1
        } else i++
    }
    return out.toTypedArray()
}
fun parseStringValue(s: String): String {
    val t = s.trim()
    return if (t.length >= 2 && t.first() == '"' && t.last() == '"') t.substring(1, t.length - 1) else t
}
fun fmtIntArray(a: IntArray): String = a.joinToString(",", "[", "]")
fun fmtStringArray(a: Array<String>): String = a.joinToString(",", "[", "]") { "\"" + it + "\"" }
fun parseIntMatrix(s: String): Array<IntArray> {
    val rows = ArrayList<IntArray>()
    var depth = 0
    var start = 0
    for (i in s.indices) {
        val c = s[i]
        if (c == '[') { depth++; if (depth == 2) start = i }
        else if (c == ']') { if (depth == 2) rows.add(parseIntArray(s.substring(start, i + 1))); depth-- }
    }
    return rows.toTypedArray()
}
fun fmtIntMatrix(m: Array<IntArray>): String = m.joinToString(",", "[", "]") { fmtIntArray(it) }

fun main() {
    var raw = generateSequence(::readLine).joinToString("\n")
    if (raw.startsWith("__CODEKAIRO_GZIN__")) {
        val b64 = raw.substring(18).replace(Regex("\\s"), "")
        val gzin = java.util.zip.GZIPInputStream(java.io.ByteArrayInputStream(java.util.Base64.getDecoder().decode(b64)))
        raw = gzin.readBytes().toString(Charsets.UTF_8)
    }
    val allLines = raw.split("\n").map { it.trim() }
    val cases = ArrayList<List<String>>()
    var cur = ArrayList<String>()
    for (l in allLines) {
        if (l == "__CODEKAIRO_CASE__") {
            if (cur.isNotEmpty()) { cases.add(cur); cur = ArrayList() }
        } else if (l.isNotEmpty()) {
            cur.add(l)
        }
    }
    if (cur.isNotEmpty()) cases.add(cur)
    val __t0 = System.currentTimeMillis()
    val OUT = StringBuilder()
    for (lines in cases) {
        try {
            val nums = parseIntArray(lines[0])
            val target = lines[1].trim().toInt()
            OUT.append(fmtIntArray(twoSum(nums, target))).append("\n")
        } catch (e: Exception) {
            OUT.append("__CODEKAIRO_ERROR__: " + e).append("\n")
        }
        OUT.append("__CODEKAIRO_CASE__\n")
    }
    val __mem = (Runtime.getRuntime().totalMemory() - Runtime.getRuntime().freeMemory()) / 1024
    OUT.append("__CODEKAIRO_STATS__ " + (System.currentTimeMillis() - __t0) + " " + __mem + "\n")
    val joined = OUT.toString()
    println("__CODEKAIRO_BEGIN__")
    if (joined.length > 65536) {
        val bos = java.io.ByteArrayOutputStream()
        val gz = java.util.zip.GZIPOutputStream(bos)
        gz.write(joined.toByteArray(Charsets.UTF_8))
        gz.close()
        println("__CODEKAIRO_GZ__")
        println(java.util.Base64.getEncoder().encodeToString(bos.toByteArray()))
    } else {
        print(joined)
    }
}