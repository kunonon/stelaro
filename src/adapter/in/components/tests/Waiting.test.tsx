import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps, ReactElement } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { ForecastList } from "@/adapter/in/components/ForecastList"
import { HelmReleases } from "@/adapter/in/components/HelmReleases"
import { ManifestReview } from "@/adapter/in/components/ManifestReview"
import { FieldExamples } from "@/adapter/in/components/manifest/FieldExamples"
import { NodeTerminal } from "@/adapter/in/components/NodeTerminal"
import {
  ClaimUsageLines,
  DiskLines,
  ThrottlingLines,
} from "@/adapter/in/components/overview/MeasureResults"
import { QueueSection } from "@/adapter/in/components/overview/QueueSection"
import { ReferencesSection } from "@/adapter/in/components/overview/ReferencesSection"
import { PodPorts } from "@/adapter/in/components/PodPorts"
import { PublishedHosts } from "@/adapter/in/components/PublishedHosts"
import { ResourceKindList } from "@/adapter/in/components/ResourceKindList"
import { TerminalPanel } from "@/adapter/in/components/TerminalPanel"
import { CompareManifestTool } from "@/adapter/in/components/tools/CompareManifestTool"
import { MissingPermissionsTool } from "@/adapter/in/components/tools/MissingPermissionsTool"
import { TemporaryPodTool } from "@/adapter/in/components/tools/TemporaryPodTool"
import { DebugWork } from "@/adapter/in/components/works/DebugWork"
import { EvidenceWork } from "@/adapter/in/components/works/EvidenceWork"
import { TrialWork } from "@/adapter/in/components/works/TrialWork"

// Displays while waiting for an answer. Each uses the shared loading indicator and says what it is
// waiting for.
vi.mock("@/adapter/in/ui/code-editor", () => ({ CodeEditor: () => null }))
vi.mock("@/adapter/in/ui/terminal", () => ({ Terminal: () => null }))
// The diff component never arrives
vi.mock("@/adapter/in/ui/diff-viewer", () => new Promise(() => {}))
afterEach(cleanup)

// Pass only what the trial value needs
const props = <T,>(value: unknown) => value as T
const waitingFor = (label: string) => {
  const status = screen
    .getAllByRole("status")
    .find(({ textContent, children }) =>
      Boolean(textContent?.startsWith(label) && children.length > 0),
    )
  expect(status, label).toBeTruthy()
  return status as HTMLElement
}
const isDisabled = (name: string) => {
  const button = screen.getByRole("button", { name })
  return (
    button.getAttribute("aria-disabled") === "true" ||
    button.hasAttribute("disabled")
  )
}

it("matching local YAML shows the done count without announcing it and can be cancelled", () => {
  const cancel = vi.fn()
  const page = (comparison: object) => (
    <CompareManifestTool
      {...props<ComponentProps<typeof CompareManifestTool>>({
        text: "a: 1",
        files: { errors: [], reading: false },
        comparison: {
          problems: [],
          blocked: null,
          count: 100,
          comparing: null,
          cancelled: false,
          result: null,
          compare: () => {},
          cancel,
          ...comparison,
        },
      })}
    />
  )
  const { rerender } = render(page({ comparing: { done: 34, total: 100 } }))
  waitingFor("Comparing…")
  // Cancel comes before Compare so that a repeated click does not hit it (the position of Compare
  // does not shift)
  const names = screen.getAllByRole("button").map((one) => one.textContent)
  expect(names.indexOf("Cancel")).toBe(names.indexOf("Compare") - 1)
  expect(screen.getByText("34 of 100").getAttribute("aria-hidden")).toBe("true")
  expect(isDisabled("Compare")).toBe(true)
  const button = screen.getByRole("button", { name: "Cancel" })
  button.focus()
  fireEvent.click(button)
  expect(cancel).toHaveBeenCalledTimes(1)
  rerender(page({ comparing: { done: 100, total: 100 } }))
  waitingFor("Checking references…")

  rerender(page({ cancelled: true }))
  expect(screen.getByText("Comparison cancelled.")).toBeTruthy()
  expect(isDisabled("Compare")).toBe(false)
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Compare" }),
  )
})

