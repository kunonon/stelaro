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
  manifestText,
  openCluster,
  openPod,
  VERSION,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { ClientCertificate } from "@/domain/certificate"
import { ConnectFailed, connectFailureOf } from "@/domain/connect-failure"
import { errorText } from "@/domain/error-text"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const connectionRow = () => screen.getByRole("group", { name: "Connection" })

// The band below the connection row. Finds it by text and returns it.
const band = (text: string | RegExp) => {
  const shown = screen.getByText(text)
  if (!shown.closest('[role="alert"]'))
    throw new Error("the text is not an alert")
  const found = shown.closest<HTMLElement>('[role="group"]')
  if (!found) throw new Error("the text is not in the band")
  return found
}

// A reconnect whose result can be decided later.
function deferred() {
  let resolve!: () => void
  let reject!: (cause: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

it("when authentication is rejected, shows a connection row notice and restyles Reconnect as a warning; no band", async () => {
  const fake = fakeApi()
  const answer = deferred()
  fake.reconnects.next = () => answer.promise
  await openCluster(fake.api, undefined, undefined, { writable: false })
  // While not rejected, show no notice and show an icon-only button.
  const row = connectionRow()
  expect(within(row).queryByRole("alert")).toBeNull()
  const button = within(row).getByRole("button", { name: "Reconnect" })
  expect(button.getAttribute("aria-label")).toBe("Reconnect")

  act(() => fake.unauthorized.set([{ connectionId: "c1", kind: "rejected" }]))
  expect(within(row).getByRole("alert").textContent).toBe(
    "Credentials rejected (401 Unauthorized)",
  )
  // The only notice is the one in the row; no band is shown.
  expect(row.contains(screen.getByRole("alert"))).toBe(true)
  // The same element takes the visible text as its name and overrides the border with the warning
  // color.
  expect(within(row).getByRole("button", { name: "Reconnect" })).toBe(button)
  expect(button.getAttribute("aria-label")).toBeNull()
  expect(button.textContent).toBe("Reconnect")
  const classes = button.className.split(" ")
  // The outline background (the dark background is compared with warning-colored text in
  // theme-contrast.test.ts).
  expect(classes).toContain("dark:bg-field/30")
  expect(classes).toContain("border-warning/70")
  expect(classes).toContain("dark:border-warning/70")
  expect(classes).not.toContain("border-border")
  expect(classes).not.toContain("dark:border-input")
  // Also in the heading's description, so it is noticed when switching to an unselected tab.
  const tab = screen.getByRole("tab", { name: /^dev/ })
  const description = () =>
    document.getElementById(tab.getAttribute("aria-describedby") ?? "")
      ?.textContent
  expect(description()).toBe("Read-only, credentials rejected")

  fireEvent.click(button)
  expect(fake.reconnects.calls).toEqual(["c1"])
  // The same element while reconnecting, with changed text and unpressable. The row notice stays.
  expect(within(row).getByRole("button", { name: "Reconnecting…" })).toBe(
    button,
  )
  expect(button.getAttribute("aria-disabled")).toBe("true")
  expect(within(row).getByRole("alert")).toBeTruthy()

  // When the implementation removes the replaced connection, the notice and mark disappear and the
  // button returns to normal.
  await act(async () => answer.resolve())
  expect(within(row).queryByRole("alert")).toBeNull()
  expect(within(row).getByRole("button", { name: "Reconnect" })).toBe(button)
  expect(button.getAttribute("aria-label")).toBe("Reconnect")
  expect(description()).toBe("Read-only")
})

const REASON =
  "auth exec command `login` failed with exit status: 1: session expired"
// When shown alone, capitalize the first letter.
const SHOWN_REASON = errorText(REASON)

it("when auth command failure stops requests, shows Sign-in required and why, keeps lists; Reconnect clears it", async () => {
  const fake = fakeApi()
  await openCluster(fake.api, undefined, undefined, { writable: false })
  const row = connectionRow()

  act(() =>
    fake.unauthorized.set([
      { connectionId: "c1", kind: "signInRequired", reason: REASON },
    ]),
  )
  expect(within(row).getByRole("alert").textContent).toBe("Sign-in required")
  // The full reason fitted into one line can be read via title with a mouse, and via Reconnect's
  // description by keyboard and screen reader.
  expect(within(row).getByTitle(SHOWN_REASON).textContent).toBe(SHOWN_REASON)
  const button = within(row).getByRole("button", { name: "Reconnect" })
  expect(button.textContent).toBe("Reconnect")
  const describedBy = (element: HTMLElement) =>
    document.getElementById(element.getAttribute("aria-describedby") ?? "")
      ?.textContent
  expect(describedBy(button)).toContain(SHOWN_REASON)
  expect(describedBy(screen.getByRole("tab", { name: /^dev/ }))).toBe(
    "Read-only, sign-in required",
  )
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()

  fireEvent.click(button)
  await waitFor(() => expect(within(row).queryByRole("alert")).toBeNull())
  expect(within(row).queryByTitle(SHOWN_REASON)).toBeNull()
  expect(fake.reconnects.calls).toEqual(["c1"])
})

it("list failures while requests are stopped show only the next step, not the row's reason or a usage message", async () => {
  const fake = fakeApi()
  await openCluster(fake.api, undefined, undefined, { writable: false })
  fake.api.listResources = () => Promise.reject(REASON)
  fake.api.podMetrics = () => Promise.reject(REASON)
  act(() =>
    fake.unauthorized.set([
      { connectionId: "c1", kind: "signInRequired", reason: REASON },
    ]),
  )
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await screen.findByText("Could not refresh Pods: Sign in and reconnect.")
  await waitFor(() =>
    expect(screen.queryByText(/CPU and memory usage/)).toBeNull(),
  )
  expect(screen.getByRole("cell", { name: "pods-1" })).toBeTruthy()

  // A failure for another reason is shown as is.
  fake.api.listResources = () => Promise.reject("pods is forbidden")
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
  await screen.findByText("Could not refresh Pods: pods is forbidden")
})

it.each(["Auto", "Paused"])(
  "lists and all-kinds searches unreadable while stopped re-read once after reconnect even with %s updates",
  async (mode) => {
    const fake = fakeApi()
    const listResources = fake.api.listResources
    await openCluster(fake.api, undefined, undefined, { writable: false })
    const stop = () => {
      fake.api.listResources = () => Promise.reject(REASON)
      act(() =>
        fake.unauthorized.set([
          { connectionId: "c1", kind: "signInRequired", reason: REASON },
        ]),
      )
      fireEvent.click(screen.getByRole("button", { name: "Refresh" }))
    }
    let pods = 0
    const reconnect = () => {
      pods = 0
      fake.api.listResources = (...args) => {
        if (args[1].kind === "Pod") pods += 1
        return listResources(...args)
      }
      fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
    }
    if (mode === "Paused") {
      fireEvent.click(
        await screen.findByRole("button", { name: "Auto-refresh: Auto" }),
      )
      fireEvent.click(
        await screen.findByRole("menuitemradio", { name: /^Paused/ }),
      )
    }
    stop()
    await screen.findByText("Could not refresh Pods: Sign in and reconnect.")
    reconnect()
    await waitFor(() =>
      expect(screen.queryByText(/Could not refresh Pods/)).toBeNull(),
    )
    expect(pods).toBe(1)

    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "pods-1" },
    })
    await screen.findByRole("heading", { name: "Search results" })
    stop()
    await screen.findByText(/^Could not search: .*\(Sign in and reconnect\.\)$/)
    reconnect()
    await waitFor(() =>
      expect(screen.queryByText(/Could not search/)).toBeNull(),
    )
    expect(pods).toBe(1)
  },
)

