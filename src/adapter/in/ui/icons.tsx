import {
  ActivityIcon,
  ArrowRightLeftIcon,
  ArrowUpDownIcon,
  BoxesIcon,
  CircleHelpIcon,
  EllipsisIcon,
  GitBranchIcon,
  ArrowDownIcon as LucideArrowDownIcon,
  ArrowLeftIcon as LucideArrowLeftIcon,
  ArrowRightIcon as LucideArrowRightIcon,
  ArrowUpIcon as LucideArrowUpIcon,
  BanIcon as LucideBanIcon,
  BellIcon as LucideBellIcon,
  BugIcon as LucideBugIcon,
  CheckIcon as LucideCheckIcon,
  ChevronDownIcon as LucideChevronDownIcon,
  ChevronLeftIcon as LucideChevronLeftIcon,
  ChevronRightIcon as LucideChevronRightIcon,
  CopyIcon as LucideCopyIcon,
  DownloadIcon as LucideDownloadIcon,
  ExternalLinkIcon as LucideExternalLinkIcon,
  EyeIcon as LucideEyeIcon,
  GlobeIcon as LucideGlobeIcon,
  KeyboardIcon as LucideKeyboardIcon,
  LockIcon as LucideLockIcon,
  MapIcon as LucideMapIcon,
  MinusIcon as LucideMinusIcon,
  PackageIcon as LucidePackageIcon,
  PlugIcon as LucidePlugIcon,
  PlusIcon as LucidePlusIcon,
  SearchIcon as LucideSearchIcon,
  SettingsIcon as LucideSettingsIcon,
  ShieldIcon as LucideShieldIcon,
  UploadIcon as LucideUploadIcon,
  PanelBottomIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  RotateCcwKeyIcon,
  ScanIcon,
  SquareTerminalIcon,
  TimerIcon,
  TimerOffIcon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
  ZapIcon,
} from "lucide-react"
import type * as React from "react"

// Icons used by the screen. The screen does not import lucide-react directly but goes through here.
// All are treated as decoration, so convey meaning with the aria-label and so on of the button that
// places them.
type IconProps = React.ComponentProps<"svg">

export function PlusIcon(props: IconProps) {
  return <LucidePlusIcon aria-hidden="true" {...props} />
}

export function NamespaceIcon(props: IconProps) {
  return <BoxesIcon aria-hidden="true" {...props} />
}

export function CloseIcon(props: IconProps) {
  return <XIcon aria-hidden="true" {...props} />
}

export function RefreshIcon(props: IconProps) {
  return <RefreshCwIcon aria-hidden="true" {...props} />
}

// The auto refresh mode.
export function AutoRefreshIcon(props: IconProps) {
  return <TimerIcon aria-hidden="true" {...props} />
}

export function AutoRefreshPausedIcon(props: IconProps) {
  return <TimerOffIcon aria-hidden="true" {...props} />
}

// Reconnect (fetch credentials again from kubeconfig). Told apart from reloading the list
// (RefreshIcon).
export function ReconnectIcon(props: IconProps) {
  return <RotateCcwKeyIcon aria-hidden="true" {...props} />
}

// Container restart.
export function RestartIcon(props: IconProps) {
  return <RotateCcwIcon aria-hidden="true" {...props} />
}

// Things delivered from Git (Argo CD Applications and the resources they manage).
export function GitOpsIcon(props: IconProps) {
  return <GitBranchIcon aria-hidden="true" {...props} />
}

export function SearchIcon(props: IconProps) {
  return <LucideSearchIcon aria-hidden="true" {...props} />
}

export function ArrowUpIcon(props: IconProps) {
  return <LucideArrowUpIcon aria-hidden="true" {...props} />
}

export function ArrowDownIcon(props: IconProps) {
  return <LucideArrowDownIcon aria-hidden="true" {...props} />
}

export function ShellIcon(props: IconProps) {
  return <SquareTerminalIcon aria-hidden="true" {...props} />
}

export function AttachIcon(props: IconProps) {
  return <LucidePlugIcon aria-hidden="true" {...props} />
}

export function DebugIcon(props: IconProps) {
  return <LucideBugIcon aria-hidden="true" {...props} />
}

export function ShortcutsIcon(props: IconProps) {
  return <LucideKeyboardIcon aria-hidden="true" {...props} />
}

export function SettingsIcon(props: IconProps) {
  return <LucideSettingsIcon aria-hidden="true" {...props} />
}

