import { act, cleanup, renderHook, waitFor } from "@testing-library/react"
import { afterEach, expect, it } from "vitest"
import { useEvidence } from "@/adapter/in/hooks/useEvidence"
import { fakeApi } from "@/adapter/in/tests/fake-cluster-api"
import { fakeDesktopApi } from "@/adapter/in/tests/fake-desktop-api"
import {
  POD_KIND,
  REPLICA_SET_KIND,
  type ResourceKind,
  type ResourceRef,
} from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

const WEB = {
  apiVersion: "apps/v1",
  kind: "ReplicaSet",
  metadata: { name: "web", namespace: "shop", uid: "rs1" },
  spec: {
    selector: { matchLabels: { app: "web" } },
    template: { spec: { containers: [{ name: "app" }] } },
  },
}
const pod = (name: string, owner: string) => ({
  key: name,
  name,
  namespace: "shop",
  cells: [],
  object: {
    metadata: {
      name,
      namespace: "shop",
      uid: `${name}-uid`,
      ownerReferences: [
        {
          apiVersion: "apps/v1",
          kind: "ReplicaSet",
          name: "web",
          uid: owner,
          controller: true,
        },
      ],
    },
    spec: { nodeName: "n1", containers: [{ name: "app" }] },
    status: {
      containerStatuses: [
        { name: "app", restartCount: 0, state: { running: {} } },
      ],
    },
  },
})

type Rows = ReturnType<typeof pod>[]
const read = (rows: Rows, truncated = false) => ({
  kind: "read" as const,
  readAt: 1,
  table: { columns: [], rows, truncated },
})
const REFUSED = {
  kind: "refused" as const,
  code: 403,
  error: "forbidden",
  retryable: false,
}

async function saveEvidence(
  answers: (
    kind: ResourceKind,
  ) => Awaited<ReturnType<ClusterApi["readObjects"]>>,
  object: ReadOutcome<{ object: unknown }> = {
    kind: "read",
    readAt: 1,
    object: WEB,
  },
  target: ResourceRef = {
    kind: REPLICA_SET_KIND,
    namespace: "shop",
    name: "web",
  },
) {
  const { api, transfers } = fakeApi()
  const { desktop, picked } = fakeDesktopApi()
  picked.folder = "/home/me"
  api.readObject = async () => object
  api.readObjects = async (_id, kind) => answers(kind)
  const { result } = renderHook(() =>
    useEvidence(
      desktop,
      {
        api,
        connectionId: "c1",
        target,
        object: WEB,
        source: { cluster: "prod", context: "prod", server: "https://k3s" },
        localTime: (value) => value,
      },
      () => {},
    ),
  )
  await act(async () => result.current.save())
  await waitFor(() => expect(transfers.evidence).toHaveLength(1))
  return { files: transfers.evidence[0].files, result, transfers }
}

it("for a workload, includes only owned Pods known by uid and notes the cut-off at the limit", async () => {
  const { files, result } = await saveEvidence((kind) =>
    kind.kind === POD_KIND.kind
      ? read([pod("web-a", "rs1"), pod("other", "rs2")], true)
      : read([]),
  )
  expect(files.documents.map(({ file }) => file)).toEqual([
    "replicaset.yaml",
    "pod_web-a.yaml",
    "events.txt",
  ])
  expect(files.documents[1].text).toMatch(/^apiVersion: v1\nkind: Pod\n/)
  expect(files.logs).toMatchObject([
    { file: "web-a_app.log", uid: "web-a-uid", previous: false },
  ])
  expect(files.contents.about).toContain("Evidence for ReplicaSet/web")
  expect(files.contents.about).toContain("API server: https://k3s")
  expect(files.contents.notes).toEqual(
    expect.arrayContaining([
      expect.stringMatching(/^Only the first 5,000 Pods were read/),
      expect.stringMatching(/^No previous run/),
    ]),
  )
  // Logs that simply never existed are not counted as missing on screen
  await waitFor(() => expect(result.current.failures).toHaveLength(1))
})

