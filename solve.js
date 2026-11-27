// solve.js — a faster drop-in for makefun-diff 1.0.0 (MIT).
//
// run(input) returns exactly what makefun-diff 1.0.0's diffPatch returns for the
// same { old, new }: the same patch string, code unit for code unit. It is a
// re-implementation of the rule in vendor/makefun-diff/index.js's header, not a
// copy of its code:
//
//   Lines: a text is cut after every "\n" (the only separator), a last line
//   with no "\n" is a line too, and two lines are equal only when they are the
//   same code units, newline or its absence included.
//   Edit script: the common prefix is kept, then the common suffix of the lines
//   left; between them Myers's greedy search from the first lines, which keeps
//   on each diagonal the path reaching furthest into the old text and, when a
//   deletion and an insertion reach the same point, the deletion's (jsdiff takes
//   the insertion's), never moves past either text's end, prunes no edge
//   diagonal, and follows every run of lines equal in both as far as it goes;
//   the first path to reach both ends is the script.
//   Patch: "makefun-diff/1 old=N new=M hunks=H deleted=D inserted=I", then per
//   hunk "@ os ol ns nl" and one line per line it covers ("=" kept, "-" deleted,
//   "+" inserted); each run of changes lists its deletions before its
//   insertions and shows up to 3 kept lines before and after it; two runs at
//   most 6 kept lines apart share a hunk; a line that ends its text with no
//   newline is written with one and followed by a line "%"; identical texts are
//   the first line alone.
//
// Why this is the same script, and why it is faster. The reference keeps, for
// every (d, k) it visits, a whole path object with a linked list of components,
// and allocates a new one per step; that is the whole cost of the search. The
// choice it makes at (d, k) depends only on the furthest x each predecessor
// reached, not on the paths' histories: the deletion's x is the (d-1, k-1)
// path's x plus one, the insertion's x is the (d-1, k+1) path's x, and the
// deletion wins when its x is not smaller (the reference compares oldPos, which
// is x - 1 on both sides, so the comparison is the same). So this module keeps
// only the furthest x per (d, k), in one flat Int32Array — the V history — and
// rebuilds the one winning path afterwards by walking the history back down,
// re-applying the same choice rule at each step. The snake lengths on the way
// back are arithmetic (the x gap between a step's post-edit point, fixed by the
// predecessor's stored x, and the current point), never re-scanned. The
// (d, k) -> flat-index map is base[d] = d * (d + 1) / 2 with within-block index
// (k + d) / 2, since k and d share parity; only that half of each block is
// ever touched, and every slot of a block is written before the next block
// reads it, so the array needs no initialisation. The search visits (d, k) in
// the same order (d rising, k rising) and returns at the first k to reach both
// ends, so it finds the same d and the same k, and the backtrack replays the
// same choices, so the runs — and therefore the patch — are identical.
//
// Lines are interned to small integers, so every comparison in the search and
// in the prefix/suffix trim is an integer comparison, and the patch is rendered
// from the interned strings. A line's id is (part id << 1) | (no-newline ? 1 :
// 0), so interning keys on the split parts alone and never builds a line
// string; the patch writes each line as its part plus its newline piece.
// Nothing about one case's answer is kept for the next: the V history is a
// scratch buffer reused across calls (every slot it reads was written by the
// current call first), and each run() call builds its own line table and its
// own output.

/** The op of a kept, a deleted and an inserted line, as runs record them. */
const KEEP = 0;
const DELETE = 1;
const INSERT = 2;

/** The patch's first word, and the kept lines a hunk shows before and after each change run. */
const FORMAT = 'makefun-diff/1';
const CONTEXT = 3;

