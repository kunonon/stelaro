import { expect, it } from "vitest"
import {
  appendOutput,
  type ConnectFailure,
  commandFailed,
  connectAdvice,
  connectFailureOf,
  NO_OUTPUT,
} from "@/domain/connect-failure"

const NOW = Date.parse("2026-12-01T00:00:00Z")
const PROXY = "http://proxy.example.com:3128"

const adviceOf = (change: Partial<ConnectFailure>) =>
  connectAdvice({ ...connectFailureOf("x"), ...change }, null, NOW).join(" ")

it("gives only advice matching the stage and cause, and says nothing when it cannot be decided", () => {
  expect(adviceOf({ stage: "dns" })).toMatch(/^The name of the API server/)
  expect(adviceOf({ stage: "tcp", cause: { kind: "refused" } })).toMatch(
    /^The API server could not be reached/,
  )
  expect(adviceOf({ stage: "tls", cause: { kind: "unknownIssuer" } })).toMatch(
    /not trusted. Check certificate-authority/,
  )
  expect(adviceOf({ stage: "unknown" })).toBe("")
  // A failure before communication starts (such as a kubeconfig error).
  expect(adviceOf({})).toBe("")
})

it("through a proxy, when the proxy is where it stopped, says to check the proxy, not the API server", () => {
  const via = { proxy: PROXY, atProxy: true }
  for (const stage of ["dns", "tcp"] as const) {
    const advice = adviceOf({ stage, ...via })
    expect(advice).toContain(`proxy ${PROXY}`)
    expect(advice).not.toContain("API server")
  }
  // The certificate of the API server beyond the proxy.
  expect(
    adviceOf({
      stage: "tls",
      cause: { kind: "nameMismatch" },
      proxy: PROXY,
      atProxy: false,
    }),
  ).toMatch(/^The certificate of the server is for another name/)
})

it("suggests the macOS Local Network permission only when the TCP failure has no cause", () => {
  for (const via of [{}, { proxy: PROXY, atProxy: true }]) {
    expect(adviceOf({ stage: "tcp", ...via })).toContain("Local Network")
    // Refused means that something answered, so macOS did not block the connection.
    for (const failure of [
      { stage: "tcp", cause: { kind: "refused" } },
      { stage: "tcp", cause: { kind: "timedOut" } },
      { stage: "dns" },
    ] as const) {
      expect(adviceOf({ ...failure, ...via })).not.toContain("Local Network")
    }
  }
})

it("on reconnect, sends settings that Reconnect refuses to a new tab; not on connect", () => {
  const newTab =
    "After changing it in the kubeconfig, open a new tab to connect. Reconnect does not accept changed settings."
  for (const [kind, lines] of [
    ["unknownIssuer", [newTab]],
    ["nameMismatch", [newTab]],
    // The proxy may come from the environment, which is read only when the app starts.
    [
      "proxyLogin",
      [
        "If you change proxy-url in the kubeconfig, open a new tab to connect. If the proxy comes from HTTPS_PROXY, restart stelaro after changing it.",
      ],
    ],
    ["serverCertificateExpired", []],
    ["commandFailed", []],
  ] as const) {
    const failure = { ...connectFailureOf("x"), cause: { kind } }
    const first = connectAdvice(failure, null, NOW)
    expect(first.join(" ")).not.toContain("open a new tab")
    const added = connectAdvice(failure, null, NOW, true).filter(
      (line) => !first.includes(line),
    )
    expect(added).toEqual(lines)
  }
})

it("when the command is not found, shows its name and the PATH searched; no PATH if written as a path", () => {
  const missing = (command: string, path: string | null) =>
    adviceOf({
      stage: "authCommand",
      cause: { kind: "commandNotFound", command, path },
    })
  expect(missing("aws", "/usr/bin:/bin")).toMatch(
    /^aws was not found in PATH: \/usr\/bin:\/bin /,
  )
  expect(missing("aws", "")).toMatch(/PATH is empty/)
  expect(missing("/opt/aws", null)).toMatch(/^There is no file at \/opt\/aws/)
})

it("distinguishes cannot start, unreadable output, and silent failure; suspects unreachability only if it ran", () => {
  const failed = (
    kind: "commandNotStarted" | "commandOutputInvalid" | "commandFailed",
  ) => ({ stage: "authCommand" as const, cause: { kind } })
  for (const [kind, advice, ran] of [
    ["commandNotStarted", /^The command was not run/, false],
    ["commandOutputInvalid", /did not print a credential/, true],
    ["commandFailed", /wrote no error message/, true],
  ] as const) {
    expect(adviceOf(failed(kind))).toMatch(advice)
    expect(
      commandFailed({ ...connectFailureOf("failed"), ...failed(kind) }),
    ).toBe(ran)
  }
})

it("drops authentication command output line by line past the limit and counts the dropped lines", () => {
  const line = `${"x".repeat(7_999)}\n`
  let output = appendOutput(NO_OUTPUT, line + line)
  expect(output).toEqual({ text: line + line, dropped: 0 })
  output = appendOutput(output, line)
  expect(output).toEqual({ text: line + line, dropped: 1 })
  output = appendOutput(output, line + line)
  expect(output).toEqual({ text: line + line, dropped: 3 })
  // A long line without line breaks keeps its end.
  output = appendOutput(NO_OUTPUT, "y".repeat(20_001))
  expect(output).toEqual({ text: "y".repeat(20_000), dropped: 0 })
})