export function LockIcon(props: IconProps) {
  // Lets tests confirm the lock is shown without relying on the drawing library's class names.
  return <LucideLockIcon aria-hidden="true" data-icon="lock" {...props} />
}

// An open lock. In lucide's LockOpen, the end of the open shackle stays right above the body and is
// hard to tell from a closed lock.
// So this draws the shackle swung out to the right of the body. Line width and end shape match
// lucide icons.
// Redrawn from the Lucide lock icons (ISC License, with parts from Feather under the MIT License;
// see THIRD_PARTY_NOTICES.txt).
export function LockOpenIcon(props: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width="24"
      height="24"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      <rect width="16" height="11" x="1" y="11" rx="2" ry="2" />
      <path d="M13 11V7a4.5 4.5 0 0 1 9 0v3" />
    </svg>
  )
}

export function MapIcon(props: IconProps) {
  return <LucideMapIcon aria-hidden="true" {...props} />
}

export function PackageIcon(props: IconProps) {
  return <LucidePackageIcon aria-hidden="true" {...props} />
}

export function GlobeIcon(props: IconProps) {
  return <LucideGlobeIcon aria-hidden="true" {...props} />
}

export function MinusIcon(props: IconProps) {
  return <LucideMinusIcon aria-hidden="true" {...props} />
}

// Fits the whole to the screen.
export function FitIcon(props: IconProps) {
  return <ScanIcon aria-hidden="true" {...props} />
}

export function ArrowRightIcon(props: IconProps) {
  return <LucideArrowRightIcon aria-hidden="true" {...props} />
}

export function ArrowLeftIcon(props: IconProps) {
  return <LucideArrowLeftIcon aria-hidden="true" {...props} />
}

export function BanIcon(props: IconProps) {
  return <LucideBanIcon aria-hidden="true" {...props} />
}

export function HelpIcon(props: IconProps) {
  return <CircleHelpIcon aria-hidden="true" {...props} />
}

export function WarningIcon(props: IconProps) {
  return <TriangleAlertIcon aria-hidden="true" {...props} />
}

// Restriction by NetworkPolicy. LockIcon is used for read-only, so this has a different shape.
export function ShieldIcon(props: IconProps) {
  return <LucideShieldIcon aria-hidden="true" {...props} />
}

export function LogIcon(props: IconProps) {
  return <ActivityIcon aria-hidden="true" {...props} />
}

export function CheckIcon(props: IconProps) {
  return <LucideCheckIcon aria-hidden="true" {...props} />
}

export function CopyIcon(props: IconProps) {
  return <LucideCopyIcon aria-hidden="true" {...props} />
}

export function ChevronDownIcon(props: IconProps) {
  return <LucideChevronDownIcon aria-hidden="true" {...props} />
}

export function ChevronLeftIcon(props: IconProps) {
  return <LucideChevronLeftIcon aria-hidden="true" {...props} />
}

export function ChevronRightIcon(props: IconProps) {
  return <LucideChevronRightIcon aria-hidden="true" {...props} />
}

export function DeleteIcon(props: IconProps) {
  return <Trash2Icon aria-hidden="true" {...props} />
}

// Delete immediately without waiting (Kill).
export function KillIcon(props: IconProps) {
  return <ZapIcon aria-hidden="true" {...props} />
}

export function PortForwardIcon(props: IconProps) {
  return <ArrowRightLeftIcon aria-hidden="true" {...props} />
}

export function ExternalLinkIcon(props: IconProps) {
  return <LucideExternalLinkIcon aria-hidden="true" {...props} />
}

export function UploadIcon(props: IconProps) {
  return <LucideUploadIcon aria-hidden="true" {...props} />
}

export function DownloadIcon(props: IconProps) {
  return <LucideDownloadIcon aria-hidden="true" {...props} />
}

export function TransferIcon(props: IconProps) {
  return <ArrowUpDownIcon aria-hidden="true" {...props} />
}

export function PanelIcon(props: IconProps) {
  return <PanelBottomIcon aria-hidden="true" {...props} />
}

// The "⋯" at the right end of the heading. A menu of other actions.
export function MoreIcon(props: IconProps) {
  return <EllipsisIcon aria-hidden="true" {...props} />
}

// Notices of completion or events.
export function BellIcon(props: IconProps) {
  return <LucideBellIcon aria-hidden="true" {...props} />
}

// Cluster watch.
export function WatchIcon(props: IconProps) {
  return <LucideEyeIcon aria-hidden="true" {...props} />
}
