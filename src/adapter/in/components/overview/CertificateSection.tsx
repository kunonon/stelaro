import { CertificateDetails } from "@/adapter/in/components/CertificateDetails"
import { Loading } from "@/adapter/in/components/Loading"
import { CheckSecretsButton } from "@/adapter/in/components/overview/CheckSecretsButton"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type {
  CertificateCheck,
  CertificateLine,
  CertificatesSection,
} from "@/adapter/in/hooks/useCertificates"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import { validityOf } from "@/domain/certificate"
import { plural } from "@/domain/plural"

// The number of certificates known to be unusable or becoming unusable. Those merely unread are not
// counted.
const problemsOf = (
  check: CertificateCheck,
  uncovered: readonly string[],
  now: number,
): number =>
  check.state === "problem"
    ? 1
    : check.state === "read"
      ? check.summary.certificates.filter(
          (info) => validityOf(info, now) === "expired",
        ).length +
        (check.summary.key.kind === "mismatch" ? 1 : 0) +
        (uncovered.length > 0 ? 1 : 0)
      : 0

const problemText = (count: number) =>
  count > 0 ? plural(count, "problem") : undefined

// Certificates of kubernetes.io/tls Secrets and of Secrets referenced by Ingress spec.tls. The
// contents are not received; only a summary is shown.
export function CertificateSection(
  props: CertificatesSection & { openRelated: OpenRelated },
) {
  const { now } = props
  if (props.kind === "secret")
    return (
      <OverviewSection
        id="certificate"
        title="Certificate"
        problem={problemText(problemsOf(props.check, [], now))}
        initiallyOpen
      >
        <Check check={props.check} now={now} />
      </OverviewSection>
    )
  const { lines, namespace, readable, reading, progress, readAt, onRead } =
    props
  return (
    <OverviewSection
      id="certificate"
      title="Certificate"
      summary={readAt === null ? "Not read" : undefined}
      problem={problemText(
        lines.reduce(
          (total, { check, uncovered }) =>
            total + problemsOf(check, uncovered, now),
          0,
        ),
      )}
      readAt={readAt}
      initiallyOpen
    >
      <div className="flex flex-col gap-3">
        {lines.map((line) => (
          <Line
            key={line.key}
            line={line}
            namespace={namespace}
            now={now}
            openRelated={props.openRelated}
          />
        ))}
        {readable && (
          <div>
            <CheckSecretsButton
              label="Read certificates"
              shows="names, dates, and results"
              busy="Reading certificates…"
              checking={reading}
              progress={progress}
              onCheck={onRead}
            />
          </div>
        )}
      </div>
    </OverviewSection>
  )
}

function Line({
  line: { secret, hosts, uncovered, check },
  namespace,
  now,
  openRelated,
}: {
  line: CertificateLine
  namespace: string | null
  now: number
  openRelated: OpenRelated
}) {
  return (
    <div>
      <p className="mb-1 wrap-anywhere">
        {secret === "" ? (
          "No Secret is set. The Ingress controller chooses the certificate"
        ) : (
          <RelatedLink
            target={{ group: "", kind: "Secret", namespace, name: secret }}
            openRelated={openRelated}
          >
            {secret}
          </RelatedLink>
        )}
        <span className="text-muted-foreground">
          {hosts.length > 0
            ? ` for ${hosts.join(", ")}`
            : " for any host (no host is set)"}
        </span>
      </p>
      {uncovered.length > 0 && (
        <p className="mb-1 wrap-anywhere text-destructive">
          The certificate does not cover {uncovered.join(", ")}.
        </p>
      )}
      {/* Show that it is reading only once, beside the pressed button */}
      {check.state !== "checking" && <Check check={check} now={now} />}
    </div>
  )
}

function Check({ check, now }: { check: CertificateCheck; now: number }) {
  if (check.state === "read")
    return <CertificateDetails summary={check.summary} now={now} />
  if (check.state === "problem")
    return <p className="break-words text-destructive">{check.problem}</p>
  if (check.state === "error")
    return (
      <p className="break-words text-muted-foreground">
        Could not read the Secret: {check.error}
      </p>
    )
  return check.state === "checking" ? (
    <Loading label="Reading the certificate…" />
  ) : null
}
