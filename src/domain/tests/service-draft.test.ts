import { expect, it } from "vitest"
import { serviceBlocker, startService } from "@/domain/service-draft"
import type { PodGroup } from "@/domain/service-workloads"

const workload = (
  kind: string,
  {
    name = "web",
    ports = [] as object[],
    spec = {},
    metadata = {},
  }: { name?: string; ports?: object[]; spec?: object; metadata?: object } = {},
) => ({
  apiVersion: "apps/v1",
  kind,
  metadata: { name, namespace: "shop", uid: "own", ...metadata },
  spec: {
    selector: { matchLabels: { app: "web" } },
    template: { spec: { containers: [{ name: "app", ports }] } },
    ...spec,
  },
})
const group = (key: string, kind: string, name: string): PodGroup => ({
  key,
  target: { group: "apps", kind, namespace: "shop", name },
  pods: [],
})
const alone = {
  groups: [group("own", "Deployment", "web")],
  self: "own",
  truncated: false,
}

it("fills the selector and declared TCP ports, naming them when there are two or more", () => {
  const one = startService(
    workload("Deployment", { ports: [{ containerPort: 8080 }] }),
    alone,
    false,
  )
  expect(one).toEqual({
    manifest: {
      apiVersion: "v1",
      kind: "Service",
      metadata: { name: "web", namespace: "shop" },
      spec: {
        selector: { app: "web" },
        ports: [{ port: 8080, targetPort: 8080 }],
      },
    },
    removed: [],
    notes: [],
  })

  const many = startService(
    workload("Deployment", {
      ports: [
        { name: "http", containerPort: 8080 },
        { containerPort: 9090, protocol: "TCP" },
        { containerPort: 8080 },
        { name: "dns", containerPort: 53, protocol: "UDP" },
      ],
    }),
    alone,
    true,
  )
  expect(many.manifest).toMatchObject({
    spec: {
      ports: [
        { name: "http", port: 8080, targetPort: 8080 },
        { name: "tcp-9090", port: 9090, targetPort: 9090 },
      ],
    },
  })
  expect(many.notes).toEqual([
    "Not added because they are not TCP: 53/UDP.",
    "Your unsaved edits are not included.",
  ])
})

it("does not use names that clash with another container's port, which a Service would reject", () => {
  const { manifest } = startService(
    workload("Deployment", {
      ports: [
        { name: "http", containerPort: 8080 },
        { name: "http", containerPort: 9090 },
        { name: "admin", containerPort: 9000 },
      ],
    }),
    alone,
    false,
  )
  expect(manifest).toMatchObject({
    spec: {
      ports: [{ name: "tcp-8080" }, { name: "tcp-9090" }, { name: "admin" }],
    },
  })
})

it("with no port declaration, leaves it unfilled with a note; unusable names are left empty", () => {
  const { manifest, notes } = startService(
    workload("Deployment", { name: "1.web" }),
    alone,
    false,
  )
  expect(manifest).toMatchObject({
    metadata: { name: "" },
    spec: { ports: [] },
  })
  expect(notes).toEqual([
    '"1.web" cannot be used as the name of a Service. Write another name.',
    "The pod template declares no TCP ports. Add the ports that the containers listen on to spec.ports.",
  ])
})

it("for StatefulSet, avoids the serviceName Service's name and says it is not a replacement", () => {
  const { manifest, notes } = startService(
    workload("StatefulSet", {
      ports: [{ containerPort: 80 }],
      spec: { serviceName: "web" },
    }),
    alone,
    false,
  )
  expect(manifest).toMatchObject({ metadata: { name: "web-client" } })
  expect(notes).toEqual([
    'This StatefulSet uses the Service "web" (spec.serviceName) for the DNS names of its pods. This new Service does not replace it.',
  ])
})

it("warns when other workloads' Pods also match; says so if unreadable or not fully read", () => {
  const notes = (matches: Parameters<typeof startService>[1]) =>
    startService(
      workload("Deployment", { ports: [{ containerPort: 80 }] }),
      matches,
      false,
    ).notes
  expect(
    notes({ ...alone, groups: [...alone.groups, group("x", "Job", "seed")] }),
  ).toEqual([
    "This selector also matches pods that are not part of this workload: Job seed. The Service will send traffic to them too.",
  ])
  expect(notes({ ...alone, truncated: true })).toEqual([
    "Not all matching pods were read, so pods of other workloads may match too.",
  ])
  expect(notes({ error: "pods is forbidden" })).toEqual([
    "Could not check whether pods of other workloads match this selector: pods is forbidden",
  ])
})

it("cannot create from owned ReplicaSets or workloads using matchExpressions", () => {
  const owned = {
    ownerReferences: [
      {
        apiVersion: "apps/v1",
        kind: "Deployment",
        name: "web",
        uid: "d",
        controller: true,
      },
    ],
  }
  expect(serviceBlocker(workload("ReplicaSet", { metadata: owned }))).toContain(
    "Deployment web manages this replicaset",
  )
  expect(serviceBlocker(workload("ReplicaSet"))).toBeNull()
  // An owned Deployment (made by an operator) can be exposed since it does not select by
  // per-revision labels.
  expect(serviceBlocker(workload("Deployment", { metadata: owned }))).toBeNull()
  expect(
    serviceBlocker(
      workload("Deployment", {
        spec: {
          selector: {
            matchLabels: { app: "web" },
            matchExpressions: [{ key: "tier", operator: "Exists" }],
          },
        },
      }),
    ),
  ).toContain("matchExpressions")
  expect(
    serviceBlocker(workload("Deployment", { spec: { selector: {} } })),
  ).toContain("no labels")
})
