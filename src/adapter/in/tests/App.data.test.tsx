import {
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
  last,
  manifestText,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import { encodeText } from "@/domain/base64"
import type { CertificateSummary } from "@/domain/certificate"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
vi.mock(
  "@/adapter/in/ui/diff-viewer",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const PASSWORD = "s3cr3t-mark-1\n"
const TOKEN = "s3cr3t-mark-2"
const NEXT = "s3cr3t-mark-3"

// Returns the detail body with body added.
function apiWith(body: object) {
  const fake = fakeApi()
  const { getResource } = fake.api
  fake.api.getResource = async (connectionId, target) => ({
    ...((await getResource(connectionId, target)) as object),
    ...body,
  })
  return fake
}

const button = (name: string) => screen.getByRole("button", { name })
const isDisabled = (element: HTMLElement) =>
  element.getAttribute("aria-disabled") === "true" ||
  (element as HTMLButtonElement).disabled
const input = (name: string) =>
  screen.getByRole<HTMLTextAreaElement>("textbox", { name })
const type = (element: HTMLElement, value: string) =>
  fireEvent.change(element, { target: { value } })

async function open(kind: "Secret" | "ConfigMap" | "Ingress") {
  const menu = kind === "Ingress" ? "Ingresses" : `${kind}s`
  fireEvent.click(button(menu))
  fireEvent.click(
    await screen.findByRole("cell", { name: `${menu.toLowerCase()}-1` }),
  )
  await screen.findByRole("dialog")
}

// An item in the editor ⋯.
async function fromMenu(name: RegExp) {
  fireEvent.click(button("More"))
  return screen.findByRole("menuitem", { name })
}

const SECRET = {
  type: "Opaque",
  data: { password: encodeText(PASSWORD), token: encodeText(TOKEN) },
}

it("one key of a Secret can be fixed and saved while masked", async () => {
  const consoles = (["log", "info", "warn", "error"] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  )
  const { api, applied } = apiWith(SECRET)
  const { desktop, clipboard } = fakeDesktopApi()
  await openCluster(api, fakeSettings().store, desktop)
  await open("Secret")

  // Initially shows only name, size and trailing newline.
  const row = (await screen.findByText("password")).closest("tr")
  expect(row?.textContent).toContain("Ends with a newline")
  expect(row?.textContent).toContain("14 B")
  expect(document.body.textContent).not.toContain("s3cr3t")

  // Copies without revealing.
  fireEvent.click(button("Copy token"))
  await waitFor(() => expect(clipboard.text).toBe(TOKEN))
  expect(document.body.innerHTML).not.toContain("s3cr3t")

  // Reveals only the pressed key.
  fireEvent.click(button("Show password"))
  expect(document.body.textContent).toContain("s3cr3t-mark-1")
  expect(document.body.innerHTML).not.toContain(TOKEN)
  fireEvent.click(button("Hide password"))

  fireEvent.click(button("Edit token"))
  expect(document.activeElement).toBe(input("Value of token"))
  type(input("Value of token"), NEXT)
  fireEvent.click(button("Done editing token"))
  expect(screen.getByText("Changed: token. Not saved yet.")).toBeTruthy()
  expect(document.body.innerHTML).not.toContain(NEXT)

  // The YAML tab uses the same draft, with values still masked.
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  expect(manifestText()).toContain("token: <hidden>")
  expect(isDisabled(button("Revert"))).toBe(false)
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))

  fireEvent.click(button("Review and save"))
  expect(await screen.findByText("Keys changed: token.")).toBeTruthy()
  expect(document.body.innerHTML).not.toContain("s3cr3t")
  expect(document.body.innerHTML).not.toContain(encodeText(NEXT))
  fireEvent.click(button("Save"))
  await waitFor(() => expect(applied).toHaveLength(1))
  expect(applied[0].manifest).toMatchObject({
    metadata: { resourceVersion: "7" },
    data: { password: encodeText(PASSWORD), token: encodeText(NEXT) },
  })
  expect(JSON.stringify(applied)).not.toContain("<hidden>")
  for (const spy of consoles)
    expect(JSON.stringify(spy.mock.calls)).not.toContain("s3cr3t")
})

