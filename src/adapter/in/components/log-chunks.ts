// The calculation that splits the log body into chunks. Does not use React.

// Line interval (line key) used as chunk boundaries
const CHUNK = 100

// Splits the body into chunks of about 100 lines. Replacing the whole text as one string every time
// a line arrives would redo the layout of the whole text.
// With chunks, only the changed chunks are laid out again.
// A boundary is placed just before a line whose key is a multiple of 100. It is determined by a
// property of the line itself, so the boundaries of other chunks do not move when the head is
// discarded or another Pod's lines are inserted in between.
// A newline is added at the end of the text of every chunk but the last. Without it, when a chunk
// ends with an empty line, that line disappears from the screen and from copied text.
export function logChunks(
  lines: readonly { key: number }[],
  textOf: (at: number) => string,
): { key: number | "head"; text: string }[] {
  const starts = lines.flatMap(({ key }, at) =>
    at === 0 || key % CHUNK === 0 ? [at] : [],
  )
  return starts.map((start, at) => {
    const { key } = lines[start]
    const end = starts[at + 1] ?? lines.length
    const texts: string[] = []
    for (let row = start; row < end; row += 1) texts.push(textOf(row))
    return {
      key: key % CHUNK === 0 ? key : "head",
      text: texts.join("\n") + (end < lines.length ? "\n" : ""),
    }
  })
}
