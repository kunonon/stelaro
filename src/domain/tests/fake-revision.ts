import type { Revision } from "@/domain/rollout"

// A test revision. Its name and uid are the same as key.
export const fakeRevision = (
  key: string,
  number: number,
  rest: Partial<Revision> = {},
): Revision => ({
  key,
  label: String(number),
  number,
  images: [],
  available: null,
  name: key,
  uid: key,
  created: "2026-12-23T00:00:00Z",
  changeCause: "",
  template: {},
  ...rest,
})
