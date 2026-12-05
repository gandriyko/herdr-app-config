// The read-only view's screen rows. Unwrapped, a row is a line; wrapped, a line takes as many rows as it needs, each
// holding at most `cols` characters and broken after a space when one is in its second half.
// → { n, at(row) → { line, from, to (exclusive), last }, row(line, col) → the row showing that column }
export function wrapRows(lines, cols) {
  if (!cols) return { n: lines.length, at: v => ({ line: v, from: 0, to: lines[v].length, last: true }), row: line => line };
  const line = [], from = [], first = [];
  lines.forEach((text, i) => {
    first.push(line.length);
    let a = 0;
    do {
      line.push(i); from.push(a);
      if (text.length - a <= cols) break;
      const space = text.lastIndexOf(" ", a + cols - 1);
      a = space >= a + cols / 2 ? space + 1 : a + cols;
    } while (a < text.length);
  });
  const n = line.length;
  return {
    n,
    at: v => { const last = line[v + 1] !== line[v]; return { line: line[v], from: from[v], to: last ? lines[line[v]].length : from[v + 1], last }; },
    row: (l, col) => { let v = first[l] ?? 0; while (line[v + 1] === l && from[v + 1] <= col) v++; return v; },
  };
}
