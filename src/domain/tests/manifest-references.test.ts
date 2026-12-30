import { expect, it } from "vitest"
import { locateFindings, parseManifest } from "@/domain/manifest"
import {
  referenceFindings,
  writtenReferences,
} from "@/domain/manifest-references"
import { type Check, referenceKey } from "@/domain/references"

const POD_SPEC = [
  "serviceAccountName: robot",
  "imagePullSecrets:",
  "  - name: registry",
  "containers:",
  "  - name: app",
  "    env:",
  "      - name: PLAIN",
  "        value: app",
  "      - name: LEVEL",
  "        valueFrom:",
  "          configMapKeyRef:",
  "            name: app",
  "            key: level",
  "      - name: MAYBE",
  "        valueFrom:",
  "          secretKeyRef:",
  "            name: maybe",
  "            key: token",
  "            optional: true",
  "volumes:",
  "  - name: certs",
  "    secret:",
  "      secretName: certs",
  "      items:",
  "        - key: tls.crt",
  "          path: tls.crt",
  "  - name: data",
  "    persistentVolumeClaim:",
  "      claimName: data",
]
const manifest = (kind: string, path: string[]) =>
  [
    `apiVersion: ${kind === "Pod" ? "v1" : kind === "CronJob" ? "batch/v1" : "apps/v1"}`,
    `kind: ${kind}`,
    "metadata:",
    "  name: web",
    ...path.map((key, depth) => `${"  ".repeat(depth)}${key}:`),
    ...POD_SPEC.map((line) => `${"  ".repeat(path.length)}${line}`),
  ].join("\n")

const missing: Check = { state: "missing" }
const lines = (
  text: string,
  checks: Record<string, Check & { detail?: string }>,
) => {
  const { value } = parseManifest(text)
  return locateFindings(
    text,
    referenceFindings(value, "shop", checks, (reason) => reason),
  ).map(
    ({ severity, message, startLine }) =>
      [severity, message, text.split("\n")[startLine - 1].trim()] as const,
  )
}

it.each([
  ["Pod", ["spec"]],
  ["Deployment", ["spec", "template", "spec"]],
  ["CronJob", ["spec", "jobTemplate", "spec", "template", "spec"]],
])(
  "reports missing references of %s on the line where the name is written",
  (kind, path) => {
    const text = manifest(kind, path)
    expect(
      writtenReferences(parseManifest(text).value).map(referenceKey).sort(),
    ).toEqual([
      "ConfigMap/app",
      "PersistentVolumeClaim/data",
      "Secret/certs",
      "Secret/registry",
      "ServiceAccount/robot",
    ])
    expect(
      lines(text, {
        "ConfigMap/app": { state: "found", object: { data: { color: "red" } } },
        "PersistentVolumeClaim/data": missing,
        "Secret/certs": { state: "found", object: { data: {} } },
        "Secret/registry": missing,
        "Secret/maybe": missing,
        "ServiceAccount/robot": missing,
      }),
    ).toEqual([
      [
        "warning",
        'Key "level" was not found in ConfigMap "app" in namespace shop.',
        "key: level",
      ],
      [
        "warning",
        'Key "tls.crt" was not found in Secret "certs" in namespace shop.',
        "- key: tls.crt",
      ],
      [
        "warning",
        'PersistentVolumeClaim "data" was not found in namespace shop.',
        "claimName: data",
      ],
      [
        "warning",
        'ServiceAccount "robot" was not found in namespace shop.',
        "serviceAccountName: robot",
      ],
      [
        "warning",
        'Secret "registry" was not found in namespace shop.',
        "- name: registry",
      ],
    ])
  },
)

it("reports unverifiable references as one notice per kind, and writes nothing about those not checked yet", () => {
  const forbidden = {
    state: "unknown" as const,
    reason: "forbidden",
    detail: "you may not read secrets",
  }
  expect(
    lines(manifest("Pod", ["spec"]), {
      "Secret/certs": forbidden,
      "Secret/registry": forbidden,
    }),
  ).toEqual([
    [
      "info",
      "Could not check 2 Secrets in namespace shop: you may not read secrets",
      "secretName: certs",
    ],
  ])
})

it("does not check an unwritten ServiceAccount or a body without a Pod definition", () => {
  expect(
    writtenReferences({
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: "a" },
      spec: {
        containers: [{ name: "app" }],
        volumes: [{ name: "scratch", ephemeral: {} }],
      },
    }),
  ).toEqual([])
  expect(writtenReferences({ kind: "ConfigMap", data: { a: "b" } })).toEqual([])
  expect(writtenReferences(null)).toEqual([])
})