it("if authentication later passes and requests work again, re-reads unreadable details without reconnecting", async () => {
  const fake = fakeApi()
  let stopped = true
  const getResource = fake.api.getResource
  fake.api.getResource = (...args) =>
    stopped ? Promise.reject(REASON) : getResource(...args)
  await openCluster(fake.api, undefined, undefined, { writable: false })
  act(() =>
    fake.unauthorized.set([
      { connectionId: "c1", kind: "signInRequired", reason: REASON },
    ]),
  )
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await within(await screen.findByRole("dialog")).findByText(SHOWN_REASON)

  stopped = false
  act(() => fake.unauthorized.set([]))

  await screen.findByText("Running")
  expect(fake.reconnects.calls).toEqual([])
  // Nothing was reconnected, so do not say Reconnected.
  expect(within(connectionRow()).getByRole("status").textContent).toBe("")
})

// Opens a tab stopped by an auth command failure and waiting for the reconnect result, and returns
// the number of kind reads.
async function reconnectWhileStopped() {
  const fake = fakeApi()
  const answer = deferred()
  fake.reconnects.next = () => answer.promise
  const listKinds = vi.spyOn(fake.api, "listKinds")
  await openCluster(fake.api, undefined, undefined, { writable: false })
  act(() =>
    fake.unauthorized.set([
      { connectionId: "c1", kind: "signInRequired", reason: REASON },
    ]),
  )
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  const before = listKinds.mock.calls.length
  return { fake, answer, reads: () => listKinds.mock.calls.length - before }
}

