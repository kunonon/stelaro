import { useClusterPicker } from "@/adapter/in/hooks/useClusterPicker"

// The cluster picker hook, shaped to read and write by context name when there is one load source.
// Used so that tests do not copy how candidate IDs are built.
export function useNamedPicker(...args: Parameters<typeof useClusterPicker>) {
  const picker = useClusterPicker(...args)
  const named = (name: string) =>
    picker.choices.find(({ context }) => context.name === name)
  return {
    ...picker,
    contexts: picker.choices.map(({ context }) => context),
    selected:
      picker.choices.find(({ id }) => id === picker.selected)?.context.name ??
      "",
    select: (name: string) => picker.select(named(name)?.id ?? name),
  }
}
