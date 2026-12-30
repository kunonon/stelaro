import { cleanup, fireEvent, render, screen } from "@testing-library/react"
import type { ComponentProps } from "react"
import { afterEach, expect, it, vi } from "vitest"
import { ClusterPicker } from "@/adapter/in/components/ClusterPicker"
import type { ClusterContext, KubeconfigOverlap } from "@/domain/cluster"
import { choicesOf } from "@/domain/cluster-choices"
import {
  type ConnectFailure,
  connectFailureOf,
  NO_OUTPUT,
} from "@/domain/connect-failure"

afterEach(cleanup)

const NOW = Date.parse("2026-12-01T00:00:00Z")
const NO_LINK = {
  question: null,
  notice: "",
  request: () => {},
  cancel: () => {},
  confirm: () => {},
}

const NO_WSL = {
  available: false,
  distributions: null,
  error: "",
  retry: () => {},
}

const context = (command: string | null): ClusterContext => ({
  name: "prod",
  server: "https://prod.example.com",
  current: true,
  command,
})

const choices = (contexts: ClusterContext[]) =>
  choicesOf({ contexts, missing: null, skipped: [] }, { kind: "default" })
const PROD = choices([context(null)])[0].id

const picker = (props: Partial<ComponentProps<typeof ClusterPicker>>) => (
  <ClusterPicker
    mode="default"
    path=""
    choices={[]}
    files={null}
    recent={[]}
    missing={null}
    skipped={[]}
    selected=""
    aws={null}
    loading={false}
    connecting={false}
    error=""
    failure={null}
    output={NO_OUTPUT}
    link={NO_LINK}
    now={NOW}
    waiting={false}
    canWait={false}
    restoreNotice=""
    wsl={NO_WSL}
    distribution=""
    launchNamespace={null}
    onModeChange={() => {}}
    onPickFile={() => {}}
    onPickFolder={() => {}}
    onLoadText={() => {}}
    onDistribution={() => {}}
    onSelect={() => {}}
    onRecent={() => {}}
    onAwsProfile={() => {}}
    onSearch={() => {}}
    onConnect={() => {}}
    onWait={() => {}}
    onCancel={() => {}}
    {...props}
  />
)

const renderPicker = (props: Partial<ComponentProps<typeof ClusterPicker>>) =>
  render(picker(props))

const SKIPPED = /^Skipped paths in KUBECONFIG that do not exist/

it("shows the paths skipped from KUBECONFIG both when there are candidates and when there are none", () => {
  renderPicker({
    choices: choices([context(null)]),
    selected: PROD,
    skipped: ["/home/me/.kube/typo", "/tmp/gone"],
  })
  expect(screen.getByText(SKIPPED).textContent).toBe(
    "Skipped paths in KUBECONFIG that do not exist: /home/me/.kube/typo, /tmp/gone",
  )
  cleanup()

  // The reason for 0 items can be a typo, so show it alongside the 0 items guidance.
  renderPicker({ skipped: ["/home/me/.kube/typo"] })
  expect(screen.getByText(/The kubeconfig has no contexts/)).toBeTruthy()
  expect(screen.getByText(SKIPPED)).toBeTruthy()
  cleanup()

  renderPicker({ choices: choices([context(null)]), selected: PROD })
  expect(screen.queryByText(SKIPPED)).toBeNull()
})

it("adds that *** is a masked value only for commands that contain masked values", () => {
  const note = "Values of options that look like secrets are shown as ***."
  renderPicker({
    choices: choices([context("kubelogin get-token --client-secret ***")]),
    selected: PROD,
  })
  expect(
    screen.getByText("kubelogin get-token --client-secret ***"),
  ).toBeTruthy()
  expect(screen.getByText(note)).toBeTruthy()
  cleanup()

  renderPicker({
    choices: choices([context("aws eks get-token --cluster-name prod")]),
    selected: PROD,
  })
  expect(screen.getByText("aws eks get-token --cluster-name prod")).toBeTruthy()
  expect(screen.queryByText(note)).toBeNull()
})

