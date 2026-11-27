// Fast drop-in for makefun-diff 1.0.0.
//
// run(input) returns exactly the patch makefun-diff 1.0.0 returns for
// input { old, new }: two texts diffed line by line, where a line is cut
// after every "\n" (a "\r" is part of its line) and a last line with no
// "\n" is a line too. The edit script is the common prefix, then the
// common suffix, then Myers's greedy search between them — keeping on
// each diagonal the path reaching furthest into the old text, taking
// the deletion when a deletion and an insertion reach the same point,
// never moving past either text's end, pruning no edge diagonal, and
// following every run of equal lines as far as it goes — with the
// first path to reach both ends as the script. The patch then lists
// each change run's deletions before its insertions, with up to 3 kept
// lines before and after it, merging runs at most 6 kept lines apart
// into one hunk; a line that ends its text with no newline is written
// with one and followed by a line "%".
//
// Speed comes from doing the same search without the reference's
// per-step object allocations: lines are interned to small integers
// once, the search runs on Int32Array rows (one per edit distance,
// kept for backtracking), and the patch is built by pushing pieces
// into one array and joining once. Nothing is cached between calls:
// every run() starts from scratch.

/** The patch's first word. */
export const FORMAT = 'makefun-diff/1';

/** The kept lines a hunk shows before and after each change run. */
export const CONTEXT = 3;

const KEEP = 0;
const DELETE = 1;
const INSERT = 2;
/** Value stored for a diagonal the search never reached. */
const UNREACHED = -2;

/**
 * One text's lines, each with its "\n" (the last one without, when
 * the text does not end in one), each mapped to a small integer id
 * shared with the other text so equal lines compare as equal ints.
 * Returns the line strings (kept for the patch) and their ids.
 */
function tokenizeAndIntern(text, idsByLine, nextId) {
  const lines = [];
  const ids = [];
  let start = 0;
  for (;;) {
    const cut = text.indexOf('\n', start);
    if (cut === -1) break;
    const line = text.slice(start, cut + 1);
    lines.push(line);
    let id = idsByLine.get(line);
    if (id === undefined) {
      id = nextId.value++;
      idsByLine.set(line, id);
    }
    ids.push(id);
    start = cut + 1;
  }
  if (start < text.length) {
    const line = text.slice(start);
    lines.push(line);
    let id = idsByLine.get(line);
    if (id === undefined) {
      id = nextId.value++;
      idsByLine.set(line, id);
    }
    ids.push(id);
  }
  return { lines, ids: Int32Array.from(ids) };
}

/**
 * Myers's greedy search over the two middle slices (already stripped
 * of their common prefix and suffix). Returns the edit distance, the
 * diagonal the winning path ends on, and one Int32Array per distance
 * holding, for each diagonal, the old position the furthest-reaching
 * path of that distance reached after following its run of equal
 * lines (UNREACHED where no path got there).
 */
function search(a, b, n, m) {
  if (n === 0 && m === 0) return { distance: 0, endDiagonal: 0, rows: [] };
  const rows = [];
  // Distance 0: the run of equal lines from the very first lines.
  let x = -1;
  let y = -1;
  const shared = n < m ? n : m;
  while (x + 1 < shared && a[x + 1] === b[x + 1]) {
    x++;
    y++;
  }
  const first = new Int32Array(1);
  first[0] = x;
  rows.push(first);
  if (x + 1 >= n && y + 1 >= m) return { distance: 0, endDiagonal: 0, rows };
  let prev = first;
  for (let d = 1; d <= n + m; d++) {
    const row = new Int32Array(2 * d + 1);
    const before = d - 1;
    const last = 2 * before;
    // Leftmost diagonal (-d): only an insertion can reach it, from -d+1.
    {
      const add = prev[0];
      if (add !== UNREACHED && add + d < m) {
        let xx = add;
        let yy = xx + d;
        const furthest = (n - 1 - xx) < (m - 1 - yy) ? n - 1 - xx : m - 1 - yy;
        let s = 0;
        while (s < furthest && a[xx + 1] === b[yy + 1]) {
          xx++;
          yy++;
          s++;
        }
        row[0] = xx;
        if (xx + 1 >= n && yy + 1 >= m) {
          rows.push(row);
          return { distance: d, endDiagonal: -d, rows };
        }
      } else {
        row[0] = UNREACHED;
      }
    }
    // Inner diagonals: a deletion from k-1 or an insertion from k+1,
    // whichever reaches further into the old text, the deletion on a tie.
    for (let k = -d + 2; k <= d - 2; k += 2) {
      const fromDeletion = prev[k + d - 2];
      const fromInsertion = prev[k + d];
      const canDelete = fromDeletion !== UNREACHED && fromDeletion + 1 < n;
      const canInsert = fromInsertion !== UNREACHED && fromInsertion - k < m;
      if (!canDelete && !canInsert) {
        row[k + d] = UNREACHED;
        continue;
      }
      let xx = canDelete && (!canInsert || fromDeletion + 1 >= fromInsertion)
        ? fromDeletion + 1
        : fromInsertion;
      let yy = xx - k;
      const furthest = (n - 1 - xx) < (m - 1 - yy) ? n - 1 - xx : m - 1 - yy;
      let s = 0;
      while (s < furthest && a[xx + 1] === b[yy + 1]) {
        xx++;
        yy++;
        s++;
      }
      row[k + d] = xx;
      if (xx + 1 >= n && yy + 1 >= m) {
        rows.push(row);
        return { distance: d, endDiagonal: k, rows };
      }
    }
    // Rightmost diagonal (d): only a deletion can reach it, from d-1.
    {
      const fromDeletion = prev[last];
      if (fromDeletion !== UNREACHED && fromDeletion + 1 < n) {
        let xx = fromDeletion + 1;
        let yy = xx - d;
        const furthest = (n - 1 - xx) < (m - 1 - yy) ? n - 1 - xx : m - 1 - yy;
        let s = 0;
        while (s < furthest && a[xx + 1] === b[yy + 1]) {
          xx++;
          yy++;
          s++;
        }
        row[2 * d] = xx;
        if (xx + 1 >= n && yy + 1 >= m) {
          rows.push(row);
          return { distance: d, endDiagonal: d, rows };
        }
      } else {
        row[2 * d] = UNREACHED;
      }
    }
    rows.push(row);
    prev = row;
  }
  throw new Error('makefun-diff: the search ended without reaching both ends');
}

