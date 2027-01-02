import { expect, it } from "vitest"
import { LAST_APPLIED } from "@/domain/manifest"
import { redactObject, redactText } from "@/domain/redact"
import { HIDDEN_VALUE } from "@/domain/secret-values"
import cases from "@/domain/tests/redact-cases.json"

const JWT = `eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.${"a".repeat(20)}`

it("masks only values known to be secret by name or shape, and returns the count", () => {
  for (const [text, expected] of [
    ["Authorization: Bearer abcdef123456", "Authorization: Bearer <hidden>"],
    ["authorization: Basic dXNlcjpwYXNz", "authorization: Basic <hidden>"],
    [`token ${JWT} rejected`, "token <hidden> rejected"],
    ["postgres://app:s3cret@db:5432/x", "postgres://app:<hidden>@db:5432/x"],
    ["DB_PASSWORD=hunter2 retries=3", "DB_PASSWORD=<hidden> retries=3"],
    ['PASSWORD="two words" ok', "PASSWORD=<hidden> ok"],
    ["DB_PASS: hunter2", "DB_PASS: <hidden>"],
    ["db.password = hunter2", "db.password = <hidden>"],
    ['{"apiKey":"abc","user":"bob"}', '{"apiKey":<hidden>,"user":"bob"}'],
    ["curl --token abc --retry 3", "curl --token <hidden> --retry 3"],
    ["GET /x?access_token=abc&page=2", "GET /x?access_token=<hidden>&page=2"],
    // Inside the value of a name that does not look secret.
    [
      'level=info msg="login password=hunter22 ok"',
      'level=info msg="login password=<hidden> ok"',
    ],
    ["GET url=/cb?token=abc12345 200", "GET url=/cb?token=<hidden> 200"],
    ["JAVA_OPTS=-Ddb.password=hunter22", "JAVA_OPTS=-Ddb.password=<hidden>"],
    ["--set=db.password=hunter22", "--set=db.password=<hidden>"],
    [`{"msg":"{'token':'abc'}"}`, `{"msg":"{'token':<hidden>}"}`],
    // Escaped quotes.
    [
      String.raw`{"msg":"{\"password\":\"hunter 22\",\"n\":1}"}`,
      String.raw`{"msg":"{\"password\":<hidden>,\"n\":1}"}`,
    ],
    [
      String.raw`"{\"password\":\"a\\\"b\"} ok"`,
      String.raw`"{\"password\":<hidden>} ok"`,
    ],
    [
      String.raw`msg="set password=\"hunter 22\" ok"`,
      'msg="set password=<hidden> ok"',
    ],
    [
      String.raw`"run \"password=hunter22\" ok"`,
      String.raw`"run \"password=<hidden>\" ok"`,
    ],
    // A word with a delimiter before the name, and a value that starts in the middle of a word.
    ["--db.password=x", "--db.password=<hidden>"],
    ['msg="password=x', 'msg="password=<hidden>'],
    [`id-${JWT}`, "id-<hidden>"],
    ["dsn=.amqp://u:s3cret@mq/", "dsn=.amqp://u:<hidden>@mq/"],
    // A line cut off partway.
    ['password="hunter 22', "password=<hidden>"],
  ])
    expect(redactText(text)).toEqual({ text: expected, hidden: 1 })
  const key =
    "-----BEGIN RSA PRIVATE KEY-----\nMIIE\nabc\n-----END RSA PRIVATE KEY-----"
  expect(redactText(`key:\n${key}\nend`).text).toBe(
    "key:\n-----BEGIN RSA PRIVATE KEY-----<hidden>-----END RSA PRIVATE KEY-----\nend",
  )
})

// Not in the shared examples, because the closing quote of the message is masked as if it opened a
// value, so running the result through again masks more.
it("masks the secret after a message that ends in an empty value", () => {
  for (const text of [
    '{"msg":"token = ","password":"hunter2"}',
    '{"msg":"token= ","password":"hunter2"}',
    'echo "token = " password="hunter2"',
  ])
    expect(redactText(text).text).not.toContain("hunter2")
})

it("does not mask secret location names or reason sentences; running masked text through again changes nothing", () => {
  for (const text of [
    "secretName=web-tls",
    "TOKEN_FILE=/var/run/token",
    "failed to get token: unauthorized",
    "Basic authentication is not supported",
    'secret "web" not found',
    "https://k3s:6443/api/v1/pods",
    "--token-file /x",
  ])
    expect(redactText(text)).toEqual({ text, hidden: 0 })
  const once = redactText("DB_PASSWORD=x Bearer abcdefghij").text
  expect(redactText(once)).toEqual({ text: once, hidden: 0 })
})

