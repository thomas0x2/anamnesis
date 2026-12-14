// Lines up a table's header with its body. Tutors often write a comparison table with a row-label
// column but leave out the empty corner header ("", "A", "B" written as "A", "B"), which shifts
// every header one column left. When the header is shorter than the widest row, the missing cells
// go in front of it (the corner); short body rows are filled at the end. An all-empty header is dropped.
export function alignTable(headers: string[], rows: string[][]): { headers: string[]; rows: string[][] } {
  let h = headers.slice()
  while (h.length && !h[h.length - 1]) h.pop()
  const width = Math.max(h.length, ...rows.map((r) => r.length), 0)
  if (h.length && h.length < width) h = [...Array<string>(width - h.length).fill(''), ...h]
  if (!h.some(Boolean)) h = []
  const body = rows.map((r) => (r.length < width ? [...r, ...Array<string>(width - r.length).fill('')] : r))
  return { headers: h, rows: body }
}
