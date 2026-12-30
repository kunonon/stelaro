import { durationSeconds, sortValue } from "@/domain/columns"
import { fieldKey } from "@/domain/field-key"
import { record } from "@/domain/json"
import { ANNOTATION_COLUMN } from "@/domain/key-columns"
import { derivedColumns } from "@/domain/last-exit"
import { isElapsedName } from "@/domain/live-cells"
import { type NamespaceScope, namespaceScope } from "@/domain/namespace-scope"
import {
  isSameKind,
  POD_KIND,
  type ResourceKind,
  type ResourceRow,
  type ResourceTable,
} from "@/domain/resource"
import {
  annotationsOf,
  isLabelKey,
  isLabelValue,
  type Label,
  labelsOf,
} from "@/domain/row-labels"

// The search box query.
//   nginx                     contained in any column (case-insensitive)
//   namespace=kube-system     field matches. namespace:kube is "contains"
//   label:app=web             label value matches. label:app has the key. Case-sensitive (same as
//   kubectl).
//   restarts>5 / age<15m      number or elapsed time comparison (>, >=, <, <=)
//   a b / a AND b             matches both
//   a OR b                    matches either
//   NOT a / -a                does not match
//   ( … )                     grouping. "a b" is one word containing a space
// Fields are kind, namespace (ns), name, label, deleting (whether being deleted; true or false) and
// table column names (status, ready and so on). -o wide columns (node, ip and so on) are searched
// only when named as fields. Words without a field search only the standard columns.
// A leading kind=x applies to the whole following condition (kind=Pod a OR b is read as kind=Pod (a
// OR b)).
// x:y of an unknown field is searched as a string, not a field specification (so nginx:1.27 and
// 10.0.0.1:53 can be searched).
// Log search shares only the way of combining, and reads words differently ("log" in QueryFields
// below).
export type Query =
  // Filters nothing.
  | { type: "all" }
  | { type: "text"; text: string }
  | { type: "field"; field: string; exact: boolean; value: string }
  // If value is null, rows that have the key. Keys and values are compared case-sensitively as
  // written.
  | { type: "label"; key: string; value: string | null }
  // Numeric or duration (seconds) comparison.
  | {
      type: "compare"
      field: string
      op: Comparison
      amount: number
      unit: "number" | "duration"
    }
  | { type: "not"; operand: Query }
  | { type: "and" | "or"; operands: Query[] }

type Comparison = ">" | ">=" | "<" | "<="

const ALL: Query = { type: "all" }

// Column names read as fields (columns of the table being searched). "log" is the log word reading
// that reads no fields (readLogWord).
export type QueryFields = readonly string[] | "log"

const BUILTIN_FIELDS = ["kind", "namespace", "name", "label", "deleting"]

// start and end are positions in the original string. The NOT of -a is the single character -.
type Token =
  | {
      type: "open" | "close" | "and" | "or" | "not"
      start: number
      end: number
    }
  // kind is the x of a word of the form kind=x (lower case; empty string if no value). null for
  // other words. word is the word as written (quotes removed, and the - of -a removed). bare says
  // whether it was written without quotes or -. unknownField is the x of a word searched as a
  // string because x in x=y is not a field. null otherwise. unreadable says whether it is a
  // comparison whose right side cannot be read as a number or elapsed time (restarts>abc). word,
  // bare, unknownField and unreadable are used by queryHints.
  | {
      type: "term"
      term: Query
      start: number
      end: number
      kind: string | null
      word: string
      bare: boolean
      unknownField: string | null
      // Whether it is an x:y, x=y or x>y word read as a string because x is not a field. If an x
      // column is found, the reading changes.
      open: boolean
      unreadable: boolean
    }

type TermToken = Extract<Token, { type: "term" }>

// Whether the name is read as a field: fixed fields and table column names.
const isField = (name: string, columns: readonly string[]) => {
  const field = fieldKey(name)
  return (
    BUILTIN_FIELDS.includes(field) ||
    columns.some((column) => fieldKey(column) === field)
  )
}

// The separator between field and value. >= and <= are two characters.
const separatorAt = (word: string, split: number) =>
  /^[<>]=/.test(word.slice(split)) ? word.slice(split, split + 2) : word[split]

const isComparison = (separator: string): separator is Comparison =>
  /^[<>]/.test(separator)

// The number or duration written on the right of a comparison (5, 1.5, 15m, 3d8h). null if it reads
// as neither.
function amountOf(
  text: string,
): Pick<Extract<Query, { type: "compare" }>, "amount" | "unit"> | null {
  if (/^\d+(?:\.\d+)?$/.test(text))
    return { amount: Number(text), unit: "number" }
  const seconds = durationSeconds(text.toLowerCase())
  return seconds === null ? null : { amount: seconds, unit: "duration" }
}

// A comparison such as restarts>5. ALL if no value is written yet, null if unreadable. A comparison
// writing a number without a unit for an elapsed time column (age<15) is also unreadable, since
// minutes or days is undecided.
function comparison(
  field: string,
  op: Comparison,
  written: string,
): Query | null {
  if (written === "") return ALL
  const amount = amountOf(written)
  if (!amount || (amount.unit === "number" && isElapsedName(field))) return null
  return { type: "compare", field, op, ...amount }
}

// What follows label: (app or app=web). ALL for an unfinished label: and for label:app= without
// quotes. A label with an empty value is written label:app="".
function labelTerm(written: string, quoted: boolean): Query {
  const at = written.indexOf("=")
  const key = at < 0 ? written : written.slice(0, at)
  const value = at < 0 ? null : written.slice(at + 1)
  return written === "" || (value === "" && !quoted)
    ? ALL
    : { type: "label", key, value }
}

// Whether it is a valid label form. Invalid forms match no row.
const isLabelTerm = ({ key, value }: { key: string; value: string | null }) =>
  isLabelKey(key) && (value === null || isLabelValue(value))

