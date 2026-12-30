import { expect, it } from "vitest"
import {
  NAMESPACE_KIND,
  POD_KIND,
  type ResourceKind,
  type ResourceRow,
} from "@/domain/resource"
import { needsAttention, rowStatus, rowTone } from "@/domain/row-tone"

const COLUMNS = ["Namespace", "Name", "Ready", "Status"]

const rowOf = (status: string, ready = "0/1"): ResourceRow => ({
  key: status,
  name: "web",
  namespace: "shop",
  cells: ["shop", "web", ready, status],
})

const row = (...cells: string[]): ResourceRow => ({
  key: cells.join("|"),
  name: "web",
  namespace: null,
  cells,
})

const kind = (group: string, plural: string): ResourceKind => ({
  group,
  version: "v1",
  plural,
  kind: plural,
  label: plural,
  namespaced: true,
})

const tone = (target: ResourceKind, columns: string[], ...cells: string[]) =>
  rowTone(target, columns, row(...cells))

it("rowTone makes successfully finished Pods muted and failing Pods danger", () => {
  for (const status of ["Completed", "Succeeded"]) {
    expect(rowTone(POD_KIND, COLUMNS, rowOf(status)), status).toBe("muted")
  }
  for (const status of [
    "Error",
    "CrashLoopBackOff",
    "ImagePullBackOff",
    "ErrImagePull",
    "OOMKilled",
    "Evicted",
    "Init:Error",
    "Init:CrashLoopBackOff",
    "CreateContainerConfigError",
    "ExitCode:137",
    "Unknown",
    "Failed",
    "Invalid",
    "Signal:9",
    "DeadlineExceeded",
    "ContainerCannotRun",
    "OutOfcpu",
    "OutOfmemory",
    "OutOfpods",
    "NodeAffinity",
  ]) {
    expect(rowTone(POD_KIND, COLUMNS, rowOf(status)), status).toBe("danger")
  }
})

it("rowTone splits intermediate states by severity (waiting, starting, terminating)", () => {
  for (const status of ["Pending", "ContainerCreating", "SchedulingGated"]) {
    expect(rowTone(POD_KIND, COLUMNS, rowOf(status)), status).toBe("pending")
  }
  for (const status of ["Init:0/1", "Init:1/2", "PodInitializing"]) {
    expect(rowTone(POD_KIND, COLUMNS, rowOf(status)), status).toBe("starting")
  }
  // Running, but some container is not ready.
  expect(rowTone(POD_KIND, COLUMNS, rowOf("Running", "1/2"))).toBe("starting")
  expect(rowTone(POD_KIND, COLUMNS, rowOf("Terminating"))).toBe("terminating")
})

it("rowTone does not color running and ready Pods or unknown values", () => {
  expect(rowTone(POD_KIND, COLUMNS, rowOf("Running", "1/1"))).toBeNull()
  expect(rowTone(POD_KIND, COLUMNS, rowOf("Running", "0/0"))).toBeNull()
  // In a table without a Ready column, readiness of Running cannot be checked, so no color.
  expect(
    rowTone(POD_KIND, ["Namespace", "Name", "Status"], {
      ...rowOf("Running"),
      cells: ["shop", "web", "Running"],
    }),
  ).toBeNull()
  expect(rowTone(POD_KIND, COLUMNS, rowOf(""))).toBeNull()
  // An Init: value that is not init container progress is not colored unless it is a failure.
  expect(rowTone(POD_KIND, COLUMNS, rowOf("Init:Unrecognized"))).toBeNull()
})

it("rowStatus returns the value for kinds judged by Status, and null in a table without a Status column", () => {
  expect(rowStatus(POD_KIND, COLUMNS, rowOf("Running"))).toBe("Running")
  expect(rowStatus(NAMESPACE_KIND, COLUMNS, rowOf("Running"))).toBe("Running")
  expect(
    rowStatus(POD_KIND, ["Namespace", "Name"], rowOf("Running")),
  ).toBeNull()
})

it("rowTone does not color a Pod table without Status, or apply Pod failure words to other kinds", () => {
  expect(rowTone(NAMESPACE_KIND, COLUMNS, rowOf("Error"))).toBeNull()
  expect(rowTone(POD_KIND, ["Namespace", "Name"], rowOf("Error"))).toBeNull()
  expect(rowTone({ ...POD_KIND }, COLUMNS, rowOf("Error"))).toBe("danger")
})

it("a Deployment with READY or UP-TO-DATE below desired is starting, not red", () => {
  const deploy = kind("apps", "deployments")
  const columns = ["Name", "Ready", "Up-to-date", "Available"]
  expect(tone(deploy, columns, "web", "2/3", "3", "2")).toBe("starting")
  expect(tone(deploy, columns, "web", "3/3", "1", "3")).toBe("starting")
  expect(tone(deploy, columns, "web", "0/3", "3", "0")).toBe("starting")
  expect(tone(deploy, columns, "web", "3/3", "3", "3")).toBeNull()
  expect(tone(deploy, columns, "web", "0/0", "0", "0")).toBeNull()
  // Even if a new Pod fails to start during an update with 1 replica, the list values are the same
  // as a healthy row (an accepted limit).
  expect(tone(deploy, columns, "web", "1/1", "1", "1")).toBeNull()
  // For kinds judged by counts, flash only when the color changes.
  expect(rowStatus(deploy, columns, row("web", "2/3", "3", "2"))).toBe("")
  expect(rowStatus(deploy, ["Name"], row("web"))).toBeNull()
})

