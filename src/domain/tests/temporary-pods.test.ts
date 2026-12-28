import { describe, expect, it } from "vitest"
import { parseManifest, toYaml } from "@/domain/manifest"
import {
  type NodeAccess,
  nodeShellName,
  nodeShellPod,
  nodeShellProblem,
} from "@/domain/node-shell"
import { podSecurityOf } from "@/domain/pod-security"
import {
  editRunPod,
  joinCommand,
  runPodFields,
  runPodProblem,
  runPodTemplate,
  splitCommand,
} from "@/domain/run-pod"
import {
  endsPod,
  stopsOnReadOnly,
  TEMPORARY_LABEL,
  TEMPORARY_POD_LIMIT_SECONDS,
  TEMPORARY_POD_SECONDS,
  TEMPORARY_PURPOSES,
} from "@/domain/temporary-pod"
import { trialPodOf } from "@/domain/trial-pod"
import temporaryPodRs from "../../../src-tauri/src/temporary_pod.rs?raw"

const parsed = (text: string) => parseManifest(text).value

it("purposes and delete-or-keep rules match Rust", () => {
  for (const purpose of TEMPORARY_PURPOSES)
    expect(temporaryPodRs).toContain(`=> "${purpose}"`)
  expect(temporaryPodRs).toContain("|| self == Self::NodeShell")
  expect(TEMPORARY_PURPOSES.filter(stopsOnReadOnly)).toEqual(["node-shell"])
  expect(temporaryPodRs).toContain("DEADLINE_LIMIT_SECONDS: u64 = 24 * 60 * 60")
  expect(TEMPORARY_POD_LIMIT_SECONDS).toBe(24 * 60 * 60)
  // When the connection drops, the Pod is not deleted, whatever its purpose.
  const ways = ["user", "exited", "failed"] as const
  expect(
    TEMPORARY_PURPOSES.map((purpose) => [
      purpose,
      ways.filter((by) => endsPod(purpose, by)),
    ]),
  ).toEqual([
    ["debug-copy", []],
    ["run", ["user"]],
    ["node-shell", ["user", "exited"]],
    ["trial", []],
  ])
})

