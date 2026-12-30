import { act, cleanup, renderHook } from "@testing-library/react"
import { afterEach, describe, expect, it, vi } from "vitest"
import { withAccess } from "@/adapter/in/hooks/useDetailActions"
import type { DetailContext } from "@/adapter/in/hooks/useDetailSections"
import { useMeasures } from "@/adapter/in/hooks/useMeasures"
import type { UsedBySection } from "@/adapter/in/hooks/useUsedBy"
import { answerOf, questionOn } from "@/domain/access"
import type { RunOutcome } from "@/domain/container-run"
import {
  PERSISTENT_VOLUME_CLAIM_KIND,
  POD_KIND,
  type ResourceRef,
} from "@/domain/resource"
import type { ClusterApi, ReadOutcome } from "@/port/cluster-api"

afterEach(cleanup)

const running = (name: string) => ({ name, state: { running: {} } })
const pod = (name = "web", uid = "p1") => ({
  apiVersion: "v1",
  kind: "Pod",
  metadata: { name, namespace: "shop", uid },
  spec: {
    nodeName: "n1",
    containers: [
      {
        name: "app",
        resources: { limits: { cpu: "50m" } },
        volumeMounts: [{ name: "v", mountPath: "/data" }],
      },
      { name: "side", volumeMounts: [{ name: "v", mountPath: "/copy" }] },
    ],
    volumes: [{ name: "v", persistentVolumeClaim: { claimName: "data" } }],
  },
  status: {
    phase: "Running",
    containerStatuses: [running("app"), running("side")],
  },
})
const POD: ResourceRef = { kind: POD_KIND, namespace: "shop", name: "web" }
const CLAIM: ResourceRef = {
  kind: PERSISTENT_VOLUME_CLAIM_KIND,
  namespace: "shop",
  name: "data",
}

const finished = (stdout: string): RunOutcome => ({
  kind: "finished",
  readAt: 1,
  exitCode: 0,
  stdout,
  stderr: "",
  truncated: false,
})
const cancelled: RunOutcome = {
  kind: "stopped",
  reason: "cancelled",
  stopped: true,
  stdout: "",
  stderr: "",
  truncated: false,
}
const df = (path: string) =>
  `@ 0 -k\nFilesystem 1024-blocks Used Available Capacity Mounted on\n/dev/sda 2097152 1048576 1048576 50% ${path}\n= 0\n@ 0 -i\nFilesystem Inodes Used Available Use% Mounted on\n/dev/sda 100 3 97 3% ${path}\n= 0\n`

type MeasureCall = Parameters<ClusterApi["measureContainer"]>

function show(
  extra: Partial<DetailContext> = {},
  pods: unknown[] | null = null,
) {
  const measureContainer = vi.fn<ClusterApi["measureContainer"]>()
  const readObject = vi.fn(
    async (
      _: string,
      { name }: ResourceRef,
    ): Promise<ReadOutcome<{ object: unknown }>> => ({
      kind: "read",
      readAt: 1,
      object: pod(name, `uid-${name}`),
    }),
  )
  const podDiskUsage = vi.fn<ClusterApi["podDiskUsage"]>()
  const refusals = new Map<string, string>()
  const context = (more: Partial<DetailContext> = {}) =>
    ({
      api: { measureContainer, readObject, podDiskUsage },
      connectionId: "c1",
      target: POD,
      object: pod(),
      refusals,
      reconnects: 0,
      readOnly: true,
      brief: (reason: string) => reason,
      ...extra,
      ...more,
    }) as unknown as DetailContext
  const { result, rerender, unmount } = renderHook(
    (props: DetailContext) =>
      useMeasures(
        props,
        pods && ({ pods, podsNote: "" } as unknown as UsedBySection),
      ),
    { initialProps: context() },
  )
  const value = () => {
    if (!result.current) throw new Error("kinds that cannot be measured")
    return result.current
  }
  const action = (id: string) => {
    const found = value().actions.find((action) => action.id === id)
    if (!found) throw new Error(`${id} is missing`)
    return found
  }
  return {
    measureContainer,
    readObject,
    podDiskUsage,
    refusals,
    value,
    action,
    press: (id: string) => act(async () => action(id).select()),
    update: (more: Partial<DetailContext>) => rerender(context(more)),
    unmount,
  }
}

// A measurement that does not finish until canceled.
const untilAborted = (...[, , , signal]: MeasureCall) =>
  new Promise<RunOutcome>((resolve) =>
    signal.addEventListener("abort", () => resolve(cancelled)),
  )

