import {
  NO_SHELL,
  type RunOutcome,
  STILL_RUNNING,
  STOP_TEXT,
} from "@/domain/container-run"
import { list, record, text } from "@/domain/json"
import type { EndpointAddress, Service } from "@/domain/service-endpoints"
import type { ServicePort } from "@/domain/service-ports"
import type { TestResult } from "@/domain/test-row"

// The steps to test name resolution and TCP connection to a Service from inside a Pod, and reading
// the tool output.
// The commands are held by Rust's connection_test.rs. The text here is for showing before sending.

export type ConnectionCheck =
  | { kind: "resolve"; host: string }
  | { kind: "connect"; host: string; port: number }

export interface PlannedCheck {
  key: string
  step: string
  to: string
  check: ConnectionCheck
  // The command that runs when the container has the first tool.
  command: string
}

// The number of Pods tried at once. Each takes up to 5 seconds.
export const MAX_PODS = 10

export const TOOLS_NOTE =
  "If the container has no getent, nslookup is used, once for each DNS search domain until it finds the name. If it has no nc, bash or curl is used. Connections send no data."

// IPv6 addresses are bracketed so they can be told apart from the port.
export const hostPort = (host: string, port: number): string =>
  `${host.includes(":") ? `[${host}]` : host}:${port}`

// The Service's ClusterIP. Empty for headless and not-yet-assigned ones.
export function clusterIpsOf(service: unknown): string[] {
  const { clusterIP, clusterIPs } = record(record(service).spec)
  const all = list(clusterIPs).map(text)
  return (all.length > 0 ? all : [text(clusterIP)]).filter(
    (ip) => ip !== "" && ip !== "None",
  )
}

const connecting = (
  key: string,
  step: string,
  to: string,
  host: string,
  port: number,
): PlannedCheck => ({
  key,
  step,
  to,
  check: { kind: "connect", host, port },
  command: `nc -z -vv -w 5 ${host} ${port}`,
})

// The order to try: name resolution, Service IP, then each Pod IP. Even if one fails midway, all
// are tried to see how far it reaches.
// Responding Pods come first.
export function planChecks(
  { namespace, name }: Pick<Service, "namespace" | "name">,
  clusterIps: readonly string[],
  port: ServicePort | null,
  addresses: readonly EndpointAddress[],
): { checks: PlannedCheck[]; note: string } {
  const host = `${name}.${namespace}.svc`
  const pods = [...addresses]
    .sort((a, b) => Number(b.ready) - Number(a.ready))
    .slice(0, MAX_PODS)
  return {
    checks: [
      {
        key: "resolve",
        step: "Resolve the name",
        to: host,
        check: { kind: "resolve", host },
        command: `getent hosts ${host}`,
      },
      ...(port
        ? clusterIps.map((ip) =>
            connecting(
              `service ${ip}`,
              "Connect to the Service IP",
              hostPort(ip, port.port),
              ip,
              port.port,
            ),
          )
        : []),
      ...pods.map(({ address, port, name, ready }) =>
        connecting(
          `pod ${address}:${port}`,
          ready ? "Connect to the pod" : "Connect to the pod (not ready)",
          `${name ? `${name}, ` : ""}${hostPort(address, port)}`,
          address,
          port,
        ),
      ),
    ],
    note:
      addresses.length > MAX_PODS
        ? `Only ${MAX_PODS} of ${addresses.length} pod addresses are tested.`
        : "",
  }
}

// Output of Rust's RESOLVE and CONNECT. Unusable tools may be skipped, so read from the last @.
// null if none.
function toolOutput(stdout: string) {
  const lines = stdout.split("\n")
  const at = lines.reduce(
    (last, line, index) => (line.startsWith("@ ") ? index : last),
    -1,
  )
  if (at < 0) return null
  const body = lines.slice(at + 1)
  const times = body.flatMap((line) =>
    line.startsWith("~ ") ? [Number(line.slice(2))] : [],
  )
  const code = body.filter((line) => /^= \d+$/.test(line)).pop()
  const written = body
    .filter((line) => !/^(~ [\d.]+|= \d+)$/.test(line) && line.trim() !== "")
    .map((line) => line.trim())
  return {
    tool: lines[at].slice(2).trim(),
    written,
    // null if cut off midway.
    code: code === undefined ? null : Number(code.slice(2)),
    ms:
      times.length > 1
        ? Math.max(0, Math.round((times[times.length - 1] - times[0]) * 1000))
        : null,
  }
}

