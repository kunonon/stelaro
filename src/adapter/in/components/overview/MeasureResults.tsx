import { useId } from "react"
import { dayTime } from "@/adapter/in/components/date-time"
import { Loading } from "@/adapter/in/components/Loading"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import type {
  ClaimUsageLine,
  MeasuresValue,
} from "@/adapter/in/hooks/useMeasures"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { withLead } from "@/domain/container-run"
import { THROTTLING_SECONDS } from "@/domain/cpu-throttling"

const at = (time: number) => dayTime(time, Date.now())

// The share of time each container was throttled by its CPU limit
export function ThrottlingLines({
  throttling,
}: {
  throttling: MeasuresValue["throttling"]
}) {
  return (
    <div role="status" className="wrap-anywhere">
      {throttling.map(({ container, busy, value }) =>
        busy || value ? (
          <div key={container} className="mt-2">
            <p className="font-medium">CPU throttling of {container}</p>
            {busy ? (
              <Loading
                label={
                  busy === "stopping"
                    ? "Stopping the measurement…"
                    : `Measuring for ${THROTTLING_SECONDS} seconds…`
                }
              />
            ) : (
              value &&
              (value.error ? (
                <p>{withLead("Can't measure", value.error)}</p>
              ) : (
                <>
                  <p>{value.recent}</p>
                  {value.total && <p>{value.total}</p>}
                  <p className="text-xs text-muted-foreground">
                    Measured over {THROTTLING_SECONDS} seconds until{" "}
                    {at(value.at)}. Load at other times is not included, and the
                    measurement itself uses a little CPU.
                  </p>
                </>
              ))
            )}
          </div>
        ) : null,
      )}
    </div>
  )
}

// The sizes of the writable layer, logs and emptyDir as measured by the kubelet. Tells the user how
// strong a permission is needed before the press.
export function DiskLines({
  disk,
}: {
  disk: NonNullable<MeasuresValue["disk"]>
}) {
  const { busy, value } = disk
  const lines = busy ? null : value?.lines
  return (
    <div className="mt-2 flex flex-col gap-1.5 wrap-anywhere">
      <p className="text-xs text-muted-foreground">
        Read disk usage asks the kubelet and needs get on nodes/proxy. That
        permission also allows running commands in any container on the node.
      </p>
      <p role="status" className="empty:-mb-1.5">
        {busy ? (
          <Loading label="Reading disk usage…" />
        ) : (
          value &&
          (value.error
            ? `Could not read disk usage: ${value.error}`
            : `Disk usage read at ${at(value.at)}. Pod total: ${value.lines?.total}.`)
        )}
      </p>
      {lines && (
        <SectionTable
          label="Disk usage"
          columns={[
            { name: "Container", cell: ({ name }) => name },
            { name: "Writable layer", cell: ({ writable }) => writable },
            { name: "Logs", cell: ({ logs }) => logs },
            { name: "Requests", cell: ({ request }) => request },
            { name: "Limits", cell: ({ limit }) => limit },
          ]}
          rows={lines.containers}
          rowKey={({ name }) => name}
        />
      )}
      {lines && lines.emptyDirs.length > 0 && (
        <SectionTable
          label="emptyDir usage"
          columns={[
            { name: "emptyDir", cell: ({ name }) => name },
            { name: "Used", cell: ({ used }) => used },
            { name: "Size limit", cell: ({ limit }) => limit },
          ]}
          rows={lines.emptyDirs}
          rowKey={({ name }) => name}
        />
      )}
    </div>
  )
}

// The field for choosing which Pod to measure when 2 or more Pods use the PersistentVolumeClaim.
// Placed next to the Read usage button.
export function ClaimPodSelect({
  usage: { busy, pods, pod, onPodChange },
}: {
  usage: MeasuresValue["usage"]
}) {
  const id = useId()
  if (pods.length < 2) return null
  return (
    <span className="flex flex-wrap items-center gap-2">
      <label htmlFor={id} className="text-muted-foreground">
        Read from pod
      </label>
      <NativeSelect
        id={id}
        size="sm"
        value={pod}
        disabled={busy !== ""}
        onChange={(event) => onPodChange(event.target.value)}
      >
        {pods.map((name) => (
          <NativeSelectOption key={name} value={name}>
            {name}
          </NativeSelectOption>
        ))}
      </NativeSelect>
    </span>
  )
}

// The values measured with df on the PersistentVolumeClaim's mount point
export function ClaimUsageLines({ usage }: { usage: MeasuresValue["usage"] }) {
  const { busy, value } = usage
  return (
    <div className="mt-2 flex flex-col gap-1.5 wrap-anywhere">
      <p role="status" className="empty:-mb-1.5">
        {busy ? (
          <Loading
            label={
              busy === "running"
                ? "Reading usage…"
                : "Stopping it in the container…"
            }
          />
        ) : (
          value &&
          (value.error
            ? withLead("Can't measure", value.error)
            : `Usage read in pod ${value.pod} at ${at(value.at)}.`)
        )}
      </p>
      {!busy && value && value.lines.length > 0 && (
        <>
          <SectionTable
            label="Usage"
            columns={[
              { name: "Claim", wrap: "narrow", cell: ({ claim }) => claim },
              {
                name: "Used",
                wrap: "wide",
                cell: ({ used, error }: ClaimUsageLine) =>
                  error ? withLead("Can't measure", error) : used,
              },
              { name: "Inodes used", cell: ({ inodes }) => inodes || "—" },
              {
                name: "Mounted at",
                wrap: "narrow",
                cell: ({ path, container }) =>
                  path ? (
                    <div className="min-w-24">
                      {path} in {container}
                    </div>
                  ) : (
                    "—"
                  ),
              },
            ]}
            rows={value.lines}
            rowKey={({ claim }) => claim}
          />
          <p className="text-xs text-muted-foreground">
            These are the values of the file system behind the mount. A hostPath
            or local volume shows the whole disk of the node.
          </p>
        </>
      )}
    </div>
  )
}