it("in resources, masks env vars, secret-looking fields, arguments and annotations without changing the original", () => {
  const pod = {
    kind: "Pod",
    metadata: { name: "web", annotations: { [LAST_APPLIED]: "{}", team: "a" } },
    spec: {
      serviceAccountName: "web",
      automountServiceAccountToken: false,
      containers: [
        {
          name: "app",
          args: ["--password", "hunter2", "--port", "80", "--api-key=abc"],
          env: [
            { name: "DB_PASSWORD", value: "hunter2" },
            { name: "MODE", value: "prod" },
            {
              name: "REF",
              valueFrom: { secretKeyRef: { name: "s", key: "k" } },
            },
          ],
        },
      ],
      volumes: [{ name: "tls", secret: { secretName: "web-tls" } }],
    },
  }
  const before = structuredClone(pod)
  const { object, hidden } = redactObject(pod, "secret")
  const text = JSON.stringify(object)
  expect(text).not.toContain("hunter2")
  expect(text).not.toContain("abc")
  expect(text).toContain('"value":"prod"')
  expect(text).toContain('"secretName":"web-tls"')
  expect(text).toContain('"team":"a"')
  expect(hidden).toBe(4)
  expect(pod).toEqual(before)
  // Masks every directly written environment variable value regardless of name. References are
  // kept.
  const all = redactObject(pod, "all")
  expect(JSON.stringify(all.object)).not.toContain("prod")
  expect(JSON.stringify(all.object)).toContain("secretKeyRef")
  expect(all.hidden).toBe(5)
})

it("also masks secret-looking values nested inside arguments", () => {
  const container = {
    args: ["--set=db.password=hunter22"],
    command: ["sh", "-c", 'OPTS="--password=hunter22" run'],
  }
  expect(redactObject(container, "all")).toEqual({
    object: {
      args: ["--set=db.password=<hidden>"],
      command: ["sh", "-c", 'OPTS="--password=<hidden>" run'],
    },
    hidden: 2,
  })
})

it.each([
  "a",
  // Delimiters that make each pattern likely to restart reading partway.
  "a.",
  "a-",
  "--a",
  "a=",
  "a = ",
  "token ",
  "a+",
  ".",
  "-",
  "=",
  "eyJabcde-",
  "eyJ.",
  "a://",
  "a:",
  "'a':",
  "token:",
  '"a"',
  '"a" ',
  "A:",
  "\\",
  '\\"',
])("finishes quickly even for a long single word of repeated %s", (part) => {
  const line = part.repeat(Math.ceil(100_000 / part.length))
  const start = performance.now()
  expect(redactText(line)).toEqual({ text: line, hidden: 0 })
  expect(performance.now() - start).toBeLessThan(300)
})

it("masks all Secret values, and only secret-looking ones in a ConfigMap", () => {
  const secret = { kind: "Secret", data: { user: "Ym9i", empty: null } }
  expect(redactObject(secret, "all")).toEqual({
    object: {
      kind: "Secret",
      data: { user: HIDDEN_VALUE, empty: HIDDEN_VALUE },
    },
    hidden: 2,
  })
  // Values with secret-looking names, and annotations, are also counted one by one.
  expect(
    redactObject(
      {
        kind: "Secret",
        metadata: { annotations: { [LAST_APPLIED]: "{}" } },
        data: { password: "eA==" },
        stringData: { user: "bob" },
      },
      "all",
    ).hidden,
  ).toBe(3)
  const config = {
    kind: "ConfigMap",
    data: { mode: "prod", password: "x", "app.env": "TOKEN=abc\nPORT=80" },
  }
  expect(redactObject(config, "all").object).toEqual({
    kind: "ConfigMap",
    data: {
      mode: "prod",
      password: HIDDEN_VALUE,
      "app.env": "TOKEN=<hidden>\nPORT=80",
    },
  })
})

// redact.rs in Rust also produces the same results for the same examples (the text the MCP server
// passes on).
it("produces the same results for the examples shared with Rust", () => {
  expect(cases.map(([text]) => [text, redactText(text).text])).toEqual(cases)
  expect(cases.map(([text, shown]) => [text, redactText(shown).text])).toEqual(
    cases,
  )
})

it("reads the blank lines after a line with many names only once", () => {
  const text = "TOKEN: # ".repeat(10_000) + "\n".repeat(100_000)
  const start = performance.now()
  redactText(text)
  expect(performance.now() - start).toBeLessThan(2000)
})

// The limit is loose for the slow macOS runners. Quadratic time would take far longer.
it.each([
  "TOKEN: [",
  "token:[",
  "{token: [",
  "[]",
  "TOKEN: ['",
  "TOKEN:\n",
  "TOKEN: # ",
  "TOKEN: {",
  "TOKEN: |\n ",
  "token:\n\n",
  '"token":\n "a": ',
  '"token":\n ["a"], ',
])("finishes quickly for many repeated %j", (part) => {
  const text = part.repeat(Math.ceil(200_000 / part.length))
  const start = performance.now()
  redactText(text)
  expect(performance.now() - start).toBeLessThan(2000)
})
