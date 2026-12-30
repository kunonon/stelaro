import { expect, it } from "vitest"
import { environmentOf, resolvedEnvironmentOf } from "@/domain/environment"
import type { Check } from "@/domain/references"

const found = (data: object): Check => ({ state: "found", object: { data } })
const map = (name: string, prefix?: string, optional?: boolean) => ({
  prefix,
  configMapRef: { name, optional },
})
const secret = (name: string, prefix?: string) => ({
  prefix,
  secretRef: { name },
})
const from = (
  name: string,
  ref: "configMapKeyRef" | "secretKeyRef",
  source: string,
  key: string,
  optional?: boolean,
) => ({ name, valueFrom: { [ref]: { name: source, key, optional } } })

function rows(
  container: object,
  checks: Record<string, Check> = {},
): (string | null)[][] {
  const [result] = environmentOf(
    {
      apiVersion: "v1",
      kind: "Pod",
      spec: { containers: [{ name: "app", ...container }] },
    },
    ({ kind, name }) => checks[`${kind}/${name}`] ?? { state: "unchecked" },
  )
  return (result?.rows ?? []).map(
    ({ name, value, hidden, source, status, notes }) => [
      name,
      hidden ? "<hidden>" : value,
      source,
      status,
      ...notes,
    ],
  )
}

it("lets a later envFrom beat an earlier one, env beat envFrom and a later env beat an earlier one, and writes what was overridden", () => {
  expect(
    rows(
      {
        envFrom: [map("a"), map("b"), map("c", "C_")],
        env: [
          { name: "COLOR", value: "green" },
          { name: "SIZE", value: "1" },
          { name: "SIZE", value: "2" },
        ],
      },
      {
        "ConfigMap/a": found({ COLOR: "red", LEVEL: "a" }),
        "ConfigMap/b": found({ COLOR: "blue" }),
        "ConfigMap/c": found({ COLOR: "gray" }),
      },
    ),
  ).toEqual([
    [
      "COLOR",
      "green",
      "Set in the manifest",
      "",
      "Overrides ConfigMap/b, ConfigMap/a",
    ],
    ["LEVEL", "a", "ConfigMap/a", "Found"],
    ["C_COLOR", "gray", "ConfigMap/c", "Found"],
    ["SIZE", "2", "Set in the manifest", "", "Overrides Set in the manifest"],
  ])
})

it("puts an unread envFrom on one row and notes on earlier variables that they may be overridden", () => {
  expect(
    rows(
      {
        envFrom: [map("a"), secret("db", "DB_"), map("later")],
        env: [{ name: "DB_HOST", value: "x" }],
      },
      {
        "ConfigMap/a": found({ DB_USER: "u", LEVEL: "a", DB_HOST: "h" }),
        "ConfigMap/later": found({ DB_NAME: "n" }),
      },
    ),
  ).toEqual([
    ["All keys of Secret/db", null, "Secret/db", "Not checked"],
    [
      "DB_USER",
      "u",
      "ConfigMap/a",
      "Found",
      "May be overridden by Secret/db (not checked)",
    ],
    ["LEVEL", "a", "ConfigMap/a", "Found"],
    // env always wins over envFrom.
    ["DB_HOST", "x", "Set in the manifest", "", "Overrides ConfigMap/a"],
    ["DB_NAME", "n", "ConfigMap/later", "Found"],
  ])
})

