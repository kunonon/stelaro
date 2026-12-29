import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  fakeApi,
  fakeSettings,
  nextFrame,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { DEFAULT_SETTINGS } from "@/domain/settings"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.unstubAllEnvs()
})

// A Pod whose annotation makes the container given by name the default. annotate changes it
// afterwards.
function annotated(name: string) {
  const fake = fakeApi()
  const base = fake.api.getResource
  fake.api.getResource = async (connectionId, target) => {
    const object = (await base(connectionId, target)) as {
      metadata: Record<string, unknown>
    }
    return target.kind.kind === "Pod"
      ? {
          ...object,
          metadata: {
            ...object.metadata,
            annotations: { "kubectl.kubernetes.io/default-container": name },
          },
          spec: { containers: [{ name: "proxy" }, { name: "app" }] },
        }
      : object
  }
  return {
    ...fake,
    annotate: (next: string) => {
      name = next
    },
  }
}

async function openPodTab(tab: string) {
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: tab }))
}

const container = () =>
  screen.getByRole("combobox", { name: "Container" }) as HTMLSelectElement
const optionNames = () =>
  [...container().options].map((option) => option.textContent)

it.each(["Logs", "Terminal", "Files"])(
  "%s first selects the annotated container with (default) and prefers a reselection",
  async (tab) => {
    const { api } = annotated("app")
    await openCluster(api)
    await openPodTab(tab)
    await waitFor(() => expect(container().value).toBe("app"))
    expect(optionNames()).toEqual([
      // Only Logs can read several together.
      ...(tab === "Logs" ? ["All containers"] : []),
      "proxy",
      "app (default)",
    ])
    fireEvent.change(container(), { target: { value: "proxy" } })
    expect(container().value).toBe("proxy")
    expect(screen.queryByText(/default-container annotation/)).toBeNull()
  },
)

it.each(["Logs", "Terminal", "Files"])(
  "%s selects the first container and says so if the annotated container does not exist",
  async (tab) => {
    const { api } = annotated("gone")
    await openCluster(api)
    await openPodTab(tab)
    await waitFor(() => expect(container().value).toBe("proxy"))
    // The same notice is in the contents of another tab left open, so look inside the current tab.
    const panel = container().closest<HTMLElement>('[role="tabpanel"]')
    expect(
      within(panel as HTMLElement).getByText(
        'The kubectl.kubernetes.io/default-container annotation names "gone", which is not available here. "proxy" is selected instead.',
      ),
    ).toBeTruthy()
  },
)

it("display choices are saved to settings and used on next start. Auto-scroll is not saved", async () => {
  const { api } = fakeApi()
  const settings = fakeSettings()
  await openCluster(api, settings.store)
  await openPodTab("Logs")
  await screen.findByRole("log")
  const saved = settings.saved.length
  fireEvent.click(screen.getByRole("button", { name: "Auto-scroll" }))
  expect(settings.saved).toHaveLength(saved)
  fireEvent.click(screen.getByRole("button", { name: "Display" }))
  fireEvent.change(
    await screen.findByRole("combobox", { name: "Timestamps" }),
    { target: { value: "local" } },
  )
  fireEvent.click(screen.getByRole("checkbox", { name: "Wrap lines" }))
  await waitFor(() =>
    expect(settings.saved[settings.saved.length - 1]?.logView).toEqual({
      timestamps: "local",
      wrap: true,
      separators: false,
      podNames: true,
    }),
  )
  cleanup()

  const restored = fakeSettings(async () => ({
    ...DEFAULT_SETTINGS,
    logView: { ...DEFAULT_SETTINGS.logView, timestamps: "utc", wrap: true },
  }))
  await openCluster(fakeApi().api, restored.store)
  await openPodTab("Logs")
  expect((await screen.findByRole("log")).className).toContain(
    "whitespace-pre-wrap",
  )
  expect(
    screen
      .getByRole("button", { name: "Auto-scroll" })
      .getAttribute("aria-pressed"),
  ).toBe("true")
})