it("StatefulSet compares READY; DaemonSet, ReplicaSet and ReplicationController compare DESIRED and READY", () => {
  const sts = kind("apps", "statefulsets")
  expect(tone(sts, ["Name", "Ready"], "db", "1/3")).toBe("starting")
  expect(tone(sts, ["Name", "Ready"], "db", "0/0")).toBeNull()
  const columns = ["Name", "Desired", "Current", "Ready", "Up-to-date"]
  for (const target of [
    kind("apps", "daemonsets"),
    kind("apps", "replicasets"),
    kind("", "replicationcontrollers"),
  ]) {
    expect(tone(target, columns, "a", "3", "3", "2", "3")).toBe("starting")
    expect(tone(target, columns, "a", "3", "3", "3", "1")).toBeNull()
    expect(tone(target, columns, "a", "0", "0", "0", "0")).toBeNull()
  }
})

it("Node turns red only for NotReady, without color for SchedulingDisabled or Unknown", () => {
  const nodes = kind("", "nodes")
  const columns = ["Name", "Status"]
  expect(tone(nodes, columns, "a", "NotReady")).toBe("danger")
  expect(tone(nodes, columns, "a", "NotReady,SchedulingDisabled")).toBe(
    "danger",
  )
  expect(tone(nodes, columns, "a", "Ready,SchedulingDisabled")).toBeNull()
  expect(tone(nodes, columns, "a", "Ready")).toBeNull()
  expect(tone(nodes, columns, "a", "Unknown")).toBeNull()
})

it("PVC, PV, Namespace and Job are colored by Status value", () => {
  const columns = ["Name", "Status"]
  const pvc = kind("", "persistentvolumeclaims")
  expect(tone(pvc, columns, "a", "Pending")).toBe("pending")
  expect(tone(pvc, columns, "a", "Lost")).toBe("danger")
  expect(tone(pvc, columns, "a", "Terminating")).toBe("terminating")
  expect(tone(pvc, columns, "a", "Bound")).toBeNull()
  const pv = kind("", "persistentvolumes")
  expect(tone(pv, columns, "a", "Pending")).toBe("pending")
  expect(tone(pv, columns, "a", "Failed")).toBe("danger")
  expect(tone(pv, columns, "a", "Released")).toBeNull()
  expect(tone(NAMESPACE_KIND, columns, "a", "Terminating")).toBe("terminating")
  expect(tone(NAMESPACE_KIND, columns, "a", "Active")).toBeNull()
  const job = kind("batch", "jobs")
  expect(tone(job, columns, "a", "Failed")).toBe("danger")
  expect(tone(job, columns, "a", "FailureTarget")).toBe("danger")
  expect(tone(job, columns, "a", "Complete")).toBe("muted")
  expect(tone(job, columns, "a", "Running")).toBeNull()
  expect(tone(job, columns, "a", "Suspended")).toBeNull()
  // Jobs on Kubernetes 1.29 and earlier have no Status column.
  expect(tone(job, ["Name", "Completions"], "a", "0/1")).toBeNull()
  // Not applied to CRDs of another group with the same plural.
  expect(tone(kind("example.com", "jobs"), columns, "a", "Failed")).toBeNull()
})

it("other kinds are starting only when Ready is False, and return a value that can flash changed rows", () => {
  const cert = kind("cert-manager.io", "certificates")
  const columns = ["Name", "READY"]
  expect(tone(cert, columns, "a", "False")).toBe("starting")
  expect(tone(cert, columns, "a", "false")).toBe("starting")
  for (const value of ["True", "Unknown", "", "2/3"])
    expect(tone(cert, columns, "a", value), value).toBeNull()
  expect(rowStatus(cert, columns, row("a", "Unknown"))).toBe("Unknown")
  expect(rowStatus(cert, columns, row("a", "False"))).toBe("False")
  expect(rowStatus(cert, columns, row("a", "2/3"))).toBe("")
  expect(rowStatus(cert, ["Name"], row("a"))).toBeNull()
})

it("needsAttention counts only failed, waiting, and not-all-Ready Running Pods", () => {
  const attention = (status: string, ready = "0/1") =>
    needsAttention(POD_KIND, COLUMNS, rowOf(status, ready))
  for (const [status, ready] of [
    ["CrashLoopBackOff"],
    ["Error"],
    ["Pending"],
    ["ContainerCreating"],
    ["Running", "1/2"],
  ])
    expect(attention(status, ready), status).toBe(true)
  for (const [status, ready] of [
    ["Running", "1/1"],
    ["Init:1/2"],
    ["PodInitializing"],
    ["Terminating"],
    ["Completed"],
  ])
    expect(attention(status, ready), status).toBe(false)
  // Kinds other than Pod are not counted.
  expect(needsAttention(NAMESPACE_KIND, COLUMNS, rowOf("Error"))).toBe(false)
})