/**
 * The edit script's runs, in order, by walking the search's rows
 * back from the end: at each distance the step that reached the
 * furthest point is re-derived with the same tie-break, the run of
 * equal lines after it is the kept run, and the step itself is one
 * deletion or insertion.
 */
function backtrack(n, m, distance, endDiagonal, rows) {
  const runs = [];
  const push = (kind, count) => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  let k = endDiagonal;
  let x = rows[distance][k + distance];
  for (let d = distance; d >= 1; d--) {
    const prev = rows[d - 1];
    const before = d - 1;
    const fromDeletion = k - 1 >= -before && k - 1 <= before ? prev[k - 1 + before] : UNREACHED;
    const fromInsertion = k + 1 >= -before && k + 1 <= before ? prev[k + 1 + before] : UNREACHED;
    const canDelete = fromDeletion !== UNREACHED && fromDeletion + 1 < n;
    const canInsert = fromInsertion !== UNREACHED && fromInsertion - k < m;
    const byDeletion = canDelete ? fromDeletion + 1 : UNREACHED;
    const byInsertion = canInsert ? fromInsertion : UNREACHED;
    let xBefore;
    let kind;
    if (byDeletion >= byInsertion) {
      xBefore = fromDeletion;
      kind = DELETE;
    } else {
      xBefore = fromInsertion;
      kind = INSERT;
    }
    const afterStep = kind === DELETE ? xBefore + 1 : xBefore;
    push(KEEP, x - afterStep);
    push(kind, 1);
    x = xBefore;
    k = kind === DELETE ? k - 1 : k + 1;
  }
  push(KEEP, x + 1);
  runs.reverse();
  return runs;
}

/** A patch line as the patch writes it: op, the line, and "%" on a line of its own when the line had no newline. */
function emit(out, op, line) {
  if (line.endsWith('\n')) out.push(op, line);
  else out.push(op, line, '\n%\n');
}

/** make.fun's own patch of input.old into input.new (the header's rule). */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const idsByLine = new Map();
  const nextId = { value: 0 };
  const oldText = tokenizeAndIntern(input.old, idsByLine, nextId);
  const newText = tokenizeAndIntern(input.new, idsByLine, nextId);
  const a = oldText.ids;
  const b = newText.ids;
  const n = a.length;
  const m = b.length;

  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const nMid = n - prefix - suffix;
  const mMid = m - prefix - suffix;

  let midRuns;
  if (nMid === 0 && mMid === 0) {
    midRuns = [];
  } else if (nMid === 0) {
    midRuns = [{ kind: INSERT, count: mMid }];
  } else if (mMid === 0) {
    midRuns = [{ kind: DELETE, count: nMid }];
  } else {
    const { distance, endDiagonal, rows } = search(
      a.subarray(prefix, n - suffix),
      b.subarray(prefix, m - suffix),
      nMid,
      mMid,
    );
    midRuns = backtrack(nMid, mMid, distance, endDiagonal, rows);
  }
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of midRuns) runs.push(r);
  if (suffix > 0) runs.push({ kind: KEEP, count: suffix });

  // The change runs: each a stretch of deletions and insertions between two kept lines, at old line o and new line p.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DELETE) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most 2 * CONTEXT kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 2 * CONTEXT) h.push(c);
    else hunks.push([c]);
  }
  const out = [`${FORMAT} old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  const aLines = oldText.lines;
  const bLines = newText.lines;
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
      for (; at < c.o; at++) emit(out, '=', aLines[at]);
      for (let i = 0; i < c.dels; i++) emit(out, '-', aLines[c.o + i]);
      for (let i = 0; i < c.ins; i++) emit(out, '+', bLines[c.p + i]);
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) emit(out, '=', aLines[at]);
  }
  return out.join('');
}
