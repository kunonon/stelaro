import { useEffect, useRef, useState } from "react"
import type { AutoConnect } from "@/adapter/in/hooks/useSession"
import type {
  ClusterConnection,
  ContextList,
  FolderContexts,
  KubeconfigSource,
  KubeconfigSourceKind,
} from "@/domain/cluster"
import { type ClusterChoice, choicesOf } from "@/domain/cluster-choices"
import {
  appendOutput,
  ConnectFailed,
  type ConnectFailure,
  commandFailed,
  connectFailureOf,
  NO_OUTPUT,
} from "@/domain/connect-failure"
import { errorText } from "@/domain/error-text"
import { isLaunched, type LaunchRequest, launchTarget } from "@/domain/launch"
import type { Settings } from "@/domain/settings"
import {
  type ConnectionTarget,
  type SavedSource,
  savedSourceOf,
} from "@/domain/tabs"
import type { ClusterApi, ConnectProof } from "@/port/cluster-api"
import type { DesktopApi } from "@/port/desktop-api"

type PickerApi = Pick<
  ClusterApi,
  | "listContexts"
  | "listRestoredContexts"
  | "listFolderContexts"
  | "listAwsProfiles"
  | "connect"
  | "waitUntilReachable"
  | "disconnect"
>

// The connection target to restore for a tab restored from the last launch.
// forget is called when the user cancels the automatic connection. It removes the saved digest so
// that the next launch does not connect automatically.
export interface PickerRestore {
  target: ConnectionTarget
  forget: () => void
}

// The picker's source. A folder only collects candidates, and the selected context is connected
// with its file as the source.
export type PickerMode = KubeconfigSourceKind | "folder"

// Where candidates are read from. A folder's seal is the mark saved in the settings file, and null
// for a folder the user just chose.
type Origin =
  | KubeconfigSource
  | { kind: "folder"; path: string; seal: string | null }

// The previously chosen folder. Saved in the settings file so a reopened picker need not choose it
// again.
export interface PickerFolder {
  saved: Settings["kubeconfigFolder"]
  remember: (folder: { path: string; seal: string | null }) => void
}

// The connection target to select after reading candidates. If auto, it is restored from the last
// launch and connected automatically if it can be verified.
// If target is null, none is selected (the user chooses again).
interface Pending {
  target: ConnectionTarget | null
  auto: boolean
}

// Values for connecting to one target. The same values are passed to connect and to the
// wait-for-reachability request.
interface Candidate {
  source: KubeconfigSource
  context: string
  awsProfile: string | null
  // The value Rust compares with the re-read kubeconfig
  proof: ConnectProof
  // The digest and source seal saved for the next launch once connected
  fingerprint: string | null
  seal: string | null
}

const pastedNotice = (context: string) =>
  `The pasted kubeconfig of the last session was not saved. Paste it again to connect to "${context}".`

const unreadableNotice = (context: string) =>
  `Could not restore "${context}" from the last session.`

const unsealedNotice = (context: string) =>
  `The kubeconfig file of the last session could not be confirmed, so it was not read. Choose the file again to connect to "${context}".`

const recentUnsealedNotice = (context: string) =>
  `The kubeconfig file of "${context}" could not be confirmed, so it was not read. Choose the file again to connect.`

const FOLDER_UNSEALED =
  "The folder you chose before could not be confirmed, so it was not read. Choose the folder again."

const wslUnsealedNotice = (context: string) =>
  `The WSL distribution of "${context}" could not be confirmed, so it was not read. Choose WSL and the distribution again to connect.`

const launchMissingNotice = (context: string) =>
  `The context "${context}" given on the command line is not in the kubeconfig. Choose another cluster.`

const awsProfileNotice = (context: string, profile: string) =>
  `"${context}" was saved with the AWS profile "${profile}", but the kubeconfig now sets a profile itself or no longer runs aws, so "${profile}" is not used. Check the command and connect.`

const changedNotice = (context: string) =>
  `"${context}" changed in the kubeconfig since the last session, so it was not connected automatically. Check the cluster and its credentials, then connect.`