it("even when the API server rejects with a reason quoting the value, the value is not shown", async () => {
  const { api } = apiWith(SECRET)
  api.applyManifest = async () => ({
    kind: "rejected",
    code: 422,
    error: `denied: token "${NEXT}" (${encodeText(NEXT)}) is weak`,
    conflict: false,
    replaced: false,
    changed: false,
    causes: [{ field: "data[token]", message: `Invalid value: "${NEXT}"` }],
  })
  await openCluster(api)
  await open("Secret")
  fireEvent.click(await screen.findByRole("button", { name: "Edit token" }))
  type(input("Value of token"), NEXT)
  fireEvent.click(button("Review and save"))
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain('token "<hidden>" (<hidden>) is weak')
  expect(document.body.innerHTML).not.toContain(NEXT)
  expect(document.body.innerHTML).not.toContain(encodeText(NEXT))
})

it("reverting only the changed key leaves no unsaved changes", async () => {
  const { api } = apiWith({ data: { color: "red", "app.conf": "a\r\nb\r\n" } })
  await openCluster(api)
  await open("ConfigMap")
  // Short values are shown as is, multi-line values show the line count.
  expect(await screen.findByText("red")).toBeTruthy()
  expect(screen.getByText("2 lines")).toBeTruthy()

  fireEvent.click(button("Edit app.conf"))
  type(input("Value of app.conf"), "a\nc\n")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  // Keeps the original newline style of the value.
  expect(manifestText()).toContain('app.conf: "a\\r\\nc\\r\\n"')
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))

  const undo = button("Undo app.conf")
  undo.focus()
  fireEvent.click(undo)
  expect(document.activeElement).toBe(button("Edit app.conf"))
  expect(screen.queryByText(/Not saved yet/)).toBeNull()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  expect(isDisabled(button("Revert"))).toBe(true)

  // While the body has a syntax error, no table is shown.
  type(input("Manifest"), "data: [oops\n")
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  expect(
    screen.getByText("Fix the errors in the YAML tab to see the values here."),
  ).toBeTruthy()
})

it("Read-only, immutable and non-text values cannot be edited, and the reason is shown", async () => {
  const { api } = apiWith({
    data: { color: "red" },
    binaryData: { logo: "/wAQ" },
  })
  await openCluster(api, fakeSettings().store, fakeDesktopApi().desktop, {
    writable: false,
  })
  await open("ConfigMap")
  const edit = await screen.findByRole("button", { name: "Edit color" })
  expect(isDisabled(edit)).toBe(true)
  expect(describedBy(edit)).toContain("read-only")
  cleanup()

  await openCluster(api)
  await open("ConfigMap")
  const logo = await screen.findByRole("button", { name: "Edit logo" })
  expect(isDisabled(logo)).toBe(true)
  expect(describedBy(logo)).toContain("This value is not text.")
  expect(isDisabled(button("Edit color"))).toBe(false)
  expect(screen.queryByRole("button", { name: "Copy logo" })).toBeNull()
  cleanup()

  await openCluster(apiWith({ immutable: true, data: { color: "red" } }).api)
  await open("ConfigMap")
  const locked = await screen.findByRole("button", { name: "Edit color" })
  expect(isDisabled(locked)).toBe(true)
  expect(describedBy(locked)).toContain("This ConfigMap is immutable.")
})

const describedBy = (element: HTMLElement) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .join(" ")

const summary = (
  rest: Partial<CertificateSummary> = {},
): CertificateSummary => ({
  certificates: [
    {
      subject: "CN=shop",
      issuer: "CN=Test Issuer",
      dnsNames: ["*.example.com"],
      ipAddresses: [],
      notBefore: "2020-01-01T00:00:00Z",
      notAfter: "2021-01-01T00:00:00Z",
    },
  ],
  ordered: true,
  key: { kind: "match" },
  ...rest,
})

