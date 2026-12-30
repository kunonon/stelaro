import { expect, it } from "vitest"
import { DETAIL_TABS, detailTabsOf } from "@/adapter/in/components/detail-tabs"
import type { ResourceKind } from "@/domain/resource"

const kindOf = (group: string, kind: string): ResourceKind => ({
  label: kind,
  group,
  version: "v1",
  kind,
  plural: `${kind.toLowerCase()}s`,
  namespaced: true,
})
const template = { spec: { containers: [{ name: "app" }] } }
// A kind that has a template and a label selector
const workload = { selector: { matchLabels: { app: "web" } }, template }

// A table so that existing tabs are not reduced. It also fixes that Logs is decided by the shape of
// the object, not the kind name.
it.each([
  [
    "/Pod",
    template.spec,
    "overview events logs metrics terminal ports files related yaml",
  ],
  [
    "apps/Deployment",
    workload,
    "overview events logs metrics ports revisions related yaml",
  ],
  [
    "apps/StatefulSet",
    workload,
    "overview events logs metrics ports revisions related yaml",
  ],
  [
    "apps/DaemonSet",
    workload,
    "overview events logs metrics ports revisions related yaml",
  ],
  // Opening an old ReplicaSet still leads to logs
  ["apps/ReplicaSet", workload, "overview events logs metrics related yaml"],
  [
    "argoproj.io/Rollout",
    workload,
    "overview events logs metrics related yaml",
  ],
  ["batch/Job", workload, "overview events logs metrics related yaml"],
  // The selector has a different shape, so owned Pods cannot be selected
  [
    "/ReplicationController",
    { selector: { app: "web" }, template },
    "overview events related yaml",
  ],
  [
    "batch/CronJob",
    { jobTemplate: { spec: { template } } },
    "overview runs events related yaml",
  ],
  [
    "/Service",
    { selector: { app: "web" } },
    "overview events ports related yaml",
  ],
  ["/Node", {}, "overview pods events terminal yaml"],
  ["/Namespace", {}, "overview writes events yaml"],
  ["/ServiceAccount", {}, "overview permissions events related yaml"],
  ["/Secret", {}, "overview access events related yaml"],
  // Same name but a different group is a different kind
  ["example.com/Secret", {}, "overview events related yaml"],
])("tabs of %s", (name, spec, expected) => {
  const [group, kind] = name.split("/")
  expect(detailTabsOf(kindOf(group, kind), { kind, spec }).join(" ")).toBe(
    expected,
  )
})

it("until loaded, shows only the tabs decided without looking at the object", () => {
  expect(detailTabsOf(kindOf("", "Pod"), null)).toEqual([
    "overview",
    "events",
    "ports",
    "related",
    "yaml",
  ])
  expect(detailTabsOf(kindOf("apps", "Deployment"), null)).toEqual([
    "overview",
    "events",
    "ports",
    "revisions",
    "related",
    "yaml",
  ])
})

it("fixes the tab order", () => {
  expect(DETAIL_TABS.map(({ label }) => label)).toEqual([
    "Overview",
    "Runs",
    "Pods",
    "Permissions",
    "Access",
    "Recent writes",
    "Events",
    "Logs",
    "App metrics",
    "Terminal",
    "Ports",
    "Files",
    "Revisions",
    "Related",
    "YAML",
  ])
})
