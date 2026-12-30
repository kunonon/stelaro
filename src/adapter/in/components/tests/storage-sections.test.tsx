import { cleanup, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { StorageSection } from "@/adapter/in/components/overview/StorageSection"
import { VolumesSection } from "@/adapter/in/components/overview/VolumesSection"
import type { VolumesValue } from "@/adapter/in/hooks/usePodVolumes"
import type { StorageValue } from "@/adapter/in/hooks/useStorage"
import { expansionOf } from "@/domain/claim-expansion"
import type { VolumeLine } from "@/domain/pod-volumes"
import { claimOf } from "@/domain/storage"

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const line = (extra: Partial<VolumeLine> = {}): VolumeLine => ({
  key: "store",
  volume: "store",
  claim: "data",
  status: "Bound",
  tone: null,
  missing: false,
  volumeMissing: false,
  volumeName: "pv1",
  volumeNote: "",
  accessModes: ["ReadWriteOnce"],
  attached: "n2",
  ...extra,
})
const showVolumes = (extra: Partial<VolumesValue> = {}) =>
  render(
    <VolumesSection
      namespace="shop"
      lines={[line()]}
      troubles={[]}
      nodes={null}
      nodesNote=""
      notes={[]}
      readAt={1}
      placeKinds={["Attachments"]}
      placesReadAt={1}
      openRelated={() => null}
      {...extra}
    />,
  )

it("Volumes shows attachment to another Node in heading and text, with the time of only what was read", () => {
  showVolumes({
    lines: [line(), line({ key: "ro", volume: "ro" })],
    troubles: [
      {
        claim: "data",
        lines: [[{ text: "pv1 is attached to n2, but this Pod is on n1." }]],
      },
    ],
  })
  screen.getByText("Attachment problem")
  screen.getByText("pv1 is attached to n2, but this Pod is on n1.")
  screen.getByText(/^Attachments read at /)
  expect(screen.queryByText(/Nodes/)).toBeNull()
})

it("Volumes shows in the heading when a PVC or PV is missing", () => {
  showVolumes({ lines: [line({ missing: true })] })
  screen.getByText("Claim not found")
  cleanup()
  showVolumes({ lines: [line({ volumeMissing: true })] })
  screen.getByText("Volume not found")
})

it("Volumes lists, for a Pod with no Node, the conditions and matching Nodes' Ready, cordon and taints", () => {
  const node = {
    name: "n1",
    ready: "Not ready" as const,
    cordoned: true,
    taints: ["gpu=true:NoSchedule"],
    labels: {},
    fits: ["data"],
  }
  const conditions = [{ claim: "data", text: "zone=a" }]
  showVolumes({ nodes: { conditions, rows: [node] } })
  screen.getByText("data needs a node with zone=a")
  const table = screen.getAllByRole("table")[1]
  expect(
    within(table)
      .getAllByRole("columnheader")
      .map(({ textContent }) => textContent),
  ).toEqual(["Node", "Ready", "Scheduling", "Taints"])
  expect(
    within(table)
      .getAllByRole("cell")
      .map(({ textContent }) => textContent),
  ).toEqual(["n1", "Not ready", "Cordoned", "gpu=true:NoSchedule"])
  cleanup()
  showVolumes({
    nodes: {
      conditions: [...conditions, { claim: "logs", text: "zone=b" }],
      rows: [node],
    },
  })
  screen.getByRole("columnheader", { name: "Meets" })
  screen.getByText("No node meets all of these.")
})

const pvc = (requested: string, status: object = {}, name = "data-db-0") => ({
  metadata: { name, uid: name },
  spec: {
    resources: { requests: { storage: requested } },
    volumeName: "pv1",
  },
  status: { phase: "Bound", capacity: { storage: "10Gi" }, ...status },
})
const showStorage = (object: object, extra: Partial<StorageValue> = {}) =>
  render(
    <StorageSection
      claim={claimOf(object)}
      namespace="shop"
      expansion={expansionOf(object)}
      reasons={[]}
      warning={null}
      volume={{ state: "unknown", reason: "forbidden" }}
      details={null}
      storageClass={{ state: "unchecked" }}
      pods={[]}
      podsNote=""
      podsReadAt={1}
      template={null}
      templateGap=""
      siblings={null}
      expandBlocker={null}
      snapshots={null}
      readOnly={false}
      openRelated={() => null}
      {...extra}
    />,
  )

it("Storage shows expansion failure and a missing PV in the heading, and writes no rules for the missing PV", () => {
  const reclaim = /^Unknown\. Deleting this claim may also delete its data/
  showStorage(
    pvc("20Gi", {
      allocatedResourceStatuses: { storage: "ControllerResizeInfeasible" },
    }),
  )
  screen.getByText("Expansion failed")
  screen.getByText(reclaim)
  cleanup()
  showStorage(pvc("10Gi"), { volume: { state: "missing" } })
  screen.getByText("Volume not found")
  expect(screen.queryByText(reclaim)).toBeNull()
})

it("Storage lists requests and capacity of same-template PVCs and shows snapshot errors in words", () => {
  const snapshot = {
    key: "s1",
    name: "s1",
    created: "2026-12-01T00:00:00Z",
    ready: false,
    size: "",
    className: "csi",
    error: "quota exceeded",
    earlier: false,
  }
  showStorage(pvc("20Gi"), {
    template: { set: "db", template: "data", size: "10Gi" },
    siblings: {
      claims: [claimOf(pvc("20Gi")), claimOf(pvc("10Gi", {}, "data-db-1"))],
      note: "",
    },
    snapshots: {
      kind: null,
      lines: [snapshot],
      readAt: 1,
      note: "",
      driver: "d1",
      blocker: null,
      restored: [],
      restore: () => {},
    },
  })
  const [siblings] = screen.getAllByRole("table")
  expect(
    within(siblings)
      .getAllByRole("cell")
      .map(({ textContent }) => textContent),
  ).toEqual([
    ...["data-db-0 (this claim)", "Bound", "20Gi", "10Gi"],
    ...["data-db-1", "Bound", "10Gi", "10Gi"],
  ])
  screen.getByText("Error: quota exceeded")
})
