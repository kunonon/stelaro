import { createContext } from "react"
import type { SectionState } from "@/adapter/in/hooks/useSectionState"

// Section open state. The detail pane distributes it with a Provider.
export const SectionStateContext = createContext<SectionState>({
  isOpen: (_, initiallyOpen = false) => initiallyOpen,
  setOpen: () => {},
  keepOpen: () => {},
})
