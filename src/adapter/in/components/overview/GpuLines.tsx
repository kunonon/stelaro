import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type { GpuUsageValue } from "@/adapter/in/hooks/useGpuUsage"
import { Meter } from "@/adapter/in/ui/meter"
import type { Gpu } from "@/domain/gpu"
import { formatMemory } from "@/domain/usage"

const MEBIBYTE = 1024 * 1024

function Share({
  label,
  share,
  text,
}: {
  label: string
  share: number
  text: string
}) {
  return (
    <span className="inline-flex items-center gap-2">
      <Meter aria-label={label} aria-valuetext={text} fill={share} />
      <span aria-hidden="true" className="tabular-nums">
        {text}
      </span>
    </span>
  )
}

function Memory({ gpu: { gpu, used, free } }: { gpu: Gpu }) {
  if (used === null) return "—"
  const text = formatMemory(used * MEBIBYTE)
  return free === null || used + free === 0 ? (
    text
  ) : (
    <Share
      label={`Memory of GPU ${gpu}`}
      share={used / (used + free)}
      text={`${text} of ${formatMemory((used + free) * MEBIBYTE)}`}
    />
  )
}

// The number of extended resources a Pod reserved, and the GPU utilization read from dcgm-exporter
export function GpuLines({
  amounts,
  gpus,
  gap,
  loading,
}: Omit<GpuUsageValue, "refresh">) {
  return (
    <div className="mt-2 flex flex-col gap-1.5 wrap-anywhere">
      <SectionTable
        label="Extended resources"
        columns={[
          { name: "Container", cell: ({ container }) => container },
          { name: "Extended resource", cell: ({ resource }) => resource },
          {
            name: "Count",
            cell: ({ amount }) => amount.toLocaleString("en-US"),
          },
        ]}
        rows={amounts}
        rowKey={({ container, resource }) => `${container} ${resource}`}
      />
      {loading && <Loading label="Reading GPU usage…" />}
      {gap && (
        <p className="text-muted-foreground">
          {`GPU usage is not available: ${gap}.`}
        </p>
      )}
      {gpus.length > 0 && (
        <SectionTable
          label="GPU usage"
          columns={[
            {
              name: "GPU",
              cell: ({ gpu, instance }) =>
                instance ? `${gpu} (MIG ${instance})` : gpu,
            },
            { name: "Model", cell: ({ model }) => model || "—" },
            { name: "Container", cell: ({ container }) => container || "—" },
            {
              name: "Utilization",
              cell: ({ gpu, utilization }) =>
                utilization === null ? (
                  "—"
                ) : (
                  <Share
                    label={`Utilization of GPU ${gpu}`}
                    share={utilization / 100}
                    text={`${Math.round(utilization)}%`}
                  />
                ),
            },
            { name: "Memory", cell: (gpu) => <Memory gpu={gpu} /> },
          ]}
          rows={gpus}
          rowKey={({ gpu, instance, container }) =>
            `${gpu} ${instance} ${container}`
          }
        />
      )}
    </div>
  )
}
