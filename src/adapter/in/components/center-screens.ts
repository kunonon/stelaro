import { GlobeIcon, MapIcon, PackageIcon } from "@/adapter/in/ui/icons"
import type { TabView } from "@/domain/tabs"

// Screens shown in the center in place of the list. hosts and helm are not restored on the next
// launch, so they are not part of the values saved in settings (TAB_VIEWS).
export type CenterScreen = Exclude<TabView, "list"> | "hosts" | "helm"

// Screens listed at the top of the left list, in the order written.
// To add one, add a line each to CenterScreen, here and centerScreens in App.tsx (forgetting one
// fails the type check).
export const CENTER_SCREENS: Record<
  CenterScreen,
  { label: string; Icon: typeof MapIcon }
> = {
  map: { label: "Cluster Map", Icon: MapIcon },
  hosts: { label: "Published Hosts", Icon: GlobeIcon },
  helm: { label: "Helm Releases", Icon: PackageIcon },
}