it("reconnecting re-reads only once even if the notice clearing the stopped mark and the reconnect success arrive separately", async () => {
  const { fake, answer, reads } = await reconnectWhileStopped()
  await act(async () => fake.unauthorized.set([]))
  expect(reads()).toBe(0)
  await act(async () => answer.resolve())
  expect(reads()).toBe(1)
})

it("if the stop clears mid-reconnect and the reconnect fails, re-reads the cleared part once", async () => {
  const { fake, answer, reads } = await reconnectWhileStopped()
  await act(async () => fake.unauthorized.set([]))
  await act(async () => answer.reject("exec timed out"))
  expect(reads()).toBe(1)
})

it("while reconnecting, shows Cancel and disables the button; on failure shows why and Dismiss, button unchanged", async () => {
  const fake = fakeApi()
  const answer = deferred()
  fake.reconnects.next = () => answer.promise
  await openCluster(fake.api, undefined, undefined, { writable: false })

  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  const waiting = band(/^Reconnecting… If the auth command waits for a login/)
  expect(within(waiting).getByRole("button", { name: "Cancel" })).toBeTruthy()
  expect(
    screen
      .getByRole("button", { name: "Reconnecting…" })
      .getAttribute("aria-disabled"),
  ).toBe("true")

  await act(async () =>
    answer.reject(
      "The auth command for this context changed in the kubeconfig after this tab connected, so it was not run. Open a new tab to check the command and connect",
    ),
  )
  const failed = band(/^Could not reconnect: The auth command/)
  // Reconnect is on the connection row, so it is not in the band.
  expect(within(failed).getByRole("button", { name: "Dismiss" })).toBeTruthy()
  expect(within(failed).queryByRole("button", { name: "Reconnect" })).toBeNull()
  // A non-401 failure may not pass even if retried, so do not turn the button into the warning
  // form.
  const row = connectionRow()
  expect(within(row).queryByRole("alert")).toBeNull()
  expect(
    within(row)
      .getByRole("button", { name: "Reconnect" })
      .getAttribute("aria-label"),
  ).toBe("Reconnect")
})

it("Dismiss on the failure band removes it and moves focus to Reconnect", async () => {
  const fake = fakeApi()
  fake.reconnects.next = () => Promise.reject("exec timed out")
  await openCluster(fake.api, undefined, undefined, { writable: false })

  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  await screen.findByText("Could not reconnect: exec timed out")
  fireEvent.click(
    within(band("Could not reconnect: exec timed out")).getByRole("button", {
      name: "Dismiss",
    }),
  )

  expect(screen.queryByText(/^Could not reconnect/)).toBeNull()
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Reconnect" }),
  )
})

