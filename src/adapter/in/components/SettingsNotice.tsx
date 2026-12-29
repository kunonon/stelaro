import { Button } from "@/adapter/in/ui/button"
import { errorText } from "@/domain/error-text"

interface SettingsNoticeProps {
  loadError: string
  // Location of the settings file. Empty if unknown, and the open-folder button is not shown.
  filePath: string
  // Reading itself failed. The content may be intact, so offer re-reading rather than rewriting.
  unreadable: boolean
  saveError: string
  // Location of the file backed up by Reset settings. Not reported if undefined. If null, the
  // settings file disappeared before rewriting and nothing was backed up, so report that.
  backupPath?: string | null
  // Why the folder could not be opened.
  revealError: string
  onReset: () => void
  onRetry: () => void
  onShowInFolder: (path: string) => void
  onDismissBackup: () => void
}

// Band reporting that the settings file could not be read or saved, or was backed up for rewriting.
// Nothing is shown if there is no problem. A rejected file has not been overwritten, so the user
// decides whether to rewrite it. When reading itself failed, rewriting is not offered (so as not to
// erase a file that should be readable).
export function SettingsNotice({
  loadError,
  filePath,
  unreadable,
  saveError,
  backupPath,
  revealError,
  onReset,
  onRetry,
  onShowInFolder,
  onDismissBackup,
}: SettingsNoticeProps) {
  if (!loadError && !saveError && backupPath === undefined) return null

  const revealText = revealError
    ? ` Could not open the folder: ${revealError}`
    : ""
  // Failure messages from the Rust side start lowercase, so capitalize them as sentence starts.
  const reason = errorText(loadError)
  // For a failure of reading itself, the Rust text includes the location, so do not show it twice.
  const fileText = filePath && !unreadable ? ` File: ${filePath}.` : ""
  const resetText = unreadable
    ? ""
    : " Reset settings keeps a copy of the current file."

  return (
    <>
      {(loadError || saveError) && (
        <div
          role="alert"
          className="flex items-center gap-3 border-b bg-destructive/10 px-3 py-1.5 text-sm text-destructive"
        >
          <p className="min-w-0 break-words">
            {loadError &&
              `Could not load settings. ${reason}.${fileText} Using defaults; changes will not be saved.${resetText} `}
            {/* If Reset settings after a failed read also fails, show both. */}
            {saveError && `Could not save settings: ${saveError}`}
            {loadError && revealText}
          </p>
          {loadError && (
            <div className="ml-auto flex shrink-0 gap-2">
              {filePath && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onShowInFolder(filePath)}
                >
                  Show in folder
                </Button>
              )}
              <Button
                variant="outline"
                size="sm"
                onClick={unreadable ? onRetry : onReset}
              >
                {unreadable ? "Retry" : "Reset settings"}
              </Button>
            </div>
          )}
        </div>
      )}
      {/* The backup notice is not a failure, so use the normal text color and do not interrupt
          announcements. */}
      {backupPath !== undefined && (
        <div
          role="status"
          className="flex items-center gap-3 border-b px-3 py-1.5 text-sm"
        >
          <p className="min-w-0 break-words">
            {backupPath === null
              ? "Settings were reset. The settings file was already gone, so there was nothing to keep a copy of."
              : `Settings were reset. The previous file was saved as ${backupPath}.${loadError ? "" : revealText}`}
          </p>
          <div className="ml-auto flex shrink-0 gap-2">
            {backupPath !== null && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => onShowInFolder(backupPath)}
              >
                Show in folder
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={onDismissBackup}>
              Dismiss
            </Button>
          </div>
        </div>
      )}
    </>
  )
}
