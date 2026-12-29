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

const dialog = () => within(screen.getByRole("dialog"))
const rowOf = (name: string) =>
  dialog()
    .getByText(name, { selector: "td *" })
    .closest("tr") as HTMLTableRowElement

// A Pod whose container cannot be created because a ConfigMap key and a Secret are missing.
function stuckPod() {
  const { api } = fakeApi()
  const { getResource } = api
  api.getResource = async (connectionId, target) => {
    const body = (await getResource(connectionId, target)) as {
      spec: unknown
      status: unknown
    }
    if (target.kind.kind !== "Pod") return body
    body.spec = {
      containers: [
        {
          name: "app",
          env: [
            {
              name: "LEVEL",
              valueFrom: { configMapKeyRef: { name: "conf", key: "level" } },
            },
            {
              name: "PASS",
              valueFrom: { secretKeyRef: { name: "db", key: "password" } },
            },
          ],
        },
      ],
    }
    body.status = {
      phase: "Pending",
      conditions: [{ type: "Ready", status: "False" }],
      containerStatuses: [
        {
          name: "app",
          ready: false,
          state: { waiting: { reason: "CreateContainerConfigError" } },
        },
      ],
    }
    return body
  }
  const readObject = vi
    .spyOn(api, "readObject")
    .mockImplementation(async (_, { kind }) => ({
      kind: "read",
      readAt: 1,
      object: kind.kind === "ConfigMap" ? { data: { color: "red" } } : {},
    }))
  return { api, readObject, readSecret: vi.spyOn(api, "readSecret") }
}

it("on a Pod showing a reason, References is open and Secrets are not read until pressed", async () => {
  const { api, readSecret } = stuckPod()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await dialog().findByText("Key missing: level")
  expect(dialog().getByText("1 missing, Secrets not checked")).toBeTruthy()
  expect(rowOf("Secret/db").textContent).toContain("Not checked")
  expect(readSecret).not.toHaveBeenCalled()

  fireEvent.click(dialog().getByRole("button", { name: "Check Secrets" }))
  await dialog().findByText("2 missing")
  expect(rowOf("Secret/db").textContent).toContain("Missing")
  // The same result is used in the environment variable table too.
  fireEvent.click(dialog().getByRole("button", { name: "Environment" }))
  expect(rowOf("PASS").textContent).toContain("Missing")
  expect(rowOf("LEVEL").textContent).toContain("Key missing: level")

  // Can open the target from the row.
  fireEvent.click(dialog().getByRole("button", { name: "Open ConfigMap/conf" }))
  await dialog().findByRole("heading", { name: "conf" })
  await dialog().findByRole("button", { name: "Used by" })
})

it("choosing another connected tab allows checking in that cluster", async () => {
  const { api, readObject } = stuckPod()
  await openCluster(api)
  fireEvent.click(screen.getByRole("button", { name: "New Tab" }))
  await screen.findByDisplayValue("dev")
  fireEvent.click(screen.getByRole("button", { name: "Connect" }))
  await waitFor(() =>
    expect(screen.getAllByRole("cell", { name: "pods-1" })).toHaveLength(1),
  )
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await dialog().findByText("Key missing: level")
  const place = dialog().getByLabelText<HTMLSelectElement>("Check in")
  // Tabs with the same name are told apart with the same mark as the tab heading.
  expect([...place.options].map(({ text }) => text)).toEqual([
    "dev (dev.example.com) #1 (Writable)",
    "dev (dev.example.com) #2 (Read-only)",
  ])
  for (const name of ["dev (dev.example.com) #1", "dev (dev.example.com) #2"])
    expect(
      screen.getAllByRole("tab").map((tab) => tab.getAttribute("title")),
    ).toContain(name)
  expect(place.selectedIndex).toBe(1)

  readObject.mockClear()
  fireEvent.change(place, { target: { value: place.options[0].value } })
  expect(rowOf("ConfigMap/conf").textContent).toContain("Not checked")
  expect(readObject).not.toHaveBeenCalled()
  await act(async () => {
    fireEvent.click(dialog().getByRole("button", { name: "Check" }))
  })
  expect(readObject.mock.calls.map(([connection]) => connection)).toEqual([
    "c1",
    "c1",
  ])
  // While the read target is undecided, the Secret cannot be checked either.
  const secrets = () =>
    dialog().getByRole<HTMLButtonElement>("button", { name: "Check Secrets" })
  expect(secrets().disabled).toBe(false)
  const namespace = dialog().getByLabelText("Namespace to check in")
  fireEvent.change(namespace, { target: { value: "" } })
  expect(secrets().disabled).toBe(true)
  dialog().getByText("Enter a namespace to check in.")
  // Do not open an object of another cluster as one of the current cluster.
  expect(
    dialog().queryByRole("button", { name: "Open ConfigMap/conf" }),
  ).toBeNull()
})

it("while waiting for Secret responses, shows the number being checked and does not send twice; same again", async () => {
  const { api, readSecret } = stuckPod()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await dialog().findByText("Key missing: level")
  const check = dialog().getByRole("button", { name: "Check Secrets" })
  for (const times of [1, 2]) {
    let release = () => {}
    readSecret.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () =>
            resolve({
              kind: "refused",
              code: 404,
              error: "no",
              retryable: false,
            })
        }),
    )
    fireEvent.click(check)
    await dialog().findByText("Checking Secrets…")
    dialog().getByText("0 of 1")
    expect(check.getAttribute("aria-disabled")).toBe("true")
    fireEvent.click(check)
    expect(readSecret).toHaveBeenCalledTimes(times)
    await act(async () => release())
    expect(dialog().queryByText("Checking Secrets…")).toBeNull()
    expect(check.getAttribute("aria-disabled")).not.toBe("true")
  }
})

it("Refresh stays in progress until the section is read, even after the body is read", async () => {
  const { api, readObject } = stuckPod()
  await openCluster(api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  await dialog().findByText("Key missing: level")
  const refresh = dialog().getByRole("button", { name: "Refresh" })
  await waitFor(() =>
    expect(refresh.getAttribute("aria-disabled")).not.toBe("true"),
  )
  const answers: (() => void)[] = []
  readObject.mockImplementation(
    () =>
      new Promise((resolve) =>
        answers.push(() => resolve({ kind: "read", readAt: 1, object: {} })),
      ),
  )
  const getResource = vi.spyOn(api, "getResource")
  fireEvent.click(refresh)
  await waitFor(() => expect(answers.length).toBeGreaterThan(0))
  await act(async () => {})
  expect(getResource).toHaveBeenCalledTimes(1)
  expect(refresh.getAttribute("aria-disabled")).toBe("true")
  fireEvent.click(refresh)
  await act(async () => {})
  expect(getResource).toHaveBeenCalledTimes(1)
  while (answers.length > 0)
    await act(async () => {
      for (const answer of answers.splice(0)) answer()
    })
  await waitFor(() =>
    expect(refresh.getAttribute("aria-disabled")).not.toBe("true"),
  )
})
