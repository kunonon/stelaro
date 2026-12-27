import { describe, expect, it } from "vitest"
import type { RunOutcome } from "@/domain/container-run"
import { claimMounts, podDiskLines, readMountUsage } from "@/domain/disk-usage"

const finished = (stdout: string): RunOutcome => ({
  kind: "finished",
  readAt: 1,
  exitCode: 0,
  stdout,
  stderr: "",
  truncated: false,
})

const BUSYBOX = `@ 0 -k
Filesystem           1024-blocks    Used Available Capacity Mounted on
/dev/vda1            263112772 1048576 262064196   1% /data
= 0
@ 0 -i
Filesystem              Inodes      Used Available Use% Mounted on
/dev/vda1             16777216    167773  16609443   1% /data
= 0
@ 1 -k
df: /gone: can't find mount point
= 1
@ 1 -i
df: /gone: can't find mount point
= 1
`

describe("usage of mount points", () => {
  it("reads busybox df output without discarding the rest because of one failure", () => {
    const outcome = finished(BUSYBOX)
    expect(readMountUsage(outcome, 0)).toEqual({
      used: "1.0Gi of 250.9Gi (1%)",
      inodes: "1% of 16,777,216",
      error: "",
    })
    expect(readMountUsage(outcome, 1).error).toBe(
      "df: /gone: can't find mount point",
    )
  })

  it("reads coreutils df output with mount points containing spaces and filesystems that do not count inodes", () => {
    const outcome = finished(`@ 0 -k
Filesystem     1024-blocks  Used Available Capacity Mounted on
//nas/my share     2097152 1048576   1048576      50% /my data
= 0
@ 0 -i
Filesystem     Inodes IUsed IFree IUse% Mounted on
//nas/my share      0     0     0     - /my data
= 0
`)
    expect(readMountUsage(outcome, 0)).toEqual({
      used: "1.0Gi of 2.0Gi (50%)",
      inodes: "Not reported",
      error: "",
    })
  })

  it("keeps what was read on a timeout, and gives the reason on mount points that did not respond", () => {
    const outcome: RunOutcome = {
      kind: "stopped",
      reason: "timedOut",
      stopped: false,
      stdout: `${BUSYBOX.slice(0, BUSYBOX.indexOf("@ 1 -k"))}@ 1 -k\n`,
      stderr: "",
      truncated: false,
    }
    expect(readMountUsage(outcome, 0).used).toBe("1.0Gi of 250.9Gi (1%)")
    expect(readMountUsage(outcome, 1).error).toBe(
      "It did not finish within the time limit. The command may still be running in the container.",
    )
  })

  it("distinguishes a missing df from a filesystem failure", () => {
    const outcome = finished(
      "@ 0 -k\nsh: df: not found\n= 127\n@ 0 -i\nsh: df: not found\n= 127\n",
    )
    expect(readMountUsage(outcome, 0).error).toBe("This container has no df.")
  })
})

const POD = {
  spec: {
    initContainers: [
      { name: "init", volumeMounts: [{ name: "v", mountPath: "/i" }] },
    ],
    containers: [
      {
        name: "app",
        volumeMounts: [{ name: "v", mountPath: "/data" }],
        volumeDevices: [{ name: "raw", devicePath: "/dev/xvda" }],
        resources: { limits: { "ephemeral-storage": "1Gi" } },
      },
      { name: "side", volumeMounts: [{ name: "v", mountPath: "/copy" }] },
    ],
    volumes: [
      { name: "cache", emptyDir: { sizeLimit: "100Mi" } },
      { name: "shm", emptyDir: { medium: "Memory" } },
      { name: "conf", configMap: { name: "c" } },
    ],
  },
  status: {
    containerStatuses: [
      { name: "app", state: { running: {} } },
      { name: "side", state: { waiting: {} } },
    ],
    initContainerStatuses: [{ name: "init", state: { terminated: {} } }],
  },
}

it("selects only the mount points of running containers, with an empty path for block volumes", () => {
  expect(
    claimMounts(POD, [
      { volume: "v", claim: "data" },
      { volume: "raw", claim: "disk" },
    ]),
  ).toEqual([
    { claim: "data", container: "app", path: "/data" },
    { claim: "disk", container: "app", path: "" },
  ])
})

it("splits the amounts from the kubelet into writable layer, logs and emptyDir, next to the specified values", () => {
  const usage = {
    containers: [
      { name: "app", rootfs: { usedBytes: 1048576 }, logs: { usedBytes: 0 } },
    ],
    volume: [
      { name: "cache", usedBytes: 52428800 },
      { name: "conf", usedBytes: 4096 },
    ],
    "ephemeral-storage": { usedBytes: 53477376 },
  }
  expect(podDiskLines(usage, POD)).toEqual({
    containers: [
      { name: "app", writable: "1Mi", logs: "0Mi", request: "—", limit: "1Gi" },
    ],
    emptyDirs: [
      { name: "cache", used: "50Mi", limit: "100Mi" },
      { name: "shm (in memory)", used: "Not reported", limit: "—" },
    ],
    total: "51Mi",
  })
  expect(podDiskLines(null, POD)).toBeNull()
})
