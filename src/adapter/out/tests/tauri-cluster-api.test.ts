import { beforeEach, expect, it, vi } from "vitest"
import { TauriClusterApi } from "@/adapter/out/tauri-cluster-api"
import { scaleChange } from "@/domain/change"
import type { CredentialProblem } from "@/domain/cluster"
import { ConnectFailed, connectFailureOf } from "@/domain/connect-failure"
import { isForbidden, isMissing } from "@/domain/refused"
import { NAMESPACE_KIND, POD_KIND } from "@/domain/resource"
import { READ_ONLY, type WriteAccess } from "@/domain/write-access"

const WRITABLE: WriteAccess = {
  kind: "writable",
  scope: { kind: "all" },
  until: null,
}

const { invoke, FakeChannel } = vi.hoisted(() => ({
  invoke: vi.fn(),
  FakeChannel: class {
    onmessage: unknown
  },
}))
vi.mock("@tauri-apps/api/core", () => ({ invoke, Channel: FakeChannel }))

beforeEach(() => {
  invoke.mockReset()
  invoke.mockResolvedValue({ columns: [], wideColumns: [], rows: [] })
})

it("when requesting a list, passes whether the kind lives in a namespace", async () => {
  const api = new TauriClusterApi()

  await api.listResources("c-1", POD_KIND)
  await api.listResources("c-1", NAMESPACE_KIND)

  expect(invoke.mock.calls.map(([, args]) => args.namespaced)).toEqual([
    true,
    false,
  ])
})

// Rust commands receive argument names (camelCase), so mixing up names is rejected at runtime.
// Type checking does not find it, so the command names and arguments passed are fixed here.
const source = { kind: "file", path: "/kube/config" } as const
const target = { namespace: "app", pod: "web", container: "main" }

it("passes to the connection and list commands with the argument names Rust receives", async () => {
  invoke.mockResolvedValue(null)
  const api = new TauriClusterApi()

  await api.listContexts(source)
  await api.listRestoredContexts(source, "seal-1")
  await api.listFolderContexts("/home/me/.kube", null)
  await api.listAwsProfiles()
  await api.connect(source, "dev", {
    kind: "shown",
    definitionDigest: "0123abcd",
  })
  const restored = { kind: "restored", fingerprint: "fp-1" } as const
  await api.connect(source, "dev", restored, { awsProfile: "ops" })
  await api.disconnect("c-1")
  await api.listResources("c-1", POD_KIND, "a=b", "app=web", "app", [
    "status/phase",
  ])
  await api.listResources("c-1", NAMESPACE_KIND)
  await api.listApiResources("c-1", "apps/v1")
  await api.listKinds("c-1")
  await api.listNamespaces("c-1")
  await api.podMetrics("c-1")
  await api.podMetrics("c-1", "app")
  await api.podResourceUsage("c-1", "app", "web")
  await api.setWriteAccess("c-1", READ_ONLY, WRITABLE)

  expect(invoke.mock.calls).toEqual([
    ["list_contexts", { source }],
    ["list_restored_contexts", { source, seal: "seal-1" }],
    ["list_folder_contexts", { path: "/home/me/.kube", seal: null }],
    ["list_aws_profiles"],
    // readonly is not passed. Rust is what starts a new connection read-only.
    [
      "connect_cluster",
      {
        source,
        context: "dev",
        proof: { kind: "shown", definitionDigest: "0123abcd" },
        awsProfile: null,
        attempt: expect.any(String),
        onOutput: expect.any(FakeChannel),
      },
    ],
    [
      "connect_cluster",
      {
        source,
        context: "dev",
        proof: { kind: "restored", fingerprint: "fp-1" },
        awsProfile: "ops",
        attempt: expect.any(String),
        onOutput: expect.any(FakeChannel),
      },
    ],
    ["disconnect_cluster", { connectionId: "c-1" }],
    [
      "list_resources",
      {
        connectionId: "c-1",
        group: "",
        version: "v1",
        plural: "pods",
        namespaced: true,
        fieldSelector: "a=b",
        labelSelector: "app=web",
        namespace: "app",
        fields: ["status/phase"],
      },
    ],
    [
      "list_resources",
      {
        connectionId: "c-1",
        group: "",
        version: "v1",
        plural: "namespaces",
        namespaced: false,
        fieldSelector: null,
        labelSelector: null,
        namespace: null,
        fields: null,
      },
    ],
    ["list_api_resources", { connectionId: "c-1", groupVersion: "apps/v1" }],
    ["list_kinds", { connectionId: "c-1" }],
    ["list_namespaces", { connectionId: "c-1" }],
    ["pod_metrics", { connectionId: "c-1", namespace: null }],
    ["pod_metrics", { connectionId: "c-1", namespace: "app" }],
    [
      "pod_resource_usage",
      { connectionId: "c-1", namespace: "app", name: "web" },
    ],
    [
      "set_write_access",
      { connectionId: "c-1", access: READ_ONLY, seen: WRITABLE },
    ],
  ])
})

