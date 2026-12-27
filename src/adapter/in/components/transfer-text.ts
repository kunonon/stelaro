import type { TransferState } from "@/adapter/in/hooks/transfer-run"
import type { TransferItem } from "@/adapter/in/hooks/transfer-store"
import { shownName } from "@/domain/container-folder"
import { formatByteProgress } from "@/domain/format"
import { plural } from "@/domain/plural"

const MAY_REMAIN = "Files already extracted may remain in the container."

// The text of transfer status. destination is the destination folder.
export function transferText(
  transfer: TransferState,
  destination: string,
): string {
  const upload = transfer.direction === "upload"
  switch (transfer.status) {
    case "idle":
    // While asking, the question bar shows the text
    case "confirming":
      return ""
    case "running":
      // When uploading, the first notice arrives after the archive is built locally and its size is
      // fixed. Until then total is null.
      if (upload && transfer.total === null) return "Preparing upload…"
      return `${upload ? "Uploading" : "Downloading"}… ${formatByteProgress(transfer.bytes, transfer.total)}`
    case "done":
      return upload
        ? `Uploaded to ${shownName(transfer.path ?? destination)}`
        : `Saved to ${transfer.path ?? "the chosen folder"}`
    case "failed":
      // After sending started (after the size was fixed), a partially written file can remain
      return upload && transfer.total !== null
        ? `Upload failed: ${transfer.error}\n${MAY_REMAIN}`
        : `${upload ? "Upload" : "Download"} failed: ${transfer.error}`
    case "cancelled":
      // On upload, what was already extracted in the container is not removed. The working file on
      // download is deleted locally.
      return upload ? `Upload cancelled. ${MAY_REMAIN}` : "Download cancelled"
  }
}

// The text for the target of one transfer
export const transferSubject = ({ state, path }: TransferItem): string =>
  `${state.direction === "upload" ? "Upload to" : "Download of"} ${shownName(path)}`

// The text of background transfer counts. Counted per outcome; failures and cancellations are not
// included in finished.
export function transferCounts(transfers: readonly TransferItem[]): string {
  const count = (...wanted: TransferState["status"][]) =>
    transfers.filter(({ state }) => wanted.includes(state.status)).length
  const parts = (
    [
      [count("running"), "running"],
      [count("failed"), "failed"],
      [count("cancelled"), "cancelled"],
      [count("done"), "finished"],
    ] as const
  ).filter(([size]) => size > 0)
  return parts.length === 1
    ? `${plural(parts[0][0], "file transfer")} ${parts[0][1]}`
    : `File transfers: ${parts.map(([size, word]) => `${size} ${word}`).join(", ")}`
}
