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
} from "@/adapter/in/tests/fake-cluster-api"

vi.mock("@/adapter/in/ui/terminal", () => import("@/adapter/in/tests/fake-ui"))
vi.mock(
  "@/adapter/in/ui/code-editor",
  () => import("@/adapter/in/tests/fake-ui"),
)
afterEach(cleanup)

async function openCronJob() {
  const fake = fakeApi()
  const cronJob = {
    apiVersion: "batch/v1",
    kind: "CronJob",
    metadata: {
      name: "cronjobs-1",
      namespace: "kube-system",
      uid: "uid-of-body",
      resourceVersion: "7",
      creationTimestamp: new Date().toISOString(),
    },
    spec: {
      schedule: "0 9 * * *",
      timeZone: "Asia/Tokyo",
      suspend: false,
      jobTemplate: {
        spec: {
          template: {
            spec: {
              restartPolicy: "Never",
              containers: [{ name: "app", image: "busybox" }],
            },
          },
        },
      },
    },
    status: {},
  }
  fake.api.getResource = async () => cronJob
  fake.api.readObject = async () => ({
    kind: "read",
    readAt: Date.now(),
    object: cronJob,
  })
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("button", { name: "CronJobs" }))
  fireEvent.click(await screen.findByRole("cell", { name: "cronjobs-1" }))
  await screen.findByText(/^\d{4}-\d\d-\d\d 09:00 Asia\/Tokyo/)
  return fake
}

it("adds columns to the CronJob list and shows the schedule only in the Overview's Schedule section", async () => {
  await openCronJob()
  for (const name of ["Last success", "Next run"])
    expect(
      screen.getAllByRole("columnheader", { hidden: true }).map((header) => {
        return header.textContent
      }),
    ).toContain(name)
  expect(screen.getAllByText("0 9 * * *")).toHaveLength(1)
})

it("Run now opens the creation screen with the body filled in and sends nothing until Create is pressed", async () => {
  const fake = await openCronJob()
  fireEvent.click(screen.getByRole("button", { name: "Run now…" }))
  const create = await screen.findByRole<HTMLButtonElement>("button", {
    name: "Create",
  })
  expect(manifestText()).toMatch(/name: cronjobs-1-manual-[a-z0-9]{5}/)
  expect(manifestText()).toContain("cronjob.kubernetes.io/instantiate: manual")
  expect(manifestText()).toContain("uid: uid-of-body")
  expect(fake.applied).toEqual([])
  await waitFor(() => expect(create.disabled).toBe(false))
  fireEvent.click(create)
  await waitFor(() => expect(fake.applied).toHaveLength(1))
  expect(fake.applied[0]).toMatchObject({
    mode: "create",
    manifest: { kind: "Job", metadata: { namespace: "kube-system" } },
  })
})

it("Suspend confirms under the heading and then changes only spec.suspend", async () => {
  const fake = await openCronJob()
  fireEvent.click(screen.getByRole("button", { name: "Suspend" }))
  const confirm = await screen.findByRole("button", { name: "Suspend cronjob" })
  expect(fake.changed).toEqual([])
  await act(async () => fireEvent.click(confirm))
  expect(fake.changed).toMatchObject([
    {
      target: { name: "cronjobs-1", uid: "uid-of-body" },
      change: { patch: { body: [{ path: "/spec/suspend", value: true }] } },
    },
  ])
})

it("while editing schedule, shows the next 5 runs under If you save", async () => {
  await openCronJob()
  fireEvent.click(screen.getByRole("tab", { name: "YAML" }))
  const editor = await screen.findByRole("textbox", { name: "Manifest" })
  fireEvent.change(editor, {
    target: { value: manifestText().replace("0 9 * * *", "0 10 * * *") },
  })
  const line = await screen.findByRole("button", { name: /^If you save: 1/ })
  fireEvent.click(line)
  const times = await screen.findAllByText(/10:00 Asia\/Tokyo/)
  expect(times.length).toBeGreaterThanOrEqual(5)
  expect(within(document.body).getByText(/^Next run: /)).toBeTruthy()
})

it("a body started with New while waiting for the Run now response is replaced only after confirming", async () => {
  const fake = await openCronJob()
  const read = await fake.api.readObject("", {} as never)
  let answer = () => {}
  fake.api.readObject = () =>
    new Promise((resolve) => {
      answer = () => resolve(read)
    })
  fireEvent.click(screen.getByRole("button", { name: "Run now…" }))
  fireEvent.click(screen.getByRole("button", { name: "New", hidden: true }))
  await screen.findByRole("button", { name: "Create" })
  const draft = "# my unsaved text"
  fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
    target: { value: draft },
  })
  await act(async () => answer())
  expect(await screen.findByText("Discard unsaved changes?")).toBeTruthy()
  expect(manifestText()).toBe(draft)
})

it("CronJob creation shows the next 5 runs under If you create; a generateName-only body says a name is needed", async () => {
  const fake = fakeApi()
  await openCluster(fake.api)
  fireEvent.click(screen.getByRole("button", { name: "CronJobs" }))
  await screen.findByRole("cell", { name: "cronjobs-1" })
  fireEvent.click(screen.getByRole("button", { name: "New" }))
  await screen.findByRole("button", { name: "Create" })
  const write = (field: string, hour: number) =>
    fireEvent.change(screen.getByRole("textbox", { name: "Manifest" }), {
      target: {
        value: `apiVersion: batch/v1\nkind: CronJob\nmetadata:\n  ${field}: a\nspec:\n  schedule: "0 ${hour} * * *"\n  timeZone: Asia/Tokyo\n`,
      },
    })
  write("name", 9)
  fireEvent.click(await screen.findByRole("button", { name: /^If you create/ }))
  expect(
    await screen.findByText(/^Next run: .* 09:00 Asia\/Tokyo/),
  ).toBeTruthy()
  write("generateName", 8)
  expect(
    await screen.findByText("If you create: fix the errors to see the effects"),
  ).toBeTruthy()
  expect(screen.getByText(/metadata\.generateName can't be used/)).toBeTruthy()
})