it("passes to get, apply, PATCH, delete and map commands with the argument names Rust receives", async () => {
  invoke.mockResolvedValue(null)
  const api = new TauriClusterApi()
  const manifest = { kind: "Pod" }

  await api.getResource("c-1", {
    kind: POD_KIND,
    namespace: "app",
    name: "web",
  })
  await api.applyManifest("c-1", manifest, "update")
  await api.applyManifest("c-1", manifest, "create", true)
  const batch = { id: "b1", label: "Create 2 resources" }
  await api.applyManifest("c-1", manifest, "create", false, batch)
  const target = {
    kind: POD_KIND,
    namespace: "app",
    name: "web",
    uid: "uid-1",
  }
  await api.deleteObject("c-1", target, {
    gracePeriodSeconds: 0,
    purpose: "kill",
  })
  await api.changeObject(
    "c-1",
    { ...target, resourceVersion: "7" },
    scaleChange(2, 3),
  )
  await api.clusterMap("c-1")

  expect(invoke.mock.calls).toEqual([
    [
      "get_resource",
      {
        connectionId: "c-1",
        target: {
          group: "",
          version: "v1",
          plural: "pods",
          namespace: "app",
          name: "web",
        },
      },
    ],
    [
      "apply_manifest",
      { connectionId: "c-1", manifest, mode: "update", dryRun: false },
    ],
    [
      "apply_manifest",
      { connectionId: "c-1", manifest, mode: "create", dryRun: true },
    ],
    [
      "apply_manifest",
      { connectionId: "c-1", manifest, mode: "create", dryRun: false, batch },
    ],
    [
      "delete_object",
      {
        connectionId: "c-1",
        target: {
          group: "",
          version: "v1",
          plural: "pods",
          namespace: "app",
          name: "web",
          uid: "uid-1",
          resourceVersion: null,
        },
        deletion: { gracePeriodSeconds: 0, purpose: "kill" },
      },
    ],
    [
      "change_object",
      {
        connectionId: "c-1",
        target: {
          group: "",
          version: "v1",
          plural: "pods",
          namespace: "app",
          name: "web",
          uid: "uid-1",
          resourceVersion: "7",
        },
        change: {
          subresource: "scale",
          patch: {
            type: "json",
            body: [{ op: "add", path: "/spec/replicas", value: 3 }],
          },
          expect: [{ pointer: "/spec/replicas", value: 2 }],
          purpose: "patch",
        },
      },
    ],
    // The Channel is always passed even when progress is not watched.
    // When the partial map is not watched, read without splitting into stages.
    [
      "cluster_map",
      {
        connectionId: "c-1",
        staged: false,
        namespace: null,
        refused: null,
        onProgress: expect.any(FakeChannel),
      },
    ],
  ])
})

