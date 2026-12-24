/** Lines removed and added between two versions (a plain LCS; scripts are small). */
export function lineDiff(before: string, after: string): Array<{ kind: ' ' | '-' | '+'; text: string }> {
  const a = before.split('\n')
  const b = after.split('\n')
  if (a.length * b.length > 400_000) return [...a.map((text) => ({ kind: '-' as const, text })), ...b.map((text) => ({ kind: '+' as const, text }))]
  const table = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) {
    table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!)
  }
  const out: Array<{ kind: ' ' | '-' | '+'; text: string }> = []
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { out.push({ kind: ' ', text: a[i]! }); i++; j++ }
    else if (table[i + 1]![j]! >= table[i]![j + 1]!) out.push({ kind: '-', text: a[i++]! })
    else out.push({ kind: '+', text: b[j++]! })
  }
  while (i < a.length) out.push({ kind: '-', text: a[i++]! })
  while (j < b.length) out.push({ kind: '+', text: b[j++]! })
  return out
}
