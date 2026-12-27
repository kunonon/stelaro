// Number of unchanged lines shown before and after.
const CONTEXT = 3
// ponytail: lines are compared with a table (the product of the line counts). If the changed range
// is larger than this, it is written as one whole replacement. Switch to the Myers diff if that is
// not enough.
const CELL_LIMIT = 4_000_000

type Line = { mark: " " | "-" | "+"; text: string }

// Turns the difference between two bodies into lines in the common unified diff format. Empty if
// there is no difference.
export function diffText(before: string, after: string): string {
  const lines = compareLines(toLines(before), toLines(after))
  const hunks: string[] = []
  // Numbers of the next lines to write (starting at 1).
  let [old, fresh] = [1, 1]
  let at = 0
  while (at < lines.length) {
    const next = lines.findIndex(
      ({ mark }, index) => index >= at && mark !== " ",
    )
    if (next === -1) break
    const start = Math.max(at, next - CONTEXT)
    old += start - at
    fresh += start - at
    // One hunk extends until the gap is wider than the leading and trailing context lines combined.
    let end = next + 1
    for (let index = next; index < lines.length; index++) {
      if (lines[index].mark !== " ") end = index + 1
      else if (index - end >= CONTEXT * 2) break
    }
    const hunk = lines.slice(start, Math.min(lines.length, end + CONTEXT))
    const total = (mark: Line["mark"]) =>
      hunk.filter((line) => line.mark !== mark).length
    // The number of a side with no lines points to the line before it.
    const range = (from: number, size: number) =>
      `${size === 0 ? from - 1 : from},${size}`
    hunks.push(
      `@@ -${range(old, total("+"))} +${range(fresh, total("-"))} @@`,
      ...hunk.map(({ mark, text }) => mark + text),
    )
    old += total("+")
    fresh += total("-")
    at = start + hunk.length
  }
  return hunks.join("\n")
}

const toLines = (text: string) =>
  text === "" ? [] : text.replace(/\n$/, "").split("\n")

function compareLines(before: string[], after: string[]): Line[] {
  let head = 0
  while (head < before.length && before[head] === after[head]) head++
  let tail = 0
  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  )
    tail++
  const keep = (text: string): Line => ({ mark: " ", text })
  return [
    ...before.slice(0, head).map(keep),
    ...changedLines(
      before.slice(head, before.length - tail),
      after.slice(head, after.length - tail),
    ),
    ...before.slice(before.length - tail).map(keep),
  ]
}

function changedLines(before: string[], after: string[]): Line[] {
  const [rows, columns] = [before.length, after.length]
  const width = columns + 1
  // common[r * width + c] is the length of the longest sequence of lines common to before from line
  // r and after from line c.
  const small = rows * columns <= CELL_LIMIT
  const common = new Uint32Array(small ? (rows + 1) * width : 0)
  if (small)
    for (let r = rows - 1; r >= 0; r--)
      for (let c = columns - 1; c >= 0; c--)
        common[r * width + c] =
          before[r] === after[c]
            ? common[(r + 1) * width + c + 1] + 1
            : Math.max(common[(r + 1) * width + c], common[r * width + c + 1])
  const lines: Line[] = []
  let [r, c] = [0, 0]
  while (small && r < rows && c < columns) {
    if (before[r] === after[c]) {
      lines.push({ mark: " ", text: before[r++] })
      c++
    } else if (common[(r + 1) * width + c] >= common[r * width + c + 1])
      lines.push({ mark: "-", text: before[r++] })
    else lines.push({ mark: "+", text: after[c++] })
  }
  return [
    ...lines,
    ...before.slice(r).map((text): Line => ({ mark: "-", text })),
    ...after.slice(c).map((text): Line => ({ mark: "+", text })),
  ]
}