it("the Helm release list shows progress of chart versions and that it is refreshing", () => {
  const release = (name: string) => ({
    key: name,
    name,
    namespace: "shop",
    deployed: null,
    latest: {
      uid: name,
      status: "deployed",
      revision: 1,
      updatedAt: "2026-12-01T00:00:00Z",
    },
  })
  const failed = { state: "failed", reason: "x" }
  const page = (charts: [string, object][], loading = false, limit = 2) => (
    <HelmReleases
      {...props<ComponentProps<typeof HelmReleases>>({
        releases: ["a", "b", "c"].map(release),
        charts: new Map(charts),
        limit,
        notes: [],
        error: false,
        loading,
        scope: null,
        namespaces: [],
      })}
    />
  )
  const { rerender } = render(page([["a", failed]], true))
  waitingFor("Reading chart versions…")
  // Releases outside the read range are not counted
  expect(screen.getByText("1 of 2")).toBeTruthy()
  waitingFor("Reading again…")
  rerender(
    page([
      ["a", failed],
      ["b", failed],
    ]),
  )
  expect(screen.queryByText("Reading chart versions…")).toBeNull()
  expect(screen.queryByText("Reading again…")).toBeNull()
})

it("the published host list keeps the previous content and shows that it is refreshing", () => {
  const page = (hosts: [] | null) => (
    <PublishedHosts
      {...props<ComponentProps<typeof PublishedHosts>>({
        hosts,
        notes: [],
        loading: true,
        scope: null,
        namespaces: [],
      })}
    />
  )
  const { rerender } = render(page(null))
  waitingFor("Reading published hosts…")
  expect(screen.queryByText("Reading again…")).toBeNull()
  rerender(page([]))
  waitingFor("Reading again…")
})

it("the investigation notes separate collecting from exporting and show the number of logs done", () => {
  const page = (logs: object | null, bytes = 0) => (
    <EvidenceWork
      {...props<ComponentProps<typeof EvidenceWork>>({
        label: "Pod/a",
        isPod: true,
        evidence: { status: "running", failures: [], bytes, logs },
      })}
    />
  )
  const { rerender } = render(page(null))
  waitingFor("Reading the YAML and events…")
  expect(isDisabled("Choose folder and save…")).toBe(true)
  rerender(page({ done: 2, total: 5 }, 2048))
  waitingFor("Saving the logs…")
  for (const text of ["2 of 5", "2.0 KiB"])
    expect(screen.getByText(text).getAttribute("aria-hidden")).toBe("true")
})

it("refreshing the kind list spins the button and announces that it is reading", () => {
  const page = (reloading: boolean) => (
    <ResourceKindList
      categories={[]}
      selected={null}
      onSelect={() => {}}
      onReload={() => {}}
      reloading={reloading}
    />
  )
  const { rerender } = render(page(true))
  expect(screen.getByRole("status").textContent).toBe("Reading kinds…")
  const icon = () =>
    screen.getByRole("button", { name: "Reload kinds" }).querySelector("svg")
  expect(icon()?.getAttribute("class")).toContain("animate-spin")
  expect(isDisabled("Reload kinds")).toBe(true)
  rerender(page(false))
  expect(screen.getByRole("status").textContent).toBe("")
  expect(icon()?.getAttribute("class")).not.toContain("animate-spin")
})

it("rechecking rejected operations shows the done count", () => {
  render(
    <MissingPermissionsTool
      {...props<ComponentProps<typeof MissingPermissionsTool>>({
        clusters: [],
        checking: true,
        progress: { done: 3, total: 9 },
        added: 0,
      })}
    />,
  )
  waitingFor("Checking…")
  expect(screen.getByText("3 of 9")).toBeTruthy()
})

it("Check cannot be pressed again while a reference is being checked elsewhere", () => {
  const onCheck = vi.fn()
  const page = (checking: boolean) => (
    <ReferencesSection
      {...props<ComponentProps<typeof ReferencesSection>>({
        lines: [],
        initiallyOpen: true,
        summary: "0",
        problem: "",
        readAt: null,
        notes: [],
        secrets: { count: 0 },
        place: {
          tabs: [],
          tabId: "t",
          namespace: "shop",
          elsewhere: true,
          ready: true,
          checking,
          checked: false,
          missing: 0,
          onCheck,
        },
        openRelated: () => null,
      })}
    />
  )
  const { rerender } = render(page(true))
  waitingFor("Checking…")
  expect(isDisabled("Check")).toBe(true)
  const form = screen.getByRole("button", { name: "Check" }).closest("form")
  fireEvent.submit(form as HTMLFormElement)
  expect(onCheck).not.toHaveBeenCalled()
  rerender(page(false))
  fireEvent.submit(form as HTMLFormElement)
  expect(onCheck).toHaveBeenCalledTimes(1)
})

