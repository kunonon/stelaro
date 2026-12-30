import { list, record, text } from "@/domain/json"
import { controllerOf } from "@/domain/owners"
import { type Listed, listedNote } from "@/domain/read-note"
import type { Stage, StageItem, StageState, Stages } from "@/domain/stages"
import { dependsOnNote, worstState } from "@/domain/stages"

// Follows issuance of a cert-manager Certificate through the CertificateRequest, Order and
// Challenge stages.
// Parent and child are decided by the owner's uid, not by name.

export const CERT_MANAGER_GROUP = "cert-manager.io"
export const ACME_GROUP = "acme.cert-manager.io"

const METADATA_FIELDS = [
  "metadata/name",
  "metadata/uid",
  "metadata/creationTimestamp",
  "metadata/ownerReferences",
]
export const REQUEST_FIELDS = [
  ...METADATA_FIELDS,
  "metadata/annotations",
  "status",
]
export const ORDER_FIELDS = [
  ...METADATA_FIELDS,
  "status/state",
  "status/reason",
]
export const CHALLENGE_FIELDS = [
  ...ORDER_FIELDS,
  "spec/type",
  "spec/dnsName",
  "status/presented",
]
// Secret references are not received. Whether it is ACME is known by whether there is a server.
export const ISSUER_FIELDS = ["metadata/uid", "spec/acme/server"]

const REVISION = "cert-manager.io/certificate-revision"

export interface CertificateFacts {
  uid: string
  revision: number
  issuing: boolean
  ready: boolean
  // The mark of issuance progress. When it changes, re-read the stages.
  stamp: string
  issuer: { group: string; kind: string; name: string }
  lastFailureTime: string
  failedAttempts: number
}

const conditionOf = (object: unknown, type: string) =>
  record(
    list(record(record(object).status).conditions).find(
      (condition) => record(condition).type === type,
    ),
  )

export function certificateOf(object: unknown): CertificateFacts {
  const { metadata, spec, status } = record(object)
  const { revision, lastFailureTime, failedIssuanceAttempts } = record(status)
  const issuer = record(record(spec).issuerRef)
  const issuing = conditionOf(object, "Issuing")
  return {
    uid: text(record(metadata).uid),
    revision: typeof revision === "number" ? revision : 0,
    issuing: issuing.status === "True",
    ready: conditionOf(object, "Ready").status === "True",
    stamp: `${revision}/${issuing.status}/${issuing.lastTransitionTime}`,
    issuer: {
      group: text(issuer.group) || CERT_MANAGER_GROUP,
      kind: text(issuer.kind) || "Issuer",
      name: text(issuer.name),
    },
    lastFailureTime: text(lastFailureTime),
    failedAttempts:
      typeof failedIssuanceAttempts === "number" ? failedIssuanceAttempts : 0,
  }
}

// Whether the issuer is ACME. unknown means unreadable or not found (the sentence is in reason).
export interface IssuerFact {
  type: "acme" | "other" | "unknown"
  reason: string
}

const metadataOf = (object: unknown) => record(record(object).metadata)
const childrenOf = (items: readonly unknown[], uids: readonly string[]) =>
  items.filter((item) => uids.includes(controllerOf(item)?.uid ?? "-"))

const itemOf = (
  object: unknown,
  kind: { group: string; kind: string },
  namespace: string,
  state: StageState,
  words: string,
  reasons: unknown[],
): StageItem => {
  const { name, uid, creationTimestamp } = metadataOf(object)
  return {
    key: text(uid) || text(name),
    label: `${kind.kind}/${text(name)}`,
    target: { ...kind, namespace, name: text(name) },
    state,
    text: words,
    reasons: reasons.map(text).filter((reason) => reason !== ""),
    since: text(creationTimestamp),
    verb: "created",
  }
}

