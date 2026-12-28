// Masks secret-looking values in text passed to other people (operation records, summaries,
// investigation notes). Only what can be identified by name or shape is found. Screens that use
// this must always say that others may remain.
import { isRecord } from "@/domain/json"
import { LAST_APPLIED, maskSecretValues } from "@/domain/manifest"
import { HIDDEN_VALUE, isSecretName } from "@/domain/secret-values"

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
  for (const pattern of NAMES) {
    const find = new RegExp(pattern)
    const value = new RegExp(VALUE)
    let done = ""
    let from = 0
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
      if (covered[0] !== HIDDEN_VALUE) hidden += 1
      done += result.slice(from, find.lastIndex) + HIDDEN_VALUE
      from = value.lastIndex
      find.lastIndex = from
    }
    result = done + result.slice(from)
  }
  return { text: result, hidden }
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
