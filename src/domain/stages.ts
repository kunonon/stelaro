import type { RelatedRef } from "@/domain/resource"

// Values for sections that list stages (Issuance, Scrape path, Trace). unreached means an earlier
// stage is broken and it has not got there yet.
export type StageState = "done" | "waiting" | "failed" | "unknown" | "unreached"

export interface StageItem {
  key: string
  label: string
  // The evidence resource. null if there is nothing to open.
  target: RelatedRef | null
  state: StageState
  text: string
  reasons: string[]
  // The time of the verb. Empty if none.
  since: string
  verb: string
}

export interface Stage {
  id: string
  title: string
  state: StageState
  // The stage's own text. Empty when the items convey it.
  text: string
  notes: string[]
  items: StageItem[]
}

export interface Stages {
  stages: Stage[]
  // The id of the stopped (failed or waiting) stage. null if not stopped or only undecidable stages
  // exist.
  stuck: string | null
}

// Text for stages undecidable because an earlier stage is.
export const dependsOnNote = (title: string) =>
  `Depends on the ${title}, which could not be determined`

const WORST: readonly StageState[] = [
  "failed",
  "waiting",
  "unknown",
  "unreached",
  "done",
]

// Stage state decided from the items in the stage. done if empty.
export const worstState = (states: readonly StageState[]): StageState =>
  WORST.find((state) => states.includes(state)) ?? "done"
