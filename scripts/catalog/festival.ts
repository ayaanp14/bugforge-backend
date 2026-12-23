/**
 * Festival problems — original problems written for a festival, which stay in
 * the catalogue afterwards like any other problem.
 *
 * Diwali 2026 (8 November): an Easy fixed-size sliding window, that day's
 * daily kata and the technique the Diwali video teaches. The campaign around it
 * was removed on 2026-11-14; the problem keeps its submissions and its place.
 *
 * Christmas 2026 (23–29 December): two problems for the week — an Easy greedy
 * (Wrapping the Presents: sort both lists, match them with two pointers) and a
 * Medium grid BFS (Sleigh Through the Snowdrifts: fewest moves across a town
 * map). Like the diyas, they stay in the catalogue after the week.
 *
 * JS solutions must be Node 12-safe: no ??, ?., at(), replaceAll, flat.
 */
import { code, describe, explain, fmtIntArr, fmtIntMat, pick, ri, type CatalogProblem, type Rng } from "./types.js";

export const FESTIVAL_PROBLEMS: CatalogProblem[] = [

  // ── Brightest String of Diyas (Diwali 2026) ─────────────────────
  (() => {
    const ref = (brightness: number[], k: number) => {
      let sum = 0;
      for (let i = 0; i < k; i++) sum += brightness[i];
      let best = sum;
      for (let i = k; i < brightness.length; i++) {
        sum += brightness[i] - brightness[i - k];
        if (sum > best) best = sum;
      }
      return best;
    };
    return {
      slug: "brightest-string-of-diyas",
      title: "Brightest String of Diyas",
      difficulty: "EASY" as const,
      tags: ["Array", "Sliding Window"],
      signature: {
        funcName: "brightestStretch",
        params: [{ name: "brightness", type: "int[]" as const }, { name: "k", type: "int" as const }],
        returns: "int" as const,
      },
      description: describe(
        "It is Diwali, and a row of diyas lines the balcony. `brightness[i]` is how brightly the `i`-th diya burns.\n\nYour camera frame fits exactly `k` **consecutive** diyas. Return the largest total brightness any one photo can capture.",
        [
          { in: "brightness = [3,1,4,1,5,9,2], k = 3", out: "16", note: "Sliding the frame along gives 8, 6, 10, 15 and finally 16, over `[5,9,2]`: no other three neighbours burn brighter together." },
          { in: "brightness = [7,7,7], k = 3", out: "21", note: "The frame holds the whole row." },
          { in: "brightness = [0,8,0,0,6], k = 1", out: "8", note: "With room for one diya, pick the brightest." },
        ],
        ["1 <= k <= brightness.length <= 10^5", "0 <= brightness[i] <= 10^4"]),
      hints: [
        "Adding up every frame from scratch costs `k` steps a frame. What changes when the frame moves one diya to the right?",
        "Exactly one diya enters on the right and one leaves on the left — every diya in between is shared by both frames.",
        "Keep the frame's running total: add the new diya, subtract the one that left, and remember the best total seen.",
      ],
      editorial: explain({
        idea: "Neighbouring frames share all but two diyas, so slide one window of size `k` across the row and update its sum in O(1) per step instead of re-adding `k` numbers.",
        steps: [
          "Sum the first `k` diyas; that is the first frame and the best so far.",
          "For each `i` from `k` to the end: add `brightness[i]`, subtract `brightness[i - k]`.",
          "After each step, keep the larger of the best and the current sum.",
        ],
        why: "Every frame of `k` consecutive diyas starts at some index `0 … n - k`, and the loop visits each start exactly once; the running sum equals that frame's total because it adds the one diya entering and removes the one leaving.",
        time: "O(n)",
        space: "O(1)",
        pitfalls: [
          "Start `best` at the first frame's sum, not at 0 — that is only safe here because brightness is never negative.",
          "Subtract `brightness[i - k]`, not `brightness[i - k + 1]`: the diya leaving is the one `k` places back.",
        ],
      }),
      examples: [
        { input: "[3,1,4,1,5,9,2]\n3", expectedOutput: "16" },
        { input: "[7,7,7]\n3", expectedOutput: "21" },
        { input: "[0,8,0,0,6]\n1", expectedOutput: "8" },
      ],
      gen: (rng: Rng) => {
        const n = pick(rng, [ri(rng, 1, 8), ri(rng, 9, 60), ri(rng, 60, 400)]);
        const hi = pick(rng, [1, 9, 100, 10000]);
        const brightness = Array.from({ length: n }, () => ri(rng, 0, hi));
        const k = rng() < 0.1 ? pick(rng, [1, n]) : ri(rng, 1, n);
        return { input: `${fmtIntArr(brightness)}\n${k}`, expectedOutput: String(ref(brightness, k)) };
      },
      solutions: {
        python: code`
          from typing import List

          def brightestStretch(brightness: List[int], k: int) -> int:
              total = sum(brightness[:k])
              best = total
              for i in range(k, len(brightness)):
                  total += brightness[i] - brightness[i - k]
                  best = max(best, total)
              return best
        `,
        javascript: code`
          var brightestStretch = function(brightness, k) {
              var total = 0;
              for (var i = 0; i < k; i++) total += brightness[i];
              var best = total;
              for (var j = k; j < brightness.length; j++) {
                  total += brightness[j] - brightness[j - k];
                  if (total > best) best = total;
              }
              return best;
          };
        `,
        typescript: code`
          function brightestStretch(brightness: number[], k: number): number {
              var total = 0;
              for (var i = 0; i < k; i++) total += brightness[i];
              var best = total;
              for (var j = k; j < brightness.length; j++) {
                  total += brightness[j] - brightness[j - k];
                  if (total > best) best = total;
              }
              return best;
          }
        `,
        java: code`
          public static int brightestStretch(int[] brightness, int k) {
              int total = 0;
              for (int i = 0; i < k; i++) total += brightness[i];
              int best = total;
              for (int i = k; i < brightness.length; i++) {
                  total += brightness[i] - brightness[i - k];
                  if (total > best) best = total;
              }
              return best;
          }
        `,
        cpp: code`
          int brightestStretch(vector<int>& brightness, int k) {
              int total = 0;
              for (int i = 0; i < k; i++) total += brightness[i];
              int best = total;
              for (int i = k; i < (int) brightness.size(); i++) {
                  total += brightness[i] - brightness[i - k];
                  if (total > best) best = total;
              }
              return best;
          }
        `,
        c: code`
          int brightestStretch(int* brightness, int brightnessSize, int k) {
              int total = 0;
              for (int i = 0; i < k; i++) total += brightness[i];
              int best = total;
              for (int i = k; i < brightnessSize; i++) {
                  total += brightness[i] - brightness[i - k];
                  if (total > best) best = total;
              }
              return best;
          }
        `,
        csharp: code`
          public static int BrightestStretch(int[] brightness, int k)
          {
              int total = 0;
              for (int i = 0; i < k; i++) total += brightness[i];
              int best = total;
              for (int i = k; i < brightness.Length; i++)
              {
                  total += brightness[i] - brightness[i - k];
                  if (total > best) best = total;
              }
              return best;
          }
        `,
        go: code`
          func brightestStretch(brightness []int, k int) int {
              total := 0
              for i := 0; i < k; i++ {
                  total += brightness[i]
              }
              best := total
              for i := k; i < len(brightness); i++ {
                  total += brightness[i] - brightness[i-k]
                  if total > best {
                      best = total
                  }
              }
              return best
          }
        `,
        kotlin: code`
          fun brightestStretch(brightness: IntArray, k: Int): Int {
              var total = 0
              for (i in 0 until k) total += brightness[i]
              var best = total
              for (i in k until brightness.size) {
                  total += brightness[i] - brightness[i - k]
                  if (total > best) best = total
              }
              return best
          }
        `,
        swift: code`
          func brightestStretch(_ brightness: [Int], _ k: Int) -> Int {
              var total = 0
              for i in 0..<k { total += brightness[i] }
              var best = total
              var i = k
              while i < brightness.count {
                  total += brightness[i] - brightness[i - k]
                  if total > best { best = total }
                  i += 1
              }
              return best
          }
        `,
        rust: code`
          fn brightestStretch(brightness: Vec<i32>, k: i32) -> i32 {
              let k = k as usize;
              let mut total: i32 = brightness[..k].iter().sum();
              let mut best = total;
              for i in k..brightness.len() {
                  total += brightness[i] - brightness[i - k];
                  if total > best {
                      best = total;
                  }
              }
              best
          }
        `,
        php: code`
          function brightestStretch($brightness, $k) {
              $total = 0;
              for ($i = 0; $i < $k; $i++) $total += $brightness[$i];
              $best = $total;
              $n = count($brightness);
              for ($i = $k; $i < $n; $i++) {
                  $total += $brightness[$i] - $brightness[$i - $k];
                  if ($total > $best) $best = $total;
              }
              return $best;
          }
        `,
        ruby: code`
          def brightestStretch(brightness, k)
            total = brightness[0, k].sum
            best = total
            (k...brightness.length).each do |i|
              total += brightness[i] - brightness[i - k]
              best = total if total > best
            end
            best
          end
        `,
      },
    };
  })(),

  // ── Wrapping the Presents (Christmas 2026) ──────────────────────
  (() => {
    const ref = (gifts: number[], rolls: number[]) => {
      const g = gifts.slice().sort((a, b) => a - b);
      const r = rolls.slice().sort((a, b) => a - b);
      let i = 0;
      for (let j = 0; j < r.length && i < g.length; j++) {
        if (r[j] >= g[i]) i++;
      }
      return i;
    };
    // Mostly short lists, a quarter in the hundreds, a few long ones: the
    // suite is 5,000 cases and a 30,000-long pair would add nothing the
    // greedy's correctness depends on.
    const lengthOf = (rng: Rng) => {
      const x = rng();
      if (x < 0.3) return ri(rng, 1, 6);
      if (x < 0.7) return ri(rng, 7, 40);
      if (x < 0.95) return ri(rng, 41, 300);
      return ri(rng, 301, 1500);
    };
    return {
      slug: "wrapping-the-presents",
      title: "Wrapping the Presents",
      difficulty: "EASY" as const,
      tags: ["Array", "Greedy", "Sorting", "Two Pointers"],
      signature: {
        funcName: "wrapPresents",
        params: [{ name: "gifts", type: "int[]" as const }, { name: "rolls", type: "int[]" as const }],
        returns: "int" as const,
      },
      description: describe(
        "It is Christmas Eve and the presents are still unwrapped. `gifts[i]` is how much wrapping paper the `i`-th gift needs, and `rolls[j]` is how much paper the `j`-th roll holds.\n\nA roll can wrap **at most one** gift, and only a gift that needs **no more** paper than the roll holds. Return the largest number of gifts that can be wrapped.",
        [
          { in: "gifts = [4,1,9,6], rolls = [5,3,2]", out: "2", note: "The roll of 2 wraps the gift needing 1 and the roll of 5 wraps the gift needing 4. The roll of 3 is too small for any gift left, and nothing holds enough for 6 or 9." },
          { in: "gifts = [5,5,5], rolls = [4,4]", out: "0", note: "Every roll is one sheet short." },
          { in: "gifts = [2,2,3], rolls = [3,2,2,10]", out: "3", note: "The two rolls of 2 take the gifts of 2 and the roll of 3 takes the gift of 3, leaving the big roll spare." },
        ],
        ["1 <= gifts.length, rolls.length <= 3 * 10^4", "1 <= gifts[i], rolls[j] <= 10^9"]),
      hints: [
        "Which gift is the easiest to wrap? Start there — it can never hurt to wrap the smallest gift first.",
        "For that smallest gift, which roll should it use? A roll that fits it with as little to spare as possible keeps the bigger rolls for bigger gifts.",
        "Sort both lists. Walk the rolls from smallest up with one pointer and the gifts with another: if the current roll fits the current gift, wrap it and move both; otherwise this roll fits nothing left, so skip it.",
      ],
      editorial: explain({
        idea: "Match the smallest unwrapped gift with the smallest roll that can hold it. After sorting both lists that is a single two-pointer walk.",
        steps: [
          "Sort `gifts` and `rolls` in ascending order.",
          "Keep `i` on the smallest unwrapped gift and walk `j` over the rolls from the smallest.",
          "If `rolls[j] >= gifts[i]`, wrap it: advance `i`. Either way advance `j` — a roll that cannot hold the smallest gift left cannot hold any gift.",
          "When either list runs out, `i` is the number of gifts wrapped.",
        ],
        why: "Take any best assignment. If the smallest gift is unwrapped there, swap it in for whatever gift the smallest fitting roll holds — the count stays the same. If the smallest gift uses a bigger roll than the smallest one that fits, swap the two rolls: the smaller roll still fits the smallest gift and the bigger roll fits whatever the smaller one held. So some best assignment makes the greedy's first choice, and the same argument repeats on what is left.",
        time: "O(n log n + m log m)",
        space: "O(n + m) for the sorted copies (O(1) extra if sorting in place is allowed)",
        pitfalls: [
          "Pairing gifts with rolls in the order given fails: gifts `[4,1]` and rolls `[1,4]` paired index by index wrap only the 1, where sorting first wraps both.",
          "Skipping a gift instead of a roll is wrong — when the current roll is too small, it is the roll that is useless, not the gift.",
          "A roll that holds exactly what a gift needs is enough (`>=`, not `>`).",
        ],
      }),
      examples: [
        { input: "[4,1,9,6]\n[5,3,2]", expectedOutput: "2" },
        { input: "[5,5,5]\n[4,4]", expectedOutput: "0" },
        { input: "[2,2,3]\n[3,2,2,10]", expectedOutput: "3" },
      ],
      gen: (rng: Rng) => {
        const hi = pick(rng, [5, 20, 1000, 1000000000]);
        // Rolls drawn from a smaller, equal or larger range than the gifts, so
        // the answer runs from none wrapped to every gift wrapped.
        const rollHi = Math.max(1, Math.min(1000000000, Math.floor(hi * pick(rng, [0.5, 1, 1, 2]))));
        const gifts = Array.from({ length: lengthOf(rng) }, () => ri(rng, 1, hi));
        const rolls = Array.from({ length: lengthOf(rng) }, () => ri(rng, 1, rollHi));
        return { input: `${fmtIntArr(gifts)}\n${fmtIntArr(rolls)}`, expectedOutput: String(ref(gifts, rolls)) };
      },
      solutions: {
        python: code`
          from typing import List

          def wrapPresents(gifts: List[int], rolls: List[int]) -> int:
              g = sorted(gifts)
              r = sorted(rolls)
              i = 0
              for paper in r:
                  if i == len(g):
                      break
                  if paper >= g[i]:
                      i += 1
              return i
        `,
        javascript: code`
          var wrapPresents = function(gifts, rolls) {
              var g = gifts.slice().sort(function(a, b) { return a - b; });
              var r = rolls.slice().sort(function(a, b) { return a - b; });
              var i = 0;
              for (var j = 0; j < r.length && i < g.length; j++) {
                  if (r[j] >= g[i]) i++;
              }
              return i;
          };
        `,
        typescript: code`
          function wrapPresents(gifts: number[], rolls: number[]): number {
              var g = gifts.slice().sort(function(a, b) { return a - b; });
              var r = rolls.slice().sort(function(a, b) { return a - b; });
              var i = 0;
              for (var j = 0; j < r.length && i < g.length; j++) {
                  if (r[j] >= g[i]) i++;
              }
              return i;
          }
        `,
        java: code`
          public static int wrapPresents(int[] gifts, int[] rolls) {
              int[] g = gifts.clone();
              int[] r = rolls.clone();
              Arrays.sort(g);
              Arrays.sort(r);
              int i = 0;
              for (int j = 0; j < r.length && i < g.length; j++) {
                  if (r[j] >= g[i]) i++;
              }
              return i;
          }
        `,
        cpp: code`
          int wrapPresents(vector<int>& gifts, vector<int>& rolls) {
              vector<int> g(gifts.begin(), gifts.end());
              vector<int> r(rolls.begin(), rolls.end());
              sort(g.begin(), g.end());
              sort(r.begin(), r.end());
              int i = 0;
              for (int j = 0; j < (int) r.size() && i < (int) g.size(); j++) {
                  if (r[j] >= g[i]) i++;
              }
              return i;
          }
        `,
        c: code`
          static int cmpAscPresents(const void* a, const void* b) {
              int x = *(const int*) a;
              int y = *(const int*) b;
              return (x > y) - (x < y);
          }

          int wrapPresents(int* gifts, int giftsSize, int* rolls, int rollsSize) {
              int* g = (int*) malloc((size_t) giftsSize * sizeof(int));
              int* r = (int*) malloc((size_t) rollsSize * sizeof(int));
              for (int k = 0; k < giftsSize; k++) g[k] = gifts[k];
              for (int k = 0; k < rollsSize; k++) r[k] = rolls[k];
              qsort(g, (size_t) giftsSize, sizeof(int), cmpAscPresents);
              qsort(r, (size_t) rollsSize, sizeof(int), cmpAscPresents);
              int i = 0;
              for (int j = 0; j < rollsSize && i < giftsSize; j++) {
                  if (r[j] >= g[i]) i++;
              }
              free(g);
              free(r);
              return i;
          }
        `,
        csharp: code`
          public static int WrapPresents(int[] gifts, int[] rolls)
          {
              int[] g = (int[]) gifts.Clone();
              int[] r = (int[]) rolls.Clone();
              Array.Sort(g);
              Array.Sort(r);
              int i = 0;
              for (int j = 0; j < r.Length && i < g.Length; j++)
              {
                  if (r[j] >= g[i]) i++;
              }
              return i;
          }
        `,
        go: code`
          func wrapPresents(gifts []int, rolls []int) int {
              g := append([]int{}, gifts...)
              r := append([]int{}, rolls...)
              sort.Ints(g)
              sort.Ints(r)
              i := 0
              for j := 0; j < len(r) && i < len(g); j++ {
                  if r[j] >= g[i] {
                      i++
                  }
              }
              return i
          }
        `,
        kotlin: code`
          fun wrapPresents(gifts: IntArray, rolls: IntArray): Int {
              val g = gifts.sortedArray()
              val r = rolls.sortedArray()
              var i = 0
              for (paper in r) {
                  if (i == g.size) break
                  if (paper >= g[i]) i++
              }
              return i
          }
        `,
        swift: code`
          func wrapPresents(_ gifts: [Int], _ rolls: [Int]) -> Int {
              let g = gifts.sorted()
              let r = rolls.sorted()
              var i = 0
              for paper in r {
                  if i == g.count { break }
                  if paper >= g[i] { i += 1 }
              }
              return i
          }
        `,
        rust: code`
          fn wrapPresents(gifts: Vec<i32>, rolls: Vec<i32>) -> i32 {
              let mut g = gifts.clone();
              let mut r = rolls.clone();
              g.sort();
              r.sort();
              let mut i = 0usize;
              for paper in r.iter() {
                  if i == g.len() {
                      break;
                  }
                  if *paper >= g[i] {
                      i += 1;
                  }
              }
              i as i32
          }
        `,
        php: code`
          function wrapPresents($gifts, $rolls) {
              $g = $gifts;
              $r = $rolls;
              sort($g);
              sort($r);
              $i = 0;
              $n = count($g);
              foreach ($r as $paper) {
                  if ($i == $n) break;
                  if ($paper >= $g[$i]) $i++;
              }
              return $i;
          }
        `,
        ruby: code`
          def wrapPresents(gifts, rolls)
            g = gifts.sort
            r = rolls.sort
            i = 0
            r.each do |paper|
              break if i == g.length
              i += 1 if paper >= g[i]
            end
            i
          end
        `,
      },
    };
  })(),

  // ── Sleigh Through the Snowdrifts (Christmas 2026) ──────────────
  (() => {
    const ref = (grid: number[][]) => {
      const m = grid.length;
      const n = grid[0].length;
      if (grid[0][0] === 1 || grid[m - 1][n - 1] === 1) return -1;
      const dist = new Array<number>(m * n).fill(-1);
      const queue = [0];
      dist[0] = 0;
      const dr = [1, -1, 0, 0];
      const dc = [0, 0, 1, -1];
      for (let head = 0; head < queue.length; head++) {
        const cell = queue[head];
        if (cell === m * n - 1) return dist[cell];
        const r = Math.floor(cell / n);
        const c = cell % n;
        for (let d = 0; d < 4; d++) {
          const nr = r + dr[d];
          const nc = c + dc[d];
          if (nr < 0 || nc < 0 || nr >= m || nc >= n || grid[nr][nc] !== 0) continue;
          const next = nr * n + nc;
          if (dist[next] !== -1) continue;
          dist[next] = dist[cell] + 1;
          queue.push(next);
        }
      }
      return -1;
    };
    /** Map sizes: mostly small, a fifth mid-sized, one in twenty up to 60 × 60. */
    const sideOf = (rng: Rng, band: number) =>
      band < 0.3 ? ri(rng, 1, 4) : band < 0.75 ? ri(rng, 5, 15) : band < 0.95 ? ri(rng, 16, 30) : ri(rng, 31, 60);
    /** A road from the top-left to the bottom-right, wandering but always arriving. */
    const carveRoad = (rng: Rng, grid: number[][]) => {
      const m = grid.length;
      const n = grid[0].length;
      let r = 0;
      let c = 0;
      grid[0][0] = 0;
      while (r !== m - 1 || c !== n - 1) {
        const x = rng();
        // Mostly towards the goal, sometimes sideways or back, so the
        // shortest route is not always the Manhattan distance.
        if (x < 0.4 && r < m - 1) r++;
        else if (x < 0.8 && c < n - 1) c++;
        else if (x < 0.9 && r > 0) r--;
        else if (c > 0 && x >= 0.9) c--;
        else if (r < m - 1) r++;
        else c++;
        grid[r][c] = 0;
      }
    };
    /** Rows of drifts with one gap at alternating ends: the long way round. */
    const serpentine = (m: number, n: number) =>
      Array.from({ length: m }, (_, r) =>
        Array.from({ length: n }, (_, c) => {
          if (r % 2 === 0) return 0;
          const gapAtEnd = r % 4 === 1;
          return (gapAtEnd ? c === n - 1 : c === 0) ? 0 : 1;
        }));
    return {
      slug: "sleigh-through-the-snowdrifts",
      title: "Sleigh Through the Snowdrifts",
      difficulty: "MEDIUM" as const,
      tags: ["Array", "Breadth-First Search", "Matrix"],
      signature: { funcName: "fewestMoves", params: [{ name: "grid", type: "int[][]" as const }], returns: "int" as const },
      description: describe(
        "It snowed all night, and the sleigh has to cross town before sunrise. The town map is an `m x n` grid where `grid[r][c]` is `0` for a cleared road and `1` for a snowdrift.\n\nThe sleigh starts in the top-left cell and must reach the bottom-right cell. Each move takes it one cell **up, down, left or right**, never off the map and never into a snowdrift.\n\nReturn the **fewest moves** the trip takes, or `-1` if the sleigh cannot get there — including when the start or the finish is itself a snowdrift. A `1 x 1` map whose one cell is cleared takes `0` moves.",
        [
          { in: "grid = [[0,0,0],[1,1,0],[0,0,0]]", out: "4", note: "Right, right, down, down: the drifts in the middle row leave only the right-hand column open." },
          { in: "grid = [[0,1],[1,0]]", out: "-1", note: "The finish touches the start only at a corner, and diagonal moves are not allowed." },
          { in: "grid = [[0,0,0,0],[1,1,1,0],[0,0,0,0],[0,1,1,1],[0,0,0,0]]", out: "13", note: "The drifts force a winding road: across the top, down the right, back along the third row, down the left and across the bottom." },
        ],
        ["m == grid.length", "n == grid[i].length", "1 <= m, n <= 100", "grid[i][j] is 0 or 1"]),
      hints: [
        "Every move costs the same, one step. Which search explores the map in order of how many moves it takes to reach each cell?",
        "Breadth-first search from the start: first every cell one move away, then every cell two moves away, and so on. The first time it reaches the finish, that is the fewest moves.",
        "Keep a distance per cell, set when the cell first joins the queue — never queue a cell twice. Check the start and finish for drifts before searching, and remember a 1 x 1 cleared map answers 0.",
      ],
      editorial: explain({
        idea: "All moves cost one, so the fewest moves is a shortest path in an unweighted graph of cleared cells — breadth-first search from the top-left finds it.",
        steps: [
          "If the start or the finish is a snowdrift, return `-1`.",
          "Set `dist[start] = 0` and put the start in a queue (an array with a head index is enough).",
          "Take the next cell off the queue. If it is the finish, return its distance.",
          "Otherwise, for each of its four neighbours that is on the map, cleared and not yet reached, set its distance to one more and add it to the queue.",
          "If the queue empties first, the finish cannot be reached: return `-1`.",
        ],
        why: "BFS takes cells off the queue in non-decreasing order of distance: every cell at distance `d` is queued before any at `d + 1`. A cell's distance is set by the first cell to reach it, which is one of the nearest, so it is the fewest moves to that cell — and so for the finish.",
        time: "O(m · n) — each cell joins the queue at most once and looks at four neighbours",
        space: "O(m · n) for the distances and the queue",
        pitfalls: [
          "Mark a cell as reached when it is **queued**, not when it is taken off; otherwise one cell can be queued several times and a big open map slows to a crawl.",
          "Depth-first search finds *a* road, not the shortest one.",
          "The answer counts moves, not cells: a `1 x 1` cleared map is `0`, a `1 x 2` one is `1`.",
          "Maps need not be square — bound rows by `m` and columns by `n`.",
        ],
      }),
      examples: [
        { input: "[[0,0,0],[1,1,0],[0,0,0]]", expectedOutput: "4" },
        { input: "[[0,1],[1,0]]", expectedOutput: "-1" },
        { input: "[[0,0,0,0],[1,1,1,0],[0,0,0,0],[0,1,1,1],[0,0,0,0]]", expectedOutput: "13" },
      ],
      gen: (rng: Rng) => {
        const band = rng();
        const m = sideOf(rng, band);
        const n = sideOf(rng, band);
        const kind = rng();
        let grid: number[][];
        if (kind < 0.15 && m >= 3) {
          // The winding road, sometimes with one gap snowed in (then -1).
          grid = serpentine(m, n);
          if (rng() < 0.2) {
            const r = 2 * ri(rng, 0, Math.floor((m - 2) / 2)) + 1;
            for (let c = 0; c < n; c++) grid[r][c] = 1;
          }
        } else {
          // Snowfall of a random depth; just over half the maps get a road carved
          // through, so heavy snow alone gives the -1s.
          const density = pick(rng, [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6]);
          grid = Array.from({ length: m }, () => Array.from({ length: n }, () => (rng() < density ? 1 : 0)));
          if (rng() < 0.55) carveRoad(rng, grid);
        }
        if (rng() < 0.04) grid[0][0] = 1;
        if (rng() < 0.04) grid[m - 1][n - 1] = 1;
        return { input: fmtIntMat(grid), expectedOutput: String(ref(grid)) };
      },
      solutions: {
        python: code`
          from typing import List

          def fewestMoves(grid: List[List[int]]) -> int:
              m = len(grid)
              n = len(grid[0])
              if grid[0][0] == 1 or grid[m - 1][n - 1] == 1:
                  return -1
              dist = [-1] * (m * n)
              dist[0] = 0
              queue = [0]
              head = 0
              finish = m * n - 1
              while head < len(queue):
                  cell = queue[head]
                  head += 1
                  if cell == finish:
                      return dist[cell]
                  r, c = divmod(cell, n)
                  for nr, nc in ((r + 1, c), (r - 1, c), (r, c + 1), (r, c - 1)):
                      if 0 <= nr < m and 0 <= nc < n and grid[nr][nc] == 0:
                          nxt = nr * n + nc
                          if dist[nxt] == -1:
                              dist[nxt] = dist[cell] + 1
                              queue.append(nxt)
              return -1
        `,
        javascript: code`
          var fewestMoves = function(grid) {
              var m = grid.length;
              var n = grid[0].length;
              if (grid[0][0] === 1 || grid[m - 1][n - 1] === 1) return -1;
              var dist = [];
              for (var i = 0; i < m * n; i++) dist.push(-1);
              var dr = [1, -1, 0, 0];
              var dc = [0, 0, 1, -1];
              var queue = [0];
              dist[0] = 0;
              var head = 0;
              while (head < queue.length) {
                  var cell = queue[head++];
                  if (cell === m * n - 1) return dist[cell];
                  var r = Math.floor(cell / n);
                  var c = cell % n;
                  for (var d = 0; d < 4; d++) {
                      var nr = r + dr[d];
                      var nc = c + dc[d];
                      if (nr < 0 || nc < 0 || nr >= m || nc >= n) continue;
                      if (grid[nr][nc] !== 0) continue;
                      var next = nr * n + nc;
                      if (dist[next] !== -1) continue;
                      dist[next] = dist[cell] + 1;
                      queue.push(next);
                  }
              }
              return -1;
          };
        `,
        typescript: code`
          function fewestMoves(grid: number[][]): number {
              var m = grid.length;
              var n = grid[0].length;
              if (grid[0][0] === 1 || grid[m - 1][n - 1] === 1) return -1;
              var dist: number[] = [];
              for (var i = 0; i < m * n; i++) dist.push(-1);
              var dr = [1, -1, 0, 0];
              var dc = [0, 0, 1, -1];
              var queue: number[] = [0];
              dist[0] = 0;
              var head = 0;
              while (head < queue.length) {
                  var cell = queue[head++];
                  if (cell === m * n - 1) return dist[cell];
                  var r = Math.floor(cell / n);
                  var c = cell % n;
                  for (var d = 0; d < 4; d++) {
                      var nr = r + dr[d];
                      var nc = c + dc[d];
                      if (nr < 0 || nc < 0 || nr >= m || nc >= n) continue;
                      if (grid[nr][nc] !== 0) continue;
                      var next = nr * n + nc;
                      if (dist[next] !== -1) continue;
                      dist[next] = dist[cell] + 1;
                      queue.push(next);
                  }
              }
              return -1;
          }
        `,
        java: code`
          public static int fewestMoves(int[][] grid) {
              int m = grid.length, n = grid[0].length;
              if (grid[0][0] == 1 || grid[m - 1][n - 1] == 1) return -1;
              int[] dist = new int[m * n];
              Arrays.fill(dist, -1);
              int[] queue = new int[m * n];
              int head = 0, tail = 0;
              int[] dr = {1, -1, 0, 0};
              int[] dc = {0, 0, 1, -1};
              dist[0] = 0;
              queue[tail++] = 0;
              while (head < tail) {
                  int cell = queue[head++];
                  if (cell == m * n - 1) return dist[cell];
                  int r = cell / n, c = cell % n;
                  for (int d = 0; d < 4; d++) {
                      int nr = r + dr[d], nc = c + dc[d];
                      if (nr < 0 || nc < 0 || nr >= m || nc >= n) continue;
                      if (grid[nr][nc] != 0) continue;
                      int next = nr * n + nc;
                      if (dist[next] != -1) continue;
                      dist[next] = dist[cell] + 1;
                      queue[tail++] = next;
                  }
              }
              return -1;
          }
        `,
        cpp: code`
          int fewestMoves(vector<vector<int>>& grid) {
              int m = (int) grid.size(), n = (int) grid[0].size();
              if (grid[0][0] == 1 || grid[m - 1][n - 1] == 1) return -1;
              vector<int> dist(m * n, -1);
              vector<int> queue(m * n);
              int head = 0, tail = 0;
              int dr[4] = {1, -1, 0, 0};
              int dc[4] = {0, 0, 1, -1};
              dist[0] = 0;
              queue[tail++] = 0;
              while (head < tail) {
                  int cell = queue[head++];
                  if (cell == m * n - 1) return dist[cell];
                  int r = cell / n, c = cell % n;
                  for (int d = 0; d < 4; d++) {
                      int nr = r + dr[d], nc = c + dc[d];
                      if (nr < 0 || nc < 0 || nr >= m || nc >= n) continue;
                      if (grid[nr][nc] != 0) continue;
                      int next = nr * n + nc;
                      if (dist[next] != -1) continue;
                      dist[next] = dist[cell] + 1;
                      queue[tail++] = next;
                  }
              }
              return -1;
          }
        `,
        c: code`
          int fewestMoves(int** grid, int gridSize, int* gridColSize) {
              int m = gridSize, n = gridColSize[0];
              if (grid[0][0] == 1 || grid[m - 1][n - 1] == 1) return -1;
              int* dist = (int*) malloc((size_t) (m * n) * sizeof(int));
              int* queue = (int*) malloc((size_t) (m * n) * sizeof(int));
              for (int i = 0; i < m * n; i++) dist[i] = -1;
              int dr[4] = {1, -1, 0, 0};
              int dc[4] = {0, 0, 1, -1};
              int head = 0, tail = 0;
              int answer = -1;
              dist[0] = 0;
              queue[tail++] = 0;
              while (head < tail) {
                  int cell = queue[head++];
                  if (cell == m * n - 1) {
                      answer = dist[cell];
                      break;
                  }
                  int r = cell / n, c = cell % n;
                  for (int d = 0; d < 4; d++) {
                      int nr = r + dr[d], nc = c + dc[d];
                      if (nr < 0 || nc < 0 || nr >= m || nc >= n) continue;
                      if (grid[nr][nc] != 0) continue;
                      int next = nr * n + nc;
                      if (dist[next] != -1) continue;
                      dist[next] = dist[cell] + 1;
                      queue[tail++] = next;
                  }
              }
              free(dist);
              free(queue);
              return answer;
          }
        `,
        csharp: code`
          public static int FewestMoves(int[][] grid)
          {
              int m = grid.Length, n = grid[0].Length;
              if (grid[0][0] == 1 || grid[m - 1][n - 1] == 1) return -1;
              int[] dist = new int[m * n];
              for (int i = 0; i < m * n; i++) dist[i] = -1;
              int[] queue = new int[m * n];
              int head = 0, tail = 0;
              int[] dr = { 1, -1, 0, 0 };
              int[] dc = { 0, 0, 1, -1 };
              dist[0] = 0;
              queue[tail++] = 0;
              while (head < tail)
              {
                  int cell = queue[head++];
                  if (cell == m * n - 1) return dist[cell];
                  int r = cell / n, c = cell % n;
                  for (int d = 0; d < 4; d++)
                  {
                      int nr = r + dr[d], nc = c + dc[d];
                      if (nr < 0 || nc < 0 || nr >= m || nc >= n) continue;
                      if (grid[nr][nc] != 0) continue;
                      int next = nr * n + nc;
                      if (dist[next] != -1) continue;
                      dist[next] = dist[cell] + 1;
                      queue[tail++] = next;
                  }
              }
              return -1;
          }
        `,
        go: code`
          func fewestMoves(grid [][]int) int {
              m, n := len(grid), len(grid[0])
              if grid[0][0] == 1 || grid[m-1][n-1] == 1 {
                  return -1
              }
              dist := make([]int, m*n)
              for i := range dist {
                  dist[i] = -1
              }
              dr := []int{1, -1, 0, 0}
              dc := []int{0, 0, 1, -1}
              queue := []int{0}
              dist[0] = 0
              for head := 0; head < len(queue); head++ {
                  cell := queue[head]
                  if cell == m*n-1 {
                      return dist[cell]
                  }
                  r, c := cell/n, cell%n
                  for d := 0; d < 4; d++ {
                      nr, nc := r+dr[d], c+dc[d]
                      if nr < 0 || nc < 0 || nr >= m || nc >= n || grid[nr][nc] != 0 {
                          continue
                      }
                      next := nr*n + nc
                      if dist[next] != -1 {
                          continue
                      }
                      dist[next] = dist[cell] + 1
                      queue = append(queue, next)
                  }
              }
              return -1
          }
        `,
        kotlin: code`
          fun fewestMoves(grid: Array<IntArray>): Int {
              val m = grid.size
              val n = grid[0].size
              if (grid[0][0] == 1 || grid[m - 1][n - 1] == 1) return -1
              val dist = IntArray(m * n) { -1 }
              val queue = IntArray(m * n)
              val dr = intArrayOf(1, -1, 0, 0)
              val dc = intArrayOf(0, 0, 1, -1)
              var head = 0
              var tail = 0
              dist[0] = 0
              queue[tail++] = 0
              while (head < tail) {
                  val cell = queue[head++]
                  if (cell == m * n - 1) return dist[cell]
                  val r = cell / n
                  val c = cell % n
                  for (d in 0 until 4) {
                      val nr = r + dr[d]
                      val nc = c + dc[d]
                      if (nr < 0 || nc < 0 || nr >= m || nc >= n) continue
                      if (grid[nr][nc] != 0) continue
                      val next = nr * n + nc
                      if (dist[next] != -1) continue
                      dist[next] = dist[cell] + 1
                      queue[tail++] = next
                  }
              }
              return -1
          }
        `,
        swift: code`
          func fewestMoves(_ grid: [[Int]]) -> Int {
              let m = grid.count
              let n = grid[0].count
              if grid[0][0] == 1 || grid[m - 1][n - 1] == 1 { return -1 }
              var dist = [Int](repeating: -1, count: m * n)
              let dr = [1, -1, 0, 0]
              let dc = [0, 0, 1, -1]
              var queue: [Int] = [0]
              dist[0] = 0
              var head = 0
              while head < queue.count {
                  let cell = queue[head]
                  head += 1
                  if cell == m * n - 1 { return dist[cell] }
                  let r = cell / n
                  let c = cell % n
                  for d in 0..<4 {
                      let nr = r + dr[d]
                      let nc = c + dc[d]
                      if nr < 0 || nc < 0 || nr >= m || nc >= n { continue }
                      if grid[nr][nc] != 0 { continue }
                      let next = nr * n + nc
                      if dist[next] != -1 { continue }
                      dist[next] = dist[cell] + 1
                      queue.append(next)
                  }
              }
              return -1
          }
        `,
        rust: code`
          fn fewestMoves(grid: Vec<Vec<i32>>) -> i32 {
              let m = grid.len();
              let n = grid[0].len();
              if grid[0][0] == 1 || grid[m - 1][n - 1] == 1 {
                  return -1;
              }
              let mut dist = vec![-1i32; m * n];
              let dr: [i32; 4] = [1, -1, 0, 0];
              let dc: [i32; 4] = [0, 0, 1, -1];
              let mut queue: Vec<usize> = vec![0];
              dist[0] = 0;
              let mut head = 0usize;
              while head < queue.len() {
                  let cell = queue[head];
                  head += 1;
                  if cell == m * n - 1 {
                      return dist[cell];
                  }
                  let r = (cell / n) as i32;
                  let c = (cell % n) as i32;
                  for d in 0..4 {
                      let nr = r + dr[d];
                      let nc = c + dc[d];
                      if nr < 0 || nc < 0 || nr >= m as i32 || nc >= n as i32 {
                          continue;
                      }
                      let (nru, ncu) = (nr as usize, nc as usize);
                      if grid[nru][ncu] != 0 {
                          continue;
                      }
                      let next = nru * n + ncu;
                      if dist[next] != -1 {
                          continue;
                      }
                      dist[next] = dist[cell] + 1;
                      queue.push(next);
                  }
              }
              -1
          }
        `,
        php: code`
          function fewestMoves($grid) {
              $m = count($grid);
              $n = count($grid[0]);
              if ($grid[0][0] == 1 || $grid[$m - 1][$n - 1] == 1) return -1;
              $dist = array_fill(0, $m * $n, -1);
              $dr = array(1, -1, 0, 0);
              $dc = array(0, 0, 1, -1);
              $queue = array(0);
              $dist[0] = 0;
              $head = 0;
              while ($head < count($queue)) {
                  $cell = $queue[$head];
                  $head++;
                  if ($cell == $m * $n - 1) return $dist[$cell];
                  $r = intdiv($cell, $n);
                  $c = $cell % $n;
                  for ($d = 0; $d < 4; $d++) {
                      $nr = $r + $dr[$d];
                      $nc = $c + $dc[$d];
                      if ($nr < 0 || $nc < 0 || $nr >= $m || $nc >= $n) continue;
                      if ($grid[$nr][$nc] != 0) continue;
                      $next = $nr * $n + $nc;
                      if ($dist[$next] != -1) continue;
                      $dist[$next] = $dist[$cell] + 1;
                      $queue[] = $next;
                  }
              }
              return -1;
          }
        `,
        ruby: code`
          def fewestMoves(grid)
            m = grid.length
            n = grid[0].length
            return -1 if grid[0][0] == 1 || grid[m - 1][n - 1] == 1
            dist = Array.new(m * n, -1)
            dr = [1, -1, 0, 0]
            dc = [0, 0, 1, -1]
            queue = [0]
            dist[0] = 0
            head = 0
            while head < queue.length
              cell = queue[head]
              head += 1
              return dist[cell] if cell == m * n - 1
              r = cell / n
              c = cell % n
              4.times do |d|
                nr = r + dr[d]
                nc = c + dc[d]
                next if nr < 0 || nc < 0 || nr >= m || nc >= n
                next if grid[nr][nc] != 0
                nxt = nr * n + nc
                next if dist[nxt] != -1
                dist[nxt] = dist[cell] + 1
                queue << nxt
              end
            end
            -1
          end
        `,
      },
    };
  })(),
];
