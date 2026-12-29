import { useEffect, useRef, useState } from "react"
import type {
  DetailAction,
  DetailActionContext,
} from "@/adapter/in/hooks/useDetailActions"
import { errorText } from "@/domain/error-text"
import { uidOf } from "@/domain/overview"
import {
  POD_KIND,
  REPLICA_SET_KIND,
  type ResourceKind,
  SERVICE_KIND,
} from "@/domain/resource"
import {
  canExpose,
  type SelectorMatches,
  serviceBlocker,
  serviceSelector,
  startService,
} from "@/domain/service-draft"
import {
  podGroupsOf,
  REPLICA_SET_OWNER_FIELDS,
} from "@/domain/service-workloads"

// Fields needed to group Pods by owner.
const POD_FIELDS = [
  "metadata/uid",
  "metadata/labels",
  "metadata/ownerReferences",
  "status/phase",
]

// Creates a Service from a Deployment, StatefulSet or ReplicaSet. On press, reads the Pods matching
// the same selector only once and opens the create screen with a filled-in body. It is created when
// Create is pressed on that screen.
export function useServiceDraft(context: DetailActionContext): DetailAction[] {
  const { api, connectionId, target, object, readError, editing } = context
  const uid = uidOf(object)
  const [reading, setReading] = useState(false)
  // Number advanced on every press. Results arriving after canceling or after switching to another
  // object do not open the screen.
  const round = useRef(0)
  const latest = useRef(context)
  useEffect(() => {
    latest.current = context
  })
  const withdraw = () => {
    round.current += 1
    setReading(false)
  }
  // biome-ignore lint/correctness/useExhaustiveDependencies: cancels on switching to another object
  useEffect(() => {
    withdraw()
    return () => {
      round.current += 1
    }
  }, [uid])
  if (!canExpose(target.kind.group, target.kind.kind)) return []

  const matches = async (): Promise<SelectorMatches> => {
    const namespace = target.namespace ?? undefined
    const labelSelector = Object.entries(serviceSelector(object))
      .map(([key, value]) => `${key}=${value}`)
      .join(",")
    const read = async (kind: ResourceKind, fields: readonly string[]) => {
      const outcome = await api.readObjects(connectionId, kind, {
        namespace,
        labelSelector,
        fields,
      })
      if (outcome.kind === "refused") throw outcome.error
      return outcome.table
    }
    try {
      const pods = await read(POD_KIND, POD_FIELDS)
      const direct = podGroupsOf(pods, null)
      // A Deployment's Pods are identified by going up to the ReplicaSet's owner.
      const { groups, unresolved } = direct.replicaSetPods
        ? podGroupsOf(
            pods,
            await read(REPLICA_SET_KIND, REPLICA_SET_OWNER_FIELDS),
          )
        : direct
      // Pods whose owning ReplicaSet could not be read may belong to this workload.
      if (direct.replicaSetPods && unresolved.length > 0)
        return { error: "The owners of some matching pods could not be read" }
      return { groups, self: uid, truncated: pods.truncated }
    } catch (cause) {
      return { error: errorText(cause) }
    }
  }

  return [
    {
      id: "create-service",
      label: "Create service…",
      group: "change",
      primary: false,
      changes: true,
      needs: {
        verb: "create",
        on: { group: SERVICE_KIND.group, plural: SERVICE_KIND.plural },
      },
      disabled: reading
        ? "Checking which pods match"
        : uid === ""
          ? readError
            ? `This ${target.kind.kind.toLowerCase()} could not be read`
            : `This ${target.kind.kind.toLowerCase()} has not been read yet`
          : serviceBlocker(object),
      withdraw,
      result: reading
        ? { tone: "progress", text: "Checking which pods match…" }
        : null,
      select: () => {
        round.current += 1
        const current = round.current
        setReading(true)
        void matches().then((found) => {
          if (current !== round.current) return
          setReading(false)
          // Opens with the latest openTool, so that it asks about unfinished input of a tool opened
          // while waiting.
          latest.current.openTool({
            kind: "create",
            resource: SERVICE_KIND,
            start: startService(object, found, editing),
          })
        })
      },
    },
  ]
}
