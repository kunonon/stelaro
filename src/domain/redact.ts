// Masks secret-looking values in text passed to other people (operation records, summaries,
// investigation notes). Only what can be identified by name or shape is found. Screens that use
// this must always say that others may remain.
import { isRecord } from "@/domain/json"
import { LAST_APPLIED, maskSecretValues } from "@/domain/manifest"
import {
  HIDDEN_VALUE,
  isSecretHeader,
  isSecretName,
} from "@/domain/secret-values"

// The value after a secret-looking name. A quoted value runs until the quote closes (or to the end
// of the line if it does not). The first is a value wrapped in \", as in JSON inside a JSON string.
// It closes on a quote with the same number of backslashes.
const VALUE =
  /(?<escape>\\+)"(?:[^"\\\n]|\\+[^"\\\n]|(?!\k<escape>")\\+")*(?:\k<escape>")?|"(?:[^"\\\n]|\\.)*"?|'[^'\n]*'?|(?:[^\s&"',;}\]\\]|\\(?!["']))+/y

// Every pattern is shaped so that it does not reread one word repeatedly from the middle. Otherwise
// a long single word with many delimiters (base64 or a chained name) would take time quadratic in
// its length. These are identified by shape. The first group is the preceding text to keep, and
// tail is the following text to keep.
const SHAPES: readonly RegExp[] = [
  /(-----BEGIN [A-Z ]*PRIVATE KEY-----)[\s\S]*?(?<tail>-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(\bBearer\s+)[\w.~+/=-]{8,}/gi,
  /(\bAuthorization\\*["']?\s*[:=]\s*\\*["']?Basic\s+)[\w+/=-]+/gi,
  // JWT. Some of the three parts lack a signature. Looks for eyJ inside only in words known to
  // contain the first ".".
  /(?<![\w-])(?=[\w-]+\.[\w-]{5})([\w-]*?\b)eyJ[\w-]{5,}\.[\w-]{5,}(?:\.[\w-]*)?/g,
  // Authorization schemes other than Bearer and Basic. In the last two, the value is split into
  // several fields.
  /(\bAuthorization\\*["']?\s*[:=]\s*\\*["']?(?:Token|ApiKey|Negotiate)\s+)[^\s"'\\,]+/gi,
  /(\bAuthorization\\*["']?\s*[:=]\s*\\*["']?(?:Digest|AWS4-HMAC-SHA256)\s+)[^\r\n]+/gi,
  // Cookie and Set-Cookie. A sentence such as "cookie: not found" is kept because it has no =.
  /(\b(?:set-)?cookie\\*["']?\s*:\s*\\*["']?)[^\s"'\\=;,]+=[^\r\n"'\\]*/gi,
  // X-Auth-Token, X-Api-Key and so on.
  /(\bX-[a-z\d-]{0,60}(?:token|key|secret|auth|signature)\s*:\s*)[^\s"'\\,;]+/gi,
  // Values of fixed shapes (GitHub, GitLab, Slack, OpenAI, Anthropic, Stripe, Google, npm, Hugging
  // Face, Docker).
  /(\b)(?:gh[opsur]_[A-Za-z\d]{16,}|github_pat_\w{20,}|glpat-[\w-]{16,}|xox[abeoprs]-[A-Za-z\d-]{10,}|sk-(?:ant|proj|svcacct|admin)-[\w-]{16,}|[rs]k_live_[A-Za-z\d]{16,}|sk-[A-Za-z\d]{32,}|AIza[\w-]{35}|npm_[A-Za-z\d]{30,}|hf_[A-Za-z\d]{30,}|dckr_pat_[\w-]{20,})/g,
  // URLs that anyone who knows them can use.
  /(\b(?:hooks\.slack\.com\/(?:services|workflows|triggers)|discord(?:app)?\.com\/api\/webhooks)\/)[\w/+-]+/gi,
  // user:password@ in a URL. The first covers passwords containing @, the second passwords
  // containing /. The second does not mistake an @ in the path after a port number
  // (http://web:80/a@b) for a password.
  /((?<![a-z\d+.-])[\d+.-]*[a-z][a-z\d+.-]*:\/\/[^\s/:@]*:)[^\s/@]+(?:@[^\s/@"',]+)*(?<tail>@)/gi,
  /((?<![a-z\d+.-])[\d+.-]*[a-z][a-z\d+.-]*:\/\/[^\s/:@]*:)(?!\d{1,5}[/?#])[^\s@"']{1,256}(?<tail>@)/gi,
  // A URL with only a token written in place of the name. Short all-letter user names (ssh://git@…)
  // and image digests are kept.
  /((?<![a-z\d+.-])[\d+.-]*[a-z][a-z\d+.-]*:\/\/)(?![a-z][a-z._-]{0,15}@)[^\s/:@?#"']+(?<tail>@)(?!sha\d+:)/gi,
]

// Identified by name. Matches up to just before the value, and masks the following value (VALUE)
// only for secret-looking names.
const WORDS = /(?<![\w.-])[.-]*(?<name>\w[\w.-]*):[ \t]*/g
// A value of 20 or more characters mixing upper case, lower case and digits. It may contain /, but
// does not match resource names (shop/web-2).
const LONG_KEY =
  /^\\*["']?(?=[^\s&"',;}\]]*[a-z])(?=[^\s&"',;}\]]*[A-Z])(?=[^\s&"',;}\]]*\d)[^\s&"',;}\]]{20}/
// The length checked with LONG_KEY. Reading to the end would take time quadratic in the length for
// token:token:… input.
const JUDGED = 200
const NAMES: readonly RegExp[] = [
  // --password VALUE, --token VALUE. --password = VALUE is left to the last pattern.
  /--(?<name>[A-Za-z](?:\w|-(?!-))*)\s+(?!-|=[ \t])/g,
  // PASSWORD=VALUE, JSON "password": "VALUE", and PASSWORD: VALUE with an upper-case name. A
  // lower-case name followed by : cannot be told apart from reason sentences such as "failed to get
  // token: unauthorized", so it is masked only when the value looks like a key (LONG_KEY). A name
  // followed by a space and : is not matched, because loggers write "TokenService : message".
  /(?<![\w.-])[.-]*(?<name>\w[\w.-]*)=/g,
  /["'](?<name>[A-Za-z_][\w.-]*)\\*["']\s*:\s*/g,
  /\b(?<name>[A-Z][A-Z\d_]*):[ \t]*/g,
  WORDS,
  // The = with spaces around it: "password" = "VALUE" (TOML, HCL) and password = VALUE (INI). These
  // come last, because their value can take in the name of another secret and leave its value
  // visible (credentials = Credentials(token="VALUE")).
  /["'](?<name>[A-Za-z_][\w.-]*)\\*["'][ \t]*=[ \t]+/g,
  // After a space, ==, => and =~ are comparisons and arrows. In "token= user=bob" the value is empty
  // and the next pair follows, so nothing is masked. The price is that a value that looks like a
  // pair stays visible (password= abc=def). A pair needs something after its =, because a base64
  // value can end in one =.
  /(?<![\w.-])[.-]*(?<name>\w[\w.-]*)(?:[ \t]+=(?![=>~])[ \t]*|=[ \t]+(?![\w.-]+=\\*["']?[^=\s"'&,;}\]\\]))/g,
]

// The rules below cover what VALUE leaves visible: the contents of [ ] and { }, and the lines
// indented below a name. They are found in the text as it was before masking by name and laid over
// what VALUE covers, so nothing that VALUE hides becomes visible.

// A range of the text before masking by name. added marks the ranges found by the rules below.
interface Span {
  start: number
  end: number
  added?: boolean
}

// A secret-looking name. at is where its match starts, and colon is -1 unless : follows the name.
// A name that is not strong cannot be told apart from a word in a sentence.
interface Named {
  at: number
  name: number
  value: number
  colon: number
  strong: boolean
}

// Whether the sorted ranges, which do not overlap, contain the position.
function covers(spans: readonly Span[], at: number): boolean {
  let low = 0
  let high = spans.length
  while (low < high) {
    const middle = (low + high) >> 1
    if (spans[middle].end <= at) low = middle + 1
    else high = middle
  }
  return low < spans.length && spans[low].start <= at
}

// Sorts and joins overlapping ranges. Ranges that only touch are joined if either is added.
function joined(spans: Span[]): Span[] {
  const result: Span[] = []
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const last = result[result.length - 1]
    if (
      last &&
      (span.start < last.end ||
        (span.start === last.end && (span.added || last.added)))
    ) {
      last.end = Math.max(last.end, span.end)
      last.added ||= span.added
    } else result.push({ ...span })
  }
  return result
}

// Turns ranges of the masked text, in order, into ranges of the text before masking. hidden is the
// ranges already masked in it.
function unmasked(hidden: readonly Span[], found: readonly Span[]): Span[] {
  let next = 0
  // How much longer the text before masking is, up to the position being converted.
  let longer = 0
  const convert = (at: number, side: "start" | "end") => {
    for (; next < hidden.length; next++) {
      const span = hidden[next]
      const start = span.start - longer
      if (at < start + HIDDEN_VALUE.length)
        return at > start ? span[side] : at + longer
      longer += span.end - span.start - HIDDEN_VALUE.length
    }
    return at + longer
  }
  return found.map(({ start, end }) => ({
    start: convert(start, "start"),
    end: convert(end, "end"),
  }))
}

// The position of the bracket that closes the one at from, or the end of the text. Brackets inside
// quotes are not counted. A quote ends at a matching quote or at the end of the line.
function closing(text: string, from: number): number {
  const open = text[from]
  const close = open === "[" ? "]" : "}"
  let depth = 0
  let slashes = 0
  let quote = ""
  let level = 0
  for (let at = from; at < text.length; at++) {
    const char = text[at]
    if (char === "\\") {
      slashes += 1
      continue
    }
    if (quote) {
      if (
        char === "\n" ||
        (char === quote &&
          (level === 0 ? slashes % 2 === 0 : slashes === level))
      )
        quote = ""
    } else if (
      char === '"' ||
      // An apostrophe in a word (can't) does not open a quote.
      (char === "'" && /[\s[{(,:=]/.test(text[at - 1] ?? ""))
    ) {
      quote = char
      level = slashes
    } else if (char === open) depth += 1
    else if (char === close && --depth === 0) return at
    slashes = 0
  }
  return text.length
}

// Each line of a log starts with the time, which is not part of the indentation.
const TIME =
  /\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)(?: |(?=\r?\n|\r?$))/y
const INDENT = /[ \t]*/y
// What can come before a name that starts its line.
const LEAD = /(?:[ \t"'\\]|-(?=[ \t]))*/y
// After the :, nothing, a comment, or the mark of a YAML block. The comment itself is not read,
// because reading it for every name would take time quadratic in the length.
const OPENS_BLOCK = /[ \t]*(?=(?:[|>][+\-\d]*[ \t]*)?(?:#|\r?\n|\r?$))/y
const ITEM = /-(?=[ \t\r\n]|$)/y
const FRAME = /at [^\n]*?(?:\(|:\d)/y
// The same after VALUE took its "at" as the value of a quoted name.
const MASKED_FRAME = /<hidden> [^\n]*?(?:\(|:\d)/y
const NEXT_VALUE = /["'\\[{]|<hidden>/y

const matchEnd = (pattern: RegExp, text: string, at: number) => {
  pattern.lastIndex = at
  return pattern.test(text) ? pattern.lastIndex : -1
}

interface Line {
  start: number
  end: number
  // After the time, and after the indentation.
  content: number
  first: number
}

function lineAt(text: string, start: number): Line {
  const newline = text.indexOf("\n", start)
  const content = Math.max(start, matchEnd(TIME, text, start))
  return {
    start,
    end: newline < 0 ? text.length : newline,
    content,
    first: matchEnd(INDENT, text, content),
  }
}

// The next line that is not blank.
function lineAfter(text: string, line: Line): Line | null {
  for (let end = line.end; end < text.length; ) {
    const next = lineAt(text, end + 1)
    if (next.first < next.end && text[next.first] !== "\r") return next
    end = next.end
  }
  return null
}

// The ranges to mask in addition to VALUE. hidden is what VALUE covers, and quoted is the part of it
// covered as quoted values, inside which names are not looked at.
function blocks(
  text: string,
  names: Named[],
  hidden: readonly Span[],
  quoted: readonly Span[],
): Span[] {
  const found: Span[] = []
  // Names inside a range already found are skipped, so that no part is read again and again.
  const closedUntil = { "[": 0, "{": 0 }
  let indentedUntil = 0
  let line: Line | undefined
  let lead = 0
  let lost = false
  let after: Line | null | undefined
  for (const { at, name, value, colon, strong } of names.sort(
    (a, b) => a.at - b.at,
  )) {
    if (covers(quoted, name)) continue
    if (!line || at > line.end) {
      line = lineAt(text, text.lastIndexOf("\n", at - 1) + 1)
      lead = matchEnd(LEAD, text, line.content)
      // The time or "- " was taken as the value of the line above. Once masked it no longer reads
      // as one, so it is not treated as one here either.
      lost =
        (line.content > line.start && covers(hidden, line.start)) ||
        (text[line.first] === "-" && covers(hidden, line.first))
      after = undefined
    }
    const starts = !lost && at <= lead
    const open = text[value]
    // Where the bracket found for this name closes.
    let closes = -1
    if ((open === "[" || open === "{") && value >= closedUntil[open]) {
      let before = at - 1
      while (before >= 0 && ` \t"'\\`.includes(text[before])) before -= 1
      if (
        strong ||
        starts ||
        text[value - 1] === ":" ||
        "{[,".includes(text[before] || " ")
      ) {
        closes = closing(text, value)
        found.push({ start: value, end: closes, added: true })
        closedUntil[open] = closes
      }
    }
    if (colon < indentedUntil || colon > line.end || !(strong || starts))
      continue
    const start = matchEnd(OPENS_BLOCK, text, colon + 1)
    if (start < 0) continue
    const written = !/^(?:\r?\n|\r?$)/.test(text.slice(start, start + 2))
    const marked = text[start] === "|" || text[start] === ">"
    const column = lost
      ? 0
      : starts
        ? at - line.content
        : line.first - line.content
    if (after === undefined) after = lineAfter(text, line)
    const below = (next: Line) => {
      const width = next.first - next.content
      // A list can be written at the same column as its name.
      return (
        width > column ||
        (!marked && width === column && matchEnd(ITEM, text, next.first) >= 0)
      )
    }
    if (!after || !below(after)) continue
    // A stack trace after "SomeTokenException:" is not a value.
    if (!written && matchEnd(FRAME, text, after.first) >= 0) continue
    // "password": with the value on the next line is left to VALUE if that value is all there is: a
    // comma or a closing bracket follows it, or nothing more is indented below the name. Otherwise
    // it is a nested name ("stripe": …) or the first line of the value. VALUE would take the time as
    // the value if the line starts with it.
    let covered = -1
    if (
      !written &&
      after.content === after.start &&
      `"'`.includes(text[at]) &&
      matchEnd(NEXT_VALUE, text, after.first) >= 0
    ) {
      if (matchEnd(MASKED_FRAME, text, after.first) >= 0) continue
      const bracket = "[{".includes(text[after.first])
      // A bracket inside a range already found is masked with it.
      if (bracket && closes < 0) continue
      const valueEnd = bracket ? closes + 1 : matchEnd(VALUE, text, after.first)
      covered = matchEnd(INDENT, text, Math.max(valueEnd, after.first))
      if (covered >= text.length || ",}]".includes(text[covered])) continue
    }
    let last = after
    for (
      let next = lineAfter(text, last);
      next && below(next);
      next = lineAfter(text, next)
    )
      last = next
    const end = text[last.end - 1] === "\r" ? last.end - 1 : last.end
    if (end <= covered) continue
    found.push({ start: written ? start : after.first, end, added: true })
    indentedUntil = end
  }
  return found
}

// Finds the secret-looking names for blocks.
function secretNames(text: string): Named[] {
  const names: Named[] = []
  for (const pattern of NAMES) {
    const find = new RegExp(pattern)
    for (let found = find.exec(text); found; found = find.exec(text)) {
      const name = found.groups?.name ?? ""
      const separator = found[0].lastIndexOf(":")
      // Headers that the UI does not mask by name are looked at only for these rules.
      if (!isSecretName(name) && !(separator >= 0 && isSecretHeader(name)))
        continue
      const value = find.lastIndex
      names.push({
        at: found.index,
        name: found.index + found[0].indexOf(name),
        value,
        colon: separator < 0 ? -1 : found.index + separator,
        strong:
          isSecretName(name) &&
          (pattern !== WORDS ||
            LONG_KEY.test(text.slice(value, value + JUDGED))),
      })
    }
  }
  return names
}

// Masks secret-looking values in a string. hidden is the number masked.
export function redactText(text: string): { text: string; hidden: number } {
  let hidden = 0
  let result = text
  for (const pattern of SHAPES)
    result = result.replace(pattern, (whole, before: string, ...rest) => {
      const { tail = "" } = (rest.pop() ?? {}) as { tail?: string }
      const covered = `${before}${HIDDEN_VALUE}${tail}`
      if (whole !== covered) hidden += 1
      return covered
    })
  const base = result
  let spans: Span[] = []
  const quoted: Span[] = []
  for (const pattern of NAMES) {
    const find = new RegExp(pattern)
    const value = new RegExp(VALUE)
    let done = ""
    let from = 0
    const replaced: Span[] = []
    const inQuotes: boolean[] = []
    // Values of names that do not look secret are not skipped. A value can contain a secret-looking
    // name (msg="password=…").
    for (let found = find.exec(result); found; found = find.exec(result)) {
      if (!isSecretName(found.groups?.name ?? "")) continue
      const start = find.lastIndex
      if (
        pattern === WORDS &&
        !LONG_KEY.test(result.slice(start, start + JUDGED))
      )
        continue
      value.lastIndex = find.lastIndex
      const covered = value.exec(result)
      if (!covered) continue
      replaced.push({ start, end: value.lastIndex })
      inQuotes.push(/^\\*["']/.test(covered[0]))
      done += result.slice(from, find.lastIndex) + HIDDEN_VALUE
      from = value.lastIndex
      find.lastIndex = from
    }
    result = done + result.slice(from)
    const converted = unmasked(spans, replaced)
    quoted.push(...converted.filter((_, index) => inQuotes[index]))
    spans = joined([...spans, ...converted])
  }
  const added = blocks(base, secretNames(base), spans, joined(quoted))
  let shown = ""
  let kept = 0
  for (const { start, end } of joined([...spans, ...added])) {
    if (base.slice(start, end) !== HIDDEN_VALUE) hidden += 1
    shown += base.slice(kept, start) + HIDDEN_VALUE
    kept = end
  }
  return { text: shown + base.slice(kept), hidden }
}

// Makes a copy of a resource with secret-looking values masked. The original is not changed. env
// chooses whether directly written environment variable values are masked only for secret-looking
// names (secret) or all of them (all).
export function redactObject(
  object: unknown,
  env: "secret" | "all",
): { object: unknown; hidden: number } {
  let hidden = 0
  const hide = () => {
    hidden += 1
    return HIDDEN_VALUE
  }
  const clean = (text: string) => {
    const redacted = redactText(text)
    hidden += redacted.hidden
    return redacted.text
  }
  const variable = (entry: unknown): unknown =>
    isRecord(entry) && typeof entry.value === "string" && entry.value !== ""
      ? {
          ...entry,
          value:
            env === "all" || isSecretName(String(entry.name))
              ? hide()
              : clean(entry.value),
        }
      : walk(entry)
  const walk = (value: unknown): unknown => {
    // Values that are already masked also count toward the number masked.
    if (value === HIDDEN_VALUE) return hide()
    if (typeof value === "string") return clean(value)
    if (Array.isArray(value))
      return value.map((entry, at) => {
        // Arguments that are split, such as ["--password", "VALUE"].
        const flag = /^--?([A-Za-z][\w-]*)$/.exec(String(value[at - 1] ?? ""))
        return typeof entry === "string" &&
          !entry.startsWith("-") &&
          flag &&
          isSecretName(flag[1])
          ? hide()
          : walk(entry)
      })
    if (!isRecord(value)) return value
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [
        key,
        key === LAST_APPLIED ||
        (typeof entry === "string" && entry !== "" && isSecretName(key))
          ? hide()
          : key === "env" && Array.isArray(entry)
            ? entry.map(variable)
            : walk(entry),
      ]),
    )
  }
  // All Secret values are masked regardless of name.
  const isSecret = isRecord(object) && object.kind === "Secret"
  const redacted = walk(isSecret ? maskSecretValues(object).masked : object)
  return { object: redacted, hidden }
}