it("a TLS Secret shows a certificate summary from the draft value", async () => {
  const { api } = apiWith({
    type: "kubernetes.io/tls",
    data: { "tls.crt": encodeText("cert"), "tls.key": encodeText("key") },
  })
  const summarize = vi.fn(async (certificate: string) => {
    if (certificate === encodeText("cert")) return summary()
    throw "The certificate is not valid PEM"
  })
  api.summarizeCertificate = summarize
  await openCluster(api)
  await open("Secret")
  expect(await screen.findByText("*.example.com")).toBeTruthy()
  expect(screen.getByText(/Expired \d+ days ago/)).toBeTruthy()
  expect(screen.getByText("Matches the certificate")).toBeTruthy()
  expect(last(summarize.mock.calls)).toEqual([
    encodeText("cert"),
    encodeText("key"),
  ])

  fireEvent.click(button("Edit tls.crt"))
  type(input("Value of tls.crt"), "broken")
  expect(
    await screen.findByText("The certificate is not valid PEM."),
  ).toBeTruthy()
})

it("Ingress certificates are read only when pressed, and hosts not covered are reported", async () => {
  const { api } = apiWith({
    spec: {
      tls: [
        { secretName: "shop-tls", hosts: ["a.example.com", "b.test"] },
        { secretName: "missing", hosts: ["c.test"] },
      ],
      rules: [],
    },
  })
  const read = vi.fn(async (_: string, __: string, name: string) =>
    name === "missing"
      ? {
          kind: "refused" as const,
          code: 403,
          error: "secrets is forbidden",
          retryable: false,
        }
      : {
          kind: "read" as const,
          readAt: 1,
          summary: summary(),
          problem: null,
        },
  )
  api.readCertificate = read
  await openCluster(api)
  await open("Ingress")
  const press = await screen.findByRole("button", {
    name: "Read certificates",
  })
  fireEvent.click(button("Refresh"))
  expect(read).not.toHaveBeenCalled()
  fireEvent.click(press)
  expect(
    await screen.findByText("The certificate does not cover b.test."),
  ).toBeTruthy()
  expect(
    screen.getByText("Could not read the Secret: secrets is forbidden"),
  ).toBeTruthy()
  expect(read).toHaveBeenCalledTimes(2)
})

// A dialog that returns the contents of the chosen file.
function desktopWith(files: Record<string, string>) {
  const fake = fakeDesktopApi()
  fake.picked.files = Object.keys(files)
  fake.desktop.readDataFiles = async (paths) =>
    paths.map((path) => ({
      path,
      name: last(path.split("/")),
      content: files[path] === "" ? null : files[path],
      error: files[path] === "" ? "Larger than 1 MiB" : null,
    }))
  return fake.desktop
}

const PEM = (name: string) =>
  encodeText(`-----BEGIN ${name}-----\ns3cr3t\n-----END ${name}-----\n`)

it("adds a matching certificate and key in TLS form to a New Secret", async () => {
  const { api, applied } = fakeApi()
  let match: CertificateSummary["key"] = { kind: "mismatch" }
  api.summarizeCertificate = async () => summary({ key: match })
  await openCluster(
    api,
    fakeSettings().store,
    desktopWith({
      "/home/me/server.key": PEM("EC PRIVATE KEY"),
      "/home/me/server.pem": PEM("CERTIFICATE"),
      "/home/me/huge.bin": "",
    }),
  )
  fireEvent.click(button("Secrets"))
  await screen.findByRole("cell", { name: "secrets-1" })
  fireEvent.click(button("New"))
  await screen.findByRole("dialog")
  fireEvent.click(await fromMenu(/^Add from file…/))
  await screen.findByRole("heading", { name: "Add from file" })
  expect(
    screen.getByText("huge.bin is not added: Larger than 1 MiB"),
  ).toBeTruthy()
  expect(input("Key for server.pem").value).toBe("server.pem")

  fireEvent.click(screen.getByRole("checkbox", { name: /private key/ }))
  // Cannot be added unless they are a pair.
  expect(await screen.findByText("Does not match the certificate")).toBeTruthy()
  expect(isDisabled(button("Add to the text"))).toBe(true)

  match = { kind: "unknown", reason: "the private key is encrypted" }
  const certificate = screen.getByRole("combobox", { name: "Certificate file" })
  fireEvent.change(certificate, { target: { value: "" } })
  fireEvent.change(certificate, { target: { value: "/home/me/server.pem" } })
  // A key that cannot be checked can be added with a note saying so.
  expect(await screen.findByText(/Cannot tell whether it matches/)).toBeTruthy()
  fireEvent.click(button("Add to the text"))
  expect(manifestText()).toContain("type: kubernetes.io/tls")
  expect(manifestText()).toContain(`tls.key: ${PEM("EC PRIVATE KEY")}`)
  expect(
    screen.getAllByText(
      "Added tls.crt, tls.key to the text. Nothing is saved yet.",
    ).length,
  ).toBeGreaterThan(0)
  expect(applied).toEqual([])
})

