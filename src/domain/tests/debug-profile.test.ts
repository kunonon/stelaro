import { expect, it } from "vitest"
import {
  definedUser,
  parseUserId,
  securityContextOf,
  volumeMountsOf,
} from "@/domain/debug-profile"

it("securityContext per profile matches kubectl debug, with the user ID added as a supplement", () => {
  expect(securityContextOf("general", null)).toEqual({
    capabilities: { add: ["SYS_PTRACE"] },
  })
  expect(securityContextOf("baseline", null)).toBeNull()
  expect(securityContextOf("baseline", 0)).toEqual({ runAsUser: 0 })
  expect(securityContextOf("restricted", 1000)).toEqual({
    allowPrivilegeEscalation: false,
    capabilities: { drop: ["ALL"] },
    runAsNonRoot: true,
    runAsUser: 1000,
    seccompProfile: { type: "RuntimeDefault" },
  })
  expect(securityContextOf("netadmin", null)).toEqual({
    capabilities: { add: ["NET_ADMIN", "NET_RAW"] },
  })
  expect(securityContextOf("sysadmin", null)).toEqual({ privileged: true })
})

it("accepts only integer user IDs from 0 to 2147483647, and refuses 0 with restricted", () => {
  expect(parseUserId(" ", "general")).toEqual({ userId: null, error: "" })
  expect(parseUserId(" 1000 ", "restricted")).toEqual({
    userId: 1000,
    error: "",
  })
  expect(parseUserId("0", "general").userId).toBe(0)
  expect(parseUserId("0", "restricted").error).toContain("cannot run as root")
  for (const written of ["-1", "1.5", "1e3", "root", "2147483648"])
    expect(parseUserId(written, "general").error).toContain("Enter a user ID")
})

const pod = {
  spec: {
    securityContext: { runAsUser: 2000 },
    containers: [
      {
        name: "app",
        volumeMounts: [
          {
            name: "data",
            mountPath: "/data",
            mountPropagation: "Bidirectional",
          },
          { name: "conf", mountPath: "/etc/app.conf", subPath: "app.conf" },
          { name: "logs", mountPath: "/logs", subPathExpr: "$(POD_NAME)" },
          { name: "certs", mountPath: "/certs", readOnly: true },
        ],
      },
      { name: "side", securityContext: { runAsUser: 0 } },
    ],
  },
}

it("adds mounts at the same paths, excluding subPath and subPathExpr ones but keeping their names", () => {
  const { mounts, skipped } = volumeMountsOf(pod, "app")
  expect(mounts).toEqual([
    { name: "data", mountPath: "/data" },
    { name: "certs", mountPath: "/certs", readOnly: true },
  ])
  expect(skipped.map(({ name }) => name)).toEqual(["conf", "logs"])
})

it("reads the defined user ID from the container, then the Pod", () => {
  expect(definedUser(pod, "side")).toBe(0)
  expect(definedUser(pod, "app")).toBe(2000)
  expect(definedUser({ spec: { containers: [] } }, "app")).toBeNull()
})
