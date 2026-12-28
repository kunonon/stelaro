/// <reference types="node" />
import { readdirSync, readFileSync } from "node:fs"
import { expect, it } from "vitest"
import { MARK_BANDS } from "@/adapter/in/components/cluster-mark"

// Tailwind's Vite plugin empties the contents of ?raw, so the file is read from vitest's working
// directory (the repository root).
const css = readFileSync("src/index.css", "utf8")
const buttonSource = readFileSync("src/adapter/in/ui/button.tsx", "utf8")

type Rgb = [number, number, number]

// Converts oklch to sRGB. Also handles tokens with hue. Colors out of gamut become values outside 0
// to 1 (rounding is done in token()).
function oklchToRgb(l: number, c: number, h: number): Rgb {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const lp = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const mp = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const sp = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  const linear = [
    4.0767416621 * lp - 3.3077115913 * mp + 0.2309699292 * sp,
    -1.2684380046 * lp + 2.6097574011 * mp - 0.3413193965 * sp,
    -0.0041960863 * lp - 0.7034186147 * mp + 1.707614701 * sp,
  ]
  const gamma = (x: number) =>
    x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055
  return linear.map(gamma) as Rgb
}

type Block = ":root" | ".dark"

// Reads tokens written in oklch from the :root or .dark block without rounding.
function unclampedToken(block: Block, name: string): Rgb {
  const body = css.slice(css.indexOf(`${block} {`)).split("}")[0]
  const match = body.match(
    new RegExp(`--${name}: oklch\\(([\\d.]+) ([\\d.]+) ?([\\d.]*)\\)`),
  )
  if (!match) throw new Error(`--${name} not found in ${block}`)
  return oklchToRgb(Number(match[1]), Number(match[2]), Number(match[3] || 0))
}

// To match the color the browser draws, clamp out-of-gamut values to 0 to 1.
function token(block: Block, name: string): Rgb {
  return unclampedToken(block, name).map((x) =>
    Math.min(1, Math.max(0, x)),
  ) as Rgb
}

// Reads an achromatic token with alpha (oklch(L 0 0 / N%)) as color and alpha.
function translucentToken(block: Block, name: string) {
  const body = css.slice(css.indexOf(`${block} {`)).split("}")[0]
  const match = body.match(
    new RegExp(`--${name}: oklch\\(([\\d.]+) 0 0 / ([\\d.]+)%\\)`),
  )
  if (!match) throw new Error(`--${name} not found in ${block}`)
  return {
    color: oklchToRgb(Number(match[1]), 0, 0),
    alpha: Number(match[2]) / 100,
  }
}

// Composited on sRGB values, like the browser.
function over(fg: Rgb, bg: Rgb, alpha: number): Rgb {
  return fg.map((x, i) => x * alpha + bg[i] * (1 - alpha)) as Rgb
}

