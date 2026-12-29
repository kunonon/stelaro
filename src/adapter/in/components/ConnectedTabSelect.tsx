import type { ComponentProps } from "react"
import { NativeSelect, NativeSelectOption } from "@/adapter/in/ui/native-select"
import { accessText, type WriteAccess } from "@/domain/write-access"

// One connected tab.
export interface ConnectedTab {
  // ID of the tab.
  id: string
  // Connection name (full text; with a distinguishing mark if there are tabs of the same name).
  name: string
  // Writable scope. null if not read.
  access: WriteAccess | null
}

// Field for choosing a connected tab. The user of the component provides the name (label or
// aria-label). If the chosen tab is closed, do not appear to select another tab; ask to choose
// again.
export function ConnectedTabSelect({
  tabs,
  value,
  onChange,
  ...props
}: Omit<
  ComponentProps<typeof NativeSelect>,
  "value" | "onChange" | "children" | "multiple"
> & {
  tabs: readonly ConnectedTab[]
  // ID of the selected tab. null if none is selected.
  value: string | null
  onChange: (tabId: string) => void
}) {
  const selected = tabs.some((tab) => tab.id === value) ? value : null
  return (
    <NativeSelect
      value={selected ?? ""}
      onChange={(event) => onChange(event.currentTarget.value)}
      {...props}
    >
      {selected === null && (
        <NativeSelectOption value="" disabled>
          {tabs.length === 0 ? "No connected tabs" : "Select a connected tab"}
        </NativeSelectOption>
      )}
      {tabs.map((tab) => (
        <NativeSelectOption key={tab.id} value={tab.id}>
          {`${tab.name} (${tab.access ? accessText(tab.access) : "Unknown"})`}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  )
}
