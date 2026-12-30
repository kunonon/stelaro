import type { ConnectionDetail } from "@/adapter/in/hooks/useConnectionMenu"
import { useRead } from "@/adapter/in/hooks/useRead"
import type { ClusterApi } from "@/port/cluster-api"

const UNSUPPORTED =
  "This API server cannot report your identity. Kubernetes 1.28 or later can."

// The user of this connection as recognized by the API server. Read only while Connection Details
// is open, and re-read every time it opens. Reconnecting can make it a different user, so the
// previous value is not shown.
export function useIdentity(
  api: Pick<ClusterApi, "whoAmI">,
  connectionId: string,
  open: boolean,
  reconnects: number,
) {
  const { value, error, loading, refresh } = useRead(
    open ? () => api.whoAmI(connectionId) : null,
    { key: JSON.stringify([connectionId, reconnects]), every: "open" },
  )
  const details: ConnectionDetail[] = !value?.supported
    ? []
    : [
        { label: "Username", value: value.username },
        { label: "UID", value: value.uid },
        { label: "Groups", value: value.groups.join("\n") },
        // Extra information differs per authentication method, so it is listed with the returned
        // names and in the returned order.
        ...Object.entries(value.extra).map(([label, values]) => ({
          label,
          value: values.join("\n"),
        })),
      ].filter(({ value }) => value !== "")
  return {
    details,
    note: value && !value.supported ? UNSUPPORTED : "",
    error,
    loading: loading && !value,
    onRetry: refresh,
  }
}

export type IdentityState = Omit<ReturnType<typeof useIdentity>, "details">