describe("Pod measurement", () => {
  it("runs nothing until clicked, and reads the listening ports in the chosen container", async () => {
    const view = show()
    expect(view.measureContainer).not.toHaveBeenCalled()
    view.measureContainer.mockResolvedValue(
      finished("@ tcp\n00000000:1F90\n= tcp\n@ tcp6\n= tcp6\n"),
    )
    act(() => view.value().ports.onContainerChange("side"))
    await view.press("check-ports")
    expect(view.measureContainer.mock.calls[0].slice(0, 3)).toEqual([
      "c1",
      { namespace: "shop", pod: "web", uid: "p1", container: "side" },
      { kind: "listeningPorts" },
    ])
    expect(view.value().ports.value).toMatchObject({
      container: "side",
      read: { listeners: [{ port: 8080 }], gap: "" },
    })
  })

  it("measures only containers with a CPU limit, and the same action becomes cancel while running", async () => {
    const view = show()
    expect(
      view.value().actions.filter(({ id }) => id.startsWith("throttling")),
    ).toHaveLength(1)
    view.measureContainer.mockImplementation(untilAborted)
    await view.press("throttling-app")
    expect(view.action("throttling-app").label).toBe("Cancel measuring")
    await view.press("throttling-app")
    expect(view.value().throttling[0]).toMatchObject({
      busy: "",
      value: { error: "Cancelled." },
    })
    expect(view.action("throttling-app").label).toBe("Measure throttling")
  })

  it("cancels on moving to another Pod or closing the pane, without showing the previous result", async () => {
    const view = show()
    view.measureContainer.mockImplementation(untilAborted)
    await view.press("throttling-app")
    const signal = view.measureContainer.mock.calls[0][3]
    await act(async () => view.update({ object: pod("web", "p2") }))
    expect(signal.aborted).toBe(true)
    expect(view.value().throttling[0]).toMatchObject({ busy: "", value: null })
    await view.press("throttling-app")
    view.unmount()
    expect(view.measureContainer.mock.calls[1][3].aborted).toBe(true)
  })

  it("measures in the next container mounting the same volume when a container has no df", async () => {
    const view = show()
    view.measureContainer.mockImplementation(async (_, { container }) =>
      container === "app"
        ? finished("@ 0 -k\nsh: df: not found\n= 127\n")
        : finished(df("/copy")),
    )
    await view.press("claim-usage")
    expect(view.value().usage.value?.lines).toEqual([
      {
        claim: "data",
        container: "side",
        path: "/copy",
        used: "1.0Gi of 2.0Gi (50%)",
        inodes: "3% of 100",
        error: "",
      },
    ])
  })

  it("does not repeat an unresponsive volume in another container", async () => {
    const view = show()
    view.measureContainer.mockResolvedValue({
      ...cancelled,
      reason: "timedOut",
      stopped: false,
      stdout: "@ 0 -k\n",
    } as RunOutcome)
    await view.press("claim-usage")
    expect(view.measureContainer).toHaveBeenCalledTimes(1)
    expect(view.value().usage.value?.lines[0].error).toMatch(
      /time limit.*may still be running/,
    )
  })

  // Only app mounts slow, and only side mounts fine.
  const twoClaims = () => {
    const { spec, ...rest } = pod()
    return {
      ...rest,
      spec: {
        ...spec,
        containers: [
          { name: "app", volumeMounts: [{ name: "s", mountPath: "/slow" }] },
          { name: "side", volumeMounts: [{ name: "f", mountPath: "/fine" }] },
        ],
        volumes: ["slow", "fine"].map((claimName) => ({
          name: claimName[0],
          persistentVolumeClaim: { claimName },
        })),
      },
    }
  }
  const timedOut = (stdout: string) =>
    ({ ...cancelled, reason: "timedOut", stdout }) as RunOutcome
  const usageCells = (view: ReturnType<typeof show>) =>
    view
      .value()
      .usage.value?.lines.map(({ claim, used, error }) => [
        claim,
        error || used,
      ])

  it("measures volumes of other containers even if one volume does not respond", async () => {
    const view = show({ object: twoClaims() })
    view.measureContainer.mockImplementation(async (_, { container }) =>
      container === "app" ? timedOut("@ 0 -k\n") : finished(df("/fine")),
    )
    await view.press("claim-usage")
    expect(usageCells(view)).toEqual([
      ["slow", "It did not finish within the time limit."],
      ["fine", "1.0Gi of 2.0Gi (50%)"],
    ])
  })

  it("measures later volumes of the same container again, excluding the one that did not respond", async () => {
    const object = twoClaims()
    object.spec.containers = [
      {
        name: "app",
        volumeMounts: [
          { name: "s", mountPath: "/slow" },
          { name: "f", mountPath: "/fine" },
        ],
      },
    ]
    const view = show({ object })
    view.measureContainer.mockImplementation(async (_, __, probe) =>
      probe.kind === "diskUsage" && probe.paths[0] === "/slow"
        ? timedOut("@ 0 -k\n")
        : finished(df("/fine")),
    )
    await view.press("claim-usage")
    expect(view.measureContainer).toHaveBeenCalledTimes(2)
    expect(usageCells(view)).toEqual([
      ["slow", "It did not finish within the time limit."],
      ["fine", "1.0Gi of 2.0Gi (50%)"],
    ])
  })

  it("writes cancelled on volumes not yet measured too when cancelled", async () => {
    const view = show({ object: twoClaims() })
    view.measureContainer.mockImplementation(untilAborted)
    await view.press("claim-usage")
    await view.press("claim-usage")
    expect(view.measureContainer).toHaveBeenCalledTimes(1)
    expect(usageCells(view)).toEqual([
      ["slow", "Cancelled."],
      ["fine", "Cancelled."],
    ])
  })

  it("writes that there is no file system only for block volumes", async () => {
    const object = twoClaims()
    Object.assign(object.spec.containers[0], {
      volumeMounts: [],
      volumeDevices: [{ name: "s", devicePath: "/dev/xvda" }],
    })
    const view = show({ object })
    view.measureContainer.mockResolvedValue(finished(df("/fine")))
    await view.press("claim-usage")
    expect(usageCells(view)).toEqual([
      ["slow", expect.stringMatching(/block volume/)],
      ["fine", "1.0Gi of 2.0Gi (50%)"],
    ])
  })

  it("disables it without resending when refused permission to read the kubelet, and restores it on Refresh", async () => {
    const view = show()
    view.podDiskUsage.mockResolvedValue({
      kind: "refused",
      code: 403,
      error: "nodes/proxy is forbidden",
      retryable: false,
    })
    // Does not need exec permission.
    expect(view.action("disk-usage").needs).toBeUndefined()
    expect(view.action("disk-usage")).toMatchObject({
      disabled: null,
    })
    await view.press("disk-usage")
    expect(view.podDiskUsage).toHaveBeenCalledWith("c1", "n1", ["p1"])
    expect(view.value().disk?.value?.error).toBe("nodes/proxy is forbidden")
    expect(view.action("disk-usage").disabled).toMatch(/is forbidden/)
    // Refresh of the detail pane clears remembered refusals.
    view.refusals.clear()
    view.update({})
    expect(view.action("disk-usage").disabled).toBeNull()
    view.podDiskUsage.mockResolvedValue({ kind: "read", readAt: 1, pod: null })
    await view.press("disk-usage")
    expect(view.value().disk?.value?.error).toBe(
      "The kubelet did not report this pod.",
    )
  })

  it("disables it with a reason when there is no running container", () => {
    const view = show({
      object: { ...pod(), status: { phase: "Failed", containerStatuses: [] } },
    })
    for (const { disabled } of view.value().actions)
      expect(disabled).toBe("No container of this pod is running")
  })
})