it("reads in stages when watching the partial map, splitting arrivals into progress and partial map", async () => {
  invoke.mockResolvedValue({})
  const steps: unknown[] = []
  const parts: unknown[] = []
  await new TauriClusterApi().clusterMap(
    "c-1",
    (value) => steps.push(value),
    (value) => parts.push(value),
  )
  const [[command, args]] = invoke.mock.calls
  expect(command).toBe("cluster_map")
  expect(args.staged).toBe(true)
  const step = { name: "Pod", items: 1, state: "reading" }
  args.onProgress.onmessage({ type: "steps", steps: [step] })
  args.onProgress.onmessage({ type: "part", map: { pending: ["Pod"] } })
  expect(steps).toEqual([[step]])
  expect(parts).toEqual([{ pending: ["Pod"] }])
})

it("starts log, terminal and Operation Log subscriptions, and passes the received ID when stopping", async () => {
  invoke.mockResolvedValue(7)
  const api = new TauriClusterApi()

  const stopLogs = await api.streamLogs(
    "c-1",
    { ...target, uid: "u-1", read: { kind: "follow" } },
    () => {},
  )
  stopLogs()
  // The read method is passed as is.
  await api.streamLogs(
    "c-1",
    { ...target, uid: null, read: { kind: "previous" } },
    () => {},
  )
  const session = await api.openTerminal(
    "c-1",
    { ...target, mode: { kind: "shell" }, cols: 80, rows: 24 },
    () => {},
  )
  session.send("ls\n")
  session.resize(100, 30)
  session.close()
  const stopOperations = await api.watchOperations(() => {})
  stopOperations()

  expect(invoke.mock.calls).toEqual([
    [
      "stream_logs",
      {
        connectionId: "c-1",
        ...target,
        uid: "u-1",
        read: { kind: "follow" },
        onEvent: expect.any(FakeChannel),
      },
    ],
    ["stop_logs", { streamId: 7 }],
    [
      "stream_logs",
      {
        connectionId: "c-1",
        ...target,
        uid: null,
        read: { kind: "previous" },
        onEvent: expect.any(FakeChannel),
      },
    ],
    [
      "open_terminal",
      {
        connectionId: "c-1",
        ...target,
        mode: { kind: "shell" },
        cols: 80,
        rows: 24,
        onEvent: expect.any(FakeChannel),
      },
    ],
    ["terminal_input", { sessionId: 7, data: "ls\n" }],
    ["resize_terminal", { sessionId: 7, cols: 100, rows: 30 }],
    ["close_terminal", { sessionId: 7 }],
    ["watch_operations", { onEvent: expect.any(FakeChannel) }],
    ["unwatch_operations", { watchId: 7 }],
  ])
})

it("passes to MCP server start and stop with the argument names Rust receives", async () => {
  invoke.mockResolvedValue({ id: 3 })
  const api = new TauriClusterApi()
  const shared = { logs: true, values: false }
  await api.startMcpServer("c-1", shared)
  await api.stopMcpServer(3)
  expect(invoke.mock.calls).toEqual([
    ["start_mcp_server", { connectionId: "c-1", shared }],
    ["stop_mcp_server", { serverId: 3 }],
  ])
})

