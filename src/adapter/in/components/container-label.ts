// The names in the container select and the text shown when the default container could not be
// selected. The same in Logs, Terminal and Files.

// The name of a choice. The value stays the name.
export function containerLabel(
  name: string,
  {
    ephemeral = false,
    sidecar = false,
    isDefault = false,
  }: { ephemeral?: boolean; sidecar?: boolean; isDefault?: boolean },
): string {
  const kind = ephemeral ? " (ephemeral)" : sidecar ? " (sidecar)" : ""
  return `${name}${kind}${isDefault ? " (default)" : ""}`
}

// The text when the annotated name is not among the choices. If it points to an ordinary init
// container, it is absent from the terminal and Files choices, so the text does not say "not in the
// Pod".
export function missingDefaultNote(
  preferred: string,
  selected: string,
): string {
  return `The kubectl.kubernetes.io/default-container annotation names "${preferred}", which is not available here. "${selected}" is selected instead.`
}
