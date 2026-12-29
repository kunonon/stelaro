import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import { fakeApi, openCluster } from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"

// The terminal (xterm.js) and Monaco do not work in jsdom, so they are replaced with the parts in
// fake-ui.tsx.
// The terminal gets buttons that stand for the leave key (Ctrl+Shift+X) and for pressing a link in
// the output.
vi.mock("@/adapter/in/ui/terminal", async () => {
  const { createElement, Fragment } = await import("react")
  const fake = await import("@/adapter/in/tests/fake-ui")
  return {
    Terminal: (
      props: Parameters<typeof fake.Terminal>[0] & {
        onLeave?: () => void
        onLink?: (url: string) => void
        clipboard?: {
          keys: string
          onCopy: (text: string) => void
          onPaste: () => Promise<string | null>
        }
      },
    ) =>
      createElement(
        Fragment,
        null,
        createElement(fake.Terminal, props),
        createElement(
          "button",
          { type: "button", onClick: () => props.onLeave?.() },
          "Press Ctrl+Shift+X",
        ),
        createElement(
          "button",
          { type: "button", onClick: () => props.onLink?.(LINK) },
          "Click terminal link",
        ),
        ...["https://user:pass@example.com/login", "javascript:alert(1)"].map(
          (url) =>
            createElement(
              "button",
              { type: "button", key: url, onClick: () => props.onLink?.(url) },
              `Click ${url}`,
            ),
        ),
        // Accept copy and paste keys only when the OS says so.
        props.clipboard &&
          createElement(
            "button",
            {
              type: "button",
              onClick: () => props.clipboard?.onCopy("selected text"),
            },
            `Copy with ${props.clipboard.keys} keys`,
          ),
        props.clipboard &&
          createElement(
            "button",
            {
              type: "button",
              onClick: () =>
                void props.clipboard?.onPaste().then((text) =>
                  fireEvent.change(screen.getByLabelText("Terminal input"), {
                    target: { value: `pasted:${text}` },
                  }),
                ),
            },
            "Paste with keys",
          ),
      ),
  }
})
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

// A link written in terminal output. Even a long URL is shown in full in the band.
const LINK = vi.hoisted(
  () =>
    "https://example.com/a/very/long/path/that/keeps/going?query=1#fragment",
)

// Guidance on the key to leave the terminal, added to the status line after connecting and after
// ending.
const LEAVE_HINT = "Press Ctrl+Shift+X to move focus out of the terminal."

afterEach(() => {
  cleanup()
  // Do not carry replacements such as matchMedia over to later tests.
  vi.unstubAllGlobals()
})

it("opens Shell in the Pod's Terminal tab, exchanges input and output, and asks before closing", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))

  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  // Wait for opening to finish.
  await act(async () => {})
  expect(terminals.opened).toEqual([
    {
      namespace: "kube-system",
      pod: "pods-1",
      container: "app",
      mode: { kind: "shell" },
      cols: 100,
      rows: 30,
    },
  ])
  // Cannot open again while connected.
  for (const name of ["Shell", "Attach", "Debug…"])
    expect(screen.queryByRole("button", { name })).toBeNull()
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: false,
    }),
  )
  expect(screen.getByText(`Shell in app. ${LEAVE_HINT}`)).toBeTruthy()

  act(() =>
    terminals.emit({
      kind: "output",
      data: new TextEncoder().encode("hello\r\n"),
    }),
  )
  expect(screen.getByLabelText("Terminal output").textContent).toContain(
    "hello",
  )
  fireEvent.change(screen.getByLabelText("Terminal input"), {
    target: { value: "ls" },
  })
  expect(terminals.sent).toEqual(["ls"])

  // Changes in terminal columns and rows reach the session.
  fireEvent.click(screen.getByRole("button", { name: "Resize terminal" }))
  expect(terminals.resized).toEqual([{ cols: 120, rows: 40 }])

  // Escape inside the terminal is used by the terminal. The pane is not closed.
  fireEvent.keyDown(screen.getByLabelText("Terminal input"), { key: "Escape" })
  expect(screen.queryByRole("dialog")).not.toBeNull()

  // Closing with the terminal open asks, and closing also closes the terminal.
  fireEvent.click(screen.getByRole("button", { name: "Close" }))
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain("Close the terminal session?")
  fireEvent.click(within(question).getByRole("button", { name: "Close" }))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  expect(terminals.closed).toBe(1)
})

// Starts on the Debug working screen by writing an image (default if not written).
async function startDebug(image?: string) {
  fireEvent.click(screen.getByRole("button", { name: "Debug…" }))
  if (image !== undefined)
    fireEvent.change(screen.getByRole("textbox", { name: "Image" }), {
      target: { value: image },
    })
  fireEvent.click(screen.getByRole("button", { name: "Add and connect" }))
  await act(async () => {})
}

