import type { TemporaryPurpose } from "@/domain/temporary-pod"

// Names used in text. short is the short name written on buttons.
export const TEMPORARY_NAMES: Record<
  TemporaryPurpose,
  { one: string; many: string; short: string }
> = {
  "debug-copy": { one: "debug copy", many: "debug copies", short: "copy" },
  run: { one: "temporary pod", many: "temporary pods", short: "pod" },
  "node-shell": {
    one: "node shell pod",
    many: "node shell pods",
    short: "pod",
  },
  trial: { one: "trial pod", many: "trial pods", short: "pod" },
}