describe("temporary Pod", () => {
  const template = runPodTemplate({
    name: "run-a",
    namespace: "shop",
    image: "busybox",
  })

  it("the template has the mark and deadline and opens stdin and TTY", () => {
    expect(runPodProblem(template)).toBeNull()
    expect(template).toMatchObject({
      metadata: { labels: { [TEMPORARY_LABEL]: "run" } },
      spec: {
        activeDeadlineSeconds: TEMPORARY_POD_SECONDS,
        restartPolicy: "Never",
        containers: [{ command: ["sh"], stdin: true, tty: true }],
      },
    })
  })

  it("writes field values into the YAML, keeping hand-written lines and comments", () => {
    const source = `${toYaml(template)}# hand-written line\n`
    const edited = editRunPod(source, {
      image: "alpine:3",
      command: ["sh", "-c", "echo hi"],
      serviceAccount: "worker",
      environment: [
        { kind: "ConfigMap", name: "settings" },
        { kind: "Secret", name: "token" },
      ],
    })
    if ("error" in edited) throw edited.error
    expect(edited.text).toContain("# hand-written line")
    expect(parsed(edited.text)).toMatchObject({
      spec: {
        serviceAccountName: "worker",
        containers: [
          {
            image: "alpine:3",
            // Write only name references, not values.
            envFrom: [
              { configMapRef: { name: "settings" } },
              { secretRef: { name: "token" } },
            ],
          },
        ],
      },
    })
    expect(runPodFields(parsed(edited.text))).toEqual({
      image: "alpine:3",
      command: ["sh", "-c", "echo hi"],
      serviceAccount: "worker",
      environment: [
        { kind: "ConfigMap", name: "settings" },
        { kind: "Secret", name: "token" },
      ],
    })
    // Remove emptied fields entirely.
    const cleared = editRunPod(edited.text, {
      command: [],
      serviceAccount: "",
      environment: [],
    })
    if ("error" in cleared) throw cleared.error
    const [container] = (
      parsed(cleared.text) as { spec: { containers: object[] } }
    ).spec.containers
    expect(container).not.toHaveProperty("command")
    expect(container).not.toHaveProperty("envFrom")
    expect(cleared.text).not.toContain("serviceAccountName")
  })

  it("envFrom forms the fields cannot show remain when other references change", () => {
    const source = toYaml({
      ...template,
      spec: {
        containers: [
          {
            name: "shell",
            envFrom: [
              { prefix: "A_", configMapRef: { name: "a", optional: true } },
              { secretRef: { name: "b" } },
            ],
          },
        ],
      },
    })
    const edited = editRunPod(source, {
      environment: [{ kind: "ConfigMap", name: "a" }],
    })
    if ("error" in edited) throw edited.error
    expect(parsed(edited.text)).toMatchObject({
      spec: {
        containers: [
          {
            envFrom: [
              { prefix: "A_", configMapRef: { name: "a", optional: true } },
            ],
          },
        ],
      },
    })
  })

  it("does not write into an unreadable body or one without containers, and returns the reason", () => {
    expect(editRunPod("a: [", { image: "x" })).toHaveProperty("error")
    expect(editRunPod("kind: Pod\n", { image: "x" })).toHaveProperty("error")
  })

  it("commands read quotes and turn into text that yields the same list", () => {
    expect(splitCommand(`sh -c "echo 'a b'"`)).toEqual([
      "sh",
      "-c",
      "echo 'a b'",
    ])
    expect(splitCommand("  sleep   60 ")).toEqual(["sleep", "60"])
    // An unclosed quote is also kept as text being typed.
    expect(splitCommand(`sh "a`)).toEqual(["sh", '"a'])
    for (const command of [
      ["sh"],
      ["sh", "-c", "echo hi"],
      ["a", ""],
      ["'x'"],
      ["sh", "-c", `echo 'x' "y"`],
      [`echo 'a b' "y"`, "z"],
      [`"'`],
      [`'"`],
      ["a\nb"],
      ["a\\ b", "\\"],
    ])
      expect(splitCommand(joinCommand(command))).toEqual(command)
  })

  it("returns a reason it cannot be created if mark, deadline or name is removed or rewritten", () => {
    const { metadata, spec } = template as {
      metadata: object
      spec: object
    }
    const withMetadata = (change: object) => ({
      ...template,
      metadata: { ...metadata, ...change },
    })
    const withDeadline = (activeDeadlineSeconds: unknown) => ({
      ...template,
      spec: { ...spec, activeDeadlineSeconds },
    })
    for (const [manifest, reason] of [
      [{ ...template, kind: "Deployment" }, /must be a Pod/],
      [withMetadata({ name: "" }), /metadata.name/],
      [withMetadata({ namespace: undefined }), /metadata.namespace/],
      [withMetadata({ labels: {} }), /Keep the label/],
      // Marking another purpose would make Read-only handling disagree with the UI.
      [
        withMetadata({ labels: { [TEMPORARY_LABEL]: "node-shell" } }),
        /Keep the label/,
      ],
      [withDeadline(undefined), /activeDeadlineSeconds/],
      [withDeadline(0), /activeDeadlineSeconds/],
      [withDeadline(TEMPORARY_POD_LIMIT_SECONDS + 1), /activeDeadlineSeconds/],
    ] as const)
      expect(runPodProblem(manifest)).toMatch(reason)
    expect(runPodProblem(withDeadline(TEMPORARY_POD_LIMIT_SECONDS))).toBeNull()
  })
})

