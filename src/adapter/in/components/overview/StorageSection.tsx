import type { ReactNode } from "react"
import { dayTime } from "@/adapter/in/components/date-time"
import { Elapsed } from "@/adapter/in/components/Elapsed"
import { FieldList } from "@/adapter/in/components/FieldList"
import { Loading } from "@/adapter/in/components/Loading"
import { OverviewSection } from "@/adapter/in/components/overview/OverviewSection"
import { SectionTable } from "@/adapter/in/components/overview/SectionTable"
import { ReadOnlyHint } from "@/adapter/in/components/ReadOnlyHint"
import { RelatedLink } from "@/adapter/in/components/RelatedLink"
import type { OpenRelated } from "@/adapter/in/hooks/useDetailSections"
import type { StorageValue } from "@/adapter/in/hooks/useStorage"
import { Button } from "@/adapter/in/ui/button"
import { StatusDot } from "@/adapter/in/ui/status-dot"
import type { SnapshotLine } from "@/domain/claim-snapshots"
import type { OverviewField } from "@/domain/overview"
import { asOfNote, unreadNote } from "@/domain/read-note"
import type { Check } from "@/domain/references"
import type { LinkedText, RelatedRef } from "@/domain/resource"
import {
  type Claim,
  claimTone,
  locationLines,
  reclaimText,
  storageClassLines,
} from "@/domain/storage"

const plain = (text: string): LinkedText => [{ text }]
const muted = (text: string): LinkedText => [{ text, muted: true }]

// The name of the target read, and the reason if it could not be read. Absent and unreadable are
// kept apart.
const linked = (target: RelatedRef, check: Check): LinkedText[] => [
  [
    { text: target.name, target },
    ...(check.state === "missing" ? [{ text: " (not found)" }] : []),
  ],
  ...(check.state === "unknown"
    ? [muted(unreadNote(`this ${target.kind}`, check.reason))]
    : check.state === "checking"
      ? [muted("Reading…")]
      : []),
]

function fieldsOf(value: Omit<StorageValue, "refresh">): OverviewField[] {
  const { claim, volume, details, storageClass, pods, podsNote, podsReadAt } =
    value
  const field = (label: string, lines: LinkedText[]): OverviewField[] =>
    lines.length > 0 ? [{ label, value: "", lines }] : []
  const reclaim = details ? reclaimText(details.reclaimPolicy) : ""
  return [
    ...field("Requested", [plain(claim.requested || "Not set")]),
    ...field("Capacity", [plain(claim.capacity || "Not reported yet")]),
    ...field(
      "PersistentVolume",
      claim.volume
        ? linked(
            {
              group: "",
              kind: "PersistentVolume",
              namespace: null,
              name: claim.volume,
            },
            volume,
          )
        : [plain("None yet")],
    ),
    ...field("Location", details ? locationLines(details).map(plain) : []),
    ...field(
      "Reclaim policy",
      details
        ? [
            plain(details.reclaimPolicy || "Not set"),
            ...(reclaim ? [plain(reclaim)] : []),
          ]
        : claim.volume && volume.state === "unknown"
          ? [
              plain(
                "Unknown. Deleting this claim may also delete its data, depending on the policy.",
              ),
            ]
          : [],
    ),
    ...field("Access modes", [
      plain(claim.accessModes.join(", ") || "Not set"),
    ]),
    ...field(
      "Storage class",
      claim.storageClass
        ? [
            ...linked(
              {
                group: "storage.k8s.io",
                kind: "StorageClass",
                namespace: null,
                name: claim.storageClass,
              },
              storageClass,
            ),
            ...(storageClass.state === "found"
              ? storageClassLines(storageClass.object).map(plain)
              : []),
          ]
        : [plain(claim.storageClass === null ? "Not set" : "None")],
    ),
    ...field("Pods using it", [
      ...(pods && pods.length > 0
        ? [
            pods.flatMap(({ name, deleting }, at) => [
              ...(at > 0 ? [{ text: ", " }] : []),
              {
                text: name,
                target: {
                  group: "",
                  kind: "Pod",
                  namespace: value.namespace,
                  name,
                },
              },
              ...(deleting ? [{ text: " (terminating)" }] : []),
            ]),
          ]
        : pods && !podsNote
          ? [plain("None found")]
          : []),
      ...(podsNote ? [muted(podsNote)] : []),
      ...(podsReadAt !== null
        ? [muted(asOfNote(dayTime(podsReadAt, Date.now())))]
        : podsNote
          ? []
          : [muted("Reading…")]),
    ]),
  ]
}

// The PersistentVolumeClaim's status and reason, storage backend, expansion and snapshots
export function StorageSection({
  actions,
  usage,
  openRelated,
  ...value
}: Omit<StorageValue, "refresh"> & {
  // Expand, Take snapshot, Read usage
  actions?: ReactNode
  // Measured usage
  usage?: ReactNode
  openRelated: OpenRelated
}) {
  const { claim, expansion, reasons, warning, siblings, template, snapshots } =
    value
  const state = claim.deleting ? "Terminating" : claim.phase || "Unknown"
  const failed = expansion.stage === "failed"
  return (
    <OverviewSection
      id="storage"
      title="Storage"
      summary={state}
      problem={
        failed
          ? "Expansion failed"
          : claim.phase === "Lost"
            ? "Lost"
            : value.volume.state === "missing"
              ? "Volume not found"
              : undefined
      }
      initiallyOpen
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="flex items-center gap-2 font-medium">
          <StatusDot tone={claimTone(claim)} />
          {state}
        </p>
        {actions && <span className="flex flex-wrap gap-2">{actions}</span>}
      </div>
      <div className="mt-1 flex flex-col gap-1 wrap-anywhere">
        {reasons.map((reason) => (
          <p key={reason}>{reason}</p>
        ))}
        {expansion.text && (
          <p className="flex items-start gap-2">
            <StatusDot
              className="mt-1"
              tone={failed ? "failing" : "progressing"}
            />
            <span className="min-w-0">
              {expansion.text}
              {expansion.message && (
                <span className="block text-muted-foreground">
                  {expansion.message}
                </span>
              )}
            </span>
          </p>
        )}
        {warning && (
          <p>
            Last warning, {warning.lastSeen} ago: {warning.reason}:{" "}
            {warning.message}
          </p>
        )}
      </div>
      <div className="mt-2">
        <FieldList fields={fieldsOf(value)} openRelated={openRelated} />
      </div>
      {usage}
      {template && siblings && (
        <Siblings
          {...{ template, siblings, openRelated }}
          namespace={value.namespace}
          own={claim.name}
        />
      )}
      {snapshots && (
        <Snapshots
          {...snapshots}
          namespace={value.namespace}
          readOnly={value.readOnly}
          openRelated={openRelated}
        />
      )}
    </OverviewSection>
  )
}

