import { expect, it } from "vitest"
import { parseAnsi } from "@/domain/ansi"
import { stripControlSequences } from "@/domain/log"

const ESC = "\x1b"
const BEL = "\x07"

const plain = (text: string) => ({ text, color: null, bold: false })

it("a line without control sequences is one segment, and an empty line makes no segment", () => {
  expect(parseAnsi("server started")).toEqual([plain("server started")])
  expect(parseAnsi("")).toEqual([])
})

it("splits on color codes and returns to the default color on reset", () => {
  expect(parseAnsi(`${ESC}[32mINFO ${ESC}[0mrest`)).toEqual([
    { text: "INFO ", color: 2, bold: false },
    plain("rest"),
  ])
  // A reset with no arguments.
  expect(parseAnsi(`${ESC}[31ma${ESC}[mb`)).toEqual([
    { text: "a", color: 1, bold: false },
    plain("b"),
  ])
})

it("1 turns bold on and 22 turns it off, leaving the color as is", () => {
  expect(parseAnsi(`${ESC}[1;31mERROR${ESC}[22m bad`)).toEqual([
    { text: "ERROR", color: 1, bold: true },
    { text: " bad", color: 1, bold: false },
  ])
})

it("30 to 37 are colors 0 to 7, 90 to 97 are colors 8 to 15, and 39 is the default color", () => {
  for (let at = 0; at < 8; at++) {
    expect(parseAnsi(`${ESC}[${30 + at}mx`)).toEqual([
      { text: "x", color: at, bold: false },
    ])
    expect(parseAnsi(`${ESC}[${90 + at}mx`)).toEqual([
      { text: "x", color: at + 8, bold: false },
    ])
  }
  expect(parseAnsi(`${ESC}[1;33ma${ESC}[39mb`)).toEqual([
    { text: "a", color: 3, bold: true },
    { text: "b", color: null, bold: true },
  ])
})

it("256 colors only map the 16-color range and RGB maps to default, without eating later arguments", () => {
  expect(parseAnsi(`${ESC}[38;5;1mx`)).toEqual([
    { text: "x", color: 1, bold: false },
  ])
  expect(parseAnsi(`${ESC}[31;38;5;200mx`)).toEqual([plain("x")])
  // The 1, 2 and 3 of r, g, b are not read as bold or color.
  expect(parseAnsi(`${ESC}[38;2;1;2;3mx`)).toEqual([plain("x")])
  expect(parseAnsi(`${ESC}[38;2;1;2;3;1mx`)).toEqual([
    { text: "x", color: null, bold: true },
  ])
})

it("background colors do not change the color and later arguments are not read as bold or color", () => {
  expect(parseAnsi(`${ESC}[41mx`)).toEqual([plain("x")])
  expect(parseAnsi(`${ESC}[48;5;1mx`)).toEqual([plain("x")])
  expect(parseAnsi(`${ESC}[48;2;31;32;33mx`)).toEqual([plain("x")])
  expect(parseAnsi(`${ESC}[32;48;5;1mx`)).toEqual([
    { text: "x", color: 2, bold: false },
  ])
  // Reverse, italic, underline and blink are not emitted either.
  expect(parseAnsi(`${ESC}[7;3;4;5mx`)).toEqual([plain("x")])
})

it("reads truncated extended colors, empty arguments and arguments containing :", () => {
  expect(parseAnsi(`${ESC}[38;5mx`)).toEqual([plain("x")])
  expect(parseAnsi(`${ESC}[38;2;1mx`)).toEqual([plain("x")])
  // An empty argument is 0 (reset).
  expect(parseAnsi(`${ESC}[1;31ma${ESC}[;32mb`)).toEqual([
    { text: "a", color: 1, bold: true },
    { text: "b", color: 2, bold: false },
  ])
  expect(parseAnsi(`${ESC}[1;31ma${ESC}[1;mb`)).toEqual([
    { text: "a", color: 1, bold: true },
    plain("b"),
  ])
  // 38:2::1:2:3 is skipped as one argument, and the following 1 is bold.
  expect(parseAnsi(`${ESC}[38:2::1:2:3;1mx`)).toEqual([
    { text: "x", color: null, bold: true },
  ])
})

it("removes CSI other than SGR and OSC, and does not read a CSI containing > as SGR", () => {
  expect(parseAnsi(`${ESC}[2K${ESC}[10Ga${ESC}]0;title${BEL}b`)).toEqual([
    plain("ab"),
  ])
  expect(parseAnsi(`${ESC}[>4;2mtext`)).toEqual([plain("text")])
  expect(
    parseAnsi(`${ESC}[32m${ESC}]8;;http://x${ESC}\\link${ESC}]8;;${ESC}\\`),
  ).toEqual([{ text: "link", color: 2, bold: false }])
})

it("keeps a fragment without a terminating character as body text", () => {
  expect(parseAnsi(`a${ESC}[12`)).toEqual([plain(`a${ESC}[12`)])
  expect(parseAnsi(`${ESC}[32ma${ESC}b`)).toEqual([
    { text: `a${ESC}b`, color: 2, bold: false },
  ])
})

it("makes no empty segments, and merges continuations of the same style into one segment", () => {
  expect(parseAnsi(`${ESC}[32m${ESC}[0m`)).toEqual([])
  expect(parseAnsi(`${ESC}[31m${ESC}[32mx`)).toEqual([
    { text: "x", color: 2, bold: false },
  ])
  expect(parseAnsi(`a${ESC}[0mb${ESC}[2Kc`)).toEqual([plain("abc")])
})

it("joining segment bodies equals the body with control sequences removed", () => {
  const inputs = [
    "plain [32m text",
    `${ESC}[32mINFO${ESC}[0m server started`,
    `${ESC}[1;31;48;5;196mB${ESC}[38;2;1;2;3mC`,
    `${ESC}[?25l${ESC}[>4;2mD${ESC}]0;t${BEL}E`,
    `${ESC}[32ma${ESC}[3`,
    `${ESC}[0m`,
  ]
  for (const input of inputs) {
    expect(
      parseAnsi(input)
        .map((segment) => segment.text)
        .join(""),
    ).toBe(stripControlSequences(input))
  }
})
