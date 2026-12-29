// A short-lived notice of the changed overall zoom. The container is always drawn so that the
// announcement is delivered.
export function ZoomNotice({
  zoom,
  shown,
  error,
}: {
  zoom: number
  shown: boolean
  // Why it could not be changed. Empty if none.
  error: string
}) {
  return (
    <p
      role="status"
      className="pointer-events-none fixed inset-x-0 top-14 z-60 mx-auto w-fit max-w-[90vw] rounded-lg bg-popover px-3 py-1.5 text-sm wrap-anywhere text-popover-foreground shadow-md ring-1 ring-foreground/10 empty:hidden"
    >
      {shown &&
        (error ? `Could not change the zoom: ${error}` : `Zoom ${zoom}%`)}
    </p>
  )
}
