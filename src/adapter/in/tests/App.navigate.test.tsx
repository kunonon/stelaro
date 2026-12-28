import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import {
  chooseAction,
  fakeApi,
  manifestText,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import type { ClusterApi } from "@/port/cluster-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

type Body = Record<"metadata" | "spec", Record<string, unknown>>

// Adds the owner ReplicaSet (uid is ownerUid) and Node to the Pod body. edit can change the body on
// each read.
function withOwner(
  api: ClusterApi,
  ownerUid = "uid-of-body",
  edit: (body: Body, kind: string) => void = () => {},
) {
  const getResource = api.getResource
  api.getResource = async (connectionId, target) => {
    const body = (await getResource(connectionId, target)) as Body
    if (target.kind.kind === "Pod") {
      body.metadata.ownerReferences = [
        {
          apiVersion: "apps/v1",
          kind: "ReplicaSet",
          name: "web-7c9f",
          uid: ownerUid,
          controller: true,
        },
      ]
      body.spec.nodeName = "n1"
      body.spec.serviceAccountName = "robot"
    }
    edit(body, target.kind.kind)
    return body
  }
}

const button = (name: string) => screen.getByRole("button", { name })
const title = () => screen.getByRole("dialog").querySelector("h2")
const press = (element: Element) => {
  fireEvent.pointerDown(element)
  fireEvent.mouseDown(element)
  fireEvent.pointerUp(element)
  fireEvent.mouseUp(element)
  fireEvent.click(element)
}

async function openDeployment() {
  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await screen.findByRole("cell", { name: /^web-1/ })
}

// Opens a Deployment and moves to a Pod from a row of the Pods table.
async function openPodOfDeployment() {
  await openDeployment()
  fireEvent.click(screen.getByRole("cell", { name: /^web-1/ }))
  await screen.findByRole("button", { name: "Open ReplicaSet/web-7c9f" })
}

it("pressing a Pods row, owner or Node replaces the same pane with its detail, and Back returns one by one", async () => {
  const { api, listed } = fakeApi()
  withOwner(api)
  await openCluster(api)
  await openDeployment()
  const pane = screen.getByRole("dialog")
  // When first opened, no Back is shown and focus does not move to the title.
  expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull()
  expect(document.activeElement).not.toBe(title())

  fireEvent.click(screen.getByRole("cell", { name: /^web-1/ }))
  await screen.findByRole("button", { name: "Open ReplicaSet/web-7c9f" })
  // The pane itself is not recreated (the appear animation is not replayed).
  expect(screen.getByRole("dialog")).toBe(pane)
  expect(title()?.textContent).toBe("web-1")
  expect(document.activeElement).toBe(title())

  fireEvent.click(button("Open ReplicaSet/web-7c9f"))
  expect(title()?.textContent).toBe("web-7c9f")
  expect(document.activeElement).toBe(title())
  await screen.findByText("ReplicaSet in kube-system")
  fireEvent.click(button("Back to Pod/web-1"))
  expect(title()?.textContent).toBe("web-1")
  expect(document.activeElement).toBe(title())

  // For a Node, the Pods placed on it appear in the Pods tab.
  fireEvent.click(await screen.findByRole("button", { name: "Open Node/n1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Pods" }))
  await screen.findByRole("cell", { name: /^coredns-1/ })
  expect(listed).toContain("c1:pods?spec.nodeName=n1")
  fireEvent.click(button("Back to Pod/web-1"))
  fireEvent.click(button("Back to Deployment/deployments-1"))
  expect(title()?.textContent).toBe("deployments-1")
  // Even when history is back to one entry, the pressed button disappears, so move to the title.
  expect(document.activeElement).toBe(title())
  expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull()
  expect(screen.getByRole("dialog")).toBe(pane)
})

it("closing discards history, and reopening from the list shows no Back", async () => {
  const { api } = fakeApi()
  withOwner(api)
  await openCluster(api)
  await openPodOfDeployment()
  fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())

  fireEvent.click(screen.getByRole("cell", { name: "deployments-1" }))
  await screen.findByRole("dialog")
  expect(title()?.textContent).toBe("deployments-1")
  expect(screen.queryByRole("button", { name: /^Back to/ })).toBeNull()
})