const nodeShell = (shell: object) => (
  <NodeTerminal
    {...props<ComponentProps<typeof NodeTerminal>>({
      status: "idle",
      shell: {
        question: "Create?",
        image: "",
        images: [],
        namespace: "default",
        namespaces: [],
        access: "read",
        yaml: "",
        notice: { warning: false, text: "" },
        lock: null,
        blocked: null,
        others: { pods: [], note: "", reading: false },
        ...shell,
      },
    })}
  />
)

it.each<[string, ReactElement]>([
  ["Creating the pod…", nodeShell({ creating: true })],
  [
    "Connecting to app…",
    <TerminalPanel
      key="terminal"
      {...props<ComponentProps<typeof TerminalPanel>>({
        status: "connecting",
        text: "Connecting to app…",
        notice: "",
      })}
    />,
  ],
  [
    "Checking for shell pods left on this node…",
    nodeShell({ others: { pods: [], note: "", reading: true } }),
  ],
  [
    "Creating the trial pod…",
    <TrialWork
      key="trial"
      {...props<ComponentProps<typeof TrialWork>>({
        work: { creating: true, blocked: "Creating the pod…" },
        forecasts: null,
        denied: null,
      })}
    />,
  ],
  [
    "Creating the pod…",
    <TemporaryPodTool
      key="temporary"
      {...props<ComponentProps<typeof TemporaryPodTool>>({
        fields: null,
        images: [],
        creating: "Creating the pod…",
      })}
    />,
  ],
  [
    "Measuring for",
    <ThrottlingLines
      key="throttling"
      throttling={[{ container: "app", busy: "running", value: null }] as never}
    />,
  ],
  [
    "Reading disk usage…",
    <DiskLines key="disk" disk={{ busy: true, value: null } as never} />,
  ],
  [
    "Reading usage…",
    <ClaimUsageLines
      key="usage"
      usage={{ busy: "running", value: null } as never}
    />,
  ],
  [
    "Checking listening ports…",
    <PodPorts
      key="ports"
      {...props<ComponentProps<typeof PodPorts>>({
        kind: "Pod",
        ports: [],
        skipped: [],
        forwards: [],
        saved: { rows: [] },
        attemptOf: () => ({ starting: false }),
        error: "",
        blocked: null,
        check: { busy: "running", value: null, containers: [] },
      })}
    />,
  ],
  [
    "Creating the copy…",
    <DebugWork
      key="debug"
      {...props<ComponentProps<typeof DebugWork>>({
        work: {
          creating: true,
          blocked: "Creating the copy…",
          copying: true,
          copy: { initContainers: [], facts: [] },
          mounts: [],
          skippedMounts: [],
          images: [],
          image: "",
          profile: "general",
          notice: { warning: false, text: "" },
          more: false,
        },
        denied: { container: null, copy: null, remove: null },
      })}
    />,
  ],
  [
    "Reading other ConfigMap resources…",
    <FieldExamples
      key="examples"
      {...props<ComponentProps<typeof FieldExamples>>({
        view: { label: "data", kind: "ConfigMap", examples: null, error: "" },
      })}
    />,
  ],
  [
    "Reading the cluster…",
    <ForecastList
      key="forecast"
      items={[
        {
          id: "a",
          group: "traffic",
          tone: "note",
          text: "Reading the cluster…",
          details: [],
          reading: true,
        },
      ]}
    />,
  ],
  [
    "Reading the Kueue Workload…",
    <QueueSection
      key="queue"
      workload={null}
      clusterQueue=""
      position=""
      error=""
      loading
      readAt={null}
    />,
  ],
  [
    "Loading the diff…",
    <ManifestReview
      key="review"
      {...props<ComponentProps<typeof ManifestReview>>({
        review: {
          checked: true,
          content: { changes: ["a"], notes: [], serverChanges: [] },
          warnings: [],
          reason: null,
        },
        forecasts: null,
        reverts: [],
      })}
    />,
  ],
])("shows %s with the loading indicator", (label, element) => {
  render(element)
  expect(waitingFor(label).querySelector("svg")).toBeTruthy()
})
