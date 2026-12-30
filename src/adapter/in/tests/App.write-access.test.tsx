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
} from "@/adapter/in/tests/fake-cluster-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const button = (name: string | RegExp) => screen.getByRole("button", { name })
const dialog = () => within(screen.getByRole("dialog", { name: "pods-1" }))

// Text of the element that aria-describedby points to.
const description = (element: HTMLElement) =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent ?? "")
    .join("")

const openMenu = () =>
  fireEvent.click(button("Limit where and how long this tab can make changes"))

it("locks Save and Shell in other namespaces when the scope is limited to one namespace, and decides creation by its destination", async () => {
  const { api, accessCalls } = fakeApi()
  await openCluster(api, undefined, undefined, { writable: false })
  await waitFor(() =>
    expect(button("Read-only").getAttribute("aria-disabled")).not.toBe("true"),
  )
  openMenu()
  // When nothing is open, the default namespace.
  fireEvent.click(button("Only default"))
  fireEvent.click(button("Make writable"))
  await screen.findByRole("button", { name: "Writable: default" })
  expect(accessCalls).toEqual([
    {
      kind: "writable",
      scope: { kind: "namespace", name: "default" },
      until: null,
    },
  ])
  expect(description(screen.getByRole("tab", { name: "dev" }))).toBe(
    "Writable in default",
  )

  // New creates within the scope. Rewriting the text to be outside the scope locks only Create.
  fireEvent.click(button("New"))
  await screen.findByRole("dialog", { name: "New Pod" })
  expect(manifestText()).toContain("namespace: default")
  const create = () => button("Create")
  expect(create().getAttribute("aria-disabled")).not.toBe("true")
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: {
      value: manifestText().replace("namespace: default", "namespace: team-b"),
    },
  })
  expect(description(create())).toBe(
    "Writable only in default. This resource is in team-b.",
  )
  expect(create().getAttribute("aria-disabled")).toBe("true")
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: "" },
  })
  fireEvent.click(button("Close"))
  fireEvent.click(await screen.findByRole("button", { name: "Discard" }))
  await waitFor(() =>
    expect(screen.queryByRole("dialog", { name: "New Pod" })).toBeNull(),
  )

  await openPod()
  const reason = "Writable only in default. This resource is in kube-system."
  expect(description(dialog().getByRole("button", { name: "Delete" }))).toBe(
    reason,
  )
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  expect(description(button("Shell"))).toContain(reason)
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Manifest" })
      .readOnly,
  ).toBe(true)
  fireEvent.click(button("Draft a change"))
  expect(description(button("Review and save"))).toBe(reason)
})

it("reports what is expiring and when in a bar from 5 minutes before the deadline, and Extend adds 30 minutes to the current deadline", async () => {
  const { api, readOnly, accessCalls } = fakeApi()
  await openCluster(api)
  await openPod()
  fireEvent.click(screen.getByRole("tab", { name: "Terminal" }))
  fireEvent.click(button("Shell"))
  await act(async () => {})
  const until = Date.now() + 4 * 60_000
  act(() =>
    readOnly.set({ c1: { kind: "writable", scope: { kind: "all" }, until } }),
  )
  expect(button("Writable · 4 min")).toBeTruthy()
  const notice = screen.getByRole("alert")
  expect(notice.textContent).toMatch(
    /^dev becomes read-only (tomorrow )?at \d\d:\d\d\. This ends the terminal session\./,
  )
  const extend = within(notice).getByRole("button", { name: "Extend 30 min" })
  extend.focus()
  fireEvent.click(extend)
  await screen.findByRole("button", { name: "Writable · 34 min" })
  expect(accessCalls[accessCalls.length - 1]).toMatchObject({
    until: until + 30 * 60_000,
  })
  expect(screen.queryByRole("alert")).toBeNull()
  // The whole bar disappears, so move focus to the Read-only button.
  expect(document.activeElement).toBe(button("Writable · 34 min"))
})

it("restarts from the Deployment header after confirming, and shows the result below the header", async () => {
  const { api, changed } = fakeApi()
  const web = {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: {
      name: "deployments-1",
      namespace: "kube-system",
      uid: "u1",
      resourceVersion: "1",
      generation: 1,
    },
    spec: { replicas: 1, selector: { matchLabels: { app: "web" } } },
    status: {
      observedGeneration: 1,
      replicas: 1,
      updatedReplicas: 1,
      readyReplicas: 1,
      availableReplicas: 1,
    },
  }
  const { getResource } = api
  api.getResource = async (connectionId, target) =>
    target.kind.kind === "Deployment" ? web : getResource(connectionId, target)
  api.readObject = async () => ({ kind: "read", readAt: 1, object: web })
  await openCluster(api)
  fireEvent.click(button("Deployments"))
  fireEvent.click(await screen.findByRole("cell", { name: "deployments-1" }))
  const restart = await screen.findByRole("button", { name: "Restart" })
  await waitFor(() =>
    expect(restart.getAttribute("aria-disabled")).not.toBe("true"),
  )
  fireEvent.click(restart)
  const question = await screen.findByRole("alert")
  expect(question.textContent).toContain(
    "Restart deployment deployments-1 in namespace kube-system on dev?",
  )
  fireEvent.click(
    within(question).getByRole("button", { name: "Restart deployment" }),
  )
  await screen.findByText("Restarted. Up to date: 1 of 1 available")
  expect(changed).toMatchObject([
    { target: { name: "deployments-1", uid: "u1" } },
  ])
})