it("a target whose kind is not found on the cluster is shown as plain text, not a link", async () => {
  const { api } = fakeApi()
  withOwner(api)
  await openCluster(api)
  await openPodOfDeployment()
  // The fake cluster's kind list has no ServiceAccount.
  const value = within(screen.getByRole("dialog")).getByText("robot")
  expect(value.closest("button")).toBeNull()
})

it("reports if the owner uid differs from the reference, and does not compare when returning", async () => {
  const { api } = fakeApi()
  withOwner(api, "uid-of-old-owner")
  await openCluster(api)
  await openPodOfDeployment()
  fireEvent.click(button("Open ReplicaSet/web-7c9f"))
  const notice =
    "This ReplicaSet has a different UID from the owner reference in Pod/web-1. It may not be the actual owner."
  expect(await screen.findByText(notice)).toBeTruthy()
  cleanup()

  const same = fakeApi()
  withOwner(same.api)
  await openCluster(same.api)
  await openPodOfDeployment()
  fireEvent.click(button("Open ReplicaSet/web-7c9f"))
  // UID is folded under "Show all".
  fireEvent.click(await screen.findByRole("button", { name: "Show all" }))
  expect(screen.getByText("uid-of-body")).toBeTruthy()
  expect(screen.queryByText(/different UID/)).toBeNull()
})

it("when the target cannot be read, shows the API server reason and Back returns", async () => {
  const { api } = fakeApi()
  withOwner(api, undefined, (_body, kind) => {
    if (kind === "ReplicaSet") throw 'replicasets.apps "web-7c9f" not found'
  })
  await openCluster(api)
  await openPodOfDeployment()
  fireEvent.click(button("Open ReplicaSet/web-7c9f"))
  expect(
    await screen.findByText('replicasets.apps "web-7c9f" not found'),
  ).toBeTruthy()
  fireEvent.click(button("Back to Pod/web-1"))
  await screen.findByRole("button", { name: "Open ReplicaSet/web-7c9f" })
})

// Things to lose. Created in the Pod detail and left back on the overview tab.
const LOSSES = {
  edits: {
    close: "Discard unsaved changes?",
    away: "Discard unsaved changes?",
    cancel: "Keep editing",
    make: async () => {
      fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
      fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
        target: { value: `${manifestText()}# edited\n` },
      })
    },
  },
  terminal: {
    close: "Close the terminal session?",
    away: "Close the terminal session?",
    cancel: "Keep open",
    make: async () => {
      fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
      fireEvent.click(button("Shell"))
      await act(async () => {})
    },
  },
  transfer: {
    close: "Close the pane and cancel the file transfer?",
    away: "Leave this resource and cancel the file transfer?",
    cancel: "Keep open",
    make: async () => {
      fireEvent.click(screen.getByRole("tab", { name: "Files" }))
      fireEvent.click(button("Choose files…"))
      await act(async () => {})
    },
  },
}

// As when pressing by keyboard, place focus before pressing.
const focusAndClick = (element: HTMLElement) => {
  element.focus()
  fireEvent.click(element)
  return element
}
// With focus inside the pane, perform an operation elsewhere.
const fromTab = (act: () => void) => {
  const tab = screen.getByRole("tab", { name: "Overview" })
  tab.focus()
  act()
  return tab
}