it("passes to port forward and file transfer with the argument names Rust receives", async () => {
  invoke.mockResolvedValue(7)
  const api = new TauriClusterApi()

  const request = {
    namespace: "app",
    target: { kind: "/Service", name: "web" },
    port: 80,
    localPort: null,
  }
  await api.startPortForward("c-1", request)
  await api.stopPortForward(3)
  const stopForwards = await api.watchPortForwards(() => {})
  stopForwards()
  const cancelUpload = await api.uploadToPod(
    "c-1",
    target,
    ["/a", "/b"],
    "/tmp",
    "archive",
    () => {},
  )
  cancelUpload()
  const cancelDownload = await api.downloadFromPod(
    "c-1",
    target,
    "/tmp/x",
    "/dest",
    () => {},
  )
  cancelDownload()

  expect(invoke.mock.calls).toEqual([
    ["start_port_forward", { connectionId: "c-1", request }],
    ["stop_port_forward", { forwardId: 3 }],
    ["watch_port_forwards", { onEvent: expect.any(FakeChannel) }],
    ["unwatch_port_forwards", { watchId: 7 }],
    [
      "upload_to_pod",
      {
        connectionId: "c-1",
        ...target,
        sources: ["/a", "/b"],
        destination: "/tmp",
        owner: "archive",
        onEvent: expect.any(FakeChannel),
      },
    ],
    ["cancel_transfer", { transferId: 7 }],
    [
      "download_from_pod",
      {
        connectionId: "c-1",
        ...target,
        source: "/tmp/x",
        destination: "/dest",
        onEvent: expect.any(FakeChannel),
      },
    ],
    ["cancel_transfer", { transferId: 7 }],
  ])
})

it("log export passes the argument names Rust receives, and the returned function cancels it", async () => {
  invoke.mockReset()
  invoke.mockResolvedValue(7)
  const sources = [
    {
      namespace: "shop",
      pod: "web-0",
      uid: "u-1",
      container: "app",
      file: "web-0_app.log",
      label: "",
    },
  ]
  const cancel = await new TauriClusterApi().saveLogs(
    "c-1",
    sources,
    true,
    "/dest",
    "web-0.log",
    () => {},
  )
  cancel()
  expect(invoke.mock.calls).toEqual([
    [
      "save_logs",
      {
        connectionId: "c-1",
        sources,
        previous: true,
        destination: "/dest",
        name: "web-0.log",
        onEvent: expect.any(FakeChannel),
      },
    ],
    ["cancel_transfer", { transferId: 7 }],
  ])
})

it("investigation notes and log tail are passed with the argument names Rust receives", async () => {
  invoke.mockResolvedValueOnce(8)
  const files = {
    documents: [{ file: "pod.yaml", text: "kind: Pod" }],
    contents: { about: "Evidence", notes: [] },
    logs: [],
  }
  const api = new TauriClusterApi()
  const cancel = await api.saveEvidence("c-1", files, "/dest", "x", () => {})
  cancel()
  const target = {
    namespace: "a",
    pod: "web-0",
    uid: null,
    container: "app",
    previous: true,
  }
  invoke.mockResolvedValueOnce("line")
  await expect(api.readLogTail("c-1", target, 100)).resolves.toBe("line")
  expect(invoke.mock.calls).toEqual([
    [
      "save_evidence",
      {
        connectionId: "c-1",
        ...files,
        destination: "/dest",
        name: "x",
        onEvent: expect.any(FakeChannel),
      },
    ],
    ["cancel_transfer", { transferId: 8 }],
    ["read_log_tail", { connectionId: "c-1", ...target, lines: 100 }],
  ])
})

it("checking same names at the destination passes Rust argument names, turning null into unchecked", async () => {
  const api = new TauriClusterApi()
  invoke.mockResolvedValueOnce(["app.log"])
  await expect(
    api.checkUpload("c-1", target, ["/a/app.log", "/b"], "/tmp"),
  ).resolves.toEqual({ checked: true, existing: ["app.log"] })
  invoke.mockResolvedValueOnce(null)
  await expect(
    api.checkUpload("c-1", target, ["/a/app.log"], "/tmp"),
  ).resolves.toEqual({ checked: false })
  expect(invoke.mock.calls[0]).toEqual([
    "check_upload",
    {
      connectionId: "c-1",
      ...target,
      sources: ["/a/app.log", "/b"],
      destination: "/tmp",
    },
  ])
})

