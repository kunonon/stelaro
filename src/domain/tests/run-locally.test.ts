import { execFileSync } from "node:child_process"
import { expect, it } from "vitest"
import { resolvedEnvironmentOf } from "@/domain/environment"
import {
  envFileOf,
  type LocalVariable,
  localServiceOf,
  runLocally,
  type ServiceCheck,
  type ServiceName,
  servicesToRead,
} from "@/domain/run-locally"

const service = (namespace: string, name: string, ports: number[]) =>
  localServiceOf(
    {
      metadata: { name },
      spec: {
        selector: { app: name },
        ports: [
          ...ports.map((port) => ({ port })),
          { port: 53, protocol: "UDP" },
        ],
      },
    },
    namespace,
  )
const SERVICES = [
  service("shop", "db", [5432]),
  service("shop", "api", [80, 443]),
  service("data", "redis", [6379]),
  {
    ...service("shop", "legacy", []),
    block: "This ExternalName Service has no pods to forward to.",
  },
]

const rowsOf = (
  env: Record<string, string | { secret: string }>,
  secrets: Record<string, string> = {},
) =>
  resolvedEnvironmentOf(
    {
      apiVersion: "v1",
      kind: "Pod",
      spec: {
        containers: [
          {
            name: "app",
            env: Object.entries(env).map(([name, value]) =>
              typeof value === "string"
                ? { name, value }
                : {
                    name,
                    valueFrom: {
                      secretKeyRef: { name: "s", key: value.secret },
                    },
                  },
            ),
          },
        ],
      },
    },
    () => ({ state: "unchecked" }),
    (_, key) => secrets[key],
  )[0].rows

// The local number is the cluster number plus 10000.
const running = (_: ServiceName, port: number) => port + 10000
const check = ({ namespace, name }: ServiceName): ServiceCheck => {
  const found = SERVICES.find(
    (service) => service.namespace === namespace && service.name === name,
  )
  return found ? { state: "found", service: found } : { state: "missing" }
}

const local = (
  env: Record<string, string | { secret: string }>,
  {
    secrets,
    localPortOf = running,
    ...rest
  }: {
    secrets?: Record<string, string>
    localPortOf?: (service: ServiceName, port: number) => number | null
    check?: (service: ServiceName, secret: boolean) => ServiceCheck
  } = {},
) =>
  runLocally(rowsOf(env, secrets), {
    namespace: "shop",
    check,
    localPortOf,
    ...rest,
  })
it("returns a reason if some Service could not be checked, not when it is just known to be absent", () => {
  const unknown = (): ServiceCheck => ({
    state: "unknown",
    reason: "forbidden",
  })
  expect(local({ DB: "db:5432" }, { check: unknown }).unchecked).toBe(
    "forbidden",
  )
  expect(local({ DB: "nowhere:5432", A: "1" }).unchecked).toBe("")
})

const rewritten = (value: string) => local({ URL: value }).variables[0].value

it.each([
  ["http://api/v1", "http://127.0.0.1:10080/v1"],
  ["https://api", "https://127.0.0.1:10443"],
  ["db:5432", "127.0.0.1:15432"],
  ["redis.data:6379", "127.0.0.1:16379"],
  ["redis.data.svc.example.internal:6379", "127.0.0.1:16379"],
  // Even if the user name, password or database name equals the host, only the host is replaced.
  [
    "postgres://db:db@db:5432/db?host=db",
    "postgres://db:db@127.0.0.1:15432/db?host=db",
  ],
  ["jdbc:postgresql://db:5432/api", "jdbc:postgresql://127.0.0.1:15432/api"],
  // Multiple hosts. Those outside the cluster are not replaced.
  [
    "redis.data:6379,cache.example.com:6379,db:5432",
    "127.0.0.1:16379,cache.example.com:6379,127.0.0.1:15432",
  ],
  [
    "mongodb://u:p@db:5432,redis.data:6379/x",
    "mongodb://u:p@127.0.0.1:15432,127.0.0.1:16379/x",
  ],
  ["https://example.com/api", "https://example.com/api"],
  ["postgres://u:p@10.0.0.5:5432/db", "postgres://u:p@10.0.0.5:5432/db"],
])("replaces only the host of %s with local", (before, after) => {
  expect(rewritten(before)).toBe(after)
})

it.each([
  ["postgres://db/x", "Not rewritten: the port of db is not given"],
  ["db:9999", "Not rewritten: Service db has no TCP port 9999"],
  ["api:53", "Not rewritten: Service api has no TCP port 53"],
  [
    "legacy:80",
    "Not rewritten: This ExternalName Service has no pods to forward to",
  ],
  ["db-0.db:5432", "Not rewritten: db-0.db is one pod of a Service"],
  [
    "gone.data.svc.cluster.local:80",
    "Not rewritten: there is no Service gone in data",
  ],
  [
    "host=db port=5432",
    "Not rewritten: contains the name of Service db, but not as host:port or a URL",
  ],
])("leaves %s unchanged with a reason", (value, note) => {
  const [variable] = local({ URL: value }).variables
  expect(variable).toMatchObject({ value, changed: false, notes: [note] })
})