// Turns one word into a string or field specification.
function termOf(
  { word, split, quoted }: Omit<Word, "end">,
  columns: readonly string[],
): { term: Query; unreadable: boolean } {
  const read = (term: Query) => ({ term, unreadable: false })
  // annotation:<key> and annotation:<key>=value are read as fields only while that annotation
  // column is shown (columns has the column name). Annotations cannot be filtered by the API
  // server, so unlike label: they are not sent.
  if (word.startsWith(ANNOTATION_COLUMN)) {
    const written = word.slice(ANNOTATION_COLUMN.length)
    const at = written.indexOf("=")
    const field = ANNOTATION_COLUMN + (at < 0 ? written : written.slice(0, at))
    const value = at < 0 ? "" : written.slice(at + 1)
    if (columns.includes(field))
      return read(
        at >= 0 && value === "" && !quoted
          ? ALL
          : {
              type: "field",
              field,
              exact: at >= 0,
              value: value.toLowerCase(),
            },
      )
  }
  if (split > 0) {
    const field = fieldKey(word.slice(0, split))
    if (isField(field, columns)) {
      const separator = separatorAt(word, split)
      const value = word.slice(split + separator.length)
      if (isComparison(separator)) {
        const term = comparison(field, separator, value)
        // An unreadable comparison is read as absent so the list is not emptied while typing.
        return { term: term ?? ALL, unreadable: term === null }
      }
      if (field === "label") return read(labelTerm(value, quoted))
      // While no value is written yet (typed up to ns:), do not filter.
      return read(
        value === ""
          ? ALL
          : {
              type: "field",
              field,
              exact: separator === "=",
              value: value.toLowerCase(),
            },
      )
    }
  }
  return read(word === "" ? ALL : { type: "text", text: word.toLowerCase() })
}

// The x when x=y is searched as a string because x is not a field. null otherwise. x:y is excluded
// because it is how to search as a string, like nginx:1.27. x>y counts as an intended comparison
// only when y is a number or elapsed time.
function unknownFieldOf(
  { word, split }: Pick<Word, "word" | "split">,
  columns: readonly string[],
): string | null {
  if (split <= 0 || isField(word.slice(0, split), columns)) return null
  const separator = separatorAt(word, split)
  const meant =
    separator === "=" ||
    (isComparison(separator) &&
      amountOf(word.slice(split + separator.length)) !== null)
  return meant ? word.slice(0, split) : null
}

// Lower-cases. Only İ (U+0130) is treated as i, because toLowerCase changes its length (to two
// characters). If the length is unchanged, positions found in the lower-cased string can be used as
// positions in the original.
export function foldCase(text: string): string {
  return text.replace(/\u0130/g, "i").toLowerCase()
}

// One word read. end is the position after the word, quoted says whether quotes were used, and
// split is the position of the first separator (:, =, >, <) outside quotes (-1 if none).
interface Word {
  word: string
  end: number
  quoted: boolean
  split: number
}

// Reads the word starting at at. Inside quotes, spaces and parentheses are part of the word. An
// unclosed quote takes everything to the end as its contents.
function readWord(text: string, start: number): Word {
  let at = start
  let word = ""
  let quoted = false
  let split = -1
  while (at < text.length && !/[\s()]/.test(text[at])) {
    if (text[at] === '"') {
      const end = text.indexOf('"', at + 1)
      word += text.slice(at + 1, end < 0 ? text.length : end)
      at = end < 0 ? text.length : end + 1
      quoted = true
    } else {
      if (split < 0 && /[:=<>]/.test(text[at])) {
        split = word.length
      }
      word += text[at]
      at += 1
    }
  }
  return { word, end: at, quoted, split }
}

