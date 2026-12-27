// The description of the Refresh button. lastRead is the display of the last successful read time,
// omitted if not read yet.
export const refreshHint = (lastRead?: string) =>
  lastRead === undefined ? "Refresh" : `Refresh (last read ${lastRead})`
