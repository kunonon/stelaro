import { useRead } from "@/adapter/in/hooks/useRead"
import type { ResourceKind, ResourceRef } from "@/domain/resource"
import {
  WEBHOOK_GROUP,
  WEBHOOK_KINDS,
  webhookNameIn,
  webhooksOf,
} from "@/domain/webhooks"
import type { ClusterApi } from "@/port/cluster-api"

// When a save is rejected by a webhook, the configurations holding the webhook named in the reason
// text.
// The reason text has only the webhook name, so both kinds of configuration are all read and
// searched. Nothing is returned for unreadable kinds.
export function useBlockingWebhooks(
  api: Pick<ClusterApi, "readObjects">,
  connectionId: string,
  kinds: readonly ResourceKind[],
  reason: string,
): ResourceRef[] {
  const name = webhookNameIn(reason)?.toLowerCase() ?? null
  const configs = kinds.filter(
    ({ group, kind }) =>
      group === WEBHOOK_GROUP &&
      (WEBHOOK_KINDS as readonly string[]).includes(kind),
  )
  const read = useRead(
    name !== null && configs.length > 0
      ? async () => {
          const results = await Promise.all(
            configs.map(async (kind) => {
              const outcome = await api.readObjects(connectionId, kind, {
                fields: ["webhooks/name"],
              })
              if (outcome.kind === "refused") return []
              return outcome.table.rows
                .filter((row) =>
                  webhooksOf(row.object).some(
                    (hook) => hook.name.toLowerCase() === name,
                  ),
                )
                .map((row) => ({
                  kind,
                  namespace: null,
                  name: row.name,
                }))
            }),
          )
          return {
            kind: "read" as const,
            readAt: Date.now(),
            found: results.flat(),
          }
        }
      : null,
    { key: `${connectionId}/${name ?? ""}`, every: "open" },
  )
  return name === null ? [] : (read.value?.found ?? [])
}
