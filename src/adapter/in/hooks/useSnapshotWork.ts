import { useMemo, useState } from "react"
import { objectReader } from "@/adapter/in/hooks/object-reader"
import type {
  DetailWorkContext,
  DetailWorkFrame,
} from "@/adapter/in/hooks/useDetailWorks"
import { useRead } from "@/adapter/in/hooks/useRead"
import {
  classChoices,
  deletionPolicyText,
  SNAPSHOT_CLASS_FIELDS,
  SNAPSHOT_GROUP,
  type SnapshotClass,
  snapshotName,
  startSnapshot,
} from "@/domain/claim-snapshots"
import { cappedNote, unreadNote } from "@/domain/read-note"

export interface SnapshotWork extends DetailWorkFrame {
  claim: string
  name: string
  onNameChange: (name: string) => void
  // Selectable classes. null before reading finishes and when they are to be written by hand.
  classes: readonly SnapshotClass[] | null
  reading: boolean
  className: string
  onClassNameChange: (name: string) => void
  // What to know to decide on a class.
  notes: string[]
  // Deletion policy of the selected class. Empty before a class is selected.
  policy: string
  // Reason it cannot proceed. null if it can.
  blocked: string | null
  onOpen: () => void
}

// Work screen for choosing the name and class of a VolumeSnapshot. Creates nothing here and passes
// the body to the add-resource pane. Classes are read once on open. If unreadable, the name is
// written by hand (no matching class is guessed).
export function useSnapshotWork(
  context: DetailWorkContext,
): SnapshotWork | null {
  const { target, storage, open, active, kinds, reconnects, brief } = context
  const shown = open === "snapshot"
  const classKind =
    kinds.find(
      ({ group, kind }) =>
        group === SNAPSHOT_GROUP && kind === "VolumeSnapshotClass",
    ) ?? null
  const { value, loading } = useRead(
    shown && classKind
      ? async () => ({
          kind: "read" as const,
          readAt: Date.now(),
          ...(await objectReader(context).many(classKind, {
            fields: SNAPSHOT_CLASS_FIELDS,
          })),
        })
      : null,
    {
      key: context.connectionId,
      every: "open",
      active,
      reloads: reconnects,
    },
  )
  // null means the user has not chosen yet.
  const [name, setName] = useState<string | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const claim = storage?.claim.name ?? ""
  // On every open, uses a name with that time.
  const suggested = useMemo(
    () => (shown ? snapshotName(claim, new Date()) : ""),
    [shown, claim],
  )
  const snapshots = storage?.snapshots
  if (!snapshots?.kind || !target.namespace) return null
  const { kind, driver } = snapshots
  const namespace = target.namespace

  const items = value?.items ?? null
  const matching = items && classChoices(items, driver)
  // When a cut-off list has no matching class, one may be in the rest.
  const classes =
    matching && (matching.length > 0 || !value?.truncated) ? matching : null
  const reading = classKind !== null && (loading || !value)
  // If the driver is unknown, a class whose compatibility is not verified is not preselected.
  const initial = driver ? (classes?.[0]?.name ?? "") : ""
  const className = (chosen ?? initial).trim()
  const picked = classes?.find((entry) => entry.name === className)
  const typedName = (name ?? suggested).trim()
  // Reason it cannot proceed even after fixing fields. Shown in the body too, not only in the
  // disabled button's description.
  const stuck =
    snapshots.blocker ??
    (!reading && classes?.length === 0
      ? driver
        ? `No VolumeSnapshotClass uses the driver ${driver}`
        : "This cluster has no VolumeSnapshotClass"
      : null)
  const blocked =
    stuck ??
    (reading
      ? "Reading VolumeSnapshotClasses"
      : typedName === ""
        ? "Enter a name first"
        : className === ""
          ? `${classes ? "Choose" : "Enter"} a VolumeSnapshotClass first`
          : null)
  const reset = () => {
    setName(null)
    setChosen(null)
  }
  return {
    title: "Take snapshot",
    dirty: name !== null || chosen !== null,
    discard: reset,
    claim,
    name: name ?? suggested,
    onNameChange: setName,
    classes,
    reading,
    className: chosen ?? className,
    onClassNameChange: setChosen,
    notes: [
      ...(stuck ? [`${stuck}.`] : []),
      ...(!classKind
        ? [
            "This cluster does not list the kind VolumeSnapshotClass. Enter the name of a class whose driver manages this volume.",
          ]
        : value?.error
          ? [
              unreadNote("VolumeSnapshotClasses", brief(value.error)),
              "Whether a class matches this volume can't be checked. Enter the name of a class whose driver manages it.",
            ]
          : value?.truncated
            ? [cappedNote("VolumeSnapshotClasses")]
            : []),
      ...(driver
        ? [`This volume is managed by ${driver}.`]
        : [
            "The driver of this volume could not be determined.",
            ...(classes?.length
              ? [
                  "Whether a class matches this volume was not checked. Choose one whose driver manages it.",
                ]
              : []),
          ]),
    ],
    policy:
      className === "" ? "" : deletionPolicyText(picked?.deletionPolicy ?? ""),
    blocked,
    onOpen: () => {
      if (blocked) return
      reset()
      context.closeWork()
      context.openTool({
        kind: "create",
        resource: kind,
        start: startSnapshot(kind, {
          claim,
          namespace,
          name: typedName,
          className,
        }),
      })
    },
  }
}
