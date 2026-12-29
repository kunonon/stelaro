import { expect, it } from "vitest"
import { compareVersions, isVersion, releaseOrder } from "@/adapter/out/version"
import { RELEASE_HOST, RELEASE_REPOSITORY } from "@/domain/update"
import updatesRs from "../../../../src-tauri/src/updates.rs?raw"

it("compares versions numerically per digit group, treating missing groups as 0", () => {
  expect(compareVersions("0.9.0", "0.10.0")).toBe("older")
  expect(compareVersions("1.0.0", "0.10.0")).toBe("newer")
  expect(compareVersions("0.2", "0.2.0")).toBe("equal")
})

it("treats anything unreadable as a numeric version as older", () => {
  expect(compareVersions("0.2.0-beta.1", "0.1.0")).toBe("older")
  expect(compareVersions("", "0.1.0")).toBe("older")
  expect(compareVersions("0.1.0", "abc")).toBe("older")
})

it("accepts only dot-separated numbers as a version", () => {
  for (const value of ["0", "1.0", "0.4.0", "10.20.30"]) {
    expect(isVersion(value), value).toBe(true)
  }
  for (const value of ["", "1.", ".1", "1..2", "v1.0", "1.0-beta", "１.０"]) {
    expect(isVersion(value), value).toBe(false)
  }
})

it("compares a Release tag with the current version without the leading v, not if unreadable", () => {
  expect(releaseOrder("v0.7.0", "0.6.0")).toBe("newer")
  expect(releaseOrder("0.6", "0.6.0")).toBe("equal")
  expect(releaseOrder("v0.5.9", "0.6.0")).toBe("older")
  expect(releaseOrder("v0.7.0-beta.1", "0.6.0")).toBe("unknown")
  expect(releaseOrder("nightly", "0.6.0")).toBe("unknown")
})

it("the destination of the update check shown in the UI is the same one Rust sends to", () => {
  expect(updatesRs).toContain(`"https://${RELEASE_HOST}"`)
  expect(updatesRs).toContain(`"/repos/${RELEASE_REPOSITORY}/releases/latest"`)
})
