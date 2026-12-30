import { useCallback, useState } from "react"

// Sections the user set to the opposite of the default. Keys are section IDs, remembered only for
// the tab's lifetime.
export type SectionChoices = Record<string, boolean>

export interface SectionState {
  // Whether the section is open. initiallyOpen is the default when the user has not chosen.
  isOpen: (id: string, initiallyOpen?: boolean) => boolean
  setOpen: (id: string, open: boolean, initiallyOpen?: boolean) => void
  // Keeps a section that was opened because it has something to report open while this resource is
  // shown, so that the contents being read are not closed the moment a re-read returns to normal.
  keepOpen: (id: string) => void
}

// Opening and closing of detail pane sections. choices is held by the tab, so it applies to the
// same kind of section when another resource is opened. The keep-open markers are held per resource
// (per component that calls this hook).
export function useSectionState(
  choices: SectionChoices,
  onChange: (update: (choices: SectionChoices) => SectionChoices) => void,
): SectionState {
  const [kept, setKept] = useState<readonly string[]>([])
  const defaultOf = (id: string, initiallyOpen = false) =>
    initiallyOpen || kept.includes(id)
  const keepOpen = useCallback(
    (id: string) =>
      setKept((current) => (current.includes(id) ? current : [...current, id])),
    [],
  )
  return {
    isOpen: (id, initiallyOpen) => choices[id] ?? defaultOf(id, initiallyOpen),
    setOpen: (id, open, initiallyOpen) =>
      onChange(({ [id]: _, ...rest }) =>
        // When returned to the same direction as the default, discards the remembered value.
        open === defaultOf(id, initiallyOpen) ? rest : { ...rest, [id]: open },
      ),
    keepOpen,
  }
}