const shownChangedNotice = (context: string) =>
  `"${context}" changed in the kubeconfig after it was loaded, so nothing was run. The contexts were loaded again. Check the cluster and its credentials, then connect.`

// Compares the target to restore with the current candidates. Returns null if it may connect
// automatically, or the reason to show the user if it must stop.
// If not auto (chosen from recent targets), the digest is not looked at (the user checks the shown
// command and connects manually).
// This is an advance decision for showing a reason; the guard is in Rust (on automatic connect,
// compares the digest with the re-read kubeconfig).
function restoreNoticeOf(
  target: ConnectionTarget,
  found: ContextList,
  auto: boolean,
): string | null {
  const { context } = target
  if (auto && found.missing !== null) return unreadableNotice(context)
  const now = found.contexts.find((candidate) => candidate.name === context)
  if (!now) {
    return `The context "${context}"${auto ? " from the last session" : ""} is no longer in the kubeconfig.`
  }
  if (target.awsProfile !== null && !now.acceptsAwsProfile) {
    return awsProfileNotice(context, target.awsProfile)
  }
  if (!auto) return null
  const fingerprint = now.fingerprint ?? null
  // No key, the key was recreated in this launch (cannot be compared with the previous digest), or
  // automatic connection was canceled in the last launch
  if (target.fingerprint === null || fingerprint === null || found.keyRenewed) {
    return `"${context}" from the last session was not connected automatically. Check the command and connect.`
  }
  // The candidate's digest does not include the profile, so tabs with a saved profile are compared
  // by Rust on connect
  if (target.awsProfile === null && target.fingerprint !== fingerprint)
    return changedNotice(context)
  return null
}

// Separates the sources to restore before reading.
// A paste cannot be read because its body is not saved. Files and WSL without a seal cannot be
// verified, so they are not read and it starts at the default path.
function startOf(saved: SavedSource | undefined): {
  mode: KubeconfigSourceKind
  source: KubeconfigSource | null
  notice: ((context: string) => string) | null
} {
  const byDefault = {
    mode: "default",
    source: { kind: "default" },
    notice: null,
  } as const
  if (!saved) return byDefault
  switch (saved.kind) {
    case "default":
      return byDefault
    case "text":
      return { mode: "text", source: null, notice: pastedNotice }
    case "file":
      return saved.seal === null
        ? { ...byDefault, notice: unsealedNotice }
        : {
            mode: "file",
            source: { kind: "file", path: saved.path },
            notice: null,
          }
    case "wsl":
      return saved.seal === null
        ? { ...byDefault, notice: wslUnsealedNotice }
        : {
            mode: "wsl",
            source: { kind: "wsl", distribution: saved.distribution },
            notice: null,
          }
  }
}

// Candidates of the source. null if the seal does not match (not read). list is the original list
// when there is one source.
async function read(
  api: PickerApi,
  origin: Origin,
  saved: SavedSource | undefined,
): Promise<{
  choices: ClusterChoice[]
  list: ContextList | null
  folder: FolderContexts | null
} | null> {
  if (origin.kind === "folder") {
    const listing = await api.listFolderContexts(origin.path, origin.seal)
    if (listing.kind === "unsealed") return null
    const { folder } = listing
    const choices = folder.files.flatMap(({ path, name, list }) =>
      choicesOf(list, { kind: "file", path }, name),
    )
    return { choices, list: null, folder }
  }
  // Files and WSL saved in the settings file are read after Rust verifies the seal
  if ((saved?.kind === "file" || saved?.kind === "wsl") && saved.seal) {
    const restored = await api.listRestoredContexts(origin, saved.seal)
    if (restored.kind === "unsealed") return null
    const { list } = restored
    return { choices: choicesOf(list, origin), list, folder: null }
  }
  const list = await api.listContexts(origin)
  return { choices: choicesOf(list, origin), list, folder: null }
}

