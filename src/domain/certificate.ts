// The summary of a certificate. Rust (certificate.rs) reads the X.509, and the expiry and names are
// judged here.

export interface CertificateInfo {
  subject: string
  issuer: string
  dnsNames: string[]
  ipAddresses: string[]
  // RFC 3339 UTC.
  notBefore: string
  notAfter: string
}

// Whether the first certificate and the private key match. unknown means it could not be checked
// (not necessarily a mismatch).
export type KeyMatch =
  | { kind: "match" | "mismatch" | "missing" }
  | { kind: "unknown"; reason: string }

export interface CertificateSummary {
  // In the order written, at least one.
  certificates: CertificateInfo[]
  // Whether each certificate is followed by its issuer's certificate.
  ordered: boolean
  key: KeyMatch
}

const DAY_MS = 86_400_000
const SOON_DAYS = 30

export type Validity = "valid" | "soon" | "expired" | "notYet"

export function validityOf(
  { notBefore, notAfter }: Pick<CertificateInfo, "notBefore" | "notAfter">,
  now: number,
): Validity {
  const left = Date.parse(notAfter) - now
  if (left < 0) return "expired"
  if (Date.parse(notBefore) > now) return "notYet"
  return left < SOON_DAYS * DAY_MS ? "soon" : "valid"
}

// The sentence for the length until expiry, or since it passed.
export function expiryText(notAfter: string, now: number): string {
  const left = Date.parse(notAfter) - now
  const days = Math.floor(Math.abs(left) / DAY_MS)
  const length =
    days === 0 ? "less than a day" : days === 1 ? "1 day" : `${days} days`
  if (left < 0) return `Expired ${length} ago`
  return left < SOON_DAYS * DAY_MS
    ? `Expires soon, in ${length}`
    : `Expires in ${length}`
}

// The UTC time written in the certificate. It is not converted to the local time zone, so it reads
// as the same time when copied and passed on.
const utcTime = (time: string) =>
  time.replace(/^(\d{4}-\d\d-\d\d)T([\d:]+)(?:\.\d+)?Z$/, "$1 $2 UTC")

// The validity sentence. If not yet valid, shows the start rather than the expiry.
export function periodText(
  period: Pick<CertificateInfo, "notBefore" | "notAfter">,
  now: number,
): string {
  return validityOf(period, now) === "notYet"
    ? `Not valid yet (from ${utcTime(period.notBefore)})`
    : `${expiryText(period.notAfter, now)} (${utcTime(period.notAfter)})`
}

// Whether any of the names matches host. A wildcard matches only the first label.
export function coversHost(names: readonly string[], host: string): boolean {
  const wanted = host.toLowerCase()
  const dot = wanted.indexOf(".")
  return names.some((entry) => {
    const name = entry.toLowerCase()
    return (
      name === wanted ||
      (name.startsWith("*.") && dot > 0 && wanted.slice(dot) === name.slice(1))
    )
  })
}

// The expiry of the client certificate written in kubeconfig. Certificates returned by exec
// commands are not included.
// unread means unreadable or not read yet.
export type ClientCertificate =
  | { kind: "read"; notBefore: string; notAfter: string }
  | { kind: "unread"; reason: string }

// The sentence that highlights a client certificate. null if 30 days or more remain or the expiry
// is unknown.
// The expiry is judged by this machine's clock.
export function certificateWarning(
  certificate: ClientCertificate | null | undefined,
  now: number,
): { expired: boolean; text: string } | null {
  if (certificate?.kind !== "read") return null
  const validity = validityOf(certificate, now)
  if (validity === "valid") return null
  if (validity === "notYet")
    return { expired: false, text: "Client certificate is not valid yet" }
  const expiry = expiryText(certificate.notAfter, now)
  return {
    expired: validity === "expired",
    text: `Client certificate ${expiry.charAt(0).toLowerCase()}${expiry.slice(1)}`,
  }
}
