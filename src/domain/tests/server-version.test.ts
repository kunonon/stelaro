import { expect, it } from "vitest"
import { isAtLeast, shortVersion } from "@/domain/server-version"

const version = (gitVersion: string, minor = "33") => ({
  gitVersion,
  major: "1",
  minor,
})

it.each([
  ["v1.33.4", "v1.33.4"],
  ["v1.33.4-gke.1036000", "v1.33.4"],
  ["v1.37.3+k3s1", "v1.37.3"],
  ["v1.33.4-eks-3abbec1", "v1.33.4"],
  ["", "v1.33"],
  ["custom", "custom"],
])("omits the distributor suffix on the connection line: %s", (full, short) => {
  expect(shortVersion(version(full))).toBe(short)
})

it("compares minor as a number even with a trailing +", () => {
  expect(isAtLeast(version("v1.33.4", "33+"), 33)).toBe(true)
  expect(isAtLeast(version("v1.33.4", "33+"), 35)).toBe(false)
  // If unreadable, say neither.
  expect(isAtLeast(version("v1", ""), 35)).toBeNull()
  expect(isAtLeast(null, 35)).toBeNull()
})