const notTested = (reason: string): TestResult => ({
  state: "notTested",
  result: "Not tested",
  ms: null,
  evidence: [reason],
})

const NO_TOOL: Record<ConnectionCheck["kind"], string> = {
  resolve: "This container has no getent or nslookup.",
  connect: "This container has no nc, bash with timeout, or curl.",
}

// The answer addresses in nslookup output. The first Address belongs to the DNS server asked.
function nslookupAddresses(lines: readonly string[]): string[] {
  const at = lines.findIndex((line) => line.startsWith("Name:"))
  return at < 0
    ? []
    : lines.slice(at).flatMap((line) => {
        const [, address] =
          /^Address(?: \d+)?:\s*([\da-f.:]+)/i.exec(line) ?? []
        return address ? [address] : []
      })
}

function resolved(
  { tool, written, code, ms }: NonNullable<ReturnType<typeof toolOutput>>,
  clusterIps: readonly string[],
): TestResult {
  const found = [
    ...new Set(
      tool === "getent"
        ? written.flatMap((line) => {
            const [first] = line.split(/\s+/)
            return /^[\da-f.:]*[.:][\da-f.:]*$/i.test(first) ? [first] : []
          })
        : nslookupAddresses(written),
    ),
  ]
  if (found.length > 0) {
    const same = found.some((ip) => clusterIps.includes(ip))
    return {
      state: "ok",
      result: `Resolved to ${found.join(", ")}`,
      ms,
      evidence: [
        ...(clusterIps.length === 0
          ? []
          : [
              same
                ? "This is the Service IP."
                : `This is not the Service IP, ${clusterIps.join(", ")}.`,
            ]),
        `From ${tool}`,
      ],
    }
  }
  const slow = written.some((line) => /timed out|no servers/i.test(line))
  return {
    state: "failed",
    result: slow ? "The DNS server did not answer" : "No address found",
    ms,
    evidence: [
      ...(written.length > 0
        ? written.slice(-2)
        : ["The name does not exist, or the DNS server did not answer."]),
      `From ${tool}, exit code ${code}`,
    ],
  }
}

function connected({
  tool,
  written,
  code,
  ms,
}: NonNullable<ReturnType<typeof toolOutput>>): TestResult {
  const said = written.join(" ")
  // curl may cut off after connecting. If the seconds to connect is not 0, it connected.
  const opened =
    tool === "curl"
      ? Number(/(\d+[.,]\d+)$/.exec(said)?.[1].replace(",", ".") ?? 0) > 0
      : code === 0
  if (opened)
    return { state: "ok", result: "Connected", ms, evidence: [`From ${tool}`] }
  if (tool === "curl" && /not supported|disabled/i.test(said))
    return notTested(
      "The curl in this container can't open a plain connection.",
    )
  // The exit code of timeout is 124 in GNU and 143 in busybox.
  const slow =
    /time(d)?[ -]?out/i.test(said) ||
    (tool === "bash" && (code === 124 || code === 143))
  return {
    state: "failed",
    result: /refused/i.test(said)
      ? "Refused"
      : slow
        ? "Timed out after 5 seconds"
        : "Could not connect",
    ms,
    evidence: [
      // The sent and received amounts nc -vv writes last are not needed.
      ...written.filter((line) => !/^sent \d+, rcvd \d+$/.test(line)).slice(-2),
      `From ${tool}, exit code ${code}`,
    ],
  }
}

export function readCheck(
  { check }: Pick<PlannedCheck, "check">,
  outcome: RunOutcome,
  clusterIps: readonly string[],
): TestResult {
  if (outcome.kind === "notStarted")
    return notTested(outcome.noShell ? NO_SHELL : outcome.error)
  if (outcome.kind === "stopped")
    return outcome.reason === "cancelled"
      ? {
          state: "notRun",
          result: "Cancelled",
          ms: null,
          evidence: outcome.stopped ? [] : [STILL_RUNNING],
        }
      : notTested(
          [
            STOP_TEXT[outcome.reason],
            ...(outcome.stopped ? [] : [STILL_RUNNING]),
          ].join(" "),
        )
  const output = toolOutput(outcome.stdout)
  if (output?.tool === "none") return notTested(NO_TOOL[check.kind])
  if (!output || output.code === null)
    return notTested("The output of the command could not be read.")
  return check.kind === "resolve"
    ? resolved(output, clusterIps)
    : connected(output)
}