it("Debug adds an ephemeral container with the written image and shows why it ended", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))

  // End after opening finishes (the path where it ends before opening finishes is checked by the
  // hook test).
  await startDebug("nicolaka/netshoot")
  expect(terminals.opened[0].mode).toEqual({
    kind: "debug",
    uid: "uid-of-body",
    image: "nicolaka/netshoot",
    securityContext: { capabilities: { add: ["SYS_PTRACE"] } },
    volumeMounts: [],
  })
  act(() =>
    terminals.emit({
      kind: "status",
      message: "Waiting for the debug container: ContainerCreating",
    }),
  )
  expect(
    screen.getByText("Waiting for the debug container: ContainerCreating"),
  ).toBeTruthy()
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "debugger-abcde",
      input: true,
      stdinOnce: false,
    }),
  )
  expect(
    screen.getByText(
      `Debug container debugger-abcde, sharing processes with app. ${LEAVE_HINT}`,
    ),
  ).toBeTruthy()

  // Switching to readonly, the implementation closes it and reports why.
  act(() =>
    terminals.emit({ kind: "end", error: "read-only mode was turned on" }),
  )
  expect(
    screen.getByText(
      `Session ended: read-only mode was turned on. ${LEAVE_HINT}`,
    ),
  ).toBeTruthy()
  // It ended after opening finished, so the receiver of the end cleans up the terminal left on the
  // implementation side.
  expect(terminals.closed).toBe(1)
})

it("the Image field has a visible label and starting while empty uses the default image", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(screen.getByRole("button", { name: "Debug…" }))

  const image = screen.getByLabelText<HTMLInputElement>("Image")
  expect(screen.getByText("Image").tagName).toBe("LABEL")
  // Even when emptied, show in the field what will be used.
  expect(image.placeholder).toBe("busybox")
  fireEvent.change(image, { target: { value: " " } })
  fireEvent.click(screen.getByRole("button", { name: "Add and connect" }))
  expect(terminals.opened[0].mode).toMatchObject({
    kind: "debug",
    image: "busybox",
  })
})

it("attaching to a stdinOnce container says that closing also closes standard input", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))

  fireEvent.click(screen.getByRole("button", { name: "Attach" }))
  await act(async () => {})
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: true,
    }),
  )
  expect(
    screen.getByText(
      `Attached to app. Disconnecting closes its input (stdinOnce), which may end its main process. ${LEAVE_HINT}`,
    ),
  ).toBeTruthy()
})

async function openTerminalTab() {
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
}

it("attaching to a container that does not read standard input says only output appears", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openTerminalTab()

  fireEvent.click(screen.getByRole("button", { name: "Attach" }))
  await act(async () => {})
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: false,
      stdinOnce: false,
    }),
  )

  expect(
    screen.getByText(
      `Attached to app. It does not read input, so only its output is shown. ${LEAVE_HINT}`,
    ),
  ).toBeTruthy()
})

it("pressing Disconnect closes the terminal and puts it in the ended state", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openTerminalTab()
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: false,
    }),
  )
  expect(screen.queryByRole("button", { name: "Disconnect" })).not.toBeNull()

  fireEvent.click(screen.getByRole("button", { name: "Disconnect" }))

  expect(terminals.closed).toBe(1)
  expect(screen.getByText(`Session ended. ${LEAVE_HINT}`)).toBeTruthy()
  expect(screen.queryByRole("button", { name: "Disconnect" })).toBeNull()
  // Can reconnect.
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Shell" }).disabled,
  ).toBe(false)
})

it("the terminal is not created until the Terminal tab is opened, and keeps output across tab switches", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  expect(screen.queryByLabelText("Terminal output")).toBeNull()

  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
  act(() => {
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: false,
    })
    terminals.emit({
      kind: "output",
      data: new TextEncoder().encode("hello\r\n"),
    })
  })

  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))

  expect(screen.getByLabelText("Terminal output").textContent).toContain(
    "hello",
  )
  expect(screen.getByText(`Shell in app. ${LEAVE_HINT}`)).toBeTruthy()
  expect(terminals.opened).toHaveLength(1)
  expect(terminals.closed).toBe(0)
})