it("after Cancel stops waiting, a result arriving later is not shown", async () => {
  const fake = fakeApi()
  const answer = deferred()
  fake.reconnects.next = () => answer.promise
  await openCluster(fake.api, undefined, undefined, { writable: false })

  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  fireEvent.click(
    within(band(/If the auth command waits for a login/)).getByRole("button", {
      name: "Cancel",
    }),
  )
  expect(screen.queryByText(/If the auth command waits for a login/)).toBeNull()
  // The connection row button is pressable again. Move focus there in place of the Cancel that
  // disappeared.
  const reconnect = screen.getByRole("button", { name: "Reconnect" })
  expect(reconnect.getAttribute("aria-disabled")).not.toBe("true")
  expect(document.activeElement).toBe(reconnect)
  await act(async () => answer.reject("exec timed out"))
  expect(screen.queryByText(/^Could not reconnect/)).toBeNull()
})

it("on a successful reconnect, shows Reconnected on the connection row for 4 seconds and announces it via status", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const fake = fakeApi()
    await openCluster(fake.api, undefined, undefined, { writable: false })
    const row = connectionRow()
    const status = within(row).getByRole("status")
    expect(status.textContent).toBe("")

    fireEvent.click(within(row).getByRole("button", { name: "Reconnect" }))
    await waitFor(() => expect(status.textContent).toBe("Reconnected"))
    // The visible text is removed from screen reader output so it is not read twice with status.
    const shown = within(row).getByText("Reconnected", { selector: "p" })
    expect(shown.getAttribute("aria-hidden")).toBe("true")

    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(status.textContent).toBe("Reconnected")
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(status.textContent).toBe("")
    expect(within(row).queryByText("Reconnected", { selector: "p" })).toBeNull()
  } finally {
    // Flush the timers left on the fake clock while still fake, then restore (same as
    // App.detail.test.tsx).
    cleanup()
    await vi.runOnlyPendingTimersAsync()
    vi.useRealTimers()
  }
})

it("reconnecting again within 4s clears Reconnected, never beside the failure band; next success is announced", async () => {
  const fake = fakeApi()
  await openCluster(fake.api, undefined, undefined, { writable: false })
  const row = connectionRow()
  const status = within(row).getByRole("status")
  fireEvent.click(within(row).getByRole("button", { name: "Reconnect" }))
  await waitFor(() => expect(status.textContent).toBe("Reconnected"))

  const answer = deferred()
  fake.reconnects.next = () => answer.promise
  fireEvent.click(within(row).getByRole("button", { name: "Reconnect" }))
  expect(status.textContent).toBe("")
  expect(within(row).queryByText("Reconnected", { selector: "p" })).toBeNull()
  await act(async () => answer.reject("exec timed out"))
  await screen.findByText("Could not reconnect: exec timed out")
  expect(within(row).queryByText("Reconnected", { selector: "p" })).toBeNull()

  fake.reconnects.next = () => Promise.resolve()
  fireEvent.click(within(row).getByRole("button", { name: "Reconnect" }))
  await waitFor(() => expect(status.textContent).toBe("Reconnected"))
})

it("succeeding with focus on the reconnect band's Cancel moves focus to Reconnect in place of the band", async () => {
  const fake = fakeApi()
  const answer = deferred()
  fake.reconnects.next = () => answer.promise
  await openCluster(fake.api, undefined, undefined, { writable: false })

  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  const cancel = within(
    band(/If the auth command waits for a login/),
  ).getByRole("button", { name: "Cancel" })
  act(() => cancel.focus())
  expect(document.activeElement).toBe(cancel)
  await act(async () => answer.resolve())

  expect(screen.queryByText(/If the auth command waits for a login/)).toBeNull()
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Reconnect" }),
  )
})

it("with focus outside the band, a successful reconnect does not move focus", async () => {
  const fake = fakeApi()
  const answer = deferred()
  fake.reconnects.next = () => answer.promise
  await openCluster(fake.api, undefined, undefined, { writable: false })

  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  const settings = screen.getByRole("button", { name: "Global Settings" })
  act(() => settings.focus())
  await act(async () => answer.resolve())

  expect(screen.queryByText(/If the auth command waits for a login/)).toBeNull()
  expect(document.activeElement).toBe(settings)
})

