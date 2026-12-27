import { type ComponentProps, type ReactNode, useId } from "react"
import { DebugImages } from "@/adapter/in/components/settings/DebugImages"
import { Links } from "@/adapter/in/components/settings/Links"
import { SettingsSection } from "@/adapter/in/components/settings/SettingsSection"
import { TerminalAppSelect } from "@/adapter/in/components/settings/TerminalAppSelect"
import { ZoomSelect } from "@/adapter/in/components/settings/ZoomSelect"
import { ThemeSelect } from "@/adapter/in/components/ThemeSelect"
import type { ConsoleWindowCapability } from "@/adapter/in/hooks/useConsoleWindowSync"
import { Checkbox } from "@/adapter/in/ui/checkbox"
import type { SavedLink, Theme } from "@/domain/settings"

// Content of the settings tab. Shows app-wide settings that apply to every cluster tab. The
// sections are Appearance, Connections, Debug, Links, and About. Sections with no content are not
// placed.
export function GlobalSettings({
  theme,
  onThemeChange,
  zoom,
  hideConsoleWindows,
  consoleWindowCapability,
  consoleWindowSyncError,
  onHideConsoleWindowsChange,
  terminal,
  debugImages,
  onDebugImagesChange,
  links,
  onLinksChange,
  about,
}: {
  theme: Theme
  onThemeChange: (theme: Theme) => void
  // App-wide zoom.
  zoom: ComponentProps<typeof ZoomSelect>
  hideConsoleWindows: boolean
  // Whether it can be switched on this OS. The item is shown on every OS, and only Windows can
  // switch it.
  consoleWindowCapability: ConsoleWindowCapability
  // Reason while the value could not be delivered to the implementation and is being resent. Empty
  // if delivered.
  consoleWindowSyncError: string
  onHideConsoleWindowsChange: (hide: boolean) => void
  // Terminal app opened by Open in Terminal.
  terminal: ComponentProps<typeof TerminalAppSelect>
  // Images used for Debug. The first is the default.
  debugImages: readonly string[]
  onDebugImagesChange: (make: (latest: string[]) => string[]) => void
  // External screens opened from resources.
  links: readonly SavedLink[]
  onLinksChange: (make: (latest: SavedLink[]) => SavedLink[]) => void
  // The About section.
  about: ReactNode
}) {
  const consoleWindowsId = useId()
  const consoleWindowsHintId = useId()
  // Reason it cannot be pressed. Shown as visible text below the description (not only in a
  // Tooltip).
  const unavailableReason =
    consoleWindowCapability.status === "unavailable"
      ? "Only available on Windows."
      : consoleWindowCapability.status === "failed"
        ? `Could not check whether this can be changed: ${consoleWindowCapability.error}`
        : ""
  return (
    // relative keeps the screen-reader-only elements inside (absolutely positioned) within the
    // frame's scroll. Without it, the whole window scrolls.
    <div className="relative flex max-w-2xl flex-col gap-6 p-6">
      <h1 className="font-heading text-lg font-semibold">Global Settings</h1>
      <SettingsSection title="Appearance">
        <div className="flex items-center justify-between gap-6 rounded-lg border px-4 py-3">
          <div>
            <p className="text-sm font-medium">Theme</p>
            <p className="text-xs text-muted-foreground">
              Colors of the whole app
            </p>
          </div>
          <ThemeSelect theme={theme} onChange={onThemeChange} />
        </div>
        <ZoomSelect {...zoom} />
      </SettingsSection>
      <SettingsSection title="Connections">
        <div className="flex items-center justify-between gap-6 rounded-lg border px-4 py-3">
          <div>
            <label htmlFor={consoleWindowsId} className="text-sm font-medium">
              Hide console windows of credential plugins
            </label>
            {/* The description and the reason it cannot be pressed are announced as the checkbox
                description. */}
            <div id={consoleWindowsHintId}>
              <p className="text-xs text-muted-foreground">
                Plugins in the kubeconfig, such as kubelogin or aws, open a
                console window each time they run. Messages they print, such as
                device codes, appear while connecting either way. When a plugin
                runs again later to renew a token, this app does not show its
                messages. If it waits for a login, use Reconnect to see them.
                Plugins that read input from the console need the window.
              </p>
              <p className="text-xs text-muted-foreground">
                Applies the next time a plugin runs.
              </p>
              {unavailableReason && (
                <p className="text-xs text-muted-foreground">
                  {unavailableReason}
                </p>
              )}
              {consoleWindowSyncError && (
                <p className="text-xs text-destructive">
                  {`Could not apply this setting: ${consoleWindowSyncError}. Retrying.`}
                </p>
              )}
            </div>
          </div>
          <Checkbox
            id={consoleWindowsId}
            aria-describedby={consoleWindowsHintId}
            checked={hideConsoleWindows}
            disabled={consoleWindowCapability.status !== "available"}
            onChange={(event) =>
              onHideConsoleWindowsChange(event.target.checked)
            }
          />
        </div>
        <TerminalAppSelect {...terminal} />
      </SettingsSection>
      <DebugImages images={debugImages} onChange={onDebugImagesChange} />
      <Links links={links} onChange={onLinksChange} />
      {about}
    </div>
  )
}