it("selecting an ephemeral container shows why Debug cannot be pressed", async () => {
  const { api, terminals } = fakeApi()
  const baseGet = api.getResource
  api.getResource = async (connectionId, target) => {
    const pod = (await baseGet(connectionId, target)) as { spec: object }
    return {
      ...pod,
      spec: { ...pod.spec, ephemeralContainers: [{ name: "debugger-abcde" }] },
    }
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))

  const reason =
    "Debug cannot target an ephemeral container. Select a regular container."
  expect(
    screen
      .getByRole("button", { name: "Debug…" })
      .getAttribute("aria-describedby"),
  ).toBeNull()
  const option = screen.getByRole("option", {
    name: "debugger-abcde (ephemeral)",
  })
  fireEvent.change(option.closest("select") as HTMLSelectElement, {
    target: { value: "debugger-abcde" },
  })
  // Focusable by keyboard, and focus opens a Tooltip with the reason. It reaches assistive
  // technology as a description.
  const debug = screen.getByRole("button", { name: "Debug…" })
  expect(debug.getAttribute("aria-disabled")).toBe("true")
  const describedBy = debug.getAttribute("aria-describedby")
  expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(
    reason,
  )
  act(() => debug.focus())
  expect(await screen.findAllByText(reason)).toHaveLength(2)
  fireEvent.click(debug)
  expect(terminals.opened).toEqual([])
})

it("selecting a sidecar shows why Debug cannot be pressed", async () => {
  const { api, terminals } = fakeApi()
  const baseGet = api.getResource
  api.getResource = async (connectionId, target) => {
    const pod = (await baseGet(connectionId, target)) as { spec: object }
    return {
      ...pod,
      spec: {
        ...pod.spec,
        initContainers: [
          { name: "proxy", image: "envoy", restartPolicy: "Always" },
        ],
      },
    }
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))

  const option = screen.getByRole("option", { name: "proxy (sidecar)" })
  fireEvent.change(option.closest("select") as HTMLSelectElement, {
    target: { value: "proxy" },
  })
  const debug = screen.getByRole("button", { name: "Debug…" })
  expect(debug.getAttribute("aria-disabled")).toBe("true")
  const describedBy = debug.getAttribute("aria-describedby")
  expect(describedBy && document.getElementById(describedBy)?.textContent).toBe(
    "Debug cannot target a sidecar. Select a regular container.",
  )
  fireEvent.click(debug)
  expect(terminals.opened).toEqual([])
})

it("while readonly, Shell, Attach and Debug cannot be pressed", async () => {
  const { api, terminals } = fakeApi()
  // New tabs open Read-only, so operate without making it Writable.
  await openCluster(api, undefined, undefined, { writable: false })
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))

  for (const name of ["Shell", "Attach", "Debug…"]) {
    const button = screen.getByRole("button", { name })
    expect(button.getAttribute("aria-disabled")).toBe("true")
    expect(button.querySelector('svg[data-icon="lock"]')).not.toBeNull()
    fireEvent.click(button)
  }
  expect(terminals.opened).toEqual([])
})

it("details of non-Pods have no Terminal tab", async () => {
  const { api } = fakeApi()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "Deployments" }))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  await screen.findByRole("dialog")
  expect(screen.queryByRole("tab", { name: "Terminal" })).toBeNull()
})

it("once Debug connects, re-reads details and lists the added container with (ephemeral) in selects", async () => {
  const { api, terminals } = fakeApi()
  const baseGet = api.getResource
  // Reading after Debug connects includes the added container.
  let debugAdded = false
  let reads = 0
  api.getResource = async (connectionId, target) => {
    reads += 1
    const pod = (await baseGet(connectionId, target)) as { spec: object }
    return debugAdded
      ? {
          ...pod,
          spec: {
            ...pod.spec,
            ephemeralContainers: [{ name: "debugger-abcde" }],
          },
        }
      : pod
  }
  const logContainers: (string | null)[] = []
  const baseStream = api.streamLogs
  api.streamLogs = (connectionId, target, onEvent) => {
    logContainers.push(target.container)
    return baseStream(connectionId, target, onEvent)
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  await startDebug()
  const readsBefore = reads
  debugAdded = true
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "debugger-abcde",
      input: true,
      stdinOnce: false,
    }),
  )

  expect(
    await screen.findByRole("option", { name: "debugger-abcde (ephemeral)" }),
  ).toBeTruthy()
  expect(reads).toBe(readsBefore + 1)

  // Mark the log options too, but pass only the name to the log request.
  fireEvent.click(screen.getByRole("tab", { name: "Logs" }))
  const option = screen.getByRole("option", {
    name: "debugger-abcde (ephemeral)",
  })
  fireEvent.change(option.closest("select") as HTMLSelectElement, {
    target: { value: "debugger-abcde" },
  })
  await waitFor(() => expect(logContainers).toContain("debugger-abcde"))
  expect(logContainers.every((name) => !name?.includes("(ephemeral)"))).toBe(
    true,
  )
})

