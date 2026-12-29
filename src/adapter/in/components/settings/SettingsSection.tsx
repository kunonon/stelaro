import { type ReactNode, useId } from "react"

// The sections of Global Settings. Only sections with content are listed, in this order (sections
// that do not exist yet are not drawn).
export type SettingsSectionTitle =
  | "Appearance"
  | "Connections"
  | "Debug"
  | "Links"
  | "About"

// The section frame. Put the content in components/settings/<topic>.tsx and add one line to
// GlobalSettings.tsx.
export function SettingsSection({
  title,
  children,
}: {
  title: SettingsSectionTitle
  children: ReactNode
}) {
  const titleId = useId()
  return (
    <section aria-labelledby={titleId} className="flex flex-col gap-3">
      <h2
        id={titleId}
        className="text-xs font-semibold text-muted-foreground uppercase"
      >
        {title}
      </h2>
      {children}
    </section>
  )
}
