// Kubernetes quantities (CPU, memory, storage). The same amount can be written differently, like
// 0.7 and 700m, or 1Gi and 1024Mi.

const DECIMAL = ["n", "u", "m", "", "k", "M", "G", "T", "P", "E"]
const BINARY = ["Ki", "Mi", "Gi", "Ti", "Pi", "Ei"]
const QUANTITY =
  /^([+-]?)(\d*)\.?(\d*)(?:([eE][+-]?\d+)|([numkMGTPE]|[KMGTPE]i)?)$/

// Turns a quantity into a fraction (numerator, denominator). Floating-point division would make 0.7
// and 700m differ, so it stays integer. Null if unreadable.
function fractionOf(value: unknown): [bigint, bigint] | null {
  if (typeof value !== "string" && typeof value !== "number") return null
  const match = QUANTITY.exec(String(value).trim())
  if (!match) return null
  const [, sign, whole, rest, exponent, suffix = ""] = match
  if (whole + rest === "") return null
  const power = exponent
    ? Number(exponent.slice(1))
    : 3 * (DECIMAL.indexOf(suffix) - 3)
  // Exponents with too many digits are not treated as quantities (the API server does not accept
  // them either).
  if (Math.abs(power) > 100) return null
  const digits = BigInt(whole + rest) * (sign === "-" ? -1n : 1n)
  const below = 10n ** BigInt(rest.length)
  const binary = BINARY.indexOf(suffix)
  if (binary >= 0) return [digits * 1024n ** BigInt(binary + 1), below]
  return power < 0
    ? [digits, below * 10n ** BigInt(-power)]
    : [digits * 10n ** BigInt(power), below]
}

// Whether two are the same quantity. False if either cannot be read as a quantity.
export function isSameQuantity(a: unknown, b: unknown): boolean {
  const left = fractionOf(a)
  const right = fractionOf(b)
  return (
    left !== null && right !== null && left[0] * right[1] === right[0] * left[1]
  )
}

// Turns a quantity into a number (250m is 0.25). Null if unreadable. Same rules as parse_quantity
// in Rust (cluster.rs).
export function parseQuantity(value: unknown): number | null {
  const found = fractionOf(value)
  return found && Number(found[0]) / Number(found[1])
}

// Multiplies a quantity by per and rounds up to an integer (for CPU, pass 1000 as per to get
// millicores). Rounds the same way as the scheduler. Floating-point arithmetic can turn 0.29 cores
// into more than 290, so this computes in integers. Returns null if the value cannot be parsed.
export function ceilQuantity(value: unknown, per = 1): number | null {
  const found = fractionOf(value)
  if (!found) return null
  const scaled = found[0] * BigInt(per)
  const whole = scaled / found[1]
  return Number(scaled > 0n && scaled % found[1] !== 0n ? whole + 1n : whole)
}