function requestItem(object: unknown, namespace: string): StageItem {
  const denied = conditionOf(object, "Denied")
  const invalid = conditionOf(object, "InvalidRequest")
  const ready = conditionOf(object, "Ready")
  const [state, words, reason]: [StageState, string, unknown] =
    denied.status === "True"
      ? ["failed", "Denied", denied.message]
      : invalid.status === "True"
        ? ["failed", "Invalid request", invalid.message]
        : ready.status === "True"
          ? ["done", "Issued", ""]
          : ready.reason === "Failed"
            ? ["failed", "Failed", ready.message]
            : [
                "waiting",
                conditionOf(object, "Approved").status === "True"
                  ? "Not issued yet"
                  : "Not approved yet",
                ready.message,
              ]
  return itemOf(
    object,
    { group: CERT_MANAGER_GROUP, kind: "CertificateRequest" },
    namespace,
    state,
    words,
    [reason],
  )
}

// The state of Order and Challenge. expired is not written as failure; it is shown as is.
const acmeState = (state: string): StageState =>
  state === "valid"
    ? "done"
    : state === "invalid" || state === "errored"
      ? "failed"
      : state === "expired"
        ? "unknown"
        : "waiting"

const single = (
  id: string,
  title: string,
  state: StageState,
  words: string,
  notes: string[] = [],
): Stage => ({ id, title, state, text: words, notes, items: [] })

const withItems = (
  id: string,
  title: string,
  items: StageItem[],
  notes: string[] = [],
): Stage => ({
  id,
  title,
  state: worstState(items.map((item) => item.state)),
  text: "",
  notes,
  items,
})

// The sentence added when items are taken from a list cut off at the limit.
const cappedNotes = (what: string, listed: Listed) =>
  [listedNote(what, listed)].filter(Boolean)

// The later stage when the earlier stage is absent. If the earlier stage cannot be decided, it is
// not said that it has not got that far either.
const after = (parent: Stage, id: string, title: string): Stage =>
  parent.state === "unknown"
    ? single(id, title, "unknown", dependsOnNote(parent.title))
    : single(id, title, "unreached", "")