it("a Secret in the YAML tab accepts files only after Reveal, and a same key is replaced after confirming", async () => {
  const { api } = apiWith(SECRET)
  await openCluster(
    api,
    fakeSettings().store,
    desktopWith({ "/tmp/token": encodeText(NEXT), "/tmp/b c": "/wAQ" }),
  )
  await open("Secret")
  await screen.findByText("password")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const item = await fromMenu(/^Add from file…/)
  expect(item.getAttribute("aria-disabled")).toBe("true")
  expect(item.textContent).toContain("Reveal the values in YAML first")
  fireEvent.keyDown(item, { key: "Escape" })
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())

  fireEvent.click(button("Reveal"))
  fireEvent.click(await fromMenu(/^Add from file…/))
  await screen.findByRole("heading", { name: "Add from file" })
  const add = button("Add to the text")
  // Keys with disallowed characters must be fixed.
  expect(describedBy(add)).toContain("Fix the keys first")
  type(input("Key for b c"), "blob")
  expect(describedBy(add)).toContain("Select Replace for each key")
  fireEvent.click(
    screen.getByRole("checkbox", {
      name: "Replace the existing value of token",
    }),
  )
  expect(isDisabled(add)).toBe(false)
  // The type of an existing Secret cannot be changed.
  expect(
    screen.getByRole<HTMLInputElement>("checkbox", { name: /private key/ })
      .disabled,
  ).toBe(true)
  fireEvent.click(add)
  expect(manifestText()).toContain(`token: ${encodeText(NEXT)}`)
  expect(manifestText()).toContain("blob: /wAQ")

  // What was added from a file also appears in the Data table.
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  expect(
    screen.getByText("Changed: token. Added: blob. Not saved yet."),
  ).toBeTruthy()
  expect(within(screen.getByRole("dialog")).queryByText(TOKEN)).toBeNull()

  // Undoing an added key removes the whole row, so move to the next row.
  const undo = button("Undo blob")
  undo.focus()
  fireEvent.click(undo)
  expect(screen.queryByRole("button", { name: "Edit blob" })).toBeNull()
  expect(document.activeElement).toBe(button("Edit token"))
})

it("revealed values are masked when the pane is closed and reopened", async () => {
  const { api } = apiWith(SECRET)
  await openCluster(api)
  await open("Secret")
  fireEvent.click(await screen.findByRole("button", { name: "Show token" }))
  // Stays revealed across tab switches.
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  expect(screen.getByText(TOKEN)).toBeTruthy()
  fireEvent.click(button("Close"))
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
  fireEvent.click(screen.getByRole("cell", { name: "secrets-1" }))
  await screen.findByRole("button", { name: "Show token" })
  expect(document.body.innerHTML).not.toContain(TOKEN)
})

it("the reason is visible even if rejected after confirming from Data with the file screen open", async () => {
  const { api } = apiWith({ data: { color: "red" } })
  api.applyManifest = async () => ({
    kind: "rejected",
    code: 422,
    error: "color is not allowed",
    conflict: false,
    replaced: false,
    changed: false,
    causes: [],
  })
  await openCluster(
    api,
    fakeSettings().store,
    desktopWith({ "/tmp/a": encodeText("a") }),
  )
  await open("ConfigMap")
  await screen.findByText("red")
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  fireEvent.click(await fromMenu(/^Add from file…/))
  await screen.findByRole("heading", { name: "Add from file" })
  fireEvent.click(screen.getByRole("tab", { name: "Overview" }))
  fireEvent.click(button("Edit color"))
  type(input("Value of color"), "blue")
  fireEvent.click(button("Review and save"))
  // Searching by role does not find hidden elements.
  const alert = await screen.findByRole("alert")
  expect(alert.textContent).toContain("Color is not allowed")
  expect(screen.queryByRole("heading", { name: "Add from file" })).toBeNull()
})