describe("PersistentVolumeClaim measurement", () => {
  const claim = { metadata: { name: "data", uid: "c9" } }

  it("chooses a Pod using it and measures with the uid and mount path read when clicked", async () => {
    const view = show({ target: CLAIM, object: claim }, [
      pod("a"),
      pod("b"),
      { ...pod("done"), status: { phase: "Succeeded" } },
    ])
    expect(view.value().usage.pods).toEqual(["a", "b"])
    act(() => view.value().usage.onPodChange("b"))
    view.measureContainer.mockResolvedValue(finished(df("/data")))
    await view.press("claim-usage")
    expect(view.measureContainer.mock.calls[0].slice(1, 3)).toEqual([
      { namespace: "shop", pod: "b", uid: "uid-b", container: "app" },
      { kind: "diskUsage", paths: ["/data"] },
    ])
    expect(view.value().usage.value).toMatchObject({
      pod: "b",
      lines: [{ claim: "data", used: "1.0Gi of 2.0Gi (50%)" }],
    })
  })

  it("disables it with a reason when no running Pod uses it", () => {
    const view = show({ target: CLAIM, object: claim }, [])
    expect(view.action("claim-usage").disabled).toBe(
      "No running pod uses this claim",
    )
  })

  it("can be clicked by a user who only has pods/exec permission", () => {
    const view = show({ target: CLAIM, object: claim }, [pod("a")])
    const denied = (resources: string[]) =>
      withAccess(view.value().actions, (need) =>
        answerOf(
          {
            rules: [
              {
                verbs: ["get"],
                apiGroups: [""],
                resources,
                resourceNames: [],
              },
            ],
            incomplete: false,
          },
          questionOn(CLAIM, need),
        ) === "denied"
          ? "denied"
          : null,
      )[0].disabled
    expect(denied(["pods/exec"])).toBeNull()
    expect(denied(["persistentvolumeclaims"])).toBe("denied")
  })
})