it("shows why the previous launch's connection was not connected as a notice, not a failure bar", () => {
  renderPicker({
    restoreNotice:
      'The context "prod" from the last session is no longer in the kubeconfig.',
    error: "boom",
  })
  expect(
    screen
      .getByText(
        'The context "prod" from the last session is no longer in the kubeconfig.',
      )
      .getAttribute("role"),
  ).toBe("status")
  expect(screen.getByRole("alert").textContent).toBe("boom")
})

const failed = (change: Partial<ConnectFailure>): ConnectFailure => ({
  ...connectFailureOf("could not connect"),
  ...change,
})

it("shows the client certificate expiry, and signals with color and words when under 30 days or expired", () => {
  for (const [notAfter, text, tone] of [
    ["2026-12-31T00:00:00Z", "Expires in 30 days", "text-foreground"],
    ["2026-12-30T23:59:59Z", "Expires soon, in 29 days", "text-warning"],
    ["2026-11-28T00:00:00Z", "Expired 3 days ago", "text-destructive"],
  ]) {
    renderPicker({
      choices: choices([
        {
          ...context(null),
          certificate: {
            kind: "read",
            notBefore: "2026-01-01T00:00:00Z",
            notAfter,
          },
        },
      ]),
      selected: PROD,
    })
    expect(screen.getByText(new RegExp(`^${text}`)).className).toBe(tone)
    cleanup()
  }
  renderPicker({ choices: choices([context(null)]), selected: PROD })
  expect(screen.queryByText(/Client certificate/)).toBeNull()
})

it("states that a certificate not yet valid is not valid, not an expiry", () => {
  const certificate = {
    kind: "read",
    notBefore: "2026-12-02T00:00:00Z",
    notAfter: "2027-12-31T00:00:00Z",
  } as const
  renderPicker({
    choices: choices([{ ...context(null), certificate }]),
    selected: PROD,
  })
  expect(screen.getByText(/^Not valid yet \(from /).className).toBe(
    "text-warning",
  )
  expect(screen.queryByText(/Expires/)).toBeNull()
})

it("suggests the cause when rejected with 401 and the certificate has expired", () => {
  const certificate = {
    kind: "read",
    notBefore: "2026-01-01T00:00:00Z",
    notAfter: "2026-11-28T00:00:00Z",
  } as const
  const failure = failed({
    stage: "apiServer",
    cause: { kind: "unauthorized" },
  })
  renderPicker({
    choices: choices([{ ...context(null), certificate }]),
    selected: PROD,
    failure,
  })
  const alert = screen.getByRole("alert")
  expect(alert.textContent).toContain("Stopped at: API server")
  expect(alert.textContent).toContain(
    "Client certificate expired 3 days ago, which may be the cause.",
  )
})

it("passes URLs in authentication command output to the confirm handler without submitting the form on press, and emits no text color settings", () => {
  const request = vi.fn()
  const onConnect = vi.fn()
  renderPicker({
    choices: choices([context("login")]),
    selected: PROD,
    connecting: true,
    output: {
      text: "\u001b[33mOpen\u001b[0m https://login.example.com/device.\nwait 1\rwait 2\nCode: ABCD\n",
      dropped: 0,
    },
    link: { ...NO_LINK, request },
    onConnect,
  })
  const log = screen.getByRole("log", { name: "Output of the auth command" })
  expect([...log.children].map((line) => line.textContent)).toEqual([
    "Open https://login.example.com/device.",
    "wait 2",
    "Code: ABCD",
  ])
  fireEvent.click(
    screen.getByRole("button", { name: "https://login.example.com/device" }),
  )
  expect(request).toHaveBeenCalledExactlyOnceWith(
    "https://login.example.com/device",
  )
  expect(onConnect).not.toHaveBeenCalled()
})

it("offers Connect when reachable for failures that can be waited out, moving focus to Cancel while waiting and to Connect on cancel", () => {
  const props = {
    choices: choices([context(null)]),
    selected: PROD,
    failure: failed({ stage: "dns" }),
  }
  const { rerender } = renderPicker({ ...props, canWait: true })
  const wait = screen.getByRole("button", { name: "Connect when reachable" })
  wait.focus()
  rerender(picker({ ...props, canWait: true, waiting: true }))
  expect(screen.queryByText("Connect when reachable")).toBeNull()
  expect(screen.getByText(/^Waiting for/).role).toBe("status")
  const cancel = screen.getByRole("button", { name: "Cancel" })
  expect(document.activeElement).toBe(cancel)
  // Another connection can be chosen while waiting.
  expect(
    screen.getByRole<HTMLSelectElement>("combobox", { name: "Cluster" })
      .disabled,
  ).toBe(false)
  fireEvent.click(cancel)
  rerender(picker({ ...props, canWait: true }))
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: "Connect" }),
  )
  cleanup()

  renderPicker({ ...props, canWait: false })
  expect(screen.queryByText("Connect when reachable")).toBeNull()
})

