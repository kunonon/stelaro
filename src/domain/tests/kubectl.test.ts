import { expect, it } from "vitest"
import {
  type ConnectionOrigin,
  kubectlCommand,
  type Shell,
} from "@/domain/kubectl"
import type { Operation, RequestInfo } from "@/domain/operation"

const ORIGIN: ConnectionOrigin = {
  context: "dev",
  source: { kind: "default" },
  awsProfile: null,
}

function command(
  request: Partial<RequestInfo> | null,
  {
    query = "",
    purpose = null,
    origin = ORIGIN,
    shell = "posix",
    context = "dev",
  }: {
    query?: string
    purpose?: Operation["purpose"]
    origin?: ConnectionOrigin | null
    shell?: Shell
    context?: string
  } = {},
) {
  return kubectlCommand(
    {
      id: 1,
      kind: "api",
      context,
      connectionId: "c1",
      purpose,
      request: request && {
        verb: "get",
        group: "",
        version: "v1",
        resource: "pods",
        namespace: "shop",
        name: "web-0",
        subresource: null,
        ...request,
      },
      batch: null,
      action: "GET",
      target: `https://k3s:6443/x${query}`,
      startedAt: 0,
      durationMs: 1,
      status: 200,
      auditId: null,
      answeredAt: null,
      bytes: 0,
      error: null,
      cancelled: false,
      unsent: false,
      expected: null,
      warnings: [],
      stream: false,
    },
    origin,
    shell,
  )
}

it("turns lists, single objects, logs, Delete and Kill, Shell and Attach into one-line commands", () => {
  const list = { verb: "list", name: null }
  for (const [found, expected] of [
    [
      command(
        { ...list, group: "apps", resource: "deployments" },
        {
          query:
            "?limit=500&labelSelector=app%3Dweb%2Ctier%20in%20(a%2Cb)&fieldSelector=metadata.name%3Dweb",
        },
      ),
      "get deployments.v1.apps -n shop -l 'app=web,tier in (a,b)' --field-selector=metadata.name=web",
    ],
    [command({ ...list, namespace: null, resource: "nodes" }), "get nodes -A"],
    [command({ ...list, verb: "watch" }), "get pods -n shop --watch"],
    [command({}), "get pods web-0 -n shop -o yaml"],
    [
      command({ resource: "namespaces", namespace: null, name: "shop" }),
      "get namespaces shop -o yaml",
    ],
    [
      command(
        { subresource: "log" },
        {
          query:
            "?container=app&previous=true&timestamps=true&tailLines=100&sinceTime=2026-12-23T05%3A00%3A00Z",
        },
      ),
      "logs web-0 -n shop -c app --previous --timestamps --tail=100 --since-time=2026-12-23T05:00:00Z",
    ],
    [
      command({ verb: "delete" }, { purpose: "delete" }),
      "delete pod web-0 -n shop",
    ],
    [
      command({ verb: "delete" }, { purpose: "kill" }),
      "delete pod web-0 -n shop --grace-period=0 --force",
    ],
    [
      command(
        { subresource: "exec" },
        {
          purpose: "shell",
          query:
            "?stdin=true&tty=true&container=app&command=sh&command=-c&command=exec+bash+%7C%7C+exec+sh",
        },
      ),
      "exec -i -t web-0 -n shop -c app -- sh -c 'exec bash || exec sh'",
    ],
    [
      command(
        { subresource: "attach" },
        { purpose: "attach", query: "?container=app" },
      ),
      "attach web-0 -n shop -c app",
    ],
  ] as const)
    expect(found).toEqual({
      command: `kubectl --context dev ${expected}`,
      note: "",
    })
})

it("is null for requests that cannot be narrowed to one command", () => {
  for (const found of [
    command(null),
    command({ verb: "patch" }, { purpose: "patch" }),
    command({ verb: "create" }, { purpose: "create" }),
    command({ verb: "update" }, { purpose: "save" }),
    command({ subresource: "exec" }, { purpose: "upload" }),
    command({ subresource: "exec" }, { purpose: "exec" }),
    command({ subresource: "attach" }, { purpose: "debug" }),
    command({ subresource: "status" }),
    // For deletions other than Pods, the deletion mode (handling of owned objects) cannot be told
    // from the request.
    command({ verb: "delete", resource: "services" }, { purpose: "delete" }),
  ])
    expect(found).toBeNull()
})

it("adds the connection flags and what is missing, per source", () => {
  const from = (
    source: ConnectionOrigin["source"],
    awsProfile: string | null = null,
  ) => command({}, { origin: { context: "dev", source, awsProfile } })
  expect(from({ kind: "file", path: "/home/a b/config", seal: null })).toEqual({
    command:
      "kubectl --kubeconfig '/home/a b/config' --context dev get pods web-0 -n shop -o yaml",
    note: "",
  })
  // --kubeconfig takes only one file, so listed files are passed via KUBECONFIG.
  const listed = from({ kind: "file", path: "/a:/b", seal: null })
  expect(listed?.command).not.toContain("--kubeconfig")
  expect(listed?.note).toBe("Set KUBECONFIG=/a:/b, which this connection uses.")
  expect(from({ kind: "text" })?.note).toBe(
    "The kubeconfig was pasted, so add your own --kubeconfig.",
  )
  expect(from({ kind: "text" })?.command).not.toContain("--kubeconfig")
  expect(
    from({ kind: "wsl", distribution: "Ubuntu", path: null, seal: null })?.note,
  ).toContain("Ubuntu")
  expect(from({ kind: "default" }, "ops")?.note).toContain("AWS_PROFILE=ops")
  // The origin is unknown (for example, it could not be connected).
  expect(command({}, { origin: null })?.note).toContain("--kubeconfig")
})

it("quotes according to the rules of the shell it will be pasted into", () => {
  const context = "it's $HOME"
  expect(command({}, { context })?.command).toContain(
    `--context 'it'\\''s $HOME' get`,
  )
  expect(command({}, { context, shell: "powershell" })?.command).toContain(
    `--context 'it''s $HOME' get`,
  )
  // In PowerShell, a comma separates array elements.
  const query = "?labelSelector=a,b"
  const list = { verb: "list", name: null }
  expect(command(list, { query, shell: "powershell" })?.command).toContain(
    "-l 'a,b'",
  )
  expect(command(list, { query })?.command).toContain("-l a,b")
})