it("if the Secret being edited is recreated with the same name, the new values are masked", async () => {
  const body = {
    ...SECRET,
    metadata: {
      name: "secrets-1",
      namespace: "default",
      uid: "u1",
      resourceVersion: "7",
    },
  }
  const { api } = apiWith(body)
  await openCluster(api)
  await open("Secret")
  fireEvent.click(await screen.findByRole("button", { name: "Edit token" }))
  expect(input("Value of token").value).toBe(TOKEN)
  body.metadata = { ...body.metadata, uid: "u2", resourceVersion: "8" }
  body.data = { ...body.data, token: encodeText(NEXT) }
  fireEvent.click(button("Refresh"))
  await screen.findByText(/^This is a new resource with the/)
  fireEvent.click(button("Refresh"))
  await waitFor(() =>
    expect(screen.queryByText(/^This is a new resource/)).toBeNull(),
  )
  expect(button("Edit token")).toBeTruthy()
  expect(screen.queryByRole("textbox", { name: "Value of token" })).toBeNull()
  expect(document.body.innerHTML).not.toContain(NEXT)
})

it("pasting text with control characters keeps the input and previous value and shows the reason", async () => {
  await openCluster(apiWith({ data: { color: "red" } }).api)
  await open("ConfigMap")
  fireEvent.click(await screen.findByRole("button", { name: "Edit color" }))
  type(input("Value of color"), "blue")
  type(input("Value of color"), "blue\u001b[31m")
  expect(input("Value of color").value).toBe("blue")
  expect(screen.getByRole("alert").textContent).toContain("control characters")
  type(input("Value of color"), "green")
  expect(input("Value of color").value).toBe("green")
  expect(screen.queryByRole("alert")).toBeNull()
})

it("removing a file moves to the next row, and a certificate file containing a private key is not added", async () => {
  const errors = vi.spyOn(console, "error")
  const { api } = fakeApi()
  api.summarizeCertificate = async () => summary()
  const both = encodeText(
    "-----BEGIN CERTIFICATE-----\n-----BEGIN PRIVATE KEY-----\n",
  )
  await openCluster(
    api,
    fakeSettings().store,
    desktopWith({
      "/tmp/both.pem": both,
      "/tmp/a.txt": encodeText("a"),
      "/tmp/b.txt": encodeText("b"),
    }),
  )
  fireEvent.click(button("Secrets"))
  await screen.findByRole("cell", { name: "secrets-1" })
  fireEvent.click(button("New"))
  await screen.findByRole("dialog")
  fireEvent.click(await fromMenu(/^Add from file…/))
  await screen.findByRole("heading", { name: "Add from file" })
  const leaveOut = (name: string) => {
    const press = button(`Leave out ${name}`)
    press.focus()
    fireEvent.click(press)
  }
  leaveOut("a.txt")
  expect(document.activeElement).toBe(input("Key for b.txt"))
  leaveOut("b.txt")
  expect(document.activeElement).toBe(input("Key for both.pem"))

  fireEvent.click(screen.getByRole("checkbox", { name: /private key/ }))
  expect(await screen.findByText("Matches the certificate")).toBeTruthy()
  expect(isDisabled(button("Add to the text"))).toBe(true)
  expect(describedBy(button("Add to the text"))).toContain(
    "The certificate file also contains a private key",
  )
  expect(screen.getAllByLabelText("Key for both.pem")).toHaveLength(2)
  expect(JSON.stringify(errors.mock.calls)).not.toContain("same key")

  fireEvent.click(screen.getByRole("checkbox", { name: /private key/ }))
  leaveOut("both.pem")
  expect(document.activeElement).toBe(
    screen.getByRole("heading", { name: "Add from file" }),
  )
  expect(screen.getByText("Choose a file that can be read.")).toBeTruthy()
  expect(document.body.textContent).not.toMatch(/\.\.|…\./)
})