it("starts the per-connection writable scope and deadline subscription, and stops with the received ID", async () => {
  invoke.mockResolvedValue(7)
  const api = new TauriClusterApi()
  const received: Record<string, WriteAccess>[] = []

  const stop = await api.watchWriteAccess((states) => received.push(states))
  stop()

  expect(invoke.mock.calls).toEqual([
    ["watch_write_access", { onEvent: expect.any(FakeChannel) }],
    ["unwatch_write_access", { watchId: 7 }],
  ])
  // The table sent by Rust is passed as is.
  const channel = invoke.mock.calls[0][1].onEvent as {
    onmessage: (states: Record<string, WriteAccess>) => void
  }
  const states = { "1": READ_ONLY, "2": WRITABLE }
  channel.onmessage(states)
  expect(received).toEqual([states])
})

it("passes reconnect and invalid-credential subscription with the argument names Rust receives", async () => {
  invoke.mockResolvedValue(7)
  const api = new TauriClusterApi()
  const received: CredentialProblem[][] = []

  await api.reconnect("c-1")
  const stop = await api.watchUnauthorized((problems) =>
    received.push(problems),
  )
  stop()

  expect(invoke.mock.calls).toEqual([
    [
      "reconnect_cluster",
      {
        connectionId: "c-1",
        attempt: expect.any(String),
        onOutput: expect.any(FakeChannel),
      },
    ],
    ["watch_unauthorized", { onEvent: expect.any(FakeChannel) }],
    ["unwatch_unauthorized", { watchId: 7 }],
  ])
  // The array sent by Rust is passed as is.
  const channel = invoke.mock.calls[1][1].onEvent as {
    onmessage: (problems: CredentialProblem[]) => void
  }
  const problems: CredentialProblem[] = [
    { connectionId: "1", kind: "rejected" },
    { connectionId: "3", kind: "signInRequired", reason: "exit status: 1" },
  ]
  channel.onmessage(problems)
  expect(received).toEqual([problems])
})

it("starts and stops the throttling notice subscription, passing the arriving connection ID as is", async () => {
  invoke.mockResolvedValue(7)
  const received: string[] = []
  const stop = await new TauriClusterApi().watchThrottled((id) =>
    received.push(id),
  )
  stop()

  expect(invoke.mock.calls).toEqual([
    ["watch_throttled", { onEvent: expect.any(FakeChannel) }],
    ["unwatch_throttled", { watchId: 7 }],
  ])
  const channel = invoke.mock.calls[0][1].onEvent as {
    onmessage: (id: string) => void
  }
  channel.onmessage("c-1")
  expect(received).toEqual(["c-1"])
})

it("starts and stops receiving list updates, passing mark, scope and fields as read with the list", async () => {
  invoke.mockResolvedValue(9)
  const received: unknown[] = []
  const cursor = { resourceVersion: "7", columns: [{ name: "Name" }] }
  const stop = await new TauriClusterApi().watchResources(
    "c-1",
    POD_KIND,
    { cursor, namespace: "app", fields: ["metadata/creationTimestamp"] },
    (change) => received.push(change),
  )
  stop()

  expect(invoke.mock.calls).toEqual([
    [
      "watch_resources",
      {
        connectionId: "c-1",
        target: {
          group: "",
          version: "v1",
          plural: "pods",
          namespaced: true,
          namespace: "app",
          fields: ["metadata/creationTimestamp"],
          cursor,
        },
        onEvent: expect.any(FakeChannel),
      },
    ],
    ["stop_watch", { watchId: 9 }],
  ])
  const channel = invoke.mock.calls[0][1].onEvent as {
    onmessage: (change: unknown) => void
  }
  channel.onmessage({ kind: "alive" })
  expect(received).toEqual([{ kind: "alive" }])
})