it("writes missing keys and sources separately from optional ones", () => {
  const checks: Record<string, Check> = {
    "ConfigMap/a": found({ LEVEL: "a" }),
    "ConfigMap/gone": { state: "missing" },
    "Secret/db": { state: "unknown", reason: "forbidden" },
  }
  expect(
    rows(
      {
        envFrom: [map("a"), map("gone", undefined, true)],
        env: [
          from("X", "configMapKeyRef", "a", "x"),
          from("Y", "configMapKeyRef", "a", "y", true),
          from("LEVEL", "configMapKeyRef", "gone", "level", true),
          from("PASS", "secretKeyRef", "db", "password"),
        ],
      },
      checks,
    ),
  ).toEqual([
    [
      "All keys of ConfigMap/gone",
      null,
      "ConfigMap/gone",
      "Missing (optional)",
    ],
    // If an optional source is missing, the env row is skipped and the envFrom value remains.
    [
      "LEVEL",
      "a",
      "ConfigMap/a",
      "Found",
      "Not overridden: ConfigMap/gone, key level is missing (optional)",
    ],
    ["X", null, "ConfigMap/a, key x", "Key missing: x"],
    ["Y", null, "ConfigMap/a, key y", "Not set. Key missing: y (optional)"],
    ["PASS", null, "Secret/db, key password", "Cannot determine: forbidden"],
  ])
  const problems = environmentOf(
    {
      apiVersion: "v1",
      kind: "Pod",
      spec: {
        containers: [
          {
            name: "app",
            env: [
              from("X", "configMapKeyRef", "a", "x"),
              from("Y", "configMapKeyRef", "a", "y", true),
            ],
          },
        ],
      },
    },
    () => found({}),
  )[0].rows.map(({ problem }) => problem)
  expect(problems).toEqual([true, false])
})

it("does not claim a variable is unset when an unknown envFrom may provide it, even if the optional source is missing", () => {
  const missing: Check = { state: "missing" }
  const status = (prefix: string, state: Check = { state: "unchecked" }) =>
    rows(
      {
        envFrom: [secret("s", prefix)],
        env: [from("FOO", "configMapKeyRef", "m", "k", true)],
      },
      { "ConfigMap/m": missing, "Secret/s": state },
    ).find(([name]) => name === "FOO")?.[3]
  expect(status("")).toBe(
    "Missing (optional). May be set by Secret/s (not checked)",
  )
  expect(status("FO", { state: "unknown", reason: "forbidden" })).toBe(
    "Missing (optional). May be set by Secret/s (forbidden)",
  )
  expect(status("DB_")).toBe("Not set. Missing (optional)")
  expect(status("", found({ BAR: "x" }))).toBe("Not set. Missing (optional)")
})

it("writes sources not yet read and sources being read separately from sources that cannot be decided", () => {
  const status = (check: Check) =>
    rows(
      { env: [from("X", "configMapKeyRef", "a", "x")] },
      { "ConfigMap/a": check },
    )[0][3]
  expect(status({ state: "unchecked" })).toBe("Not checked")
  expect(status({ state: "checking" })).toBe("Checking…")
  expect(status({ state: "unknown", reason: "forbidden" })).toBe(
    "Cannot determine: forbidden",
  )
})

it("does not put Secret values in the result even when they are passed in", () => {
  const result = environmentOf(
    {
      apiVersion: "v1",
      kind: "Pod",
      spec: {
        containers: [
          {
            name: "app",
            envFrom: [secret("db")],
            env: [from("PASS", "secretKeyRef", "db", "password")],
          },
        ],
      },
    },
    () => found({ password: "s3cr3t" }),
  )
  expect(result[0].rows.map(({ name, hidden }) => [name, hidden])).toEqual([
    ["password", true],
    ["PASS", true],
  ])
  expect(JSON.stringify(result)).not.toContain("s3cr3t")
})

it("does not compute values taken from Pod fields or references to be expanded", () => {
  expect(
    rows({
      env: [
        { name: "IP", valueFrom: { fieldRef: { fieldPath: "status.podIP" } } },
        {
          name: "CPU",
          valueFrom: {
            resourceFieldRef: { resource: "limits.cpu", containerName: "db" },
          },
        },
        {
          name: "TOKEN",
          valueFrom: {
            fileKeyRef: { volumeName: "run", path: "a.env", key: "T" },
          },
        },
        { name: "URL", value: "http://$(IP)/" },
        { name: "RAW", value: "$$(IP)" },
        { name: "EMPTY" },
      ],
    }),
  ).toEqual([
    ["IP", null, "Field status.podIP", ""],
    ["CPU", null, "Resource limits.cpu of container db", ""],
    [
      "TOKEN",
      null,
      "File a.env in volume run, key T",
      "Cannot determine: the file is written in the Pod",
    ],
    [
      "URL",
      "http://$(IP)/",
      "Set in the manifest",
      "",
      "$(…) is shown without expanding it",
    ],
    ["RAW", "$$(IP)", "Set in the manifest", ""],
    ["EMPTY", "", "Set in the manifest", ""],
  ])
})