it("copied text includes the kubeconfig context, namespace and Pod", async () => {
  const { api, logs } = fakeApi()
  const { desktop, clipboard } = fakeDesktopApi()
  await openCluster(api, fakeSettings().store, desktop)
  await openPodTab("Logs")
  const box = await screen.findByRole("log")
  await waitFor(() => expect(screen.getByText("Streaming…")).toBeTruthy())
  act(() =>
    logs.emit({
      kind: "lines",
      lines: [{ time: "2026-12-06T10:00:00.000000000Z", text: "hello" }],
    }),
  )
  await nextFrame()
  fireEvent.keyDown(box, { key: "ArrowDown", shiftKey: true })
  await screen.findByText("1 line selected, new lines on hold")
  fireEvent.click(screen.getByRole("button", { name: "More log actions" }))
  fireEvent.click(
    await screen.findByRole("menuitem", { name: /^Copy with source/ }),
  )
  await waitFor(() => expect(clipboard.text).toContain("hello"))
  expect(clipboard.text).toMatch(/^Context: \S+\nNamespace: \S+\nPod: pods-1\n/)
  expect(clipboard.text).toContain("Container: app")
})

it("the terminal fixes the connected container as selected and keeps it even if the annotation changes", async () => {
  const fake = fakeApi()
  const base = fake.api.getResource
  let annotations: Record<string, string> = {}
  fake.api.getResource = async (connectionId, target) => {
    const object = (await base(connectionId, target)) as {
      metadata: Record<string, unknown>
    }
    return target.kind.kind === "Pod"
      ? {
          ...object,
          metadata: { ...object.metadata, annotations },
          spec: { containers: [{ name: "app" }, { name: "sidecar" }] },
        }
      : object
  }
  await openCluster(fake.api)
  await openPodTab("Terminal")
  await waitFor(() => expect(container().value).toBe("app"))
  fireEvent.click(screen.getByRole("button", { name: "Debug…" }))
  fireEvent.click(screen.getByRole("button", { name: "Add and connect" }))
  await waitFor(() => expect(fake.terminals.opened).toHaveLength(1))
  annotations = { "kubectl.kubernetes.io/default-container": "sidecar" }
  act(() =>
    fake.terminals.emit({
      kind: "connected",
      container: "debugger-abcde",
      input: true,
      stdinOnce: false,
    }),
  )
  // Connecting re-reads the detail, so the new annotation's (default) is attached.
  await waitFor(() =>
    expect(optionNames()).toEqual(["app", "sidecar (default)"]),
  )
  expect(container().value).toBe("app")
  expect(screen.getByText(/sharing processes with app\b/)).toBeTruthy()
})

it("Logs keeps reading the container it opened with even if the annotation changes on re-read while following", async () => {
  const { api, annotate, logs, logTargets } = annotated("app")
  await openCluster(api)
  await openPodTab("Logs")
  await waitFor(() => expect(logTargets).toHaveLength(1))
  await waitFor(() => expect(screen.getByText("Streaming…")).toBeTruthy())
  act(() =>
    logs.emit({
      kind: "lines",
      lines: [{ time: "2026-12-06T10:00:00.000000000Z", text: "hello" }],
    }),
  )
  await nextFrame()
  annotate("proxy")
  act(() =>
    logs.emit({ kind: "restarted", at: null, missed: false, ended: null }),
  )
  await waitFor(() =>
    expect(optionNames()).toEqual(["All containers", "proxy (default)", "app"]),
  )
  expect(container().value).toBe("app")
  expect(logTargets.map((target) => target.container)).toEqual(["app"])
  expect(screen.getByRole("log").textContent).toContain("hello")
})

it("Terminal keeps the reason it chose the first container even after connecting", async () => {
  const { api, terminals } = annotated("gone")
  await openCluster(api)
  await openPodTab("Terminal")
  await waitFor(() => expect(container().value).toBe("proxy"))
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await waitFor(() => expect(terminals.opened).toHaveLength(1))
  const panel = container().closest<HTMLElement>('[role="tabpanel"]')
  expect(
    within(panel as HTMLElement).getByText(/"proxy" is selected instead/),
  ).toBeTruthy()
})