it("passes to the selected-fields read command with the argument names Rust receives", async () => {
  const api = new TauriClusterApi()
  const pod = { kind: POD_KIND, namespace: "app", name: "web" }

  await api.readObjects("c-1", POD_KIND, {
    namespace: "app",
    labelSelector: "app=web",
    fieldSelector: "a=b",
    fields: ["metadata/labels"],
  })
  await api.readObjects("c-1", NAMESPACE_KIND, { fields: [] })
  await api.readObject("c-1", pod, ["spec/nodeName"])
  await api.readObject("c-1", pod)

  const kind = { connectionId: "c-1", group: "", version: "v1" }
  const target = {
    group: "",
    version: "v1",
    plural: "pods",
    namespace: "app",
    name: "web",
  }
  expect(invoke.mock.calls).toEqual([
    [
      "read_objects",
      {
        ...kind,
        plural: "pods",
        namespaced: true,
        namespace: "app",
        labelSelector: "app=web",
        fieldSelector: "a=b",
        fields: ["metadata/labels"],
      },
    ],
    [
      "read_objects",
      {
        ...kind,
        plural: "namespaces",
        namespaced: false,
        namespace: null,
        labelSelector: null,
        fieldSelector: null,
        fields: [],
      },
    ],
    ["read_object", { connectionId: "c-1", target, fields: ["spec/nodeName"] }],
    ["read_object", { connectionId: "c-1", target, fields: null }],
  ])
})

it("passes only the location to the command that checks referenced Secrets", async () => {
  await new TauriClusterApi().readSecret("c-1", "app", "db")
  await new TauriClusterApi().checkSecret("c-1", "app", "db", ["user"])
  expect(invoke.mock.calls).toEqual([
    ["read_secret", { connectionId: "c-1", namespace: "app", name: "db" }],
    [
      "check_secret",
      { connectionId: "c-1", namespace: "app", name: "db", keys: ["user"] },
    ],
  ])
})

it("passes the map scope and previously rejected kinds", async () => {
  invoke.mockResolvedValue({})
  const refused = [{ kind: "Pod", reason: "no" }]
  await new TauriClusterApi().clusterMap(
    "c-1",
    undefined,
    undefined,
    "team-a",
    refused,
  )
  expect(invoke.mock.calls[0][1]).toMatchObject({
    namespace: "team-a",
    refused,
  })
})

it("requests one page of a list with the continue token and the count read", async () => {
  await new TauriClusterApi().listPage(
    "c-1",
    POD_KIND,
    { namespace: "team-a", next: "token", offset: 500 },
    ["metadata/labels"],
  )
  expect(invoke.mock.calls).toEqual([
    [
      "list_page",
      {
        connectionId: "c-1",
        group: "",
        version: "v1",
        plural: "pods",
        namespaced: true,
        namespace: "team-a",
        fields: ["metadata/labels"],
        next: "token",
        offset: 500,
      },
    ],
  ])
})

it("list and single read failures reject with a value holding the HTTP code, stringifying to the reason", async () => {
  invoke.mockRejectedValueOnce({ code: 403, error: "pods is forbidden" })
  invoke.mockRejectedValueOnce({ code: null, error: "connection refused" })
  invoke.mockRejectedValueOnce("invalid args")
  invoke.mockRejectedValueOnce({ code: 404, error: 'pods "a" not found' })
  const api = new TauriClusterApi()
  const failures = await Promise.all(
    [
      api.listResources("c-1", POD_KIND),
      api.listPage("c-1", POD_KIND, { next: null, offset: 0 }),
      api.listResources("c-1", POD_KIND),
      api.getResource("c-1", { kind: POD_KIND, namespace: "b", name: "a" }),
    ].map((read: Promise<unknown>) => read.catch((cause: unknown) => cause)),
  )
  expect(failures.map(isForbidden)).toEqual([true, false, false, false])
  expect(failures.map(isMissing)).toEqual([false, false, false, true])
  expect(failures.map(String)).toEqual([
    "pods is forbidden",
    "connection refused",
    "invalid args",
    'pods "a" not found',
  ])
})

