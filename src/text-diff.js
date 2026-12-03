// A small line diff for reviewing sandbox changes: unified hunks with context.
// Large inputs are refused rather than compared slowly.
export function textDiff(before, after, { context = 3, maxLines = 2000 } = {}) {
  // A final newline ends the last line; it is not a line of its own.
  const toLines = text => { if (text === null || text === undefined || text === '') return []; const parts = text.split('\n'); if (parts.at(-1) === '') parts.pop(); return parts; };
  const a = toLines(before), b = toLines(after);
  // Common lines at either end need no comparison.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length, endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  const x = a.slice(start, endA), y = b.slice(start, endB);
  if (x.length > maxLines || y.length > maxLines) return null;
  // Longest common subsequence over the changed middle.
  const width = y.length + 1, table = new Uint16Array((x.length + 1) * width);
  for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) table[i * width + j] = x[i] === y[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1]);
  const ops = [];
  for (let i = 0; i < start; i++) ops.push([' ', a[i]]);
  let i = 0, j = 0;
  while (i < x.length || j < y.length) {
    if (i < x.length && j < y.length && x[i] === y[j]) { ops.push([' ', x[i]]); i++; j++; }
    // Removed lines come before the lines that replace them.
    else if (i < x.length && (j === y.length || table[(i + 1) * width + j] >= table[i * width + j + 1])) { ops.push(['-', x[i]]); i++; }
    else { ops.push(['+', y[j]]); j++; }
  }
  for (let k = endA; k < a.length; k++) ops.push([' ', a[k]]);
  // Group changes into hunks with surrounding context.
  const changed = ops.map((op, index) => op[0] !== ' ' ? index : -1).filter(index => index >= 0);
  if (!changed.length) return '';
  const hunks = [];
  for (const index of changed) {
    const last = hunks.at(-1);
    if (last && index - last.end <= context * 2) last.end = index; else hunks.push({ start: index, end: index });
  }
  const lines = [];
  for (const hunk of hunks) {
    const from = Math.max(0, hunk.start - context), to = Math.min(ops.length - 1, hunk.end + context);
    let oldLine = 1, newLine = 1;
    for (let k = 0; k < from; k++) { if (ops[k][0] !== '+') oldLine++; if (ops[k][0] !== '-') newLine++; }
    const slice = ops.slice(from, to + 1);
    const oldCount = slice.filter(op => op[0] !== '+').length, newCount = slice.filter(op => op[0] !== '-').length;
    lines.push(`@@ -${oldCount ? oldLine : oldLine - 1},${oldCount} +${newCount ? newLine : newLine - 1},${newCount} @@`, ...slice.map(([sign, text]) => sign + text));
  }
  return lines.join('\n');
}
