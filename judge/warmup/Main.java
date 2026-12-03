import java.util.*;

public class Main {
public static int[] twoSum(int[] nums, int target) {
    Map<Integer, Integer> seen = new HashMap<>();
    for (int i = 0; i < nums.length; i++) {
        int need = target - nums[i];
        if (seen.containsKey(need)) return new int[]{seen.get(need), i};
        seen.put(nums[i], i);
    }
    return new int[0];
}

    // ---- driver (do not edit below) ----
    static int[] parseIntArray(String s) {
        s = s.trim();
        s = s.substring(1, s.length() - 1).trim();
        if (s.isEmpty()) return new int[0];
        String[] parts = s.split(",");
        int[] out = new int[parts.length];
        for (int i = 0; i < parts.length; i++) out[i] = Integer.parseInt(parts[i].trim());
        return out;
    }
    static String[] parseStringArray(String s) {
        java.util.List<String> out = new java.util.ArrayList<>();
        int i = 0;
        while (i < s.length()) {
            if (s.charAt(i) == '"') {
                int j = s.indexOf('"', i + 1);
                out.add(s.substring(i + 1, j));
                i = j + 1;
            } else i++;
        }
        return out.toArray(new String[0]);
    }
    static String parseString(String s) {
        s = s.trim();
        if (s.length() >= 2 && s.charAt(0) == '"' && s.charAt(s.length() - 1) == '"') return s.substring(1, s.length() - 1);
        return s;
    }
    static String fmtIntArray(int[] a) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < a.length; i++) { if (i > 0) sb.append(","); sb.append(a[i]); }
        return sb.append("]").toString();
    }
    static String fmtStringArray(String[] a) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < a.length; i++) { if (i > 0) sb.append(","); sb.append('"').append(a[i]).append('"'); }
        return sb.append("]").toString();
    }
    static int[][] parseIntMatrix(String s) {
        java.util.List<int[]> rows = new java.util.ArrayList<>();
        int depth = 0, start = 0;
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '[') { depth++; if (depth == 2) start = i; }
            else if (c == ']') { if (depth == 2) rows.add(parseIntArray(s.substring(start, i + 1))); depth--; }
        }
        return rows.toArray(new int[0][]);
    }
    static String fmtIntMatrix(int[][] m) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < m.length; i++) { if (i > 0) sb.append(","); sb.append(fmtIntArray(m[i])); }
        return sb.append("]").toString();
    }

    public static void main(String[] args) throws Exception {
        Scanner scin = new Scanner(System.in).useDelimiter("\\A");
        String raw = scin.hasNext() ? scin.next() : "";
        if (raw.startsWith("__CODEKAIRO_GZIN__")) {
            String b64 = raw.substring(18).replaceAll("\\s", "");
            java.util.zip.GZIPInputStream gzin = new java.util.zip.GZIPInputStream(new java.io.ByteArrayInputStream(Base64.getDecoder().decode(b64)));
            raw = new String(gzin.readAllBytes(), "UTF-8");
        }
        List<List<String>> cases = new ArrayList<>();
        List<String> cur = new ArrayList<>();
        for (String l0 : raw.split("\n")) {
            String l = l0.trim();
            if (l.equals("__CODEKAIRO_CASE__")) {
                if (!cur.isEmpty()) { cases.add(cur); cur = new ArrayList<>(); }
            } else if (!l.isEmpty()) {
                cur.add(l);
            }
        }
        if (!cur.isEmpty()) cases.add(cur);
        long __t0 = System.currentTimeMillis();
        StringBuilder OUT = new StringBuilder();
        for (List<String> lines : cases) {
            try {
                int[] nums = parseIntArray(lines.get(0));
                int target = Integer.parseInt(lines.get(1).trim());
                OUT.append(fmtIntArray(twoSum(nums, target))).append("\n");
            } catch (Exception e) {
                OUT.append("__CODEKAIRO_ERROR__: " + e).append("\n");
            }
            OUT.append("__CODEKAIRO_CASE__\n");
        }
        long __mem = (Runtime.getRuntime().totalMemory() - Runtime.getRuntime().freeMemory()) / 1024;
        OUT.append("__CODEKAIRO_STATS__ " + (System.currentTimeMillis() - __t0) + " " + __mem + "\n");
        String joined = OUT.toString();
        System.out.println("__CODEKAIRO_BEGIN__");
        if (joined.length() > 65536) {
            try {
                java.io.ByteArrayOutputStream bos = new java.io.ByteArrayOutputStream();
                java.util.zip.GZIPOutputStream gz = new java.util.zip.GZIPOutputStream(bos);
                gz.write(joined.getBytes("UTF-8"));
                gz.close();
                System.out.println("__CODEKAIRO_GZ__");
                System.out.println(Base64.getEncoder().encodeToString(bos.toByteArray()));
            } catch (Exception e) {
                System.out.print(joined);
            }
        } else {
            System.out.print(joined);
        }
    }
}