it("replaces DB_HOST as a pair when the DB_PORT of the same prefix is that Service's port", () => {
  const { variables, forwards } = local({
    DB_HOST: "db",
    DB_PORT: "5432",
    API_HOST: "api",
    CACHE_HOST: "redis.data",
    CACHE_PORT: "1",
  })
  expect(variables.map(({ value }) => value)).toEqual([
    "127.0.0.1",
    "15432",
    "api",
    "redis.data",
    "1",
  ])
  expect(variables.map(({ notes }) => notes.length)).toEqual([0, 0, 1, 1, 0])
  expect(forwards).toEqual([
    {
      namespace: "shop",
      name: "db",
      port: 5432,
      localPort: 15432,
      variables: ["DB_HOST"],
    },
  ])
})

it("without forwards, keeps pointing into the cluster and lists each needed target on its own line", () => {
  const { variables, forwards } = local(
    { A: "db:5432", B: "postgres://u@db:5432", C: "plain" },
    { localPortOf: () => null },
  )
  expect(variables[0]).toMatchObject({
    value: "db:5432",
    changed: false,
    waiting: ["svc/db:5432"],
  })
  expect(forwards).toHaveLength(1)
  expect(forwards[0]).toMatchObject({ localPort: null, variables: ["A", "B"] })
  expect(variables[2]).toMatchObject({ waiting: [], notes: [] })
})

it("shows unverifiable targets as they are", () => {
  const [variable] = local(
    { A: "db:5432" },
    { check: () => ({ state: "unknown", reason: "forbidden" }) },
  ).variables
  expect(variable.notes).toEqual(["Can't check db: forbidden"])
  expect(variable.value).toBe("db:5432")
})

it("even before reading Secrets, lists forwards from hosts in the manifest without deciding values", () => {
  const env = {
    PASSWORD: { secret: "password" },
    URL: "postgres://app:$(PASSWORD)@db:5432/app",
  }
  const before = local(env)
  expect(before.forwards.map(({ name }) => name)).toEqual(["db"])
  expect(before.variables[1]).toMatchObject({
    value: null,
    reason: "Reveal PASSWORD first",
  })
  const after = local(env, { secrets: { password: "db:5432" } })
  // The password is kept even if it is the same text as the host.
  expect(after.variables.map(({ value }) => value)).toEqual([
    "127.0.0.1:15432",
    "postgres://app:db:5432@127.0.0.1:15432/app",
  ])
})

it("does not take names to check with the API server from Secret values or values containing them", () => {
  const names = servicesToRead(
    rowsOf(
      {
        OPEN: "redis.data:6379",
        CACHE_HOST: "cache.infra",
        OWN: "db:5432",
        HIDDEN: { secret: "url" },
        PASSWORD: { secret: "password" },
        MIXED: "http://$(PASSWORD)/",
        // Only the password is masked, so the written host may be checked.
        URL: "postgres://app:$(PASSWORD)@pg.data:5432",
      },
      { url: "http://abc.def/", password: "ghi.jkl" },
    ),
    "shop",
  )
  expect(names.map(({ name, namespace }) => `${name}.${namespace}`)).toEqual([
    "redis.data",
    "cache.infra",
    "pg.data",
  ])
})

const variable = (extra: Partial<LocalVariable>): LocalVariable => ({
  name: "A",
  original: null,
  value: null,
  reason: "",
  secretKey: null,
  unlisted: null,
  changed: false,
  waiting: [],
  notes: [],
  ...extra,
})

it("reading .env in a shell gives back the original values", () => {
  const values = [
    "",
    "plain",
    "with space",
    "# not a comment",
    "line 1\nline 2\n",
    "it's",
    'say "hi" $HOME `id` \\n',
    `both ' and " and $HOME and \\ and \`id\``,
    "日本語",
    "a=b&c;d|e",
  ]
  const { text, ambiguous } = envFileOf(
    values.map((value, at) => variable({ name: `V${at}`, value })),
  )
  const print = values.map((_, at) => `printf '%s\\0' "$V${at}"`).join("\n")
  const output = execFileSync("sh", ["-c", `${text}\n${print}`], {
    encoding: "utf8",
  })
  expect(output.split("\0").slice(0, -1)).toEqual(values)
  expect(ambiguous).toEqual(["V7"])
})

it("writes the reason as a one-line comment for variables with unknown values", () => {
  const { text } = envFileOf([
    variable({
      name: "PASSWORD",
      reason: "Not revealed",
      secretKey: { name: "db", key: "password" },
    }),
    variable({ name: "IP", reason: "forbidden:\nX=1" }),
    variable({ name: "not a name", value: "x" }),
  ])
  expect(text).toBe(
    [
      "# PASSWORD: from Secret/db, key password (Not revealed)",
      "# IP: forbidden: X=1",
      "# not a name: this name cannot be written in a .env file",
      "",
    ].join("\n"),
  )
})