it("keeps the body when Debug connects and re-reads details while editing YAML", async () => {
  const { api, terminals } = fakeApi()
  const baseGet = api.getResource
  let reads = 0
  api.getResource = async (connectionId, target) => {
    reads += 1
    return baseGet(connectionId, target)
  }
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await screen.findByText("Running")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const manifest = screen.getByRole<HTMLTextAreaElement>("textbox", {
    name: "Manifest",
  })
  fireEvent.change(manifest, {
    target: { value: `${manifest.value}# draft\n` },
  })
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  await startDebug()
  const readsBefore = reads
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "debugger-abcde",
      input: true,
      stdinOnce: false,
    }),
  )
  await act(async () => {})

  expect(reads).toBe(readsBefore + 1)
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
      .value,
  ).toContain("# draft")
})

it("Ctrl+Shift+X after connecting focuses Disconnect above the terminal; before, the Container select", async () => {
  const { api, terminals } = fakeApi()
  await openCluster(api)
  await openTerminalTab()

  fireEvent.click(screen.getByRole("button", { name: "Press Ctrl+Shift+X" }))
  expect(document.activeElement).toBe(
    screen.getByRole("combobox", { name: "Container" }),
  )

  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: false,
    }),
  )
  fireEvent.click(screen.getByRole("button", { name: "Press Ctrl+Shift+X" }))
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Disconnect" }),
  )
})

it("pressing a terminal link confirms in a band showing the full URL; Open link opens it, Cancel does not", async () => {
  const { api } = fakeApi()
  const { desktop, opened } = fakeDesktopApi()
  await openCluster(api, undefined, desktop)
  await openTerminalTab()

  fireEvent.click(screen.getByRole("button", { name: "Click terminal link" }))
  let question = screen.getByRole("alert")
  expect(question.textContent).toContain(
    `Open this link in your browser? ${LINK}`,
  )
  fireEvent.click(within(question).getByRole("button", { name: "Cancel" }))
  expect(screen.queryByRole("alert")).toBeNull()
  expect(opened).toEqual([])

  fireEvent.click(screen.getByRole("button", { name: "Click terminal link" }))
  question = screen.getByRole("alert")
  fireEvent.click(within(question).getByRole("button", { name: "Open link" }))
  await waitFor(() => expect(opened).toEqual([LINK]))
})

it("terminal links open with credentials stripped; non-http(s) ones are refused on the status line unasked", async () => {
  const { desktop, opened } = fakeDesktopApi()
  await openCluster(fakeApi().api, undefined, desktop)
  await openTerminalTab()

  fireEvent.click(
    screen.getByRole("button", { name: "Click javascript:alert(1)" }),
  )
  expect(screen.queryByRole("alert")).toBeNull()
  const refused = /Could not open the link: only http and https links open/
  expect(screen.getByText(refused)).toBeTruthy()

  fireEvent.click(
    screen.getByRole("button", {
      name: "Click https://user:pass@example.com/login",
    }),
  )
  // On the next attempt, clear the previous reason.
  expect(screen.queryByText(refused)).toBeNull()
  const question = screen.getByRole("alert")
  expect(question.textContent).toContain(
    "Open this link in your browser? https://example.com/login",
  )
  fireEvent.click(within(question).getByRole("button", { name: "Open link" }))
  await waitFor(() => expect(opened).toEqual(["https://example.com/login"]))
})

it("on Linux, terminal copy and paste keys use the OS clipboard; on macOS the terminal does not take them", async () => {
  const { api, terminals } = fakeApi()
  const { desktop, clipboard } = fakeDesktopApi({ os: "linux" })
  await openCluster(api, undefined, desktop)
  await openTerminalTab()
  fireEvent.click(screen.getByRole("button", { name: "Shell" }))
  await act(async () => {})
  act(() =>
    terminals.emit({
      kind: "connected",
      container: "app",
      input: true,
      stdinOnce: false,
    }),
  )

  fireEvent.click(
    await screen.findByRole("button", { name: "Copy with linux keys" }),
  )
  await waitFor(() => expect(clipboard.text).toBe("selected text"))
  clipboard.text = "from another app"
  fireEvent.click(screen.getByRole("button", { name: "Paste with keys" }))
  await waitFor(() =>
    expect(terminals.sent).toEqual(["pasted:from another app"]),
  )
  cleanup()

  await openCluster(fakeApi().api, undefined, fakeDesktopApi().desktop)
  await openTerminalTab()
  expect(screen.queryByRole("button", { name: /^Copy with/ })).toBeNull()
})