it("moves focus from Cancel to the re-enabled Connect when connecting ends in failure", () => {
  const props = { choices: choices([context("login")]), selected: PROD }
  const connect = () => screen.getByRole("button", { name: "Connect" })
  const { rerender } = renderPicker({ ...props, waiting: true })
  // jsdom's focus() does not call React's onFocus, so also send focusIn.
  fireEvent.focusIn(screen.getByRole("button", { name: "Cancel" }))
  rerender(picker({ ...props, connecting: true }))
  // The verification value did not match, and the candidates are being re-read.
  rerender(picker({ ...props, loading: true }))
  expect(document.activeElement).not.toBe(connect())
  rerender(picker(props))
  expect(document.activeElement).toBe(connect())

  // Do not move the focus of a user who is outside Cancel.
  connect().blur()
  rerender(picker({ ...props, connecting: true }))
  rerender(picker(props))
  expect(document.activeElement).toBe(document.body)
})

it("renders the authentication command output element before text arrives, and keeps the remaining line elements when leading lines are dropped", () => {
  const props = {
    choices: choices([context("login")]),
    selected: PROD,
    connecting: true,
  }
  const { rerender } = renderPicker(props)
  const log = screen.getByRole("log")
  expect(log.tabIndex).toBe(-1)
  rerender(picker({ ...props, output: { text: "a\nb\n", dropped: 0 } }))
  expect(screen.getByRole("log")).toBe(log)
  expect(log.tabIndex).toBe(0)
  const second = log.children[1]
  rerender(picker({ ...props, output: { text: "b\nc\n", dropped: 1 } }))
  expect(log.children[0]).toBe(second)
  expect(second.textContent).toBe("b")
})

it("withdraws the unanswered URL question when the authentication command output disappears", () => {
  const cancel = vi.fn()
  const props = {
    choices: choices([context("login")]),
    selected: PROD,
    output: { text: "Open https://login.example.com", dropped: 0 },
    link: {
      ...NO_LINK,
      question: {
        question: "Open this link?",
        cancel: "Cancel",
        confirm: "Open link",
      },
      cancel,
    },
  }
  const { rerender } = renderPicker({ ...props, connecting: true })
  // Also withdraw what belongs to the previous attempt when rendering starts.
  expect(cancel).toHaveBeenCalledOnce()
  cancel.mockClear()
  const more = { text: "more", dropped: 0 }
  rerender(picker({ ...props, connecting: true, output: more }))
  expect(cancel).not.toHaveBeenCalled()
  rerender(picker({ ...props, connecting: false }))
  expect(cancel).toHaveBeenCalledOnce()
})

const EKS = "arn:aws:eks:eu-west-1:1:cluster/shop"
const MANY = choices([
  context(null),
  { ...context(null), name: EKS, server: "https://shop.eks" },
  { ...context(null), name: "dev", server: "https://dev.example.com" },
])
const RECENT = {
  source: { kind: "file", path: "/k/ops", seal: "s" },
  context: "ops",
  fingerprint: null,
  awsProfile: "admin",
} as const
const field = () =>
  screen.getByRole<HTMLInputElement>("combobox", { name: "Cluster" })