// State of the cluster picker. Chooses the kubeconfig source, reads connection candidates and
// connects.
// With restore (a tab restored from the last launch), starts with its source and context, and asks
// the autoConnect queue for an automatic connection only when it is verified to be the same target
// as last time. When stopped, puts the reason in restoreNotice.
export function useClusterPicker(
  api: PickerApi,
  desktop: Pick<DesktopApi, "pickKubeconfigFile" | "pickKubeconfigFolder">,
  // Connected. target is the connection target to restore on the next launch. restored means it was
  // restored automatically from the last launch (not chosen by the user now).
  onConnected: (
    connection: ClusterConnection,
    target: ConnectionTarget,
    restored: boolean,
  ) => void,
  // Called when an unused connection (tab closed or canceled mid-connect) could not be
  // disconnected.
  // This screen disappears when the tab closes, so the notice goes outside the tab.
  onDisconnectError: (context: string, cause: unknown) => void,
  // The queue that automatic connections are submitted to. Connects all tabs one at a time.
  autoConnect: AutoConnect,
  restore: PickerRestore | null = null,
  folder: PickerFolder = { saved: null, remember: () => {} },
  // The connection target passed by a launch from a terminal. Only selected; connecting waits until
  // the user presses Connect.
  launch: LaunchRequest | null = null,
) {
  // For restoring, use only the value at the time this screen was created
  const restoreAtMount = useRef(restore)
  // How to start the source to restore is decided only once, at creation
  const [start] = useState(() =>
    launch && launch.kubeconfig !== null
      ? ({
          mode: "file",
          source: { kind: "file", path: launch.kubeconfig },
          notice: null,
        } as const)
      : startOf(restore?.target.source),
  )
  // The passed connection target is selected only once, at creation
  const [launched] = useState(() => launch && launchTarget(launch))
  const [mode, setMode] = useState<PickerMode>(start.mode)
  // The source to load candidates from. File, folder and paste are null until the user specifies.
  const [source, setSource] = useState<Origin | null>(start.source)
  const [choices, setChoices] = useState<ClusterChoice[]>([])
  // Files in the read folder that did not become candidates
  const [files, setFiles] = useState<FolderContexts | null>(null)
  // The location searched when the default path had no file
  const [missing, setMissing] = useState<string | null>(null)
  // Paths listed in KUBECONFIG that were skipped because they did not exist
  const [skipped, setSkipped] = useState<string[]>([])
  // ID of the selected candidate. Empty if none.
  const [selected, setSelected] = useState("")
  const chosen = choices.find((choice) => choice.id === selected) ?? null
  // The profile passed to the aws command. Removed when the candidate changes. Held paired with the
  // candidate it was chosen for, so it is not carried over to another target even when a re-read
  // changes the selected candidate.
  const [awsProfile, setAwsProfile] = useState<{
    choice: string
    name: string | null
  } | null>(null)
  const profile =
    chosen?.context.acceptsAwsProfile && awsProfile?.choice === chosen.id
      ? awsProfile.name
      : null
  // Names in the local AWS config. Not read until the field is shown.
  const [awsProfiles, setAwsProfiles] = useState<{
    names: string[]
    error: string
  } | null>(null)
  const [loading, setLoading] = useState(start.source !== null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState("")
  // The connection failure and the target at the time
  const [failed, setFailed] = useState<{
    failure: ConnectFailure
    candidate: Candidate
  } | null>(null)
  // Checked after an auth command failure, and the API server was unreachable
  const [unreachable, setUnreachable] = useState(false)
  // Text the auth command wrote to standard error
  const [output, setOutput] = useState(NO_OUTPUT)
  // Waiting for the API server to become reachable
  const [waiting, setWaiting] = useState(false)
  // Why the target of the last launch was not connected automatically
  const [restoreNotice, setRestoreNotice] = useState(() =>
    restore && start.notice ? start.notice(restore.target.context) : "",
  )
  // The target to select once candidates arrive. Used only once on the arriving candidates (does
  // not connect twice even if StrictMode runs the effect twice).
  const pending = useRef<Pending | null>(
    restore !== null && start.notice === null
      ? { target: restore.target, auto: true }
      : launched && { target: launched, auto: false },
  )
  // Number of times candidates are re-read from the same source. Advanced when the kubeconfig
  // changed after reading, on a manual connect.
  const [reloads, setReloads] = useState(0)
  // The reason shown when re-read candidates arrive. error is cleared at read start, so it is shown
  // after arrival.
  const reloadNotice = useRef("")
  // Number of the automatic connection request. Advanced on changing the source or context,
  // connecting manually, canceling or closing the tab, so that the request waiting in the queue
  // does not run.
  const autoTicket = useRef(0)
  // Removes the running automatic connection from the queue. Called on cancel and on closing the
  // tab, so that a non-stopping exec does not block later tabs.
  const releaseAuto = useRef<(() => void) | null>(null)
  // Whether the running automatic connection is restored from the last launch. Canceling an
  // automatic connection after waiting does not remove the saved digest.
  const restoring = useRef(false)
  // Cancels the running connection or wait-for-reachability request. Only one runs at a time.
  const running = useRef<AbortController | null>(null)
  const abortRunning = () => {
    running.current?.abort()
    running.current = null
  }
  const stopAuto = () => {
    autoTicket.current += 1
    releaseAuto.current?.()
    releaseAuto.current = null
  }
  // Number of the current attempt. Advanced on cancel, to tell a canceled attempt's result from
  // later attempts.
  const attempt = useRef(0)
  // Stops the waiting automatic connection and the wait for reachability. While connecting, the UI
  // does not allow reselection, so the connection is not stopped.
  const stopWaiting = () => {
    autoTicket.current += 1
    if (connecting) return
    attempt.current += 1
    abortRunning()
    setWaiting(false)
  }

  // Held to know, when the connection finishes, whether the tab was closed mid-connect
  const mounted = useRef(true)
  // biome-ignore lint/correctness/useExhaustiveDependencies: stopAuto uses only refs
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      stopAuto()
      // Do not leave unused auth commands behind
      abortRunning()
    }
  }, [])

  // biome-ignore lint/correctness/useExhaustiveDependencies: the restore decision and automatic connection request use only refs and values from creation
  useEffect(() => {
    if (!source) return
    // A previous load's result arriving after switching sources is discarded
    let stale = false
    // Take the number before reading, so that if the user touched something while reading (started
    // searching for a target and so on), it does not connect automatically after reading
    const ticket = autoTicket.current
    setLoading(true)
    setError("")
    setFailed(null)
    read(api, source, pending.current?.target?.source).then(
      (found) => {
        if (stale) return
        const waited = pending.current
        pending.current = null
        if (found === null) {
          // Not read if the seal does not match. A folder is chosen again, and a file starts at the
          // default path's picker.
          if (source.kind === "folder") {
            setRestoreNotice(FOLDER_UNSEALED)
            setSource(null)
            setLoading(false)
            return
          }
          if (waited?.target) {
            const { context } = waited.target
            setRestoreNotice(
              source.kind === "wsl"
                ? wslUnsealedNotice(context)
                : waited.auto
                  ? unsealedNotice(context)
                  : recentUnsealedNotice(context),
            )
            // Do not preselect another target in place of the one the user chose
            if (!waited.auto) pending.current = { target: null, auto: false }
          }
          setMode("default")
          setSource({ kind: "default" })
          return
        }
        const { list } = found
        setChoices(found.choices)
        setFiles(found.folder)
        setMissing(list?.missing ?? null)
        setSkipped(list?.skipped ?? [])
        if (source.kind === "folder" && found.folder && source.seal === null)
          folder.remember({ path: source.path, seal: found.folder.seal })
        const target = waited?.target ?? null
        const saved = target
          ? found.choices.find(({ context }) => context.name === target.context)
          : undefined
        // When re-reading from the same source, keep the selected candidate if it remains (when the
        // source was changed, the selection was cleared earlier).
        // For folders and recent targets, do not preselect a substitute.
        const fallback =
          source.kind === "folder" || waited?.auto === false
            ? undefined
            : (found.choices.find(({ context }) => context.current) ??
              found.choices[0])
        setSelected((selected) =>
          found.choices.some((choice) => choice.id === selected)
            ? selected
            : ((saved ?? fallback)?.id ?? ""),
        )
        // Put it back in the field, so that even if it ends up connecting manually, it is the same
        // user as when saved
        if (target && saved)
          setAwsProfile({ choice: saved.id, name: target.awsProfile })
        setLoading(false)
        if (reloadNotice.current) {
          setError(reloadNotice.current)
          reloadNotice.current = ""
        }
        if (!waited || !target || !list) return
        const notice = restoreNoticeOf(target, list, waited.auto)
        if (notice !== null || !saved || !waited.auto) {
          setRestoreNotice(
            target === launched && !saved
              ? launchMissingNotice(target.context)
              : (notice ?? ""),
          )
          return
        }
        const candidate: Candidate = {
          source: saved.source,
          context: saved.context.name,
          awsProfile: target.awsProfile,
          // Send the saved digest and have Rust compare it with the re-read kubeconfig.
          // restoreNoticeOf returned null, so there is a saved value.
          proof: {
            kind: "restored",
            fingerprint: target.fingerprint ?? "",
          },
          fingerprint: saved.context.fingerprint ?? null,
          seal: saved.seal,
        }
        autoConnect.enqueue(() => autoConnectTo(ticket, candidate, true))
      },
      (cause) => {
        if (stale) return
        reloadNotice.current = ""
        const waited = pending.current
        pending.current = null
        clearFound()
        setError(errorText(cause))
        setLoading(false)
        if (waited?.auto && waited.target)
          setRestoreNotice(unreadableNotice(waited.target.context))
      },
    )
    return () => {
      stale = true
    }
  }, [api, source, reloads])

  // Local profile names are read only once, when a target that allows choosing is selected
  const wantsProfiles =
    chosen?.context.acceptsAwsProfile === true && awsProfiles === null
  useEffect(() => {
    if (!wantsProfiles) return
    let stale = false
    api.listAwsProfiles().then(
      (names) => {
        if (!stale) setAwsProfiles({ names, error: "" })
      },
      (cause) => {
        if (!stale) setAwsProfiles({ names: [], error: errorText(cause) })
      },
    )
    return () => {
      stale = true
    }
  }, [api, wantsProfiles])

  const clearFound = () => {
    setChoices([])
    setFiles(null)
    setMissing(null)
    setSkipped([])
    setSelected("")
    setAwsProfile(null)
  }

  // Swaps the source. Until new candidates arrive, the previous source's candidates and command are
  // not kept (keeping them would allow connecting with a kubeconfig different from the shown
  // command).
  // Also drops the decision to restore the last launch's target and any automatic connection not
  // yet run.
  const replaceSource = (next: Origin | null) => {
    setSource(next)
    clearFound()
    setError("")
    setFailed(null)
    setLoading(next !== null)
    setRestoreNotice("")
    pending.current = null
    reloadNotice.current = ""
    stopWaiting()
  }

  const changeMode = (next: PickerMode) => {
    // Pressing the current mode again does not clear the chosen file or loaded candidates. The
    // default path is re-read.
    if (next === mode && next !== "default") return
    setMode(next)
    if (next === "folder" && folder.saved) {
      const { path, seal } = folder.saved
      replaceSource(seal === null ? null : { kind: "folder", path, seal })
      if (seal === null) setRestoreNotice(FOLDER_UNSEALED)
      return
    }
    replaceSource(next === "default" ? { kind: "default" } : null)
  }

  // Chooses a recent target. Read by the same path as restoring from the last launch, but does not
  // connect automatically.
  const chooseRecent = (target: ConnectionTarget) => {
    const { mode, source, notice } = startOf(target.source)
    setMode(mode)
    replaceSource(source)
    pending.current = { target: notice === null ? target : null, auto: false }
    if (notice === null) return
    setRestoreNotice(
      target.source.kind === "file"
        ? recentUnsealedNotice(target.context)
        : notice(target.context),
    )
  }

  const pick = async (
    dialog: () => Promise<string | null>,
    originOf: (path: string) => Origin,
  ) => {
    try {
      const path = await dialog()
      if (path) replaceSource(originOf(path))
    } catch (cause) {
      setError(errorText(cause))
    }
  }

  // The digest did not match the kubeconfig Rust re-read. Rust executed nothing.
  const reportChanged = ({ proof, context }: Candidate) => {
    if (proof.kind === "restored") {
      // Changed since the last launch
      setRestoreNotice(changedNotice(context))
    } else {
      // Changed after the candidates were read. Re-read and show the current kubeconfig's
      // candidates and command again.
      reloadNotice.current = shownChangedNotice(context)
      // Do not let the connect button become pressable even once with candidates from before the
      // re-read starts
      setLoading(true)
      setReloads((count) => count + 1)
    }
  }

  const reportFailure = (cause: unknown, candidate: Candidate) => {
    // A failure without a stage (a string and so on) shows only the text
    if (cause instanceof ConnectFailed)
      setFailed({ failure: connectFailureOf(cause), candidate })
    else setError(errorText(cause))
  }

  // Cancels what is running and starts a new connection or wait. live returns true until canceled
  // or the next starts.
  const begin = () => {
    abortRunning()
    const controller = new AbortController()
    running.current = controller
    const current = ++attempt.current
    return {
      signal: controller.signal,
      live: () => mounted.current && attempt.current === current,
    }
  }

  // Connects. Manual and automatic connections go through the same place.
  const connectTo = async (candidate: Candidate, restored: boolean) => {
    const { source, context, awsProfile, proof } = candidate
    const { signal, live } = begin()
    setConnecting(true)
    setWaiting(false)
    setError("")
    setFailed(null)
    setUnreachable(false)
    setOutput(NO_OUTPUT)
    let unsure = false
    try {
      const outcome = await api.connect(source, context, proof, {
        awsProfile,
        signal,
        onOutput: (text) => {
          if (live()) setOutput((current) => appendOutput(current, text))
        },
      })
      if (outcome.kind === "changed") {
        if (live()) reportChanged(candidate)
        return
      }
      const { connection } = outcome
      if (live()) {
        const target = {
          source: savedSourceOf(source, candidate.seal),
          context,
          // The candidate's digest does not include the profile, so receive one that does from Rust
          fingerprint:
            awsProfile === null
              ? candidate.fingerprint
              : (outcome.fingerprint ?? null),
          awsProfile,
        }
        onConnected(connection, target, restored)
      } else {
        // The tab was closed mid-connect, or it was canceled. Do not leave an unused connection.
        api
          .disconnect(connection.id)
          .catch((cause) => onDisconnectError(connection.context, cause))
      }
    } catch (cause) {
      if (!live()) return
      reportFailure(cause, candidate)
      unsure = commandFailed(connectFailureOf(cause))
    } finally {
      if (live()) setConnecting(false)
    }
    // So as not to keep the UI waiting, check after showing the result
    if (unsure) void probe(candidate)
  }

  // When the auth command fails, checks just once whether the API server is merely unreachable.
  // This is because in some setups without VPN the auth command fails first.
  const probe = async (candidate: Candidate) => {
    const { signal, live } = begin()
    try {
      const { source, context, awsProfile, proof } = candidate
      const options = { once: true, signal, awsProfile }
      const reached = await api.waitUntilReachable(
        source,
        context,
        proof,
        options,
      )
      if (live()) setUnreachable(reached.kind === "unreached")
    } catch {
      // If it cannot be checked, do not show the wait button. The connection's failure reason is
      // already shown.
    }
  }

  // Waits until the failed target becomes reachable, then asks the automatic connection queue to
  // connect with the same digest
  const connectWhenReachable = async () => {
    if (failed === null || waiting || connecting) return
    const { candidate } = failed
    const ticket = ++autoTicket.current
    const { signal, live } = begin()
    setWaiting(true)
    try {
      const { source, context, awsProfile, proof } = candidate
      const options = { once: false, signal, awsProfile }
      const reached = await api.waitUntilReachable(
        source,
        context,
        proof,
        options,
      )
      if (!live()) return
      if (reached.kind === "changed") {
        setWaiting(false)
        setFailed(null)
        reportChanged(candidate)
        return
      }
      // Keep showing that it is waiting until its turn in the queue
      autoConnect.enqueue(() => autoConnectTo(ticket, candidate, false))
    } catch (cause) {
      if (!live()) return
      setWaiting(false)
      reportFailure(cause, candidate)
    }
  }

  // The automatic connection run when its turn in the queue comes. Does nothing if the user touched
  // something after the request.
  // The returned Promise ends when the connection attempt ends, or on cancel or closing the tab.
  const autoConnectTo = (
    ticket: number,
    candidate: Candidate,
    restored: boolean,
  ) =>
    new Promise<void>((resolve) => {
      if (ticket !== autoTicket.current || !mounted.current) {
        resolve()
        return
      }
      releaseAuto.current = resolve
      restoring.current = restored
      void connectTo(candidate, restored).finally(() => {
        if (releaseAuto.current === resolve) releaseAuto.current = null
        resolve()
      })
    })

  const connect = async () => {
    if (!chosen || loading || connecting) return
    // Connecting manually drops the waiting automatic connection
    autoTicket.current += 1
    const { source, seal, context: shown } = chosen
    const candidate: Candidate = {
      source,
      context: shown.name,
      awsProfile: profile,
      // Sends the digest of the shown candidate's whole connection definition. Rust rebuilds it
      // from the re-read kubeconfig and compares, and executes nothing if different. If there is no
      // value (Rust could not make it), it is rejected as not matching.
      proof: {
        kind: "shown",
        definitionDigest: shown.definitionDigest ?? "",
      },
      fingerprint: shown.fingerprint ?? null,
      seal,
    }
    await connectTo(candidate, false)
  }

  // Stops connecting or waiting for reachability and returns to the picker. Also ends the running
  // auth command.
  // If cancellation is too late and it connects, disconnect.
  // For an automatic connection, advance the queue so later tabs do not wait. Canceling an
  // automatic connection restored from the last launch stops automatic connection from the next
  // launch.
  const cancel = () => {
    if (releaseAuto.current !== null && restoring.current)
      restoreAtMount.current?.forget()
    attempt.current += 1
    abortRunning()
    stopAuto()
    setConnecting(false)
    setWaiting(false)
    setOutput(NO_OUTPUT)
  }

  return {
    mode,
    // The chosen file or folder
    path:
      source?.kind === "file" || source?.kind === "folder" ? source.path : "",
    // The chosen WSL distribution
    distribution: source?.kind === "wsl" ? source.distribution : "",
    // The namespace passed by a launch from a terminal. Returned only while that target is
    // selected.
    launchNamespace:
      launch?.namespace &&
      chosen &&
      isLaunched(launch, {
        source: chosen.source,
        context: chosen.context.name,
      })
        ? launch.namespace
        : null,
    choices,
    files,
    missing,
    skipped,
    selected,
    // The AWS profile field. null for targets that cannot choose. names is null if not read yet.
    aws: chosen?.context.acceptsAwsProfile
      ? {
          profile,
          names: awsProfiles?.names ?? null,
          error: awsProfiles?.error ?? "",
        }
      : null,
    loading,
    connecting,
    error,
    failure: failed?.failure ?? null,
    output,
    waiting,
    // Whether it is a failure that might connect if we wait for it to become reachable
    canWait:
      failed !== null && (failed.failure.retryWhenReachable || unreachable),
    restoreNotice,
    changeMode,
    pickFile: () =>
      pick(
        () => desktop.pickKubeconfigFile(),
        (path) => ({ kind: "file", path }),
      ),
    pickFolder: () =>
      pick(
        () => desktop.pickKubeconfigFolder(),
        (path) => ({ kind: "folder", path, seal: null }),
      ),
    loadText: (text: string) => replaceSource({ kind: "text", text }),
    // Choosing the same one again re-reads it
    chooseDistribution: (distribution: string) =>
      replaceSource({ kind: "wsl", distribution }),
    // Selecting another context stops the waiting automatic connection and the wait for
    // reachability, and clears the previous context's failure
    select: (id: string) => {
      stopWaiting()
      setFailed(null)
      setSelected(id)
      if (id !== selected) setAwsProfile(null)
    },
    chooseRecent,
    // It means connecting as a different user, so clear the previous failure as when selecting
    // another candidate
    chooseAwsProfile: (name: string | null) => {
      stopWaiting()
      setFailed(null)
      setAwsProfile({ choice: selected, name })
    },
    // Once searching for a target starts, do not start the waiting automatic connection
    startSearch: stopWaiting,
    connect,
    connectWhenReachable,
    cancel,
  }
}
