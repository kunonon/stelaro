import { useMemo } from "react"
import { heldRefusals } from "@/adapter/in/hooks/held-refusals"
import { listedKind } from "@/adapter/in/hooks/listed-kind"
import {
  readServiceBackend,
  type ServiceBackend,
} from "@/adapter/in/hooks/service-backend"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { record } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import { NAMESPACE_KIND } from "@/domain/resource"
import { ENDPOINT_SLICE } from "@/domain/service-endpoints"
import { labelsOf } from "@/domain/service-ports"
import {
  WEBHOOK_GROUP,
  WEBHOOK_KINDS,
  type Webhook,
  webhooksOf,
  webhookWarnings,
} from "@/domain/webhooks"

export interface WebhookLine {
  hook: Webhook
  // null for those called by url and until reading finishes.
  backend: ServiceBackend | null
  warnings: string[]
  unsure: string[]
}

const serviceKey = ({
  namespace,
  name,
  port,
}: NonNullable<Webhook["service"]>) => `${namespace}/${name}:${port}`

// The number of Ready endpoints and the Nodes of the backends of Validating and Mutating webhook
// configurations, and the conditions that cause trouble when they stop.
// Reads once while the section is open, and re-reads on Refresh. null for anything other than
// webhook configurations.
export function useWebhooks({
  api,
  connectionId,
  target,
  object,
  kinds,
  kindList,
  live,
  reconnects,
  refusals,
  isOpen,
  brief,
}: DetailContext) {
  const applies =
    target.kind.group === WEBHOOK_GROUP &&
    (WEBHOOK_KINDS as readonly string[]).includes(target.kind.kind)
  const hooks = useMemo(
    () => (applies ? webhooksOf(object) : []),
    [applies, object],
  )
  const services = new Map(
    hooks.flatMap(({ service }) =>
      service ? [[serviceKey(service), service] as const] : [],
    ),
  )
  // The Service's namespace labels are needed only when there is a namespaceSelector.
  const labelled = [
    ...new Set(
      hooks.flatMap(({ service, namespaceSelector }) =>
        service && namespaceSelector !== null ? [service.namespace] : [],
      ),
    ),
  ]
  const slice = listedKind(kinds, kindList, ENDPOINT_SLICE)
  const send = heldRefusals(refusals, reconnects)
  const read = useRead(
    services.size > 0 && !slice.waiting && isOpen("webhooks", true)
      ? async () => {
          const backends = new Map(
            await Promise.all(
              [...services].map(
                async ([key, service]) =>
                  [
                    key,
                    await readServiceBackend(
                      api,
                      send,
                      connectionId,
                      slice,
                      service,
                    ),
                  ] as const,
              ),
            ),
          )
          const labels = new Map(
            await Promise.all(
              labelled.map(async (name) => {
                const found = await send(`get Namespace ${name}`, () =>
                  api.readObject(
                    connectionId,
                    { kind: NAMESPACE_KIND, namespace: null, name },
                    ["metadata/labels"],
                  ),
                )
                return [
                  name,
                  found.kind === "read"
                    ? labelsOf(record(record(found.object).metadata).labels)
                    : null,
                ] as const
              }),
            ),
          )
          return {
            kind: "read" as const,
            readAt: Date.now(),
            backends,
            labels,
          }
        }
      : null,
    {
      // After the backend or the filter is rewritten, do not mix in the previous values.
      key: `${connectionId}/${uidOf(object)}/${[...services.keys(), ...labelled].join(",")}`,
      every: "open",
      active: live,
      reloads: reconnects,
    },
  )
  if (hooks.length === 0) return null
  const lines: WebhookLine[] = hooks.map((hook) => {
    const found = hook.service
      ? read.value?.backends.get(serviceKey(hook.service))
      : undefined
    const backend = found ? { ...found, reason: brief(found.reason) } : null
    return {
      hook,
      backend,
      ...webhookWarnings(
        hook,
        backend,
        hook.service
          ? (read.value?.labels.get(hook.service.namespace) ?? null)
          : null,
      ),
    }
  })
  return {
    // Until reading finishes, do not say "cannot be determined" for a missing label.
    lines:
      read.value || services.size === 0
        ? lines
        : lines.map((line) => ({ ...line, warnings: [], unsure: [] })),
    readAt: read.readAt,
    loading: read.loading,
    error: brief(read.error),
    refresh: () => {
      refusals.clear()
      read.refresh()
    },
  }
}
