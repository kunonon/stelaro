import { expect, it } from "vitest"
import { DEBUG_PROFILES, securityContextOf } from "@/domain/debug-profile"
import {
  containerViolations,
  podViolations,
  securityNotice,
} from "@/domain/pod-security-level"

const enforce = (level: string) => ({
  "pod-security.kubernetes.io/enforce": level,
})

const RESTRICTED = securityContextOf("restricted", 1000)

const clean = {
  containers: [{ name: "app", securityContext: RESTRICTED }],
}

const notice = (options: Partial<Parameters<typeof securityNotice>[0]>) =>
  securityNotice({
    namespace: "shop",
    labels: null,
    error: "",
    spec: clean,
    added: null,
    ...options,
  })

it("each level determines which profile fits", () => {
  const meets = (level: "privileged" | "baseline" | "restricted") =>
    DEBUG_PROFILES.filter(
      (profile) =>
        containerViolations(level, securityContextOf(profile, 1000), {})
          .length === 0,
    )
  expect(meets("privileged")).toEqual([...DEBUG_PROFILES])
  expect(meets("baseline")).toEqual(["baseline", "restricted"])
  expect(meets("restricted")).toEqual(["restricted"])
})

it("runAsNonRoot and seccomp can also be satisfied by Pod-level settings", () => {
  const own = {
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
  }
  expect(containerViolations("restricted", own, {})).toHaveLength(2)
  expect(
    containerViolations("restricted", own, {
      runAsNonRoot: true,
      seccompProfile: { type: "RuntimeDefault" },
    }),
  ).toEqual([])
})

it("reports profiles that do not fit with the failing points", () => {
  const { warning, text } = notice({
    labels: enforce("baseline"),
    added: securityContextOf("general", null),
  })
  expect(warning).toBe(true)
  expect(text).toContain("enforces the baseline Pod Security level")
  expect(text).toContain("SYS_PTRACE")
})

it("reports that any profile may be rejected if the original Pod does not fit, even if the added container does", () => {
  const { warning, text } = notice({
    labels: enforce("restricted"),
    added: RESTRICTED,
    spec: { containers: [{ name: "app" }] },
  })
  expect(warning).toBe(true)
  expect(text).toContain("The pod itself does not meet it")
  expect(text).toContain("container app: allowPrivilegeEscalation is not false")
})

it("does not claim it will be accepted even when it fits", () => {
  const { warning, text } = notice({
    labels: enforce("restricted"),
    added: RESTRICTED,
  })
  expect(warning).toBe(false)
  expect(text).toContain("other admission rules can still refuse it")
})

it("writes that it cannot decide when the label is unreadable, missing or unknown", () => {
  for (const options of [
    { error: "namespaces is forbidden" },
    { labels: {} },
    { labels: enforce("strict") },
  ])
    expect(notice(options).text).toContain("cannot be determined")
})

it("also looks at Pod-level host namespaces, volume types and host ports", () => {
  const spec = {
    hostNetwork: true,
    volumes: [
      { name: "node", hostPath: { path: "/" } },
      { name: "nfs", nfs: { server: "nas" } },
    ],
    containers: [
      {
        name: "app",
        ports: [{ containerPort: 80, hostPort: 80 }],
        securityContext: RESTRICTED,
      },
    ],
  }
  expect(podViolations("baseline", spec)).toEqual([
    "hostNetwork is true",
    "volume node is not an allowed type",
    "container app: it uses a host port",
  ])
  expect(podViolations("restricted", spec)).toContain(
    "volume nfs is not an allowed type",
  )
  expect(podViolations("privileged", spec)).toEqual([])
})