it("if recreated with the same name, also exports the on-screen one and says so on screen", async () => {
  const { files, result } = await saveEvidence(() => read([]), {
    kind: "read",
    readAt: 1,
    object: { ...WEB, metadata: { ...WEB.metadata, uid: "rs2" } },
  })
  expect(files.documents.map(({ file }) => file)).toEqual([
    "replicaset.yaml",
    "replicaset_replaced.yaml",
    "events.txt",
  ])
  expect(files.documents[0].text).toContain("uid: rs2")
  expect(files.documents[1].text).toContain("uid: rs1")
  expect(files.contents.about).toContain("UID: rs2")
  const note = expect.stringMatching(/^ReplicaSet\/web was replaced by another/)
  expect(files.contents.notes).toContainEqual(note)
  await waitFor(() => expect(result.current.failures).toContainEqual(note))
})

it("if only events cannot be read, exports the YAML and logs of the read Pods", async () => {
  const { files } = await saveEvidence((kind) =>
    kind.kind === POD_KIND.kind ? read([pod("web-a", "rs1")]) : REFUSED,
  )
  expect(files.documents.map(({ file }) => file)).toContain("pod_web-a.yaml")
  expect(files.logs).toHaveLength(1)
  const notes = files.contents.notes.join("\n")
  expect(notes).toContain("forbidden")
  expect(notes).not.toContain("The pods were not read")

  const none = await saveEvidence((kind) =>
    kind.kind === POD_KIND.kind ? read([]) : REFUSED,
  )
  expect(none.files.contents.notes.join("\n")).not.toContain(
    "The pods were not read",
  )
})

it("if Pods, events and object are unreadable, notes it and exports the on-screen object", async () => {
  const { files } = await saveEvidence(() => REFUSED, REFUSED)
  expect(files.documents.map(({ file }) => file)).toEqual([
    "replicaset.yaml",
    "events.txt",
  ])
  expect(files.documents[1].text).toMatch(/^No events were read\. See/)
  expect(files.logs).toEqual([])
  const notes = files.contents.notes.join("\n")
  expect(notes).toContain("Couldn't read ReplicaSet/web again")
  expect(notes).toContain("Couldn't read events: forbidden")
  expect(notes).toContain("The pods were not read")
})

it("an unclosed bracket in one event does not mask the other events", async () => {
  const event = (name: string, message: string) => ({
    key: name,
    name,
    namespace: "shop",
    cells: ["Warning", "Failed", "pod/web-a", message],
    object: {},
  })
  const { files } = await saveEvidence(
    () => ({
      kind: "read",
      readAt: 1,
      table: {
        columns: ["Type", "Reason", "Object", "Message"],
        rows: [event("e1", "TOKEN: [hunter2"), event("e2", "still here")],
        truncated: false,
      },
    }),
    { kind: "read", readAt: 1, object: pod("web-a", "rs1").object },
    { kind: POD_KIND, namespace: "shop", name: "web-a" },
  )
  const events = files.documents.find(({ file }) => file === "events.txt")
  expect(events?.text).toBe(
    "(no time)  Warning  Failed  pod/web-a  TOKEN: <hidden>\n" +
      "(no time)  Warning  Failed  pod/web-a  still here\n",
  )
})

it("during export, shows the number of finished logs along with the total", async () => {
  const { result, transfers } = await saveEvidence((kind) =>
    read(kind.kind === "Pod" ? [pod("a", "u1"), pod("b", "u1")] : []),
  )
  const total = transfers.evidence[0].files.logs.length
  expect(result.current.logs).toEqual({ done: 0, total })
  act(() => transfers.emit({ kind: "files", done: 1 }))
  expect(result.current).toMatchObject({
    status: "running",
    logs: { done: 1, total },
  })
})
