import { stripControlSequences } from "@/domain/log"

// Color. 0 to 7 are the standard 8 colors (black, red, green, yellow, blue, magenta, cyan, white),
// 8 to 15 the bright 8. null is the default color.
export type AnsiColor = number | null

// One segment where the same style continues.
export interface AnsiSegment {
  text: string
  color: AnsiColor
  bold: boolean
}

// Color and bold codes (SGR). After ESC [ only digits, ; and : appear, ending in m.
// A CSI containing > or ? is not SGR, so it is removed along with other control sequences.
// biome-ignore lint/suspicious/noControlCharactersInRegex: to find ESC
const SGR = /\x1b\[([0-9;:]*)m/g

// Splits one line into color and bold segments. Control sequences other than SGR (those
// stripControlSequences targets) are removed.
// The style state starts from the initial state on each line (the previous line's color is not
// carried over).
// Joining the segment bodies gives the same string as stripControlSequences(text).
export function parseAnsi(text: string): AnsiSegment[] {
  const segments: AnsiSegment[] = []
  let color: AnsiColor = null
  let bold = false

  const push = (part: string) => {
    const shown = stripControlSequences(part)
    if (shown === "") return
    const last = segments[segments.length - 1]
    if (last && last.color === color && last.bold === bold) last.text += shown
    else segments.push({ text: shown, color, bold })
  }

  let from = 0
  for (const match of text.matchAll(SGR)) {
    push(text.slice(from, match.index))
    from = (match.index ?? 0) + match[0].length
    // Arguments are separated by ;. An empty argument (including none) is 0.
    const params = match[1].split(";")
    for (let at = 0; at < params.length; at++) {
      const param = params[at]
      // Forms containing : such as 38:2::r:g:b are skipped together as one argument.
      if (param.includes(":")) continue
      const code = Number(param)
      if (code === 0) {
        color = null
        bold = false
      } else if (code === 1) bold = true
      else if (code === 22) bold = false
      else if (code >= 30 && code <= 37) color = code - 30
      else if (code >= 90 && code <= 97) color = code - 90 + 8
      else if (code === 39) color = null
      else if (code === 38 || code === 48) {
        // 256 colors (5;n) and RGB (2;r;g;b). Background (48) is not emitted, but reading advances
        // so that later arguments are not read as color or bold.
        // Outside the 16 colors there is no guarantee of readability in both dark and light, so the
        // default color is used.
        const mode = params[at + 1]
        if (mode === "5") {
          const index = Number(params[at + 2] ?? Number.NaN)
          if (code === 38) {
            color = Number.isInteger(index) && index <= 15 ? index : null
          }
          at += 2
        } else if (mode === "2") {
          if (code === 38) color = null
          at += 4
        }
      }
      // Background, reverse, italic, underline, blink and the like are not emitted.
    }
  }
  push(text.slice(from))
  return segments
}