it("omits containers without environment variables and kinds without a Pod definition", () => {
  expect(rows({})).toEqual([])
  expect(environmentOf({ kind: "Service" }, () => found({}))).toEqual([])
})

function values(
  container: object,
  checks: Record<string, Check> = {},
  secrets: Record<string, string> = {},
) {
  const [result] = resolvedEnvironmentOf(
    { apiVersion: "v1", kind: "Pod", spec: { containers: [container] } },
    ({ kind, name }) => checks[`${kind}/${name}`] ?? { state: "unchecked" },
    (name, key) => secrets[`${name}/${key}`],
  )
  return Object.fromEntries(
    result.rows.map(({ name, resolved }) => [
      name,
      resolved.value ?? { reason: resolved.reason },
    ]),
  )
}

it("expands $(NAME) with the value decided before that row, not with a later override", () => {
  expect(
    values(
      {
        envFrom: [map("base")],
        env: [
          { name: "URL", value: "http://$(HOST)/$$(HOST)" },
          { name: "HOST", value: "b" },
          { name: "PATH", value: "$(PATH):/x" },
          { name: "OPEN", value: "$(HOST" },
        ],
      },
      { "ConfigMap/base": found({ HOST: "a", PATH: "/bin", RAW: "$(HOST)" }) },
    ),
  ).toEqual({
    URL: "http://a/$(HOST)",
    HOST: "b",
    PATH: "/bin:/x",
    OPEN: "$(HOST",
    // ConfigMap values are not expanded.
    RAW: "$(HOST)",
  })
})

it("leaves a value containing an unknown variable undecided, with the reason", () => {
  expect(
    values({
      env: [
        { name: "IP", valueFrom: { fieldRef: { fieldPath: "status.podIP" } } },
        { name: "A", value: "http://$(IP)" },
        { name: "B", value: "$(REDIS_SERVICE_HOST):6379" },
        from("C", "configMapKeyRef", "gone", "key"),
        { name: "D", value: "$(C)" },
      ],
    }),
  ).toEqual({
    IP: { reason: "Comes from Field status.podIP, which only the pod has" },
    A: {
      reason: "$(IP): Comes from Field status.podIP, which only the pod has",
    },
    B: {
      reason:
        "$(REDIS_SERVICE_HOST) is not listed here. It may come from a Service or the image",
    },
    C: { reason: "Not checked" },
    D: { reason: "$(C): Not checked" },
  })
})

it("uses only the Secret values passed in, and leaves undecided a value an unread Secret may override", () => {
  const env = [
    from("PASSWORD", "secretKeyRef", "db", "password"),
    { name: "URL", value: "postgres://app:$(PASSWORD)@db:5432" },
  ]
  expect(values({ env })).toEqual({
    PASSWORD: { reason: "Not revealed" },
    URL: { reason: "Reveal PASSWORD first" },
  })
  expect(values({ env }, {}, { "db/password": "p" })).toEqual({
    PASSWORD: "p",
    URL: "postgres://app:p@db:5432",
  })

  const both = { envFrom: [map("base"), secret("more")] }
  const base = { "ConfigMap/base": found({ HOST: "a" }) }
  expect(values(both, base).HOST).toEqual({
    reason: "May be overridden by Secret/more (not checked)",
  })
  // Once the key names are known, values that do not overlap are decided.
  expect(
    values(both, { ...base, "Secret/more": found({ TOKEN: null }) }),
  ).toEqual({ HOST: "a", TOKEN: { reason: "Not revealed" } })
})
