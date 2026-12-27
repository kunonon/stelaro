import { useRef, useState } from "react"
import { heldRefusals } from "@/adapter/in/hooks/held-refusals"
import { objectReader } from "@/adapter/in/hooks/object-reader"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useRead } from "@/adapter/in/hooks/useRead"
import { isRunning } from "@/domain/disk-usage"
import {
  EXPORTER_FIELDS,
  type Exporter,
  exporterOf,
  extendedAmounts,
  type Gpu,
  gpuGap,
  usesNvidia,
} from "@/domain/gpu"
import { record, text } from "@/domain/json"
import { uidOf } from "@/domain/overview"
import { isSameKind, POD_KIND } from "@/domain/resource"

interface Shown {
  gpus: Gpu[]
  // Reason utilization cannot be shown. Empty if it is shown.
  gap: string
}

// Extended resources reserved by the Pod, and for NVIDIA GPUs the values of the dcgm-exporter on
// the same Node. null for a Pod with neither.
export function useGpuUsage(context: DetailContext) {
  const {
    api,
    connectionId,
    target: { kind, namespace, name },
    object,
    live,
    reconnects,
    refusals,
    isOpen,
    brief,
  } = context
  const isPod = isSameKind(kind, POD_KIND)
  const amounts = isPod ? extendedAmounts(object) : []
  const node = text(record(record(object).spec).nodeName)
  const key = JSON.stringify([connectionId, uidOf(object), node])
  // The exporter that was found. It is not looked up again while it can be read.
  const known = useRef<{ key: string; exporter: Exporter } | null>(null)

  // On a Node without the exporter, does not keep reading the list.
  const [absent, setAbsent] = useState(false)

  const read = async (): Promise<Shown> => {
    const without = (gap: string) => ({ gpus: [], gap })
    let exporter = known.current?.key === key ? known.current.exporter : null
    if (!exporter) {
      const pods = await objectReader(context).many(POD_KIND, {
        fieldSelector: `spec.nodeName=${node}`,
        fields: EXPORTER_FIELDS,
      })
      if (!pods.items)
        return without(`could not look for dcgm-exporter: ${brief(pods.error)}`)
      exporter = exporterOf(pods.items)
      setAbsent(!exporter)
      if (!exporter)
        return without(
          pods.truncated
            ? "dcgm-exporter was not found in the part of the pods that was read"
            : "no running dcgm-exporter pod was found on this node",
        )
      known.current = { key, exporter }
    }
    const { namespace: from, name: pod } = exporter
    const found = exporter
    const outcome = await heldRefusals(refusals, reconnects)(
      `get pods/proxy ${from}/${pod}`,
      () =>
        api.gpuUsage(connectionId, found, { namespace: namespace ?? "", name }),
    )
    if (outcome.kind === "refused") {
      // Looks for the recreated exporter next time.
      known.current = null
      return without(`could not read ${from}/${pod}: ${brief(outcome.error)}`)
    }
    return { gpus: outcome.gpus, gap: gpuGap(outcome) }
  }
  const usage = useRead(
    usesNvidia(amounts) &&
      node !== "" &&
      isRunning(object) &&
      isOpen("resources", true)
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          ...(await read()),
        })
      : null,
    // The exporter collects values every 30 seconds by default.
    {
      key,
      every: absent ? "open" : "30s",
      active: live,
      reloads: reconnects,
    },
  )
  return amounts.length > 0
    ? {
        amounts,
        gpus: usage.value?.gpus ?? [],
        gap: usage.value?.gap ?? "",
        loading: usage.loading && usage.value === null,
        refresh: () => {
          refusals.clear()
          usage.refresh()
        },
      }
    : null
}

export type GpuUsageValue = NonNullable<ReturnType<typeof useGpuUsage>>
