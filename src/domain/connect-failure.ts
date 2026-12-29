import {
  type ClientCertificate,
  certificateWarning,
} from "@/domain/certificate"
import { errorMessage } from "@/domain/error-text"

// The stage where connecting stopped. unknown means communication started but the stage where it
// stopped cannot be decided.
export type ConnectStage =
  | "authCommand"
  | "dns"
  | "tcp"
  | "tls"
  | "apiServer"
  | "unknown"

// The type of reason it stopped, used to choose the next step. Rust decides it from the error type.
export type ConnectCause =
  // path is the PATH searched. null if the command was written as a path and not searched.
  | { kind: "commandNotFound"; command: string; path: string | null }
  | {
      kind: // It ran but ended with a failure exit code.
        | "commandFailed"
        // It could not be started.
        | "commandNotStarted"
        // It finished running, but no credentials could be read from the output.
        | "commandOutputInvalid"
        | "refused"
        | "timedOut"
        | "noResponse"
        | "unknownIssuer"
        | "serverCertificateExpired"
        | "nameMismatch"
        | "unauthorized"
        | "proxyRefused"
        | "proxyLogin"
        | "proxyUnreachable"
    }

// Failure of connect and reconnect.
export interface ConnectFailure {
  // null for failures before communication starts (such as a kubeconfig error).
  stage: ConnectStage | null
  message: string
  cause: ConnectCause | null
  // The last few lines of the authentication command's standard error. They may contain secrets, so
  // they are not sent anywhere but the screen.
  output: string | null
  // The URL of the proxy used (without credentials).
  proxy: string | null
  // Whether it stopped at the proxy rather than the API server.
  atProxy: boolean
  // Whether waiting until it becomes reachable might let it connect.
  retryWhenReachable: boolean
}

// That connect or reconnect ended in a failure with a stage.
export class ConnectFailed extends Error {
  readonly failure: ConnectFailure
  constructor(failure: ConnectFailure) {
    super(failure.message)
    this.failure = failure
  }
}

// Turns a thrown value into a failure. A failure without a stage (a string and so on) keeps only
// the message.
export function connectFailureOf(cause: unknown): ConnectFailure {
  if (cause instanceof ConnectFailed) return cause.failure
  return {
    stage: null,
    message: errorMessage(cause),
    cause: null,
    output: null,
    proxy: null,
    atProxy: false,
    retryWhenReachable: false,
  }
}

// The command ran but no credentials were obtained. An unreachable API server (VPN disconnected and
// so on) may be the reason.
export function commandFailed({ stage, cause }: ConnectFailure): boolean {
  return (
    stage === "authCommand" &&
    cause?.kind !== "commandNotFound" &&
    cause?.kind !== "commandNotStarted"
  )
}