export function issuanceStages({
  certificate,
  namespace,
  issuer,
  requests,
  orders,
  challenges,
  fresh,
}: {
  // Whether the list was read after the current mark of the Certificate. From an old list, do not
  // say "not created yet".
  fresh: boolean
  certificate: CertificateFacts
  namespace: string
  issuer: IssuerFact
  requests: Listed
  orders: Listed
  challenges: Listed
}): Stages {
  const revisionOf = (object: unknown) =>
    Number(record(metadataOf(object).annotations)[REVISION]) || 0
  const latest = childrenOf(requests.items ?? [], [certificate.uid]).sort(
    (a, b) =>
      revisionOf(b) - revisionOf(a) ||
      text(metadataOf(b).creationTimestamp).localeCompare(
        text(metadataOf(a).creationTimestamp),
      ),
  )[0]
  // While issuing, requests of the previous run (up to status.revision) are not regarded as the
  // current run.
  // Even when not issuing, requests older than status.revision are not the current run (the newer
  // one was deleted or the list was cut off).
  const current =
    latest &&
    (certificate.issuing
      ? revisionOf(latest) > certificate.revision
      : revisionOf(latest) >= certificate.revision)
      ? latest
      : null
  const request = current && requestItem(current, namespace)

  const requestStage = (): Stage => {
    const [id, title] = ["request", "CertificateRequest"]
    if (request)
      return withItems(id, title, [request], cappedNotes(`${title}s`, requests))
    if (requests.items === null || requests.truncated)
      return single(id, title, "unknown", listedNote(`${title}s`, requests))
    if (!fresh)
      return single(
        id,
        title,
        "unknown",
        "Not read since the Certificate changed",
      )
    return certificate.issuing
      ? single(id, title, "waiting", `The ${title} has not been created yet`)
      : single(
          id,
          title,
          "unknown",
          `No ${title} for the current revision was found in this namespace`,
        )
  }

  const orderObjects = current
    ? childrenOf(orders.items ?? [], [text(metadataOf(current).uid)])
    : []
  const orderItems = orderObjects.map((order) => {
    const { state, reason } = record(record(order).status)
    return itemOf(
      order,
      { group: ACME_GROUP, kind: "Order" },
      namespace,
      acmeState(text(state)),
      `State: ${text(state) || "not set"}`,
      [reason],
    )
  })
  const challengeObjects = childrenOf(
    challenges.items ?? [],
    orderObjects.map((order) => text(metadataOf(order).uid)),
  )
  const challengeItems = challengeObjects.map((challenge) => {
    const { spec, status } = record(challenge)
    const { type, dnsName } = record(spec)
    const { state, reason, presented } = record(status)
    return itemOf(
      challenge,
      { group: ACME_GROUP, kind: "Challenge" },
      namespace,
      acmeState(text(state)),
      `${text(type)} for ${text(dnsName)}: ${text(state) || "not set"}`,
      [reason, presented === false ? "Not presented yet" : ""],
    )
  })
  // When an Order fails because of a Challenge, the Order's reason is not written.
  for (const order of orderItems)
    if (order.state === "failed" && order.reasons.length === 0)
      order.reasons = [
        ...new Set(
          childrenOf(challengeObjects, [order.key])
            .map((challenge) => record(record(challenge).status))
            .filter(({ state }) => acmeState(text(state)) === "failed")
            .map(({ reason }) => text(reason))
            .filter(Boolean),
        ),
      ]

  const orderStage = (parent: Stage): Stage => {
    const [id, title] = ["order", "Order"]
    if (!current) return after(parent, id, title)
    if (orderItems.length > 0)
      return withItems(id, title, orderItems, cappedNotes("Orders", orders))
    if (orders.items === null || orders.truncated)
      return single(id, title, "unknown", listedNote("Orders", orders))
    if (issuer.type === "unknown")
      return single(
        id,
        title,
        "unknown",
        `Can't tell whether the issuer uses ACME: ${issuer.reason}`,
      )
    if (request?.state === "failed") return single(id, title, "unreached", "")
    return request?.state === "done"
      ? single(
          id,
          title,
          "unknown",
          "No Order was found for this CertificateRequest",
        )
      : single(id, title, "waiting", "The Order has not been created yet")
  }

  const challengeStage = (parent: Stage): Stage => {
    const [id, title] = ["challenge", "Challenge"]
    if (orderItems.length === 0) return after(parent, id, title)
    if (challengeItems.length > 0)
      return withItems(
        id,
        title,
        challengeItems,
        cappedNotes("Challenges", challenges),
      )
    if (challenges.items === null || challenges.truncated)
      return single(id, title, "unknown", listedNote("Challenges", challenges))
    if (orderItems.every(({ state }) => state === "done"))
      return single(id, title, "done", "", [
        "Challenges are removed after the Order becomes valid.",
      ])
    return orderItems.some(({ state }) => state === "waiting")
      ? single(id, title, "waiting", "No Challenge has been created yet")
      : single(id, title, "unknown", "No Challenge was found for this Order")
  }

  // For non-ACME issuers, do not show the Order and Challenge stages.
  const first = requestStage()
  const order = orderStage(first)
  const stages =
    issuer.type === "other" ? [first] : [first, order, challengeStage(order)]
  // A parent stage waits for its child, so the stopped stage is the deepest one. A stage that is
  // merely unreadable is not called stopped.
  const deepest = [...stages]
    .reverse()
    .find(({ state }) => state === "failed" || state === "waiting")
  // Even if renewal fails, it stays Ready while the previous certificate is valid. If there is a
  // run newer than status.revision, it is not regarded as done.
  const settled =
    certificate.ready &&
    !certificate.issuing &&
    !(current && revisionOf(current) > certificate.revision)
  return {
    stages,
    stuck: settled ? null : (deepest?.id ?? null),
  }
}
