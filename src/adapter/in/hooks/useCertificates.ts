import { settleLimited } from "@/adapter/in/hooks/read-scoped"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useNow } from "@/adapter/in/hooks/useNow"
import { useRead } from "@/adapter/in/hooks/useRead"
import { type CertificateSummary, coversHost } from "@/domain/certificate"
import {
  contentOf,
  dataEntries,
  TLS_CERTIFICATE,
  TLS_KEY,
  TLS_TYPE,
} from "@/domain/data-entries"
import { errorText } from "@/domain/error-text"
import { ingressCertificates } from "@/domain/ingress-routes"
import { isRecord } from "@/domain/json"
import { isSecretKind } from "@/domain/manifest"
import { uidOf } from "@/domain/overview"
import { INGRESS_KIND, isSameKind } from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

// The result of reading one certificate. problem is why the value exists but cannot be read as a
// certificate, error is why the value could not be read.
export type CertificateCheck =
  | { state: "unread" | "checking" }
  | { state: "read"; summary: CertificateSummary }
  | { state: "problem"; problem: string }
  | { state: "error"; error: string }

export interface CertificateLine {
  key: string
  // The Secret name Ingress spec.tls points to. Empty if not written.
  secret: string
  hosts: string[]
  // Hosts not included in the certificate's names
  uncovered: string[]
  check: CertificateCheck
}

export type CertificatesSection = NonNullable<
  ReturnType<typeof useCertificates>
>

// Turns a summary of values the UI holds into the shape of a read result. Only Rust parses X.509.
export const summarize = async (
  api: Pick<ClusterApi, "summarizeCertificate">,
  certificate: string,
  key: string | null,
): Promise<ReadOutcome<{ summary: CertificateSummary }>> => {
  try {
    const summary = await api.summarizeCertificate(certificate, key)
    return { kind: "read", readAt: Date.now(), summary }
  } catch (cause) {
    return {
      kind: "refused",
      code: null,
      error: errorText(cause),
      retryable: false,
    }
  }
}

const NO_CERTIFICATE = `The ${TLS_CERTIFICATE} key is missing or empty.`

// Certificate summaries.
// - For a kubernetes.io/tls Secret, built from the draft values. After replacing a value, the
//   expiry and key pairing can be checked before saving.
// - For an Ingress, the spec.tls Secret is read only when pressed. Values are not received.
export function useCertificates(context: DetailContext) {
  const { api, connectionId, target, object, draft, live, isOpen, brief } =
    context
  const uid = uidOf(object)
  const open = isOpen("certificate", true)
  const { now } = useNow(live)

  const body = draft?.value ?? draft?.source ?? object
  const isTls =
    isSecretKind(target.kind) && isRecord(object) && object.type === TLS_TYPE
  const entries = isTls ? dataEntries(body) : []
  const content = (name: string) => {
    const entry = entries.find(({ key }) => key === name)
    return entry?.raw ? contentOf(body, entry) : null
  }
  const certificate = content(TLS_CERTIFICATE)
  const privateKey = content(TLS_KEY)
  const own = useRead(
    certificate !== null && open
      ? () => summarize(api, certificate, privateKey)
      : null,
    {
      key: JSON.stringify([uid, certificate, privateKey]),
      every: "open",
      active: live,
    },
  )

  const wanted = isSameKind(target.kind, INGRESS_KIND)
    ? ingressCertificates(object)
    : []
  const names = [...new Set(wanted.map(({ secret }) => secret))].filter(
    (name) => name !== "",
  )
  const secrets = useRead(
    names.length > 0 && open
      ? async (onProgress) => {
          // readSecret returns failures as results too, so no rejection happens
          const checks = await settleLimited(
            names.map(
              (name) => async (): Promise<[string, CertificateCheck]> => [
                name,
                await readSecret(api, connectionId, target.namespace, name),
              ],
            ),
            undefined,
            undefined,
            onProgress,
          )
          return {
            kind: "read",
            readAt: Date.now(),
            checks: new Map(
              checks.flatMap((check) =>
                check.status === "fulfilled" ? [check.value] : [],
              ),
            ),
          }
        }
      : null,
    {
      key: JSON.stringify([connectionId, uid, names]),
      every: "press",
      active: live,
    },
  )

  if (isTls)
    return {
      kind: "secret" as const,
      now,
      check: ((): CertificateCheck => {
        if (certificate === null)
          return { state: "problem", problem: NO_CERTIFICATE }
        if (own.error) return { state: "problem", problem: `${own.error}.` }
        return own.value
          ? { state: "read", summary: own.value.summary }
          : { state: "checking" }
      })(),
      refresh: undefined,
    }
  if (wanted.length === 0) return null
  return {
    kind: "ingress" as const,
    now,
    lines: wanted.map(({ secret, hosts }, at): CertificateLine => {
      const read = secrets.value?.checks.get(secret)
      const check: CertificateCheck =
        read?.state === "error"
          ? { ...read, error: brief(read.error) }
          : (read ?? { state: secrets.loading ? "checking" : "unread" })
      const covered =
        check.state === "read" ? check.summary.certificates[0].dnsNames : null
      return {
        key: `${at}/${secret}`,
        secret,
        hosts,
        uncovered: covered
          ? hosts.filter((host) => !coversHost(covered, host))
          : [],
        check,
      }
    }),
    namespace: target.namespace,
    readable: names.length > 0,
    reading: secrets.loading,
    progress: secrets.progress,
    readAt: secrets.readAt,
    onRead: secrets.refresh,
    // The pane's Refresh does not re-read Secrets (read only when pressed)
    refresh: undefined,
  }
}

async function readSecret(
  api: Pick<ClusterApi, "readCertificate">,
  connectionId: string,
  namespace: string | null,
  name: string,
): Promise<CertificateCheck> {
  try {
    const read = await api.readCertificate(connectionId, namespace ?? "", name)
    if (read.kind === "refused")
      return read.code === 404
        ? { state: "problem", problem: "The Secret does not exist." }
        : { state: "error", error: read.error }
    return read.summary
      ? { state: "read", summary: read.summary }
      : { state: "problem", problem: `${read.problem ?? ""}.` }
  } catch (cause) {
    return { state: "error", error: errorText(cause) }
  }
}