it("merely switching to a connection tab with a different count does not show Reconnected", async () => {
  const fake = fakeApi()
  await openCluster(fake.api, undefined, undefined, { writable: false })
  // Reconnect only the first tab, making its count 1.
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  await waitFor(() =>
    expect(within(connectionRow()).getByRole("status").textContent).toBe(
      "Reconnected",
    ),
  )
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await waitFor(() =>
    expect(screen.getAllByRole("tab", { name: /^dev/ })).toHaveLength(2),
  )
  const row = await screen.findByRole("group", { name: "Connection" })

  // Switch from the second tab with count 0 to the first with count 1, keeping the same row.
  const [first] = screen.getAllByRole("tab", { name: /^dev/ })
  expect(first.getAttribute("aria-selected")).toBe("false")
  fireEvent.click(first)
  expect(first.getAttribute("aria-selected")).toBe("true")
  expect(connectionRow()).toBe(row)
  expect(within(row).getByRole("status").textContent).toBe("")
  expect(within(row).queryByText("Reconnected", { selector: "p" })).toBeNull()
})

it("after reconnecting, restarts log follows that ended in failure and does not re-read readable details", async () => {
  const fake = fakeApi()
  let reads = 0
  const getResource = fake.api.getResource
  fake.api.getResource = (...args) => {
    reads += 1
    return getResource(...args)
  }
  await openCluster(fake.api, undefined, undefined, { writable: false })
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(fake.startedLogs).toEqual(["pods-1"]))
  act(() => fake.logs.emit({ kind: "end", error: "Unauthorized" }))
  const before = reads

  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))

  await waitFor(() => expect(fake.startedLogs).toEqual(["pods-1", "pods-1"]))
  expect(reads).toBe(before)
})

it("after reconnecting, re-reads unreadable details", async () => {
  const fake = fakeApi()
  let rejected = true
  const getResource = fake.api.getResource
  fake.api.getResource = (...args) =>
    rejected ? Promise.reject("Unauthorized") : getResource(...args)
  await openCluster(fake.api, undefined, undefined, { writable: false })
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Unauthorized")

  rejected = false
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))

  await screen.findByText("Running")
})

it("unreadable details are re-read after reconnecting even while editing, keeping the edits", async () => {
  const fake = fakeApi()
  let rejected = false
  let reads = 0
  const getResource = fake.api.getResource
  fake.api.getResource = (...args) => {
    reads += 1
    return rejected ? Promise.reject("Unauthorized") : getResource(...args)
  }
  await openCluster(fake.api, undefined, undefined, { writable: false })
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  // Even if the re-read fails, the body already read remains.
  rejected = true
  fireEvent.click(
    within(screen.getByRole("dialog")).getByRole("button", { name: "Refresh" }),
  )
  await screen.findByText("Unauthorized")
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: `${manifestText()}# edited\n` },
  })
  const before = reads

  rejected = false
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  await waitFor(() => expect(reads).toBe(before + 1))
  await act(async () => {})

  expect(manifestText()).toContain("# edited")
})

it("after reconnecting, re-reads list and detail usage stopped by permanent failures", async () => {
  const fake = fakeApi()
  let rejected = true
  let metrics = 0
  let resourceUsage = 0
  const podMetrics = fake.api.podMetrics
  fake.api.podMetrics = async (...args) => {
    metrics += 1
    return rejected
      ? { pods: [], usageError: "Unauthorized", retryable: false }
      : podMetrics(...args)
  }
  const podResourceUsage = fake.api.podResourceUsage
  fake.api.podResourceUsage = async (...args) => {
    resourceUsage += 1
    const usage = await podResourceUsage(...args)
    return rejected
      ? { ...usage, usageError: "Unauthorized", retryable: false }
      : usage
  }
  await openCluster(fake.api, undefined, undefined, { writable: false })
  await screen.findByText("CPU and memory usage is unavailable: Unauthorized")
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Usage is not available: Unauthorized")
  const before = { metrics, resourceUsage }

  rejected = false
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))

  await waitFor(() => expect(metrics).toBe(before.metrics + 1))
  await waitFor(() => expect(resourceUsage).toBe(before.resourceUsage + 1))
  await waitFor(() =>
    expect(
      screen.queryByText("Usage is not available: Unauthorized"),
    ).toBeNull(),
  )
})

