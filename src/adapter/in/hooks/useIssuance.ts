import { useEffect, useMemo, useRef } from "react"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import {
  type ObjectReader,
  objectReader,
  readListed,
} from "@/adapter/in/hooks/object-reader"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  ACME_GROUP,
  CERT_MANAGER_GROUP,
  type CertificateFacts,
  CHALLENGE_FIELDS,
  certificateOf,
  ISSUER_FIELDS,
  type IssuerFact,
  issuanceStages,
  ORDER_FIELDS,
  REQUEST_FIELDS,
} from "@/domain/certificate-issuance"
import { record } from "@/domain/json"
import type { Listed } from "@/domain/read-note"

const NOT_READ: Listed = { items: null, error: "", truncated: false }

// Whether the issuer is ACME. Issuers that are not cert-manager's are taken as not ACME without
// reading.
async function readIssuer(
  { kinds, kindList }: DetailContext,
  reader: ObjectReader,
  { issuer: { group, kind, name } }: CertificateFacts,
  namespace: string,
): Promise<IssuerFact> {
  if (group !== CERT_MANAGER_GROUP) return { type: "other", reason: "" }
  const found = listedKind(kinds, kindList, { group, kind })
  if (!found.kind) return { type: "unknown", reason: found.error }
  const check = await reader.one(
    {
      kind: found.kind,
      namespace: found.kind.namespaced ? namespace : null,
      name,
    },
    ISSUER_FIELDS,
  )
  if (check.state === "found") {
    const { acme } = record(record(check.object).spec)
    return { type: record(acme).server ? "acme" : "other", reason: "" }
  }
  return {
    type: "unknown",
    reason:
      check.state === "unknown"
        ? check.reason
        : `${kind}/${name} was not found`,
  }
}

async function readIssuance(
  context: DetailContext,
  certificate: CertificateFacts,
  namespace: string,
) {
  const reader = objectReader(context)
  const list = (group: string, kind: string, fields: readonly string[]) =>
    readListed(context, reader, { group, kind }, { namespace, fields })
  const [requests, issuer] = await Promise.all([
    list(CERT_MANAGER_GROUP, "CertificateRequest", REQUEST_FIELDS),
    readIssuer(context, reader, certificate, namespace),
  ])
  const [orders, challenges] =
    issuer.type === "other"
      ? [NOT_READ, NOT_READ]
      : await Promise.all([
          list(ACME_GROUP, "Order", ORDER_FIELDS),
          list(ACME_GROUP, "Challenge", CHALLENGE_FIELDS),
        ])
  return { requests, issuer, orders, challenges }
}

// Issuance stages of a cert-manager Certificate. null for other kinds. Child lists are read when
// the section is opened, and re-read when the Certificate's issuance marker changes and while
// issuance is in progress.
export function useIssuance(context: DetailContext) {
  const { target, object, live, reconnects, refusals, isOpen, brief } = context
  const isCertificate =
    target.kind.group === CERT_MANAGER_GROUP &&
    target.kind.kind === "Certificate"
  const certificate = useMemo(
    () => (isCertificate && object !== null ? certificateOf(object) : null),
    [isCertificate, object],
  )
  const namespace = target.namespace ?? ""
  const stamp = certificate?.stamp ?? ""
  // Does not read while waiting for the list of kinds (it would be mistaken for a missing kind).
  const waiting = context.kindList.unread && !context.kindList.error
  const issuance = useRead(
    certificate && !waiting && isOpen("issuance", true)
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          stamp,
          ...(await readIssuance(context, certificate, namespace)),
        })
      : null,
    {
      key: JSON.stringify([context.connectionId, certificate?.uid]),
      // During issuance, the Order and Challenge advance while the Certificate's marker stays the
      // same.
      every: certificate?.issuing ? "15s" : "open",
      active: live,
      reloads: reconnects,
    },
  )
  const { value, loading, stopped, refresh } = issuance
  const fresh = value?.stamp === stamp
  // Requests only once for the same marker, so that a retryable failure does not make it request
  // again and again.
  const asked = useRef("")
  useEffect(() => {
    if (!value || fresh || loading || stopped || asked.current === stamp) return
    asked.current = stamp
    refresh()
  }, [value, fresh, loading, stopped, stamp, refresh])

  if (!certificate) return null
  const briefed = (listed: Listed) => ({
    ...listed,
    error: brief(listed.error),
  })
  return {
    certificate,
    issuerType: value?.issuer.type ?? null,
    chain:
      value &&
      issuanceStages({
        certificate,
        namespace,
        fresh,
        issuer: { ...value.issuer, reason: brief(value.issuer.reason) },
        requests: briefed(value.requests),
        orders: briefed(value.orders),
        challenges: briefed(value.challenges),
      }),
    loading,
    readAt: issuance.readAt,
    error: brief(issuance.error),
    refresh: () => {
      refusals.clear()
      refresh()
    },
  }
}

export type IssuanceValue = NonNullable<ReturnType<typeof useIssuance>>