it("passes identity and permission queries with the argument names Rust receives", async () => {
  invoke.mockResolvedValue({ kind: "read", readAt: 1 })
  const api = new TauriClusterApi()
  const question = {
    verb: "get",
    group: "",
    resource: "pods",
    subresource: "exec",
    namespace: "shop",
  }
  await api.whoAmI("c-1")
  await api.ownRules("c-1", "shop")
  await api.ownRules("c-1", null)
  await api.reviewAccess("c-1", question)
  await api.reviewAccess("c-1", question, { user: "alice", groups: ["dev"] })
  expect(invoke.mock.calls).toEqual([
    ["who_am_i", { connectionId: "c-1" }],
    ["own_rules", { connectionId: "c-1", namespace: "shop" }],
    ["own_rules", { connectionId: "c-1", namespace: null }],
    ["review_access", { connectionId: "c-1", question, subject: null }],
    [
      "review_access",
      {
        connectionId: "c-1",
        question,
        subject: { user: "alice", groups: ["dev"] },
      },
    ],
  ])
})

it("cancellation asks Rust by the started attempt's ID. If cancelled earlier, no command runs", async () => {
  const api = new TauriClusterApi()
  invoke.mockImplementation((command: string) =>
    command === "cancel_attempt" ? Promise.resolve() : new Promise(() => {}),
  )
  const controller = new AbortController()
  const texts: string[] = []
  void api.reconnect("c-1", {
    signal: controller.signal,
    onOutput: (text) => texts.push(text),
  })
  const [, started] = invoke.mock.calls[0]
  started.onOutput.onmessage("code ABCD")
  expect(texts).toEqual(["code ABCD"])
  controller.abort()
  expect(invoke.mock.calls[1]).toEqual([
    "cancel_attempt",
    { attempt: started.attempt },
  ])

  invoke.mockClear()
  const source = { kind: "default" } as const
  const proof = { kind: "shown", definitionDigest: "d" } as const
  const { signal } = controller
  await expect(
    api.connect(source, "dev", proof, { signal }),
  ).rejects.toBeTruthy()
  await expect(
    api.waitUntilReachable(source, "dev", proof, { once: false, signal }),
  ).rejects.toBeTruthy()
  expect(invoke).not.toHaveBeenCalled()
})

it("does not ask Rust for a finished attempt even if cancelled later", async () => {
  const controller = new AbortController()
  invoke.mockResolvedValue({ kind: "reached" })
  await new TauriClusterApi().waitUntilReachable(
    { kind: "default" },
    "dev",
    { kind: "restored", fingerprint: "fp" },
    { once: true, signal: controller.signal, awsProfile: "ops" },
  )
  expect(invoke).toHaveBeenCalledWith("wait_until_reachable", {
    source: { kind: "default" },
    context: "dev",
    proof: { kind: "restored", fingerprint: "fp" },
    awsProfile: "ops",
    attempt: expect.any(String),
    once: true,
  })
  controller.abort()
  expect(invoke).toHaveBeenCalledTimes(1)
})

it("throws connection failures with a stage as values, and passes string failures as is", async () => {
  const api = new TauriClusterApi()
  const failure = { ...connectFailureOf("refused"), stage: "tcp" }
  invoke.mockRejectedValueOnce(failure)
  const caught = await api.reconnect("c-1").catch((cause) => cause)
  expect(caught).toBeInstanceOf(ConnectFailed)
  expect(caught.failure).toEqual(failure)
  invoke.mockRejectedValueOnce("connection not found")
  await expect(api.reconnect("c-1")).rejects.toBe("connection not found")
})

it("eviction passes the target with uid and the group mark", async () => {
  invoke.mockReset()
  invoke.mockResolvedValue(null)
  const batch = { id: "b1", label: "Drain n1" }
  await new TauriClusterApi().evictPod(
    "c-1",
    { kind: POD_KIND, namespace: "app", name: "web", uid: "uid-1" },
    batch,
  )
  expect(invoke.mock.calls).toEqual([
    [
      "evict_pod",
      {
        connectionId: "c-1",
        target: {
          group: "",
          version: "v1",
          plural: "pods",
          namespace: "app",
          name: "web",
          uid: "uid-1",
          resourceVersion: null,
        },
        batch,
      },
    ],
  ])
})