it("if subscribing to auth rejection cannot start, reports it in a band and Reconnect can be pressed", async () => {
  const fake = fakeApi()
  fake.api.watchUnauthorized = async () => {
    throw "channel closed"
  }
  await openCluster(fake.api, undefined, undefined, { writable: false })

  const notice = screen.getByText(/^Could not watch credential problems/)
  expect(notice.closest('[role="alert"]')?.textContent).toBe(
    "Could not watch credential problems: channel closed. Tabs are not marked when the API server rejects their credentials or when sign-in is required.",
  )
  const reconnect = screen.getByRole("button", { name: "Reconnect" })
  expect(reconnect.getAttribute("aria-disabled")).not.toBe("true")
  fireEvent.click(reconnect)
  await waitFor(() => expect(fake.reconnects.calls).toEqual(["c1"]))
})

it("after reconnecting, re-reads only the unreadable events without re-reading the body", async () => {
  const fake = fakeApi()
  const { getResource, listResources } = fake.api
  let rejected = true
  let reads = 0
  fake.api.getResource = (...args) => {
    reads += 1
    return getResource(...args)
  }
  fake.api.listResources = (connectionId, kind, ...rest) =>
    rejected && kind.kind === "Event"
      ? Promise.reject("timed out")
      : listResources(connectionId, kind, ...rest)
  await openCluster(fake.api, undefined, undefined, { writable: false })
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Events" }))
  await screen.findByText("Timed out")
  const before = reads

  rejected = false
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))

  await screen.findByRole("cell", { name: "Started container app" })
  expect(screen.queryByText("Timed out")).toBeNull()
  expect(reads).toBe(before)
})

it("while stopped, Refresh keeps detail errors short and Events, YAML and Logs show the next step until re-read", async () => {
  const fake = fakeApi()
  await openCluster(fake.api, undefined, undefined, { writable: false })
  await openPod()
  const pane = within(screen.getByRole("dialog"))
  const getResource = fake.api.getResource
  fake.api.getResource = () => Promise.reject(REASON)
  act(() =>
    fake.unauthorized.set([
      { connectionId: "c1", kind: "signInRequired", reason: REASON },
    ]),
  )
  fireEvent.click(pane.getByRole("button", { name: "Refresh" }))
  const stale =
    /^Showing what was read at .+\. Could not refresh: Sign in and reconnect\.$/
  await pane.findByText(stale)
  for (const name of ["Events", "YAML"]) {
    fireEvent.click(pane.getByRole("tab", { name }))
    expect(pane.getByText(stale).getAttribute("role")).toBe("alert")
  }
  // The full reason is shown only on the connection row.
  expect(pane.queryByText(SHOWN_REASON)).toBeNull()

  fireEvent.click(pane.getByRole("tab", { name: "Logs" }))
  await waitFor(() => expect(fake.startedLogs).toEqual(["pods-1"]))
  act(() => fake.logs.emit({ kind: "reconnecting", error: REASON }))
  await pane.findByText("Sign in and reconnect")
  expect(pane.queryByText("Reconnecting…")).toBeNull()
  expect(pane.queryByText(REASON)).toBeNull()

  fake.api.getResource = getResource
  await act(async () => fake.unauthorized.set([]))
  expect(pane.getByText("Reconnecting…")).toBeTruthy()
  fireEvent.click(pane.getByRole("tab", { name: "Events" }))
  await waitFor(() => expect(pane.queryByText(/^Showing what/)).toBeNull())
})

const DAY_MS = 86_400_000

