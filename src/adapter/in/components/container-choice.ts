import { useState } from "react"
import { pickContainer } from "@/domain/overview"

// The container selected in Logs, Terminal and Files. names are the choices, preferred is the name
// from the annotation.
// It is fixed to the name first decided after the tab is opened (open). If the annotation changes
// while it is shown, the read source and send target are not silently changed.
// It is decided again only when the fixed name disappears from the choices.
// missing means the annotated name is not among the choices and a substitute was picked
// automatically. false once the user chooses.
export function useContainerChoice(
  names: readonly string[],
  preferred: string,
  open: boolean,
) {
  const [pinned, setPinned] = useState({ name: "", chosen: false })
  const picked = pickContainer(names, pinned, preferred)
  // While the choices are not read (name is empty), keep the fixed name
  if (open && picked.name !== "" && picked.name !== pinned.name)
    setPinned({ name: picked.name, chosen: false })
  return {
    ...picked,
    choose: (name: string) => setPinned({ name, chosen: true }),
  }
}
