import { expect, it } from "vitest"
import { CURRENT_SCHEMA_VERSION } from "@/adapter/out/migrations"
import { compareVersions } from "@/adapter/out/version"
import pkg from "../../../../package.json"
import cargoLock from "../../../../src-tauri/Cargo.lock?raw"
import cargoToml from "../../../../src-tauri/Cargo.toml?raw"
import tauriConf from "../../../../src-tauri/tauri.conf.json"

// The app version is written only in src-tauri/Cargo.toml. The runtime version (getVersion) also
// comes from Cargo.toml.
// Cargo.lock is updated by builds, so whether they match is checked here.
// Loading is done with import (Vite's ?raw and JSON) so that it does not depend on where it runs.
function matchVersion(text: string, pattern: RegExp, where: string): string {
  const version = pattern.exec(text)?.[1]
  if (version === undefined) throw new Error(`version not found in ${where}`)
  return version
}

const cargoVersion = matchVersion(
  cargoToml,
  /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m,
  "src-tauri/Cargo.toml",
)

it("the stelaro version in Cargo.lock matches the version in Cargo.toml", () => {
  expect(
    matchVersion(
      cargoLock,
      /^name = "stelaro"\nversion = "([^"]+)"/m,
      "src-tauri/Cargo.lock",
    ),
  ).toBe(cargoVersion)
})

it("no version is written in tauri.conf.json and package.json", () => {
  // Writing it back would give two places for the version, and the version in tauri.conf.json would
  // take precedence over Cargo.toml.
  expect(tauriConf).not.toHaveProperty("version")
  expect(pkg).not.toHaveProperty("version")
})

it("the app version is not older than the current shape version (CURRENT_SCHEMA_VERSION)", () => {
  // If older, current-shape files would be written claiming an old version.
  // When the steps and CURRENT_SCHEMA_VERSION are raised, raise the release version to at least the
  // same version.
  expect(compareVersions(cargoVersion, CURRENT_SCHEMA_VERSION)).not.toBe(
    "older",
  )
})