// Routes that leave the Pod detail, and the resource shown after confirming (null closes the pane).
// Returns the element that had focus before the operation.
const LEAVES: [
  string,
  "close" | "away",
  string | null,
  () => HTMLElement | Promise<HTMLElement>,
][] = [
  ["×", "close", null, () => focusAndClick(button("Close"))],
  [
    "Escape",
    "close",
    null,
    () =>
      fromTab(() =>
        fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }),
      ),
  ],
  [
    "a background press",
    "close",
    null,
    () =>
      fromTab(() =>
        press(
          document.querySelector('[data-slot="sheet-overlay"]') as HTMLElement,
        ),
      ),
  ],
  [
    "Show resources",
    "close",
    null,
    () => chooseAction("Show resources in kube-system"),
  ],
  [
    "a link",
    "away",
    "web-7c9f",
    () => focusAndClick(button("Open ReplicaSet/web-7c9f")),
  ],
  [
    "Back",
    "away",
    "deployments-1",
    () => focusAndClick(button("Back to Deployment/deployments-1")),
  ],
]

it.each(
  LEAVES.flatMap(([way, to, next, go]) =>
    (["edits", "terminal", "transfer"] as const).map(
      (loss) => [way, loss, to, next, go] as const,
    ),
  ),
)(
  "leaving via %s asks if something would be lost (%s), stays on cancel and proceeds on confirm",
  async (_way, name, to, next, go) => {
    const { api, terminals, transfers } = fakeApi()
    withOwner(api)
    const { desktop, picked } = fakeDesktopApi()
    picked.files = ["/Users/me/a.txt"]
    await openCluster(api, undefined, desktop)
    await openPodOfDeployment()
    const loss = LOSSES[name]
    await loss.make()
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }))

    const from = await go()
    const question = screen.getByRole("alert")
    expect(question.textContent).toContain(loss[to])
    expect(title()?.textContent).toBe("web-1")
    fireEvent.click(within(question).getByRole("button", { name: loss.cancel }))
    expect(screen.queryByRole("alert")).toBeNull()
    expect(title()?.textContent).toBe("web-1")
    expect(document.activeElement).toBe(from)
    expect(terminals.closed + transfers.cancelled).toBe(0)

    await go()
    fireEvent.click(
      within(screen.getByRole("alert")).getByRole("button", {
        name: name === "edits" ? "Discard" : to === "away" ? "Leave" : "Close",
      }),
    )
    if (next === null)
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    else {
      expect(title()?.textContent).toBe(next)
      expect(document.activeElement).toBe(title())
    }
    expect(terminals.closed).toBe(name === "terminal" ? 1 : 0)
    expect(transfers.cancelled).toBe(name === "transfer" ? 1 : 0)
  },
)

// Kinds that show the Pods table have no terminal or files, so the only loss is edits.
it("moving via a Pods row also asks if there are unsaved edits", async () => {
  const { api } = fakeApi()
  withOwner(api)
  await openCluster(api)
  await openDeployment()
  await LOSSES.edits.make()
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  const row = screen
    .getByRole("cell", { name: /^web-1/ })
    .closest("tr") as HTMLElement
  focusAndClick(row)
  expect(screen.getByRole("alert").textContent).toContain(
    "Discard unsaved changes?",
  )
  fireEvent.click(button("Keep editing"))
  expect(title()?.textContent).toBe("deployments-1")
  expect(document.activeElement).toBe(row)
  fireEvent.click(screen.getByRole("cell", { name: /^web-1/ }))
  fireEvent.click(button("Discard"))
  expect(title()?.textContent).toBe("web-1")
  expect(document.activeElement).toBe(title())
})

it("deleting a traced-to Pod returns to the previous resource without closing the pane, as the question says", async () => {
  const { api, deleted } = fakeApi()
  withOwner(api)
  await openCluster(api)
  await openPodOfDeployment()
  await LOSSES.edits.make()
  fireEvent.click(button("Delete"))
  expect(screen.getByRole("alert").textContent).toContain(
    "The pane goes back to Deployment/deployments-1 and discards unsaved changes.",
  )
  fireEvent.click(button("Delete pod"))
  await waitFor(() => expect(title()?.textContent).toBe("deployments-1"))
  expect(deleted).toHaveLength(1)
  expect(screen.queryByRole("alert")).toBeNull()
})

