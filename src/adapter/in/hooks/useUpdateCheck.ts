import { useEffect, useRef, useState } from "react"
import { errorMessage } from "@/domain/error-text"
import type { LatestRelease } from "@/domain/update"
import type { DesktopApi } from "@/port/desktop-api"

// at is the time of the startup check (UNIX milliseconds). null for a result checked by pressing.
export type UpdateCheck =
  | { state: "idle" }
  | { state: "checking" }
  | { state: "found"; release: LatestRelease; at: number | null }
  | { state: "failed"; reason: string; at: number | null }

// Update check. Queries only once, when pressed and at startup for users who turned it on.
// ready is whether the settings could be read. atStartup is the setting read at that time, and the
// first check after turning it on happens at the next startup.
export function useUpdateCheck(
  desktop: Pick<DesktopApi, "latestRelease" | "startupRelease">,
  { ready, atStartup }: { ready: boolean; atStartup: boolean },
) {
  const [update, setUpdate] = useState<UpdateCheck>({ state: "idle" })
  const checking = useRef(false)
  const run = (asking: Promise<UpdateCheck>) => {
    checking.current = true
    setUpdate({ state: "checking" })
    void asking
      .catch(
        (cause): UpdateCheck => ({
          state: "failed",
          reason: errorMessage(cause),
          at: null,
        }),
      )
      .then((result) => {
        checking.current = false
        setUpdate(result)
      })
  }

  const started = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: check only once when the settings are read
  useEffect(() => {
    if (!ready || started.current) return
    started.current = true
    if (!atStartup || checking.current) return
    run(
      desktop
        .startupRelease()
        .then(({ checkedAt: at, release, error }) =>
          release
            ? { state: "found", release, at }
            : { state: "failed", reason: error ?? "", at },
        ),
    )
  }, [ready])

  return {
    update,
    // The name of the new version when there is one. null when there is none or it is unknown.
    newer:
      update.state === "found" && update.release.order === "newer"
        ? update.release.tag
        : null,
    check: () => {
      if (checking.current) return
      run(
        desktop
          .latestRelease()
          .then((release) => ({ state: "found", release, at: null })),
      )
    },
  }
}