function Siblings({
  template,
  siblings,
  namespace,
  own,
  openRelated,
}: Pick<StorageValue, "namespace"> & {
  template: NonNullable<StorageValue["template"]>
  siblings: NonNullable<StorageValue["siblings"]>
  // The name of the open PersistentVolumeClaim
  own: string
  openRelated: OpenRelated
}) {
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <h4 className="font-medium">Claims from the same template</h4>
      <p>
        StatefulSet{" "}
        <RelatedLink
          target={{
            group: "apps",
            kind: "StatefulSet",
            namespace,
            name: template.set,
          }}
          openRelated={openRelated}
        >
          {template.set}
        </RelatedLink>{" "}
        asks for {template.size || "an unknown size"} in its template{" "}
        {template.template}. Expanding a claim does not change the template.
      </p>
      {siblings.claims ? (
        <SectionTable
          label="Claims from the same template"
          columns={[
            {
              name: "Claim",
              cell: ({ name }: Claim) =>
                name === own ? (
                  `${name} (this claim)`
                ) : (
                  <RelatedLink
                    target={{
                      group: "",
                      kind: "PersistentVolumeClaim",
                      namespace,
                      name,
                    }}
                    openRelated={openRelated}
                  >
                    {name}
                  </RelatedLink>
                ),
            },
            {
              name: "Status",
              cell: ({ phase, deleting }) =>
                deleting ? "Terminating" : phase || "Unknown",
            },
            { name: "Requested", cell: ({ requested }) => requested || "—" },
            { name: "Capacity", cell: ({ capacity }) => capacity || "—" },
          ]}
          rows={siblings.claims}
          rowKey={({ name }) => name}
        />
      ) : (
        !siblings.note && <Loading label="Reading PersistentVolumeClaims…" />
      )}
      {siblings.note && (
        <p className="text-muted-foreground">{siblings.note}</p>
      )}
    </div>
  )
}

const READY = (ready: boolean | null) =>
  ready === null ? "Not reported" : ready ? "Yes" : "No"

function Snapshots({
  lines,
  note,
  readAt,
  restored,
  restore,
  namespace,
  readOnly,
  openRelated,
}: NonNullable<StorageValue["snapshots"]> & {
  namespace: string
  readOnly: boolean
  openRelated: OpenRelated
}) {
  return (
    <div className="mt-3 flex flex-col gap-1.5">
      <h4 className="font-medium">Snapshots</h4>
      {restored.map((target) => (
        <p key={target.name}>
          Created{" "}
          <RelatedLink target={target} openRelated={openRelated}>
            {target.name}
          </RelatedLink>{" "}
          from a snapshot of this claim.
        </p>
      ))}
      {lines === null ? (
        !note && <Loading label="Reading VolumeSnapshots…" />
      ) : lines.length > 0 ? (
        <SectionTable
          label="Snapshots"
          columns={[
            {
              name: "Snapshot",
              wrap: "wide",
              cell: ({ name, className, earlier, error }: SnapshotLine) => (
                <>
                  <RelatedLink
                    target={{
                      group: "snapshot.storage.k8s.io",
                      kind: "VolumeSnapshot",
                      namespace,
                      name,
                    }}
                    openRelated={openRelated}
                  >
                    {name}
                  </RelatedLink>
                  {className && (
                    <div className="text-muted-foreground">{className}</div>
                  )}
                  {earlier && (
                    <div>Taken from an earlier claim with this name</div>
                  )}
                  {error && (
                    <div className="text-destructive">Error: {error}</div>
                  )}
                </>
              ),
            },
            {
              name: "Taken",
              cell: ({ created }) => <Elapsed at={created} />,
            },
            { name: "Ready to use", cell: ({ ready }) => READY(ready) },
            { name: "Restore size", cell: ({ size }) => size || "—" },
            {
              name: "Restore",
              cell: (line) => (
                <ReadOnlyHint readOnly={readOnly}>
                  <Button
                    variant="outline"
                    size="xs"
                    aria-label={`Restore to new PVC from ${line.name}`}
                    disabled={readOnly}
                    focusableWhenDisabled={readOnly}
                    onClick={() => restore(line)}
                  >
                    Restore to new PVC…
                  </Button>
                </ReadOnlyHint>
              ),
            },
          ]}
          rows={lines}
          rowKey={({ key }) => key}
        />
      ) : (
        !note && <p>No VolumeSnapshot of this claim was found.</p>
      )}
      {note && <p className="text-muted-foreground">{note}</p>}
      {readAt !== null && lines !== null && (
        <p className="text-xs text-muted-foreground">
          {asOfNote(dayTime(readAt, Date.now()))}
        </p>
      )}
    </div>
  )
}