/** The V history's scratch buffer, reused across calls (never read before written). */
let vCapD = 4096;
let V = new Int32Array((vCapD * (vCapD + 1)) / 2);

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }

  // ---- lines, interned -------------------------------------------------
  // parts[partId] is a line's text without its "\n"; a line's id is
  // (partId << 1) | (no newline ? 1 : 0), so two lines share an id exactly
  // when they are the same code units, newline or its absence included.
  // Interning is an open-addressed table over the split parts, keyed by a
  // cheap hash (the length, every second code unit, and the last one) and
  // always verified by string equality, so a hash collision costs a probe,
  // never a wrong id. A Map is slower here: V8 must hash each fresh split
  // part from scratch, while this table reads only a few code units.
  const splitOld = input.old.split('\n');
  const splitNew = input.new.split('\n');
  const countLines = (split) => split.length - 1 + (split[split.length - 1] !== '' ? 1 : 0);
  let tableSize = 1 << 16;
  while (tableSize < (countLines(splitOld) + countLines(splitNew)) * 4) tableSize <<= 1;
  const tableMask = tableSize - 1;
  const table = new Int32Array(tableSize);
  const parts = [];
  const intern = (s) => {
    const L = s.length;
    let h = L;
    for (let j = 0; j < L; j += 2) h = ((h << 5) - h + s.charCodeAt(j)) | 0;
    if (L > 0) h ^= s.charCodeAt(L - 1);
    h = (h ^ (h >>> 16)) & tableMask;
    for (;;) {
      const slot = table[h];
      if (slot === 0) {
        const id = parts.length;
        parts.push(s);
        table[h] = id + 1;
        return id;
      }
      if (parts[slot - 1] === s) return slot - 1;
      h = (h + 1) & tableMask;
    }
  };
  const tokenize = (split) => {
    const last = split.length - 1;
    const out = new Int32Array(last + (split[last] !== '' ? 1 : 0));
    let w = 0;
    for (let i = 0; i < last; i++) out[w++] = intern(split[i]) << 1;
    if (split[last] !== '') out[w++] = (intern(split[last]) << 1) | 1;
    return out;
  };
  const A = tokenize(splitOld);
  const B = tokenize(splitNew);
  const n = A.length;
  const m = B.length;

  // ---- the common prefix, then the common suffix of what is left -------
  let prefix = 0;
  while (prefix < n && prefix < m && A[prefix] === B[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && A[n - 1 - suffix] === B[m - 1 - suffix]) suffix++;
  const N = n - prefix - suffix;
  const M = m - prefix - suffix;
  const a = A.subarray(prefix, n - suffix);
  const b = B.subarray(prefix, m - suffix);

  // ---- Myers's greedy search, furthest x per (d, k) --------------------
  // V holds every d's block, block d starting at d * (d + 1) / 2, entry j
  // (0..d) holding diagonal k = 2j - d. A -1 entry is a diagonal no path
  // reached at that d.
  const growV = () => {
    const next = vCapD * 2;
    const grown = new Int32Array((next * (next + 1)) / 2);
    grown.set(V);
    V = grown;
    vCapD = next;
  };

  // d = 0: the snake from the first lines.
  let x = 0;
  let y = 0;
  while (x < N && y < M && a[x] === b[y]) {
    x++;
    y++;
  }
  V[0] = x;
  let D = 0;
  let K = 0;
  if (x < N || y < M) {
    const maxEdit = N + M;
    let found = false;
    for (let d = 1; d <= maxEdit && !found; d++) {
      const base = (d * (d + 1)) / 2;
      if (base + d + 1 > V.length) growV();
      const prevBase = ((d - 1) * d) / 2;
      // xm carries the (d-1) path on k-1: it is the previous step's xp, so
      // each step reads one V entry instead of two. At j = 0 there is no
      // deletion source; at j = d there is no insertion source, handled below.
      let xm = -1;
      let pv = prevBase;
      let k = -d;
      for (let j = 0; j < d; j++, k += 2, pv++) {
        const xp = V[pv]; // the (d-1) path on k+1
        // A deletion is possible while an old line is left; an insertion while
        // a new line is left (the insertion consumes new line xp - k - 1).
        // The deletion's x is xm + 1, the insertion's is xp; the deletion wins
        // ties, exactly as the reference's oldPos comparison does.
        let xd = -2;
        let xi = -2;
        if (xm >= 0 && xm < N) xd = xm + 1;
        if (xp >= 0 && xp - 1 - k < M) xi = xp;
        const xx0 = xd >= xi ? xd : xi;
        if (xx0 === -2) {
          V[base + j] = -1;
          xm = xp;
          continue;
        }
        // The snake from (xx0, xx0 - k): it stops at the first mismatch, and
        // at most at min(N, M + k), so one bound holds both ends.
        const lim = N < M + k ? N : M + k;
        let xx = xx0;
        while (xx < lim && a[xx] === b[xx - k]) xx++;
        V[base + j] = xx;
        if (xx >= N && xx - k >= M) {
          D = d;
          K = k;
          found = true;
          break;
        }
        xm = xp;
      }
      if (!found) {
        // j = d, k = d: only a deletion, from xm = V_{d-1}[d-1].
        let xd = -2;
        if (xm >= 0 && xm < N) xd = xm + 1;
        if (xd === -2) {
          V[base + d] = -1;
        } else {
          const lim = N < M + d ? N : M + d;
          let xx = xd;
          while (xx < lim && a[xx] === b[xx - d]) xx++;
          V[base + d] = xx;
          if (xx >= N && xx - d >= M) {
            D = d;
            K = d;
            found = true;
          }
        }
      }
    }
    if (!found) {
      // The search always reaches both ends by d = N + M; reaching here means
      // it did not, which the reference reports the same way.
      throw new Error('makefun-diff: the search ended without reaching both ends');
    }
  }

  // ---- the winning path, walked back down the V history ----------------
  // ops holds [kind, count] in reverse order: at each step the snake after the
  // edit, then the edit itself; the d = 0 snake closes the list.
  const ops = [];
  {
    let cx = N;
    let k = K;
    for (let d = D; d >= 1; d--) {
      const prevBase = ((d - 1) * d) / 2;
      const j = (k + d) >> 1;
      const xm = j > 0 ? V[prevBase + j - 1] : -1;
      const xp = j < d ? V[prevBase + j] : -1;
      let xd = -2;
      let xi = -2;
      if (xm >= 0 && xm < N) xd = xm + 1;
      if (xp >= 0 && xp - 1 - k < M) xi = xp;
      if (xd >= xi) {
        const s = cx - (xm + 1);
        if (s > 0) ops.push([KEEP, s]);
        ops.push([DELETE, 1]);
        cx = xm;
        k = k - 1;
      } else {
        const s = cx - xp;
        if (s > 0) ops.push([KEEP, s]);
        ops.push([INSERT, 1]);
        cx = xp;
        k = k + 1;
      }
    }
    if (cx > 0) ops.push([KEEP, cx]);
  }

  // ---- the runs: prefix, the middle, suffix, same kinds merged ---------
  const runs = [];
  const pushRun = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last[0] === kind) last[1] += count;
    else runs.push([kind, count]);
  };
  if (prefix > 0) pushRun(KEEP, prefix);
  for (let i = ops.length - 1; i >= 0; i--) pushRun(ops[i][0], ops[i][1]);
  if (suffix > 0) pushRun(KEEP, suffix);

  // ---- the change runs, then the hunks ---------------------------------
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const [kind, count] of runs) {
    if (kind === KEEP) {
      o += count;
      p += count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (kind === DELETE) {
      c.dels += count;
      o += count;
      deleted += count;
    } else {
      c.ins += count;
      p += count;
      inserted += count;
    }
  }
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }

  // ---- the patch --------------------------------------------------------
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  // A line as the patch writes it: its op, the line, a newline, and "%" on a
  // line of its own when it had none. The pieces join without building the
  // line string first: a line with a newline is op + part + "\n", a bare one
  // op + part + "\n%\n".
  const pushLine = (op, id) => {
    if ((id & 1) === 0) out.push(op, parts[id >> 1], '\n');
    else out.push(op, parts[id >> 1], '\n%\n');
  };
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - CONTEXT);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(CONTEXT, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) pushLine('=', A[at]);
      for (let i = 0; i < c.dels; i++) pushLine('-', A[c.o + i]);
      for (let i = 0; i < c.ins; i++) pushLine('+', B[c.p + i]);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) pushLine('=', A[at]);
  }
  return out.join('');
}
