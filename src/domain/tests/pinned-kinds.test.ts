import { expect, it } from "vitest"
import {
  movePin,
  pinnedOf,
  togglePin,
  uncheckedPins,
} from "@/domain/pinned-kinds"
import { RESOURCE_KINDS } from "@/domain/resource"

const PINNED = ["cert-manager.io/certificates", "/pods", "apps/deployments"]

it("hides kinds the connection lacks, keeping them in settings even when reordered", () => {
  const shown = pinnedOf(PINNED, RESOURCE_KINDS).map((kind) => kind.plural)
  expect(shown).toEqual(["pods", "deployments"])
  expect(
    movePin(PINNED, ["/pods", "apps/deployments"], "apps/deployments", -1),
  ).toEqual(["cert-manager.io/certificates", "apps/deployments", "/pods"])
  expect(movePin(PINNED, ["/pods", "apps/deployments"], "/pods", -1)).toEqual(
    PINNED,
  )
  expect(togglePin(PINNED, "/pods")).toEqual([
    "cert-manager.io/certificates",
    "apps/deployments",
  ])
})

it("says only pins of unreadable groups could not be checked", () => {
  const failed = [{ groupVersion: "cert-manager.io/v1", reason: "forbidden" }]
  expect(uncheckedPins(PINNED, RESOURCE_KINDS, failed, false)).toEqual([
    "certificates (cert-manager.io)",
  ])
  expect(uncheckedPins(PINNED, RESOURCE_KINDS, [], false)).toEqual([])
  expect(uncheckedPins(PINNED, RESOURCE_KINDS, [], true)).toEqual([
    "certificates (cert-manager.io)",
  ])
})