const rows = () =>
  screen.queryAllByRole("option").map((option) => option.textContent)
const key = (name: string) => fireEvent.keyDown(field(), { key: name })
const type = (value: string) => fireEvent.change(field(), { target: { value } })

it("lists recent connections first in the connection field, in two lines of short name and original name with URL, keeping only rows containing every typed word", () => {
  renderPicker({ choices: MANY, recent: [RECENT], selected: PROD })
  expect(field().value).toBe("prod")
  expect(screen.queryByRole("listbox")).toBeNull()
  fireEvent.click(field())
  expect(rows()).toEqual([
    "ops/k/ops · AWS profile admin",
    "prodhttps://prod.example.com",
    `shop${EKS} · https://shop.eks`,
    "devhttps://dev.example.com",
  ])
  expect(screen.getAllByRole("group").map((group) => group.ariaLabel)).toEqual(
    expect.arrayContaining(["Recent", "Clusters"]),
  )

  type("EKS shop")
  expect(rows()).toEqual([`shop${EKS} · https://shop.eks`])
  type("no-such")
  expect(rows()).toEqual([])
  expect(screen.getByText("No clusters match")).toBeTruthy()
})

it("selects with arrows and Enter without connecting, and Enter in the field does not submit the form", () => {
  const onSelect = vi.fn()
  const onRecent = vi.fn()
  const onConnect = vi.fn()
  const props = { choices: MANY, recent: [RECENT], selected: PROD }
  renderPicker({ ...props, onSelect, onRecent, onConnect })
  // Enter while closed is not used for submission either (true means the default action was not
  // prevented).
  expect(key("Enter")).toBe(false)
  key("ArrowDown")
  // When opened, it points at the selected connection.
  const pointed = () =>
    document.getElementById(field().getAttribute("aria-activedescendant") ?? "")
      ?.textContent
  expect(pointed()).toMatch(/^prod/)
  key("ArrowUp")
  expect(pointed()).toMatch(/^ops/)
  key("Enter")
  expect(onRecent).toHaveBeenCalledWith(RECENT)

  type("shop")
  key("Enter")
  expect(onSelect).toHaveBeenCalledWith(MANY[1].id)
  expect(screen.queryByRole("listbox")).toBeNull()
  expect(onConnect).not.toHaveBeenCalled()
})

it("neither connects to the previously chosen connection nor shows the command while half-typed text remains, and Escape restores", () => {
  const onSearch = vi.fn()
  const connect = () =>
    screen.getByRole<HTMLButtonElement>("button", { name: "Connect" })
  renderPicker({
    choices: choices([
      context("login"),
      ...MANY.slice(1).map((c) => c.context),
    ]),
    selected: PROD,
    onSearch,
    canWait: true,
  })
  const wait = () =>
    screen.getByRole<HTMLButtonElement>("button", {
      name: "Connect when reachable",
    })
  expect(connect().disabled).toBe(false)
  expect(wait().disabled).toBe(false)
  type("de")
  type("dev")
  expect(onSearch).toHaveBeenCalledOnce()
  fireEvent.blur(field())
  // Leaving does not silently revert the typed text to the previous connection.
  expect(field().value).toBe("dev")
  expect(connect().disabled).toBe(true)
  // What is waited on is the failed connection, not the connection of the text being typed.
  expect(wait().disabled).toBe(true)
  expect(screen.queryByText("login")).toBeNull()
  expect(
    screen.getByText(
      "Choose a cluster from the list, or press Escape to go back to prod.",
    ),
  ).toBeTruthy()

  key("Escape")
  expect(field().value).toBe("prod")
  expect(connect().disabled).toBe(false)
  expect(screen.getByText("login")).toBeTruthy()
})

it("can choose recent connections even with 0 candidates, and disables the field when there are neither", () => {
  renderPicker({ mode: "file", recent: [RECENT] })
  expect(field().disabled).toBe(false)
  expect(field().placeholder).toBe("Choose a file first")
  fireEvent.click(field())
  expect(rows()).toHaveLength(1)
  cleanup()
  renderPicker({ mode: "file" })
  expect(field().disabled).toBe(true)
})

