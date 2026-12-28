// Show independent changes including line endings. Bound the LCS matrix
// and the number of rendered hunks even for a 256 KiB one-character-per-line file.
export function lineChanges(before: string, after: string) {
  const a = before.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? [];
  const b = after.match(/[^\r\n]*(?:\r\n?|\n)|[^\r\n]+$/g) ?? [];
  let start = 0, m = a.length, n = b.length;
  while (start < Math.min(m, n) && a[start] === b[start]) start++;
  while (m > start && n > start && a[m - 1] === b[n - 1]) { m--; n--; }
  const hunk = (i: number, j: number, x: number, y: number) =>
    ({ from: i + 1, to: j + 1, removed: a.slice(i, x).join(""), added: b.slice(j, y).join("") });
  if (start === m && start === n) return [];
  const width = n - start + 1, size = (m - start + 1) * width;
  if (size > 1_000_000 || start === m || start === n) return [hunk(start, start, m, n)];
  const lengths = new Uint32Array(size);
  const index = (i: number, j: number) => (i - start) * width + j - start;
  for (let i = m - 1; i >= start; i--) for (let j = n - 1; j >= start; j--) {
    const k = index(i, j);
    lengths[k] = a[i] === b[j] ? 1 + lengths[k + width + 1] : Math.max(lengths[k + width], lengths[k + 1]);
  }
  const changes = [];
  let i = start, j = start;
  while (i < m || j < n) {
    if (i < m && j < n && a[i] === b[j]) { i++; j++; continue; }
    const x = i, y = j;
    if (changes.length === 100) { changes.push(hunk(x, y, m, n)); break; }
    while (i < m || j < n) {
      if (i < m && j < n && a[i] === b[j]) break;
      if (j === n || i < m && lengths[index(i + 1, j)] >= lengths[index(i, j + 1)]) i++;
      else j++;
    }
    changes.push(hunk(x, y, i, j));
  }
  return changes;
}
