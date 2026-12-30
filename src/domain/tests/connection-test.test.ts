import { expect, it } from "vitest"
import {
  clusterIpsOf,
  MAX_PODS,
  type PlannedCheck,
  planChecks,
  readCheck,
} from "@/domain/connection-test"
import type { RunOutcome } from "@/domain/container-run"

const port = {
  name: "http",
  port: 80,
  targetPort: 8080,
  protocol: "TCP",
  nodePort: null,
}
const address = (at: number, ready = true) => ({
  address: `10.0.0.${at}`,
  port: 8080,
  name: `web-${at}`,
  uid: `u${at}`,
  ready,
})
const finished = (stdout: string): RunOutcome => ({
  kind: "finished",
  readAt: 0,
  exitCode: 0,
  stdout,
  stderr: "",
  truncated: false,
})
const RESOLVE = {
  check: { kind: "resolve", host: "web.shop.svc" },
} satisfies Pick<PlannedCheck, "check">
const CONNECT = {
  check: { kind: "connect", host: "10.0.0.1", port: 80 },
} satisfies Pick<PlannedCheck, "check">
const connected = (stdout: string) => readCheck(CONNECT, finished(stdout), [])

it("tries name resolution, the Service IP, responding Pods, then non-responding Pods in order", () => {
  const { checks, note } = planChecks(
    { namespace: "shop", name: "web" },
    ["10.43.0.5", "fd00::5"],
    port,
    [address(1, false), address(2)],
  )
  expect(checks.map(({ step, to }) => `${step}: ${to}`)).toEqual([
    "Resolve the name: web.shop.svc",
    "Connect to the Service IP: 10.43.0.5:80",
    "Connect to the Service IP: [fd00::5]:80",
    "Connect to the pod: web-2, 10.0.0.2:8080",
    "Connect to the pod (not ready): web-1, 10.0.0.1:8080",
  ])
  expect(checks[1].command).toBe("nc -z -vv -w 5 10.43.0.5 80")
  expect(note).toBe("")
})

it("limits the number of Pods and says so when exceeded", () => {
  const many = Array.from({ length: MAX_PODS + 2 }, (_, at) => address(at))
  const { checks, note } = planChecks(
    { namespace: "shop", name: "web" },
    [],
    port,
    many,
  )
  expect(checks).toHaveLength(MAX_PODS + 1)
  expect(note).toBe("Only 10 of 12 pod addresses are tested.")
})

it("headless and not-yet-assigned Services have no IP to try", () => {
  expect(
    clusterIpsOf({ spec: { clusterIP: "None", clusterIPs: ["None"] } }),
  ).toEqual([])
  expect(clusterIpsOf({ spec: { clusterIP: "" } })).toEqual([])
  expect(clusterIpsOf({ spec: { clusterIP: "10.43.0.5" } })).toEqual([
    "10.43.0.5",
  ])
})

it("notes whether the resolved IP is the Service's IP, and gives time as the difference before and after", () => {
  const stdout =
    "@ getent\n~ 100.10\n10.43.0.5       web.shop.svc.cluster.local\n\n= 0\n~ 100.13\n"
  expect(readCheck(RESOLVE, finished(stdout), ["10.43.0.5"])).toEqual({
    state: "ok",
    result: "Resolved to 10.43.0.5",
    ms: 30,
    evidence: ["This is the Service IP.", "From getent"],
  })
  expect(
    readCheck(RESOLVE, finished(stdout), ["10.43.0.9"]).evidence[0],
  ).toContain("not the Service IP")
})