// A client certificate with days days remaining.
const certificateFor = (days: number): ClientCertificate => ({
  kind: "read",
  notBefore: "2026-01-01T00:00:00Z",
  notAfter: new Date(Date.now() + (days + 0.5) * DAY_MS).toISOString(),
})

const withCertificate = (certificate: ClientCertificate) => {
  const fake = fakeApi()
  const { connect } = fake.api
  fake.api.connect = async (...args) => {
    const outcome = await connect(...args)
    return outcome.kind === "connected"
      ? { ...outcome, connection: { ...outcome.connection, certificate } }
      : outcome
  }
  return fake
}

it("client certificate under 30 days left shows on the row and Connection Details; reconnect updates the expiry", async () => {
  const fake = withCertificate(certificateFor(12))
  const { reconnect } = fake.api
  fake.api.reconnect = async (...args) => {
    const read = await reconnect(...args)
    return { ...read, certificate: certificateFor(300) }
  }
  await openCluster(fake.api, undefined, undefined, { writable: false })
  const row = within(connectionRow())
  row.getByText("Client certificate expires soon, in 12 days")

  const openDetails = async () => {
    fireEvent.click(row.getByRole("button", { name: /^dev/ }))
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Connection Details…" }),
    )
  }
  await openDetails()
  await screen.findByText(/^Expires soon, in 12 days \(/)

  fireEvent.click(row.getByRole("button", { name: "Reconnect" }))
  await waitFor(() =>
    expect(row.queryByText(/^Client certificate expires/)).toBeNull(),
  )
  // With 30 days or more, show it only in Connection Details.
  await openDetails()
  await screen.findByText(/^Expires in 300 days \(/)
})

it("rejected with 401 and an expired certificate, the connection row says it is the likely cause", async () => {
  const fake = withCertificate(certificateFor(-4))
  await openCluster(fake.api, undefined, undefined, { writable: false })
  const row = within(connectionRow())
  expect(row.getByText("Client certificate expired 3 days ago")).toBeTruthy()
  act(() => fake.unauthorized.set([{ connectionId: "c1", kind: "rejected" }]))
  expect(row.getByRole("alert").textContent).toBe(
    "Credentials rejected (401 Unauthorized)",
  )
  expect(
    row.getByText(
      "Client certificate expired 3 days ago, which may be the cause",
    ),
  ).toBeTruthy()
  // Do not show the same thing twice.
  expect(row.queryByText("Client certificate expired 3 days ago")).toBeNull()
})

it("during reconnect, the band shows auth command output, URLs open after confirmation; failure keeps step, tail", async () => {
  const fake = fakeApi()
  const answer = deferred()
  let write: (text: string) => void = () => {}
  fake.api.reconnect = async (_id, options) => {
    write = (text) => options?.onOutput?.(text)
    await answer.promise
    return { certificate: null, version: VERSION }
  }
  const os = fakeDesktopApi()
  await openCluster(fake.api, undefined, os.desktop, { writable: false })
  fireEvent.click(screen.getByRole("button", { name: "Reconnect" }))
  act(() => write("Open https://login.example.com/device and enter ABCD\n"))
  const notice = within(band(/^Reconnecting…/))
  expect(notice.getByRole("log").textContent).toContain("ABCD")
  fireEvent.click(
    notice.getByRole("button", { name: "https://login.example.com/device" }),
  )
  expect(os.opened).toEqual([])
  notice.getByText(
    "Open this link in your browser? https://login.example.com/device",
  )
  fireEvent.click(notice.getByRole("button", { name: "Open link" }))
  await waitFor(() =>
    expect(os.opened).toEqual(["https://login.example.com/device"]),
  )

  await act(async () =>
    answer.reject(
      new ConnectFailed({
        ...connectFailureOf("auth exec command `login` failed"),
        stage: "authCommand",
        cause: { kind: "commandFailed" },
        output: "session expired",
      }),
    ),
  )
  const failed = band("Could not reconnect: auth exec command `login` failed")
  expect(within(failed).getByText("Stopped at: Auth command")).toBeTruthy()
  expect(within(failed).getByRole("log").textContent).toBe("session expired")
})
