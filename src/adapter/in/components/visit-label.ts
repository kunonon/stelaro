import { CENTER_SCREENS } from "@/adapter/in/components/center-screens"
import { DETAIL_TABS } from "@/adapter/in/components/detail-tabs"
import type { Place } from "@/adapter/in/hooks/place"
import { refLabel } from "@/domain/resource"

// The name of the place being viewed. Shown on the back and forward buttons.
export function visitLabel({ view, search, detail }: Place): string {
  if (detail) {
    const tab = detail.tab ?? "overview"
    const { label } = DETAIL_TABS.find(({ value }) => value === tab) ?? {}
    return tab === "overview" || !label
      ? refLabel(detail.target)
      : `${refLabel(detail.target)} (${label})`
  }
  if (view !== null && view !== "list") return CENTER_SCREENS[view].label
  return search?.trim() || "the list"
}