function luminance(color: Rgb) {
  const [r, g, b] = color.map((x) =>
    x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4,
  )
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

function contrast(a: Rgb, b: Rgb) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const light = (name: string) => token(":root", name)

it("light small text satisfies 4.5 to 1 against the background", () => {
  const destructive = light("destructive")
  expect(
    contrast(light("muted-foreground"), light("muted")),
  ).toBeGreaterThanOrEqual(4.5)
  // Failed rows (15% background, 25% on hover). The background of the destructive button is checked
  // in the destructive button test below.
  for (const alpha of [0.15, 0.25]) {
    const ground = over(destructive, light("background"), alpha)
    expect(contrast(destructive, ground)).toBeGreaterThanOrEqual(4.5)
  }
})

it("light input border and focus color satisfy 3 to 1 against the background", () => {
  expect(contrast(light("input"), light("background"))).toBeGreaterThanOrEqual(
    3,
  )
  expect(contrast(light("ring"), light("background"))).toBeGreaterThanOrEqual(3)
})

it("light focus color satisfies 3 to 1 against backgrounds it can overlap", () => {
  const ring = light("ring")
  const destructive = light("destructive")
  // The sort button background and failed row background (25% on hover).
  expect(contrast(ring, light("muted"))).toBeGreaterThanOrEqual(3)
  for (const alpha of [0.15, 0.25]) {
    const ground = over(destructive, light("background"), alpha)
    expect(contrast(ring, ground)).toBeGreaterThanOrEqual(3)
  }
  // The focus ring of the destructive button (opaque destructive) and its background (10%).
  expect(contrast(destructive, light("background"))).toBeGreaterThanOrEqual(3)
  expect(
    contrast(destructive, over(destructive, light("background"), 0.1)),
  ).toBeGreaterThanOrEqual(3)
})

it("dark focus color satisfies 3 to 1 against the background", () => {
  expect(
    contrast(token(".dark", "ring"), token(".dark", "background")),
  ).toBeGreaterThanOrEqual(3)
})

const dark = (name: string) => token(".dark", name)

it.each([":root", ".dark"] as const)(
  "%s focused border can be told apart from an unfocused input border",
  (block) => {
    const read = (name: string) => token(block, name)
    // An input changes its border from --input to --ring on focus. It moves to the side farther
    // from the background and can be told apart from the previous border.
    expect(contrast(read("ring"), read("background"))).toBeGreaterThan(
      contrast(read("input"), read("background")),
    )
    expect(contrast(read("ring"), read("input"))).toBeGreaterThanOrEqual(1.5)
  },
)

// The tab bar background (bg-muted/60).
const tabBar = (read: (name: string) => Rgb) =>
  over(read("muted"), read("background"), 0.6)

// Composites the hover background (--hover), selected background (--selected) and hovered-selected
// background (--selected-hover) onto the ground they sit on.
const layer = (block: Block, name: string, ground: Rgb) => {
  const { color, alpha } = translucentToken(block, name)
  return over(color, ground, alpha)
}

// The grounds that buttons, menu items, suggestions, table rows and selects sit on.
function grounds(block: Block): [string, Rgb][] {
  const read = (name: string) => token(block, name)
  const list: [string, Rgb][] = [
    ["background", read("background")],
    ["card", read("card")],
    ["popover", read("popover")],
    ["muted", read("muted")],
    ["tab bar (muted/60)", tabBar(read)],
    ["status bar (muted/40)", over(read("muted"), read("background"), 0.4)],
    // Error and confirmation bands. Inside a Sheet, the confirmation band appears on popover.
    [
      "band (destructive/10)",
      over(read("destructive"), read("background"), 0.1),
    ],
    [
      "Sheet band (destructive/10)",
      over(read("destructive"), read("popover"), 0.1),
    ],
  ]
  // The dark input and outline fill (bg-field/30). The × button on an input sits on it. Light
  // --field is transparent.
  if (block === ".dark") {
    const field = translucentToken(block, "field")
    for (const name of ["background", "popover"]) {
      list.push([
        `field/30 of ${name}`,
        over(field.color, read(name), field.alpha * 0.3),
      ])
    }
  }
  return list
}

it.each([":root", ".dark"] as const)(
  "%s hover ground is 1.3 to 1 or more from every ground, selected is darker, and text satisfies 4.5 to 1",
  (block) => {
    const foreground = token(block, "foreground")
    for (const [name, ground] of grounds(block)) {
      const hovered = layer(block, "hover", ground)
      const selected = layer(block, "selected", ground)
      const selectedHovered = layer(block, "selected-hover", ground)
      expect(contrast(hovered, ground), name).toBeGreaterThanOrEqual(1.3)
      // While selected (pressed or open), it looks stronger than the adjacent hover background.
      expect(contrast(selected, hovered), name).toBeGreaterThanOrEqual(1.15)
      // Hovering a selected item never becomes weaker than the selected background.
      expect(contrast(selectedHovered, ground), name).toBeGreaterThan(
        contrast(selected, ground),
      )
      for (const surface of [hovered, selected, selectedHovered]) {
        expect(contrast(foreground, surface), name).toBeGreaterThanOrEqual(4.5)
      }
    }
  },
)

it.each([":root", ".dark"] as const)(
  "%s table rows hovered or selected keep muted, deleting and failure text at 4.5 to 1 and focus ring at 3 to 1",
  (block) => {
    const read = (name: string) => token(block, name)
    // Tables of lists and the Operation Log appear on background, Sheet tables on popover. Failed
    // rows (Operation Log) only on background.
    for (const name of ["background", "popover"]) {
      const hovered = layer(block, "hover", read(name))
      for (const text of ["muted-foreground", "terminating"]) {
        expect(contrast(read(text), hovered), text).toBeGreaterThanOrEqual(4.5)
      }
      expect(contrast(read("ring"), hovered)).toBeGreaterThanOrEqual(3)
    }
    const hovered = layer(block, "hover", read("background"))
    expect(contrast(read("destructive"), hovered)).toBeGreaterThanOrEqual(4.5)
    // The selected row of the Operation Log (selected; the hover overlay is not stacked). Focus
    // appears on the same row as the selection.
    const selected = layer(block, "selected", read("background"))
    expect(contrast(read("ring"), selected)).toBeGreaterThanOrEqual(3)
    expect(contrast(read("destructive"), selected)).toBeGreaterThanOrEqual(4.5)
  },
)

it.each([":root", ".dark"] as const)(
  "%s warning text and traffic arrows satisfy 4.5 to 1 and 3 to 1 on the button hover ground too",
  (block) => {
    const read = (name: string) => token(block, name)
    // The OutOfSync of the Argo CD button on the map, and the arrows of the traffic direction
    // buttons. Buttons appear on background and card.
    for (const name of ["background", "card"]) {
      const hovered = layer(block, "hover", read(name))
      expect(contrast(read("warning"), hovered)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(read("flow-out"), hovered)).toBeGreaterThanOrEqual(3)
    }
    // The incoming traffic arrow button appears only on the detail panel (background).
    const hovered = layer(block, "hover", read("background"))
    expect(contrast(read("flow-in"), hovered)).toBeGreaterThanOrEqual(3)
  },
)

// Reads the depth of the destructive button background (at rest and on hover) from the classes in
// button.tsx.
function destructiveTints(block: Block) {
  const variant = buttonSource.slice(buttonSource.indexOf("destructive: {"))
  const read = (pattern: RegExp) => {
    const match = variant.match(pattern)
    if (!match) throw new Error(`${pattern} not found in button.tsx`)
    return Number(match[1]) / 100
  }
  if (
    !/hover:border-destructive /.test(variant.slice(0, variant.indexOf("},")))
  )
    throw new Error(
      "destructive hover has no border (hover:border-destructive)",
    )
  const rest = read(/"bg-destructive\/(\d+)/)
  const hover = read(/[" ]hover:bg-destructive\/(\d+)/)
  if (block === ":root") return { rest, hover }
  // If there are dark rules (dark:bg-destructive/NN, dark:hover:bg-destructive/NN), they win.
  const darkRest = variant.match(/ dark:bg-destructive\/(\d+)/)
  const darkHover = variant.match(/ dark:hover:bg-destructive\/(\d+)/)
  return {
    rest: darkRest ? Number(darkRest[1]) / 100 : rest,
    hover: darkHover ? Number(darkHover[1]) / 100 : hover,
  }
}

it.each([":root", ".dark"] as const)(
  "%s destructive button keeps text at 4.5 to 1 on ground and band, hover ground 1.3 to 1 apart, border at 3 to 1",
  (block) => {
    const read = (name: string) => token(block, name)
    const destructive = read("destructive")
    const { rest, hover } = destructiveTints(block)
    // The Writable toggle appears on the connection row (background), and the confirm button on the
    // confirmation band (background in App, popover in Sheet).
    const surfaces = [read("background"), read("popover")].flatMap((ground) => [
      ground,
      over(destructive, ground, 0.1),
    ])
    for (const ground of surfaces) {
      const resting = over(destructive, ground, rest)
      const hovered = over(destructive, ground, hover)
      expect(contrast(destructive, resting)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(destructive, hovered)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(hovered, ground)).toBeGreaterThanOrEqual(1.3)
      // The resting background is about as far from the ground as the adjacent Read-only
      // (success/20), so the writable state stands out.
      expect(contrast(resting, ground)).toBeGreaterThanOrEqual(1.19)
      // Hover is told apart by the border (border-destructive).
      expect(contrast(destructive, hovered)).toBeGreaterThanOrEqual(3)
    }
  },
)

it("dark input border satisfies 3 to 1 against grounds it can sit on", () => {
  // muted is the TabsList background, and the selected tab border appears on it.
  for (const ground of ["background", "card", "popover", "muted"]) {
    expect(contrast(dark("input"), dark(ground))).toBeGreaterThanOrEqual(3)
  }
  // The border of the selected tab in the tab bar. Its background is the same background as the
  // content so the difference is small, so it is told apart by the border.
  expect(contrast(dark("input"), tabBar(dark))).toBeGreaterThanOrEqual(3)
})

it.each([
  [":root", light],
  [".dark", dark],
] as const)(
  "%s question-target tab border (destructive) satisfies 3 to 1 against the tab bar ground and background",
  (_, read) => {
    const destructive = read("destructive")
    expect(contrast(destructive, tabBar(read))).toBeGreaterThanOrEqual(3)
    expect(contrast(destructive, read("background"))).toBeGreaterThanOrEqual(3)
  },
)

it.each([
  [":root", light],
  [".dark", dark],
] as const)(
  "%s warning color satisfies 4.5 to 1 as text and 3 to 1 even as a thinned border",
  (_, read) => {
    const warning = read("warning")
    for (const ground of ["background", "card", "muted"]) {
      expect(contrast(warning, read(ground))).toBeGreaterThanOrEqual(4.5)
    }
    // The in-progress border on the map (border-warning/70) appears on card.
    const card = read("card")
    expect(contrast(over(warning, card, 0.7), card)).toBeGreaterThanOrEqual(3)
  },
)

it.each([
  [":root", light],
  [".dark", dark],
] as const)(
  "%s Reconnect button border at 401 (border-warning/70) satisfies 3 to 1 against the connection row ground",
  (_, read) => {
    const background = read("background")
    expect(
      contrast(over(read("warning"), background, 0.7), background),
    ).toBeGreaterThanOrEqual(3)
  },
)

it("dark Reconnect text at 401 (warning) satisfies 4.5 to 1 on the outline rest (bg-field/30) and hover grounds", () => {
  // The resting background of light outline (background) and the hover backgrounds of both themes
  // are included in the warning color check above.
  const field = translucentToken(".dark", "field")
  const resting = over(field.color, dark("background"), field.alpha * 0.3)
  expect(contrast(dark("warning"), resting)).toBeGreaterThanOrEqual(4.5)
  expect(
    contrast(dark("warning"), layer(".dark", "hover", dark("background"))),
  ).toBeGreaterThanOrEqual(4.5)
})

it.each([
  [":root", light, [0.1, 0.2]],
  [".dark", dark, [0.2, 0.3]],
] as const)(
  "%s good-state color satisfies 4.5 to 1 as text and 3 to 1 against the usage bar track",
  (_, read, tints) => {
    const success = read("success")
    for (const ground of ["background", "card", "muted"]) {
      expect(contrast(success, read(ground))).toBeGreaterThanOrEqual(4.5)
    }
    // The background of the Read-only button (its own color thinned; darker on hover).
    for (const alpha of tints) {
      const ground = over(success, read("background"), alpha)
      expect(contrast(success, ground)).toBeGreaterThanOrEqual(4.5)
    }
    // The usage bar fills over the track (15% of the text color). Bars appear on background and
    // card.
    for (const ground of ["background", "card"]) {
      const track = over(read("foreground"), read(ground), 0.15)
      expect(contrast(success, track)).toBeGreaterThanOrEqual(3)
    }
  },
)

it.each([
  [":root", light],
  [".dark", dark],
] as const)(
  "%s map traffic direction color satisfies 3 to 1 against ground, card, selected row and failed row grounds",
  (_, read) => {
    // The failed row background is 10% destructive over card. The selected row background is
    // accent.
    const grounds = [
      read("background"),
      read("card"),
      read("accent"),
      over(read("destructive"), read("card"), 0.1),
    ]
    for (const name of ["flow-out", "flow-in"]) {
      for (const ground of grounds) {
        expect(contrast(read(name), ground), name).toBeGreaterThanOrEqual(3)
      }
    }
  },
)

it.each(
  ([":root", ".dark"] as const).flatMap((block) =>
    (["pending", "starting", "terminating"] as const).map(
      (name) => [block, name] as const,
    ),
  ),
)(
  "%s Pod list --%s satisfies 4.5 to 1 as text on the row ground and 3 to 1 as a focus ring",
  (block, name) => {
    const read = (token_: string) => token(block, token_)
    const color = read(name)
    // Row backgrounds. pending and starting overlay their own color at 15% (25% on hover),
    // terminating colors only the text and
    // the background is the same as other rows (--hover overlaid on hover).
    const grounds =
      name === "terminating"
        ? [read("background"), layer(block, "hover", read("background"))]
        : [
            read("background"),
            ...[0.15, 0.25].map((alpha) =>
              over(color, read("background"), alpha),
            ),
          ]
    for (const ground of grounds) {
      expect(contrast(color, ground)).toBeGreaterThanOrEqual(4.5)
      expect(contrast(read("ring"), ground)).toBeGreaterThanOrEqual(3)
    }
  },
)

it.each([
  [":root", light],
  [".dark", dark],
] as const)(
  "%s Progress fill satisfies 3 to 1 against the track and ground",
  (_, read) => {
    const fill = read("primary")
    expect(contrast(fill, read("muted"))).toBeGreaterThanOrEqual(3)
    expect(contrast(fill, read("background"))).toBeGreaterThanOrEqual(3)
  },
)

it.each(
  ([":root", ".dark"] as const).flatMap((block) =>
    Array.from({ length: 16 }, (_, n) => [block, n] as const),
  ),
)(
  "%s log color --ansi-%i satisfies 4.5 to 1 against the background",
  (block, n) => {
    expect(
      contrast(token(block, `ansi-${n}`), token(block, "background")),
    ).toBeGreaterThanOrEqual(4.5)
  },
)

it.each([":root", ".dark"] as const)(
  "%s log search matched text and current-row text satisfy 4.5 to 1, and the current-row line 3 to 1",
  (block) => {
    const read = (name: string) => token(block, name)
    expect(
      contrast(read("match-foreground"), read("match")),
    ).toBeGreaterThanOrEqual(4.5)
    // The current row carries the default text and the terminal's 16-color text.
    for (const name of [
      "popover-foreground",
      ...Array.from({ length: 16 }, (_, n) => `ansi-${n}`),
    ]) {
      expect(
        contrast(read(name), read("match-line")),
        `--${name}`,
      ).toBeGreaterThanOrEqual(4.5)
    }
    // The left-edge line of rows selected as a range. It is hard to tell from the background alone,
    // so the line satisfies 3 to 1.
    for (const ground of ["popover", "match-line"]) {
      expect(
        contrast(read("primary"), read(ground)),
        `--${ground}`,
      ).toBeGreaterThanOrEqual(3)
    }
    // The line around the current row. Outside is the pane background, inside is the current row
    // background or the matched-word background.
    // It touches the matched-word background only inside where words are, and satisfies 3 to 1
    // outside and inside where there is no word,
    // so the shape of the line is readable. There, only a difference (1.3) enough that the line
    // does not dissolve into the word background is checked.
    for (const ground of ["popover", "match-line", "match"]) {
      const least = ground === "match" ? 1.3 : 3
      expect(
        contrast(read("foreground"), read(ground)),
        `--${ground}`,
      ).toBeGreaterThanOrEqual(least)
    }
  },
)

const MARKS = ["teal", "blue", "violet", "pink", "slate"] as const

it.each(
  ([":root", ".dark"] as const).flatMap((block) =>
    MARKS.map((name) => [block, name] as const),
  ),
)(
  "%s mark --mark-%s: tag text 4.5 to 1, ground around tag 3 to 1, band text and buttons 4.5 to 1, ring 3 to 1",
  (block, name) => {
    const read = (token_: string) => token(block, token_)
    const mark = read(`mark-${name}`)
    expect(contrast(read("mark-foreground"), mark)).toBeGreaterThanOrEqual(4.5)
    // The tag appears on the tab bar (including hover and selected tab), connection rows, detail
    // pane and Connection Details.
    for (const ground of [
      tabBar(read),
      layer(block, "hover", tabBar(read)),
      read("background"),
      read("popover"),
    ]) {
      expect(contrast(mark, ground)).toBeGreaterThanOrEqual(3)
    }

    // The band of the connection row while Writable. The depth is read from the class.
    const prefix = block === ".dark" ? "dark:" : "^"
    const tint = MARK_BANDS[name].match(
      new RegExp(`${prefix}bg-mark-${name}/(\\d+) `),
    )
    if (!tint) throw new Error(`band class of ${name} not found`)
    const band = over(mark, read("background"), Number(tint[1]) / 100)
    expect(contrast(mark, band)).toBeGreaterThanOrEqual(3)
    // It is recognizable as a band.
    expect(contrast(band, read("background"))).toBeGreaterThanOrEqual(1.15)
    for (const text of [
      "foreground",
      "muted-foreground",
      "warning",
      "success",
      "destructive",
    ]) {
      expect(contrast(read(text), band), text).toBeGreaterThanOrEqual(4.5)
    }
    // The focus ring is the text color on the band.
    expect(MARK_BANDS[name]).toContain("[--ring:var(--foreground)]")
    const ring = read("foreground")
    // When hovering, while open, and when hovering an open one, for the connection name, update
    // status, Reconnect and write menu button.
    // The warning-colored Reconnect does not thin its border on the band and changes to the text
    // color on hover (ConnectionBar).
    for (const state of ["hover", "selected", "selected-hover"]) {
      const ground = layer(block, state, band)
      expect(contrast(ring, ground), state).toBeGreaterThanOrEqual(4.5)
    }
    // The Writable button. Its own color is overlaid on the band.
    const { rest, hover } = destructiveTints(block)
    for (const alpha of [rest, hover]) {
      const ground = over(read("destructive"), band, alpha)
      expect(
        contrast(read("destructive"), ground),
        `destructive/${alpha}`,
      ).toBeGreaterThanOrEqual(4.5)
      expect(contrast(ring, ground)).toBeGreaterThanOrEqual(3)
    }
  },
)

it("tokens with hue fit in the sRGB gamut (rounding does not change ratios)", () => {
  const names = [
    "destructive",
    "warning",
    "success",
    "flow-out",
    "flow-in",
    "pending",
    "starting",
    "terminating",
    "match",
    "match-line",
    ...MARKS.map((name) => `mark-${name}`),
    ...Array.from({ length: 16 }, (_, n) => `ansi-${n}`),
  ]
  for (const block of [":root", ".dark"] as const) {
    for (const name of names) {
      for (const x of unclampedToken(block, name)) {
        expect(x, `${block} --${name}`).toBeGreaterThanOrEqual(0)
        expect(x, `${block} --${name}`).toBeLessThanOrEqual(1)
      }
    }
  }
})

it("ui components use --field, not the border --input, for dark fills", () => {
  // Components generated by shadcn/ui fill with dark:bg-input/30. --input is lightened as a border
  // color, so as is, the fill would be bright.
  const directory = "src/adapter/in/ui"
  for (const name of readdirSync(directory).filter((file) =>
    file.endsWith(".tsx"),
  )) {
    const source = readFileSync(`${directory}/${name}`, "utf8")
    // Also looks at classes with other conditions before or after dark: (hover:dark:,
    // dark:data-[state=open]: and so on).
    expect(source, name).not.toMatch(/dark:[^\s"'`]*?\bbg-input\b/)
  }
})