describe("Pods for examining Nodes", () => {
  const podFor = (access: NodeAccess, minor = "37") =>
    nodeShellPod({
      node: "node-1",
      name: "node-1-shell-a",
      namespace: "ops",
      image: "busybox",
      access,
      version: { major: "1", minor, gitVersion: `v1.${minor}.0` },
    }) as {
      metadata: { labels: object }
      spec: Record<string, unknown> & {
        containers: { securityContext?: object; volumeMounts: object[] }[]
      }
    }

  it("places it on the Node with mark, deadline and /host, read-only by default", () => {
    const { metadata, spec } = podFor("read")
    expect(metadata.labels).toEqual({ [TEMPORARY_LABEL]: "node-shell" })
    expect(spec).toMatchObject({
      nodeName: "node-1",
      activeDeadlineSeconds: TEMPORARY_POD_SECONDS,
      automountServiceAccountToken: false,
      tolerations: [{ operator: "Exists" }],
      volumes: [{ name: "host", hostPath: { path: "/" } }],
    })
    expect(spec.containers[0].volumeMounts).toEqual([
      {
        name: "host",
        mountPath: "/host",
        readOnly: true,
        recursiveReadOnly: "IfPossible",
      },
    ])
    for (const key of ["hostPID", "hostNetwork", "hostIPC"])
      expect(spec).not.toHaveProperty(key)
    expect(spec.containers[0]).not.toHaveProperty("securityContext")
  })

  it("adds more sharing and privilege as it gets stronger, sending no unknown fields to old API servers", () => {
    expect(podFor("general").spec).toMatchObject({
      hostPID: true,
      hostNetwork: true,
      hostIPC: true,
      containers: [{ volumeMounts: [{ mountPath: "/host" }] }],
    })
    expect(podFor("general").spec.containers[0].volumeMounts[0]).toEqual({
      name: "host",
      mountPath: "/host",
    })
    expect(podFor("privileged").spec.containers[0].securityContext).toEqual({
      privileged: true,
    })
    expect(podFor("read", "29").spec.containers[0].volumeMounts[0]).toEqual({
      name: "host",
      mountPath: "/host",
      readOnly: true,
    })
    expect(podSecurityOf(podFor("general"))).not.toBeNull()
  })

  it("returns a reason for Windows Nodes, and makes the name a Pod name of at most 63 characters", () => {
    const node = (os: string) => ({
      metadata: { labels: { "kubernetes.io/os": os } },
    })
    expect(nodeShellProblem(node("windows"))).toMatch(/Windows/)
    expect(nodeShellProblem(node("linux"))).toBeNull()
    expect(nodeShellProblem({})).toBeNull()
    expect(nodeShellName("ip-10-0-0-1.ec2.internal", "abcde")).toBe(
      "ip-10-0-0-1-ec2-internal-shell-abcde",
    )
    expect(nodeShellName("n".repeat(200), "abcde")).toHaveLength(63)
  })
})

describe("Pods for trying a template", () => {
  const deployment = {
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "web", namespace: "shop", labels: { team: "a" } },
    spec: {
      template: {
        metadata: {
          labels: { app: "web", tier: "front" },
          annotations: { note: "x" },
        },
        spec: {
          nodeName: "node-1",
          serviceAccountName: "web",
          initContainers: [{ name: "migrate", image: "web" }],
          containers: [
            { name: "app", image: "web:2", readinessProbe: { tcpSocket: {} } },
          ],
          volumes: [
            { name: "data", persistentVolumeClaim: { claimName: "web-data" } },
            { name: "conf", configMap: { name: "web" } },
          ],
        },
      },
    },
  }

  it("removes all original labels, adds only deadline and mark, and keeps the rest", () => {
    const trial = trialPodOf(deployment, {
      name: "web-trial-a",
      namespace: "shop",
    })
    expect(trial?.manifest).toEqual({
      apiVersion: "v1",
      kind: "Pod",
      metadata: {
        name: "web-trial-a",
        namespace: "shop",
        labels: { [TEMPORARY_LABEL]: "trial" },
        annotations: { note: "x" },
      },
      spec: {
        serviceAccountName: "web",
        initContainers: [{ name: "migrate", image: "web" }],
        containers: [
          { name: "app", image: "web:2", readinessProbe: { tcpSocket: {} } },
        ],
        volumes: deployment.spec.template.spec.volumes,
        activeDeadlineSeconds: TEMPORARY_POD_SECONDS,
      },
    })
    expect(trial?.containers).toEqual(["app", "migrate"])
    const text = JSON.stringify(trial?.facts)
    expect(text).toContain("Labels: app, tier")
    expect(text).toContain("Node name node-1")
    // Things using the same underlying objects as the real one are reported separately.
    expect(
      trial?.facts.find(({ title }) => title.startsWith("Storage shared"))
        ?.items,
    ).toEqual([expect.stringContaining("web-data")])
  })

  it("does not create from a template without containers or an unreadable body", () => {
    const where = { name: "a", namespace: "shop" }
    expect(trialPodOf(null, where)).toBeNull()
    expect(trialPodOf({ spec: { template: { spec: {} } } }, where)).toBeNull()
  })
})