// Confirms Delete of the Pod traced to and proceeds to waiting for the response. The return value
// delivers the response.
async function startDeletion() {
  const { api } = fakeApi()
  withOwner(api)
  const reply = { succeed: () => {}, fail: (_reason: string) => {} }
  api.deleteObject = () =>
    new Promise((resolve, reject) => {
      reply.succeed = () =>
        resolve({ kind: "done", object: null, warnings: [] })
      reply.fail = reject
    })
  await openCluster(api)
  await openPodOfDeployment()
  focusAndClick(button("Delete"))
  fireEvent.click(button("Delete pod"))
  return reply
}

it("returning after deletion moves focus inside the pane to the title and does not steal focus moved outside", async () => {
  const inside = await startDeletion()
  await act(async () => inside.succeed())
  expect(title()?.textContent).toBe("deployments-1")
  expect(document.activeElement).toBe(title())
  cleanup()

  const outside = await startDeletion()
  const other = button("New Tab")
  other.focus()
  await act(async () => outside.succeed())
  expect(title()?.textContent).toBe("deployments-1")
  expect(document.activeElement).toBe(other)
})

it("leaving while deleting a Pod asks, warning that the result will not be shown; on failure withdraws it and gives the reason", async () => {
  const reply = await startDeletion()
  const note =
    "The pod is still being deleted, and the result will not be shown here if you leave. Leave this resource?"
  fireEvent.click(button("Open ReplicaSet/web-7c9f"))
  expect(screen.getByRole("alert").textContent).toContain(note)
  fireEvent.click(button("Keep open"))
  expect(title()?.textContent).toBe("web-1")

  fireEvent.click(button("Back to Deployment/deployments-1"))
  expect(screen.getByRole("alert").textContent).toContain(note)
  await act(async () => reply.fail("pods is forbidden"))
  expect(screen.getByRole("alert").textContent).toBe(
    "The change was not sent Pods is forbidden",
  )
  expect(title()?.textContent).toBe("web-1")
  cleanup()

  await startDeletion()
  fireEvent.click(button("Back to Deployment/deployments-1"))
  fireEvent.click(button("Leave"))
  expect(title()?.textContent).toBe("deployments-1")
})

it("just drag-selecting a link name does not open it, and it opens by keyboard", async () => {
  const { api } = fakeApi()
  withOwner(api)
  await openCluster(api)
  await openPodOfDeployment()
  const link = await screen.findByRole("button", { name: "Open Node/n1" })
  window.getSelection()?.selectAllChildren(link)
  // A mouse click has detail 1 or more, a click by key 0.
  fireEvent.click(link, { detail: 1 })
  expect(title()?.textContent).toBe("web-1")
  fireEvent.click(link, { detail: 0 })
  expect(title()?.textContent).toBe("n1")
  window.getSelection()?.removeAllRanges()
})

// With the fake clock, advance 10 seconds with the overview shown.
async function withFakeTimers(body: () => Promise<void>) {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    await body()
  } finally {
    // Flush the timers left on the fake clock while still fake, then restore.
    cleanup()
    await vi.runOnlyPendingTimersAsync()
    vi.useRealTimers()
  }
}
const tick = () => act(() => vi.advanceTimersByTimeAsync(AUTO_REFRESH_MS + 100))

