import type { ReactNode } from "react"
import { localTime } from "@/adapter/in/components/date-time"
import {
  type CertificateInfo,
  type CertificateSummary,
  expiryText,
  validityOf,
} from "@/domain/certificate"

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <>
    <dt className="text-muted-foreground">{label}</dt>
    <dd className="min-w-0 wrap-anywhere">{children}</dd>
  </>
)

// Expiry date and time, and how long remains or has passed. Fewer than 30 days and expired are
// conveyed by both words and color.
function Period({ info, now }: { info: CertificateInfo; now: number }) {
  const validity = validityOf(info, now)
  return (
    <>
      {localTime(info.notAfter)}{" "}
      <span
        className={
          validity === "expired"
            ? "text-destructive"
            : validity === "soon"
              ? "text-warning"
              : "text-muted-foreground"
        }
      >
        ({expiryText(info.notAfter, now)})
      </span>
      {validity === "notYet" && (
        <span className="block text-warning">
          Not valid before {localTime(info.notBefore)}
        </span>
      )}
    </>
  )
}

function KeyLine({ match }: { match: CertificateSummary["key"] }) {
  if (match.kind === "unknown")
    return `Cannot tell whether it matches: ${match.reason}`
  if (match.kind === "match") return "Matches the certificate"
  if (match.kind === "mismatch")
    return (
      <span className="text-destructive">Does not match the certificate</span>
    )
  return <span className="text-warning">There is no private key</span>
}

// Summary of certificates. The name and expiry of the first certificate, the sequence of the
// certificates that follow, and whether it pairs with the private key.
export function CertificateDetails({
  summary: { certificates, ordered, key },
  now,
}: {
  summary: CertificateSummary
  now: number
}) {
  const [leaf, ...following] = certificates
  return (
    <dl className="grid grid-cols-[minmax(8rem,max-content)_1fr] gap-x-4 gap-y-1">
      <Row label="DNS names">
        {leaf.dnsNames.length > 0
          ? leaf.dnsNames.join(", ")
          : `None (subject ${leaf.subject})`}
      </Row>
      {leaf.ipAddresses.length > 0 && (
        <Row label="IP addresses">{leaf.ipAddresses.join(", ")}</Row>
      )}
      <Row label="Not after">
        <Period info={leaf} now={now} />
      </Row>
      <Row label="Issuer">
        {leaf.issuer}
        {leaf.issuer === leaf.subject && " (same as the subject)"}
      </Row>
      <Row label="Following certificates">
        {following.length === 0
          ? "None"
          : following.map((info, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the same certificate may be written twice, and the order is not changed
              <div key={at}>
                {info.subject}, <Period info={info} now={now} />
              </div>
            ))}
        {!ordered && (
          <span className="block text-warning">
            The certificates are out of order. Each one should be followed by
            the certificate of its issuer.
          </span>
        )}
      </Row>
      <Row label="Private key">
        <KeyLine match={key} />
      </Row>
    </dl>
  )
}