it("does not mistake the address of the server nslookup asked for the answer", () => {
  const server = "Server:\t\t10.43.0.10\nAddress:\t10.43.0.10:53\n\n"
  const found = `@ nslookup\n~ 1.00\n${server}Name:\tweb.shop.svc\nAddress: 10.43.0.5\n\n= 0\n~ 1.00\n`
  expect(readCheck(RESOLVE, finished(found), []).result).toBe(
    "Resolved to 10.43.0.5",
  )
  const missing = `@ nslookup\n~ 1.00\n${server}** server can't find web: NXDOMAIN\n\n= 1\n~ 1.00\n`
  expect(readCheck(RESOLVE, finished(missing), [])).toMatchObject({
    state: "failed",
    result: "No address found",
  })
  const slow =
    "@ nslookup\n~ 1.00\n;; connection timed out; no servers could be reached\n\n= 1\n~ 11.00\n"
  expect(readCheck(RESOLVE, finished(slow), []).result).toBe(
    "The DNS server did not answer",
  )
})

it("separates refusal from timeout", () => {
  expect(
    connected(
      "@ nc\n~ 1.00\nnc: 10.0.0.1 (10.0.0.1:81): Connection refused\nsent 0, rcvd 0\n= 1\n~ 1.00\n",
    ),
  ).toMatchObject({
    result: "Refused",
    evidence: [
      "nc: 10.0.0.1 (10.0.0.1:81): Connection refused",
      "From nc, exit code 1",
    ],
  })
  expect(
    connected("@ nc\n~ 1.00\n10.0.0.1 (10.0.0.1:80) open\n= 0\n~ 1.01\n"),
  ).toMatchObject({ state: "ok", result: "Connected", ms: 10 })
  expect(
    connected(
      "@ nc\n~ 1.00\nnc: 10.0.0.1 (10.0.0.1:80): Connection refused\n= 1\n~ 1.00\n",
    ),
  ).toMatchObject({ state: "failed", result: "Refused" })
  expect(connected("@ nc\n~ 1.00\nnc: timed out\n= 1\n~ 6.00\n").result).toBe(
    "Timed out after 5 seconds",
  )
  // bash timeout prints no message.
  for (const code of [124, 143])
    expect(connected(`@ bash\n~ 1.00\n\n= ${code}\n~ 6.00\n`).result).toBe(
      "Timed out after 5 seconds",
    )
  expect(
    connected("@ nc\n~ 1.00\nnc: No route to host\n= 1\n~ 1.00\n").result,
  ).toBe("Could not connect")
})

it("curl is judged by seconds to connect; ones that cannot be opened are treated as not tried", () => {
  expect(
    connected(
      "@ nc\n~ 1.00\n@ curl\n~ 1.00\ncurl: (28) Operation timed out\n0.001200\n= 28\n~ 7.00\n",
    ).state,
  ).toBe("ok")
  expect(
    connected(
      "@ curl\n~ 1.00\ncurl: (7) Connection refused\n0.000000\n= 7\n~ 1.00\n",
    ).result,
  ).toBe("Refused")
  expect(
    connected(
      '@ curl\n~ 1.00\ncurl: (1) Protocol "telnet" not supported\n0.000000\n= 1\n~ 1.00\n',
    ).state,
  ).toBe("notTested")
})

it("does not say unreachable when the tool or sh is missing, cannot start, or cannot be read", () => {
  expect(connected("@ nc\n~ 1.00\n@ none\n")).toMatchObject({
    state: "notTested",
    evidence: ["This container has no nc, bash with timeout, or curl."],
  })
  expect(connected("@ nc\n~ 1.00\n").state).toBe("notTested")
  expect(
    readCheck(
      CONNECT,
      { kind: "notStarted", code: null, error: "x", noShell: true },
      [],
    ),
  ).toMatchObject({
    state: "notTested",
    evidence: ["This container has no shell (sh)."],
  })
  const stopped = { stdout: "", stderr: "", truncated: false, stopped: false }
  expect(
    readCheck(CONNECT, { kind: "stopped", reason: "timedOut", ...stopped }, []),
  ).toMatchObject({ state: "notTested" })
  expect(
    readCheck(
      CONNECT,
      { kind: "stopped", reason: "cancelled", ...stopped },
      [],
    ),
  ).toMatchObject({ state: "notRun", result: "Cancelled" })
})
