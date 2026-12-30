import {
  act,
  cleanup,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import {
  chooseAction,
  fakeApi,
  openCluster,
} from "@/adapter/in/tests/fake-cluster-api"
import type { RunOutcome } from "@/domain/container-run"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)

afterEach(cleanup)

const finished = (stdout: string): RunOutcome => ({
  kind: "finished",
  readAt: 1,
  exitCode: 0,
  stdout,
  stderr: "",
  truncated: false,
})

it("even a Read-only tab can check listening ports and forward to an undeclared port", async () => {
  const fake = fakeApi()
  const base = fake.api.getResource
  fake.api.getResource = async (...args) => ({
    ...((await base(...args)) as object),
    spec: {
      nodeName: "n1",
      containers: [{ name: "app", ports: [{ containerPort: 9090 }] }],
    },
    status: {
      phase: "Running",
      containerStatuses: [{ name: "app", ready: true, state: { running: {} } }],
    },
  })
  const measure = vi.fn(async () =>
    finished("@ tcp\n0100007F:1F91\n= tcp\n@ tcp6 missing\n"),
  )
  fake.api.measureContainer = measure
  const forward = vi.spyOn(fake.api, "startPortForward")
  await openCluster(fake.api, undefined, undefined, { writable: false })
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Ports" }))
  const button = await screen.findByRole("button", {
    name: "Check listening ports",
  })
  expect(measure).not.toHaveBeenCalled()
  fireEvent.click(button)
  await screen.findByText("Listening on localhost only")
  screen.getByText("Not listening")
  screen.getByText("Not declared")
  fireEvent.click(screen.getByRole("button", { name: "Forward port 8081" }))
  await waitFor(() => expect(forward).toHaveBeenCalled())
  expect(forward.mock.calls[0][1].port).toBe(8081)
})

async function openRunCommand(podsRefused = false) {
  const fake = fakeApi()
  const base = fake.api.listResources
  let refused = podsRefused
  // The promise used to hold the response of the re-read.
  let held: Promise<void> | null = null
  fake.api.listResources = async (
    connectionId,
    kind,
    field,
    label,
    ...rest
  ) => {
    if (kind.kind === "Pod" && label && held) await held
    if (kind.kind === "Pod" && label && refused) throw "pods is forbidden"
    return kind.kind === "Pod" && label
      ? {
          columns: ["Status", "Ready"],
          truncated: false,
          rows: ["web-0", "web-1"].map((name) => ({
            key: name,
            name,
            namespace: "shop",
            cells: ["Running", "1/1"],
            object: {
              metadata: {
                name,
                uid: `uid-${name}`,
                ownerReferences: [
                  { kind: "StatefulSet", uid: "uid-of-body", controller: true },
                ],
              },
              spec: { containers: [{ name: "app" }] },
              status: {
                phase: "Running",
                containerStatuses: [{ name: "app", state: { running: {} } }],
              },
            },
          })),
        }
      : base(connectionId, kind, field, label, ...rest)
  }
  const baseGet = fake.api.getResource
  fake.api.getResource = async (...args) => ({
    ...((await baseGet(...args)) as object),
    spec: {
      replicas: 2,
      selector: { matchLabels: { app: "web" } },
      template: { spec: { containers: [{ name: "app" }] } },
    },
  })
  const runs: { pod: string; signal: AbortSignal }[] = []
  let answer: (pod: string, signal: AbortSignal) => Promise<RunOutcome> =
    async (pod) => finished(pod)
  fake.api.runInPod = async (_, { pod }, __, signal) => {
    runs.push({ pod, signal })
    return answer(pod, signal)
  }
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("button", { name: "StatefulSets" }))
  fireEvent.click(await screen.findByRole("cell", { name: "statefulsets-1" }))
  await screen.findByRole("tab", { name: "Overview" })
  await chooseAction("Run command…")
  const command = await screen.findByLabelText("Command")
  if (podsRefused)
    await screen.findByText("Could not read pods: pods is forbidden")
  else await screen.findByRole("checkbox", { name: "web-0" })
  fireEvent.change(command, { target: { value: "hostname" } })
  return {
    runs,
    command,
    holdPods: () => {
      let release = () => {}
      held = new Promise((resolve) => {
        release = resolve
      })
      return release
    },
    allowPods: () => {
      refused = false
    },
    answerWith: (next: typeof answer) => {
      answer = next
    },
    run: () =>
      act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Run command" }))
      }),
  }
}

