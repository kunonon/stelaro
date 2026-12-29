import { expect, it } from "vitest"
import { emptyCluster, type SavedCluster } from "@/domain/saved-cluster"
import {
  DEFAULT_SETTINGS,
  isTheme,
  RECENT_TARGETS_LIMIT,
  type Settings,
  THEMES,
  tidySettings,
} from "@/domain/settings"
import type { ConnectionTarget } from "@/domain/tabs"

it("THEMES lists only stored values in option order, and isTheme rejects UI names", () => {
  expect(THEMES).toEqual(["system", "light", "dark"])
  for (const theme of THEMES) {
    expect(isTheme(theme)).toBe(true)
  }
  expect(isTheme("Dark")).toBe(false)
  expect(isTheme(undefined)).toBe(false)
})

const target = (context: string, fingerprint = "fp"): ConnectionTarget => ({
  source: { kind: "default" },
  context,
  fingerprint,
  awsProfile: null,
})
const cluster = (context: string): SavedCluster => ({
  ...emptyCluster({ context, server: "https://a" }),
  namespaces: ["a"],
})

it("tidySettings drops later duplicates, pasted recent targets, old ones over the limit and empty clusters", () => {
  const contexts = ["a", "b", "c", "d", "e", "f"]
  const tidied = tidySettings({
    ...DEFAULT_SETTINGS,
    savedSearches: [
      { name: "x", query: "1" },
      { name: "x", query: "2" },
    ],
    pinnedKinds: ["/pods", "/services", "/pods"],
    collapsedCategories: ["storage", "storage"],
    recentTargets: [
      { ...target("pasted"), source: { kind: "text" } },
      target("a", "new"),
      // Do not list the same cluster whose only difference is a replaced token.
      ...contexts.map((context) => target(context, "old")),
    ],
    clusters: [
      emptyCluster({ context: "dev", server: "https://a" }),
      cluster("dev"),
      { ...cluster("dev"), namespaces: ["b"] },
      { ...cluster("prod"), namespaces: ["b", "b"] },
    ],
    debugImages: ["busybox", "alpine", "busybox"],
  })
  expect(tidied).toEqual({
    ...DEFAULT_SETTINGS,
    savedSearches: [{ name: "x", query: "1" }],
    pinnedKinds: ["/pods", "/services"],
    collapsedCategories: ["storage"],
    recentTargets: [
      target("a", "new"),
      ...["b", "c", "d", "e"].map((context) => target(context, "old")),
    ],
    clusters: [cluster("dev"), { ...cluster("prod"), namespaces: ["b"] }],
    debugImages: ["busybox", "alpine"],
  })
  expect(tidied.recentTargets).toHaveLength(RECENT_TARGETS_LIMIT)
})

it("tidySettings returns the same array for fields with nothing to remove", () => {
  const settings: Settings = {
    ...DEFAULT_SETTINGS,
    savedSearches: [{ name: "x", query: "1" }],
    pinnedKinds: ["/pods"],
    recentTargets: [target("a")],
    clusters: [cluster("dev")],
  }
  const tidied = tidySettings(settings)
  for (const key of Object.keys(settings) as (keyof Settings)[]) {
    expect(tidied[key]).toBe(settings[key])
  }
})