// One pair of quotes. Tried in order.
//   "…"    \" inside is not treated as a closing quote (quotes inside a JSON value)
//   \"…\"  quotes of JSON put into a string. \" pairs with \"
//   "…\"   when the readings above do not close, a \" at the end of the word is treated as closing
//   a value that ends with \ (path="C:\tmp\")
const LOG_QUOTED =
  /"(?:[^"\\]|\\.)*"|\\"(?:[^"\\]|\\[^"])*\\"|"[^"]*\\"(?=[\s()]|$)/
// \\ and unmatched \" outside quotes. Both characters are read as characters and do not open a
// quote.
const LOG_ESCAPED = /\\["\\]/
// The "colon and space" right after a closing quote. Does not apply if a connective, parenthesis or
// end follows.
const LOG_COLON_GAP = /^:\s+(?!(?:AND|OR|NOT)(?:[\s()]|$))(?=[^\s()])/

// Reads one log word. So text copied from logs can be searched without rewriting, quotes stay in
// the word as characters ("level":"error", msg="a b", \"level\":\"error\"). They are removed only
// when one pair wraps the whole word (excluding a leading -). When a space follows a colon after a
// closing quote, as in "level": "info", the space is included in the word. Otherwise -"level":
// "info" would become the opposite condition: does not contain "level": and contains info.
function readLogWord(text: string, start: number): Word {
  const head = text[start] === "-" ? start + 1 : start
  let at = head
  let quoted = false
  // The contents of a quote starting at the head of a word, and where it closes.
  let whole: { inner: string; end: number } | null = null
  while (at < text.length && !/[\s()]/.test(text[at])) {
    const rest = text.slice(at)
    const match = LOG_QUOTED.exec(rest)
    const closed = match?.index === 0
    if (text[at] !== '"' && !closed) {
      at += LOG_ESCAPED.exec(rest)?.index === 0 ? 2 : 1
      continue
    }
    quoted = true
    const end = closed ? at + match[0].length : text.length
    if (at === head && text[at] === '"') {
      // If unclosed, remove only the leading quote (so results do not drop to zero while typing).
      whole = { inner: text.slice(at + 1, closed ? end - 1 : end), end }
    }
    at = end
    if (closed) at += LOG_COLON_GAP.exec(text.slice(at))?.[0].length ?? 0
  }
  const body = whole?.end === at ? whole.inner : text.slice(head, at)
  return { word: text.slice(start, head) + body, end: at, quoted, split: -1 }
}

function tokenize(text: string, columns: QueryFields): Token[] {
  const log = columns === "log"
  const fields = log ? [] : columns
  const read = log ? readLogWord : readWord
  const toTerm = (word: Omit<Word, "end">) => {
    const read =
      log && word.word !== ""
        ? {
            term: { type: "text" as const, text: foldCase(word.word) },
            unreadable: false,
          }
        : termOf(word, fields)
    return {
      ...read,
      word: word.word,
      unknownField: unknownFieldOf(word, fields),
      open: word.split > 0 && read.term.type === "text",
    }
  }
  const tokens: Token[] = []
  let at = 0
  while (at < text.length) {
    const char = text[at]
    if (/\s/.test(char)) {
      at += 1
    } else if (char === "(" || char === ")") {
      tokens.push({
        type: char === "(" ? "open" : "close",
        start: at,
        end: at + 1,
      })
      at += 1
    } else {
      const start = at
      const { word, end, quoted, split } = read(text, start)
      at = end
      if (!quoted && (word === "AND" || word === "OR" || word === "NOT")) {
        tokens.push({
          type: word === "AND" ? "and" : word === "OR" ? "or" : "not",
          start,
          end: at,
        })
      } else if (text[start] === "-") {
        // -a and -"a b" are NOT. - inside quotes is a character ("-a" searches for -a). A lone -
        // means the rest is not typed yet, so do nothing.
        if (word.length > 1) {
          tokens.push({ type: "not", start, end: start + 1 })
          tokens.push({
            type: "term",
            ...toTerm({ word: word.slice(1), split: split - 1, quoted }),
            start: start + 1,
            end: at,
            kind: null,
            bare: false,
          })
        }
      } else {
        tokens.push({
          type: "term",
          ...toTerm({ word, split, quoted }),
          start,
          end: at,
          kind:
            split === 4 && /^kind=/i.test(word)
              ? word.slice(5).toLowerCase()
              : null,
          bare: !quoted,
        })
      }
    }
  }
  return tokens
}

// Discards terms that filter nothing (empty terms being typed). If one remains, returns it as is.
function combine(type: "and" | "or", operands: Query[]): Query {
  const kept = operands.filter((operand) => operand.type !== "all")
  if (kept.length === 0) return ALL
  return kept.length === 1 ? kept[0] : { type, operands: kept }
}

// Reads a query. Never errors. Half-typed forms (a trailing AND, unclosed parentheses, fields
// without values) are read as if that part were absent, so the list does not empty on each
// keystroke. columns are the column names treated as fields (columns of the table being searched).
// Log search passes "log".
export function parseQuery(text: string, columns: QueryFields = []): Query {
  const tokens = tokenize(text, columns)
  let at = 0
  const peek = () => tokens[at]?.type

  // Precedence is NOT, then AND, then OR.
  const parseOr = (): Query => {
    const operands = [parseAnd()]
    while (peek() === "or") {
      at += 1
      operands.push(parseAnd())
    }
    return combine("or", operands)
  }
  const parseAnd = (): Query => {
    const operands: Query[] = []
    for (;;) {
      while (peek() === "and") at += 1
      const next = peek()
      if (next === undefined || next === "or" || next === "close") break
      operands.push(parseNot())
    }
    return combine("and", operands)
  }
  const parseNot = (): Query => {
    if (peek() !== "not") return parsePrimary()
    at += 1
    const next = peek()
    if (next === undefined || next === "or" || next === "close") return ALL
    const operand = next === "and" ? ALL : parseNot()
    return operand.type === "all" ? ALL : { type: "not", operand }
  }
  const parsePrimary = (): Query => {
    const token = tokens[at]
    at += 1
    if (token.type === "term") return token.term
    // An opening parenthesis. Without a closing one, read as closed at the end.
    const inner = parseOr()
    if (peek() === "close") at += 1
    return inner
  }

  // A leading kind=x applies to the whole following condition, so that writing a OR b after the
  // kind=Pod that is in the search box by default does not go searching other kinds.
  const [first, second] = tokens
  const scope =
    first?.type === "term" && first.kind !== null && second?.type !== "or"
      ? first
      : null
  if (scope) at = 1

  const parts = [parseOr()]
  while (at < tokens.length) {
    // A closing parenthesis without a matching opening one is skipped.
    if (peek() === "close") at += 1
    else parts.push(parseOr())
  }
  const rest = combine("and", parts)
  if (!scope) return rest
  return combine("and", [
    scope.term,
    ...(rest.type === "and" ? rest.operands : [rest]),
  ])
}

// Writing that may not be read as written. The UI adds the hint text.
export type QueryHint =
  // x in x=y is not a field, so x=y is searched as a string. word is the word as written.
  | { type: "unknown-field"; field: string; word: string }
  // and, or, not that are not upper case are searched as strings, not connectives.
  | { type: "lowercase-operator"; word: string }
  // The quote is unclosed, so everything to the end is searched as one word.
  | { type: "unclosed-quote" }
  // A comparison whose right side cannot be read as a number or elapsed time, so it is read as
  // absent.
  | { type: "unreadable-comparison"; word: string }
  // The annotation column is not shown, so annotation:<key> is searched as a string.
  | { type: "hidden-annotation"; key: string }
  // A completed key or value is not in label form. label is the text written after label:.
  | { type: "invalid-label"; label: string }

// The key of annotation:<key> or annotation:<key>=value. null for other words and while the key is
// not written yet.
function annotationKeyOf(word: string): string | null {
  if (!word.startsWith(ANNOTATION_COLUMN)) return null
  return word.slice(ANNOTATION_COLUMN.length).split("=")[0] || null
}

// The annotation keys written in the query and read as fields.
export const queryAnnotations = (
  text: string,
  columns: readonly string[],
): string[] => [
  ...new Set(
    tokenize(text, columns).flatMap((token) => {
      const key =
        token.type === "term" && token.term.type === "field"
          ? annotationKeyOf(token.word)
          : null
      return key === null ? [] : [key]
    }),
  ),
]

// Whether rows that matched can drop out as known columns grow. NOT status:Running picks rows
// without the string until the status column is found; once found, rows of kinds without Status
// drop out.
export function losesRowsWithMoreColumns(
  text: string,
  columns: readonly string[],
): boolean {
  const tokens = tokenize(text, columns)
  return (
    tokens.some(({ type }) => type === "not") &&
    tokens.some((token) => token.type === "term" && token.open)
  )
}

// Returns, in written order, writing in the query that may not be read as written. Does not stop
// filtering. columns is the same as passed to parseQuery. Unclosed parentheses and unmatched
// closing ones are harmless, so they are not returned.
export function queryHints(
  text: string,
  columns: QueryFields = [],
): QueryHint[] {
  const tokens = tokenize(text, columns)
  const hints: QueryHint[] = []
  for (const [at, token] of tokens.entries()) {
    if (token.type !== "term") continue
    if (token.unknownField !== null) {
      hints.push({
        type: "unknown-field",
        field: token.unknownField,
        word: token.word,
      })
      continue
    }
    const key = annotationKeyOf(token.word)
    if (key !== null && token.term.type === "text") {
      // Not shown while the key of a displayed column is being typed.
      if (
        columns !== "log" &&
        !columns.some((name) => name.startsWith(ANNOTATION_COLUMN + key))
      )
        hints.push({ type: "hidden-annotation", key })
      continue
    }
    if (token.unreadable) {
      hints.push({ type: "unreadable-comparison", word: token.word })
      continue
    }
    // Not shown for label:example.com/ while it is being typed.
    if (token.term.type === "label" && token.end < text.length) {
      if (!isLabelTerm(token.term))
        hints.push({
          type: "invalid-label",
          label: token.word.slice(token.word.search(/[:=]/) + 1),
        })
      continue
    }
    const lower = token.bare ? token.word.toLowerCase() : null
    if (lower !== "and" && lower !== "or" && lower !== "not") continue
    // Only where it can be read as meant to be a connective: a word or parenthesized group follows,
    // and for and / or also precedes.
    const before = tokens[at - 1]?.type
    const after = tokens[at + 1]?.type
    if (
      (lower === "not" || before === "term" || before === "close") &&
      (after === "term" || after === "open" || after === "not")
    ) {
      hints.push({ type: "lowercase-operator", word: token.word })
    }
  }
  // Quotes pair open and close in order (the same reading as tokenize). If the count is odd, the
  // last quote is unclosed. For logs, as in readLogWord, a quote is unclosed if one remains after
  // removing closed pairs and \" read as characters from the front.
  const unclosed =
    columns === "log"
      ? text
          .replace(
            new RegExp(`${LOG_QUOTED.source}|${LOG_ESCAPED.source}`, "g"),
            "",
          )
          .includes('"')
      : (text.match(/"/g)?.length ?? 0) % 2 === 1
  if (unclosed) {
    hints.push({ type: "unclosed-quote" })
  }
  return hints
}

// The term that decides the kind: a kind=x term applying to the whole query. The value may be
// half-typed. It is at the start, or outside parentheses without OR or NOT applied.
function scopeToken(tokens: Token[]): TermToken | null {
  const isScope = (token: Token | undefined): token is TermToken =>
    token?.type === "term" && token.kind !== null
  const [first, second] = tokens
  if (isScope(first)) return second?.type === "or" ? null : first
  let depth = 0
  let found: TermToken | null = null
  for (const [at, token] of tokens.entries()) {
    if (token.type === "open") depth += 1
    else if (token.type === "close") depth = Math.max(0, depth - 1)
    else if (depth > 0) continue
    else if (token.type === "or") return null
    else if (!found && isScope(token) && tokens[at - 1]?.type !== "not") {
      found = token
    }
  }
  return found
}

// If the query is restricted to one kind, the value of its kind= (lower case). If the value is
// being typed, the text so far. null if not restricted (search all kinds).
export function scopedKind(text: string): string | null {
  return scopeToken(tokenize(text, []))?.kind ?? null
}

// If the query is restricted to one kind, the position of its kind= term.
export function scopedKindRange(
  text: string,
): { start: number; end: number } | null {
  const scope = scopeToken(tokenize(text, []))
  return scope && { start: scope.start, end: scope.end }
}

// Positions of terms joined by AND outside parentheses. A term is a word or parenthesized group
// with any preceding NOT or -. null if there is an OR outside parentheses (the whole is one OR and
// cannot be split into terms).
function andItems(
  text: string,
  tokens: Token[],
): { start: number; end: number }[] | null {
  const items: { start: number; end: number }[] = []
  let depth = 0
  let start: number | null = null
  for (const token of tokens) {
    if (depth > 0) {
      if (token.type === "open") depth += 1
      else if (token.type === "close") depth -= 1
      if (depth === 0 && start !== null) {
        items.push({ start, end: token.end })
        start = null
      }
      continue
    }
    if (token.type === "or") return null
    // An explicit AND is a separator. Closing parentheses without matching opening ones are skipped
    // (same as parseQuery).
    if (token.type === "and" || token.type === "close") continue
    start ??= token.start
    if (token.type === "open") depth = 1
    else if (token.type === "term") {
      items.push({ start, end: token.end })
      start = null
    }
  }
  // An unclosed parenthesis and a trailing half-typed NOT make a term to the end.
  if (start !== null) items.push({ start, end: text.length })
  return items
}

// Rewrites the term deciding the kind to another kind. Removes it if kind is null. If there is no
// deciding term, adds one at the start. Terms touching the kind in other forms (-kind=Pod,
// kind:pod, (kind=a OR kind=b) and so on) disagree with the chosen kind, so they are discarded;
// terms not touching it are kept as written. If the whole is one OR (kind=a OR kind=b and so on)
// touching the kind, it cannot be split, so keep only the chosen kind.
export function withKind(text: string, kind: string | null): string {
  const scope = scopeToken(tokenize(text, []))
  const term = kind === null ? "" : formatTerm("kind", kind)
  if (scope) {
    const replaced = text.slice(0, scope.start) + term + text.slice(scope.end)
    if (kind !== null) return replaced.trim() === term ? `${term} ` : replaced
    // Leaves no connectives or spaces where the term was removed. Only the cut boundaries are
    // tidied, so nothing inside quotes is rewritten.
    const before = text.slice(0, scope.start).trim()
    const tail = text.slice(scope.end)
    let after = tail.trimStart()
    if (/(^|[\s()])AND$/.test(before) && /^AND([\s()]|$)/.test(after))
      after = after.slice(3).trimStart()
    let rest =
      before === "" || after === "" ? before + after : `${before} ${after}`
    // Keep trailing space. The user may be about to type more.
    if (after === "" && rest !== "" && /\s$/.test(tail)) rest += " "
    // Also drop a half-typed AND left at an end. An AND inside quotes is a word, so distinguish by
    // token.
    const tokens = tokenize(rest, [])
    if (tokens[0]?.type === "and") rest = rest.replace(/^\s*AND\s*/, "")
    if (tokens[tokens.length - 1]?.type === "and")
      rest = rest.replace(/\s*AND\s*$/, "")
    return rest
  }
  if (kind === null) return text
  let rest = text.trim()
  if (namesKind(parseQuery(text))) {
    const items = andItems(text, tokenize(text, []))
    rest = (items ?? [])
      .map(({ start, end }) => text.slice(start, end))
      .filter((item) => !namesKind(parseQuery(item)))
      .join(" ")
  }
  return rest === "" ? `${term} ` : `${term} ${rest}`
}

// The kind a kind= value refers to. It can be written as kind (Pod), display name (Pods), plural
// (pods) or short name (po). A kind whose display name matches exactly is returned first. When
// another group has a same-named kind, the display name adds the group so each kind has a distinct
// name (kindsFromDiscovery), and choosing from completions or the left list writes that display
// name (writtenKind). For other names, the first match in kinds order is returned (the caller lists
// the viewed kind first to stay on it).
export function kindNamed(
  kinds: readonly ResourceKind[],
  value: string,
): ResourceKind | null {
  const name = value.toLowerCase()
  return (
    kinds.find((kind) => kind.label.toLowerCase() === name) ??
    kinds.find((kind) => kindNames(kind).includes(name)) ??
    kinds.find((kind) => qualifiedKind(kind) === name) ??
    null
  )
}

// The value written to kind= when a kind is chosen. Usually kind (Pod). When kinds has another kind
// with the same name, the order decides which of them that name refers to, and one other than the
// chosen kind may open. Then write the display name that refers only to that kind.
export function writtenKind(
  kinds: readonly ResourceKind[],
  kind: ResourceKind,
): string {
  const shared = kinds.some(
    (other) =>
      other.kind.toLowerCase() === kind.kind.toLowerCase() &&
      !isSameKind(other, kind),
  )
  return shared ? kind.label : kind.kind
}

// A spelling with the group that refers only to that kind (clusters.cluster.x-k8s.io, as in
// kubectl). The display name does not include the group unless the cluster has a same-named kind,
// so in another cluster it can match a different kind.
export const qualifiedKind = ({ plural, group }: ResourceKind) =>
  `${plural}.${group}`.toLowerCase()

const kindNames = (kind: ResourceKind) =>
  [kind.kind, kind.label, kind.plural, ...(kind.shortNames ?? [])].map((name) =>
    name.toLowerCase(),
  )

// The field's value. null for fields the row lacks (namespace of kinds without namespace, columns
// in neither the table nor those the UI adds).
function fieldValues(
  field: string,
  kind: ResourceKind,
  row: ResourceRow,
  { columns, wideColumns = [] }: ResourceTable,
): string[] | null {
  if (field === "kind") return kindNames(kind)
  if (field === "namespace") {
    return row.namespace === null ? null : [row.namespace.toLowerCase()]
  }
  if (field === "name") return [row.name.toLowerCase()]
  // Whether being deleted. Cannot be decided for rows read without fields.
  if (field === "deleting") {
    if (row.object === undefined) return null
    return [String(!!record(record(row.object).metadata).deletionTimestamp)]
  }
  if (field.startsWith(ANNOTATION_COLUMN)) {
    const annotations = annotationsOf(row)
    if (annotations === null) return null
    // A row without the annotation gets an empty list so NOT can pick it (same as label:).
    const value = annotations.get(field.slice(ANNOTATION_COLUMN.length))
    return value === undefined ? [] : [value.toLowerCase()]
  }
  const index = columns.findIndex((column) => fieldKey(column) === field)
  if (index >= 0) return [(row.cells[index] ?? "").toLowerCase()]
  const wide = wideColumns.findIndex((column) => fieldKey(column) === field)
  if (wide >= 0) return [(row.wideCells?.[wide] ?? "").toLowerCase()]
  const derived = derivedColumns(kind).find(
    (column) => fieldKey(column.name) === field,
  )
  return derived
    ? derived.values(row).map((value) => value.toLowerCase())
    : null
}

// The number or seconds in a cell, to compare. null if it reads as neither (0/1 or an empty cell).
// Numbers followed by elapsed time, as in Restarts "5 (3d ago)", are also read.
function cellAmount(cell: string, unit: "number" | "duration"): number | null {
  if (unit === "number") {
    const number = /^\d+(?:\.\d+)?(?=$| \()/.exec(cell)
    return number && Number(number[0])
  }
  const seconds = sortValue(cell)
  return typeof seconds === "number" ? seconds : null
}

const COMPARE: Record<Comparison, (a: number, b: number) => boolean> = {
  ">": (a, b) => a > b,
  ">=": (a, b) => a >= b,
  "<": (a, b) => a < b,
  "<=": (a, b) => a <= b,
}

// Whether the label matches. null for rows where label presence cannot be decided and for invalid
// forms.
function matchesLabel(
  label: Extract<Query, { type: "label" }>,
  row: ResourceRow,
): boolean | null {
  const labels = isLabelTerm(label) ? labelsOf(row) : null
  if (labels === null) return null
  const value = labels.get(label.key)
  return label.value === null ? value !== undefined : value === label.value
}

// Whether it matches. null means "cannot be applied to this row" (it lacks the field). NOT does not
// invert null, so NOT status:Running does not pick kinds without a Status column.
function evaluate(
  query: Query,
  kind: ResourceKind,
  row: ResourceRow,
  table: ResourceTable,
): boolean | null {
  switch (query.type) {
    case "all":
      return true
    case "text":
      // Not applied to columns the UI adds. All-kinds search results lack those columns, so why
      // they matched would be unclear.
      return row.cells.some((cell) => cell.toLowerCase().includes(query.text))
    case "field": {
      // A partial match (kind:apps) does not apply to group names.
      if (
        query.field === "kind" &&
        query.exact &&
        query.value === qualifiedKind(kind)
      )
        return true
      const values = fieldValues(query.field, kind, row, table)
      if (values === null) return null
      return values.some((value) =>
        query.exact ? value === query.value : value.includes(query.value),
      )
    }
    case "label":
      return matchesLabel(query, row)
    case "compare": {
      const amounts = (fieldValues(query.field, kind, row, table) ?? [])
        .map((value) => cellAmount(value, query.unit))
        .filter((amount) => amount !== null)
      return amounts.length === 0
        ? null
        : amounts.some((amount) => COMPARE[query.op](amount, query.amount))
    }
    case "not": {
      const inner = evaluate(query.operand, kind, row, table)
      return inner === null ? null : !inner
    }
    case "and": {
      let result: boolean | null = true
      for (const operand of query.operands) {
        const value = evaluate(operand, kind, row, table)
        if (value === false) return false
        if (value === null) result = null
      }
      return result
    }
    case "or": {
      let result: boolean | null = false
      for (const operand of query.operands) {
        const value = evaluate(operand, kind, row, table)
        if (value === true) return true
        if (value === null) result = null
      }
      return result
    }
  }
}

// Keeps only rows matching the query. A query that filters nothing returns the given table as is.
export function filterTable(
  table: ResourceTable,
  kind: ResourceKind,
  query: Query,
): ResourceTable {
  if (query.type === "all") return table
  return {
    ...table,
    rows: table.rows.filter(
      (row) => evaluate(query, kind, row, table) === true,
    ),
  }
}

// Whether the query specifies a kind (kind) anywhere.
export function namesKind(query: Query): boolean {
  if (query.type === "field") return query.field === "kind"
  if (query.type === "not") return namesKind(query.operand)
  if (query.type === "and" || query.type === "or") {
    return query.operands.some(namesKind)
  }
  return false
}

const isExactNamespace = (query: Query) =>
  query.type === "field" && query.field === "namespace" && query.exact

// Whether it consists only of namespace=x (including joined ones such as namespace=a OR
// namespace=b).
const isNamespaceOnly = (query: Query): boolean =>
  isExactNamespace(query) ||
  ((query.type === "and" || query.type === "or") &&
    query.operands.every(isNamespaceOnly))

// Whether there is a namespace=x term anywhere. It does not necessarily restrict the range
// (namespace=x OR web and so on).
export const mentionsNamespace = (query: Query): boolean =>
  isExactNamespace(query) ||
  (query.type === "not" && mentionsNamespace(query.operand)) ||
  ((query.type === "and" || query.type === "or") &&
    query.operands.some(mentionsNamespace))

// The range if the whole query is restricted to some namespaces; null if not. namespace=x is that
// one. OR combines only when every operand restricts. AND is the overlap. NOT does not count as
// restricting. Non-overlapping namespace=a namespace=b match no rows. An empty range means
// "everything", so it is not returned; the one written first is used.
export function exactNamespaces(query: Query): NamespaceScope | null {
  if (query.type === "field")
    return isExactNamespace(query) ? [query.value] : null
  if (query.type !== "and" && query.type !== "or") return null
  const parts = query.operands.map(exactNamespaces)
  const limits = parts.filter((part) => part !== null)
  if (query.type === "or")
    return limits.length === parts.length ? namespaceScope(limits.flat()) : null
  if (limits.length === 0) return null
  const shared = limits[0].filter((name) =>
    limits.every((names) => names.includes(name)),
  )
  return shared.length > 0 ? namespaceScope(shared) : limits[0]
}

// The query with namespace-only terms removed at the positions exactNamespaces looks at (the query
// itself, directly under AND). Used for lists of kinds without namespaces (Node and so on). Like
// kubectl get nodes -n x, namespace is not applied to those kinds.
export function withoutExactNamespace(query: Query): Query {
  if (isNamespaceOnly(query)) return ALL
  if (query.type !== "and") return query
  const operands = query.operands.filter((part) => !isNamespaceOnly(part))
  return operands.length === 1 ? operands[0] : { ...query, operands }
}

// A single term meaning any of several namespaces.
const namespaceTerm = (names: readonly string[]) => {
  const terms = names.map((name) => formatTerm("namespace", name))
  return terms.length === 1 ? terms[0] : `(${terms.join(" OR ")})`
}

const namesOf = (text: string): readonly string[] | null => {
  const query = parseQuery(text)
  return isNamespaceOnly(query) ? exactNamespaces(query) : null
}

// Adds another namespace to the term that already decides the namespace. namespace=a becomes
// (namespace=a OR namespace=b), because joining with AND would match no rows. before is the text
// before the typing position, after the text behind it. cursor is after the space following the
// added term, so typing can continue. null when there is no term to add to, or when typing inside
// OR, NOT or parentheses where writing as is works.
export function addNamespace(
  before: string,
  after: string,
  name: string,
): { text: string; cursor: number } | null {
  const tokens = tokenize(before, [])
  const last = tokens[tokens.length - 1]?.type
  const depth = tokens.reduce(
    (sum, { type }) =>
      type === "open" ? sum + 1 : type === "close" ? Math.max(0, sum - 1) : sum,
    0,
  )
  if (last === "or" || last === "not" || last === "and" || depth > 0)
    return null
  const text =
    before === "" || /\s$/.test(before)
      ? before + after.trimStart()
      : before + after
  const write = (start: number, names: readonly string[], end: number) => {
    const head = `${text.slice(0, start)}${namespaceTerm([...new Set([...names, name])])} `
    return { text: head + text.slice(end).trimStart(), cursor: head.length }
  }
  const items = andItems(text, tokenize(text, []))
  if (items === null) {
    // There is an OR outside parentheses. If only namespaces follow the kind (kind=Pod namespace=a
    // OR namespace=b), regroup them.
    const scope = scopedKindRange(text)
    const start =
      scope && text.slice(0, scope.start).trim() === "" ? scope.end : 0
    const names = namesOf(text.slice(start))
    return names && write(start === 0 ? 0 : start + 1, names, text.length)
  }
  for (const { start, end } of items) {
    const names = namesOf(text.slice(start, end))
    if (names) return write(start, names, end)
  }
  return null
}

// Restricts the search range to one namespace. Removes other namespace=x terms and keeps other
// conditions.
export function withOnlyNamespace(written: string, name: string): string {
  const text = closeOpen(written)
  const items = andItems(text, tokenize(text, []))
  const term = `${formatTerm("namespace", name)} `
  if (items !== null) {
    const kept = items
      .map(({ start, end }) => text.slice(start, end))
      .filter((item) => namesOf(item) === null)
    return [...kept, term].join(" ")
  }
  // There is an OR outside parentheses. Wrap the remaining conditions before adding (otherwise it
  // applies only to the last term).
  const scope = scopedKindRange(text)
  const kind = scope ? `${text.slice(scope.start, scope.end)} ` : ""
  const rest = (scope ? withKind(text, null) : text).trim()
  return `${kind}${namesOf(rest) === null ? `(${rest}) ` : ""}${term}`
}

// Removes the namespace=x terms that decide the search range, keeping other conditions. If there is
// nothing removable, returns the given text as is.
export function withoutNamespaces(written: string): string {
  const text = closeOpen(written)
  const items = andItems(text, tokenize(text, []))
  if (items !== null) {
    const kept = items
      .map(({ start, end }) => text.slice(start, end))
      .filter((item) => namesOf(item) === null)
    if (kept.length === items.length) return written
    return kept.length === 0 ? "" : `${kept.join(" ")} `
  }
  // There is an OR outside parentheses. Removable only when only namespaces follow the kind
  // (kind=Pod namespace=a OR namespace=b).
  const scope = scopedKindRange(text)
  const rest = (scope ? withKind(text, null) : text).trim()
  if (namesOf(rest) === null) return written
  return scope ? `${text.slice(scope.start, scope.end)} ` : ""
}

// Closes unclosed quotes and parentheses and removes unmatched closing parentheses, so a term added
// behind is not swallowed.
export function closeOpen(text: string): string {
  const quoted = (text.match(/"/g)?.length ?? 0) % 2 === 1
  const written = quoted ? `${text}"` : text
  let closed = ""
  let from = 0
  let depth = 0
  for (const { type, start, end } of tokenize(written, [])) {
    if (type === "open") depth += 1
    else if (type === "close" && depth > 0) depth -= 1
    else if (type === "close") {
      closed += `${written.slice(from, start)} `
      from = end
    }
  }
  return closed + written.slice(from) + ")".repeat(depth)
}

// Adds one term to the search. It applies to the whole current condition by AND. Not added if the
// same term exists.
export function withTerm(written: string, term: string): string {
  const text = closeOpen(written)
  const items = andItems(text, tokenize(text, []))
  if (items !== null) {
    // Drop half-typed NOTs and fields without values.
    const kept = items
      .map(({ start, end }) => text.slice(start, end))
      .filter((item) => item !== term && parseQuery(item).type !== "all")
    return `${[...kept, term].join(" ")} `
  }
  // There is an OR outside parentheses. Wrap the remaining conditions before adding (otherwise it
  // applies only to the last term).
  const scope = scopedKindRange(text)
  const kind = scope ? `${text.slice(scope.start, scope.end)} ` : ""
  const rest = (scope ? withKind(text, null) : text).trim()
  return `${kind}(${rest}) ${term} `
}

// The leading prefix of only kind and namespace (the kind=Pod namespace=shop put in the search box
// by default) and the remaining text. Used to decide, looking only at the rest, whether an IP
// address or the like was typed.
export function splitPrefix(text: string): { prefix: string; rest: string } {
  const items = andItems(text, tokenize(text, []))
  const next = items?.find(({ start, end }) => {
    const query = parseQuery(text.slice(start, end))
    return !(
      isNamespaceOnly(query) ||
      (query.type === "field" && query.field === "kind" && query.exact)
    )
  })
  const at = items === null ? 0 : (next?.start ?? text.length)
  return { prefix: text.slice(0, at), rest: text.slice(at).trim() }
}

// Of the terms joined by AND at the outermost level, those that decide only the namespace (text as
// written).
export function namespaceItems(text: string): string[] {
  return (andItems(text, tokenize(text, [])) ?? [])
    .map(({ start, end }) => text.slice(start, end))
    .filter((item) => isNamespaceOnly(parseQuery(item)))
}

// A label:<key> being typed at the end, with no = or trailing space yet. start is the term's
// position (excluding NOT or -).
export function unfinishedLabelKey(
  text: string,
): { key: string; start: number } | null {
  const tokens = tokenize(text, [])
  const last = tokens[tokens.length - 1]
  return last?.type === "term" &&
    last.term.type === "label" &&
    last.term.value === null &&
    last.end === text.length
    ? { key: last.term.key, start: last.start }
    : null
}

// Conditions the API server filters by.
export interface ApiSelectors {
  labelSelector?: string
  fieldSelector?: string
}

const NODE_NAME = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/

// The conditions of the search that the API server can filter when reading the list. null if none.
// Of the terms applying to the whole (directly under AND, without NOT or parentheses), only labels
// and Pod node=x. Only completed terms (followed by a space or another word) are taken. Sending a
// label:app=w being typed would return nothing and clear completions.
export function apiSelectors(
  text: string,
  kind: ResourceKind,
): ApiSelectors | null {
  const tokens = tokenize(text, ["node"])
  const terms = (andItems(text, tokens) ?? []).flatMap((item) => {
    const token = tokens.find(({ start }) => start === item.start)
    return token?.type === "term" && token.end < text.length ? [token.term] : []
  })
  const labels = terms.flatMap((term) =>
    term.type !== "label" || !isLabelTerm(term)
      ? []
      : [term.value === null ? term.key : `${term.key}=${term.value}`],
  )
  const nodes = terms.flatMap((term) =>
    isSameKind(kind, POD_KIND) &&
    term.type === "field" &&
    term.field === "node" &&
    term.exact &&
    NODE_NAME.test(term.value)
      ? [fieldSelector("spec.nodeName", term.value)]
      : [],
  )
  if (labels.length === 0 && nodes.length === 0) return null
  const joined = (selectors: string[]) =>
    selectors.length > 0 ? [...new Set(selectors)].join(",") : undefined
  return { labelSelector: joined(labels), fieldSelector: joined(nodes) }
}

// Adds to the displayed columns shown the hidden ones, among the selectable available, that the
// search names. Shown only during the search so the reason for a match is visible. Placed after
// Name (at the end if no Name) so it is visible even in a wide table. namespace and name are not
// added since they are written in the search box.
export function withNamedColumns(
  query: Query,
  available: readonly string[],
  shown: readonly string[],
): string[] {
  const fields = new Set<string>()
  const collect = (part: Query) => {
    if (part.type === "field" || part.type === "compare") fields.add(part.field)
    else if (part.type === "not") collect(part.operand)
    else if (part.type === "and" || part.type === "or")
      part.operands.forEach(collect)
  }
  collect(query)
  const named = available.filter(
    (column) =>
      !shown.includes(column) &&
      !BUILTIN_FIELDS.includes(fieldKey(column)) &&
      fields.has(fieldKey(column)),
  )
  const at = shown.indexOf("Name") + 1 || shown.length
  return [...shown.slice(0, at), ...named, ...shown.slice(at)]
}

// Turns one label term into a query string.
export const formatLabel = ({ key, value }: Label) =>
  `label:${key}=${value === "" ? '""' : value}`

// Turns one "field matches" term into a query string. Values with spaces or parentheses are quoted.
// There is no way to escape quotes, so " in values cannot be written. It is removed, so values
// containing " do not match.
export function formatTerm(field: string, value: string): string {
  const plain = value.replace(/"/g, "")
  return `${field}=${plain === "" || /[\s()]/.test(plain) ? `"${plain}"` : plain}`
}

// One fieldSelector term for the API server to filter by. Pass only values without , or =, such as
// namespaces, names and uids.
export function fieldSelector(
  field:
    | "metadata.namespace"
    | "metadata.name"
    | "type"
    | "involvedObject.uid"
    | "involvedObject.kind"
    | "involvedObject.name"
    | "involvedObject.namespace"
    | "spec.nodeName"
    | "status.podIP",
  value: string,
): string {
  return `${field}=${value}`
}

// Orders column names of several tables by how many tables have them (ties by first appearance).
// All-kinds search has dozens of columns, so common ones such as Status come first.
export function columnsByPrevalence(
  tables: readonly ResourceTable[],
): string[] {
  const shared = new Map<string, number>()
  for (const table of tables) {
    for (const column of table.columns) {
      shared.set(column, (shared.get(column) ?? 0) + 1)
    }
  }
  return [...shared.keys()].sort(
    (a, b) => (shared.get(b) ?? 0) - (shared.get(a) ?? 0),
  )
}

// The log search spelling that searches text as is. Quotes it if it contains spaces, quotes,
// connectives and so on. null for text that cannot be written (such as broken quote pairs).
export function logTerm(text: string): string | null {
  const wanted = foldCase(text)
  return (
    [text, `"${text}"`].find((written) => {
      const query = parseQuery(written, "log")
      return query.type === "text" && foldCase(query.text) === wanted
    }) ?? null
  )
}
