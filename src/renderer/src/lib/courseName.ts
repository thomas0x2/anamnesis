// Course names in tight spots.
/** A course's name for the folded rail, at most five letters: NumCS, SPCA, AnaII. */
export function abbr(short: string): string {
  const [first = '', ...rest] = short.trim().split(/\s+/)
  const tail = rest.join('').slice(0, 3)
  return (first.slice(0, 5 - tail.length) + tail) || '?'
}