it("the overview refreshes every 10s. YAML follows if unedited, else is kept and the change reported", () =>
  withFakeTimers(async () => {
    const { api } = fakeApi()
    let version = 7
    withOwner(api, undefined, (body, kind) => {
      if (kind !== "Deployment") return
      body.metadata.resourceVersion = String(version)
      body.spec.replicas = version
    })
    await openCluster(api)
    await openDeployment()
    expect(screen.getByText("Waiting for pods: 0 of 7 created")).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
    // While YAML is shown, it also re-reads in the background.
    version = 7.5
    await tick()
    expect(manifestText()).toContain("replicas: 7.5")
    expect(screen.queryByText(/^Changed on the cluster/)).toBeNull()
    const edited = `${manifestText()}# edited\n`
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: { value: edited },
    })

    fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
    version = 8
    await tick()
    expect(screen.getByText("Waiting for pods: 0 of 8 created")).toBeTruthy()
    fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
    expect(manifestText()).toBe(edited)
    expect(screen.getByText(/^Changed on the cluster/)).toBeTruthy()

    fireEvent.click(button("Revert"))
    expect(manifestText()).toContain("replicas: 8")
    expect(screen.queryByText(/^Changed on the cluster/)).toBeNull()

    fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
    version = 9
    await tick()
    fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
    expect(manifestText()).toContain("replicas: 9")
  }))

it("if it disappears externally while open, keeps contents and puts the API server reason atop the overview", () =>
  withFakeTimers(async () => {
    const { api } = fakeApi()
    let gone = false
    withOwner(api, undefined, (_body, kind) => {
      if (gone && kind === "Pod") throw 'pods "web-1" not found'
    })
    await openCluster(api)
    await openPodOfDeployment()
    // The announcement container exists before the notice appears.
    const status = within(screen.getByRole("tabpanel", { name: "Overview" }))
      .getAllByRole("status")
      .find((element) => element.textContent === "")
    gone = true
    await tick()
    const notice = screen.getByText(
      /^Showing what was read at .+\. Could not refresh: pods "web-1" not found$/,
    )
    expect(notice.parentElement).toBe(status)
    expect(button("Open Node/n1")).toBeTruthy()
  }))

it("if it becomes another object with the same name, reports without taking it in", () =>
  withFakeTimers(async () => {
    const { api } = fakeApi()
    let uid = "uid-of-body"
    withOwner(api, undefined, (body, kind) => {
      if (kind === "Deployment") body.metadata.uid = uid
    })
    await openCluster(api)
    await openDeployment()
    fireEvent.click(button("Show all"))
    expect(screen.getByText("uid-of-body")).toBeTruthy()
    uid = "uid-of-new"
    await tick()
    expect(
      screen.getByText(/^The old one is still shown\. Last read at/),
    ).toBeTruthy()
    expect(screen.queryByText("uid-of-new")).toBeNull()
    // Even if the new object is shown while editing, edits to the previous one remain and no merge
    // entry is shown.
    await LOSSES.edits.make()
    fireEvent.click(button("Show the new one"))
    expect(
      await screen.findByText(
        /^Your edits were made to the old one\. Revert them in YAML/,
      ),
    ).toBeTruthy()
    expect(
      screen.queryByRole("button", { name: "Reload and keep my edits" }),
    ).toBeNull()
    fireEvent.click(button("Revert"))
    expect(manifestText()).toContain("uid-of-new")
    fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
    expect(await screen.findByText("uid-of-new")).toBeTruthy()
    expect(screen.queryByText(/^This is a new resource/)).toBeNull()
  }))

it("when the Pod list cannot be read, shows the reason and Retry, which works even while editing", async () => {
  const { api } = fakeApi()
  const listResources = api.listResources
  let denied = true
  api.listResources = (connectionId, kind, ...rest) =>
    denied && kind.kind === "Pod" && rest[1]
      ? Promise.reject("pods is forbidden")
      : listResources(connectionId, kind, ...rest)
  await openCluster(api)
  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await screen.findByText("Cannot list pods: pods is forbidden")
  expect(screen.queryByText("No pods")).toBeNull()
  await LOSSES.edits.make()
  const edited = manifestText()

  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  denied = false
  fireEvent.click(button("Retry"))
  await screen.findByRole("cell", { name: /^web-1/ })
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  expect(manifestText()).toBe(edited)
})
