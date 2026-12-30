import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { App } from "@/adapter/in/App"
import {
  CONTEXTS,
  fakeApi,
  fakeSettings,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { DEFAULT_SETTINGS, type Settings } from "@/domain/settings"
import type { ConnectProof } from "@/port/cluster-api"

afterEach(cleanup)

const WINDOW = { x: 40, y: 30, width: 1400, height: 900, maximized: true }

// Settings from a previous run that had two tabs open: dev from the default path and a pasted
// kubeconfig.
const SAVED: Settings = {
  ...DEFAULT_SETTINGS,
  window: WINDOW,
  tabs: [
    {
      target: {
        source: { kind: "default" },
        context: "dev",
        fingerprint: "fp-dev",
        awsProfile: null,
      },
      search: null,
      view: "list",
    },
    {
      target: {
        source: { kind: "text" },
        context: "pasted",
        fingerprint: null,
        awsProfile: null,
      },
      search: null,
      view: "list",
    },
  ],
  activeTab: 0,
}

// A fake port that returns candidates with verification values and records connect calls.
function restoringApi(fingerprint = "fp-dev") {
  const fake = fakeApi()
  const connects: { context: string; proof: ConnectProof }[] = []
  const connect = fake.api.connect
  fake.api.listContexts = async () => ({
    contexts: CONTEXTS.map((context) => ({
      ...context,
      fingerprint: context.name === "dev" ? fingerprint : `fp-${context.name}`,
    })),
    missing: null,
    skipped: [],
  })
  fake.api.connect = (source, context, proof) => {
    connects.push({ context, proof })
    return connect(source, context, proof)
  }
  return { ...fake, connects }
}

function renderApp(
  api: ReturnType<typeof restoringApi>["api"],
  desktop = fakeDesktopApi(),
  settings: Settings = SAVED,
) {
  const store = fakeSettings(async () => settings)
  render(
    <App api={api} desktop={desktop.desktop} settingsStore={store.store} />,
  )
  return { desktop, store }
}

it("starting with 2 saved tabs restores both; the 1st auto-connects Read-only, the pasted 2nd asks for re-paste", async () => {
  const fake = restoringApi()
  renderApp(fake.api)

  await screen.findByRole("cell", { name: "pods-1" })
  expect(fake.connects).toEqual([
    { context: "dev", proof: { kind: "restored", fingerprint: "fp-dev" } },
  ])
  expect(screen.getByRole("button", { name: "Read-only" })).toBeTruthy()

  const tabs = screen.getAllByRole("tab")
  expect(tabs).toHaveLength(2)
  fireEvent.click(tabs[1])
  expect(
    await screen.findByText(
      'The pasted kubeconfig of the last session was not saved. Paste it again to connect to "pasted".',
    ),
  ).toBeTruthy()
})

it("if the verification value differs from last time, shows the reason without auto-connecting", async () => {
  const fake = restoringApi("fp-changed")
  renderApp(fake.api)

  expect(
    await screen.findByText(
      '"dev" changed in the kubeconfig since the last session, so it was not connected automatically. Check the cluster and its credentials, then connect.',
    ),
  ).toBeTruthy()
  expect(fake.connects).toEqual([])
})

it("a tab whose auto-connect was cancelled drops the saved verification value and stops auto-connecting", async () => {
  const fake = restoringApi()
  // A connection whose exec command never finishes.
  fake.api.connect = () => new Promise(() => {})
  const { store } = renderApp(fake.api)

  fireEvent.click(await screen.findByRole("button", { name: "Cancel" }))

  const lastTarget = () => store.saved[store.saved.length - 1]?.tabs[0]?.target
  await waitFor(() => expect(lastTarget()?.fingerprint).toBeNull(), {
    timeout: 3000,
  })
  expect(lastTarget()).toEqual({
    source: { kind: "default" },
    context: "dev",
    fingerprint: null,
    awsProfile: null,
  })
})

it("does not auto-connect until the hide-console-window setting reaches the implementation", async () => {
  const fake = restoringApi()
  const desktop = fakeDesktopApi()
  let deliver = () => {}
  desktop.desktop.setHideConsoleWindows = () =>
    new Promise<void>((resolve) => (deliver = resolve))
  renderApp(fake.api, desktop)

  await screen.findByDisplayValue("dev")
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(fake.connects).toEqual([])

  deliver()
  await screen.findByRole("cell", { name: "pods-1" })
  expect(fake.connects).toEqual([
    { context: "dev", proof: { kind: "restored", fingerprint: "fp-dev" } },
  ])
})

it("the window is shown after its saved position and size are restored", async () => {
  const fake = restoringApi()
  const desktop = fakeDesktopApi()
  const restored: unknown[] = []
  let finish = () => {}
  desktop.desktop.restoreWindow = (placement) => {
    restored.push(placement)
    return new Promise<void>((resolve) => (finish = resolve))
  }
  renderApp(fake.api, desktop)

  await waitFor(() => expect(restored).toEqual([WINDOW]))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(desktop.windowShown.count).toBe(0)

  finish()
  await waitFor(() => expect(desktop.windowShown.count).toBe(1))
})
