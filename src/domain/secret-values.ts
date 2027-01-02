// Identifying secret-looking values written in plain text and masking them for display. Masked
// values are only for rendering, never used for matching or in bodies sent.
import { isRecord, list, record } from "@/domain/json"

// The text shown in place of secret-looking values.
export const HIDDEN_VALUE = "<hidden>"
export const HIDDEN_CHANGED = "<hidden, changed>"

// Names of environment variables whose values should not be written in plain text. pass counts only
// at the end of a name (DB_PASS), so PASSENGER and BYPASS are not picked. Names pointing to a
// location or reference rather than the secret itself (*_FILE, *_URL and so on) are excluded. PWD
// and OLDPWD are the shell's working directories, so excluded.
const SECRET_NAME =
  /password|passwd|passphrase|pwd|secret|token|credential|(api|private|access|account|encryption)[_-]?key|(^|[^a-z0-9])pass$/i
const WORKING_DIRECTORY = /^(OLD)?PWD$/
const NOT_A_SECRET_VALUE = /(file|path|url|uri|ref|name|key_?id)$/i

export const isSecretName = (name: string): boolean =>
  SECRET_NAME.test(name) &&
  !NOT_A_SECRET_VALUE.test(name) &&
  !WORKING_DIRECTORY.test(name)

// Whether a value looks secret by shape: a URL containing a user name and password (same as
// is_secret_text in Rust's examples.rs).
export const isSecretText = (value: string): boolean =>
  /:\/\/[^/?# ]*:[^/?# ]*@/.test(value)

export const isSecretHeader = (name: string) =>
  /^(proxy-)?authorization$|^(set-)?cookie$/i.test(name) || isSecretName(name)

// A list of items with values (environment variables, or HTTP headers of probes and lifecycle). at
// names the place that identifies a value.
type Each = (
  at: string,
  items: unknown,
  isSecret: (name: string) => boolean,
) => unknown

const HANDLERS = [
  ["startupProbe"],
  ["livenessProbe"],
  ["readinessProbe"],
  ["lifecycle", "postStart"],
  ["lifecycle", "preStop"],
]

// A copy with the httpGet.httpHeaders at path replaced. Returns as is if absent.
function withHeaders(
  value: unknown,
  path: readonly string[],
  change: (items: unknown) => unknown,
): unknown {
  if (!isRecord(value)) return value
  const [key, ...rest] = path
  return !(key in value)
    ? value
    : {
        ...value,
        [key]:
          rest.length === 0
            ? change(value[key])
            : withHeaders(value[key], rest, change),
      }
}

// Makes a copy of a template (or Pod spec) with value lists replaced by each. The original values
// are not rewritten.
function mapValues(template: unknown, each: Each): unknown {
  if (!isRecord(template) || !isRecord(template.spec)) return template
  const spec = { ...template.spec }
  for (const group of ["containers", "initContainers", "ephemeralContainers"]) {
    if (!Array.isArray(spec[group])) continue
    spec[group] = list(spec[group]).map((container, index) => {
      if (!isRecord(container)) return container
      const at = `${group}/${container.name ?? index}`
      const mapped: unknown =
        "env" in container
          ? {
              ...container,
              env: each(`${at}/env`, container.env, isSecretName),
            }
          : container
      return HANDLERS.reduce(
        (container, handler) =>
          withHeaders(
            container,
            [...handler, "httpGet", "httpHeaders"],
            (items) =>
              each(`${at}/${handler.join("/")}`, items, isSecretHeader),
          ),
        mapped,
      )
    })
  }
  return { ...template, spec }
}

// Makes a copy for rendering from a pair of templates (or Pod specs). Secret-looking values are
// masked, and when the sides differ only the after side marks the change. Whether and how much
// changed is decided from unmasked values.
export function hideSecretValues(
  before: unknown,
  after: unknown,
): [unknown, unknown] {
  const known = new Map<string, string>()
  const side =
    (hidden: (key: string, value: string) => string): Each =>
    (at, items, isSecret) => {
      if (!Array.isArray(items)) return items
      const seen = new Map<string, number>()
      return items.map((item) => {
        const { name, value } = record(item)
        if (typeof name !== "string" || typeof value !== "string") return item
        // The same name can be written twice.
        const count = (seen.get(name) ?? 0) + 1
        seen.set(name, count)
        const text = hidden(`${at}/${name}/${count}`, value)
        return value !== "" && (isSecret(name) || isSecretText(value))
          ? { ...record(item), value: text }
          : item
      })
    }
  return [
    mapValues(
      before,
      side((key, value) => {
        known.set(key, value)
        return HIDDEN_VALUE
      }),
    ),
    mapValues(
      after,
      side((key, value) =>
        known.has(key) && known.get(key) !== value
          ? HIDDEN_CHANGED
          : HIDDEN_VALUE,
      ),
    ),
  ]
}