// Advice matching the stage and cause. Nothing undecidable is written.
// certificate is the client certificate the connection uses. reconnect is whether a connected tab
// failed to reconnect.
export function connectAdvice(
  failure: ConnectFailure,
  certificate: ClientCertificate | null,
  now: number,
  reconnect = false,
): string[] {
  const { stage, cause, atProxy, proxy, output } = failure
  const viaProxy = atProxy && proxy !== null
  // Reconnect is refused after these settings change, so following the advice needs a new tab.
  const newTab = reconnect
    ? [
        "After changing it in the kubeconfig, open a new tab to connect. Reconnect does not accept changed settings.",
      ]
    : []
  switch (cause?.kind) {
    case "commandNotFound":
      return cause.path === null
        ? [
            `There is no file at ${cause.command}. Check the command of this user in the kubeconfig.`,
          ]
        : [
            cause.path === ""
              ? `${cause.command} was not found because PATH is empty.`
              : `${cause.command} was not found in PATH: ${cause.path}`,
            "Install it, or write its full path in the kubeconfig.",
          ]
    case "commandFailed":
      return [
        output === null
          ? "The command wrote no error message. Run it in a terminal to look into it."
          : "Fix what the command reports, then try again.",
      ]
    case "commandNotStarted":
      return [
        "The command was not run. Check that it is a file you can run, and check the exec settings of this user in the kubeconfig.",
      ]
    case "commandOutputInvalid":
      return [
        "The command ran, but it did not print a credential that can be used. Run it in a terminal and check that it prints an ExecCredential.",
      ]
    case "unauthorized": {
      const warning = certificateWarning(certificate, now)
      return [
        "The API server answered but did not accept the credentials of this user.",
        ...(warning?.expired
          ? [`${warning.text}, which may be the cause.`]
          : ["Check the user in the kubeconfig, or sign in again."]),
      ]
    }
    case "noResponse":
      return [
        "The connection opened, but no response came back. The API server or a proxy in front of it may be overloaded or down.",
      ]
    case "timedOut":
      return [
        stage === "tcp" && viaProxy
          ? `The proxy ${proxy} did not answer in time. Check the proxy and the VPN.`
          : "The name lookup, TCP, or TLS may have stalled. Check the VPN, the firewall, and the server address in the kubeconfig.",
      ]
    case "unknownIssuer":
      return [
        `The certificate of ${viaProxy ? `the proxy ${proxy}` : "the server"} was issued by an authority that is not trusted. Check certificate-authority in the kubeconfig.`,
        ...newTab,
        "A network that inspects TLS, or a sign-in page of a public network, also causes this.",
      ]
    case "serverCertificateExpired":
      return [
        `The certificate of ${viaProxy ? `the proxy ${proxy}` : "the server"} has expired, or the clock of this computer is wrong.`,
      ]
    case "nameMismatch":
      return [
        `The certificate of ${viaProxy ? `the proxy ${proxy}` : "the server"} is for another name. Check the server address and tls-server-name in the kubeconfig.`,
        ...newTab,
      ]
    case "proxyLogin":
      return [
        `The proxy ${proxy} asks for a user name and password. Add them to the proxy URL.`,
        // Which of the two set the proxy is not known here. The environment is read only when the
        // app starts.
        ...(reconnect
          ? [
              "If you change proxy-url in the kubeconfig, open a new tab to connect. If the proxy comes from HTTPS_PROXY, restart stelaro after changing it.",
            ]
          : []),
      ]
    case "proxyRefused":
      return [
        `The proxy ${proxy} answered but did not open a connection to the API server. Its answer does not say why.`,
      ]
    case "proxyUnreachable":
      return [
        `The proxy ${proxy} could not be reached. Check the proxy URL and the network.`,
      ]
  }
  switch (stage) {
    case "dns":
      return [
        viaProxy
          ? `The name of the proxy ${proxy} could not be resolved. Check the proxy URL and the network.`
          : "The name of the API server could not be resolved. Check the VPN, DNS, and the server address in the kubeconfig.",
      ]
    case "tcp":
      return [
        viaProxy
          ? `The proxy ${proxy} could not be reached. Check the proxy URL and the network.`
          : "The API server could not be reached. Check the VPN, the firewall, and the server address and port in the kubeconfig.",
        // A refusal comes from the other side, so macOS did not block that connection.
        ...(cause === null
          ? [
              "On macOS 15 or later, connecting to an address on your local network also needs permission. Check that stelaro is turned on in System Settings → Privacy & Security → Local Network, then try again.",
            ]
          : []),
      ]
    case "tls":
      return [
        "The TLS handshake failed. Check that the server address and port in the kubeconfig are those of an API server.",
      ]
    default:
      return []
  }
}

// The length (characters) of authentication command standard error kept on screen. The oldest is
// dropped first.
const OUTPUT_LIMIT = 20_000

// Text the authentication command wrote to standard error during connect and reconnect.
export interface CommandOutput {
  text: string
  // The number of lines dropped from the start. Keeps the numbers of remaining lines unchanged
  // after dropping.
  dropped: number
}

export const NO_OUTPUT: CommandOutput = { text: "", dropped: 0 }

// When over the limit, drops up to a line boundary so that URLs are not cut midway. Only a long
// line without line breaks is cut midway.
export function appendOutput(
  current: CommandOutput,
  added: string,
): CommandOutput {
  const text = current.text + added
  const over = text.length - OUTPUT_LIMIT
  if (over <= 0) return { ...current, text }
  const end = text.indexOf("\n", over - 1)
  const from = end === -1 ? over : end + 1
  return {
    text: text.slice(from),
    dropped: current.dropped + text.slice(0, from).split("\n").length - 1,
  }
}
