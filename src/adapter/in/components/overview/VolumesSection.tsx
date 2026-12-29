import type { ReactNode } from "react"
import { dayTime } from "@/adapter/in/components/date-time"
import { LinkedLine } from "@/adapter/in/components/LinkedLine"
import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { VolumesValue } from "@/adapter/in/hooks/usePodVolumes"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import { plural } from "@/domain/plural"
import type { NodeFit, VolumeLine } from "@/domain/pod-volumes"

// The PersistentVolumeClaims a Pod uses, the Node they are attached to and what can block startup
export function VolumesSection({
  namespace,
  lines,
  troubles,
  nodes,
  nodesNote,
  notes,
  readAt,
  placeKinds,
  placesReadAt,
  actions,
  usage,
  openRelated,
}: Omit<VolumesValue, "refresh"> & {
  // Read usage
  actions?: ReactNode
  // Measured usage
  usage?: ReactNode
  openRelated: OpenRelated
}) {
  const claims = new Set(lines.map(({ claim }) => claim)).size
  return (
    <OverviewSection
      id="volumes"
      title="Volumes"
      summary={plural(claims, "claim")}
      readAt={readAt}
      problem={
        troubles.length > 0
          ? "Attachment problem"
          : lines.some(({ missing }) => missing)
            ? "Claim not found"
            : lines.some(({ volumeMissing }) => volumeMissing)
              ? "Volume not found"
              : undefined
      }
      initiallyOpen
    >
      <SectionTable
        label="Volumes"
        columns={[
          {
            name: "Volume",
            wrap: "narrow",
            cell: ({ volume }: VolumeLine) => (
              <div className="min-w-20">{volume}</div>
            ),
          },
          {
            name: "Claim",
            wrap: "narrow",
            cell: ({ claim }) => (
              <div className="min-w-28">
                <RelatedLink
                  target={{
                    group: "",
                    kind: "PersistentVolumeClaim",
                    namespace,
                    name: claim,
                  }}
                  openRelated={openRelated}
                >
                  {claim}
                </RelatedLink>
              </div>
            ),
          },
          {
            name: "Status",
            wrap: "narrow",
            cell: ({ status, tone }) => (
              <span className="inline-flex min-w-16 items-center gap-1.5">
                {tone && <StatusDot tone={tone} />}
                {status}
              </span>
            ),
          },
          {
            name: "PersistentVolume",
            wrap: "narrow",
            cell: ({ volumeName, volumeNote }) => (
              <div className="min-w-32">
                {volumeName ? (
                  <RelatedLink
                    target={{
                      group: "",
                      kind: "PersistentVolume",
                      namespace: null,
                      name: volumeName,
                    }}
                    openRelated={openRelated}
                  >
                    {volumeName}
                  </RelatedLink>
                ) : (
                  "—"
                )}
                {volumeNote && (
                  <div className="text-muted-foreground">{volumeNote}</div>
                )}
              </div>
            ),
          },
          {
            name: "Access modes",
            cell: ({ accessModes }) =>
              accessModes.length === 0
                ? "—"
                : accessModes.map((mode) => <div key={mode}>{mode}</div>),
          },
          {
            name: "Attached to",
            wrap: "narrow",
            cell: ({ attached }) => <div className="min-w-24">{attached}</div>,
          },
        ]}
        rows={lines}
        rowKey={({ key }) => key}
      />
      {actions && <div className="mt-2 flex flex-wrap gap-2">{actions}</div>}
      {usage}
      {troubles.map(({ claim, lines }) => (
        <div key={claim} className="mt-2 wrap-anywhere">
          {lines.map((line, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rebuilt on every re-read, never reordered
            <p key={at}>
              <LinkedLine line={line} openRelated={openRelated} />
            </p>
          ))}
        </div>
      ))}
      {nodes && <Nodes {...nodes} note={nodesNote} openRelated={openRelated} />}
      <div className="mt-1.5 flex flex-col gap-1 text-muted-foreground wrap-anywhere">
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
        {placesReadAt !== null && placeKinds.length > 0 && (
          <p className="text-xs">
            {placeKinds.join(" and ")} read at{" "}
            {dayTime(placesReadAt, Date.now())}.
          </p>
        )}
      </div>
    </OverviewSection>
  )
}

// For a Pod with no Node decided, the Nodes matching the PersistentVolume's conditions. It does not
// say whether the Pod can be placed.
function Nodes({
  conditions,
  rows,
  note,
  openRelated,
}: NonNullable<VolumesValue["nodes"]> & {
  note: string
  openRelated: OpenRelated
}) {
  const several = conditions.length > 1
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <h4 className="font-medium">Nodes that the volumes allow</h4>
      {conditions.map(({ claim, text }) => (
        <p key={claim} className="wrap-anywhere">
          {claim} needs a node with {text}
        </p>
      ))}
      {rows === null ? (
        !note && <Loading label="Reading nodes…" />
      ) : rows.length === 0 ? (
        !note && <p>No node meets {several ? "any of these" : "this"}.</p>
      ) : (
        <>
          {several && rows[0].fits.length < conditions.length && !note && (
            <p>No node meets all of these.</p>
          )}
          <SectionTable
            label="Nodes that the volumes allow"
            columns={[
              {
                name: "Node",
                cell: ({ name }: NodeFit) => (
                  <RelatedLink
                    target={{ group: "", kind: "Node", namespace: null, name }}
                    openRelated={openRelated}
                  >
                    {name}
                  </RelatedLink>
                ),
              },
              ...(several
                ? [
                    {
                      name: "Meets",
                      wrap: "narrow" as const,
                      cell: ({ fits }: NodeFit) => (
                        <div className="min-w-24">{fits.join(", ")}</div>
                      ),
                    },
                  ]
                : []),
              { name: "Ready", cell: ({ ready }) => ready },
              {
                name: "Scheduling",
                cell: ({ cordoned }) => (cordoned ? "Cordoned" : "Enabled"),
              },
              {
                name: "Taints",
                wrap: "wide",
                cell: ({ taints }) =>
                  taints.length === 0
                    ? "None"
                    : taints.map((taint) => <div key={taint}>{taint}</div>),
              },
            ]}
            rows={rows}
            rowKey={({ name }) => name}
          />
        </>
      )}
      {note && <p className="text-muted-foreground">{note}</p>}
      <p className="text-muted-foreground">
        CPU, memory, and other scheduling rules are not checked here.
      </p>
    </div>
  )
}