it("opens from Actions, runs excluding removed Pods and shows the result", async () => {
  const view = await openRunCommand()
  fireEvent.click(screen.getByRole("checkbox", { name: "web-1" }))
  await view.run()
  expect(view.runs.map(({ pod }) => pod)).toEqual(["web-0"])
  await screen.findByText("Exit code 0 in 1 pod")
  screen.getByText("Finished: 1 pod exited with 0.")
})

it("leaving while running asks, saying it will stop, and stops it on leaving", async () => {
  const view = await openRunCommand()
  view.answerWith(() => new Promise(() => {}))
  await view.run()
  // Until it arrives, shows progress and cannot be pressed twice.
  expect(
    screen.getByText("Running the command…").closest("[role=status]")
      ?.textContent,
  ).toContain("0 of 2")
  await view.run()
  expect(view.runs).toHaveLength(2)
  fireEvent.click(screen.getByRole("button", { name: /^Back to/ }))
  await screen.findByText(
    /The command is running in 2 pods\. Leaving stops it there\. Leave this screen\?/,
  )
  expect(view.runs.some(({ signal }) => signal.aborted)).toBe(false)
  fireEvent.click(screen.getByRole("button", { name: "Leave" }))
  await waitFor(() =>
    expect(view.runs.every(({ signal }) => signal.aborted)).toBe(true),
  )
  expect(screen.queryByLabelText("Command")).toBeNull()
})

it("runs with Enter in the Command field and keeps focus in the field while running", async () => {
  const view = await openRunCommand()
  view.answerWith(() => new Promise(() => {}))
  const form = view.command.closest("form")
  if (!form) throw new Error("no form")
  await act(async () => {
    fireEvent.submit(form)
  })
  expect(view.runs.map(({ pod }) => pod)).toEqual(["web-0", "web-1"])
  expect(view.command).toHaveProperty("disabled", false)
  expect(view.command).toHaveProperty("readOnly", true)
  // Enter while running does not start again.
  await act(async () => {
    fireEvent.submit(form)
  })
  expect(view.runs).toHaveLength(2)
})

it("if the Pod list cannot be read, shows the reason and Reload pods re-reads", async () => {
  const view = await openRunCommand(true)
  expect(screen.queryByText("Reading pods…")).toBeNull()
  view.allowPods()
  fireEvent.click(screen.getByRole("button", { name: "Reload pods" }))
  await screen.findByRole("checkbox", { name: "web-0" })
  expect(screen.queryByText(/Could not read pods/)).toBeNull()
  await view.run()
  screen.getByRole("region", { name: "Standard output of web-0" })
})

it("until Reload pods answers, keeps the previous Pods showing that it is reading, and cannot be pressed again", async () => {
  const view = await openRunCommand()
  await screen.findByRole("checkbox", { name: "web-0" })
  const release = view.holdPods()
  const reload = screen.getByRole("button", { name: "Reload pods" })
  fireEvent.click(reload)
  screen.getByText("Reading pods…")
  screen.getByRole("checkbox", { name: "web-0" })
  expect(reload.getAttribute("aria-disabled")).toBe("true")
  release()
  await waitFor(() => expect(screen.queryByText("Reading pods…")).toBeNull())
  expect(reload.getAttribute("aria-disabled")).not.toBe("true")
})

it("if listening ports cannot be read, does not change the heading or show guidance that does not apply", async () => {
  const fake = fakeApi()
  const base = fake.api.getResource
  fake.api.getResource = async (...args) => ({
    ...((await base(...args)) as object),
    spec: { nodeName: "n1", containers: [{ name: "app" }] },
    status: {
      phase: "Running",
      containerStatuses: [{ name: "app", ready: true, state: { running: {} } }],
    },
  })
  const measure = vi.fn<typeof fake.api.measureContainer>(async () => ({
    kind: "notStarted",
    code: 403,
    error: "pods/exec is forbidden",
    noShell: false,
  }))
  fake.api.measureContainer = measure
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("cell", { name: "pods-1" }))
  fireEvent.click(await screen.findByRole("tab", { name: "Ports" }))
  const check = { name: "Check listening ports" }
  fireEvent.click(await screen.findByRole("button", check))
  await screen.findByText("Can't check ports: pods/exec is forbidden")
  screen.getByRole("heading", { name: "Declared ports" })
  expect(screen.queryByText(/add a debug container/)).toBeNull()
  // When it was read and there was no listener, say so.
  measure.mockResolvedValue(finished("@ tcp\n= tcp\n@ tcp6\n= tcp6\n"))
  fireEvent.click(screen.getByRole("button", check))
  await screen.findByText(/No TCP port is open\./)
  screen.getByRole("heading", { name: "Declared and open ports" })
})