it("shows below the field only the overlaps related to the selected connection", () => {
  const overlaps: KubeconfigOverlap[] = [
    { kind: "cluster", name: "c", used: "/a", ignored: ["/b"] },
  ]
  const found = choices([
    { ...context(null), overlaps },
    { ...context(null), name: "dev" },
  ])
  const text =
    'Cluster "c" is defined differently in 2 files. Using /a; ignored /b'
  const { rerender } = renderPicker({ choices: found, selected: PROD })
  expect(screen.getByText(text)).toBeTruthy()
  // Announced as the description of the field.
  const described = field().getAttribute("aria-describedby")?.split(" ") ?? []
  expect(
    described.map((id) => document.getElementById(id)?.textContent),
  ).toContain(text)
  rerender(picker({ choices: found, selected: found[1].id }))
  expect(screen.queryByText(text)).toBeNull()
})

it("shows the AWS profile field only for connections that can choose one, and shows the chosen value on the command", () => {
  const onAwsProfile = vi.fn()
  const props = { choices: choices([context("aws eks")]), selected: PROD }
  const aws = { profile: null, names: ["dev", "ops"], error: "" }
  const { rerender } = renderPicker({ ...props, onAwsProfile })
  expect(screen.queryByLabelText("AWS profile")).toBeNull()

  rerender(picker({ ...props, aws, onAwsProfile }))
  const select = screen.getByLabelText<HTMLSelectElement>("AWS profile")
  expect([...select.options].map(({ text }) => text)).toEqual([
    "Not set (use the AWS default)",
    "dev",
    "ops",
  ])
  fireEvent.change(select, { target: { value: "ops" } })
  expect(onAwsProfile).toHaveBeenLastCalledWith("ops")
  fireEvent.change(select, { target: { value: "" } })
  expect(onAwsProfile).toHaveBeenLastCalledWith(null)

  rerender(picker({ ...props, aws: { ...aws, profile: "ops" } }))
  expect(screen.getByText("AWS_PROFILE=ops aws eks")).toBeTruthy()
  // If the saved name is not available locally, keep it selected and say so.
  rerender(picker({ ...props, aws: { ...aws, profile: "gone" } }))
  expect(select.value).toBe("gone")
  expect(
    screen.getByText('The AWS profile "gone" is not in your AWS config files.'),
  ).toBeTruthy()
})

it("groups a folder by file heading, showing reasons for unreadable files and only counts for the rest", () => {
  const list = { contexts: [context(null)], missing: null, skipped: [] }
  const found = ["a.yaml", "b.yaml"].flatMap((name) =>
    choicesOf(list, { kind: "file", path: `/k/${name}` }, name),
  )
  const files = {
    files: found.map(({ file }) => ({
      path: `/k/${file}`,
      name: `${file}`,
      list,
    })),
    failed: [{ name: "broken.yaml", reason: "failed to parse" }],
    others: 2,
    unchecked: 3,
    seal: null,
  }
  const props = { mode: "folder", path: "/k", choices: found } as const
  const { rerender } = renderPicker({ ...props, choices: [] })
  // It goes into an element rendered before reading finished, so it is announced.
  const statuses = screen.getAllByRole("status")
  rerender(picker({ ...props, files }))
  expect(statuses.map((status) => status.textContent)).toContain(
    "2 kubeconfig files found, 2 other files skipped, 3 more files not checked because the folder has too many.",
  )
  // Can be sent with the keyboard alone.
  expect(
    screen.getByRole("list", { name: "Files that could not be read" }).tabIndex,
  ).toBe(0)
  expect(screen.getByRole("listitem").textContent).toBe(
    "broken.yaml: failed to parse",
  )
  fireEvent.click(field())
  for (const name of ["a.yaml", "b.yaml"])
    expect(screen.getByRole("group", { name })).toBeTruthy()
  // Can also filter by file name.
  type("b.yaml")
  expect(rows()).toHaveLength(1)
})
