import {
  type ComponentProps,
  type Dispatch,
  Fragment,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  use,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { createPortal } from "react-dom"
import { BottomPanel } from "@/adapter/in/components/BottomPanel"
import { CenterScreenList } from "@/adapter/in/components/CenterScreenList"
import { ChangeQueueLine } from "@/adapter/in/components/ChangeQueueLine"
import { ClusterMap } from "@/adapter/in/components/ClusterMap"
import { ClusterMarkEditor } from "@/adapter/in/components/ClusterMarkEditor"
import { ClusterPicker } from "@/adapter/in/components/ClusterPicker"
import { ClusterSearchResults } from "@/adapter/in/components/ClusterSearchResults"
import { ConfirmationBar } from "@/adapter/in/components/ConfirmationBar"
import { ConnectionBar } from "@/adapter/in/components/ConnectionBar"
import { CopyButton } from "@/adapter/in/components/CopyButton"
import type { CenterScreen } from "@/adapter/in/components/center-screens"
import {
  baselineBlock,
  baselineEntries,
  baselineNote,
  goneNote,
  noChangesText,
} from "@/adapter/in/components/change-notes"
import {
  ClusterMarkContext,
  savedElsewhereText,
} from "@/adapter/in/components/cluster-mark"
import { useContainerChoice } from "@/adapter/in/components/container-choice"
import {
  ActionButton,
  DetailActions,
} from "@/adapter/in/components/DetailActions"
import { DetailWork } from "@/adapter/in/components/DetailWork"
import { DisabledHint } from "@/adapter/in/components/DisabledHint"
import { DockedNote } from "@/adapter/in/components/DockedNote"
import { DockedTerminal } from "@/adapter/in/components/DockedTerminal"
import {
  daySeconds,
  dayTime,
  localTime,
  localTimeWithOffset,
} from "@/adapter/in/components/date-time"
import { debugContainersColumn } from "@/adapter/in/components/debug-containers-column"
import {
  detailTabsOf,
  rowTabsOf,
  rowWorksOf,
} from "@/adapter/in/components/detail-tabs"
import {
  confirmResult,
  driftResult,
  lostResult,
  STATUS_DRIFT,
  unconfirmedNote,
} from "@/adapter/in/components/follow-result"
import { GlobalSettings } from "@/adapter/in/components/GlobalSettings"
import { GoToBox } from "@/adapter/in/components/GoToBox"
import {
  type GoToAction,
  goToGroups,
  readWords,
} from "@/adapter/in/components/go-to"
import {
  HelmReleases,
  type HelmReleasesProps,
} from "@/adapter/in/components/HelmReleases"
import {
  HistoryButtons,
  type HistoryEnds,
} from "@/adapter/in/components/HistoryButtons"
import { imagesColumn } from "@/adapter/in/components/images-column"
import { keyLabel } from "@/adapter/in/components/key-text"
import { LogView, type LogViewProps } from "@/adapter/in/components/LogView"
import { lastExitColumn } from "@/adapter/in/components/last-exit-column"
import { listColumns } from "@/adapter/in/components/list-columns"
import { ListView } from "@/adapter/in/components/list-views/ListView"
import {
  type LogViewOptions,
  NO_LOG_SEARCH,
} from "@/adapter/in/components/log-view-options"
import { ManifestEditor } from "@/adapter/in/components/ManifestEditor"
import { McpServersButton } from "@/adapter/in/components/McpServersButton"
import { AddFromFile } from "@/adapter/in/components/manifest/AddFromFile"
import { ManifestComparison } from "@/adapter/in/components/manifest/ManifestComparison"
import { ManifestMerge } from "@/adapter/in/components/manifest/ManifestMerge"
import { ManifestVersions } from "@/adapter/in/components/manifest/ManifestVersions"
import { ChangesResult } from "@/adapter/in/components/map/ChangesResult"
import {
  checkRestartEntry,
  focusFilterEntries,
  mapBaselineEntries,
} from "@/adapter/in/components/map/focus-entries"
import type { MapResult } from "@/adapter/in/components/map/map-result"
import { NodeImpactResult } from "@/adapter/in/components/map/NodeImpactResult"
import { RestartabilityResult } from "@/adapter/in/components/map/RestartabilityResult"
import { OpenTerminalBar } from "@/adapter/in/components/OpenTerminalBar"
import { OperationLog } from "@/adapter/in/components/OperationLog"
import { OperationLogControls } from "@/adapter/in/components/OperationLogControls"
import { SectionStateContext } from "@/adapter/in/components/overview/section-state"
import {
  type PaneConfirmation,
  PaneHeader,
} from "@/adapter/in/components/PaneHeader"
import { PaneResult } from "@/adapter/in/components/PaneResult"
import {
  type PaneArea,
  PaneSheet,
  type PaneSize,
} from "@/adapter/in/components/PaneSheet"
import { PortForwardsButton } from "@/adapter/in/components/PortForwardList"
import { PublishedHosts } from "@/adapter/in/components/PublishedHosts"
import {
  closeConfirmation,
  closeTabConfirmation,
  endingSoonText,
  hasLoss,
  lossOf,
  NO_LOSS,
  podLossState,
  quitConfirmation,
  readOnlyConfirmation,
  relayLossState,
  sameLoss,
  type TabLoss,
} from "@/adapter/in/components/pane-loss"
import { paneResult, SAVE } from "@/adapter/in/components/pane-result-order"
import { ReadOnlyToggle } from "@/adapter/in/components/ReadOnlyToggle"
import { ReconnectNotice } from "@/adapter/in/components/ReconnectNotice"
import { RefreshModeMenu } from "@/adapter/in/components/RefreshModeMenu"
import { RelayLines } from "@/adapter/in/components/RelayLines"
import { ResourceDetail } from "@/adapter/in/components/ResourceDetail"
import { ResourceKindList } from "@/adapter/in/components/ResourceKindList"
import {
  type ListNote,
  ResourceList,
} from "@/adapter/in/components/ResourceList"
import type { OverviewNotice } from "@/adapter/in/components/ResourceOverviewPanel"
import { LockReasonContext } from "@/adapter/in/components/read-only-text"
import {
  type OpenTarget,
  referenceLead,
} from "@/adapter/in/components/reference-lead"
import {
  listCountText,
  matchCountText,
} from "@/adapter/in/components/result-count"
import { rowHeight } from "@/adapter/in/components/row-density"
import { diffMark } from "@/adapter/in/components/row-mark"
import { SavedSearchPanel } from "@/adapter/in/components/SavedSearchPanel"
import { SearchBar } from "@/adapter/in/components/SearchBar"
import { SearchResults } from "@/adapter/in/components/SearchResults"
import { SettingsNotice } from "@/adapter/in/components/SettingsNotice"
import { Shortcuts } from "@/adapter/in/components/Shortcuts"
import { SiblingNav } from "@/adapter/in/components/SiblingNav"
import { StatusBar, type StatusItems } from "@/adapter/in/components/StatusBar"
import { savedSearchGroups } from "@/adapter/in/components/saved-search-lead"
import { fullSearchNote, gapsNote } from "@/adapter/in/components/scope-notes"
import {
  annotationScopeText,
  hintText,
} from "@/adapter/in/components/search-hint"
import { About } from "@/adapter/in/components/settings/About"
import { TabBar } from "@/adapter/in/components/TabBar"
import { TemporaryPodLines } from "@/adapter/in/components/TemporaryPodLines"
import type { TerminalPanelView } from "@/adapter/in/components/TerminalPanel"
import { type ToolFrame, ToolPane } from "@/adapter/in/components/ToolPane"
import { TransfersButton } from "@/adapter/in/components/TransferList"
import { TEMPORARY_NAMES } from "@/adapter/in/components/temporary-pod-names"
import {
  nodeTerminalText,
  podTerminalText,
} from "@/adapter/in/components/terminal-text"
import { ApiServiceTool } from "@/adapter/in/components/tools/ApiServiceTool"
import { BulkChangeTool } from "@/adapter/in/components/tools/BulkChangeTool"
import { CleanUpTool } from "@/adapter/in/components/tools/CleanUpTool"
import { CompareManifestTool } from "@/adapter/in/components/tools/CompareManifestTool"
import { CompareWorkloadsTool } from "@/adapter/in/components/tools/CompareWorkloadsTool"
import { GoneTool } from "@/adapter/in/components/tools/GoneTool"
import { HelmReleaseTool } from "@/adapter/in/components/tools/HelmReleaseTool"
import { ImportManifestTool } from "@/adapter/in/components/tools/ImportManifestTool"
import { IpOwnerTool } from "@/adapter/in/components/tools/IpOwnerTool"
import { McpServerTool } from "@/adapter/in/components/tools/McpServerTool"
import { MissingPermissionsTool } from "@/adapter/in/components/tools/MissingPermissionsTool"
import { MyAccessTool } from "@/adapter/in/components/tools/MyAccessTool"
import { OpenElsewhereTool } from "@/adapter/in/components/tools/OpenElsewhereTool"
import {
  type RelayFields,
  RelayTool,
} from "@/adapter/in/components/tools/RelayTool"
import { TemporaryPodTool } from "@/adapter/in/components/tools/TemporaryPodTool"
import { TraceUrlTool } from "@/adapter/in/components/tools/TraceUrlTool"
import {
  memoryWidth,
  type UsageBases,
  usageColumns,
} from "@/adapter/in/components/usage-columns"
import { visitLabel } from "@/adapter/in/components/visit-label"
import { WaitsButton } from "@/adapter/in/components/WaitList"
import { WatchStatus } from "@/adapter/in/components/WatchStatus"
import { WorkScreen } from "@/adapter/in/components/WorkScreen"
import { WriteAccessMenu } from "@/adapter/in/components/WriteAccessMenu"
import { WriteAccessNotice } from "@/adapter/in/components/WriteAccessNotice"
import {
  deadlineText,
  ENDING_SOON_MS,
  EXTEND_MS,
} from "@/adapter/in/components/write-access-time"
import { ZoomNotice } from "@/adapter/in/components/ZoomNotice"
import {
  type AccessMemory,
  accessMemory,
} from "@/adapter/in/hooks/access-memory"
import {
  MissingPermissionsContext,
  OperationsContext,
  OwnChangesContext,
} from "@/adapter/in/hooks/operations-context"
import type {
  Place,
  PlaceNotice,
  TabKinds,
  TabKindsOf,
} from "@/adapter/in/hooks/place"
import { firstPane, previousPane } from "@/adapter/in/hooks/place-history"
import { EVIDENCE } from "@/adapter/in/hooks/record-actions"
import {
  placeIn,
  restorePlace,
  type ScrollPlace,
} from "@/adapter/in/hooks/scroll-place"
import {
  createTransferStore,
  type TransferStore,
} from "@/adapter/in/hooks/transfer-store"
import { useAbout } from "@/adapter/in/hooks/useAbout"
import { useAddFromFile } from "@/adapter/in/hooks/useAddFromFile"
import { useAnnotationKeys } from "@/adapter/in/hooks/useAnnotationKeys"
import { useApiResources } from "@/adapter/in/hooks/useApiResources"
import { useApiService } from "@/adapter/in/hooks/useApiService"
import { useAppKeys } from "@/adapter/in/hooks/useAppKeys"
import {
  type ArgoCdApplication,
  useArgoCdUrl,
} from "@/adapter/in/hooks/useArgoCdUrl"
import { AUTO_REFRESH_MS } from "@/adapter/in/hooks/useAutoRefresh"
import { useBlockingWebhooks } from "@/adapter/in/hooks/useBlockingWebhooks"
import {
  type BottomDock,
  type DockItem,
  OPERATIONS,
  useBottomDock,
} from "@/adapter/in/hooks/useBottomDock"
import {
  type BulkContext,
  QUEUE_BUSY,
  useBulkChange,
} from "@/adapter/in/hooks/useBulkChange"
import {
  type ChangeQueue,
  useChangeQueue,
} from "@/adapter/in/hooks/useChangeQueue"
import { useChangeRecord } from "@/adapter/in/hooks/useChangeRecord"
import { useCleanUp } from "@/adapter/in/hooks/useCleanUp"
import { useClipboard } from "@/adapter/in/hooks/useClipboard"
import { useClosingValue } from "@/adapter/in/hooks/useClosingValue"
import { useClusterMap } from "@/adapter/in/hooks/useClusterMap"
import {
  KnownFailuresContext,
  useClusterNotices,
} from "@/adapter/in/hooks/useClusterNotices"
import {
  type PickerFolder,
  type PickerRestore,
  useClusterPicker,
} from "@/adapter/in/hooks/useClusterPicker"
import {
  type UnconnectedTab,
  useClusterSearch,
} from "@/adapter/in/hooks/useClusterSearch"
import { useCompareManifests } from "@/adapter/in/hooks/useCompareManifests"
import {
  ConnectedTabsContext,
  useConnectedTabs,
} from "@/adapter/in/hooks/useConnectedTabs"
import {
  type ConnectionMenuContext,
  useConnectionMenu,
} from "@/adapter/in/hooks/useConnectionMenu"
import { useConsoleWindowSync } from "@/adapter/in/hooks/useConsoleWindowSync"
import type { CopyTabs } from "@/adapter/in/hooks/useCopyWork"
import { useDesktopOs } from "@/adapter/in/hooks/useDesktopOs"
import {
  DRAIN_NEEDS,
  EXEC_NEED,
  forwardNeeds,
  ROLL_BACK_NEED,
  SAVE_NEED,
  TRIAL_NEEDS,
  useDetailAccess,
} from "@/adapter/in/hooks/useDetailAccess"
import {
  type DetailAction,
  type DetailResult,
  useDetailActions,
  withAccess,
} from "@/adapter/in/hooks/useDetailActions"
import { useDetailLogs } from "@/adapter/in/hooks/useDetailLogs"
import {
  type DetailEntry,
  type Siblings,
  siblingsOf,
  useDetailPane,
} from "@/adapter/in/hooks/useDetailPane"
import {
  type CreatedEntry,
  type DetailContext,
  type DetailTab,
  type OpenPermissions,
  type OpenRelated,
  useDetailSections,
} from "@/adapter/in/hooks/useDetailSections"
import {
  type DetailWorkFrame,
  useDetailWorks,
} from "@/adapter/in/hooks/useDetailWorks"
import {
  type DockedLog,
  type DockedLogs,
  MAX_DOCKED_LOGS,
  useDockedLog,
  useDockedLogs,
} from "@/adapter/in/hooks/useDockedLogs"
import { useEvidence } from "@/adapter/in/hooks/useEvidence"
import { useExternalTerminal } from "@/adapter/in/hooks/useExternalTerminal"
import { useFieldExamples } from "@/adapter/in/hooks/useFieldExamples"
import {
  useBackgroundTransfers,
  useFileTransfer,
  useRunningTransfers,
} from "@/adapter/in/hooks/useFileTransfer"
import { useFolderBrowser } from "@/adapter/in/hooks/useFolderBrowser"
import { useFullSearch } from "@/adapter/in/hooks/useFullSearch"
import { useGoneEvents } from "@/adapter/in/hooks/useGoneEvents"
import { useGoTo, useGoToRows } from "@/adapter/in/hooks/useGoTo"
import { useHelmRelease } from "@/adapter/in/hooks/useHelmRelease"
import { useHelmReleases } from "@/adapter/in/hooks/useHelmReleases"
import { useIpOwner } from "@/adapter/in/hooks/useIpOwner"
import { createdCrd, useKindReload } from "@/adapter/in/hooks/useKindReload"
import { useLastLines } from "@/adapter/in/hooks/useLastLines"
import { useLaunches } from "@/adapter/in/hooks/useLaunches"
import { useLinkQuestion } from "@/adapter/in/hooks/useLinkQuestion"
import { useListColumns } from "@/adapter/in/hooks/useListColumns"
import { useListComparison } from "@/adapter/in/hooks/useListComparison"
import { SavedColumnsContext } from "@/adapter/in/hooks/useListFields"
import { useListViews } from "@/adapter/in/hooks/useListViews"
import { useLogSave } from "@/adapter/in/hooks/useLogSave"
import type { KindListState } from "@/adapter/in/hooks/useManagedBy"
import { useManifestComparison } from "@/adapter/in/hooks/useManifestComparison"
import { useManifestEditor } from "@/adapter/in/hooks/useManifestEditor"
import { useManifestFiles } from "@/adapter/in/hooks/useManifestFiles"
import { useManifestForecasts } from "@/adapter/in/hooks/useManifestForecasts"
import { useManifestImport } from "@/adapter/in/hooks/useManifestImport"
import { useMapFocus } from "@/adapter/in/hooks/useMapFocus"
import {
  McpServersContext,
  useMcpServerList,
} from "@/adapter/in/hooks/useMcpServers"
import {
  useMissingFrom,
  useMissingPermissions,
} from "@/adapter/in/hooks/useMissingPermissions"
import { useMouseHistory } from "@/adapter/in/hooks/useMouseHistory"
import { useMyAccess } from "@/adapter/in/hooks/useMyAccess"
import { type NodeDrain, useNodeDrain } from "@/adapter/in/hooks/useNodeDrain"
import { useNodeShell } from "@/adapter/in/hooks/useNodeShell"
import { useNodeZones } from "@/adapter/in/hooks/useNodeZones"
import { useNow } from "@/adapter/in/hooks/useNow"
import { useOpenElsewhere } from "@/adapter/in/hooks/useOpenElsewhere"
import { useOpenLink } from "@/adapter/in/hooks/useOpenLink"
import { useOperationLog } from "@/adapter/in/hooks/useOperationLog"
import {
  type OperationOrigins,
  rememberOrigins,
  useOperationView,
} from "@/adapter/in/hooks/useOperationView"
import { usePlaceHistory } from "@/adapter/in/hooks/usePlaceHistory"
import { usePodUsage } from "@/adapter/in/hooks/usePodUsage"
import { usePolicyPreview } from "@/adapter/in/hooks/usePolicyPreview"
import {
  PortForwardsContext,
  usePortForwardList,
  usePortForwards,
} from "@/adapter/in/hooks/usePortForwards"
import { usePressedReads } from "@/adapter/in/hooks/usePressedReads"
import { usePublishedHosts } from "@/adapter/in/hooks/usePublishedHosts"
import { useQueueMarks } from "@/adapter/in/hooks/useQueueMarks"
import { useQuotaNotice } from "@/adapter/in/hooks/useQuotaNotice"
import { useReadOnly } from "@/adapter/in/hooks/useReadOnly"
import { useReadOnlyDraft } from "@/adapter/in/hooks/useReadOnlyDraft"
import { useReferenceProblems } from "@/adapter/in/hooks/useReferenceProblems"
import {
  RefreshModeContext,
  refreshWait,
  useRefreshMode,
} from "@/adapter/in/hooks/useRefreshMode"
import { useRefreshModes } from "@/adapter/in/hooks/useRefreshModes"
import { type Relays, useRelays } from "@/adapter/in/hooks/useRelays"
import { useRememberPlace } from "@/adapter/in/hooks/useRememberPlace"
import { useResourceDetail } from "@/adapter/in/hooks/useResourceDetail"
import { useResourceList } from "@/adapter/in/hooks/useResourceList"
import {
  type ResourceMemory,
  useResourceMemory,
} from "@/adapter/in/hooks/useResourceMemory"
import { useResourceSearch } from "@/adapter/in/hooks/useResourceSearch"
import { useRestartability } from "@/adapter/in/hooks/useRestartability"
import { restartNeed } from "@/adapter/in/hooks/useRestartUsersWork"
import type { RouteTestStart } from "@/adapter/in/hooks/useRouteTestWork"
import {
  type RowPicking,
  useRowSelection,
} from "@/adapter/in/hooks/useRowSelection"
import { useSavedClusters } from "@/adapter/in/hooks/useSavedClusters"
import {
  type ForwardPlaces,
  ForwardPlacesContext,
  forwardPlacesOf,
  useSavedForwards,
} from "@/adapter/in/hooks/useSavedForwards"
import { useSavedVersions } from "@/adapter/in/hooks/useSavedVersions"
import {
  type SaveWatch,
  saveWatch,
  useSaveProgress,
} from "@/adapter/in/hooks/useSaveProgress"
import { useCreateForecasts } from "@/adapter/in/hooks/useScheduleForecasts"
import {
  type SectionChoices,
  useSectionState,
} from "@/adapter/in/hooks/useSectionState"
import { type AutoConnect, useSession } from "@/adapter/in/hooks/useSession"
import { useSettings } from "@/adapter/in/hooks/useSettings"
import { type TabMemory, useTabMemory } from "@/adapter/in/hooks/useTabMemory"
import {
  type ReconnectState,
  useQuitRequests,
  useTabMenu,
  useTabs,
} from "@/adapter/in/hooks/useTabs"
import {
  deploymentOrigin,
  nodeOrigin,
  podOrigin,
  type TemporaryPods,
  useShownOrigin,
  useTemporaryPods,
} from "@/adapter/in/hooks/useTemporaryPods"
import {
  type DockedTerminal as DockedTerminalState,
  isLive,
  type Terminals,
  useTerminals,
} from "@/adapter/in/hooks/useTerminals"
import { type Tool, useToolPane } from "@/adapter/in/hooks/useToolPane"
import { useUpdateCheck } from "@/adapter/in/hooks/useUpdateCheck"
import { useUrlTrace } from "@/adapter/in/hooks/useUrlTrace"
import { useWindowTheme } from "@/adapter/in/hooks/useWindowTheme"
import { useWorkloadComparison } from "@/adapter/in/hooks/useWorkloadComparison"
import { useWslDistributions } from "@/adapter/in/hooks/useWslDistributions"
import { useZoom } from "@/adapter/in/hooks/useZoom"
import {
  useWaitItems,
  WaitPlaceContext,
  type WaitStore,
} from "@/adapter/in/hooks/wait-store"
import { Button } from "@/adapter/in/ui/button"
import { EscapeScope } from "@/adapter/in/ui/escape-scope"
import { ArrowUpIcon, PanelIcon, SettingsIcon } from "@/adapter/in/ui/icons"
import { focusCurrentRow } from "@/adapter/in/ui/table-focus"
import { Tabs, TabsContent } from "@/adapter/in/ui/tabs"
import { Tooltip, TooltipProvider } from "@/adapter/in/ui/tooltip"
import { podNeeds } from "@/domain/access"
import {
  type BulkAction,
  type BulkItem,
  canRestart,
} from "@/domain/bulk-change"
import {
  type ClientCertificate,
  certificateWarning,
} from "@/domain/certificate"
import { SENDING } from "@/domain/change"
import { changeQuestion } from "@/domain/change-question"
import { snapshotSourceOf } from "@/domain/claim-snapshots"
import {
  type ClusterConnection,
  type CredentialProblem,
  defaultNamespaceOf,
} from "@/domain/cluster"
import { pendingParts } from "@/domain/cluster-map"
import type { Sort } from "@/domain/columns"
import { type CreateStart, startRecreation } from "@/domain/create-start"
import { dataKindOfKind } from "@/domain/data-entries"
import { DEFAULT_DEBUG_IMAGE } from "@/domain/debug-profile"
import { isCrd } from "@/domain/deletion"
import { placeLabel, sameKindIn } from "@/domain/elsewhere"
import { errorText } from "@/domain/error-text"
import { isRefusalText } from "@/domain/forbidden"
import { sortForecasts } from "@/domain/forecast"
import { formatElapsed } from "@/domain/format"
import { readAgoNote, staleAge } from "@/domain/freshness"
import { goneFields } from "@/domain/gone"
import { normalIp } from "@/domain/ip-owner"
import { kubectlCommand } from "@/domain/kubectl"
import type { LaunchRequest } from "@/domain/launch"
import type { GoneRow } from "@/domain/list-diff"
import {
  hasTemplateBody,
  isSecretKind,
  manifestTemplate,
  toYaml,
} from "@/domain/manifest"
import { NO_MAP_FILTER, withoutMenuFilters } from "@/domain/map-filter"
import type { MapTarget } from "@/domain/map-locate"
import { lastMcpRead } from "@/domain/mcp"
import {
  ALL_NAMESPACES,
  type NamespaceScope,
  scopeKey,
  singleNamespace,
} from "@/domain/namespace-scope"
import { writersSince } from "@/domain/object-drift"
import { runningCount } from "@/domain/operation"
import {
  defaultContainerOf,
  eventUidOf,
  overviewOf,
  podContainers,
  podQueryOf,
  resourceEvents,
  uidOf,
} from "@/domain/overview"
import { ownChangesOf } from "@/domain/own-changes"
import { pinKey, togglePin } from "@/domain/pinned-kinds"
import { plural } from "@/domain/plural"
import { podMounts } from "@/domain/pod-mounts"
import { podTrouble } from "@/domain/pod-trouble"
import {
  canForward,
  forwardBlock,
  forwardPortsOf,
  forwardTargetOf,
  type PortForward,
  parsePort,
  skippedPortsOf,
} from "@/domain/port-forward"
import type { RbacSubject } from "@/domain/rbac"
import { asOfNote, NOT_RETRIED, singleNamespaceHint } from "@/domain/read-note"
import {
  formatReference,
  holdsSearch,
  type ParsedReference,
  parseReference,
  referenceIn,
  resolveReference,
  uidOfRowKey,
} from "@/domain/reference"
import { RELAY_IMAGE, relayManifest, relayProblem } from "@/domain/relay"
import {
  ARGO_CD_KINDS,
  apiGroupOf,
  type DiscoveredKind,
  groupByApiGroup,
  isSameKind,
  isSkippedGroup,
  type KindFailure,
  kindKey,
  kindsFromDiscovery,
  LIST_LIMIT,
  NETWORK_POLICY_KIND,
  NODE_KIND,
  namespaceOfRow,
  POD_KIND,
  RESOURCE_CATEGORIES,
  RESOURCE_KINDS,
  type ResourceKind,
  type ResourceRef,
  type ResourceRow,
  type ResourceTable,
  type RowDensity,
  refKey,
  refLabel,
  resourceRefOf,
  SERVICE_KIND,
  withArgoCd,
} from "@/domain/resource"
import { RESOURCE_QUOTA_KIND } from "@/domain/resource-quota"
import { revertForecasts } from "@/domain/revert-forecast"
import type { Label } from "@/domain/row-labels"
import { needsAttention, rowNote, rowStatus, rowTone } from "@/domain/row-tone"
import {
  editRunPod,
  runPodContainer,
  runPodFields,
  runPodProblem,
  runPodTemplate,
} from "@/domain/run-pod"
import { stuckReason } from "@/domain/save-progress"
import {
  isRememberable,
  removeSearch,
  renameSearch,
  saveSearch,
} from "@/domain/saved-search"
import {
  exactNamespaces,
  formatTerm,
  kindNamed,
  parseQuery,
  qualifiedKind,
  scopedKind,
  splitPrefix,
  withKind,
  withoutNamespaces,
  writtenKind,
} from "@/domain/search-query"
import type {
  SuggestionCommand,
  SuggestionGroup,
} from "@/domain/search-suggest"
import type { ServerVersion } from "@/domain/server-version"
import type { ColorScheme, SavedLink, SavedLogView } from "@/domain/settings"
import {
  type ConnectionTarget,
  isPasted,
  openedOrder,
  tabTitles,
} from "@/domain/tabs"
import { endsPod, nameSuffix } from "@/domain/temporary-pod"
import { terminalAppName, terminalBlocked } from "@/domain/terminal-app"
import { podKey, rowUsage } from "@/domain/usage"
import {
  accessText,
  lockReason,
  manifestLock,
  READ_ONLY,
  READ_ONLY_REASON,
  scopeNamespace,
  type WriteAccess,
} from "@/domain/write-access"
import { nodeCount, zoneBlock } from "@/domain/zones"
import type { ClusterApi, TerminalMode } from "@/port/cluster-api"
import type { AppCommand, DesktopApi, DesktopOs } from "@/port/desktop-api"
import type { SettingsStore } from "@/port/settings-store"

const ZOOM_STEPS = { zoomIn: 1, zoomOut: -1, zoomReset: 0 } as const

interface AppProps {
  api: ClusterApi
  desktop: DesktopApi
  settingsStore: SettingsStore
}

// The root of the UI. Receives port implementations as props and passes them to hooks.
// To keep state per tab and per pane, their contents (PickerTab, ClusterTab, MapPane, DetailPane,
// CreatePane) and the connection row (ActiveConnectionBar)
// also receive ports here and call hooks.
// Records and the forward list are redrawn on every arrival, so their subscribing parts
// (OperationsProvider, PortForwardsProvider)
// also receive ports here, to avoid redrawing other parts.
// Ports are not passed to parts in components/, only values and callbacks.
export function App({ api, desktop, settingsStore }: AppProps) {
  // Per tab, what is lost when going readonly or closing. Kept in state because it is rebuilt even
  // while the question text is shown.
  const [losses, setLosses] = useState<Record<string, TabLoss>>({})
  // Tab contents report it. Takes the tab ID as an argument and the function never changes (so the
  // reporter's effect runs only on value changes).
  const reportLoss = useCallback((tabId: string, loss: TabLoss) => {
    setLosses((current) => {
      if (sameLoss(current[tabId] ?? NO_LOSS, loss)) return current
      const { [tabId]: _, ...rest } = current
      return sameLoss(loss, NO_LOSS) ? rest : { ...rest, [tabId]: loss }
    })
  }, [])
  // Whether another tab currently holds the temporary Pod with that uid. Read when asked, so no
  // value that changes on every render is passed.
  const latestLosses = useRef(losses)
  useLayoutEffect(() => {
    latestLosses.current = losses
  })
  const isPodHeld = useCallback(
    (tabId: string, uid: string) =>
      Object.entries(latestLosses.current).some(
        ([id, { temporaryPods }]) =>
          id !== tabId && temporaryPods.some((pod) => pod.uid === uid),
      ),
    [],
  )
  // What is being asked in the band below the tab bar. There is one band, and a later question
  // replaces the earlier one.
  const [question, setQuestion] = useState<TabQuestion | null>(null)
  const {
    tabs,
    activeId,
    openTab,
    openLaunch,
    openSettings,
    selectTab,
    selectAdjacentTab,
    moveTab,
    moveActiveTab,
    closeTab,
    requestCloseTab,
    connectTab,
    disconnectErrors,
    reportDisconnectError,
    dismissDisconnectErrors,
    credentialProblems,
    unauthorizedWatchError,
    reconnectOf,
    reconnectTab,
    cancelReconnect,
    dismissReconnectError,
    restoreTabs,
    forgetFingerprint,
    changePasted,
    remember,
    state: tabsState,
  } = useTabs(api, {
    hasLoss: (id) => hasLoss(losses[id] ?? NO_LOSS),
    ask: (tabId) => setQuestion({ kind: "close-tab", tabId }),
  })
  // The box for typing where to go.
  const goTo = useGoTo()
  // A function that goes back or forward through viewed places in the selected tab. The selected
  // tab sets it (same as openTool).
  const moveInTab = useRef<((by: 1 | -1) => void) | null>(null)
  const [historyEnds, setHistoryEnds] = useState<Record<string, HistoryEnds>>(
    {},
  )
  const reportHistory = useCallback(
    (tabId: string, ends: HistoryEnds) =>
      setHistoryEnds((current) => ({ ...current, [tabId]: ends })),
    [],
  )
  // While Go To is open, the screen behind is not moved. The cluster picker and settings tabs have
  // no history.
  const moveInHistory = (by: 1 | -1) => {
    if (!goTo.open && tabs.some((tab) => tab.id === activeId && tab.connection))
      moveInTab.current?.(by)
  }
  // Whether the shortcut list is open. If Go To is requested while it is open, do not stack; open
  // after the list has closed.
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const goToNext = useRef(false)
  const shortcutsButton = useRef<HTMLButtonElement>(null)
  const showGoTo = () => {
    goToNext.current = shortcutsOpen
    if (shortcutsOpen) setShortcutsOpen(false)
    else goTo.show()
  }
  // Overall zoom and the shortcut list. By key on every OS, and from the menu too on macOS.
  const runApp = (command: AppCommand) => {
    if (command === "shortcuts") setShortcutsOpen(true)
    else zoom.step(ZOOM_STEPS[command])
  }
  // Decides per-OS keys (tab keys on Linux and Windows, terminal copy and paste).
  const os = useDesktopOs(desktop)
  useTabMenu(desktop, os, {
    activeId,
    openTab,
    requestCloseTab,
    selectAdjacentTab,
    moveActiveTab,
    move: moveInHistory,
    goTo: showGoTo,
    runApp,
  })
  useAppKeys(runApp)
  useMouseHistory(moveInHistory)
  // Whether any tab has something to lose on close. Requests to close the window or quit the app
  // ask if so.
  const lossTabs = tabs.filter((tab) => hasLoss(losses[tab.id] ?? NO_LOSS))
  // Color scheme and row height are settings shared by all tabs.
  const settings = useSettings(settingsStore, desktop)
  const zoom = useZoom(
    desktop,
    settings.settings.zoom,
    (make) => void settings.change(({ zoom }) => ({ zoom: make(zoom) })),
  )
  // Things remembered per tab (search text, pinned kinds, saved searches and so on).
  const memoryOf = useTabMemory(settings, { changePasted, remember })
  // Marks put on targets.
  const savedClusters = useSavedClusters(settings, { changePasted })
  const markOf = (tab: (typeof tabs)[number]) =>
    savedClusters.of(tab)?.mark ?? null
  // The writable scope and deadline are drawn from values held per connection (tab) by the port
  // implementation (Rust).
  const readOnly = useReadOnly(api)
  const consoleWindows = useConsoleWindowSync(
    desktop,
    settings.settings.hideConsoleWindows,
  )
  // Restores window position and size and open tabs from the previous run, and saves on change.
  // Auto-connect of restored tabs starts after the hide-console-window setting has arrived.
  const session = useSession(
    desktop,
    settings,
    { state: tabsState, restoreTabs },
    consoleWindows.applied,
  )
  // Targets passed at launch from a terminal. Opened after restoring the previous tabs.
  useLaunches(desktop, settings.settled, openLaunch)
  // The window is shown after applying the color scheme and restoring position and size.
  useWindowTheme(
    desktop,
    settings.settings.theme,
    settings.settled && session.windowRestored,
  )
  const updates = useUpdateCheck(desktop, {
    ready: settings.loaded,
    atStartup: settings.settings.checkForUpdates,
  })
  const settingsLabel = updates.newer
    ? `Global Settings, ${updates.newer} is available`
    : "Global Settings"
  // Before quitting, saves the window and tabs without waiting.
  const finishQuit = useQuitRequests(desktop, {
    hasLoss: () => lossTabs.length > 0,
    ask: () => setQuestion({ kind: "quit" }),
    beforeQuit: session.flush,
  })
  // Names of connected tabs. Tabs with the same name get a distinguishing mark.
  const titles = useMemo(() => tabTitles(tabs), [tabs])
  // Cluster (context) names per connection ID shown in the port forward list.
  const contexts = useMemo(
    () =>
      Object.fromEntries(
        tabs.flatMap((tab) =>
          tab.connection
            ? [
                [
                  tab.connection.id,
                  titles.get(tab.id)?.full ?? tab.connection.context,
                ],
              ]
            : [],
        ),
      ),
    [tabs, titles],
  )
  // Saved values and names per target, distributed to where forwards are started and listed.
  const forwardPlaces = forwardPlacesOf(tabs, activeId, {
    saved: savedClusters,
    known: settings.settings.clusters,
    nameOf: (connectionId) => contexts[connectionId] ?? connectionId,
  })
  // Origins per connection ID used by Operation Log. Records of closed tabs need them too, so kept
  // after closing.
  const [knownOrigins, setKnownOrigins] = useState<OperationOrigins>(new Map())
  const origins = rememberOrigins(
    knownOrigins,
    tabs.flatMap((tab) =>
      tab.kind === "cluster" && tab.connection
        ? [
            {
              connectionId: tab.connection.id,
              title: titles.get(tab.id)?.full ?? tab.connection.context,
              context: tab.connection.context,
              target: tab.target ?? null,
            },
          ]
        : [],
    ),
  )
  if (origins !== knownOrigins) setKnownOrigins(origins)
  // A reference chosen to open in another tab. That tab's contents receive and open it.
  const [openRequest, setOpenRequest] = useState<OpenRequest | null>(null)
  // The connection whose Connection Details is open. Opened from the connection name menu and the
  // button below a 403 reason.
  const [detailsFor, setDetailsFor] = useState<string | null>(null)
  // Pane width is kept across tabs and reopening (until the app closes).
  const [paneWidth, setPaneWidth] = useState<number | null>(null)
  const paneSize: PaneSize = {
    width: paneWidth,
    onWidthChange: setPaneWidth,
  }

  const activeTab = tabs.find((tab) => tab.id === activeId)
  // The selected tab's connection. null on the cluster picker and Global Settings tabs.
  const activeConnection = activeTab?.connection ?? null
  // Forget when switched to another connection, so that no dialog that was not opened appears on
  // returning to the original tab.
  if (detailsFor !== null && detailsFor !== activeConnection?.id)
    setDetailsFor(null)
  // Marks put on targets with the same context name but a different API server.
  const marksElsewhere = settings.settings.clusters.filter(
    ({ context, server, mark }) =>
      mark !== null &&
      context === activeConnection?.context &&
      server !== activeConnection.server,
  )
  // The tab the question is about. null for the app quit question.
  const askedTab =
    question === null || question.kind === "quit"
      ? null
      : (tabs.find((tab) => tab.id === question.tabId) ?? null)
  const asked = askedTab?.connection ?? null
  // The target name of a tab shown in questions and options. If marked, always add the mark as
  // text.
  const titleOf = (tab: (typeof tabs)[number]) => {
    const title = titles.get(tab.id)?.full ?? tab.connection?.context
    const mark = markOf(tab)
    return `${title ?? "New Tab"}${mark ? ` [${mark.name}]` : ""}`
  }
  // Tabs that can open a pasted reference. No connecting is done, so only connected tabs.
  const openTargets: OpenTarget[] = tabs.flatMap((tab) =>
    tab.connection
      ? [
          {
            tabId: tab.id,
            title: titleOf(tab),
            context: tab.connection.context,
            server: tab.connection.server,
          },
        ]
      : [],
  )
  // The question shown in the band. The text is extended from the forward list, so it is built in a
  // part that can read the list (QuestionBar).
  // null once there is no reason to ask.
  const questionConfirmation = (():
    | ((forwards: PortForward[]) => PaneConfirmation)
    | null => {
    if (question === null) return null
    if (question.kind === "read-only") {
      // Withdraw when there is nothing left to close, another tab is selected, the tab is already
      // readonly, or the tab is closed.
      if (
        question.tabId !== activeId ||
        !asked ||
        readOnly.isReadOnly(asked.id)
      )
        return null
      const confirmation = readOnlyConfirmation(
        losses[question.tabId] ?? NO_LOSS,
      )
      return confirmation && (() => confirmation)
    }
    if (question.kind === "close-tab") {
      // Withdraw when there is nothing left to lose or the tab was closed by another route.
      // Selecting another tab does not withdraw it, since the heading of the question identifies
      // it.
      const loss = askedTab ? (losses[askedTab.id] ?? NO_LOSS) : NO_LOSS
      if (!askedTab || !hasLoss(loss)) return null
      return (forwards) =>
        closeTabConfirmation(
          titleOf(askedTab),
          loss,
          asked !== null &&
            forwards.some((forward) => forward.connectionId === asked.id),
        )
    }
    // Withdraw when no tab has anything to lose. Do not quit (closing again quits without asking).
    if (lossTabs.length === 0) return null
    return (forwards) =>
      quitConfirmation(
        lossTabs.map((tab) => ({
          title: titleOf(tab),
          loss: losses[tab.id] ?? NO_LOSS,
        })),
        forwards.length > 0,
      )
  })()
  const asking = questionConfirmation !== null
  useEffect(() => {
    if (question !== null && !asking) setQuestion(null)
  }, [question, asking])
  // Confirmed in the band.
  const answerQuestion = () => {
    setQuestion(null)
    if (question === null) return
    if (question.kind === "read-only") {
      if (asked) void readOnly.set(asked.id, READ_ONLY)
    } else if (question.kind === "close-tab") {
      closeTab(question.tabId)
    } else {
      finishQuit()
    }
  }
  // The connection row button. Asks only when going Read-only with something to close (going
  // Writable loses nothing).
  const toggleReadOnly = (next: boolean) => {
    if (activeConnection === null) return
    if (next && readOnlyConfirmation(losses[activeId] ?? NO_LOSS) !== null) {
      setQuestion({ kind: "read-only", tabId: activeId })
      return
    }
    // A single operation makes everything Writable without a deadline. Scope and deadline are
    // chosen in the adjacent menu.
    void readOnly.set(
      activeConnection.id,
      next
        ? READ_ONLY
        : { kind: "writable", scope: { kind: "all" }, until: null },
    )
  }
  // Where to move focus when the write deadline band disappears.
  const readOnlyButton = useRef<HTMLButtonElement>(null)
  // A function returning namespaces to suggest as writable scope. The selected tab sets it (same as
  // openTool).
  const suggestNamespace = useRef<(() => string) | null>(null)
  // A function returning the namespace for external terminals (the one the list is narrowed to, or
  // the default). The selected tab sets it.
  const scopedNamespace = useRef<(() => string) | null>(null)
  const terminal = useExternalTerminal(desktop, settings.settings.terminalApp, {
    activeId,
    selectTab,
    namespaceOf: () => scopedNamespace.current?.() ?? "default",
  })
  const terminalBlockedOf = (tab: (typeof tabs)[number]) =>
    terminalBlocked(
      tab.kind === "cluster" && tab.connection
        ? (tab.target?.source ?? null)
        : null,
    )
  const askTerminal = (tabId: string) => {
    const connection = tabs.find((tab) => tab.id === tabId)?.connection
    if (connection) terminal.ask(tabId, connection.id)
  }
  const readOnlyError =
    activeConnection === null ? "" : readOnly.errorOf(activeConnection.id)
  // The selected tab's reconnect state and client certificate expiry (the newly read one if
  // reconnected).
  const activeReconnect =
    activeConnection === null ? null : reconnectOf(activeConnection.id)
  // The auto-refresh mode per tab.
  const refreshModes = useRefreshModes(api)
  const lastRead =
    activeConnection === null
      ? null
      : refreshModes.lastReadOf(activeConnection.id)
  const activeCertificate =
    activeReconnect?.certificate !== undefined
      ? activeReconnect.certificate
      : (activeConnection?.certificate ?? null)
  // Where to move focus in place of the buttons removed by the band's Cancel and Dismiss.
  const reconnectButton = useRef<HTMLButtonElement>(null)
  // A function opening a tool pane in the selected tab. The connection row is outside tab contents,
  // so the selected tab sets it.
  const openTool = useRef<((tool: Tool) => void) | null>(null)
  // Connected tabs selectable inside the detail pane as sources to read from and destinations for
  // copies.
  const connectedTabs = tabs.flatMap((tab) =>
    tab.connection
      ? [
          {
            id: tab.id,
            name: titleOf(tab),
            access: readOnly.watchError
              ? null
              : readOnly.accessOf(tab.connection.id),
            connectionId: tab.connection.id,
            version: tab.connection.version ?? null,
            reconnects: reconnectOf(tab.connection.id).count,
            signIn: credentialProblems.has(tab.connection.id),
          },
        ]
      : [],
  )
  // Tabs restored from the previous run but not connected. Used to say in all-cluster search
  // results that they were not searched.
  const unconnectedTabs = tabs.flatMap((tab) =>
    tab.kind === "cluster" && !tab.connection && tab.target
      ? [{ id: tab.id, name: tab.target.context }]
      : [],
  )
  // Kinds read by each tab, looked up by connection ID. Other tabs only look when pressed, so it is
  // not used for redraws.
  const tabKinds = useRef(new Map<string, TabKinds>())
  // A tool to open in another tab. Cleared once that tab receives it (not kept, as it may contain
  // Secret values).
  const [handoff, setHandoff] = useState<{ tabId: string; tool: Tool } | null>(
    null,
  )
  const openToolIn = (tabId: string, tool: Tool) => {
    selectTab(tabId)
    setHandoff({ tabId, tool })
  }
  // The missing permissions screen. Every tab shows the same contents, so open it in the selected
  // tab. On the picker or settings tab,
  // move to the rejected connection's tab and open it.
  const openMissing = (connectionIds: readonly string[]) => {
    const tool: Tool = { kind: "missing-permissions" }
    if (activeConnection) return openTool.current?.(tool)
    const tab =
      connectedTabs.find(({ connectionId }) =>
        connectionIds.includes(connectionId),
      ) ?? connectedTabs[0]
    if (tab) openToolIn(tab.id, tool)
  }
  // File transfers with containers. Some continue after the detail pane or tab is closed, so one is
  // held here.
  const [transfers] = useState(() => createTransferStore(api, desktop))
  // Waits, watches and known failures. They continue without the tab being selected, so one is held
  // here.
  const notices = useClusterNotices(api, desktop, {
    tabs,
    activeConnectionId: activeConnection?.id ?? null,
    saved: savedClusters,
    nameOf: titleOf,
    reconnectsOf: (connectionId) => reconnectOf(connectionId).count,
  })
  const activeWatch = activeConnection && notices.watchOf(activeConnection.id)
  // The bottom dock. Operation Log and the terminals and logs moved there by the selected tab.
  const dock = useBottomDock(activeId)
  // Where to move focus when a status bar item disappears.
  const logToggle = useRef<HTMLButtonElement>(null)

  return (
    <TooltipProvider>
      <Subscriptions api={api} forwardPlaces={forwardPlaces}>
        <div className="flex h-screen flex-col">
          {goTo.open && (
            <GoTo
              // If the tab changes while open, do not carry over the read list.
              key={activeId}
              api={api}
              tabId={activeId}
              connectionId={activeConnection?.id ?? null}
              kindsOf={(id) => tabKinds.current.get(id) ?? null}
              targets={openTargets}
              usedNamespaces={
                activeTab?.kind === "cluster"
                  ? memoryOf(activeTab).usedNamespaces
                  : []
              }
              onClose={goTo.close}
              onGo={(action) => {
                if (action.type === "place") {
                  setOpenRequest({
                    tabId: activeId,
                    kind: "place",
                    place: action.place,
                    notice: null,
                  })
                  return
                }
                if (action.type === "reference")
                  setOpenRequest({
                    tabId: action.tabId,
                    kind: "reference",
                    reference: action.reference,
                    namespaces: [],
                  })
                selectTab(action.tabId)
              }}
            />
          )}
          <ZoomNotice
            zoom={zoom.zoom}
            shown={zoom.noticed}
            error={zoom.error}
          />
          <SettingsNotice
            loadError={settings.loadError}
            filePath={settings.filePath}
            unreadable={settings.unreadable}
            saveError={settings.saveError}
            backupPath={settings.backupPath}
            revealError={settings.revealError}
            onReset={settings.reset}
            onRetry={settings.retry}
            onShowInFolder={settings.showInFolder}
            onDismissBackup={settings.dismissBackup}
          />
          {readOnly.watchError && (
            <p
              role="alert"
              className="border-b bg-destructive/10 px-3 py-1.5 text-sm break-words text-destructive"
            >
              {`Could not read the read-only state: ${readOnly.watchError}`}
            </p>
          )}
          {/* While the marker does not arrive, its absence could be mistaken for authentication
              succeeding, so report it in the same band as the readonly subscription failure.
              Reconnect can be pressed regardless of the marker, so do not disable it. */}
          {unauthorizedWatchError && (
            <p
              role="alert"
              className="border-b bg-destructive/10 px-3 py-1.5 text-sm break-words text-destructive"
            >
              {`Could not watch credential problems: ${unauthorizedWatchError}. Tabs are not marked when the API server rejects their credentials or when sign-in is required.`}
            </p>
          )}
          {/* If a closed tab's connection could not be disconnected, report it so that forwards
              left on the Rust side can be stopped. Not dismissed automatically. */}
          {disconnectErrors.length > 0 && (
            <div
              role="alert"
              className="flex items-start gap-2 border-b bg-destructive/10 px-3 py-1.5 text-sm break-words text-destructive"
            >
              <p className="min-w-0 flex-1 whitespace-pre-line">
                {disconnectErrors
                  .map(
                    ({ context, reason }) =>
                      `Could not disconnect from ${context}: ${reason}. Its port forwards may still be running. Stop them from Port forwards in the status bar.`,
                  )
                  .join("\n")}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={dismissDisconnectErrors}
              >
                Dismiss
              </Button>
            </div>
          )}
          <Tabs
            value={activeId}
            onValueChange={selectTab}
            className="min-h-0 flex-1 gap-0"
          >
            <TabBar
              tabs={tabs.map((tab) => ({
                id: tab.id,
                title:
                  tab.kind === "settings"
                    ? "Global Settings"
                    : (titles.get(tab.id)?.label ?? "New Tab"),
                fullTitle: tab.connection ? titleOf(tab) : undefined,
                mark: markOf(tab),
                readOnly: tab.connection
                  ? readOnly.isReadOnly(tab.connection.id)
                  : undefined,
                access: tab.connection
                  ? accessText(readOnly.accessOf(tab.connection.id))
                  : undefined,
                warning: tab.connection
                  ? (credentialWarning(
                      credentialProblems.get(tab.connection.id),
                    ) ?? notices.warningOf(tab.connection.id))
                  : undefined,
                unseen: tab.connection
                  ? notices.unseenOf(tab.connection.id)
                  : 0,
                // The band appears inside the selected tab's surface, so mark the target when
                // asking about a background tab.
                asking: asking && askedTab?.id === tab.id,
                terminalBlocked: terminalBlockedOf(tab),
              }))}
              activeId={activeId}
              onSelect={selectTab}
              onOpen={openTab}
              onClose={requestCloseTab}
              onMove={moveTab}
              onOpenInTerminal={askTerminal}
              os={os}
            >
              <Shortcuts
                os={os}
                open={shortcutsOpen}
                onOpenChange={setShortcutsOpen}
                // When opening Go To, move to the button first and then open, so that the
                // finalFocus called afterwards
                // does not let the list take focus back from Go To.
                onClosed={() => {
                  if (!goToNext.current) return
                  shortcutsButton.current?.focus()
                  goTo.show()
                }}
                finalFocus={() => {
                  const moved = goToNext.current
                  goToNext.current = false
                  return !moved
                }}
                buttonRef={shortcutsButton}
              />
              <Tooltip content={settingsLabel}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={settingsLabel}
                  className="relative"
                  onClick={openSettings}
                >
                  <SettingsIcon />
                  {updates.newer && (
                    <span
                      data-slot="update-mark"
                      className="absolute -top-0.5 -right-0.5 flex size-3.5 items-center justify-center rounded-full bg-primary text-primary-foreground"
                    >
                      <ArrowUpIcon className="size-2.5" />
                    </span>
                  )}
                </Button>
              </Tooltip>
            </TabBar>
            {/* The connection row. Reconnect and the readonly toggle act on the tab
                (connection), not the whole app, so they are inside the tab surface.
                The detail and add panes cover ClusterTab's contents and block them, so the row
                is placed outside (on the App side),
                allowing the switch with a pane open. Not shown on the cluster picker and Global
                Settings tabs. */}
            {activeConnection && activeReconnect && activeTab && (
              <ActiveConnectionBar
                leading={
                  <HistoryButtons
                    {...(historyEnds[activeId] ?? NO_HISTORY)}
                    os={os}
                    onMove={moveInHistory}
                  />
                }
                api={api}
                desktop={desktop}
                version={activeConnection.version ?? null}
                detailsOpen={detailsFor === activeConnection.id}
                onDetailsOpenChange={(open) =>
                  setDetailsFor(open ? activeConnection.id : null)
                }
                openTool={(tool) => openTool.current?.(tool)}
                suggestNamespace={() =>
                  suggestNamespace.current?.() ??
                  defaultNamespaceOf(activeConnection)
                }
                terminal={{
                  disabled: terminalBlockedOf(activeTab),
                  open: () => askTerminal(activeTab.id),
                }}
                goTo={{ shortcut: keyLabel("app.goTo", os), open: goTo.show }}
                title={
                  titles.get(activeTab.id)?.full ?? activeConnection.context
                }
                connectionId={activeConnection.id}
                mark={markOf(activeTab)}
                writable={
                  readOnly.accessOf(activeConnection.id).kind === "writable"
                }
                // So that people relying on marks do not read the absence of a mark as not
                // production.
                markNotice={
                  markOf(activeTab) ? "" : savedElsewhereText(marksElsewhere)
                }
                markEditor={
                  <ClusterMarkEditor
                    key={activeConnection.id}
                    mark={markOf(activeTab)}
                    others={marksElsewhere}
                    temporary={isPasted(activeTab)}
                    onChange={(mark) =>
                      savedClusters.update(activeTab, (current) => ({
                        ...current,
                        mark,
                      }))
                    }
                  />
                }
                certificate={activeCertificate}
                reconnect={activeReconnect}
                // While the mark subscription is failing no mark arrives, so it can be pressed in
                // its normal form.
                problem={credentialProblems.get(activeConnection.id) ?? null}
                onReconnect={() => void reconnectTab(activeId)}
                reconnectRef={reconnectButton}
                watchEntries={notices.watchEntries(activeTab)}
                status={
                  <>
                    {activeWatch && (
                      <WatchStatus
                        key={activeConnection.id}
                        watch={activeWatch}
                        fallback={reconnectButton}
                        onStop={() => notices.stopWatch(activeConnection.id)}
                        onResume={() =>
                          notices.resumeWatch(activeConnection.id)
                        }
                      />
                    )}
                    <RefreshModeMenu
                      chosen={refreshModes.chosenOf(activeConnection.id)}
                      mode={refreshModes.modeOf(activeConnection.id)}
                      busy={refreshModes.isBusy(activeConnection.id)}
                      lastRead={
                        lastRead === null ? null : dayTime(lastRead, Date.now())
                      }
                      onChange={(mode) =>
                        refreshModes.choose(activeConnection.id, mode)
                      }
                    />
                  </>
                }
              >
                <WriteAccessControls
                  access={readOnly.accessOf(activeConnection.id)}
                  locked={readOnly.watchError !== ""}
                  pending={readOnly.isPending(activeConnection.id)}
                  buttonRef={readOnlyButton}
                  suggest={() =>
                    suggestNamespace.current?.() ??
                    defaultNamespaceOf(activeConnection)
                  }
                  onToggle={toggleReadOnly}
                  onChange={(access) =>
                    void readOnly.set(activeConnection.id, access)
                  }
                />
              </ActiveConnectionBar>
            )}
            {/* The band is placed as a rounded frame inside the selected tab's surface. The
                selected tab's background runs through the padding into the contents and does not
                look joined to the band.
                Without a band there are no children, and the padding collapses to zero height. */}
            <div className="flex flex-col gap-2 p-2 empty:p-0 *:rounded-md *:border">
              {question !== null && questionConfirmation !== null && (
                <QuestionBar
                  // When the question changes, rebuild the band and move focus to the new
                  // question's cancel button.
                  key={
                    question.kind === "quit"
                      ? "quit"
                      : `${question.kind}/${question.tabId}`
                  }
                  confirmationOf={questionConfirmation}
                  onConfirm={answerQuestion}
                  onCancel={() => setQuestion(null)}
                />
              )}
              {terminal.asked && activeTab && (
                <OpenTerminalBar
                  // When replaced by another tab's question, move focus again.
                  key={terminal.asked.connectionId}
                  title={titleOf(activeTab)}
                  namespace={terminal.asked.namespace}
                  app={terminalAppName(
                    terminal.apps,
                    settings.settings.terminalApp,
                  )}
                  opening={terminal.asked.opening}
                  error={terminal.asked.error}
                  onOpen={() => void terminal.open()}
                  onCancel={terminal.cancel}
                />
              )}
              {/* Deadlines of unselected tabs are also reported with the connection name. */}
              <EndingSoonNotices
                tabs={tabs.flatMap((tab) =>
                  tab.connection
                    ? [
                        {
                          connectionId: tab.connection.id,
                          title: titleOf(tab),
                          access: readOnly.accessOf(tab.connection.id),
                          loss: losses[tab.id] ?? NO_LOSS,
                          pending: readOnly.isPending(tab.connection.id),
                        },
                      ]
                    : [],
                )}
                fallback={readOnlyButton}
                onChange={(connectionId, access) =>
                  void readOnly.set(connectionId, access)
                }
              />
              {/* Shown right below the toggle so that the position shows which tab the notice is
                  about. */}
              {readOnlyError && (
                <p
                  role="alert"
                  className="bg-destructive/10 px-3 py-1.5 text-sm break-words text-destructive"
                >
                  {`Could not change the read-only state of this tab: ${readOnlyError}`}
                </p>
              )}
              {activeConnection &&
                activeReconnect &&
                (activeReconnect.pending || activeReconnect.error !== null) && (
                  <ActiveReconnectNotice
                    // Do not carry the URL confirmation question over to another connection.
                    key={activeConnection.id}
                    desktop={desktop}
                    reconnect={activeReconnect}
                    certificate={activeCertificate}
                    onCancel={() => cancelReconnect(activeId)}
                    onDismiss={() => dismissReconnectError(activeId)}
                    focusReconnect={() => reconnectButton.current?.focus()}
                  />
                )}
            </div>
            {/* Contents are rendered in opening order. Reordering tabs does not move them in the
                DOM, so scroll position and focus are kept.
                Tabs and contents are tied by value, so the tie holds even when the order
                differs. */}
            {openedOrder(tabs).map((tab) => (
              // Unselected tabs keep their contents too, so typed values and lists are not lost.
              <TabsContent
                key={tab.id}
                value={tab.id}
                keepMounted
                className="min-h-0 overflow-auto"
              >
                {tab.kind === "settings" ? (
                  <GlobalSettings
                    theme={settings.settings.theme}
                    onThemeChange={settings.setTheme}
                    zoom={{
                      zoom: zoom.zoom,
                      error: zoom.error,
                      os,
                      onChange: zoom.set,
                    }}
                    hideConsoleWindows={settings.settings.hideConsoleWindows}
                    consoleWindowCapability={consoleWindows.capability}
                    consoleWindowSyncError={consoleWindows.syncError}
                    onHideConsoleWindowsChange={settings.setHideConsoleWindows}
                    terminal={{
                      apps: terminal.apps,
                      error: terminal.appsError,
                      chosen: settings.settings.terminalApp,
                      onChange: (terminalApp) =>
                        void settings.change(() => ({ terminalApp })),
                    }}
                    debugImages={settings.settings.debugImages}
                    onDebugImagesChange={(make) =>
                      void settings.change(({ debugImages }) => ({
                        debugImages: make(debugImages),
                      }))
                    }
                    links={settings.settings.links}
                    onLinksChange={(make) =>
                      void settings.change(({ links }) => ({
                        links: make(links),
                      }))
                    }
                    about={
                      <AboutSettings
                        desktop={desktop}
                        updates={updates}
                        atStartup={settings.settings.checkForUpdates}
                        onAtStartupChange={(checkForUpdates) =>
                          void settings.change(() => ({ checkForUpdates }))
                        }
                      />
                    }
                  />
                ) : tab.connection ? (
                  // Always present regardless of the mode. Adding and removing it would recreate
                  // the tab contents.
                  <SavedColumnsContext value={settings.settings.columns}>
                    <RefreshModeContext
                      value={refreshModes.modeOf(tab.connection.id)}
                    >
                      <ConnectedTabsContext value={connectedTabs}>
                        <ClusterMarkContext value={markOf(tab)}>
                          <WaitPlaceContext value={notices.placeOf(tab)}>
                            <KnownFailuresContext value={notices.knownOf(tab)}>
                              <ClusterTab
                                memory={memoryOf(tab)}
                                api={api}
                                desktop={desktop}
                                connection={tab.connection}
                                connectionName={titleOf(tab)}
                                active={tab.id === activeId}
                                rowDensity={settings.settings.rowDensity}
                                columns={settings.settings.columns}
                                logView={settings.settings.logView}
                                onLogViewChange={(logView) =>
                                  void settings.change(() => ({ logView }))
                                }
                                access={readOnly.accessOf(tab.connection.id)}
                                reconnect={reconnectOf(tab.connection.id)}
                                credentialsRejected={credentialProblems.has(
                                  tab.connection.id,
                                )}
                                signInReason={signInReasonOf(
                                  credentialProblems.get(tab.connection.id),
                                )}
                                colorScheme={settings.colorScheme}
                                paneSize={paneSize}
                                os={os}
                                tabId={tab.id}
                                openTargets={openTargets}
                                tabKinds={tabKinds.current}
                                unconnectedTabs={unconnectedTabs}
                                openRequest={
                                  openRequest?.tabId === tab.id
                                    ? openRequest
                                    : null
                                }
                                onOpenRequest={(request) => {
                                  setOpenRequest(request)
                                  selectTab(request.tabId)
                                }}
                                onOpenRequestDone={() => setOpenRequest(null)}
                                onShowIdentity={() =>
                                  setDetailsFor(tab.connection?.id ?? null)
                                }
                                moveInTab={moveInTab}
                                onHistoryChange={reportHistory}
                                openTool={openTool}
                                suggestNamespace={suggestNamespace}
                                scopedNamespace={scopedNamespace}
                                copy={{
                                  own: tab.id,
                                  openIn: openToolIn,
                                }}
                                handedTool={
                                  handoff?.tabId === tab.id
                                    ? handoff.tool
                                    : null
                                }
                                onToolTaken={() => setHandoff(null)}
                                onLossChange={reportLoss}
                                transfers={transfers}
                                dock={dock}
                                isPodHeld={isPodHeld}
                                onRowDensityChange={settings.setRowDensity}
                                onColumnsChange={settings.setColumns}
                                onRead={refreshModes.reportRead}
                              />
                            </KnownFailuresContext>
                          </WaitPlaceContext>
                        </ClusterMarkContext>
                      </ConnectedTabsContext>
                    </RefreshModeContext>
                  </SavedColumnsContext>
                ) : (
                  <PickerTab
                    api={api}
                    desktop={desktop}
                    autoConnect={session.autoConnect}
                    restore={
                      tab.target
                        ? {
                            target: tab.target,
                            forget: () => forgetFingerprint(tab.id),
                          }
                        : null
                    }
                    launch={tab.launch ?? null}
                    recent={settings.settings.recentTargets}
                    folder={{
                      saved: settings.settings.kubeconfigFolder,
                      remember: (kubeconfigFolder) =>
                        void settings.change(() => ({ kubeconfigFolder })),
                    }}
                    onConnected={(connection, target, restored) => {
                      connectTab(tab.id, connection, target)
                      // Duplicates, entries over the limit and pasted ones are removed before
                      // saving (tidySettings).
                      if (!restored)
                        void settings.change(({ recentTargets }) => ({
                          recentTargets: [target, ...recentTargets],
                        }))
                    }}
                    onDisconnectError={reportDisconnectError}
                  />
                )}
              </TabsContent>
            ))}
          </Tabs>
          <OperationLogDock
            desktop={desktop}
            origins={origins}
            os={os}
            toggleRef={logToggle}
            missing={{
              disabled:
                connectedTabs.length === 0
                  ? "Connect to a cluster to check them."
                  : null,
              onOpen: openMissing,
            }}
            dock={dock}
            items={{
              waiting: (
                <WaitsStatus
                  store={notices.waits}
                  onGone={() => logToggle.current?.focus()}
                />
              ),
              mcp: <McpStatus onGone={() => logToggle.current?.focus()} />,
              transfers: (
                <TransfersStatus
                  store={transfers}
                  onGone={() => logToggle.current?.focus()}
                />
              ),
              forwards: (
                <PortForwardsStatus
                  api={api}
                  desktop={desktop}
                  onForwardToHost={
                    activeConnection
                      ? () => openTool.current?.({ kind: "relay" })
                      : null
                  }
                  onGone={() => logToggle.current?.focus()}
                />
              ),
            }}
          />
        </div>
      </Subscriptions>
    </TooltipProvider>
  )
}

// The About section of Global Settings. Reads the environment when the tab is opened. Held by App
// because update checks also run at startup.
function AboutSettings({
  desktop,
  updates,
  atStartup,
  onAtStartupChange,
}: {
  desktop: DesktopApi
  updates: ReturnType<typeof useUpdateCheck>
  atStartup: boolean
  onAtStartupChange: (on: boolean) => void
}) {
  const about = useAbout(desktop)
  const onCopy = useClipboard(desktop)
  return (
    <About
      read={about.read}
      onReload={about.reload}
      onCopy={onCopy}
      onShowCrash={about.showCrash}
      update={updates.update}
      onCheck={updates.check}
      atStartup={atStartup}
      onAtStartupChange={onAtStartupChange}
      onOpenReleases={about.openReleases}
      openError={about.openError}
    />
  )
}

// The reason requests are stopped by an auth command failure. null if not stopped.
function signInReasonOf(problem: CredentialProblem | undefined): string | null {
  return problem?.kind === "signInRequired" ? problem.reason : null
}

// Text added to the heading description of a tab with unusable credentials.
function credentialWarning(
  problem: CredentialProblem | undefined,
): string | undefined {
  if (problem === undefined) return undefined
  return problem.kind === "signInRequired"
    ? "sign-in required"
    : "credentials rejected"
}

// The connection row of the selected tab. Builds the contents of the connection name menu.
function ActiveConnectionBar({
  api,
  desktop,
  openTool,
  suggestNamespace,
  terminal,
  goTo,
  connectionId,
  version = null,
  reconnect,
  detailsOpen,
  onDetailsOpenChange,
  certificate,
  markEditor,
  markNotice,
  watchEntries,
  ...props
}: Omit<ComponentProps<typeof ConnectionBar>, "menu" | "certificateWarning"> &
  Pick<
    ConnectionMenuContext,
    "detailsOpen" | "onDetailsOpenChange" | "watchEntries" | "terminal" | "goTo"
  > & {
    api: ClusterApi
    desktop: DesktopApi
    openTool: (tool: Tool) => void
    suggestNamespace: () => string
    // The client certificate expiry of this connection.
    certificate: ClientCertificate | null
    // The mark editor placed in Connection Details.
    markEditor: ReactNode
    // Notice that the mark is on another API server. Empty if none.
    markNotice: string
  }) {
  const { now } = useNow(certificate !== null)
  const menu = useConnectionMenu(api, desktop, {
    connectionId,
    version,
    reconnects: reconnect.count,
    detailsOpen,
    onDetailsOpenChange,
    openTool,
    suggestNamespace,
    terminal,
    goTo,
    certificate,
    now,
    watchEntries,
  })
  return (
    <ConnectionBar
      connectionId={connectionId}
      version={version}
      reconnect={reconnect}
      menu={{ ...menu, extra: markEditor, notice: markNotice }}
      certificateWarning={certificateWarning(certificate, now)}
      {...props}
    />
  )
}

// The reconnect band of the selected tab.
function ActiveReconnectNotice({
  desktop,
  ...props
}: Omit<ComponentProps<typeof ReconnectNotice>, "link" | "now"> & {
  desktop: DesktopApi
}) {
  const link = useLinkQuestion(desktop)
  const { now } = useNow(props.certificate !== null)
  return <ReconnectNotice link={link} now={now} {...props} />
}

// The Read-only toggle and scope and deadline menu at the right end of the connection row. The
// clock advancing the remaining time is confined here.
function WriteAccessControls({
  access,
  locked,
  pending,
  buttonRef,
  suggest,
  onToggle,
  onChange,
}: {
  access: WriteAccess
  locked: boolean
  pending: boolean
  buttonRef: RefObject<HTMLButtonElement | null>
  suggest: () => string
  onToggle: (readOnly: boolean) => void
  onChange: (access: WriteAccess) => void
}) {
  const { now } = useNow(true)
  return (
    <div className="flex shrink-0 items-center">
      <ReadOnlyToggle
        access={access}
        now={now}
        locked={locked}
        pending={pending}
        onChange={onToggle}
        buttonRef={buttonRef}
      />
      <WriteAccessMenu
        access={access}
        now={now}
        disabled={locked || pending}
        suggest={suggest}
        onChange={onChange}
      />
    </div>
  )
}

// Band for tabs whose write deadline is near. One per tab. Extension starts from the current
// deadline (so it ends 30 minutes after the time in the band).
function EndingSoonNotices({
  tabs,
  fallback,
  onChange,
}: {
  tabs: {
    connectionId: string
    title: string
    access: WriteAccess
    loss: TabLoss
    pending: boolean
  }[]
  fallback: RefObject<HTMLButtonElement | null>
  onChange: (connectionId: string, access: WriteAccess) => void
}) {
  const { now } = useNow(true)
  return tabs.map(({ connectionId, title, access, loss, pending }) => {
    if (access.kind === "readOnly" || access.until === null) return null
    const { until } = access
    if (until - now > ENDING_SOON_MS) return null
    return (
      <WriteAccessNotice
        key={connectionId}
        text={endingSoonText(title, loss, deadlineText(until, now))}
        pending={pending}
        fallback={fallback}
        onExtend={() =>
          onChange(connectionId, { ...access, until: until + EXTEND_MS })
        }
      />
    )
  })
}

// Subscriptions held once each for the whole app.
function Subscriptions({
  api,
  forwardPlaces,
  children,
}: {
  api: ClusterApi
  forwardPlaces: ForwardPlaces
  children: ReactNode
}) {
  return (
    <OperationsProvider api={api}>
      <ForwardPlacesContext value={forwardPlaces}>
        <PortForwardsProvider api={api}>
          <McpServersProvider api={api}>{children}</McpServersProvider>
        </PortForwardsProvider>
      </ForwardPlacesContext>
    </OperationsProvider>
  )
}

// Subscribes the port forward list of all clusters only once and distributes it via
// PortForwardsContext.
// The list arrives every time the TCP connection count changes, so the state is confined here.
// children are not redrawn; only the parts reading the list (PortForwardsStatus and Pod DetailPane)
// are.
function PortForwardsProvider({
  api,
  children,
}: {
  api: ClusterApi
  children: ReactNode
}) {
  const list = usePortForwardList(api)
  return <PortForwardsContext value={list}>{children}</PortForwardsContext>
}

// Distributes running MCP servers to the start screen, status bar and connection name menu.
function McpServersProvider({
  api,
  children,
}: {
  api: ClusterApi
  children: ReactNode
}) {
  const servers = useMcpServerList(api)
  return <McpServersContext value={servers}>{children}</McpServersContext>
}

// Subscribes operation records only once and distributes to the bottom dock (all), logs (changes
// from this app only) and missing permissions screen (403 only).
// Records arrive on every request, so the state is confined here. children are not redrawn.
export function OperationsProvider({
  api,
  children,
}: {
  api: Pick<ClusterApi, "watchOperations">
  children: ReactNode
}) {
  const { operations, error } = useOperationLog(api)
  const [wanted, setWanted] = useState<{ id: number } | null>(null)
  const log = useMemo(
    () => ({ operations, error, wanted }),
    [operations, error, wanted],
  )
  // Redraws detail panes showing logs only when changes are added or altered.
  const found = useMemo(() => ownChangesOf(operations), [operations])
  const [changes, setChanges] = useState(found)
  if (JSON.stringify(found) !== JSON.stringify(changes)) setChanges(found)
  const own = useMemo(
    () => ({ changes, show: (id: number) => setWanted({ id }) }),
    [changes],
  )
  const missing = useMissingFrom(operations)
  return (
    <OperationsContext value={log}>
      <MissingPermissionsContext value={missing}>
        <OwnChangesContext value={own}>{children}</OwnChangesContext>
      </MissingPermissionsContext>
    </OperationsContext>
  )
}

// The box for typing where to go. Reads only the list of the typed kind to build candidates.
function GoTo({
  api,
  tabId,
  connectionId,
  kindsOf,
  targets,
  usedNamespaces,
  onGo,
  onClose,
}: {
  api: ClusterApi
  // The selected tab and its connection. null if not connected.
  tabId: string
  connectionId: string | null
  kindsOf: TabKindsOf
  targets: readonly OpenTarget[]
  // Namespaces whose rows were read before.
  usedNamespaces: readonly string[]
  onGo: (action: GoToAction) => void
  onClose: () => void
}) {
  const [text, setText] = useState("")
  const tabKinds = connectionId === null ? null : kindsOf(connectionId)
  const kinds = tabKinds?.kinds ?? []
  // A pasted reference has a fixed destination, so no list is read.
  const words = parseReference(text) ? null : readWords(text, kinds)
  const kind = words?.kind ?? null
  const { read, retry } = useGoToRows(api, connectionId, kind, usedNamespaces)
  const { groups, note } = goToGroups({
    text,
    kinds,
    table: read.state === "read" ? read.table : null,
    tabId,
    targets,
  })
  const notes = [
    note,
    read.state === "read" ? read.note : null,
    // If some kinds could not be read, there are kinds not among the candidates.
    text.trim() !== "" && kind === null ? tabKinds?.note : null,
  ].filter(Boolean)
  return (
    <GoToBox
      text={text}
      groups={groups}
      note={notes.length === 0 ? null : notes.join(" ")}
      reading={read.state === "reading" ? `Reading ${kind?.label}…` : null}
      // With only a kind, can move to the list even before reading finishes.
      held={read.state === "reading" && words?.rest.length !== 0}
      failure={
        read.state === "failed"
          ? {
              text: `Could not read ${kind?.label}: ${read.reason}`,
              onRetry: retry,
            }
          : null
      }
      onTextChange={setText}
      onPick={({ action }) => onGo(action)}
      onClose={onClose}
    />
  )
}

// The band below the tab bar. To add the forwards that will stop to the close-tab and quit-app
// questions,
// it reads the list inside PortForwardsProvider and builds the text.
function QuestionBar({
  confirmationOf,
  onConfirm,
  onCancel,
}: {
  confirmationOf: (forwards: PortForward[]) => PaneConfirmation
  onConfirm: () => void
  onCancel: () => void
}) {
  const { forwards } = use(PortForwardsContext)
  return (
    <ConfirmationBar
      confirmation={confirmationOf(forwards)}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  )
}

// The bottom edge of the window. Shows the status bar and, when opened, Operation Log.
// Records arrive on every request, so reading is confined here to avoid redrawing tab contents.
// items are shown to the left of the status bar's Operation Log button.
const NO_ORIGINS: OperationOrigins = new Map()
const NO_HISTORY: HistoryEnds = { back: null, forward: null }
const NO_MISSING = { disabled: null, onOpen: () => {} }
export function OperationLogDock({
  desktop,
  origins = NO_ORIGINS,
  os = null,
  toggleRef,
  missing = NO_MISSING,
  dock: given,
  items,
}: {
  desktop: Pick<DesktopApi, "writeClipboardText">
  // Title and source per connection ID.
  origins?: OperationOrigins
  // OS. Used for the quoting rules of kubectl commands.
  os?: DesktopOs | null
  // The Operation Log button. If absent, one is used only inside this component.
  toggleRef?: RefObject<HTMLButtonElement | null>
  // Opens the missing permissions screen. Passes IDs of rejected connections (most recently
  // rejected first). disabled is why it cannot open.
  missing?: {
    disabled: string | null
    onOpen: (connectionIds: readonly string[]) => void
  }
  // Whether open and the items moved by cluster tabs. If absent, one is used only inside this
  // component.
  dock?: BottomDock
  items?: StatusItems
}) {
  const ownDock = useBottomDock("")
  const dock = given ?? ownDock
  const { open, setOpen, selected } = dock
  // After closing, keep rendering until it has slid down and finished disappearing.
  const shown = useClosingValue(open ? true : null)
  // Keeps the dragged height even after closing and reopening.
  const [height, setHeight] = useState<number | null>(null)
  const log = use(OperationsContext)
  const refused = use(MissingPermissionsContext).missing
  const view = useOperationView(log.operations, origins)
  const copyText = useClipboard(desktop)
  // Asked by a log divider to show that record.
  const { wanted } = log
  // biome-ignore lint/correctness/useExhaustiveDependencies: show only once when asked
  useEffect(() => {
    if (!wanted) return
    setOpen(true)
    dock.select(OPERATIONS)
    view.show(wanted.id)
  }, [wanted])
  // The log disappears along with the close button, so return focus to the toggle button.
  const ownToggle = useRef<HTMLButtonElement>(null)
  const toggle = toggleRef ?? ownToggle
  const logId = useId()
  const running = useMemo(() => runningCount(log.operations), [log.operations])
  // Terminals and logs moved to the bottom dock. While one is selected and shown, closing returns
  // focus to this button.
  const dockToggle = useRef<HTMLButtonElement>(null)
  const inDock = selected !== OPERATIONS
  // Removing a terminal or log also removes the pressed button.
  const count = dock.items.length
  const before = useRef(count)
  useEffect(() => {
    if (count < before.current && document.activeElement === document.body)
      toggle.current?.focus()
    before.current = count
  }, [count, toggle])

  return (
    <>
      {(shown.shown || dock.kept) && (
        <BottomPanel
          id={logId}
          tabs={[
            {
              id: OPERATIONS,
              label: "Operation Log",
              actions: (
                <OperationLogControls
                  filter={view.filter}
                  onFilterChange={view.setFilter}
                  cluster={view.cluster}
                  clusters={view.clusters}
                  onClusterChange={view.setCluster}
                  rowCount={view.rows.length}
                  markdown={() => view.markdown(SAVE_TIME.long)}
                  onCopy={copyText}
                  missing={{
                    count: refused.length,
                    disabled: missing.disabled,
                    onOpen: () =>
                      missing.onOpen(
                        refused.map(({ connectionId }) => connectionId),
                      ),
                  }}
                />
              ),
              body: (
                <OperationLog
                  rows={view.rows}
                  filtered={view.filtered}
                  error={log.error}
                  selectedKey={view.selectedKey}
                  onSelect={view.select}
                  onToggle={view.toggle}
                  reveal={view.reveal}
                  onRevealed={view.revealed}
                  commandOf={(operation) =>
                    kubectlCommand(
                      operation,
                      origins.get(operation.connectionId ?? "") ?? null,
                      os === "windows" ? "powershell" : "posix",
                    )
                  }
                  onCopy={copyText}
                />
              ),
            },
            ...dock.items.map(({ id, label }) => ({ id, label })),
          ]}
          selected={selected}
          onSelect={dock.select}
          hidden={!shown.shown}
          dockRef={dock.kept ? dock.setHost : undefined}
          height={height}
          onHeightChange={setHeight}
          open={shown.open}
          onClosed={shown.onClosed}
          onClose={() => {
            const button = inDock ? dockToggle : toggle
            button.current?.focus()
            setOpen(false)
          }}
        />
      )}
      <StatusBar
        running={running}
        logOpen={open && !inDock}
        logId={logId}
        onToggleLog={() => {
          dock.select(OPERATIONS)
          setOpen(!open || inDock)
        }}
        toggleRef={toggle}
        items={{
          ...items,
          docked: count > 0 && (
            <Button
              ref={dockToggle}
              variant={open && inDock ? "secondary" : "ghost"}
              size="xs"
              aria-expanded={open && inDock}
              aria-controls={open && inDock ? logId : undefined}
              onClick={() => {
                if (!inDock) dock.select(dock.items[count - 1].id)
                setOpen(!open || !inDock)
              }}
            >
              <PanelIcon />
              {dockedText(dock.items)}
            </Button>
          ),
        }}
      />
    </>
  )
}

// List of background transfers in the status bar.
function TransfersStatus({
  store,
  onGone,
}: {
  store: TransferStore
  // This item disappeared while it had focus.
  onGone: () => void
}) {
  const transfers = useBackgroundTransfers(store)
  return (
    <TransfersButton
      transfers={transfers}
      onCancel={store.cancel}
      onReveal={store.reveal}
      onDismiss={store.dismiss}
      onGone={onGone}
    />
  )
}

// The list of waiting tasks and their results in the status bar.
function WaitsStatus({
  store,
  onGone,
}: {
  store: WaitStore
  // This item disappeared while it had focus.
  onGone: () => void
}) {
  return (
    <WaitsButton
      items={useWaitItems(store)}
      onCancel={store.cancel}
      onDismiss={(ids) => ids.forEach(store.dismiss)}
      onGone={onGone}
    />
  )
}

// The port forward list of all clusters in the status bar.
function PortForwardsStatus({
  api,
  desktop,
  onGone,
  onForwardToHost,
}: {
  api: ClusterApi
  desktop: DesktopApi
  // Opens the relay tool in the selected tab. null for a tab not yet connected.
  onForwardToHost: (() => void) | null
  // This item disappeared while it had focus.
  onGone: () => void
}) {
  const portForwards = usePortForwards(api, desktop)
  const { nameOf, hostOf } = use(ForwardPlacesContext)
  const saved = useSavedForwards(portForwards)
  return (
    <PortForwardsButton
      forwards={portForwards.forwards}
      saved={saved}
      isSaved={saved.isSaved}
      onSave={saved.save}
      error={portForwards.error}
      unreadable={portForwards.unreadable}
      onGone={onGone}
      onForwardToHost={onForwardToHost}
      contextOf={nameOf}
      hostOf={hostOf}
      onOpen={(url) => void portForwards.open(url)}
      onStop={(forward) => void portForwards.stop(forward)}
    />
  )
}

// Running MCP servers in the status bar.
function McpStatus({ onGone }: { onGone: () => void }) {
  const { servers, attemptOf, stop } = use(McpServersContext)
  const { nameOf } = use(ForwardPlacesContext)
  const { operations } = use(OperationsContext)
  const { show } = use(OwnChangesContext)
  return (
    <McpServersButton
      servers={servers}
      contextOf={nameOf}
      lastReadOf={(server) => lastMcpRead(operations, server)}
      attemptOf={attemptOf}
      onShowRead={({ id }) => show(id)}
      onStop={stop}
      onGone={onGone}
    />
  )
}

// A tab not yet connected. Shows the cluster picker.
function PickerTab({
  api,
  desktop,
  autoConnect,
  restore,
  launch,
  recent,
  folder,
  onConnected,
  onDisconnectError,
}: {
  api: ClusterApi
  desktop: DesktopApi
  // Queue to request auto-connect. Also used by a new tab that waited for it to arrive.
  autoConnect: AutoConnect
  // Target of a tab restored from the previous run. null for a new tab.
  restore: PickerRestore | null
  // Target passed at launch from a terminal.
  launch: LaunchRequest | null
  // Recently connected targets, newest first.
  recent: readonly ConnectionTarget[]
  folder: PickerFolder
  onConnected: (
    connection: ClusterConnection,
    target: ConnectionTarget,
    restored: boolean,
  ) => void
  // Could not disconnect an unused connection. Closing the tab removes this component too, so App
  // reports it in a band.
  onDisconnectError: (context: string, cause: unknown) => void
}) {
  // New and restored tabs are always opened readonly by Rust. To change things, make it Writable
  // with the tab button.
  const picker = useClusterPicker(
    api,
    desktop,
    onConnected,
    onDisconnectError,
    autoConnect,
    restore,
    folder,
    launch,
  )
  const wsl = useWslDistributions(desktop, picker.mode === "wsl")
  const link = useLinkQuestion(desktop)
  const { now } = useNow(true)

  return (
    <ClusterPicker
      mode={picker.mode}
      path={picker.path}
      choices={picker.choices}
      files={picker.files}
      recent={recent}
      missing={picker.missing}
      skipped={picker.skipped}
      selected={picker.selected}
      aws={picker.aws}
      loading={picker.loading}
      connecting={picker.connecting}
      error={picker.error}
      failure={picker.failure}
      output={picker.output}
      link={link}
      now={now}
      waiting={picker.waiting}
      canWait={picker.canWait}
      restoreNotice={picker.restoreNotice}
      wsl={wsl}
      distribution={picker.distribution}
      launchNamespace={picker.launchNamespace}
      onModeChange={picker.changeMode}
      onPickFile={() => void picker.pickFile()}
      onPickFolder={() => void picker.pickFolder()}
      onLoadText={picker.loadText}
      onDistribution={picker.chooseDistribution}
      onSelect={picker.select}
      onRecent={picker.chooseRecent}
      onAwsProfile={picker.chooseAwsProfile}
      onSearch={picker.startSearch}
      onConnect={picker.connect}
      onWait={() => void picker.connectWhenReachable()}
      onCancel={picker.cancel}
    />
  )
}

// Fixed kinds and Argo CD kinds. For kinds found by discovery that match these, the fixed one is
// used;
// other kinds are added per API group at the end of the left list.
const BUILT_IN_KINDS = [...RESOURCE_KINDS, ...ARGO_CD_KINDS]

// Of the groups whose kinds could not be read, those missing from the left list and search.
// Groups shown in neither list nor search (such as metrics.k8s.io) do not change the shown kinds
// even if unreadable.
function unreadGroups(failed: KindFailure[]): KindFailure[] {
  return failed.filter(({ groupVersion }) => !isSkippedGroup(groupVersion))
}

// Notice shown when the search across all kinds could not search every kind in the cluster. Do not
// make it look as though all kinds were searched.
function kindsNoteOf(discovery: {
  kinds: DiscoveredKind[] | null
  failed: KindFailure[]
  error: string | null
}): string | null {
  if (discovery.kinds === null) {
    return discovery.error === null
      ? "Still checking the cluster for other kinds. Only the built-in kinds were searched so far."
      : `Only the built-in kinds were searched: could not list the cluster's kinds (${discovery.error}).`
  }
  const failed = unreadGroups(discovery.failed)
  return failed.length === 0
    ? null
    : `These API groups were not searched: ${failed
        .map(({ groupVersion, reason }) => `${groupVersion} (${reason})`)
        .join(", ")}.`
}

// A tab after connecting. It shows the search box at the top, the resource kinds on the left, and
// the list of the selected kind on the right. Choosing Cluster Map on the left shows the map
// instead of the search box and the list. Selecting a row slides the detail pane in from the right.
function ClusterTab({
  api,
  desktop,
  connection,
  connectionName,
  active,
  rowDensity,
  columns,
  logView,
  access,
  reconnect,
  signInReason,
  credentialsRejected,
  colorScheme,
  paneSize,
  os,
  tabId,
  openTargets,
  tabKinds,
  unconnectedTabs,
  openRequest,
  onOpenRequest,
  onOpenRequestDone,
  onShowIdentity,
  openTool,
  moveInTab,
  onHistoryChange,
  suggestNamespace,
  scopedNamespace,
  copy,
  handedTool,
  onToolTaken,
  onLossChange,
  isPodHeld,
  onRowDensityChange,
  onColumnsChange,
  onRead,
  onLogViewChange,
  memory,
  transfers,
  dock,
}: {
  api: ClusterApi
  desktop: DesktopApi
  connection: ClusterConnection
  // Name of the connection, with a mark that tells apart connections of the same name. Shown in the
  // question that confirms a change.
  connectionName: string
  // Whether this tab is selected. The list is refreshed in the background only while it is
  // selected.
  active: boolean
  rowDensity: RowDensity
  // List columns per kind, saved in the settings. The key is kindKey.
  columns: Record<string, string[]>
  // Log view saved in the settings.
  logView: SavedLogView
  onLogViewChange: (logView: SavedLogView) => void
  // Scope that may be changed through this connection, and its time limit.
  access: WriteAccess
  // Reconnect state of this connection. When the success count advances, re-read whatever failed.
  reconnect: ReconnectState
  // Reason requests on this connection are halted because the authentication command failed. null
  // if they are not halted.
  signInReason: string | null
  // Whether the API server rejected the credentials of this connection, or the authentication
  // command failed.
  credentialsRejected: boolean
  colorScheme: ColorScheme
  // Width of the pane that slides in from the right.
  paneSize: PaneSize
  // OS. It determines the terminal's copy and paste keys. null until it has been read.
  os: DesktopOs | null
  // ID of this tab. Passed along to onLossChange.
  tabId: string
  // Tabs that can open a pasted reference (including this one).
  openTargets: readonly OpenTarget[]
  // Kinds read by each tab. This tab's entry is added here.
  tabKinds: Map<string, TabKinds>
  unconnectedTabs: readonly UnconnectedTab[]
  // Reference or location chosen in another tab to be opened in this one. null if none.
  openRequest: OpenRequest | null
  // Opens a reference or location in another tab.
  onOpenRequest: (request: OpenRequest) => void
  onOpenRequestDone: () => void
  // Opens the identity of this connection (Connection Details).
  onShowIdentity: () => void
  // While selected, put the function that opens a tool pane here (the connection name menu uses
  // it).
  openTool: RefObject<((tool: Tool) => void) | null>
  // While selected, put the function that goes back or forward through the places viewed here (the
  // buttons on the connection row and the keys use it).
  moveInTab: RefObject<((by: 1 | -1) => void) | null>
  // Called when the names of the back and forward destinations change.
  onHistoryChange: (tabId: string, ends: HistoryEnds) => void
  // While selected, put the function that returns the namespace to suggest for the writable scope
  // here (the menu on the connection row uses it).
  suggestNamespace: RefObject<(() => string) | null>
  scopedNamespace: RefObject<(() => string) | null>
  // Tabs that can be chosen as the destination of a copy, and a function that opens a tool in that
  // tab.
  copy: CopyTabs
  // Tool to open here, handed over by another tab (or by this tab's detail pane). Call onToolTaken
  // once it is received.
  handedTool: Tool | null
  onToolTaken: () => void
  // Called when what would be lost by making this tab readonly or closing it changes.
  onLossChange: (tabId: string, loss: TabLoss) => void
  // Whether another tab currently holds the temporary Pod with that uid.
  isPodHeld: (tabId: string, uid: string) => boolean
  onRowDensityChange: (density: RowDensity) => void
  onColumnsChange: (kindKey: string, names: string[] | null) => void
  // Time the screen on display was last read successfully. Reported only while the automatic
  // refresh mode is other than Auto (shown on the connection row).
  onRead: (connectionId: string, readAt: number | null) => void
  // What this tab remembers.
  memory: TabMemory
  // File transfers of the whole app.
  transfers: TransferStore
  // Bottom area. This tab's terminals and logs can be moved here.
  dock: BottomDock
}) {
  // Number of times halted requests have started working again. If an authentication command that
  // exceeded its time limit succeeds later, the halt is lifted without reconnecting. To re-read
  // whatever failed while halted, add this to the reconnect count and pass it to the inner hooks
  // and panes. If the halt is lifted during a reconnect, wait for its result before counting. On
  // success the reconnect count advances, so nothing is re-read twice.
  const signInRequired = signInReason !== null
  const [seen, setSeen] = useState({ signInRequired, count: reconnect.count })
  const [resumed, setResumed] = useState(0)
  if (
    !reconnect.pending &&
    (seen.signInRequired !== signInRequired || seen.count !== reconnect.count)
  ) {
    setSeen({ signInRequired, count: reconnect.count })
    if (
      seen.signInRequired &&
      !signInRequired &&
      seen.count === reconnect.count
    )
      setResumed((count) => count + 1)
  }
  const reconnects = reconnect.count + resumed
  // Failure reason shown alongside the previously read content. The full reason requests are halted
  // is already on the connection row and in the Reconnect description, so for the same reason show
  // only the next step (repeating a long reason over and over reduces the height left for content).
  const brief = useCallback(
    (reason: string) =>
      signInReason !== null && errorText(reason) === errorText(signInReason)
        ? "Sign in and reconnect."
        : reason,
    [signInReason],
  )
  // The panes that slide in from the right (details, tools) cover only this tab's content area.
  // They do not cover the tab bar, the connection row (such as the Read-only toggle), the status
  // bar, or the Operation Log. Switching to another tab hides the panes along with this tab.
  const paneContainer = useRef<HTMLDivElement>(null)
  const paneArea: PaneArea = { ...paneSize, container: paneContainer }
  // What is shown in the center. list is the resource list; the others are center screens
  // (components/center-screens.ts).
  const [view, setView] = useState<CenterScreen | "list">(memory.place.view)
  // What the detail pane has asked the map to show.
  const [mapTarget, setMapTarget] = useState<MapTarget | null>(null)
  // Search text that was on screen at the previous launch (null if not remembered). Only the value
  // at the time the tab content was created is used.
  const [restored] = useState(memory.place.search)
  // Of the kinds that text refers to, the one known from the start (a built-in kind). If a kind is
  // written but unknown, wait until the cluster's kinds (CRDs) have been read, without reading the
  // list of some other kind.
  const [restoredKind] = useState(() => {
    const written = restored === null ? null : scopedKind(restored)
    return written ? (kindNamed(RESOURCE_KINDS, written) ?? written) : null
  })
  const [listHeld, setListHeld] = useState(typeof restoredKind === "string")
  // Center screens that have been shown at least once in this tab. Once shown, they are kept hidden
  // after moving to the list, so that selection, zoom, and filter appear unchanged on return (the
  // same rule as keeping cluster tabs hidden).
  const [openedScreens, setOpenedScreens] = useState<CenterScreen[]>([])
  if (view !== "list" && !openedScreens.includes(view))
    setOpenedScreens([...openedScreens, view])
  // Result of searching all clusters, shown instead of the list. null if not shown.
  const [clusterSearch, setClusterSearch] = useState<{
    text: string
    kind: ResourceKind | string | null
  } | null>(null)
  // While a center screen or the result of searching all clusters is shown, do not refresh the list
  // and search in the background. They are refreshed on returning to the list.
  const listing = active && view === "list" && clusterSearch === null
  // While searching across all kinds and while showing the unknown-kind guidance, do not refresh
  // the hidden list in the background. The search runs on the list it receives, so whether the list
  // is hidden is passed to the list on the next render. The list hook holds the namespace that
  // filters the list, and the search hook changes it together with the kind. If the context
  // specifies a namespace, read from that namespace from the start, as the search does by default
  // (reading once with the all-namespaces URL is rejected for a user who has permissions only
  // within a namespace).
  const [listHidden, setListHidden] = useState(false)
  // If there is a search from the previous launch, read the scope written there from the start.
  const [initialScope] = useState(() => {
    if (restored !== null)
      return exactNamespaces(parseQuery(restored)) ?? ALL_NAMESPACES
    return connection.namespace ? [connection.namespace] : ALL_NAMESPACES
  })
  // Number of times resources were changed in the detail pane or a tool. Center screens refresh
  // when it increases. The list, search, usage, and map also refresh once when shown again if they
  // were hidden, regardless of the refresh mode.
  const [changes, setChanges] = useState(0)
  const list = useResourceList(
    api,
    connection.id,
    listing && !listHidden,
    initialScope,
    reconnects,
    changes,
    typeof restoredKind === "string" ? undefined : (restoredKind ?? undefined),
    listHeld,
  )
  // Read the kinds in the cluster (Argo CD, built-in kinds not in the fixed list, CRDs) and add
  // them to the left list and the search. Re-read on reconnect (to bring back kinds in a tab that
  // could not read them because authentication was rejected). The list, search, usage, and map also
  // refresh once when the reconnect count advances, regardless of the refresh mode.
  const discovery = useApiResources(api, connection.id, reconnects)
  const found = useMemo(
    () =>
      discovery.kinds === null
        ? null
        : kindsFromDiscovery(discovery.kinds, BUILT_IN_KINDS),
    [discovery.kinds],
  )
  const categories = useMemo(
    () => withArgoCd(RESOURCE_CATEGORIES, found),
    [found],
  )
  const groups = useMemo(
    () =>
      groupByApiGroup(
        (found ?? []).filter(
          (kind) => !BUILT_IN_KINDS.some((fixed) => isSameKind(fixed, kind)),
        ),
      ),
    [found],
  )
  // Kinds the search can choose from. Recreating this on every render would re-read all kinds, so
  // create it only when the discovery result changes.
  const kinds = useMemo(
    () => [
      ...categories.flatMap((category) => category.kinds),
      ...groups.flatMap((group) => group.kinds),
    ],
    [categories, groups],
  )
  // Reason the kinds could not be checked, shown at the end of the left list. Shown when the whole
  // read failed and when some groups could not be read. Kinds of unread groups are missing from the
  // left list, so do not present a part as the whole without saying so (chosen the same way as in
  // the results of the search across all kinds).
  const failedGroups = unreadGroups(discovery.failed)
  // Used by the detail pane to decide whether a kind that is not found may be treated as "not
  // installed".
  const kindList = useMemo(
    () => ({
      unread: discovery.kinds === null,
      error: discovery.error ?? "",
      failed: discovery.failed,
    }),
    [discovery.kinds, discovery.error, discovery.failed],
  )
  // Used by other tabs to decide whether this cluster has a kind.
  useEffect(() => {
    tabKinds.set(connection.id, {
      kinds,
      kindList,
      note: kindsNoteOf(discovery),
    })
  })
  useEffect(
    () => () => {
      tabKinds.delete(connection.id)
    },
    [tabKinds, connection.id],
  )
  // Reads rejected for lack of permission. Kept even after the detail pane is reopened, so that the
  // same request is not sent again.
  const refusals = useRef(new Map<string, string>())
  // Answers about your own permissions. Reused even when other resources are opened one after
  // another in the detail pane.
  const [ownAccess] = useState(accessMemory)
  const discoveryProblem =
    discovery.error === null && failedGroups.length === 0
      ? undefined
      : {
          error: discovery.error,
          failed: failedGroups,
          onRetry: discovery.retry,
        }
  // Clock that advances the age column and "4 min old".
  const clock = useNow(active)
  const search = useResourceSearch(
    api,
    connection.id,
    list,
    listing,
    kinds,
    connection.namespace ?? null,
    reconnects,
    changes,
    clock.now,
    restored,
  )
  // When the search or the screen changes, close the result of searching all clusters. On return,
  // do not search again until it is pressed once more.
  if (
    clusterSearch !== null &&
    (view !== "list" || clusterSearch.text !== search.appliedText)
  )
    setClusterSearch(null)
  // Start reading the list once the search kind is decided, or when it changes to a different
  // search.
  useEffect(() => {
    if (listHeld && search.unknownKind === null && !search.pending)
      setListHeld(false)
  }, [listHeld, search.unknownKind, search.pending])
  // While showing a screen that is not restored at the next launch (Published Hosts and Helm
  // Releases), remember it as the list.
  useRememberPlace(
    search.appliedText,
    view === "hosts" || view === "helm" ? "list" : view,
    memory.remember,
  )
  const kindReload = useKindReload(
    api,
    connection.id,
    discovery,
    search.unknownKind,
  )
  // On a connection that cannot list Namespaces, remember the namespaces whose rows could be read.
  const readNamespaces = search.readNamespaces.join("\n")
  // biome-ignore lint/correctness/useExhaustiveDependencies: remember only when the names read change
  useEffect(() => {
    if (readNamespaces !== "")
      memory.addUsedNamespaces(readNamespaces.split("\n"))
  }, [readNamespaces])
  // Read time, failure, and missing parts of the list on display. If a list cut off at the limit
  // was re-read by passing the search conditions to the API server, these are those of that read.
  const narrowed = search.narrowed
  const listed = narrowed?.read
    ? {
        ...narrowed.read,
        wait: narrowed.wait,
        error: narrowed.error,
        refused: narrowed.refused,
      }
    : list
  const hidesList = search.searchingAll || search.unknownKind !== null
  // Result of searching a list cut off at the limit to the end with the conditions. While it is
  // shown, do not refresh the list in the background (do not replace the result).
  const fullKey = `${kindKey(list.kind)}|${scopeKey(list.scope)}|${search.appliedText}`
  const full = useFullSearch(api, connection.id, fullKey, listing)
  const searchAllItems = () => {
    if (list.table)
      full.start({
        key: fullKey,
        kind: list.kind,
        // If filtered to one namespace, read that namespace to the end.
        cappedIn:
          list.cappedIn.length > 0 || !list.kind.namespaced
            ? list.cappedIn
            : list.scope,
        table: list.table,
        filter: search.filter,
      })
  }
  // Also stop while reading with conditions. Removing the conditions refreshes the list.
  const listPaused = hidesList || full.search !== null || narrowed !== null
  useEffect(() => {
    setListHidden(listPaused)
  }, [listPaused])
  const refreshMode = useRefreshMode()
  // Table on display and the count before filtering (while searching to the end, the count read).
  // Unchanged rows are not re-read during a watch, so elapsed times such as Age are advanced by the
  // UI (the search hook advances them before filtering).
  const shownTable = full.search?.table ?? search.table
  // Time up to which the row ages have been counted.
  const rowsNow = search.rowsNow ?? clock.now
  // Resource shown in the detail pane.
  const detail = useDetailPane()
  // Other views of the table for the same kind.
  const listViews = useListViews({
    api,
    connectionId: connection.id,
    kind: list.kind,
    kinds,
    kindList,
    table: shownTable,
    namespace: singleNamespace(list.scope),
    scope: list.scope,
    filter: search.filter,
    live: listing && !hidesList,
    reconnects,
    openDetail: detail.start,
    version: connection.version ?? null,
    brief,
  })
  // While a table that a view reads by itself is being refreshed by a press.
  const viewReads = usePressedReads()
  // Time the selected view read its table by itself. undefined for views that use the list's table.
  const viewReadAt = listViews.views[listViews.choice.value]?.readAt
  // Differences from the previous list, and Pods that disappeared while being viewed.
  const compared = useListComparison(list, {
    shown: shownTable,
    filter: search.filter,
    // A table read with conditions covers a different range from the baseline (the rows up to the
    // limit), so it is not compared.
    paused:
      full.search !== null ||
      narrowed?.read != null ||
      listViews.choice.value !== "list",
  })
  const listRead = search.searchingAll ? search.readAt : listed.readAt
  useEffect(() => {
    if (listing && refreshMode !== "auto") onRead(connection.id, listRead)
  }, [listing, refreshMode, connection.id, listRead, onRead])
  const shownTotal = full.search?.read ?? search.totalCount
  const served = full.search === null && narrowed?.read != null
  // Whether the result on display has caught up with the search text. The rows shown before it
  // catches up belong to the previous kind or previous namespace.
  const settled =
    !search.pending &&
    !(search.searchingAll
      ? search.loading
      : list.loading || full.search?.state === "reading")
  // Where Enter in the search box moves to. Wraps only the list or the all-kinds results (not
  // including the table of the hidden map).
  const listArea = useRef<HTMLDivElement>(null)
  // Element on the map that last had focus. If it disappeared while the pane was open (for example,
  // a button that finished creating the drafts), move focus to the panel heading when the pane
  // closes.
  const mapFocus = useRef<HTMLElement | null>(null)
  // Detail pane closed by Show on map.
  const shownOnMap = useRef<typeof detail.shown>(null)
  const focusSearch = () =>
    paneContainer.current
      ?.querySelector<HTMLElement>('[aria-label="Search resources"]')
      ?.focus()
  // Where focus moves when a notice above the list is dismissed. The heading if there are no rows,
  // or the search box if there is no list either.
  const focusList = () => {
    const area = listArea.current
    if (area && focusCurrentRow(area)) return
    const heading = area?.querySelector<HTMLElement>("h2[tabindex]")
    if (heading) heading.focus()
    else focusSearch()
  }
  // Count sentence announced after typing stops. It is the same sentence as the heading. It is not
  // announced before the result catches up, while the unknown-kind guidance is shown, or while the
  // list has no condition other than the kind and the namespace it was read from (so the count is
  // not read every time a kind is chosen in the left list).
  const resultSummary =
    !settled || search.unknownKind !== null
      ? null
      : search.searchingAll
        ? matchCountText(search.hitCount)
        : search.filtered && shownTable && shownTotal !== null
          ? listCountText(shownTable, shownTotal, listed.cappedIn, served)
          : null
  // Value of searchingAll to wait for in the destination when switching the search scope with a
  // button (Search all kinds, Search Pods only). The pressed button is swapped out along with its
  // name and focus falls to body, so move it to the paired button in the destination (or to the
  // heading if the button is not there yet). Do not move focus when the switch is caused by typing
  // in the search box. The same applies to Show resources in: the selected row or pane disappears
  // together with the item. The value is recreated on every selection, so focus moves once each
  // time even for the same search.
  const [scopeSwitch, setScopeSwitch] = useState<{ all: boolean } | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: move only once, when switched
  useEffect(() => {
    const area = listArea.current
    if (scopeSwitch === null || !area) return
    if (search.searchingAll !== scopeSwitch.all) return
    const target =
      // It is either next to the search box or in the body of a list with no matches.
      paneContainer.current?.querySelector<HTMLElement>(
        "[data-scope-switch]",
      ) ?? area.querySelector<HTMLElement>("h2")
    // When chosen from a row menu, move after the menu has finished restoring focus as it is
    // removed.
    const timer = setTimeout(() => target?.focus())
    return () => clearTimeout(timer)
  }, [scopeSwitch])
  // Started looking for the target of a pasted reference. As with Enter on an ordinary search, move
  // to the current row once rows appear, or to the search box if there are none.
  const [finding, setFinding] = useState<string | null>(null)
  useEffect(() => {
    if (finding === null) return
    // Do not steal focus once the user starts typing more.
    if (search.text.trim() !== finding.trim()) return setFinding(null)
    if (!settled) return
    const timer = setTimeout(() => {
      setFinding(null)
      if (listArea.current && focusCurrentRow(listArea.current)) return
      paneContainer.current
        ?.querySelector<HTMLElement>('[role="combobox"]')
        ?.focus()
    })
    return () => clearTimeout(timer)
  }, [finding, search.text, settled])
  const listKindKey = kindKey(list.kind)
  // Read CPU and memory usage only while the Pod list is shown. If the list is filtered to a
  // namespace, read only that namespace. Usage stops refreshing automatically on failures that do
  // not fix themselves, such as 401, so the hook re-reads on reconnect.
  const showsUsage = isSameKind(list.kind, POD_KIND)
  const usage = usePodUsage(
    api,
    connection.id,
    listing && !hidesList,
    // Do not read while waiting for the kind to show to be decided.
    showsUsage && !listHeld ? list.scope : null,
    reconnects + changes,
  )
  // Sort order per kind. Held only for the lifetime of this tab.
  const [sorts, setSorts] = useState<Record<string, Sort | null>>({})
  // Basis for sorting by CPU and Memory. Remembered until the tab is closed, not saved.
  const [usageBases, setUsageBases] = useState<UsageBases>({
    cpu: "usage",
    memory: "usage",
  })
  const usageByPod = usage.byPod
  const usageOf = useCallback(
    (row: ResourceRow) => {
      const pod = usageByPod?.get(podKey(row.namespace, row.name))
      return pod ? rowUsage(pod, row.resources, row.containerLimits) : null
    },
    [usageByPod],
  )
  const listedRows = compared.table?.rows
  const usageWidth = useMemo(
    () => (showsUsage ? memoryWidth(listedRows ?? [], usageOf) : 0),
    [showsUsage, listedRows, usageOf],
  )
  const usageExtra = showsUsage
    ? usageColumns({
        of: usageOf,
        memoryWidth: usageWidth,
        loading: usage.byPod === null && !usage.error,
        unavailable: usage.error !== "",
        bases: usageBases,
        // Choosing a basis sorts by that column in descending order.
        onBasisChange: (column, resource, basis) => {
          setUsageBases((current) => ({ ...current, [resource]: basis }))
          setSorts((current) => ({
            ...current,
            [listKindKey]: { column, descending: true },
          }))
        },
      })
    : []
  // Columns added per kind. While another view is selected, the table is not shown, so they are not
  // read.
  const addedColumns = useListColumns({
    api,
    connectionId: connection.id,
    kind: list.kind,
    table: shownTable,
    scope: list.scope,
    saved: columns[listKindKey],
    live: listing && !hidesList && listViews.choice.value === "list",
    reloads: reconnects + changes,
    now: rowsNow,
    readAt: full.search ? full.search.endedAt : listRead,
    brief,
  })
  const extraColumns = showsUsage
    ? [
        ...usageExtra,
        lastExitColumn(
          compared.table?.rows ?? [],
          // The age of a row that disappeared stops at the time it was last read.
          (row) => compared.goneOf(row)?.readAt ?? rowsNow,
        ),
        imagesColumn(compared.table?.rows ?? []),
        debugContainersColumn(),
      ]
    : listColumns(addedColumns)
  // If the list could not be read for the same reason, do not repeat the reason.
  const usageColumnNames = usageExtra.map(({ name }) => name)
  // Button attached to the line giving the reason an aggregated API could not be read. When
  // rejected for lack of permission, the APIService cannot be read either, and reading it would not
  // answer the question, so show your own identity.
  const aboutUnread = (groupVersion: string, reason: string) =>
    isRefusalText(reason)
      ? { label: "Connection Details…", onSelect: onShowIdentity }
      : {
          label: "Why?",
          onSelect: () => tool.request({ kind: "api-service", groupVersion }),
        }
  // Usage is returned by metrics.k8s.io, an aggregated API.
  const aboutUsage = (reason: string) =>
    aboutUnread("metrics.k8s.io/v1beta1", reason)
  const gapNote = gapsNote(
    list.kind.label,
    listed.gaps.map((gap) => ({ ...gap, reason: brief(gap.reason) })),
  )
  // Namespaces where the list could not be read either are reported by the list's notice.
  const usageGaps = usage.gaps.filter(
    ({ namespace }) => !listed.gaps.some((gap) => gap.namespace === namespace),
  )
  // For a kind whose annotation column is not shown, an annotation condition cannot be searched as
  // written. Make the reason visible when there are no matches or when some kinds were left out.
  const hiddenAnnotation = search.hints.find(
    ({ type }) => type === "hidden-annotation",
  )
  const queryNote =
    [
      ...(hiddenAnnotation ? [hintText(hiddenAnnotation)] : []),
      ...search.annotationScopes.map(({ key, kinds }) =>
        annotationScopeText(key, kinds),
      ),
    ].join("\n") || null
  // In the ResourceQuota list, the Used column shows the same thing.
  const quota = useQuotaNotice(api, connection.id, {
    namespace:
      list.kind.namespaced && !isSameKind(list.kind, RESOURCE_QUOTA_KIND)
        ? singleNamespace(list.scope)
        : null,
    active: listing && !hidesList && !listHeld,
    reconnects,
    changes,
    refusals: refusals.current,
  })
  const quotaRef =
    quota.notice &&
    resourceRefOf(kinds, {
      group: RESOURCE_QUOTA_KIND.group,
      kind: RESOURCE_QUOTA_KIND.kind,
      namespace: singleNamespace(list.scope),
      name: quota.notice.name,
    })
  const listNotes: ListNote[] = [
    ...(queryNote === null
      ? []
      : [{ id: "query", tone: "muted" as const, text: queryNote }]),
    ...(narrowed && !narrowed.read && narrowed.error
      ? [
          {
            id: "narrowed",
            tone: "failed" as const,
            text: `Could not read the matching items beyond the first ${LIST_LIMIT.toLocaleString("en-US")}: ${brief(narrowed.error)}${narrowed.refused ? `. ${NOT_RETRIED}` : ""}`,
            source: `Could not read the matching items beyond the first ${LIST_LIMIT.toLocaleString("en-US")}: ${brief(narrowed.error)}.`,
          },
        ]
      : []),
    ...(full.search
      ? [
          fullSearchNote(
            list.kind.label,
            { ...full.search, reason: brief(full.search.reason) },
            { start: searchAllItems, stop: full.stop },
          ),
        ]
      : []),
    ...(gapNote ? [gapNote] : []),
    ...[
      baselineNote(
        compared.baseline,
        compared.counts,
        compared.narrowed,
        compared.setNarrowed,
      ),
    ].flatMap((note) => note ?? []),
    // Do not make a rejected list look as though it is re-read every time it is rejected. The other
    // modes do not use watch in the first place.
    ...(list.watchRefusal !== null && refreshMode === "auto"
      ? [
          {
            id: "watch",
            tone: "muted" as const,
            text: `Live updates are not available for ${list.kind.label}: ${brief(list.watchRefusal)}. The list is read every 10 seconds instead.`,
          },
        ]
      : []),
    ...(showsUsage && usage.error && brief(usage.error) !== brief(list.error)
      ? [
          {
            id: "usage",
            tone: "muted" as const,
            text: `CPU and memory usage is unavailable: ${brief(usage.error)}`,
            columns: usageColumnNames,
            action: aboutUsage(usage.error),
          },
        ]
      : []),
    ...(showsUsage && usageGaps.length > 0
      ? [
          {
            id: "usage-gaps",
            tone: "muted" as const,
            text: `CPU and memory usage is unavailable in ${usageGaps
              .map(({ namespace, reason }) => `${namespace} (${brief(reason)})`)
              .join(", ")}.`,
            columns: usageColumnNames,
            action: aboutUsage(usageGaps[0].reason),
          },
        ]
      : []),
    ...Object.values(addedColumns).flatMap((added) =>
      added?.usageNote
        ? [
            {
              id: "usage",
              tone: "muted" as const,
              text: added.usageNote,
              columns: added.columns,
              action: aboutUsage(added.usageNote),
            },
          ]
        : [],
    ),
    ...Object.values(addedColumns).flatMap((added) =>
      (added?.notes ?? []).map((text) => ({
        id: text,
        tone: "muted" as const,
        text,
        columns: added?.columns,
      })),
    ),
    ...(quota.notice
      ? [
          {
            id: "quota",
            tone: "warning" as const,
            text: quota.notice.text,
            action: quotaRef
              ? {
                  label: "Open quota",
                  onSelect: () => detail.start(quotaRef),
                }
              : undefined,
          },
        ]
      : []),
  ]
  // Field for opening a single namespace, shown with a list or search rejected for lack of
  // permission. It stays after opening from the field until the result arrives, and if rejected
  // again, names that namespace.
  const namespacePrompt = (
    what: string,
    loading: boolean,
    scope = list.scope,
  ) => ({
    hint:
      scope.length === 0 || loading
        ? singleNamespaceHint
        : `Not allowed to list ${what} in ${scope.join(", ")}.`,
    onOpen: search.openNamespace,
  })
  // Widen to all kinds, keeping the current conditions.
  const searchAllKinds = () => {
    setScopeSwitch({ all: true })
    search.searchAll()
  }
  // Button next to the search box that switches the search scope. On a list, it is shown only while
  // filtering finds matches (when nothing is found, the body of the list has the same button).
  const scope = search.searchingAll
    ? {
        label: `Search ${list.kind.label} only`,
        onSwitch: () => {
          setScopeSwitch({ all: false })
          search.selectKind(list.kind)
        },
      }
    : search.unknownKind === null &&
        search.table &&
        search.totalCount !== null &&
        search.table.rows.length > 0
      ? { label: "Search all kinds", onSwitch: searchAllKinds }
      : undefined
  // Search all kinds in the list for the resources in that namespace (all resources if null). If
  // label is passed, only those that have it.
  const showNamespace = (namespace: string | null, label?: Label) => {
    setView("list")
    setScopeSwitch({ all: true })
    search.showNamespace(namespace, label)
  }
  const shownDetail = detail.shown?.entry
  // Place viewed in this tab. Back and forward, whether from the buttons on the connection row, the
  // keys, or Back in the pane header, all use this single history.
  const listPlace: Place = {
    view,
    // Text that may contain a token is not kept in the history, just as it is not kept in the
    // settings.
    search: isRememberable(search.appliedText) ? search.appliedText : null,
    kind: null,
    detail: null,
  }
  const visited = usePlaceHistory(
    detail.open && detail.shown && shownDetail
      ? {
          place: {
            ...listPlace,
            detail: {
              target: shownDetail.target,
              tab: shownDetail.tab,
              siblings: siblingsOf(detail.shown),
            },
          },
          pane: detail.shown.pane,
        }
      : { place: listPlace, pane: 0 },
    settled,
  )
  const { visits, at: visitAt } = visited.history
  // Previous resource traversed within the pane.
  const previousAt = previousPane(visited.history)
  const backTo =
    previousAt === null
      ? null
      : (visits[previousAt].place.detail?.target ?? null)
  // Target opened from the list or search results and then stepped to with previous/next. If it was
  // reached by following links within the pane, the resource where following started.
  const listedEntry = detail.open
    ? visits[firstPane(visited.history)]?.place.detail
    : undefined
  const listedRef = listedEntry?.siblings ? listedEntry.target : null
  // When closing, this is no longer the current place in the history, so keep the value from while
  // it was open.
  const openedFromRow = useRef(false)
  useLayoutEffect(() => {
    if (detail.open) openedFromRow.current = listedRef !== null
  })
  // Open a row of the list or search results. order is the sequence at the time of opening, used to
  // step to the previous or next from the detail pane header. If from is passed, items added or
  // removed while open are also reflected.
  const openListed = (
    order: readonly ResourceRef[],
    at: number,
    target: ResourceRef,
    openTab?: DetailTab,
    work?: string,
    from?: "list" | "search",
  ) =>
    detail.start(target, undefined, {
      tab: openTab,
      work,
      siblings: at < 0 ? undefined : { refs: order, at, from },
    })
  const refOf = ({ namespace, name }: ResourceRow): ResourceRef => ({
    kind: list.kind,
    namespace,
    name,
  })
  const searchOrder = (): ResourceRef[] =>
    search.groups.flatMap(({ kind, table }) =>
      table.rows.map(({ namespace, name }) => ({ kind, namespace, name })),
    )
  // While open from the search results, also follow the results as they change. Until reading
  // finishes, keep the previous order.
  useEffect(() => {
    if (listedRef && search.settled) detail.relist("search", searchOrder())
  })
  const copyText = useClipboard(desktop)
  const referenceOf = (kind: ResourceKind, row: ResourceRow) =>
    formatReference({
      kind,
      namespace: row.namespace,
      name: row.name,
      server: connection.server,
      uid: uidOfRowKey(row.key),
    })
  // Decides whether the detail pane closes. Only its content (DetailPane) knows what would be lost,
  // so the content sets this.
  const requestDetailClose = useRef<(() => void) | null>(null)
  // Whether the content of the detail pane may be replaced with another resource. The content sets
  // this too.
  const requestDetailAway = useRef<Leave | null>(null)
  // That the creation succeeded, and the API server's warnings. The create pane closes, so these
  // are shown in the detail pane that was open then (or was opened instead). They are not shown
  // when the same resource is reopened (target is a different object each time it is opened). When
  // there is no detail pane that can open (the kind is not found), target is set to null and they
  // are shown above the tab.
  const [createdNote, setCreatedNote] = useState<{
    target: ResourceRef | null
    text: string
    detail?: string
    // The created object. Used for the open button only when it differs from target.
    open: ResourceRef | null
  } | null>(null)
  // Move from the detail pane left underneath to the created object. Back returns.
  const openCreated = () => {
    const target = createdNote?.open
    if (!target) return
    requestDetailAway.current?.("away", () => {
      setCreatedNote(null)
      detail.push({ target })
    })
  }
  // Tool pane (adding resources and so on). Switching to readonly leaves it open and locked, like
  // the detail pane (work in progress is not discarded).
  const tool = useToolPane()
  // Proceed with replacing or closing the content of the detail pane after asking, if there is
  // something to lose. The tool pane closes.
  const leavePanes = (
    next: ResourceRef | null,
    go: () => void,
    // A detail pane showing the same resource is not recreated, so ask only about the open work
    // screen.
    kept = next !== null &&
      shownDetail !== undefined &&
      refKey(shownDetail.target) === refKey(next),
  ) => {
    tool.closeThen(() => {
      if (detail.open && requestDetailAway.current)
        requestDetailAway.current(kept ? "work" : "away", go)
      else go()
    })
  }
  // Open the target of a reference. If there is unsaved work, ask before replacing the open pane. A
  // pasted command is not run.
  const openReference = (
    reference: ParsedReference,
    namespaces: readonly string[] = [],
  ) => {
    const found = resolveReference(reference, kinds, namespaces)
    if (!found) return
    const go = () => {
      if (found.type === "open") {
        const { uid } = reference
        detail.start(
          found.ref,
          uid ? { uid, from: "the pasted reference", pasted: true } : undefined,
        )
        return
      }
      detail.close()
      setView("list")
      setFinding(found.text)
      search.openSearch(found.text, found.namespaces)
    }
    leavePanes(found.type === "open" ? found.ref : null, go)
  }
  // Notice shown when a place is opened. search is the search text entered at that time. Not shown
  // after the search changes. view is the screen shown when the resource returned to no longer
  // exists. Not shown after moving to another place.
  const [placeNotice, setPlaceNotice] = useState<
    (PlaceNotice & { search: string; view?: Place["view"] }) | null
  >(null)
  if (
    placeNotice !== null &&
    (placeNotice.search !== search.appliedText ||
      (placeNotice.view !== undefined &&
        (placeNotice.view !== view || detail.open)))
  )
    setPlaceNotice(null)
  // Replace the search text. Close the previous search's search-to-the-end result and the result of
  // searching all clusters.
  const applyText = (text: string) => {
    full.clear()
    setClusterSearch(null)
    search.applySearch(text)
  }
  // Open a place within this tab. If there is something to lose, ask, and change nothing if
  // canceled.
  const openPlace = (place: Place, notice: PlaceNotice | null = null) =>
    leavePanes(place.detail?.target ?? null, () => {
      if (place.view !== null) setView(place.view)
      if (place.search !== null) {
        // The same kind is written differently depending on the cluster (when a kind of the same
        // name also exists in another group). If it is not found in this cluster, write it
        // including the group, and show the unknown-kind guidance instead of opening the list of
        // another kind with the same name.
        const found = place.kind && sameKindIn(kinds, place.kind)
        const text = place.kind
          ? withKind(
              place.search,
              found ? writtenKind(kinds, found) : qualifiedKind(place.kind),
            )
          : place.search
        // Have the trailing kind= read as finished too.
        const written = /\s$/.test(text) || text === "" ? text : `${text} `
        applyText(written)
        setPlaceNotice(notice && { ...notice, search: written })
      }
      if (place.detail) {
        const { target, ...from } = place.detail
        detail.start(target, undefined, from)
        return
      }
      detail.close()
      // Moving to the map or elsewhere can hide the pressed element along with the list.
      if (place.view !== null && place.view !== "list") setLanding({})
      setScopeSwitch({ all: place.search !== null && place.kind === null })
    })
  // Show a previously viewed place again. The caller checks first whether it is fine to leave.
  const showVisit = (at: number) => {
    const visit = visits[at]
    const { view: center, search: text } = visit.place
    visited.moveTo(at, listPlace.search)
    if (center !== null) setView(center)
    if (text !== null && text !== search.appliedText) applyText(text)
    if (visit.place.detail) {
      detail.restore(
        { ...visit.place.detail, place: visited.scrollOf(visit) },
        visit.pane,
      )
      return
    }
    // When closing the pane, the pane restores focus.
    if (!detail.open) setLanding({})
    detail.close()
  }
  // "Back" before the typed search has been added to the history returns to the state before
  // typing.
  const backAt = visited.pending ? visitAt : visitAt - 1
  const moveHistory = (by: 1 | -1) => {
    const at = by < 0 ? backAt : visitAt + 1
    const visit = visits[at]
    if (visit)
      leavePanes(
        visit.place.detail?.target ?? null,
        () => showVisit(at),
        visit.pane === detail.shown?.pane,
      )
  }
  // Back in the pane header, and after deleting a Pod. Closes if there is no previous resource.
  // Passed through a ref so that the current history decides even when called from an old render
  // after the deletion finishes.
  const latestPaneBack = useRef(() => {})
  useLayoutEffect(() => {
    latestPaneBack.current = () =>
      previousAt === null ? detail.close() : showVisit(previousAt)
    if (active) moveInTab.current = moveHistory
  })
  const backLabel = backAt < 0 ? null : visitLabel(visits[backAt].place)
  const forwardLabel =
    visitAt + 1 < visits.length ? visitLabel(visits[visitAt + 1].place) : null
  useEffect(
    () => onHistoryChange(tabId, { back: backLabel, forward: forwardLabel }),
    [onHistoryChange, tabId, backLabel, forwardLabel],
  )
  // The resource returned to no longer exists. Show the list behind and report that.
  const dropMissing = () => {
    if (!detail.shown) return
    visited.forget(detail.shown.pane)
    detail.close()
    setPlaceNotice({
      text: `${placeLabel(detail.shown.entry.target)} was not found. It may have been deleted.`,
      offersAllNamespaces: false,
      search: search.appliedText,
      view,
    })
  }
  // Focus after moving through the history or with Go To. The focused element may disappear along
  // with the previous screen, so move focus to the destination. Do not move focus that is outside
  // the tab content, so that the buttons on the connection row can keep going back.
  const [landing, setLanding] = useState<object | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: move only once, after navigating
  useEffect(() => {
    const root = paneContainer.current
    if (landing === null || !root) return
    const focused = document.activeElement
    if (focused && focused !== document.body && !root.contains(focused)) return
    if (view === "list")
      listArea.current?.querySelector<HTMLElement>("h2[tabindex]")?.focus()
    else root.querySelector<HTMLElement>('aside [aria-current="page"]')?.focus()
  }, [landing])
  // A reference or place chosen in another tab is re-read with this tab's kinds and then opened.
  const openHere = (request: OpenRequest) => {
    if (request.kind === "place") openPlace(request.place, request.notice)
    else openReference(request.reference, request.namespaces)
  }
  const latestOpenHere = useRef(openHere)
  useEffect(() => {
    latestOpenHere.current = openHere
  })
  // biome-ignore lint/correctness/useExhaustiveDependencies: open only once, when requested
  useEffect(() => {
    if (!openRequest) return
    latestOpenHere.current(openRequest)
    onOpenRequestDone()
  }, [openRequest])
  // Allow opening from the connection name menu. Set in a layout effect so that a press right after
  // rendering is judged against the latest state. The suggestion for the writable scope is, in
  // order: the namespace of the open resource, the namespace the list is filtered to if there is
  // only one, and the default namespace. A Namespace itself is not inside a namespace, so its name
  // is not used (choosing it would leave the open object outside the scope).
  useLayoutEffect(() => {
    if (!active) return
    openTool.current = tool.request
    suggestNamespace.current = () =>
      (detail.open ? shownDetail?.target.namespace : null) ??
      singleNamespace(list.scope) ??
      defaultNamespaceOf(connection)
    scopedNamespace.current = () =>
      singleNamespace(list.scope) ?? defaultNamespaceOf(connection)
  })
  // Open the current place in a tab of another cluster. When the details were opened from a center
  // screen, put the list of that kind and namespace behind.
  const otherTabs = useConnectedTabs().filter(
    (tab) => tab.connectionId !== connection.id,
  )
  const noOtherTabs = otherTabs.length > 0 ? null : "No other connected tabs"
  // Kind the search has decided on. The written text if the kind is unknown, null if searching
  // across all kinds. Right after the kind is rewritten the list still has the previous kind, so
  // decide from the search text, not from the list.
  const writtenScope = scopedKind(search.appliedText)
  const searchedKind: ResourceKind | string | null = writtenScope
    ? (kindNamed([list.kind, ...kinds], writtenScope) ??
      search.unknownKind ??
      writtenScope)
    : search.searchingAll
      ? null
      : list.kind
  const openElsewhere = (detail: Place["detail"]) =>
    tool.request({
      kind: "open-elsewhere",
      place:
        detail && view !== "list"
          ? {
              view: "list",
              search: [
                formatTerm("kind", detail.target.kind.kind),
                ...(detail.target.namespace === null
                  ? []
                  : [formatTerm("namespace", detail.target.namespace)]),
                "",
              ].join(" "),
              kind: detail.target.kind,
              detail,
            }
          : {
              view: "list",
              search: search.appliedText,
              kind: typeof searchedKind === "string" ? null : searchedKind,
              detail,
            },
    })
  const searchClusters = () =>
    setClusterSearch({
      text: search.appliedText,
      kind: searchedKind,
    })
  const acrossEntries = [
    {
      id: "open-elsewhere",
      label: "Open in another tab…",
      group: "clusters",
      disabled: noOtherTabs,
      select: () => openElsewhere(null),
    },
    {
      id: "search-clusters",
      label: "Search all open clusters",
      group: "clusters",
      disabled: noOtherTabs,
      select: searchClusters,
    },
  ]
  // A tab has only one queue of consecutive changes. It continues after the pane is closed or
  // another resource is opened.
  const changeQueue = useChangeQueue(access.kind === "readOnly")
  const queued = changeQueue.waiting
  const queuedNote = changeQueue.leaves
  // Terminal inside a container. The tab holds it and closes it when the detail pane that renders
  // it is replaced.
  const detailKey =
    detail.shown && shownDetail
      ? detailKeyOf(shownDetail.target, detail.shown.pane)
      : null
  const terminals = useTerminals(api, desktop, connection.id, detailKey)
  // Debugging Pods created by the app, and the image typed in Debug, are also kept after the pane
  // is closed.
  const temporaryPods = useTemporaryPods(
    api,
    connection.id,
    access.kind === "readOnly",
    {
      pods: memory.temporaryPods,
      change: memory.changeTemporaryPods,
      isHeldElsewhere: (uid) => isPodHeld(tabId, uid),
    },
    { rejected: credentialsRejected, reconnects },
    () => refreshShown(),
  )
  const { nameOf } = use(ForwardPlacesContext)
  const relays = useRelays(
    api,
    connection.id,
    access.kind === "readOnly",
    nameOf,
  )
  const livePods = terminals.live.map(
    ({ namespace, pod }) => `${namespace}/${pod}`,
  )
  const livePodNames = livePods.join(" ")
  const liveTerminals = terminals.live.length
  const [debugImage, setDebugImage] = useState("")
  const running = useRunningTransfers(transfers, connection.id)
  // Log follows moved to the bottom area.
  const dockedLogs = useDockedLogs()
  // IDs of logs being written to a file in the bottom area.
  const [savingLogs, setSavingLogs] = useState<readonly number[]>([])
  const setLogSaving = useCallback(
    (id: number, saving: boolean) =>
      setSavingLogs((ids) =>
        ids.includes(id) === saving
          ? ids
          : saving
            ? [...ids, id]
            : ids.filter((other) => other !== id),
      ),
    [],
  )
  const { report: reportDock, show: showDock } = dock
  const showDocked = useCallback(
    (id: string) => showDock(tabId, id),
    [showDock, tabId],
  )
  const dockItems = dockItemsOf(terminals.docked, dockedLogs.list)
  const dockKey = JSON.stringify(dockItems)
  // Passed within the same render as the move, so that it appears without ever being reselected.
  useLayoutEffect(
    () => reportDock(tabId, JSON.parse(dockKey)),
    [reportDock, tabId, dockKey],
  )
  useLayoutEffect(() => () => reportDock(tabId, []), [reportDock, tabId])
  const relayLosses = useMemo(
    () =>
      relays.relays.flatMap((relay) => {
        const state = relayLossState(relay)
        return state
          ? [
              {
                name: relay.name,
                purpose: "relay" as const,
                uid: relay.uid,
                state,
              },
            ]
          : []
      }),
    [relays.relays],
  )
  const podLosses = useMemo(
    () =>
      temporaryPods.pods
        .filter(({ state }) => state !== "failed")
        .map((pod) => ({
          name: pod.name,
          purpose: pod.purpose,
          uid: pod.uid,
          state: podLossState(
            pod,
            pod.uid !== "" &&
              livePodNames.split(" ").includes(`${pod.namespace}/${pod.name}`),
          ),
        })),
    [temporaryPods.pods, livePodNames],
  )
  const copyUids = useMemo(
    () => new Set(temporaryPods.pods.flatMap(({ uid }) => uid || [])),
    [temporaryPods.pods],
  )
  const nodeDrain = useNodeDrain({
    api,
    connectionId: connection.id,
    kinds,
    kindList,
    refusals: refusals.current,
    reconnects,
    queue: changeQueue,
    until: access.kind === "writable" ? access.until : null,
    copies: copyUids,
    onChanged: () => refreshShown(),
  })
  // Reason the target of the detail pane and New on the list cannot be changed from this tab. The
  // New template is created in the namespace of the scope, so a namespaced kind is considered
  // within the scope.
  const detailLock = shownDetail
    ? lockReason(access, shownDetail.target.namespace)
    : null
  const createLock = lockReason(
    access,
    list.kind.namespaced ? scopeNamespace(access) : null,
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: open only once, when handed over
  useEffect(() => {
    if (!handedTool) return
    tool.request(handedTool)
    onToolTaken()
  }, [handedTool])
  // Text pasted into Compare YAML. Moving from a row to the details closes the pane, so it is
  // remembered until the tab is closed.
  const [comparedText, setComparedText] = useState("")
  // Number of times an object with the same kind, namespace, and name as the resource open in the
  // detail pane has been created.
  const [recreations, setRecreations] = useState(0)
  // Objects created in this tab's add-resource pane.
  const [created, setCreated] = useState<readonly CreatedEntry[]>([])
  // Combine what the two panes would lose into what the tab would lose. The tool pane can sit on
  // top of the detail pane.
  const [paneLosses, setPaneLosses] = useState({
    detail: NO_LOSS,
    tool: NO_LOSS,
  })
  const reportDetailLoss = useCallback(
    (loss: TabLoss) =>
      setPaneLosses((current) =>
        sameLoss(current.detail, loss) ? current : { ...current, detail: loss },
      ),
    [],
  )
  const reportToolLoss = useCallback(
    (loss: TabLoss) =>
      setPaneLosses((current) =>
        sameLoss(current.tool, loss) ? current : { ...current, tool: loss },
      ),
    [],
  )
  // Pass to App within the same render in which it arrives from the panes (layout effect). The
  // three levels of pane, this tab, and App finish before anything is painted, so even if × or Quit
  // is pressed right after rendering, the close decision uses the new losses.
  useLayoutEffect(() => {
    onLossChange(tabId, {
      // Terminals of the detail pane and of the bottom area.
      terminals: liveTerminals,
      // Those of the detail pane and those continuing in the background. Log exports are those of
      // the detail pane and of the bottom area.
      transfers: {
        upload: running.upload,
        download:
          running.download +
          paneLosses.detail.transfers.download +
          savingLogs.length,
      },
      evidence: paneLosses.detail.evidence,
      unsavedChanges:
        paneLosses.detail.unsavedChanges || paneLosses.tool.unsavedChanges,
      saving: paneLosses.detail.saving || paneLosses.tool.saving,
      unconfirmed: paneLosses.detail.unconfirmed || paneLosses.tool.unconfirmed,
      command: paneLosses.detail.command,
      queued,
      queuedNote,
      temporaryPods: [...podLosses, ...relayLosses],
    })
  }, [
    tabId,
    onLossChange,
    paneLosses,
    liveTerminals,
    running,
    savingLogs,
    queued,
    queuedNote,
    podLosses,
    relayLosses,
  ])
  // When the tab is removed, report that there is nothing to lose.
  useLayoutEffect(
    () => () => onLossChange(tabId, NO_LOSS),
    [tabId, onLossChange],
  )
  // Log display choices. Carried over for the lifetime of this tab even when another resource is
  // opened. Auto-scroll to the end is state of the reading in progress, so it is not saved in the
  // settings. Pod events are not saved either, because they add reads.
  const [logAutoScroll, setLogAutoScroll] = useState(true)
  const [logEvents, setLogEvents] = useState(false)
  const [logOwnChanges, setLogOwnChanges] = useState(true)
  const logOptions = {
    ...logView,
    autoScroll: logAutoScroll,
    events: logEvents,
    ownChanges: logOwnChanges,
  }
  const setLogOptions = ({
    autoScroll,
    events,
    ownChanges = true,
    ...view
  }: LogViewOptions) => {
    setLogAutoScroll(autoScroll)
    setLogEvents(events)
    setLogOwnChanges(ownChanges)
    // If the value does not change, the settings are not written.
    onLogViewChange(view)
  }
  // Expanded state of the overview sections. Carried over per section kind for the lifetime of this
  // tab even when another resource is opened.
  const resourceMemory = useResourceMemory()
  const [sectionChoices, setSectionChoices] = useState<SectionChoices>({})
  // After saving or deleting in the detail pane, or creating with a tool, refresh the screen on
  // display. A hidden list sees that changes increased and refreshes when shown again, so it is not
  // read here.
  const refreshShown = () => {
    setChanges((current) => current + 1)
    // A search-to-the-end result is not refreshed automatically, so discard it even for a change
    // made while the list is hidden.
    full.clear()
    if (view !== "list") return
    if (search.searchingAll) search.refresh()
    // When reading with conditions, it sees that changes increased and re-reads.
    else if (!narrowed) list.refresh()
  }
  // When the queue of consecutive changes finishes, refresh the screen on display.
  const queueRunning = changeQueue.remaining > 0
  const queueRan = useRef(false)
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh only once, when it finishes
  useEffect(() => {
    if (queueRan.current && !queueRunning) refreshShown()
    queueRan.current = queueRunning
  }, [queueRunning])
  // Row selection for bulk actions. Discarded when the kind or the namespace scope being read
  // changes.
  const selection = useRowSelection(
    search.searchingAll
      ? `all|${scopeKey(search.scope)}`
      : `${kindKey(list.kind)}|${scopeKey(list.scope)}`,
  )
  const startBulk = (action: BulkAction) =>
    tool.request({ kind: "bulk-change", action, items: selection.items })
  const restartable = selection.items.filter(({ kind }) => canRestart(kind))
  const queueBlocked = queueRunning ? QUEUE_BUSY : null
  const picking: RowPicking = {
    ...selection,
    readOnly: access.kind === "readOnly",
    actions: [
      ...(restartable.length > 0
        ? [
            {
              id: "restart",
              label: "Restart…",
              blocked:
                queueBlocked ??
                (restartable.length < selection.items.length
                  ? "Select only Deployments, StatefulSets, and DaemonSets to restart them."
                  : null),
              onSelect: () => startBulk("restart"),
            },
          ]
        : []),
      {
        id: "delete",
        label: "Delete…",
        blocked: queueBlocked,
        onSelect: () => startBulk("delete"),
      },
    ],
  }
  // A row without a uid cannot be selected, because there is no way to check whether it was
  // replaced by another object after selection.
  const bulkItemOf = (
    kind: ResourceKind,
    row: ResourceRow,
  ): BulkItem | null => {
    const uid = uidOfRowKey(row.key)
    return uid === null
      ? null
      : { kind, namespace: row.namespace, name: row.name, uid }
  }
  const bulkContext: BulkContext = {
    api,
    connectionId: connection.id,
    connectionName,
    kinds,
    kindList,
    refusals: refusals.current,
    reconnects,
    active,
    brief,
    access,
    ownAccess,
    queue: changeQueue,
  }
  // Reflect objects created by a tool in the screen on display, the kind list, and the detail pane
  // left underneath.
  const recordMade = (made: readonly unknown[]) => {
    refreshShown()
    // After creating a CRD, wait for it to appear as an API, then re-read the kinds of the left
    // list and the search. One re-read is enough.
    void kindReload.created(
      [...made].reverse().find((object) => createdCrd(object) !== null),
    )
    const refs = made.map((object) =>
      createdRef(object, [
        ...kinds,
        // Built-in kinds can be opened even before kind discovery finishes.
        ...BUILT_IN_KINDS,
      ]),
    )
    setCreated((all) => [
      ...all,
      ...made.map((object, at) => ({
        target: refs[at],
        snapshot: snapshotSourceOf(object),
      })),
    ])
    // An object that had disappeared was created again. Have the detail pane left underneath read
    // the new one.
    const recreated =
      detail.open &&
      refs.some((ref) => ref !== null && isSameRef(ref, shownDetail?.target))
    if (recreated) setRecreations((count) => count + 1)
    return { refs, recreated }
  }
  // Center screens. shown says whether it is on display. While hidden, refreshing and keyboard
  // handling are stopped.
  const centerScreens: Record<CenterScreen, (shown: boolean) => ReactNode> = {
    map: (shown) => (
      <MapPane
        api={api}
        desktop={desktop}
        onShowIdentity={onShowIdentity}
        connectionId={connection.id}
        active={shown}
        changes={changes}
        reconnects={reconnects}
        contextNamespace={connection.namespace ?? null}
        namespaces={search.source.namespaces}
        onScopeOpen={search.loadNamespaces}
        brief={brief}
        onOpen={detail.start}
        onShowNamespace={showNamespace}
        onRead={onRead}
        target={mapTarget}
        kinds={kinds}
        refusals={refusals.current}
        onCreate={tool.request}
      />
    ),
    hosts: (shown) => (
      <HostsPane
        api={api}
        desktop={desktop}
        connectionId={connection.id}
        active={shown}
        reloads={reconnects + changes}
        contextNamespace={connection.namespace ?? null}
        namespaces={search.source.namespaces}
        onScopeOpen={search.loadNamespaces}
        kinds={kinds}
        kindList={kindList}
        brief={brief}
        onOpen={detail.start}
        onRead={onRead}
      />
    ),
    helm: (shown) => (
      <HelmPane
        api={api}
        connectionId={connection.id}
        active={shown}
        reconnects={reconnects}
        changes={changes}
        refusals={refusals.current}
        contextNamespace={connection.namespace ?? null}
        namespaces={search.source.namespaces}
        onScopeOpen={search.loadNamespaces}
        brief={brief}
        onOpen={({ namespace, name }) =>
          tool.request({ kind: "helm-release", namespace, name })
        }
        onRead={onRead}
      />
    ),
  }
  // Scope tools read instead when all namespaces cannot be read. A namespace written in the search
  // takes precedence; otherwise the context's namespace.
  const scopeNamespaces =
    search.scope.length > 0
      ? search.scope
      : connection.namespace
        ? [connection.namespace]
        : ALL_NAMESPACES
  // Content of the tool pane. Add one line per tool.
  const toolPane = (shown: Tool, frame: ToolFrame) => {
    switch (shown.kind) {
      case "create":
        return (
          <CreatePane
            api={api}
            desktop={desktop}
            connectionId={connection.id}
            kind={shown.resource}
            start={shown.start}
            connectionName={connectionName}
            defaultNamespace={defaultNamespaceOf(connection)}
            contextSetsNamespace={Boolean(connection.namespace)}
            kinds={kinds}
            access={access}
            reconnects={reconnects}
            changes={changes}
            refusals={refusals.current}
            brief={brief}
            colorScheme={colorScheme}
            frame={frame}
            onOpenResource={(ref) => leavePanes(ref, () => detail.start(ref))}
            onCreated={(made, warnings) => {
              tool.close()
              const {
                refs: [ref],
                recreated,
              } = recordMade([made])
              // Open what was created in the detail pane, because it does not appear in the list if
              // the kind or namespace in the text differs from the current list. If the tool was
              // opened on top of the detail pane, return to the detail pane underneath (without
              // discarding edits, terminals, or transfers).
              const opened = detail.open ? shownDetail?.target : ref
              if (ref && !detail.open) detail.start(ref)
              // When the created object appears nowhere, report it even if there are no warnings.
              const unseen = detail.open ? !recreated : ref === null
              setCreatedNote(
                warnings.length > 0 || unseen
                  ? {
                      target: opened ?? null,
                      text: `Created ${createdName(made)}${
                        unseen && ref?.namespace ? ` in ${ref.namespace}` : ""
                      }${
                        warnings.length > 0
                          ? ` with ${plural(warnings.length, "warning")} from the API server`
                          : ""
                      }`,
                      detail: warnings.join("\n") || undefined,
                      open: detail.open && unseen ? ref : null,
                    }
                  : null,
              )
            }}
          />
        )
      case "temporary-pod":
        return (
          <TemporaryPodPane
            api={api}
            connectionId={connection.id}
            connectionName={connectionName}
            namespace={shown.namespace}
            open={tool.open}
            images={memory.debugImages}
            kinds={kinds}
            access={access}
            reconnects={reconnects}
            brief={brief}
            colorScheme={colorScheme}
            temporaryPods={temporaryPods}
            frame={frame}
            onCreated={({ uid, container, ...pod }) => {
              const ref = { kind: POD_KIND, ...pod }
              tool.close()
              // The detail pane left underneath may hold edits or another terminal, so do not
              // replace it. Connect after that Pod is opened.
              if (detail.open) {
                setCreatedNote({
                  target: shownDetail?.target ?? null,
                  text: `Created temporary pod ${pod.name} in ${pod.namespace}. Open it to attach a terminal`,
                  open: ref,
                })
                return
              }
              const pane = detail.start(ref, undefined, { tab: "terminal" })
              // The tab holds terminals, so one can be opened before the pane is rendered. If the
              // number differs, it is closed immediately and the Pod is deleted too.
              void terminals.open(
                detailKeyOf(ref, pane),
                {
                  namespace: pod.namespace,
                  pod: pod.name,
                  container,
                  mode: { kind: "temporary", uid, attach: true },
                },
                temporaryPods.onTerminalEnd(uid),
              )
            }}
          />
        )
      case "gone":
        return (
          <GonePane
            api={api}
            connectionId={connection.id}
            {...shown}
            active={active}
            reconnects={reconnects}
            frame={frame}
          />
        )
      case "ip-owner":
        return (
          <IpOwnerPane
            api={api}
            connectionId={connection.id}
            {...shown}
            active={active}
            reconnects={reconnects}
            brief={brief}
            openRelated={(related) => {
              const ref = resourceRefOf(kinds, related)
              return ref
                ? () => {
                    tool.close()
                    detail.start(ref)
                  }
                : null
            }}
            frame={frame}
          />
        )
      case "relay":
        return (
          <RelayPane
            connectionName={connectionName}
            namespace={
              scopeNamespace(access) ??
              singleNamespace(list.scope) ??
              defaultNamespaceOf(connection)
            }
            open={tool.open}
            access={access}
            relays={relays}
            frame={frame}
          />
        )
      case "trace-url":
        return (
          <TraceUrlPane
            api={api}
            connectionId={connection.id}
            url={shown.url}
            context={{
              kinds,
              kindList,
              namespaces: scopeNamespaces,
              active,
              brief,
            }}
            openRelated={(related) => {
              const ref = resourceRefOf(kinds, related)
              return ref ? () => leavePanes(ref, () => detail.start(ref)) : null
            }}
            frame={frame}
          />
        )
      case "my-access":
        return (
          <MyAccessPane
            api={api}
            connectionId={connection.id}
            context={{
              kinds,
              version: connection.version ?? null,
              initialNamespace:
                singleNamespace(list.scope) ?? defaultNamespaceOf(connection),
              active,
              reconnects,
            }}
            namespaces={search.source.namespaces}
            onNamespacesNeeded={search.loadNamespaces}
            frame={frame}
          />
        )
      case "missing-permissions":
        return (
          <MissingPermissionsPane api={api} onCopy={copyText} frame={frame} />
        )
      case "open-elsewhere":
        return (
          <OpenElsewherePane
            api={api}
            connectionId={connection.id}
            place={shown.place}
            kindsOf={(id) => tabKinds.get(id) ?? null}
            live={active && tool.open}
            onOpen={(tabId, place, notice) => {
              tool.close()
              onOpenRequest({ tabId, kind: "place", place, notice })
            }}
            frame={frame}
          />
        )
      case "api-service":
        return (
          <ApiServicePane
            api={api}
            connectionId={connection.id}
            groupVersion={shown.groupVersion}
            kinds={kinds}
            kindList={kindList}
            active={active && tool.open}
            reconnects={reconnects}
            openRelated={(related) => {
              const ref = resourceRefOf(kinds, related)
              return ref ? () => leavePanes(ref, () => detail.start(ref)) : null
            }}
            frame={frame}
          />
        )
      case "helm-release":
        return (
          <HelmReleasePane
            api={api}
            connectionId={connection.id}
            namespace={shown.namespace}
            name={shown.name}
            kinds={kinds}
            active={active && tool.open}
            reconnects={reconnects}
            refusals={refusals.current}
            brief={brief}
            openRelated={(related) => {
              const ref = resourceRefOf(kinds, related)
              return ref ? () => leavePanes(ref, () => detail.start(ref)) : null
            }}
            colorScheme={colorScheme}
            frame={frame}
          />
        )
      case "mcp-server":
        return (
          <McpServerPane
            connectionId={connection.id}
            context={connection.context}
            onCopy={copyText}
            frame={frame}
          />
        )
      case "bulk-change":
        return (
          <BulkChangePane
            context={bulkContext}
            action={shown.action}
            items={shown.items}
            onStarted={() => {
              selection.clear()
              tool.close()
            }}
            frame={frame}
          />
        )
      case "clean-up":
        return (
          <CleanUpPane
            context={bulkContext}
            scope={shown.scope}
            onStarted={tool.close}
            frame={frame}
          />
        )
      case "import-yaml":
        return (
          <ImportManifestPane
            api={api}
            desktop={desktop}
            connection={connection}
            connectionName={connectionName}
            access={access}
            kinds={kinds}
            kindsUnread={
              kindList.unread ||
              kindList.error !== "" ||
              kindList.failed.length > 0
            }
            colorScheme={colorScheme}
            frame={frame}
            // If a detail pane remains underneath, stack on it so that Back returns.
            onOpenResource={(ref) =>
              leavePanes(ref, () =>
                detail.open && !isSameRef(ref, shownDetail?.target)
                  ? detail.push({ target: ref })
                  : detail.start(ref),
              )
            }
            onCreated={recordMade}
          />
        )
      case "compare-yaml":
        return (
          <CompareManifestPane
            api={api}
            desktop={desktop}
            connection={connection}
            connectionName={connectionName}
            kinds={kinds}
            text={comparedText}
            onTextChange={setComparedText}
            colorScheme={colorScheme}
            frame={frame}
            onOpenYaml={(ref) =>
              leavePanes(ref, () =>
                detail.start(ref, undefined, { tab: "yaml" }),
              )
            }
          />
        )
      case "compare-workloads":
        return (
          <CompareWorkloadsPane
            api={api}
            connectionId={connection.id}
            namespace={shown.namespace}
            frame={frame}
          />
        )
    }
  }
  // Put at the head of the candidates when only an IP address is typed.
  const { rest: typed } = splitPrefix(search.appliedText)
  const ip = normalIp(typed)
  // A pasted reference or command is not used as a search condition; its target is put at the head
  // of the candidates.
  const reference = referenceIn(search.text)
  const held = search.text !== search.appliedText
  const boxPrefix = splitPrefix(search.text).prefix
  // A reference without a namespace is looked up with the namespace= term in the search box.
  // Selecting everything and pasting removes the term, so in that case use the scope of the
  // previous search.
  const boxNamespaces =
    exactNamespaces(parseQuery(boxPrefix)) ??
    (search.scope.length > 0 ? search.scope : [])
  const opening =
    reference &&
    referenceLead({
      reference,
      kinds,
      namespaces: boxNamespaces,
      tabId,
      targets: openTargets,
      // Remove the pasted text and restore the previous search. For typed text, keep the kind= and
      // namespace= terms. When a command is typed one character at a time, the previous search
      // becomes the half-typed "kubectl ", so keep only the terms in that case too.
      after:
        held && !splitPrefix(search.appliedText).rest.startsWith("kubectl")
          ? search.appliedText
          : boxPrefix,
    })
  // Candidates of saved searches and the box for naming one. Not shown while a reference is being
  // held.
  const saved = held
    ? { lead: [], tail: [] }
    : savedSearchGroups(search.appliedText, memory.savedSearches)
  const [savedPanel, setSavedPanel] = useState<{
    mode: "save" | "manage"
    query: string
  } | null>(null)
  const closeSavedPanel = () => {
    setSavedPanel(null)
    focusSearch()
  }
  // Kind to pin from the left pane and the ⋯ of the list.
  const listPin = pinKey(list.kind)
  const pinEntry = {
    id: "pin-kind",
    label: `${memory.pinnedKinds.includes(listPin) ? "Unpin" : "Pin"} ${list.kind.label}`,
    group: "pin",
    select: () => memory.setPinnedKinds(togglePin(memory.pinnedKinds, listPin)),
  }
  const annotations = useAnnotationKeys(
    api,
    connection.id,
    list.kind,
    list.scope,
  )
  // The kind being viewed is gone from the cluster. Keep the rows and report it.
  if (kindReload.gone(list.kind, kinds))
    listNotes.unshift({
      id: "unserved",
      tone: "warning",
      text: "This kind is no longer served by the cluster.",
    })
  // Unknown-kind guidance. Also shown while waiting for the kind of the remembered search.
  const unknownKind =
    search.unknownKind ?? (listHeld ? (restoredKind as string) : null)
  // Reason some or all of the kinds have not been read. While they cannot be read, do not say there
  // is no kind with that name.
  const kindsUnread =
    discovery.error ??
    (failedGroups.length > 0
      ? `could not read ${failedGroups
          .map(({ groupVersion, reason }) => `${groupVersion} (${reason})`)
          .join(", ")}`
      : null)
  const runCommand = (command: SuggestionCommand) => {
    if (command.type === "apply-saved") {
      search.applySearch(command.query)
    } else if (command.type === "save-search") {
      setSavedPanel({ mode: "save", query: search.appliedText.trim() })
    } else if (command.type === "manage-searches") {
      setSavedPanel({ mode: "manage", query: "" })
    } else if (command.type === "ip-owner") {
      tool.request({
        kind: "ip-owner",
        ip: command.ip,
        namespaces: scopeNamespaces,
      })
    } else if (command.tabId === tabId)
      openReference(command.reference, boxNamespaces)
    else
      onOpenRequest({
        tabId: command.tabId,
        kind: "reference",
        reference: command.reference,
        namespaces: boxNamespaces,
      })
  }
  // A command that cannot be parsed. Do not search; show the reason.
  const heldCommand =
    held && !reference && holdsSearch(search.text, true, kinds)
  const lead: SuggestionGroup[] = [
    ...(opening ? [opening.group] : []),
    // With the shop/web-0 form, the user may want to search for that text.
    ...(held && reference?.form === "path"
      ? [
          {
            heading: { type: "search" as const },
            items: [
              {
                label: "Search for this text instead",
                text: search.text,
                cursor: search.text.length,
              },
            ],
            more: 0,
          },
        ]
      : []),
    ...(ip === null
      ? []
      : [
          {
            heading: { type: "owner" as const },
            items: [
              {
                label: `Find owner of ${typed}`,
                text: search.appliedText,
                cursor: search.appliedText.length,
                command: { type: "ip-owner" as const, ip },
              },
            ],
            more: 0,
          },
        ]),
    ...saved.lead,
  ]

  return (
    // contain: layout makes this element the reference for the pane's fixed positioning (including
    // the transparent full-surface backdrop that Base UI places).
    <div ref={paneContainer} className="flex h-full flex-col [contain:layout]">
      {/* The search box filters the list, so it is not shown while the map is up. It is hidden
          rather than removed so that the search box learns that its text changed while on the
          map (Show resources) and announces the count after moving to the list. While hidden,
          "/" does not enter it. */}
      <div hidden={view !== "list"}>
        <SearchBar
          text={search.text}
          changed={!search.isDefault}
          source={{
            ...search.source,
            usedNamespaces: search.namespacesUnreadable
              ? memory.usedNamespaces
              : [],
          }}
          onTextChange={(text, ...how) => {
            visited.onTyped(text)
            search.setText(text, ...how)
          }}
          lead={lead}
          tail={saved.tail}
          leadOnly={held && (opening !== null || heldCommand)}
          onCommand={runCommand}
          note={
            heldCommand
              ? "This command is not run or searched. It could not be read as a single resource."
              : (opening?.note ?? null)
          }
          onFocus={search.loadNamespaces}
          onClear={search.reset}
          tabActive={active && view === "list"}
          hints={search.hints}
          resultSummary={resultSummary}
          scope={scope}
          // If the result has caught up, move to the current row of the result table. Before it
          // catches up, and when there are no rows, stay in the search box.
          onSubmit={() => {
            // When Enter is pressed on a reference that is not being used as a search, open it only
            // if the connection matches and there is exactly one target.
            if (held && opening) {
              const [only, ...others] = opening.group.items
              if (!only?.command || others.length > 0 || !opening.matched)
                return "choose"
              search.setText(only.text)
              runCommand(only.command)
              return
            }
            const final = search.submit()
            if (!final) full.clear()
            else if (settled && listArea.current)
              focusCurrentRow(listArea.current)
          }}
        />
        {savedPanel && (
          <SavedSearchPanel
            // Empty the name field every time it is reopened.
            key={`${savedPanel.mode}|${savedPanel.query}`}
            {...savedPanel}
            searches={memory.savedSearches}
            onSave={(name) => {
              memory.changeSavedSearches((current) =>
                saveSearch(current, { name, query: savedPanel.query }),
              )
              closeSavedPanel()
            }}
            onRename={(from, to) =>
              memory.changeSavedSearches((current) =>
                renameSearch(current, from, to),
              )
            }
            onDelete={(name) =>
              memory.changeSavedSearches((current) =>
                removeSearch(current, name),
              )
            }
            onClose={closeSavedPanel}
          />
        )}
      </div>
      <PaneResult
        result={
          placeNotice
            ? {
                tone: "note",
                text: placeNotice.text,
                actions: placeNotice.offersAllNamespaces
                  ? [
                      {
                        label: "Search all namespaces",
                        onSelect: () => {
                          setScopeSwitch({ all: search.searchingAll })
                          search.applySearch(
                            withoutNamespaces(search.appliedText),
                          )
                        },
                      },
                    ]
                  : undefined,
                onDismiss: () => {
                  setPlaceNotice(null)
                  focusList()
                },
              }
            : createdNote && createdNote.target === null
              ? {
                  tone: "done",
                  text: createdNote.text,
                  detail: createdNote.detail,
                  onDismiss: () => {
                    setCreatedNote(null)
                    focusList()
                  },
                }
              : null
        }
      />
      {/* If another operation has started after the evictions were all sent, watching until the
          Node's Pods are gone goes on a separate line. */}
      <PaneResult result={nodeDrain.queued ? null : nodeDrain.result} />
      <ChangeQueueLine
        queue={changeQueue}
        task={nodeDrain.queued ? nodeDrain.result : null}
      />
      <TemporaryPodLines
        // While the Terminal or similar of the original Pod is shown, show it there.
        pods={temporaryPods.pods.filter(
          ({ origin }) => origin === "" || origin !== temporaryPods.shown,
        )}
        connection={connectionName}
        live={livePods}
        lockOf={(namespace) => lockReason(access, namespace)}
        onKeep={temporaryPods.keep}
        onRemove={(pod) => void temporaryPods.remove(pod)}
      />
      <RelayLines
        relays={relays}
        connection={connectionName}
        lockOf={(namespace) => lockReason(access, namespace)}
      />
      <div className="flex min-h-0 flex-1">
        <aside className="w-56 shrink-0 overflow-y-auto border-r">
          <CenterScreenList
            selected={view === "list" ? null : view}
            onSelect={setView}
          />
          <ResourceKindList
            categories={categories}
            groups={groups}
            // While an unknown kind is written and the guidance is shown, no list is shown, so
            // nothing is selected.
            selected={
              view !== "list" || search.searchingAll || unknownKind !== null
                ? null
                : list.kind
            }
            // Rewrite kind= in the search box and move to the list of the chosen kind.
            onSelect={(kind) => {
              setView("list")
              // When the same kind is chosen again, also return to the ordinary list and refresh.
              full.clear()
              setClusterSearch(null)
              search.selectKind(kind)
            }}
            discovery={
              discoveryProblem && {
                ...discoveryProblem,
                about: aboutUnread,
              }
            }
            pinned={memory.pinnedKinds}
            onPinnedChange={memory.setPinnedKinds}
            collapsed={memory.collapsedCategories}
            onCollapsedChange={memory.setCollapsedCategories}
            onReload={discovery.retry}
            reloading={discovery.loading}
          />
        </aside>
        {/* Hidden the same way as the tabs' keepMounted, with the hidden attribute. */}
        {openedScreens.map((screen) => (
          // biome-ignore lint/a11y/noStaticElementInteractions: it only remembers the focus of the components inside; the wrapper itself takes no interaction
          <div
            key={screen}
            data-center={screen}
            className="flex min-w-0 flex-1"
            hidden={view !== screen}
            onFocus={(event) => {
              if (screen === "map") mapFocus.current = event.target
            }}
          >
            {centerScreens[screen](active && view === screen)}
          </div>
        ))}
        {/* So as not to change the layout, the wrapper generates no box (contents). */}
        <div ref={listArea} className="contents">
          {view !== "list" ? null : clusterSearch !== null ? (
            <ClusterSearchPane
              api={api}
              {...clusterSearch}
              kindsOf={(id) => tabKinds.get(id) ?? null}
              unconnected={unconnectedTabs}
              rowHeight={rowHeight(rowDensity)}
              savedColumns={columns}
              onCopy={copyText}
              onOpen={(id, target, tab, order, work) => {
                if (id === tabId)
                  openListed(
                    order,
                    order.findIndex((ref) => refKey(ref) === refKey(target)),
                    target,
                    tab,
                    work,
                  )
                else
                  onOpenRequest({
                    tabId: id,
                    kind: "place",
                    place: {
                      view: null,
                      search: null,
                      kind: null,
                      detail: { target, tab, work },
                    },
                    notice: null,
                  })
              }}
              onClose={() => {
                setClusterSearch(null)
                setScopeSwitch({ all: search.searchingAll })
              }}
            />
          ) : search.searchingAll ? (
            <SearchResults
              groups={search.groups}
              hitCount={search.hitCount}
              loading={search.loading}
              partial={search.partial}
              steps={search.progress}
              onStop={search.stop}
              stopped={search.stopped}
              failed={search.failed.map((failure) => ({
                ...failure,
                reason: brief(failure.reason),
              }))}
              truncated={search.truncated}
              query={search.query}
              unfinished={search.unfinished}
              scope={search.scope}
              manual={search.manual}
              more={acrossEntries}
              age={staleAge(search.readAt, clock.now, search.wait, {
                since: clock.since,
                failed: false,
              })}
              lastRead={readClock(search.readAt)}
              namespacePrompt={
                search.refused
                  ? namespacePrompt("these kinds", search.loading, search.scope)
                  : undefined
              }
              onShowIdentity={onShowIdentity}
              kindsNote={kindsNoteOf(discovery)}
              queryNote={queryNote}
              follow={listedRef}
              picking={{ ...picking, itemOf: bulkItemOf }}
              rowHeight={rowHeight(rowDensity)}
              savedColumns={columns}
              onShowNamespace={showNamespace}
              // Also re-read the cluster's kinds so that CRDs added later are searched (if the
              // kinds are the same, all kinds are not read over again).
              onRefresh={() => {
                search.refresh()
                discovery.retry()
              }}
              onSelect={(kind, row, openTab, work) => {
                const order = searchOrder()
                const target = {
                  kind,
                  namespace: row.namespace,
                  name: row.name,
                }
                const wanted = refKey(target)
                openListed(
                  order,
                  order.findIndex((ref) => refKey(ref) === wanted),
                  target,
                  openTab,
                  work,
                  "search",
                )
              }}
              copy={{
                write: copyText,
                referenceOf,
                context: connection.context,
                search: search.appliedText,
                readAt: search.readAt,
              }}
            />
          ) : unknownKind !== null ? (
            // Once an unknown kind has been fully written, show the guidance instead of the list,
            // so that it does not look like a filtered result of another kind's list.
            <div className="min-w-0 flex-1">
              <p role="status" className="p-3 text-sm text-muted-foreground">
                {discovery.loading ||
                (discovery.kinds === null && discovery.error === null)
                  ? `No kind named "${unknownKind}" yet. Still checking the cluster for other kinds.`
                  : kindsUnread !== null
                    ? `Could not check the cluster for the kind "${unknownKind}": ${kindsUnread}.`
                    : `No kind named "${unknownKind}". Write a kind such as Pod, its plural (Pods, pods) or its short name (po), or pick one on the left.`}
              </p>
              {/* A CRD missing from this cluster may be in another one. */}
              {otherTabs.length > 0 && search.unknownKind !== null && (
                <Button
                  variant="outline"
                  size="sm"
                  className="mx-3"
                  onClick={searchClusters}
                >
                  Search all open clusters
                </Button>
              )}
            </div>
          ) : (
            <LockReasonContext value={createLock ?? READ_ONLY_REASON}>
              <ResourceList
                title={list.kind.label}
                table={compared.table}
                // While filtered to only the differing rows, also show the count before filtering.
                totalCount={
                  compared.narrowed
                    ? (shownTotal ?? list.table?.rows.length ?? null)
                    : shownTotal
                }
                noMatchesText={
                  compared.narrowed && compared.baseline
                    ? noChangesText(compared.baseline)
                    : undefined
                }
                unfinished={search.unfinished && full.search === null}
                goneRows={compared.keptGone}
                markOf={(row) =>
                  compared.goneOf(row)
                    ? { state: "gone" }
                    : compared.narrowed && compared.baseline
                      ? diffMark(compared.baseline.diff, row)
                      : null
                }
                age={
                  // Views that read by themselves show the read time in the body.
                  full.search || viewReadAt !== undefined
                    ? undefined
                    : staleAge(listed.readAt, clock.now, listed.wait, {
                        since: clock.since,
                        failed: listed.error !== "",
                      })
                }
                lastRead={readClock(
                  viewReadAt === undefined ? listed.readAt : viewReadAt,
                )}
                ownTable={viewReadAt !== undefined}
                more={[
                  ...baselineEntries(
                    compared.baseline,
                    baselineBlock({
                      view: listViews.choice.value,
                      searchedAll: full.search !== null,
                      read: list.table !== null,
                      comparable: compared.canSet,
                    }),
                    {
                      set: compared.setBaseline,
                      clear: compared.clearBaseline,
                    },
                  ),
                  ...(showsUsage
                    ? [
                        {
                          id: "clean-up",
                          label: "Clean up finished pods…",
                          group: "clean-up",
                          disabled:
                            access.kind === "readOnly"
                              ? READ_ONLY_REASON
                              : queueBlocked,
                          select: () =>
                            tool.request({
                              kind: "clean-up",
                              scope: list.scope,
                            }),
                        },
                      ]
                    : []),
                  pinEntry,
                  ...acrossEntries,
                ]}
                annotations={annotations}
                labelRows={(narrowed?.read?.table ?? list.table)?.rows}
                // The filter decided by the search reaches the list on the next render, so until
                // then treat it as loading.
                loading={
                  list.loading ||
                  viewReads.pending ||
                  search.namespacePending ||
                  (full.search === null && narrowed?.loading === true) ||
                  full.search?.state === "reading"
                }
                error={search.table ? brief(listed.error) : listed.error}
                refused={listed.refused}
                // Keep showing it after opening from the field while still reading (so the typed
                // text and focus are not lost).
                namespacePrompt={
                  list.refused && list.kind.namespaced
                    ? namespacePrompt(list.kind.label, list.loading)
                    : undefined
                }
                onShowIdentity={onShowIdentity}
                limit={{
                  cappedIn: listed.cappedIn,
                  narrowed: !list.kind.namespaced || list.scope.length > 0,
                }}
                served={served}
                query={search.query}
                onNarrowBy={search.narrowBy}
                onSearchAllItems={searchAllItems}
                rowDensity={rowDensity}
                onRowDensityChange={onRowDensityChange}
                savedColumns={columns[listKindKey]}
                follow={listedRef}
                // Right after the kind or scope changes, the table is still the previous one, so do
                // not sync to it.
                onOrder={(order) => {
                  if (!search.pending && !list.loading)
                    detail.relist("list", order.map(refOf), list.kind)
                }}
                picking={{
                  ...picking,
                  itemOf: (row) => bulkItemOf(list.kind, row),
                }}
                onColumnsChange={(names) => onColumnsChange(listKindKey, names)}
                sort={sorts[listKindKey] ?? null}
                onSortChange={(sort) =>
                  setSorts((current) => ({ ...current, [listKindKey]: sort }))
                }
                extraColumns={extraColumns}
                needsAttention={
                  showsUsage
                    ? (row) =>
                        needsAttention(
                          list.kind,
                          search.table?.columns ?? [],
                          row,
                        )
                    : undefined
                }
                notes={listNotes}
                tableNote={goneNote(
                  compared.keptGone.length,
                  compared.clearGone,
                )}
                view={listViews.choice}
                // Refresh reads usage again even if automatic refresh has stopped on a failure that
                // does not fix itself.
                onRefresh={() => {
                  // If a search-to-the-end result is shown, return to the ordinary list.
                  full.clear()
                  if (narrowed) narrowed.refresh()
                  else list.refresh()
                  usage.refresh()
                  quota.refresh()
                  for (const added of Object.values(addedColumns))
                    added?.refresh()
                  viewReads.run(listViews.refresh)
                }}
                onSelect={(row, from) => {
                  const gone = compared.goneOf(row)
                  if (gone && list.table)
                    return tool.request({
                      kind: "gone",
                      resource: list.kind,
                      gone,
                      table: list.table,
                    })
                  const order = from?.order ?? []
                  openListed(
                    order.map(refOf),
                    order.findIndex(({ key }) => key === row.key),
                    refOf(row),
                    from?.tab,
                    from?.work,
                    "list",
                  )
                }}
                rowTabs={rowTabsOf(list.kind)}
                rowWorks={rowWorksOf(list.kind)}
                copy={{
                  write: copyText,
                  referenceOf: (row) => referenceOf(list.kind, row),
                  context: connection.context,
                  search: search.appliedText,
                  readAt: full.search ? full.search.endedAt : listed.readAt,
                }}
                namespaceOf={(row) => namespaceOfRow(list.kind, row)}
                toneOf={(row) =>
                  rowTone(list.kind, search.table?.columns ?? [], row)
                }
                statusOf={(row) =>
                  rowStatus(list.kind, search.table?.columns ?? [], row)
                }
                noteOf={(row) => rowNote(list.kind, row)}
                onShowNamespace={showNamespace}
                onSearchAll={searchAllKinds}
                onClearSearch={() => {
                  compared.setNarrowed(false)
                  search.reset()
                }}
                onCreate={() =>
                  tool.request({ kind: "create", resource: list.kind })
                }
                createEntries={[
                  {
                    id: "import-yaml",
                    label: "New From YAML…",
                    // The text decides where it is created, so it can be opened even when the
                    // list's kind is outside the writable scope.
                    disabled:
                      access.kind === "readOnly" ? READ_ONLY_REASON : null,
                    select: () => tool.request({ kind: "import-yaml" }),
                  },
                  ...(isSameKind(list.kind, POD_KIND)
                    ? [
                        {
                          id: "temporary-pod",
                          label: "Run Temporary Pod…",
                          disabled: createLock,
                          select: () =>
                            tool.request({
                              kind: "temporary-pod",
                              namespace:
                                scopeNamespace(access) ??
                                singleNamespace(list.scope) ??
                                defaultNamespaceOf(connection),
                            }),
                        },
                      ]
                    : []),
                  ...(isSameKind(list.kind, POD_KIND) ||
                  isSameKind(list.kind, SERVICE_KIND)
                    ? [
                        {
                          id: "relay",
                          label: "Forward to a Host…",
                          disabled: lockReason(access, scopeNamespace(access)),
                          select: () => tool.request({ kind: "relay" }),
                        },
                      ]
                    : []),
                ]}
                readOnly={createLock !== null}
              >
                <ListView
                  id={listViews.choice.value}
                  views={listViews.views}
                  aboutUsage={aboutUsage}
                />
              </ResourceList>
            </LockReasonContext>
          )}
        </div>
      </div>
      {/* The frame sits outside the content's key (moving to another resource within the pane
          does not recreate the frame). Escape and a press on the backdrop also go through the
          content's decision, like ×. */}
      {detail.shown && shownDetail && (
        <PaneSheet
          open={detail.open}
          active={active}
          // From the connection name menu, a tool can be opened while the detail pane stays open.
          // It is layered on top, and closing it returns to the detail pane.
          covered={tool.open}
          area={paneArea}
          onClose={() => requestDetailClose.current?.()}
          onClosed={detail.onClosed}
          // After stepping to the previous or next, return to the row viewed last. The list has
          // made it the current row.
          returnTo={() => {
            // When closed to show something on the map, move to where the map showed it.
            if (shownOnMap.current === detail.shown) return false
            if (view === "map" && mapFocus.current?.isConnected === false)
              return (
                paneContainer.current?.querySelector<HTMLElement>(
                  '[data-center="map"] aside h3',
                ) ?? null
              )
            return openedFromRow.current && listArea.current
              ? listArea.current.querySelector<HTMLElement>('tr[tabindex="0"]')
              : null
          }}
        >
          <LockReasonContext value={detailLock ?? READ_ONLY_REASON}>
            <DetailPane
              // When it changes to another resource, recreate the content state (tab, text being
              // edited).
              key={detailKey}
              paneKey={detailKey ?? ""}
              terminals={terminals}
              dockedLogs={dockedLogs}
              onShowDocked={showDocked}
              transfers={transfers}
              api={api}
              desktop={desktop}
              connectionId={connection.id}
              connectionName={connectionName}
              contextName={connection.context}
              server={connection.server}
              active={active}
              entry={shownDetail}
              siblings={siblingsOf(detail.shown)}
              onStep={detail.step}
              requestAway={requestDetailAway}
              createdNote={
                createdNote?.target === shownDetail.target
                  ? {
                      tone: "done",
                      text: createdNote.text,
                      detail: createdNote.detail,
                      actions: createdNote.open
                        ? [
                            {
                              label: "Open the resource",
                              onSelect: openCreated,
                            },
                          ]
                        : undefined,
                      onDismiss: () => setCreatedNote(null),
                    }
                  : null
              }
              backTo={backTo}
              moved={detail.shown.moved}
              onShowTab={detail.showTab}
              onLeft={(tab, place) =>
                visited.keepScroll(detail.shown?.pane ?? 0, tab, place)
              }
              onMissing={dropMissing}
              kinds={kinds}
              kindList={kindList}
              refusals={refusals.current}
              ownAccess={ownAccess}
              version={connection.version ?? null}
              requestClose={requestDetailClose}
              readOnly={detailLock !== null}
              changeQueue={changeQueue}
              nodeDrain={nodeDrain}
              changes={changes}
              temporaryPods={temporaryPods}
              lockOf={(namespace) => lockReason(access, namespace)}
              podNamespace={
                scopeNamespace(access) ??
                singleNamespace(list.scope) ??
                defaultNamespaceOf(connection)
              }
              podNamespaces={memory.usedNamespaces}
              debugImage={debugImage}
              onDebugImageChange={setDebugImage}
              debugImages={memory.debugImages}
              links={memory.links}
              reconnects={reconnects}
              brief={brief}
              signInRequired={signInRequired}
              colorScheme={colorScheme}
              logOptions={logOptions}
              onLogOptionsChange={setLogOptions}
              sectionChoices={sectionChoices}
              onSectionChoicesChange={setSectionChoices}
              ownedEvents={detail.ownedEvents}
              onOwnedEventsChange={detail.setOwnedEvents}
              memory={resourceMemory}
              copy={copy}
              recreations={recreations}
              created={created}
              onCreate={tool.request}
              openElsewhere={{
                disabled: noOtherTabs,
                open: (tab) =>
                  openElsewhere({ target: shownDetail.target, tab }),
              }}
              os={os}
              onLossChange={reportDetailLoss}
              onShowNamespace={(namespace, label) => {
                detail.close()
                showNamespace(namespace, label)
              }}
              onShowOnMap={(shown) => {
                shownOnMap.current = detail.shown
                detail.close()
                setMapTarget(shown)
                setView("map")
              }}
              onOpen={detail.push}
              onBack={() => latestPaneBack.current()}
              onClose={detail.close}
              onChanged={() => {
                refreshShown()
                // Changing or deleting a CRD changes the cluster's kinds.
                if (isCrd(shownDetail.target.kind)) discovery.retry()
              }}
            />
          </LockReasonContext>
        </PaneSheet>
      )}
      {tool.shown && (
        <PaneSheet
          open={tool.open}
          active={active}
          area={paneArea}
          onClose={tool.requestClose}
          onClosed={tool.onClosed}
          // The bulk action buttons disappear together with the selection once started, so move to
          // the current row of the table. On cancel the selection remains, so return to the pressed
          // button.
          returnTo={() =>
            tool.shown?.tool.kind === "bulk-change" &&
            selection.items.length === 0 &&
            !detail.open
              ? (listArea.current?.querySelector<HTMLElement>(
                  'tr[tabindex="0"]',
                ) ?? null)
              : null
          }
        >
          {/* Recreate the content every time it is opened. */}
          <Fragment key={tool.shown.id}>
            {toolPane(tool.shown.tool, {
              leave: tool.leave,
              focusTitle: tool.shown.replaced,
              onLossChange: reportToolLoss,
              onClose: tool.close,
            })}
          </Fragment>
        </PaneSheet>
      )}
      {/* App holds the frame of the bottom area. This tab renders its content, so it remains
          while closed and while another tab is selected. */}
      {dock.host &&
        dockItems.length > 0 &&
        createPortal(
          <EscapeScope className="h-full">
            {terminals.docked.map((terminal) => {
              const id = terminalDockId(terminal.id)
              return (
                <DockSlot key={id} shown={active && dock.selected === id}>
                  <DockedTerminalPane
                    desktop={desktop}
                    terminal={terminal}
                    temporaryPods={temporaryPods}
                    colorScheme={colorScheme}
                    os={os}
                    onOpen={() =>
                      leavePanes(terminal.origin, () =>
                        detail.start(terminal.origin),
                      )
                    }
                  />
                </DockSlot>
              )
            })}
            {dockedLogs.list.map((log) => {
              const id = logDockId(log.id)
              const shown = active && dock.selected === id
              return (
                <DockSlot key={id} shown={shown}>
                  <DockedLogPane
                    context={{
                      api,
                      connectionId: connection.id,
                      reconnects,
                      refusals: refusals.current,
                      brief,
                      kinds,
                    }}
                    log={log}
                    visible={shown && dock.open}
                    options={logOptions}
                    onOptionsChange={setLogOptions}
                    contextName={connection.context}
                    onCopy={copyText}
                    signInRequired={signInRequired}
                    os={os}
                    onWaitChange={dockedLogs.setWait}
                    onOpen={() =>
                      leavePanes(log.target, () => detail.start(log.target))
                    }
                    onExplainForbidden={(text) =>
                      leavePanes(log.target, () =>
                        detail.start(log.target, undefined, {
                          forbidden: { text },
                        }),
                      )
                    }
                    desktop={desktop}
                    onSavingChange={setLogSaving}
                    onStop={() => dockedLogs.close(log.id)}
                  />
                </DockSlot>
              )
            })}
          </EscapeScope>,
          dock.host,
        )}
    </div>
  )
}

// Frame of one item in the bottom area. Hidden rather than removed while not selected, preserving
// the terminal screen and the reading position in the log.
function DockSlot({
  shown,
  children,
}: {
  shown: boolean
  children: ReactNode
}) {
  return (
    <div hidden={!shown} className="flex h-full min-h-0 flex-col">
      {children}
    </div>
  )
}

// The part of what the terminal's owner passes that is the same in the detail pane and in the
// bottom area.
const terminalPanelOf = (
  terminal: Pick<
    DockedTerminalState,
    | "screen"
    | "close"
    | "copy"
    | "paste"
    | "notice"
    | "error"
    | "notifying"
    | "toggleNotify"
  >,
  colorScheme: ColorScheme,
  os: DesktopOs | null,
) => ({
  screen: terminal.screen,
  colorScheme,
  onClose: terminal.close,
  // On macOS, the Edit menu's Cmd+C and Cmd+V handle it.
  clipboardKeys: os === "linux" || os === "windows" ? os : null,
  onCopy: (text: string) => void terminal.copy(text),
  onPaste: terminal.paste,
  notice: terminal.notice,
  error: terminal.error,
  notifying: terminal.notifying,
  onNotifyToggle: terminal.toggleNotify,
})

// If the Pod the terminal was connected to has been deleted, says so.
const endNoteOf = (
  { mode, pod }: Pick<DockedTerminalState, "mode" | "pod">,
  { removed }: TemporaryPods,
) =>
  mode?.kind === "temporary" && removed.has(mode.uid)
    ? `The pod ${pod} was deleted`
    : ""

// Terminal moved to the bottom area. Whether a link may be opened is asked in a bar here.
function DockedTerminalPane({
  desktop,
  terminal,
  temporaryPods,
  colorScheme,
  os,
  onOpen,
}: {
  desktop: DesktopApi
  terminal: DockedTerminalState
  temporaryPods: TemporaryPods
  colorScheme: ColorScheme
  os: DesktopOs | null
  // Open the Pod or Node the terminal was opened on in the detail pane.
  onOpen: () => void
}) {
  const link = useOpenLink(desktop, terminal.setNotice)
  const [asking, setAsking] = useState(false)
  const { mode, origin } = terminal
  const purpose =
    temporaryPods.pods.find(
      ({ uid }) => mode?.kind === "temporary" && mode.uid === uid,
    )?.purpose ?? null
  const endNote = endNoteOf(terminal, temporaryPods)
  return (
    <>
      {asking && link.question && (
        <ConfirmationBar
          confirmation={link.question}
          onConfirm={() => {
            setAsking(false)
            void link.open()
          }}
          onCancel={() => setAsking(false)}
        />
      )}
      <DockedTerminal
        {...terminalPanelOf(terminal, colorScheme, os)}
        onLink={(url) => setAsking(link.request(url))}
        status={terminal.status}
        text={
          isSameKind(origin.kind, NODE_KIND)
            ? nodeTerminalText({ ...terminal, endNote })
            : podTerminalText({
                ...terminal,
                mode: mode?.kind ?? null,
                connectedPod: terminal.pod,
                temporary: purpose,
                endNote,
              })
        }
        openLabel={`Open the ${origin.kind.kind.toLowerCase()}`}
        onOpen={onOpen}
        onRemove={terminal.remove}
      />
    </>
  )
}

// The target and the way of reading stay as they were when moved and cannot be changed.
const DOCKED_READING = {
  value: "latest" as const,
  previousAvailable: false,
  onChange: () => {},
  canRead: false,
  onRead: () => {},
}

// Log follow moved to the bottom area.
function DockedLogPane({
  context,
  log,
  visible,
  options,
  onOptionsChange,
  onOpen,
  onStop,
  desktop,
  onSavingChange,
  onWaitChange,
  ...view
}: {
  context: Parameters<typeof useDockedLog>[0]
  log: DockedLog
  // Whether it is visible on screen.
  visible: boolean
  options: LogViewOptions
  onOptionsChange: (options: LogViewOptions) => void
  onOpen: () => void
  onStop: () => void
  desktop: DesktopApi
  // Writing to a file has started or finished.
  onSavingChange: (id: number, saving: boolean) => void
  // Waiting for a word to appear has started or stopped.
  onWaitChange: (id: number, waitId: number | null) => void
} & Pick<
  LogViewProps,
  "contextName" | "onCopy" | "signInRequired" | "os" | "onExplainForbidden"
>) {
  const docked = useDockedLog(context, log, {
    visible,
    showEvents: options.events,
    showOwnChanges: options.ownChanges !== false,
    onWaitChange: (waitId) => onWaitChange(log.id, waitId),
  })
  const save = useLogSave(context.api, desktop, context.connectionId)
  const saving = save.status === "running"
  useLayoutEffect(() => {
    onSavingChange(log.id, saving)
    return () => onSavingChange(log.id, false)
  }, [onSavingChange, log.id, saving])
  const [search, setSearch] = useState(log.search)
  // Moving removes the pressed menu. Move focus to the log frame so that reading can continue.
  const title = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    title.current
      ?.closest("[data-bottom-dock] > * > *")
      ?.querySelector<HTMLElement>('[role="log"]')
      ?.focus({ preventScroll: true })
  }, [])
  return (
    <LogView
      {...view}
      {...docked.view}
      podChoice={null}
      containers={[]}
      container=""
      onContainerChange={() => {}}
      reading={DOCKED_READING}
      error={[
        docked.podsError && `Could not read the pods: ${docked.podsError}`,
        docked.view.error,
      ]
        .filter(Boolean)
        .join("\n")}
      active={visible}
      options={options}
      onOptionsChange={onOptionsChange}
      onRetry={docked.retry}
      search={search}
      onSearchChange={setSearch}
      onShowOperation={docked.onShowOperation}
      save={save}
      canSave={docked.saveRequest.sources.length > 0}
      onSave={() => save.save(docked.saveRequest)}
      place={log.place}
      fixed={
        <>
          <p
            ref={title}
            title={`${refLabel(log.target)} in ${log.target.namespace}`}
            className="max-w-full min-w-0 truncate text-sm"
          >
            <span className="font-medium">{refLabel(log.target)}</span>
            {log.scope && (
              <span className="text-muted-foreground"> {log.scope}</span>
            )}
          </p>
          <Button variant="outline" size="xs" onClick={onOpen}>
            Open the resource
          </Button>
          {/* Stopping removes it, which also cancels an export in progress. */}
          <DisabledHint
            reason={
              saving
                ? "Logs are being saved. Wait or cancel saving first."
                : null
            }
          >
            <Button
              variant="outline"
              size="xs"
              disabled={saving}
              focusableWhenDisabled
              onClick={onStop}
            >
              Stop following
            </Button>
          </DisabledHint>
        </>
      }
    />
  )
}

// Time of the last successful read, shown in the Refresh description.
const readClock = (readAt: number | null) =>
  readAt === null ? undefined : daySeconds(readAt, Date.now())

// Map. Reads the chosen scope at regular intervals only while shown. The scope, filter, and width
// of the right panel are held here until this tab is closed.
function MapPane({
  api,
  desktop,
  onShowIdentity,
  connectionId,
  active,
  changes,
  reconnects,
  contextNamespace,
  namespaces,
  onScopeOpen,
  brief,
  onOpen,
  onShowNamespace,
  onRead,
  target,
  kinds,
  refusals,
  onCreate,
}: {
  api: ClusterApi
  desktop: DesktopApi
  onShowIdentity: () => void
  connectionId: string
  // Open this tab's add-resource pane.
  onCreate: (tool: Tool) => void
  // Kinds in the cluster. Decides whether there is a Kueue Workload.
  kinds: readonly ResourceKind[]
  // Reads rejected for lack of permission (refusals of DetailContext).
  refusals: DetailContext["refusals"]
  // Whether the map is visible (the tab is selected and it has not moved to the list).
  active: boolean
  // Number of times resources were changed in the detail pane. Re-read when it increases.
  changes: number
  // Number of successful reconnects. Re-read when it increases.
  reconnects: number
  // Namespace written in the context. Used as the initial scope.
  contextNamespace: string | null
  // Namespaces to suggest for the scope.
  namespaces: readonly string[]
  // The scope selector was opened. Read the candidates.
  onScopeOpen: () => void
  // Shorten the failure reason if it is the one shown on the connection row.
  brief: (reason: string) => string
  onOpen: (target: ResourceRef) => void
  onShowNamespace: (namespace: string) => void
  // onRead of ClusterTab.
  onRead: (connectionId: string, readAt: number | null) => void
  // What the detail pane has asked to be shown.
  target: MapTarget | null
}) {
  const [scope, setScope] = useState(contextNamespace)
  const [filter, setFilter] = useState(NO_MAP_FILTER)
  const [panelWidth, setPanelWidth] = useState<number | null>(null)
  const map = useClusterMap(
    api,
    connectionId,
    active,
    changes,
    scope,
    reconnects,
  )
  // Connection that was rejected when trying to read all namespaces (identified by the reconnect
  // count).
  const [wholeRefused, setWholeRefused] = useState<number | null>(null)
  if (scope === null && map.refused.length > 0 && wholeRefused !== reconnects)
    setWholeRefused(reconnects)
  const focus = useMapFocus(map)
  const changeScope = (next: string | null) => {
    setScope(next)
    setFilter(withoutMenuFilters)
    focus.close()
  }
  const { opened, baseline } = focus
  const restarts = useRestartability(api, connectionId, {
    scope,
    active,
    brief,
  })
  // In Node impact, the number of Nodes decides whether Pods can be said to be concentrated on one.
  const nodes = useNodeZones(api, connectionId, {
    wanted: filter.oneZone === true || opened?.kind === "node-impact",
    active,
    reconnects,
    refusals,
    brief,
  })
  const result: MapResult | null =
    opened?.kind === "node-impact"
      ? {
          id: opened.id,
          title: "Node impact",
          content: (_, model, show) =>
            map.data && (
              <NodeImpactResult
                data={map.data}
                model={model}
                node={filter.impactNode ?? ""}
                nodeCount={nodeCount(nodes.state)}
                onNodeChange={(node) =>
                  setFilter((now) => ({
                    ...now,
                    impactNode: node || undefined,
                  }))
                }
                onShow={show}
              />
            ),
        }
      : opened?.kind === "changes" && baseline
        ? {
            id: opened.id,
            title: "Changes",
            content: (_, model, show) =>
              map.data && (
                <ChangesResult
                  baseline={baseline.data}
                  since={daySeconds(baseline.at, Date.now())}
                  data={map.data}
                  model={model}
                  onShow={show}
                />
              ),
          }
        : opened?.kind === "restartability"
          ? {
              id: opened.id,
              title: "Restartability",
              content: (_, __, show) => (
                <RestartabilityResult {...restarts} onShow={show} />
              ),
            }
          : null
  const clock = useNow(active)
  const refreshMode = useRefreshMode()
  useEffect(() => {
    if (active && refreshMode !== "auto") onRead(connectionId, map.readAt)
  }, [active, refreshMode, connectionId, map.readAt, onRead])
  // Pass only a map that has finished reading (in a partial map, states are not yet decided).
  const known = use(KnownFailuresContext)
  // biome-ignore lint/correctness/useExhaustiveDependencies: pass only once, when the map has been read
  useEffect(() => {
    if (map.data && !pendingParts(map.data).loading) known.observe(map.data)
  }, [map.data])
  const queueMarks = useQueueMarks(api, connectionId, {
    active,
    scope,
    kinds,
    workloads: map.data?.workloads,
    reconnects,
  })
  // Links leading out of the map panel. The confirmation bar and the reason one could not be opened
  // are shown above the map.
  const link = useLinkQuestion(desktop)
  const copyText = useClipboard(desktop)
  const argoCd = useArgoCdUrl(api, connectionId)
  const [argoCdFailure, setArgoCdFailure] = useState("")
  const openArgoCd = async (app: ArgoCdApplication) => {
    setArgoCdFailure("")
    link.cancel()
    const answer = await argoCd.read(app)
    if (!answer) return
    if ("url" in answer) link.request(answer.url)
    else setArgoCdFailure(answer.problem)
  }
  // Moved away from the selected Application. Withdraw what is still being read and the question.
  const dropLink = () => {
    argoCd.withdraw()
    link.cancel()
    setArgoCdFailure("")
  }
  const linkFailure = argoCdFailure || link.notice

  return (
    <ClusterMap
      age={staleAge(map.readAt, clock.now, map.wait, {
        since: clock.since,
        failed: map.error !== "",
      })}
      lastRead={readClock(map.readAt)}
      banner={
        <>
          {link.question && (
            <ConfirmationBar
              key={link.question.question}
              confirmation={link.question}
              onConfirm={link.confirm}
              onCancel={link.cancel}
            />
          )}
          {linkFailure && (
            <p
              role="alert"
              className="border-b px-3 py-1.5 text-sm break-words text-destructive"
            >
              {linkFailure}
            </p>
          )}
        </>
      }
      onOpenUrl={(url) => {
        // So that something still being read does not answer later and replace the current
        // question.
        argoCd.withdraw()
        setArgoCdFailure("")
        link.request(url)
      }}
      onCopy={copyText}
      onOpenArgoCd={(app) => void openArgoCd(app)}
      readingArgoCd={argoCd.reading}
      onLeaveApplication={dropLink}
      data={map.data}
      loading={map.loading}
      progress={map.progress}
      reading={map.reading}
      error={map.data ? brief(map.error) : map.error}
      refused={map.refused}
      onShowIdentity={onShowIdentity}
      onRefresh={() => {
        map.refresh()
        queueMarks.refresh()
        nodes.refresh()
      }}
      scope={scope}
      onScopeChange={changeScope}
      namespaces={namespaces}
      contextNamespace={contextNamespace}
      onScopeOpen={onScopeOpen}
      filter={filter}
      onFilterChange={setFilter}
      panelWidth={panelWidth}
      onPanelWidthChange={setPanelWidth}
      onOpen={onOpen}
      onDraft={(start) =>
        onCreate({ kind: "create", resource: NETWORK_POLICY_KIND, start })
      }
      onShowNamespace={onShowNamespace}
      target={target}
      canShowAll={wholeRefused !== reconnects}
      zones={nodes.state}
      filterEntries={focusFilterEntries(zoneBlock(nodes.state), {
        node: () => focus.open("node-impact"),
        oneZone: () => setFilter((now) => ({ ...now, oneZone: true })),
      })}
      moreEntries={[
        ...mapBaselineEntries(baseline, focus.blocked, {
          set: focus.setBaseline,
          show: () => focus.open("changes"),
          clear: focus.clearBaseline,
        }),
        checkRestartEntry(() => {
          restarts.run()
          focus.open("restartability")
        }),
        {
          id: "trace-url",
          label: "Trace URL…",
          group: "trace",
          select: () => onCreate({ kind: "trace-url", url: "" }),
        },
      ]}
      result={result}
      onResultClose={focus.close}
      active={active}
      rowMarks={queueMarks.marks}
      known={known}
    />
  )
}

// List of published hosts (Published Hosts). The scope is held here until this tab is closed.
function HostsPane({
  api,
  desktop,
  connectionId,
  active,
  reloads,
  contextNamespace,
  namespaces,
  onScopeOpen,
  kinds,
  kindList,
  brief,
  onOpen,
  onRead,
}: {
  api: ClusterApi
  desktop: DesktopApi
  connectionId: string
  // Whether the list is visible (the tab is selected and it has not moved to another screen).
  active: boolean
  // Sum of the number of successful reconnects and the number of resource changes in this tab.
  // Re-read when it increases.
  reloads: number
  // Namespace written in the context. Used as the initial scope.
  contextNamespace: string | null
  // Namespaces to suggest for the scope.
  namespaces: readonly string[]
  onScopeOpen: () => void
  kinds: readonly ResourceKind[]
  kindList: KindListState
  brief: (reason: string) => string
  onOpen: (target: ResourceRef) => void
  // onRead of ClusterTab.
  onRead: (connectionId: string, readAt: number | null) => void
}) {
  const [scope, setScope] = useState(contextNamespace)
  const [linkError, setLinkError] = useState("")
  const link = useOpenLink(desktop, setLinkError)
  // Whether a URL is being confirmed. link holds the question text.
  const [asking, setAsking] = useState(false)
  const copyText = useClipboard(desktop)
  const { hosts, notes, partial, loading, readAt, refresh } = usePublishedHosts(
    { api, connectionId, active, scope, reloads, kinds, kindList, brief },
  )
  const refreshMode = useRefreshMode()
  useEffect(() => {
    if (active && refreshMode !== "auto") onRead(connectionId, readAt)
  }, [active, refreshMode, connectionId, readAt, onRead])
  return (
    <PublishedHosts
      hosts={hosts}
      notes={notes}
      partial={partial}
      loading={loading}
      lastRead={readClock(readAt)}
      onRefresh={refresh}
      scope={scope}
      onScopeChange={setScope}
      namespaces={namespaces}
      onScopeOpen={onScopeOpen}
      openSource={(related) => {
        const target = resourceRefOf(kinds, related)
        return target && (() => onOpen(target))
      }}
      question={asking ? link.question : null}
      onRequestOpen={(url) => setAsking(link.request(url))}
      onConfirmOpen={() => {
        setAsking(false)
        void link.open()
      }}
      onCancelOpen={() => setAsking(false)}
      linkError={linkError}
      onCopy={copyText}
    />
  )
}

// List of Helm releases (Helm Releases). The scope is held here until this tab is closed.
function HelmPane({
  api,
  connectionId,
  active,
  reconnects,
  changes,
  refusals,
  contextNamespace,
  brief,
  onRead,
  ...rest
}: Pick<HelmReleasesProps, "namespaces" | "onScopeOpen" | "onOpen"> & {
  api: ClusterApi
  connectionId: string
  // Whether the list is visible (the tab is selected and it has not moved to another screen).
  active: boolean
  reconnects: number
  // Number of times resources were changed in this tab. Re-read when it increases.
  changes: number
  refusals: Map<string, string>
  // Namespace written in the context. Used as the initial scope.
  contextNamespace: string | null
  brief: (reason: string) => string
  // onRead of ClusterTab.
  onRead: (connectionId: string, readAt: number | null) => void
}) {
  const [scope, setScope] = useState(contextNamespace)
  const { readAt, refresh, ...list } = useHelmReleases({
    api,
    connectionId,
    active,
    scope,
    reconnects,
    changes,
    refusals,
    brief,
  })
  const refreshMode = useRefreshMode()
  useEffect(() => {
    if (active && refreshMode !== "auto") onRead(connectionId, readAt)
  }, [active, refreshMode, connectionId, readAt, onRead])
  return (
    <HelmReleases
      {...rest}
      {...list}
      lastRead={readClock(readAt)}
      onRefresh={refresh}
      scope={scope}
      onScopeChange={setScope}
    />
  )
}

// What to open in another tab. reference is a pasted reference, and namespaces are the namespaces
// that were written in the chosen tab's search box (used when the command has no namespace). place
// is a location within the tab, and notice is a notice to attach when opening.
type OpenRequest = { tabId: string } & (
  | {
      kind: "reference"
      reference: ParsedReference
      namespaces: readonly string[]
    }
  | { kind: "place"; place: Place; notice: PlaceNotice | null }
)

// Question being asked in the bar below the tab bar. read-only asks whether the tab may be made
// readonly, close-tab whether the tab may be closed, and quit whether the window may be closed
// (quitting the app).
type TabQuestion =
  | { kind: "read-only"; tabId: string }
  | { kind: "close-tab"; tabId: string }
  | { kind: "quit" }

// Where leaving the detail pane goes. close closes the pane, away replaces it with another resource
// within the pane, and work returns from a work screen to the resource's tab.
type LeaveTo = "close" | "away" | "work"
// If there is something to lose, ask; otherwise call go directly.
type Leave = (to: LeaveTo, go: () => void) => void

// Once the Pod is deleted, the pane closes without asking or returns to the previous resource
// (backTo), so add what would be lost to the Delete and Kill questions. What counts as lost is
// judged the same way as in closeConfirmation. An empty string if nothing would be lost. The pane
// stays open if work the question did not name was started after confirming (usePodActions).
function paneLossNote(
  {
    dirty,
    saving,
    draft,
    terminalLive,
    deletes,
    transferring,
    evidence,
  }: {
    dirty: boolean
    saving: boolean
    draft: boolean
    terminalLive: boolean
    // Pod that is deleted next when the terminal is closed.
    deletes: string | null
    transferring: boolean
    evidence: boolean
  },
  backTo: ResourceRef | null,
): string {
  const parts = [
    backTo ? `The pane goes back to ${refLabel(backTo)}` : "The pane closes",
  ]
  if (terminalLive) parts.push("ends the terminal session")
  if (terminalLive && deletes) parts.push(`deletes the ${deletes}`)
  if (transferring) parts.push("cancels the file transfer")
  if (evidence) parts.push("cancels saving the evidence")
  // If a save is in progress, the text has already been sent, so do not say it will be discarded.
  if (draft || (dirty && !saving)) parts.push("discards unsaved changes")
  if (parts.length === 1) return ""
  const last = parts.pop()
  return ` ${parts.join(", ")} and ${last}.`
}

// Read time written in the reachability preview.
const previewClock = (at: number) => daySeconds(at, Date.now())

// How the save time is written. short is for the screen, long is for copied text.
const SAVE_TIME = {
  short: (at: number) => daySeconds(at, Date.now()),
  long: (at: number) => localTimeWithOffset(new Date(at).toISOString()),
}

// ID of a bottom area item.
const terminalDockId = (id: number) => `terminal-${id}`
const logDockId = (id: number) => `log-${id}`

// Items of the bottom area. Number those that would have the same heading.
function dockItemsOf(
  terminals: readonly DockedTerminalState[],
  logs: readonly DockedLog[],
): DockItem[] {
  const seen = new Map<string, number>()
  return [
    ...terminals.map(({ id, pod, origin }) => ({
      id: terminalDockId(id),
      kind: "terminal" as const,
      // For a Node terminal, the name of the intermediary Pod does not tell which Node it is.
      label: isSameKind(origin.kind, NODE_KIND)
        ? `Terminal: node ${origin.name}`
        : `Terminal: ${pod}`,
    })),
    ...logs.map(({ id, target }) => ({
      id: logDockId(id),
      kind: "log" as const,
      label: `Logs: ${target.name}`,
    })),
  ].map((item) => {
    const count = (seen.get(item.label) ?? 0) + 1
    seen.set(item.label, count)
    return count === 1 ? item : { ...item, label: `${item.label} (${count})` }
  })
}

// "2 terminals, 1 log"
const dockedText = (items: readonly DockItem[]) =>
  (["terminal", "log"] as const)
    .map(
      (kind) =>
        [items.filter((item) => item.kind === kind).length, kind] as const,
    )
    .filter(([count]) => count > 0)
    .map(([count, kind]) => plural(count, kind))
    .join(", ")

// Key of the detail pane content. It includes the content number, so the content is recreated even
// when following links leads to the same resource.
const detailKeyOf = (target: ResourceRef, pane: number) =>
  `${pane}:${refKey(target)}`

// Details of a single resource. Shows the overview, events, logs, and YAML editing. For Pods, also
// shows the terminal, port forwarding, file transfer, and Pod deletion.
function DetailPane({
  api,
  desktop,
  connectionId,
  connectionName,
  contextName,
  server,
  active,
  entry,
  siblings,
  onStep,
  requestAway,
  createdNote,
  backTo,
  moved,
  kinds,
  kindList,
  changes,
  refusals,
  ownAccess,
  version,
  requestClose,
  readOnly,
  changeQueue,
  paneKey,
  terminals,
  nodeDrain,
  dockedLogs,
  onShowDocked,
  transfers,
  temporaryPods,
  lockOf,
  podNamespace,
  podNamespaces,
  debugImage,
  onDebugImageChange,
  debugImages,
  links,
  reconnects,
  brief,
  signInRequired,
  colorScheme,
  logOptions,
  onLogOptionsChange,
  sectionChoices,
  onSectionChoicesChange,
  ownedEvents,
  onOwnedEventsChange,
  memory,
  copy,
  recreations,
  created,
  onCreate,
  openElsewhere,
  os,
  onLossChange,
  onShowNamespace,
  onShowOnMap,
  onOpen,
  onBack,
  onShowTab,
  onLeft,
  onMissing,
  onClose,
  onChanged,
}: {
  api: ClusterApi
  desktop: DesktopApi
  connectionId: string
  // Name of the connection (connectionName of ClusterTab).
  connectionName: string
  // Name of the kubeconfig context. Written as the source of copied logs.
  contextName: string
  // URL of the API server. Written in copied references.
  server: string
  // Replace with the previous or next resource in the order at the time of opening.
  onStep: (
    by: 1 | -1,
    tab: DetailTab,
    focus: NonNullable<DetailEntry["focus"]>,
  ) => void
  // Put the function that receives requests to replace the content with another resource (opening a
  // pasted reference) here.
  requestAway: RefObject<Leave | null>
  // Whether this tab is selected.
  active: boolean
  entry: DetailEntry
  // Current order, when opened from the list or search results.
  siblings: Siblings | undefined
  // Object successfully created while this pane was shown, and its warnings.
  createdNote: DetailResult | null
  // Previous resource traversed within the pane. null if none.
  backTo: ResourceRef | null
  // Whether this resource was reached by moving within the pane. If so, move focus to the title.
  moved: boolean
  // Kinds in the cluster. Used to decide whether related resources can be opened.
  kinds: readonly ResourceKind[]
  kindList: DetailContext["kindList"]
  refusals: DetailContext["refusals"]
  // Remembered answers about your own permissions. The tab holds them.
  ownAccess: AccessMemory
  // Version of the API server. null if unknown.
  version: ServerVersion | null
  // Put the function that receives requests to close the pane (Escape, a press on the backdrop)
  // here.
  requestClose: RefObject<(() => void) | null>
  // Whether this resource cannot be changed from this tab (readonly, or outside the writable
  // scope).
  readOnly: boolean
  changeQueue: ChangeQueue
  // Key for looking up this pane's terminal.
  paneKey: string
  terminals: Terminals
  nodeDrain: NodeDrain
  // Number of times something was created or changed in this tab.
  changes: number
  // Logs moved to the bottom area.
  dockedLogs: DockedLogs
  // Select and open a bottom area item.
  onShowDocked: (id: string) => void
  // File transfers of the whole app.
  transfers: TransferStore
  temporaryPods: TemporaryPods
  // Reason objects in that namespace cannot be changed from this tab. null if they can.
  lockOf: (namespace: string) => string | null
  // Initial namespace and candidates for creating a Pod that inspects a Node.
  podNamespace: string
  podNamespaces: readonly string[]
  // Image typed on the Debug screen. The tab holds it.
  debugImage: string
  onDebugImageChange: (image: string) => void
  // Images for Debug registered in the settings.
  debugImages: readonly string[]
  // Links to external screens registered in the settings.
  links: readonly SavedLink[]
  // Number of times this connection was successfully reconnected or halted requests started working
  // again. When it advances, re-read whatever is in a failed state.
  reconnects: number
  // Shorten the failure reason if it is the one shown on the connection row.
  brief: (reason: string) => string
  // Whether requests on this connection are halted because the authentication command failed.
  signInRequired: boolean
  colorScheme: ColorScheme
  logOptions: LogViewOptions
  onLogOptionsChange: (options: LogViewOptions) => void
  // Expanded state of the overview sections. The tab holds it.
  sectionChoices: SectionChoices
  ownedEvents: boolean
  onOwnedEventsChange: (owned: boolean) => void
  // Per-resource records kept after the pane is closed (saved versions, change records).
  memory: ResourceMemory
  // Tabs that can be chosen as the destination of a copy.
  copy: CopyTabs
  // Number of times an object with the same name as this resource was created in this tab. Re-read
  // when it advances.
  recreations: number
  created: readonly CreatedEntry[]
  // Open this tab's add-resource pane.
  onCreate: (tool: Tool) => void
  // Open this resource in a tab of another cluster on the same tab (Overview and so on). disabled
  // is the reason it cannot be opened.
  openElsewhere: { disabled: string | null; open: (tab: DetailTab) => void }
  onSectionChoicesChange: (
    update: (choices: SectionChoices) => SectionChoices,
  ) => void
  // OS. It determines the terminal's copy and paste keys. null until it has been read.
  os: DesktopOs | null
  // Called when what would be lost by making the tab readonly or closing it (terminals, files being
  // transferred, edits) changes.
  onLossChange: (loss: TabLoss) => void
  // Search all kinds for the resources in that namespace (all resources if null). If label is
  // passed, only those that have it. The pane closes.
  onShowNamespace: (namespace: string | null, label?: Label) => void
  // Move to the map and show this resource. The pane closes.
  onShowOnMap: (shown: MapTarget) => void
  // Replace with a related resource.
  onOpen: (entry: DetailEntry) => void
  // Return to the previous resource. Close the pane if there is none.
  onBack: () => void
  // A tab was selected.
  onShowTab: (tab: DetailTab) => void
  // Leaving this resource. The tab shown last and the reading position.
  onLeft: (tab: DetailTab, place: ScrollPlace | null) => void
  // Returned from the history, but it no longer exists.
  onMissing: () => void
  onClose: () => void
  onChanged: () => void
}) {
  const { target, expected } = entry
  const secret = isSecretKind(target.kind)
  const [tab, setTab] = useState<DetailTab>(entry.tab ?? "overview")
  // Open work screen (the name of a value of useDetailWorks). The tab content is hidden rather than
  // removed (preserving the terminal and YAML edits).
  const [workId, setWorkId] = useState<string | null>(entry.work ?? null)
  // While showing the same resource, it was opened from another tab pointing at a tab (such as
  // YAML). The content is not recreated, so switch here.
  const [seenEntry, setSeenEntry] = useState(entry)
  if (seenEntry !== entry) {
    setSeenEntry(entry)
    if (entry.tab) setTab(entry.tab)
    if (entry.work && workId === null) setWorkId(entry.work)
  }
  // Subject whose permissions are shown on the work screen.
  const [permissionsOf, setPermissionsOf] = useState<RbacSubject | null>(null)
  const [routeTest, setRouteTest] = useState<RouteTestStart | null>(null)
  // Forbidden message from a log to look into. A new value every time it is opened.
  const [forbidden, setForbidden] = useState<{ text: string } | null>(null)
  // Tab shown on screen. Recurring reads also stop while it is hidden behind a work screen.
  const overviewShown = active && tab === "overview" && workId === null
  const yamlShown = active && tab === "yaml" && workId === null
  // The change last saved from YAML and the watch on its rollout. null if none.
  const [save, setSave] = useState<SaveWatch | null>(null)
  const watching = save?.watching === true && active
  // Whether Events is showing change records.
  const recordsIn = (object: unknown) =>
    active &&
    tab === "events" &&
    workId === null &&
    memory.recordingOf(uidOf(object)) !== null
  const isPod = isSameKind(target.kind, POD_KIND)
  const isNode = isSameKind(target.kind, NODE_KIND)
  // Whether Logs, which follows the child Pods together, is shown. Re-read to pick up Pods added
  // during a rollout.
  const podLogsShown = active && tab === "logs" && workId === null && !isPod
  // Table of the Pods placed on the Node.
  const nodePodsShown = active && tab === "pods" && workId === null
  // Refresh the object itself in the background only while the overview, YAML, the Logs of child
  // Pods, or Events with change records is shown. The Pod list only during overview, Pods, and
  // Logs.
  const detail = useResourceDetail(
    api,
    connectionId,
    target,
    (object) =>
      overviewShown ||
      yamlShown ||
      podLogsShown ||
      nodePodsShown ||
      recordsIn(object),
    watching,
    overviewShown || podLogsShown || nodePodsShown,
  )
  const gone = detail.goneAt !== null
  const recordShown = recordsIn(detail.object)
  // Do not keep reading section values for a resource that is gone or has been replaced by another
  // object.
  const lost = gone || detail.recreated
  const live = overviewShown && !lost
  const record = useChangeRecord({
    memory,
    object: detail.object,
    readAt: detail.readAt,
    secret,
    lost,
  })
  const progress = useSaveProgress({
    save,
    onChange: setSave,
    active,
    refresh: detail.refresh,
  })
  const clock = useNow(active)
  const refreshMode = useRefreshMode()
  const overview = useMemo(
    () =>
      detail.object === null ? null : overviewOf(detail.object, localTime),
    [detail.object],
  )

  // Log search. Kept when the Pod or container is reselected, and reset to empty when another
  // resource is opened.
  const [logSearch, setLogSearch] = useState(NO_LOG_SEARCH)
  // Select first the container that kubectl uses by default.
  const defaultContainer = useMemo(
    () => defaultContainerOf(detail.object),
    [detail.object],
  )
  const editor = useManifestEditor(
    api,
    connectionId,
    "update",
    detail.object,
    // Warnings are shown in the list below the text (editor.savedWarnings).
    (saved, _, before, at) => {
      detail.replace(saved)
      setSave(saveWatch(at, before, saved))
      reachability.clear()
      setLastAction(SAVE)
      onChanged()
    },
    {
      // Secret values are masked until Reveal is pressed. Decided by kind, not by content (so that
      // a re-read does not return to the masked state).
      maskSecrets: secret,
      described: yamlShown,
      reconnects,
      brief,
      refresh: detail.refresh,
      onRecorded: (at, before, saved) => versions.record(at, before, saved),
      onConfirmed: (at, before, saved) => {
        if (saved !== null) versions.record(at, before, saved)
        reachability.clear()
        onChanged()
      },
    },
  )
  const { change } = editor
  // Number of times Refresh was pressed.
  const [rechecks, setRechecks] = useState(0)
  const problems = useReferenceProblems(api, connectionId, {
    problems: editor.problems,
    manifest: editor.value,
    text: editor.text,
    namespace: target.namespace ?? "",
    // Do not check references that are merely written; check them after editing starts.
    active: yamlShown && editor.dirty,
    reconnects,
    reloads: changes + rechecks,
    refusals,
    brief,
  })
  const reachability = usePolicyPreview(
    api,
    connectionId,
    {
      mode: "update",
      manifest: typeof change === "string" ? null : change.after,
      original: editor.source,
      defaultNamespace: target.namespace ?? "",
    },
    {
      blocked:
        change === "unchanged"
          ? "Change the manifest first"
          : change === "invalid"
            ? "Fix the errors in the manifest first"
            : null,
      clock: previewClock,
      brief,
    },
  )
  const lock = use(LockReasonContext)
  const addFile = useAddFromFile(api, desktop, {
    editor,
    kind: dataKindOfKind(target.kind),
    creating: false,
    locked: readOnly ? lock : null,
  })
  const examples = useFieldExamples(api, connectionId, {
    kind: target.kind,
    namespace: target.namespace,
    text: editor.text,
    reconnects,
    brief,
  })
  const copyText = useClipboard(desktop)
  // Target written at the head of a copied diff.
  const resource = target.namespace
    ? `${refLabel(target)} in ${target.namespace}`
    : refLabel(target)
  const versions = useSavedVersions({
    memory,
    object: detail.object,
    readAt: detail.readAt,
    secret,
    lost,
    resource,
    cluster: connectionName,
    editor,
    refresh: detail.refresh,
    copy: copyText,
    localTime: SAVE_TIME,
  })
  const readOnlyDraft = useReadOnlyDraft({
    readOnly,
    secret,
    editor,
    resource,
    cluster: connectionName,
    copy: copyText,
  })
  const comparison = useManifestComparison(api, {
    connectionId,
    target,
    object: detail.object,
    refresh: detail.refresh,
    unsaved: editor.dirty,
  })
  // Terminal inside a Pod. The tab holds it.
  const terminal = terminals.inPane(paneKey)
  const terminalTargets = useMemo(
    () => (isPod ? podContainers(detail.object) : []),
    [isPod, detail.object],
  )
  const terminalChoice = useContainerChoice(
    terminalTargets.map((entry) => entry.name),
    defaultContainer,
    tab === "terminal",
  )
  const terminalContainer = terminalChoice.name
  // Links pressed in the terminal, and external links from values and menus. The cluster side
  // decides these values, so show each in full in a confirmation bar. The reason one could not be
  // opened is shown on the terminal's line in the terminal tab, and on the result line elsewhere.
  const [linkNotice, setLinkNotice] = useState("")
  const link = useOpenLink(desktop, (notice) => {
    if (tab === "terminal") return terminal.setNotice(notice)
    setLinkNotice(notice)
    if (notice) setLastAction("link")
  })
  // Some operations ask after a read, so always call the ask of the current render.
  const askLinkRef = useRef<(url: string) => void>(() => {})
  const askLink = useCallback((url: string) => askLinkRef.current(url), [])
  const terminalLive = isLive(terminal)
  // Once Debug connects, re-read the details and show the added container in the Container
  // selector. Re-read only once, at connection time (if it fails, the reason for a read the user
  // never pressed would appear).
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only once, when connected
  useEffect(() => {
    if (terminal.status === "open" && terminal.mode?.kind === "debug")
      detail.reload()
  }, [terminal.status, terminal.mode])
  // pod differs from the open Pod only when connecting to a copy.
  const openTerminal = (
    mode: TerminalMode,
    pod = target.name,
    container = terminalContainer,
  ) => {
    if (!target.namespace || !container) return
    void terminals.open(
      paneKey,
      { namespace: target.namespace, pod, container, mode },
      mode.kind === "temporary" ? temporaryPods.onTerminalEnd(mode.uid) : null,
    )
  }
  const terminalPod = temporaryPods.pods.find(
    ({ uid }) =>
      terminal.mode?.kind === "temporary" && terminal.mode.uid === uid,
  )
  // Pod that is deleted next when the terminal is closed.
  const deletes =
    terminalLive && terminalPod && endsPod(terminalPod.purpose, "user")
      ? `${TEMPORARY_NAMES[terminalPod.purpose].one} ${terminalPod.name}`
      : null
  const lockText = use(LockReasonContext)
  const terminalOrigin = isNode
    ? nodeOrigin(target.name)
    : podOrigin(target.namespace ?? "", target.name)
  const trialOrigin = deploymentOrigin(target.namespace ?? "", target.name)
  const terminalShown = active && tab === "terminal" && workId === null
  useShownOrigin(
    temporaryPods.setShown,
    active && workId === "trial"
      ? trialOrigin
      : (isPod || isNode) && terminalShown
        ? terminalOrigin
        : null,
  )
  // That the connected Pod has been deleted after the terminal was closed.
  const endNote = endNoteOf(terminal, temporaryPods)
  // Terminals opened on this resource and moved to the bottom area.
  const dockedHere = terminals.docked.filter(
    (docked) => isLive(docked) && isSameRef(docked.origin, target),
  )
  const dockedTerminalNote = dockedHere.length > 0 && (
    <DockedNote
      text={
        dockedHere.length === 1
          ? "A terminal of this resource is in the bottom panel."
          : `${dockedHere.length} terminals of this resource are in the bottom panel.`
      }
      showLabel={dockedHere.length > 1 ? "Show the latest" : undefined}
      onShow={() =>
        onShowDocked(terminalDockId(dockedHere[dockedHere.length - 1].id))
      }
    />
  )
  // Pods (namespace/name) with a connected terminal, including those in the bottom area.
  const livePods = terminals.live.map(
    ({ namespace, pod }) => `${namespace}/${pod}`,
  )

  // Port forwarding. Closing the pane does not stop it (only the stop action or closing the cluster
  // tab does). The list is read only for kinds that can be targets, and while Run locally is open.
  const forwardable = canForward(target.kind)
  const portForwards = usePortForwards(
    api,
    desktop,
    forwardable || workId === "runLocally",
  )
  const forwardTarget = forwardTargetOf(target.kind, target.name)
  const savedForwards = useSavedForwards(portForwards, {
    connectionId,
    namespace: target.namespace ?? "",
    target: forwardTarget,
  })
  const { hostOf } = use(ForwardPlacesContext)
  const ports = useMemo(
    () => ({
      declared: forwardPortsOf(target.kind, detail.object),
      skipped: skippedPortsOf(target.kind, detail.object),
      blocked: forwardBlock(target.kind, detail.object),
    }),
    [target.kind, detail.object],
  )
  // File transfer. When the pane closes, it is canceled or continues in the background.
  const transfer = useFileTransfer(transfers, {
    id: connectionId,
    name: connectionName,
  })
  const browser = useFolderBrowser(api, connectionId, {
    namespace: target.namespace ?? "",
    name: target.name,
  })
  // Writing logs to a file. Canceled when the pane closes.
  const logSave = useLogSave(api, desktop, connectionId)
  // Connection written in summaries and investigation notes.
  const source = useMemo(
    () => ({ cluster: connectionName, context: contextName, server }),
    [connectionName, contextName, server],
  )
  const evidence = useEvidence(
    desktop,
    {
      api,
      connectionId,
      target,
      object: detail.object,
      source,
      localTime: localTimeWithOffset,
    },
    () => setLastAction(EVIDENCE),
  )
  const transferring =
    transfer.status === "running" || logSave.status === "running"
  const savingEvidence = evidence.status === "running"
  // Ask whether it is fine to leave this resource, or just proceed. The values leave uses (input on
  // work screens) are determined after the hooks that receive the leave operation, so pass the
  // latest function through a ref. It is called only on a press, so it is not read during
  // rendering.
  const leaveRef = useRef<Leave>((_, go) => go())
  const leave = useCallback<Leave>((to, go) => leaveRef.current(to, go), [])
  // Replace with a related resource. null when the target's kind is not found in the cluster, since
  // it cannot be opened.
  const openRelated: OpenRelated = (related, firstTab) => {
    const next = resourceRefOf(kinds, related)
    if (!next) return null
    return () =>
      leave("away", () =>
        onOpen({
          target: next,
          tab: firstTab,
          expected: related.uid
            ? {
                uid: related.uid,
                from: related.listed
                  ? `the events of ${refLabel(target)}`
                  : refLabel(target),
                listed: related.listed,
              }
            : undefined,
        }),
      )
  }
  // Reading only the Pod list leaves the object itself stale, and new-version Pods cannot be told
  // apart from old-version ones. Read the object first. Do not touch text being edited (the same as
  // a background refresh).
  const reloadWithPods = () =>
    void detail
      .refresh()
      .catch(() => {})
      .then(detail.reloadPods)
  const tabs = detailTabsOf(target.kind, detail.object)
  // If the tab chosen by row keys or previous/next stepping does not exist after reading finishes
  // (or fails), switch to Overview.
  if (!detail.loading && !tabs.includes(tab)) setTab("overview")
  const focusTab = useRef(false)
  const sectionState = useSectionState(sectionChoices, onSectionChoicesChange)
  // When moving away from a work screen, ask only about that screen's input.
  const openTab = (next: DetailTab) =>
    leave("work", () => {
      // Moving with a button in the content removes the pressed button. Move focus to the selected
      // tab.
      focusTab.current = next !== tab
      showTab(next)
    })
  // Whether a change has ever been asked about. When it changes to another resource, this whole
  // pane is recreated.
  const [asked, setAsked] = useState(false)
  // The opening element becomes the focus target on return from a work screen, so go through
  // openWork.
  const openPermissions: OpenPermissions = (subject) =>
    subject.kind === "ServiceAccount"
      ? openRelated({ group: "", ...subject }, "permissions")
      : () => openWork("permissions", () => setPermissionsOf(subject))
  const context: DetailContext = {
    api,
    connectionId,
    target,
    kinds,
    kindList,
    object: detail.object,
    readAt: detail.readAt,
    draft: {
      value: editor.value,
      source: editor.source,
      errors: editor.errors,
      busy: editor.busy !== null,
      edit: editor.edit,
      review: () => {
        openTab("yaml")
        // A screen left open hides the editor, so the reason for a rejection is hidden too. Close
        // it first.
        addFile.view?.onClose()
        versions.close()
        comparison.view?.onClose()
        examples.view?.onClose()
        editor.merge?.onClose()
        void editor.check()
      },
    },
    podTable: detail.podTable,
    podsError: detail.podsError,
    events: detail.events,
    live,
    lost,
    watching,
    yamlLive: yamlShown && !gone,
    tab,
    visible: active && workId === null,
    open: workId,
    asked,
    active,
    reconnects,
    refusals,
    readOnly,
    isOpen: sectionState.isOpen,
    openRelated,
    permissionsOf,
    openPermissions,
    routeTest,
    openRouteTest: (start) => openWork("routeTest", () => setRouteTest(start)),
    openTab,
    showOnMap: () =>
      leave("close", () =>
        onShowOnMap({
          group: target.kind.group,
          kind: target.kind.kind,
          uid: uidOf(detail.object),
          namespace: target.namespace ?? "",
          name: target.name,
        }),
      ),
    brief,
    openTool: onCreate,
    created,
  }
  // Section values. Usage and Lease are refreshed only while the overview sections are shown.
  const sections = useDetailSections(context)
  // While the sections are being refreshed by a press of Refresh.
  const sectionReads = usePressedReads()
  // ID of the log moved to the bottom area. Once stopped there, follow it here again.
  const [movedLog, setMovedLog] = useState<number | null>(null)
  const logsAway = dockedLogs.list.some(({ id }) => id === movedLog)
  // Pressing Follow here too removes the notice together with the pressed button. Move focus to the
  // log that appears instead.
  const resumed = useRef(false)
  useEffect(() => {
    if (logsAway || !resumed.current) return
    resumed.current = false
    title.current
      ?.closest('[role="dialog"]')
      ?.querySelector<HTMLElement>('[role="log"]')
      ?.focus({ preventScroll: true })
  }, [logsAway])
  const logs = useDetailLogs(context, {
    away: logsAway,
    sections,
    defaultContainer,
    podsTruncated: detail.podsTruncated,
    reloadPods: reloadWithPods,
    readsWorkloads: active && (workId === null || workId === "logWorkloads"),
    showEvents: logOptions.events,
    showOwnChanges: logOptions.ownChanges !== false,
  })
  // On reconnect, restart log follows that ended in failure and re-read details that could not be
  // read. Compare against the count at the time of opening, and do nothing when opening.
  const seenReconnects = useRef(reconnects)
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only when the reconnect count advances
  useEffect(() => {
    if (seenReconnects.current === reconnects) return
    seenReconnects.current = reconnects
    logs.retry()
    if (detail.error || detail.readFailed) detail.reload()
    else {
      if (!isPod) reloadWithPods()
      // Events are not refreshed automatically, so read only the events that failed to load here.
      if (detail.eventsError) detail.reloadEvents()
    }
  }, [reconnects])
  const seenRecreations = useRef(recreations)
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only when an object of the same name was created
  useEffect(() => {
    if (seenRecreations.current === recreations) return
    seenRecreations.current = recreations
    detail.showNew()
  }, [recreations])
  // If the container restarts while being followed, re-read whether there is a previous run, so
  // that Previous run can be pressed.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-read only when a restart notice arrives
  useEffect(() => {
    if (logs.restarts === 0) return
    if (isPod) detail.reload()
    else reloadWithPods()
  }, [logs.restarts])
  // Operation or save started last. There is only one result line, so this selects it (paneResult).
  const [lastAction, setLastAction] = useState("")
  // Re-read after changing this resource. Re-reading discards text being edited, so while editing,
  // read only the child Pods.
  const changed = () => {
    if (editor.dirty || editor.saving) detail.reloadPods()
    else detail.reload()
    onChanged()
  }
  const ownChanges = use(OwnChangesContext)
  const works = useDetailWorks({
    ...context,
    connectionName,
    copy,
    hidden: editor.hidden,
    unsaved: editor.dirty,
    closeWork: () => setWorkId(null),
    openWork: (id, prepare) => openWork(id, prepare),
    managedBy: sections.managedBy,
    onSent: setLastAction,
    onChanged: changed,
    onRead: detail.show,
    logs,
    source,
    localTime: localTimeWithOffset,
    copyText,
    evidence,
    forbidden,
    storage: sections.storage,
    portForwards,
    workload: sections.workload?.pods ?? null,
    podsError: brief(detail.podsError),
    reloadPods: detail.reloadPods,
    reloadOwners: () => sections.workload?.refreshRevisions(),
    nodeDrain,
    usedBy: sections.usedBy,
    changeQueue,
    debug: {
      connectionName,
      container: terminalContainer,
      image: debugImage,
      onImageChange: onDebugImageChange,
      images: debugImages,
      temporaryPods,
      onConnect: (pod, container, mode) => {
        // The Debug button to return to is removed on connecting. The terminal line (PodTerminal)
        // decides the focus.
        workOpener.current = null
        openTerminal(mode, pod, container)
      },
    },
    trial: { connectionName, temporaryPods },
  })
  const nodeShell = useNodeShell(context, {
    shown: isNode && terminalShown,
    connectionName,
    image: debugImage,
    onImageChange: onDebugImageChange,
    images: debugImages,
    namespace: podNamespace,
    namespaces: podNamespaces,
    version,
    lockOf,
    temporaryPods,
    ownAccess,
    onConnect: ({ namespace, name, container, uid }) =>
      void terminals.open(
        paneKey,
        {
          namespace,
          pod: name,
          container,
          mode: { kind: "temporary", uid },
        },
        temporaryPods.onTerminalEnd(uid),
      ),
  })
  const forecasts = useManifestForecasts({
    ...context,
    change,
    reachability: reachability.items,
  })
  // If a save is rejected by a webhook, or the result is unknown because a webhook did not respond,
  // make that webhook configuration openable.
  const webhookLinks = useBlockingWebhooks(
    api,
    connectionId,
    kinds,
    editor.failure?.reason ?? editor.unconfirmed?.reason ?? "",
  ).map((ref) => ({
    label: `Open ${refLabel(ref)}`,
    onSelect: () =>
      openRelated({
        group: ref.kind.group,
        kind: ref.kind.kind,
        namespace: null,
        name: ref.name,
      })?.(),
  }))
  const work =
    workId === null
      ? null
      : ((works as Record<string, DetailWorkFrame | null>)[workId] ?? null)
  const draft = work?.dirty ?? false
  const stops = work?.stops ?? null
  // The result of a sent change remains after closing.
  const workFrames = (
    Object.entries(works) as [string, DetailWorkFrame | null][]
  ).flatMap(([id, frame]) => (frame ? [{ ...frame, id }] : []))
  // Close a work screen that no longer applies after a re-read.
  const workGone = workId !== null && work === null
  useEffect(() => {
    if (workGone) setWorkId(null)
  }, [workGone])
  // Element that had focus when the work screen was opened (Actions, or a section button). On
  // return, move there. If there is none, move to the title.
  const title = useRef<HTMLHeadingElement>(null)
  // When a work screen is opened from the list, returning moves to the title.
  const workOpener = useRef<Element | null>(entry.work ? document.body : null)
  useLayoutEffect(() => {
    if (workId !== null) return
    const opener = workOpener.current
    if (opener === null) return
    workOpener.current = null
    if (opener instanceof HTMLElement) opener.focus()
    if (document.activeElement !== opener || opener === document.body)
      title.current?.focus()
  }, [workId])
  // On return, show the position that was being read when leaving.
  const { place } = entry
  // biome-ignore lint/correctness/useExhaustiveDependencies: adjust only once, at first render
  useEffect(() => {
    const pane = title.current?.closest('[role="dialog"]')
    if (place && pane) return restorePlace(pane, place)
  }, [])
  // When leaving, pass the reading position. The cleanup runs before it is removed from the screen.
  const left = useRef(() => {})
  useLayoutEffect(() => {
    left.current = () =>
      onLeft(tab, placeIn(title.current?.closest('[role="dialog"]')))
  })
  useLayoutEffect(() => () => left.current(), [])
  // If the resource returned to no longer exists, close instead of leaving a pane that only gives
  // the reason it cannot be read.
  const missing = detail.missing && entry.returned === true
  // biome-ignore lint/correctness/useExhaustiveDependencies: call only once, when found to be missing
  useEffect(() => {
    if (missing) onMissing()
  }, [missing])
  // prepare sets the values the screen uses, after it has been decided that leaving is fine.
  const openWork = (id: string, prepare?: () => void) => {
    if (id === workId) return
    leave("work", () => {
      workOpener.current ??= document.activeElement
      setWorkId(id)
      prepare?.()
    })
  }

  // Opened on a request from a log in the bottom area to look into a Forbidden message.
  // biome-ignore lint/correctness/useExhaustiveDependencies: open only once, when requested
  useEffect(() => {
    const message = entry.forbidden
    if (!message) return
    if (workId === "forbidden") setForbidden(message)
    else openWork("forbidden", () => setForbidden(message))
  }, [entry])

  // Report what would be lost to the tab, for the question about making the tab readonly and the
  // question about closing the tab or window. When the pane is removed, report that there is
  // nothing to lose.
  const unconfirmed = unconfirmedNote(editor.unconfirmed)
  const loss = lossOf({
    dirty: editor.dirty,
    saving: editor.saving,
  })
  const { saving } = loss
  const unsavedChanges = loss.unsavedChanges || draft
  const savingLogs = logSave.status === "running"
  // Pass to the tab within the render in which it changed (layout effect), so that a close right
  // after rendering does not judge with old values.
  useLayoutEffect(() => {
    onLossChange({
      ...NO_LOSS,
      // The tab counts terminals and transfers, including those in the bottom area and in the
      // background.
      transfers: { upload: 0, download: savingLogs ? 1 : 0 },
      evidence: savingEvidence,
      unsavedChanges,
      saving,
      unconfirmed: unconfirmed !== null,
      command: stops !== null,
    })
  }, [
    onLossChange,
    savingLogs,
    savingEvidence,
    unsavedChanges,
    saving,
    unconfirmed,
    stops,
  ])
  useLayoutEffect(() => () => onLossChange(NO_LOSS), [onLossChange])

  const kept = {
    dirty: editor.dirty,
    saving: editor.saving,
    draft,
    terminalLive,
    deletes,
    transferring,
    evidence: savingEvidence,
  }
  // Header actions. Once a Pod is deleted, return to the previous resource (or close the pane if
  // there is none) and refresh the screen on display (list, all-kinds search results, map). What
  // would be lost has been stated in advance in the Delete and Kill questions, so do not ask
  // whether it is fine to leave (leave). If work the question did not name was started after
  // confirming, usePodActions keeps the pane open instead.
  const offered = useDetailActions({
    ...context,
    connectionName,
    readError: detail.error,
    // Also add the note that the status is stale (the target of the deletion is checked by uid, so
    // nothing else is deleted).
    lossNote: `${paneLossNote(kept, backTo)}${readAgoNote(detail.readAt, clock.now)}`,
    managedBy: sections.managedBy,
    autoscalers: sections.applied?.autoscalers ?? null,
    links,
    contextName,
    askLink,
    storage: sections.storage,
    measures: sections.measures,
    usedBy: sections.usedBy,
    editing: editor.dirty || editor.saving,
    losesWork: workId !== null || Object.values(kept).some(Boolean),
    changeQueue,
    nodeDrain,
    busy: workFrames.some(({ pending }) => pending),
    onChanged: changed,
    onRead: detail.show,
    leave,
    openWork,
    workId,
    evidence,
    showNamespace: onShowNamespace,
    openElsewhere: {
      disabled: openElsewhere.disabled,
      select: () => openElsewhere.open(tab),
    },
    onDeleted: () => {
      onBack()
      onChanged()
    },
  })
  // Operations you lack permission for are disabled with the reason shown. Asking about the
  // operations in Actions one by one would add requests, so do it only when it is determined by the
  // rules. The button that rolls back to a previous revision is on a work screen, and it needs the
  // same permission as Restart in the header. The Drain screen can be opened directly from a list
  // row, so read this even if the header actions have not been seen.
  const access =
    active && workId === "drain" ? { ...context, visible: true } : context
  const allowed = useDetailAccess(access, {
    memory: ownAccess,
    version,
    needs: [
      ...offered.flatMap(({ primary, section, needs }) =>
        needs && (primary || section) ? [needs] : [],
      ),
      ...(workId === "drain" ? DRAIN_NEEDS : []),
      // What the restart work screen needs for each consumer kind.
      ...(sections.usedBy?.restartable ?? []).map(({ kind }) =>
        restartNeed(kind),
      ),
    ],
  })
  const actions = withAccess(offered, allowed.denied)
  // The Debug screen has two paths. Disable the button that opens it only when permission is
  // missing for both.
  const debugDenied = {
    container: allowed.denied(...podNeeds("debug")),
    copy: allowed.denied(...podNeeds("debugCopy")),
    remove: allowed.denied({ verb: "delete" }),
  }
  const losses = {
    ...kept,
    stops: [stops, logs.stops].filter(Boolean).join(" ") || null,
    unconfirmed,
    pending:
      [...actions, ...workFrames].find(({ pending }) => pending)?.pending ??
      null,
  }

  // What is being asked. Those with to ask whether it is fine to leave this resource or work screen
  // (unsaved edits, open terminal, files being transferred), and call go once confirmed. link asks
  // whether an external URL (terminal output, values, Links in Actions and Open in Argo CD) may be
  // opened. Questions about operations that change the cluster are held by the operation side (the
  // question of actions).
  const [confirming, setConfirming] = useState<
    { to: LeaveTo; go: () => void } | "link" | null
  >(null)
  const asking = actions.find(({ question }) => question)
  // There is only one bar, so cancel the operation's question when asking something else.
  const ask = (next: typeof confirming) => {
    asking?.question?.onCancel()
    // Also cancel whatever is still being read before asking, so that a question does not appear
    // later and replace the current one.
    for (const { withdraw } of actions) withdraw?.()
    setConfirming(next)
  }
  askLinkRef.current = (url: string) => {
    if (link.request(url)) ask("link")
  }
  const createdText = createdNote?.text
  useEffect(() => {
    if (createdText) setLastAction("created")
  }, [createdText])
  const selectAction = (action: DetailAction) => {
    ask(null)
    setLastAction(action.id)
    if (action.changes) setAsked(true)
    action.select()
  }
  // Operation button placed inside a section. null if none.
  const sectionActions = (section: DetailAction["section"]) => {
    const own = actions.filter((action) => action.section === section)
    return own.length === 0
      ? null
      : own.map((action) => (
          <ActionButton
            key={action.id}
            action={action}
            readOnly={readOnly}
            onSelect={selectAction}
          />
        ))
  }
  // Line after saving. While there is no progress, attach the reason and links to the logs and
  // events (the overview section shows the full reason).
  const waiting = progress.line && progress.line.tone !== "done"
  const rollout = sections.workload?.rollout
  const stuck = waiting
    ? stuckReason(
        sections.workload?.trouble?.trouble ?? null,
        rollout?.pending === false && rollout.note === "",
      )
    : ""
  // After showing a recreated object, do not show the result of saving to the previous one.
  const savedHere = save?.uid === uidOf(detail.object)
  const saveResult: DetailResult | null = save && {
    tone: progress.line?.tone ?? (save.watching ? "progress" : "done"),
    text: [`Saved at ${SAVE_TIME.short(save.at)}`, progress.line?.text]
      .filter(Boolean)
      .join(". "),
    detail:
      [stuck, progress.line?.detail].filter(Boolean).join("\n") || undefined,
    actions: [
      ...(waiting && (stuck || progress.line?.tone === "failed")
        ? [
            { label: "Open logs", onSelect: () => openTab("logs") },
            { label: "Open events", onSelect: () => openTab("events") },
          ]
        : []),
      ...(versions.openPrevious
        ? [
            {
              label: "Edit previous version",
              disabled: versions.openPrevious.disabled,
              onSelect: () =>
                leave("work", () => {
                  versions.openPrevious?.select()
                  showTab("yaml")
                }),
            },
          ]
        : []),
    ],
    // It becomes a note only when watching stopped because nothing changed.
    onCheckAgain: save.line?.tone === "note" ? progress.retry : undefined,
    onDismiss: () => setSave(null),
  }
  const reload = {
    label: "Reload and keep my edits",
    onSelect: () =>
      leave("work", () => {
        showTab("yaml")
        void editor.openMerge()
      }),
  }
  const result = paneResult(
    [
      ...actions,
      ...workFrames,
      { id: SAVE, result: savedHere ? saveResult : null },
      { id: "created", result: createdNote },
      {
        id: "link",
        result: linkNotice
          ? {
              tone: "failed" as const,
              text: linkNotice,
              onDismiss: () => setLinkNotice(""),
            }
          : null,
      },
    ],
    lastAction,
    {
      lost: lostResult({
        kind: target.kind,
        goneAt: detail.goneAt,
        recreated: detail.recreated,
        editingOld: editor.recreated,
        readAt: detail.readAt,
        now: clock.now,
        recreate: {
          disabled: editor.hidden ? "Reveal the values in YAML first" : null,
          onSelect: () =>
            onCreate({
              kind: "create",
              resource: target.kind,
              start: startRecreation(detail.object, editor.dirty),
            }),
        },
        onShowNew: detail.showNew,
      }),
      confirm: confirmResult(editor.unconfirmed, {
        checking: editor.busy === "confirming",
        now: clock.now,
        reload: editor.outdated || editor.onlyStatus ? reload : undefined,
        causes: webhookLinks,
      }),
      // Do not show the button twice while the merge screen is open or while the reason for a
      // conflict rejection has the same button.
      drift:
        editor.outdated &&
        !editor.merge &&
        !(tab === "yaml" && editor.failure?.conflict)
          ? driftResult(writersSince(editor.source, detail.object), reload)
          : null,
      status: editor.onlyStatus && !editor.merge ? STATUS_DRIFT : null,
    },
  )
  // On switching to readonly, withdraw the question about an operation that changes the cluster.
  const withdrawn = readOnly && asking?.changes === true
  const cancelAsking = asking?.question?.onCancel
  // biome-ignore lint/correctness/useExhaustiveDependencies: run only once, when the conditions for withdrawing are met
  useEffect(() => {
    if (withdrawn) cancelAsking?.()
  }, [withdrawn])
  // On switching to readonly, also withdraw the question about whether to send. Upload cannot be
  // started in that tab, so do not leave a question whose confirm button can be pressed (on
  // readonly, Rust also stops Upload on that connection).
  const withdrawUpload = transfer.status === "confirming" && readOnly
  const cancelTransfer = transfer.cancel
  useEffect(() => {
    if (withdrawUpload) cancelTransfer()
  }, [withdrawUpload, cancelTransfer])
  // Question before leaving. When returning from a work screen to this resource, the terminal and
  // YAML edits remain, so ask only about that screen's input.
  const leaveQuestion = (to: LeaveTo) =>
    to === "work"
      ? stops !== null
        ? {
            question: `${stops} Leave this screen?`,
            cancel: "Keep open",
            confirm: "Leave",
          }
        : closeConfirmation({
            dirty: false,
            saving: false,
            draft,
            terminalLive: false,
            transferring: false,
          })
      : closeConfirmation(losses, to)
  // If there is no longer anything to lose by leaving while asking (the terminal ended, the files
  // finished transferring, and so on), withdraw the question.
  const leaving =
    typeof confirming === "object" && confirming
      ? leaveQuestion(confirming.to)
      : null
  // Continue the transfer in the background. If there is anything else to lose, ask again about the
  // rest only; otherwise leave directly.
  const { toBackground } = transfer
  const keepRunning = (() => {
    if (!toBackground || typeof confirming !== "object" || !confirming)
      return undefined
    const { to, go } = confirming
    if (to === "work") return undefined
    return {
      label: "Keep running in background",
      onSelect: () => {
        toBackground()
        if (closeConfirmation({ ...losses, transferring: savingLogs }, to))
          return
        setConfirming(null)
        go()
      },
    }
  })()
  const settled =
    typeof confirming === "object" && confirming !== null && leaving === null
  useEffect(() => {
    if (settled) setConfirming(null)
  }, [settled])
  // Every leave operation goes through here (×, Escape while nothing is being asked, a press on the
  // backdrop, Show resources, links, Pod rows, Back in the header, Back on a work screen). to
  // determines the question text and the scope of what is asked.
  const close = () => leave("close", onClose)
  useLayoutEffect(() => {
    leaveRef.current = (to, go) => {
      const next = () => {
        if (to === "work") {
          work?.discard()
          setWorkId(null)
          setPermissionsOf(null)
        }
        go()
      }
      if (leaveQuestion(to)) ask({ to, go: next })
      else next()
    }
    requestClose.current = close
    requestAway.current = leave
  })
  const showTab = (next: DetailTab) => {
    setTab(next)
    onShowTab(next)
    // Re-read the child Pods every time logs are opened. They may have been replaced while it was
    // closed.
    if (next === "logs") {
      if (isPod) detail.reloadPods()
      else reloadWithPods()
    }
    // The revision list is not re-read at intervals, so read it together with the object and Pods
    // every time it is opened. A failure on the object is shown by the next Refresh.
    if (next === "revisions" && next !== tab) {
      detail.refresh({ pods: true }).catch(() => {})
      sections.workload?.refreshRevisions()
    }
  }
  // Notices shown at the top of the overview.
  const notices: OverviewNotice[] = []
  // It was not necessarily recreated, so write only that it differs.
  if (
    expected &&
    detail.object !== null &&
    // A static Pod opened from an event is also compared with the uid the event has.
    uidOf(detail.object) !== expected.uid &&
    eventUidOf(detail.object) !== expected.uid
  )
    notices.push({
      text: expected.pasted
        ? `This ${target.kind.kind} has a different UID from the one in the pasted reference. It is a different object with the same name.`
        : `This ${target.kind.kind} has a different UID from ${
            expected.listed
              ? `the one listed in ${expected.from}.`
              : `the owner reference in ${expected.from}. It may not be the actual owner.`
          }`,
    })
  if (
    expected?.pasted &&
    detail.object !== null &&
    (uidOf(detail.object) === expected.uid ||
      eventUidOf(detail.object) === expected.uid)
  )
    notices.push({
      text: `This is the same ${target.kind.kind} as in the pasted reference (UIDs match).`,
    })
  // While requests are halted by an authentication failure, make a Refresh failure the same short
  // text as a background refresh failure (the full text is on the connection row).
  const blocked = detail.object !== null && brief(detail.error) !== detail.error
  const refreshError = blocked ? detail.error : detail.refreshError
  // Elapsed times advance even while re-reading keeps failing, so add when the content was read.
  const staleText = (readAt: number) =>
    [
      `Showing what was read at ${localTime(new Date(readAt).toISOString())}.`,
      ...(refreshError ? [`Could not refresh: ${brief(refreshError)}`] : []),
    ].join(" ")
  if (detail.readFailed && detail.readAt !== null)
    notices.push({ failed: true, text: staleText(detail.readAt) })
  // Report the same thing on the other tabs that show read content. The read time differs per tab.
  const tabReadAt =
    tab === "events"
      ? (sections.events?.readAt ?? detail.eventsReadAt)
      : tab === "yaml" || tab === "pods"
        ? detail.readAt
        : null
  const trouble = useMemo(
    () =>
      isPod
        ? podTrouble(detail.object, detail.events, detail.eventsError)
        : null,
    [isPod, detail.object, detail.events, detail.eventsError],
  )
  const lastLines = useLastLines(api, connectionId, {
    namespace: target.namespace ?? "",
    name: target.name,
    uid: uidOf(detail.object),
  })
  const hasPods = useMemo(
    () => podQueryOf(detail.object) !== null,
    [detail.object],
  )
  // When the content was read. While refreshing automatically, do not show it if it is being
  // updated on schedule (the Refresh description tells that).
  const autoWait =
    (overviewShown ||
      yamlShown ||
      podLogsShown ||
      nodePodsShown ||
      recordShown) &&
    !gone &&
    !secret &&
    !detail.recreated
      ? refreshWait(refreshMode, AUTO_REFRESH_MS)
      : Number.POSITIVE_INFINITY
  const current =
    Number.isFinite(autoWait) &&
    staleAge(detail.readAt, clock.now, autoWait, {
      since: clock.since,
      failed: detail.readFailed,
    }) === undefined
  // What is being asked in the bar. key is a marker for recreating the bar when it changes to
  // another question.
  const confirmation =
    confirming === "link"
      ? link.question && { key: "link", ...link.question }
      : leaving
        ? {
            // Sending it to the background removes the pressed button. Recreate the bar and move
            // focus to the cancel button.
            key: keepRunning ? "leave-transfer" : "leave",
            ...leaving,
            aside: keepRunning,
          }
        : asking?.question
          ? { key: asking.id, ...asking.question }
          : null

  const terminalPanel: TerminalPanelView = {
    ...terminalPanelOf(terminal, colorScheme, os),
    onDock: () => {
      const id = terminals.toDock(paneKey, target)
      if (id !== null) onShowDocked(terminalDockId(id))
    },
    onLink: askLink,
  }

  return (
    <>
      <PaneHeader
        title={target.name}
        titleRef={title}
        back={
          backTo
            ? {
                label: `Back to ${refLabel(backTo)}`,
                onSelect: () => leave("away", onBack),
              }
            : undefined
        }
        focusTitle={moved || entry.focus === "title"}
        besideTitle={
          <CopyButton
            label="Copy name"
            text={target.name}
            onCopy={copyText}
            more={[
              ...(target.namespace
                ? [
                    {
                      label: "Copy namespace/name",
                      text: () => `${target.namespace}/${target.name}`,
                    },
                  ]
                : []),
              {
                label: "Copy reference",
                text: () =>
                  formatReference({
                    ...target,
                    server,
                    uid: uidOf(detail.object) || null,
                  }),
              },
            ]}
          />
        }
        // A place reached by following a link has no sequence.
        beforeActions={
          siblings &&
          backTo === null && (
            <SiblingNav
              at={siblings.at}
              count={siblings.refs.length}
              missing={siblings.missing}
              focus={entry.focus === "title" ? undefined : entry.focus}
              active={active}
              onStep={(by, from) =>
                leave("away", () =>
                  onStep(
                    by,
                    tab,
                    from === "key" ? "title" : by < 0 ? "previous" : "next",
                  ),
                )
              }
            />
          )
        }
        description={
          target.namespace
            ? `${target.kind.kind} in ${target.namespace}`
            : target.kind.kind
        }
        asOf={
          detail.readAt === null || current
            ? undefined
            : asOfNote(dayTime(detail.readAt, clock.now))
        }
        confirmation={confirmation}
        confirmationKey={confirmation?.key}
        result={result}
        onClose={close}
        onConfirm={() => {
          if (confirming === null) asking?.question?.onConfirm()
          else if (confirming === "link") void link.open()
          else confirming.go()
          setConfirming(null)
        }}
        onCancel={() => {
          if (confirming === null) asking?.question?.onCancel()
          setConfirming(null)
        }}
      >
        <DetailActions
          actions={actions}
          readOnly={readOnly}
          onSelect={selectAction}
        />
      </PaneHeader>
      {work && workId !== null && (
        <WorkScreen
          // When it changes to another work screen, move focus to the title again.
          key={workId}
          title={work.title}
          backLabel={`Back to ${target.kind.kind} ${target.name}`}
          onBack={() => leave("work", () => {})}
        >
          <DetailWork
            id={workId}
            works={works}
            busy={actions.some(({ pending }) => pending) ? SENDING : null}
            colorScheme={colorScheme}
            debugDenied={debugDenied}
            forwardDenied={allowed.denied(...forwardNeeds(SERVICE_KIND))}
            trial={{
              forecasts,
              denied: allowed.denied(...TRIAL_NEEDS),
              lines: (
                <TemporaryPodLines
                  pods={temporaryPods.pods.filter(
                    ({ origin }) => origin === trialOrigin,
                  )}
                  connection={connectionName}
                  live={[]}
                  lockOf={lockOf}
                  onKeep={temporaryPods.keep}
                  onRemove={(pod) => void temporaryPods.remove(pod)}
                />
              ),
              logOptions: {
                options: logOptions,
                onOptionsChange: onLogOptionsChange,
              },
            }}
            rollbackDenied={allowed.deniedOn("Read again", ROLL_BACK_NEED)}
            drainDenied={allowed.deniedOn("Check again", ...DRAIN_NEEDS)}
            onAskAccess={allowed.refresh}
            restartDenied={allowed.denied}
            onCopy={copyText}
          />
        </WorkScreen>
      )}
      <div className="flex min-h-0 flex-1 flex-col" hidden={work !== null}>
        <SectionStateContext value={sectionState}>
          <ResourceDetail
            onCopy={copyText}
            errorNote={
              siblings &&
              detail.object === null &&
              // Message of an API server 404. A 404 for a missing kind carries no name.
              detail.error.includes(`"${target.name}" not found`)
                ? `This ${target.kind.kind} is no longer in the cluster. It was in the list when you opened it.`
                : ""
            }
            tab={tab}
            focusTab={focusTab}
            tabs={tabs}
            // When pressed, continue after the object too, until the sections have been read.
            loading={detail.loading || sectionReads.pending}
            error={blocked ? "" : detail.error}
            staleNote={
              detail.readFailed && tabReadAt !== null
                ? staleText(tabReadAt)
                : ""
            }
            lastRead={readClock(detail.readAt)}
            overview={overview}
            notices={notices}
            openRelated={openRelated}
            openPermissions={openPermissions}
            trouble={trouble}
            lastLines={lastLines}
            onOpenLogs={(name, previousRun) => {
              logs.openContainer(name, previousRun)
              // If the previous search and filter remain, the line the user came to read is hidden.
              setLogSearch(NO_LOG_SEARCH)
              openTab("logs")
            }}
            onOpenPodLogs={(pod, container, previousRun) => {
              logs.openPod(pod, container, previousRun)
              setLogSearch(NO_LOG_SEARCH)
              openTab("logs")
            }}
            onOpenEvents={() => openTab("events")}
            // While connected, do not change the Container selection (a name different from the one
            // connected to would appear on the status line).
            onAttach={(name) => {
              if (!terminalLive) terminalChoice.choose(name)
              openTab("terminal")
            }}
            onFindLabel={(label) =>
              leave("close", () => onShowNamespace(target.namespace, label))
            }
            onOpenUrl={askLink}
            pods={
              hasPods
                ? {
                    table: detail.podTable,
                    error: brief(detail.podsError),
                    onRetry: detail.reloadPods,
                    onOpen: (row) =>
                      openRelated({
                        group: POD_KIND.group,
                        kind: POD_KIND.kind,
                        namespace: row.namespace,
                        name: row.name,
                      })?.(),
                  }
                : null
            }
            sections={sections}
            rolloutAction={sectionActions("rollout")}
            podsActions={sectionActions("pods")}
            resourcesAction={sectionActions("resources")}
            storageActions={sectionActions("storage")}
            volumesActions={sectionActions("volumes")}
            stuckActions={sectionActions("stuck")}
            usedByActions={sectionActions("used-by")}
            onPreviewRollback={works.rollback?.open}
            record={record}
            terminal={
              isPod && tabs.includes("terminal")
                ? {
                    containers: terminalTargets,
                    container: terminalContainer,
                    defaultContainer,
                    defaultMissing: terminalChoice.missing,
                    onContainerChange: terminalChoice.choose,
                    status: terminal.status,
                    mode: terminal.mode?.kind ?? null,
                    temporary: terminalPod?.purpose ?? null,
                    connectedPod: terminal.pod,
                    connectedContainer: terminal.connectedContainer,
                    input: terminal.input,
                    stdinOnce: terminal.stdinOnce,
                    message: terminal.message,
                    error: terminal.error,
                    readOnly,
                    denied: {
                      shell: allowed.denied(...podNeeds("shell")),
                      attach: allowed.denied(...podNeeds("attach")),
                      debug: debugDenied.copy && debugDenied.container,
                    },
                    accessNote: allowed.createNote(
                      ...podNeeds("shell"),
                      ...podNeeds("attach"),
                    ),
                    panel: terminalPanel,
                    endNote,
                    onOpen: (kind) => openTerminal({ kind }),
                    onDebug: () => openWork("debug"),
                    copies: (
                      <>
                        {dockedTerminalNote}
                        <TemporaryPodLines
                          // The name of the connected copy is on the status line above.
                          pods={temporaryPods.pods.filter(
                            (pod) =>
                              terminalShown &&
                              pod.origin === terminalOrigin &&
                              !(
                                terminalLive &&
                                pod.uid !== "" &&
                                pod.name === terminal.pod
                              ),
                          )}
                          connection={connectionName}
                          live={livePods}
                          lockOf={() => (readOnly ? lockText : null)}
                          onConnect={
                            terminalLive
                              ? undefined
                              : ({ name, uid, container, purpose }) =>
                                  openTerminal(
                                    {
                                      kind: "temporary",
                                      uid,
                                      attach: purpose === "run",
                                    },
                                    name,
                                    container,
                                  )
                          }
                          onKeep={temporaryPods.keep}
                          onRemove={(pod) => void temporaryPods.remove(pod)}
                        />
                      </>
                    ),
                  }
                : null
            }
            nodeTerminal={
              nodeShell && {
                shell: nodeShell,
                panel: terminalPanel,
                status: terminal.status,
                pod: terminal.pod,
                message: terminal.message,
                error: terminal.error,
                endNote,
                lines: (
                  <>
                    {dockedTerminalNote}
                    <TemporaryPodLines
                      pods={temporaryPods.pods.filter(
                        (pod) =>
                          terminalShown &&
                          pod.origin === terminalOrigin &&
                          !(
                            terminalLive &&
                            pod.uid !== "" &&
                            pod.name === terminal.pod
                          ),
                      )}
                      connection={connectionName}
                      live={livePods}
                      lockOf={lockOf}
                      // While a Pod is being created, its response connects in this pane. A
                      // terminal opened first would be closed, and its Pod deleted, without
                      // asking.
                      onConnect={
                        terminalLive || nodeShell.creating
                          ? undefined
                          : ({ namespace, name, uid, container }) =>
                              void terminals.open(
                                paneKey,
                                {
                                  namespace,
                                  pod: name,
                                  container,
                                  mode: { kind: "temporary", uid },
                                },
                                temporaryPods.onTerminalEnd(uid),
                              )
                      }
                      onKeep={temporaryPods.keep}
                      onRemove={(pod) => void temporaryPods.remove(pod)}
                    />
                  </>
                ),
                onOpenPod: ({ namespace, name }) =>
                  openRelated({
                    group: POD_KIND.group,
                    kind: POD_KIND.kind,
                    namespace,
                    name,
                  })?.(),
              }
            }
            ports={
              tabs.includes("ports") && target.namespace
                ? {
                    kind: target.kind.kind,
                    ports: ports.declared,
                    skipped: ports.skipped,
                    blocked: ports.blocked,
                    saved: savedForwards,
                    forwards: savedForwards.active,
                    attemptOf: portForwards.attemptOf,
                    error: portForwards.error,
                    denied: allowed.denied(...forwardNeeds(target.kind)),
                    accessNote: allowed.createNote(
                      ...forwardNeeds(target.kind),
                      ...(sections.measures?.ports ? [EXEC_NEED] : []),
                    ),
                    check: sections.measures?.ports ?? null,
                    checkAction: sectionActions("ports"),
                    onForward: (row, port, localPort) =>
                      void portForwards.start(row, connectionId, {
                        namespace: target.namespace ?? "",
                        target: forwardTarget,
                        port,
                        localPort,
                      }),
                    hostOf,
                    onOpen: (url) => void portForwards.open(url),
                    onStop: (forward) => void portForwards.stop(forward),
                    isSaved: savedForwards.isSaved,
                    onSave: savedForwards.save,
                  }
                : null
            }
            // Files uses the same list of targets as the terminal. Changing the condition for
            // terminal targets also changes the targets of Files.
            files={
              tabs.includes("files") && target.namespace
                ? {
                    pod: {
                      name: target.name,
                      namespace: target.namespace,
                      connection: connectionName,
                    },
                    containers: terminalTargets,
                    defaultContainer,
                    readOnly,
                    denied: allowed.denied(EXEC_NEED),
                    accessNote: allowed.createNote(EXEC_NEED),
                    transfer,
                    browser,
                    mounts: (container) => podMounts(detail.object, container),
                    onUpload: (container, destination, folder, owner) =>
                      void transfer.upload(
                        {
                          namespace: target.namespace ?? "",
                          pod: target.name,
                          container,
                        },
                        destination,
                        folder,
                        owner,
                      ),
                    onDownload: (container, source) =>
                      void transfer.download(
                        {
                          namespace: target.namespace ?? "",
                          pod: target.name,
                          container,
                        },
                        source,
                      ),
                    onConfirmUpload: transfer.confirmUpload,
                    onCancel: transfer.cancel,
                    onReveal: transfer.reveal,
                  }
                : null
            }
            events={detail.events}
            eventsError={brief(detail.eventsError)}
            eventsNote={
              isNode
                ? "Matched by node name, so events from an earlier node with the same name may be included."
                : ""
            }
            ownedEvents={ownedEvents}
            onOwnedEventsChange={onOwnedEventsChange}
            logs={
              tabs.includes("logs")
                ? {
                    ...logs.view,
                    podChoice: logs.view.podChoice && {
                      ...logs.view.podChoice,
                      error: errorText(brief(detail.podsError)),
                    },
                    onEditWorkloads: () => openWork("logWorkloads"),
                    onShowOperation: ownChanges.show,
                    onExplainForbidden: (text) =>
                      openWork("forbidden", () => setForbidden({ text })),
                    contextName,
                    onCopy: copyText,
                    signInRequired,
                    options: logOptions,
                    onOptionsChange: onLogOptionsChange,
                    dock: {
                      disabled:
                        logs.view.reading.value !== "latest"
                          ? "Only logs that follow new lines can move."
                          : logs.view.status === "idle"
                            ? "There are no logs to move."
                            : dockedLogs.full
                              ? `The bottom panel already has ${MAX_DOCKED_LOGS} logs. Stop one of them first.`
                              : null,
                      onSelect: (place) => {
                        const handover = logs.detach()
                        if (!handover) return
                        const id = dockedLogs.add({
                          ...handover,
                          search: logSearch,
                          place,
                        })
                        setMovedLog(id)
                        onShowDocked(logDockId(id))
                      },
                    },
                    away: logsAway && (
                      <DockedNote
                        text="These logs are in the bottom panel."
                        onShow={() =>
                          movedLog !== null && onShowDocked(logDockId(movedLog))
                        }
                        onResume={() => {
                          resumed.current = true
                          setMovedLog(null)
                        }}
                      />
                    ),
                    // Restart only those that failed. For child Pods, also re-read the list to pick
                    // up replaced Pods.
                    onRetry: () => {
                      logs.retry()
                      logs.others.refresh()
                      if (!isPod) reloadWithPods()
                    },
                    save: logSave,
                    onSave: () => logSave.save(logs.saveRequest()),
                    search: logSearch,
                    onSearchChange: setLogSearch,
                    // While hidden behind a work screen, the position cannot be measured.
                    active: active && workId === null,
                    os,
                  }
                : null
            }
            editor={{
              text: editor.text,
              problems,
              readOnly,
              draft: readOnlyDraft,
              saveDenied: allowed.denied(SAVE_NEED),
              colorScheme,
              canSave: editor.canSave,
              dirty: editor.dirty,
              busy: editor.busy,
              // The saved version screen announces it itself. Passing it to both would announce it
              // twice. For an object that is gone or was recreated, do not say it will be saved
              // next time.
              notice:
                (lost ? "" : editor.notice) ||
                addFile.notice ||
                (versions.view ? "" : versions.notice),
              failure: editor.failure,
              failureLinks: webhookLinks,
              assist: editor.assist,
              schemaNote: editor.schemaNote,
              examples,
              savedWarnings: editor.savedWarnings,
              saveLabel: "Review and save",
              onChange: editor.setText,
              onSave: () => void editor.check(),
              onRevert: editor.revert,
              onReloadKeepingEdits: editor.failure?.conflict
                ? () => void editor.openMerge()
                : undefined,
              onSkipCheck: editor.failure?.canSkip
                ? () => void editor.check({ skip: true })
                : undefined,
              review: editor.review,
              onCloseReview: editor.closeReview,
              panel: editor.merge ? (
                <ManifestMerge merge={editor.merge} />
              ) : versions.view ? (
                <ManifestVersions
                  versions={versions.view}
                  readOnly={readOnly && !readOnlyDraft?.on}
                  colorScheme={colorScheme}
                />
              ) : addFile.view ? (
                <AddFromFile view={addFile.view} />
              ) : comparison.view ? (
                <ManifestComparison
                  comparison={comparison.view}
                  colorScheme={colorScheme}
                />
              ) : null,
              menu: [
                {
                  id: "copy",
                  label: "Create a copy…",
                  disabled: editor.hidden
                    ? "Reveal the values in YAML first"
                    : null,
                  select: () => openWork("copy"),
                },
                ...comparison.menu,
                // While drafting, do not list the Copy as diff that is disabled because there is no
                // saved version next to the one for the draft.
                ...versions.menu.filter(
                  ({ id, disabled }) =>
                    !(readOnlyDraft?.on && id === "copy-diff" && disabled),
                ),
                ...addFile.menu,
                ...reachability.menu,
                ...(works.trial
                  ? [
                      {
                        id: "trial",
                        label: "Try in a temporary pod…",
                        disabled: editor.hasErrors
                          ? "Fix the errors in the manifest first"
                          : null,
                        select: () => openWork("trial"),
                      },
                    ]
                  : []),
              ],
              onConfirm: () => void editor.save(),
              forecasts,
              preview: reachability,
              reverts: revertForecasts(
                sections.managedBy,
                change,
                detail.object,
              ),
              managedBy: sections.managedBy,
              openRelated,
              hidden: editor.hidden,
              hiddenErrors: editor.errors,
              onReveal: editor.reveal,
              onHide: editor.hide,
            }}
            onTabChange={showTab}
            // Refresh reads usage again even if automatic refresh has stopped on a failure that
            // does not fix itself.
            onReload={() => {
              // Refresh after reporting that there is a different object shows the new one.
              if (detail.recreated) detail.showNew()
              else detail.reload()
              progress.retry()
              sectionReads.run(() => {
                for (const section of Object.values(sections))
                  section?.refresh?.()
                logs.others.refresh()
                logs.refreshEvents()
              })
              allowed.refresh()
              nodeShell?.refreshAccess()
              setRechecks((count) => count + 1)
            }}
          />
        </SectionStateContext>
      </div>
    </>
  )
}

interface CreatedObject {
  apiVersion?: unknown
  kind?: unknown
  metadata?: { name?: unknown; namespace?: unknown }
}

// Write the kind and name of what was created, from the create response.
function createdName(created: unknown): string {
  const { kind, metadata } = (created ?? {}) as CreatedObject
  return `${kind} ${metadata?.name}`
}

const isSameRef = (a: ResourceRef, b: ResourceRef | undefined) =>
  b !== undefined &&
  isSameKind(a.kind, b.kind) &&
  a.namespace === b.namespace &&
  a.name === b.name

// Derive the location to open in the detail pane from the create response. null for a kind not in
// the cluster's kind list, since it cannot be opened.
function createdRef(
  created: unknown,
  kinds: readonly ResourceKind[],
  // Where it is created when no namespace is written. The create response always states it.
  defaultNamespace: string | null = null,
): ResourceRef | null {
  const { apiVersion, kind, metadata } = (created ?? {}) as CreatedObject
  if (
    typeof apiVersion !== "string" ||
    typeof kind !== "string" ||
    typeof metadata?.name !== "string"
  ) {
    return null
  }
  return resourceRefOf(kinds, {
    group: apiGroupOf(apiVersion),
    kind,
    namespace:
      typeof metadata.namespace === "string"
        ? metadata.namespace
        : defaultNamespace,
    name: metadata.name,
  })
}

// Creates a temporary Pod. Its content is shown as YAML before creation, and the caller does the
// connecting.
function TemporaryPodPane({
  api,
  connectionId,
  connectionName,
  namespace,
  open,
  images,
  kinds,
  access,
  reconnects,
  brief,
  colorScheme,
  temporaryPods,
  frame,
  onCreated,
}: {
  api: ClusterApi
  connectionId: string
  connectionName: string
  // Namespace written in the template.
  namespace: string
  // Whether this pane is open. After closing, it is still rendered until the exit animation
  // finishes.
  open: boolean
  // Images registered in the settings. The first is the default.
  images: readonly string[]
  kinds: readonly ResourceKind[]
  access: WriteAccess
  reconnects: number
  brief: (reason: string) => string
  colorScheme: ColorScheme
  temporaryPods: TemporaryPods
  frame: ToolFrame
  // Created with the pane still open. One created after closing appears only on the tab's line.
  onCreated: (pod: {
    namespace: string
    name: string
    uid: string
    container: string
  }) => void
}) {
  const [template] = useState(() =>
    runPodTemplate({
      name: `run-${nameSuffix()}`,
      namespace,
      image: images[0] ?? DEFAULT_DEBUG_IMAGE,
    }),
  )
  const editor = useManifestEditor(
    api,
    connectionId,
    "create",
    template,
    () => {},
    {
      described: true,
      reconnects,
      brief,
      scope: { defaultNamespace: namespace, contextSetsNamespace: true, kinds },
    },
  )
  const { value } = editor
  const [fieldError, setFieldError] = useState("")
  const [error, setError] = useState("")
  const [creating, setCreating] = useState("")
  const latestOpen = useRef(open)
  latestOpen.current = open
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const shown = () => mounted.current && latestOpen.current
  const metadata = (value as CreatedObject | null)?.metadata
  const name = String(metadata?.name ?? "")
  const writtenNamespace = String(metadata?.namespace ?? "")
  const deadline = (value as { spec?: { activeDeadlineSeconds?: unknown } })
    ?.spec?.activeDeadlineSeconds
  const create = async () => {
    setError("")
    const container = runPodContainer(value)
    // If it is known that connecting is impossible, stop before creating, so as not to leave an
    // unusable Pod.
    setCreating("Checking access…")
    const denied = await temporaryPods.attachDenied(writtenNamespace, name)
    if (denied !== null) {
      setCreating("")
      setError(`Nothing was created. ${denied}`)
      return
    }
    setCreating("Creating the pod…")
    const created = await temporaryPods.create(
      value as Record<string, unknown>,
      {
        purpose: "run",
        origin: podOrigin(writtenNamespace, name),
        container,
      },
      shown,
    )
    if (!shown()) return
    setCreating("")
    if ("error" in created) setError(created.error)
    else
      onCreated({
        namespace: writtenNamespace,
        name,
        uid: created.uid,
        container,
      })
  }
  return (
    <ToolPane
      {...frame}
      title="Run Temporary Pod"
      description="Create a pod, attach a terminal, and delete the pod when you finish"
      dirty={editor.dirty}
      saving={creating !== ""}
    >
      <TemporaryPodTool
        question={
          value === null
            ? `Create a pod on ${connectionName}?`
            : changeQuestion({
                action: "Create",
                kind: "pod",
                name,
                namespace: writtenNamespace,
                connection: connectionName,
              })
        }
        hours={
          typeof deadline === "number"
            ? `It stops ${deadline > 0 && deadline % 3600 === 0 ? plural(deadline / 3600, "hour") : formatElapsed(deadline * 1000)} after it starts, and then stays in the cluster until it is deleted.`
            : ""
        }
        fields={value === null ? null : runPodFields(value)}
        images={images}
        fieldError={fieldError}
        error={error}
        creating={creating}
        onChange={(change) =>
          setFieldError(editor.edit((source) => editRunPod(source, change)))
        }
        editor={
          <ManifestEditor
            text={editor.text}
            problems={editor.problems}
            readOnly={access.kind === "readOnly" || creating !== ""}
            saveLocked={lockReason(access, writtenNamespace)}
            saveDenied={
              creating ? creating : value === null ? null : runPodProblem(value)
            }
            colorScheme={colorScheme}
            canSave={editor.canSave && creating === ""}
            dirty={editor.dirty}
            busy={null}
            failure={null}
            assist={editor.assist}
            schemaNote={editor.schemaNote}
            saveLabel="Create and connect"
            onChange={(next) => {
              setFieldError("")
              editor.setText(next)
            }}
            onSave={() => void create()}
          />
        }
      />
    </ToolPane>
  )
}

// A resource that disappeared from the list. Shows the last values read and the events that still
// remain.
function GonePane({
  api,
  connectionId,
  resource,
  gone,
  table,
  active,
  reconnects,
  frame,
}: {
  api: ClusterApi
  connectionId: string
  resource: ResourceKind
  gone: GoneRow
  table: Pick<ResourceTable, "columns" | "wideColumns">
  active: boolean
  reconnects: number
  frame: ToolFrame
}) {
  const { key: uid, name, namespace } = gone.row
  const events = useGoneEvents(
    api,
    connectionId,
    { uid, namespace },
    active,
    reconnects,
  )
  const eventTable = events.value?.table
  const shownEvents = useMemo(
    () => (eventTable ? resourceEvents(eventTable) : null),
    [eventTable],
  )
  const fields = useMemo(
    () =>
      goneFields(gone, table, (at) => localTime(new Date(at).toISOString())),
    [gone, table],
  )
  return (
    <ToolPane
      {...frame}
      title={name}
      description={
        namespace
          ? `${resource.kind} in ${namespace}, gone`
          : `${resource.kind}, gone`
      }
      dirty={false}
    >
      <GoneTool
        kind={resource.kind}
        fields={fields}
        events={shownEvents}
        error={events.error}
        loading={events.loading}
        onRefresh={events.refresh}
      />
    </ToolPane>
  )
}

// Owner of an IP address.
function IpOwnerPane({
  api,
  connectionId,
  ip,
  namespaces,
  active,
  reconnects,
  brief,
  openRelated,
  frame,
}: {
  api: ClusterApi
  connectionId: string
  ip: string
  namespaces: readonly string[]
  active: boolean
  reconnects: number
  brief: (reason: string) => string
  openRelated: OpenRelated
  frame: ToolFrame
}) {
  const search = useIpOwner(
    api,
    connectionId,
    ip,
    namespaces,
    active,
    reconnects,
  )
  return (
    <ToolPane
      {...frame}
      title={`Owner of ${ip}`}
      description="Pods, Services, and Nodes that have this IP address now"
      dirty={false}
    >
      <IpOwnerTool
        found={
          search.value && {
            ...search.value,
            unchecked: search.value.unchecked.map(({ what, reason }) => ({
              what,
              reason: brief(reason),
            })),
          }
        }
        error={search.error}
        loading={search.loading}
        openRelated={openRelated}
        onRefresh={search.refresh}
      />
    </ToolPane>
  )
}

// History and content of one Helm release.
function HelmReleasePane({
  openRelated,
  colorScheme,
  frame,
  ...reading
}: Parameters<typeof useHelmRelease>[0] & {
  openRelated: OpenRelated
  colorScheme: ColorScheme
  frame: ToolFrame
}) {
  const { refresh, ...release } = useHelmRelease(reading)
  return (
    <ToolPane
      {...frame}
      title={reading.name}
      description={`Helm release in ${reading.namespace}`}
      dirty={false}
    >
      <HelmReleaseTool
        {...release}
        onRefresh={refresh}
        openRelated={openRelated}
        colorScheme={colorScheme}
      />
    </ToolPane>
  )
}

// Forwards to a host reachable from the cluster through a relay Job. Shows the Job to be created
// before starting, and the rest appears on the tab's line.
function RelayPane({
  connectionName,
  namespace,
  open,
  access,
  relays,
  frame,
}: {
  connectionName: string
  // Initial value of the namespace.
  namespace: string
  // Whether this pane is open. After closing, it is still rendered until the exit animation
  // finishes.
  open: boolean
  access: WriteAccess
  relays: Relays
  frame: ToolFrame
}) {
  const [fields, setFields] = useState<RelayFields>({
    host: "",
    port: "",
    localPort: "",
    namespace,
    image: RELAY_IMAGE,
    hours: 1,
  })
  // Create with the name as shown.
  const [suffix, setSuffix] = useState(() => nameSuffix())
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState("")
  const latestOpen = useRef(open)
  latestOpen.current = open
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const shown = () => mounted.current && latestOpen.current
  const request = {
    host: fields.host.trim(),
    port: parsePort(fields.port.trim()),
    namespace: fields.namespace.trim(),
    image: fields.image.trim(),
    hours: fields.hours,
  }
  const localPort = parsePort(fields.localPort.trim())
  const problem =
    relayProblem(request) ||
    (fields.localPort.trim() !== "" && localPort === null
      ? "Enter a local port from 1 to 65535, or leave it empty."
      : "")
  const { port } = request
  const manifest =
    problem === "" && port !== null
      ? relayManifest({ ...request, port }, suffix)
      : null
  const start = async () => {
    if (!manifest || port === null || creating) return
    setError("")
    setCreating(true)
    const reason = await relays.start(
      { ...request, port, localPort },
      manifest,
      shown,
    )
    if (!shown()) return
    setCreating(false)
    if (reason === "") frame.onClose()
    else {
      setError(reason)
      // Do not reuse a name that may already have been created.
      setSuffix(nameSuffix())
    }
  }
  return (
    <ToolPane
      {...frame}
      title="Forward to a Host"
      description="Reach a host behind the cluster from a local port"
      dirty={false}
      saving={creating}
    >
      <RelayTool
        fields={fields}
        onChange={(change) => {
          setFields((now) => ({ ...now, ...change }))
          setError("")
        }}
        connection={connectionName}
        problem={problem}
        manifest={manifest ? toYaml(manifest) : ""}
        blocked={lockReason(access, request.namespace)}
        creating={creating}
        error={error}
        onStart={() => void start()}
      />
    </ToolPane>
  )
}

// Route that receives the URL.
function TraceUrlPane({
  api,
  connectionId,
  url,
  context,
  openRelated,
  frame,
}: {
  api: ClusterApi
  connectionId: string
  url: string
  context: Omit<Parameters<typeof useUrlTrace>[2], "url">
  openRelated: OpenRelated
  frame: ToolFrame
}) {
  const trace = useUrlTrace(api, connectionId, { url, ...context })
  return (
    <ToolPane
      {...frame}
      title="Trace URL"
      description="Follow a URL through the configuration of this cluster"
      dirty={false}
    >
      <TraceUrlTool trace={trace} openRelated={openRelated} />
    </ToolPane>
  )
}

// What you can do.
function MyAccessPane({
  api,
  connectionId,
  context,
  namespaces,
  onNamespacesNeeded,
  frame,
}: {
  api: ClusterApi
  connectionId: string
  context: Parameters<typeof useMyAccess>[2]
  namespaces: readonly string[]
  onNamespacesNeeded: () => void
  frame: ToolFrame
}) {
  const access = useMyAccess(api, connectionId, context)
  return (
    <ToolPane
      {...frame}
      title="My Access"
      description="What the API server lets you do with this connection"
      dirty={false}
    >
      <MyAccessTool
        access={access}
        namespaces={namespaces}
        onNamespacesNeeded={onNamespacesNeeded}
      />
    </ToolPane>
  )
}

// Missing permissions found from the 403s left in the operation records. Shown for all clusters,
// per connection that was rejected.
function MissingPermissionsPane({
  api,
  onCopy,
  frame,
}: {
  api: ClusterApi
  onCopy: (text: string) => Promise<void>
  frame: ToolFrame
}) {
  const missing = useMissingPermissions(api, useConnectedTabs())
  return (
    <ToolPane
      {...frame}
      title="Missing Permissions"
      description="Refused requests from every cluster in the Operation Log"
      dirty={false}
    >
      <MissingPermissionsTool {...missing} onCopy={onCopy} />
    </ToolPane>
  )
}

// MCP server that lets local AI tools read this connection.
function McpServerPane({
  connectionId,
  context,
  onCopy,
  frame,
}: {
  connectionId: string
  context: string
  onCopy: (text: string) => Promise<void>
  frame: ToolFrame
}) {
  const { servers, attemptOf, start, stop } = use(McpServersContext)
  return (
    <ToolPane
      {...frame}
      title="MCP Server"
      description="Let an AI tool on this computer read this cluster"
      dirty={false}
    >
      <McpServerTool
        server={
          servers.find((server) => server.connectionId === connectionId) ?? null
        }
        attempt={attemptOf(connectionId)}
        context={context}
        onStart={(shared) => start(connectionId, shared)}
        onStop={stop}
        onCopy={onCopy}
      />
    </ToolPane>
  )
}

// APIService, Service, and Pods of the API group that could not be read.
function ApiServicePane({
  api,
  connectionId,
  groupVersion,
  kinds,
  kindList,
  active,
  reconnects,
  openRelated,
  frame,
}: {
  api: ClusterApi
  connectionId: string
  groupVersion: string
  kinds: readonly ResourceKind[]
  kindList: KindListState
  active: boolean
  reconnects: number
  openRelated: OpenRelated
  frame: ToolFrame
}) {
  const read = useApiService(
    api,
    connectionId,
    groupVersion,
    kinds,
    kindList,
    active,
    reconnects,
  )
  return (
    <ToolPane
      {...frame}
      title={`API group ${groupVersion}`}
      description="The APIService that serves this group, and what is behind it"
      dirty={false}
    >
      <ApiServiceTool
        report={read.value?.report ?? null}
        error={read.error}
        loading={read.loading}
        openRelated={openRelated}
        onRefresh={read.refresh}
      />
    </ToolPane>
  )
}

// Choose a tab of another cluster in which to open the current place.
function OpenElsewherePane({
  api,
  connectionId,
  place,
  kindsOf,
  live,
  onOpen,
  frame,
}: {
  api: ClusterApi
  connectionId: string
  place: Place
  kindsOf: TabKindsOf
  // Whether this pane is on screen.
  live: boolean
  onOpen: (tabId: string, place: Place, notice: PlaceNotice | null) => void
  frame: ToolFrame
}) {
  const elsewhere = useOpenElsewhere(api, {
    connectionId,
    place,
    kindsOf,
    live,
    onOpen,
  })
  const { detail, search } = place
  return (
    <ToolPane
      {...frame}
      title="Open in another tab"
      description="Go to the same place in another connected cluster"
      dirty={false}
    >
      <OpenElsewhereTool
        elsewhere={elsewhere}
        what={[
          `Search: ${search?.trim() ?? ""}`,
          ...(detail
            ? [
                `Resource: ${refLabel(detail.target)}${detail.target.namespace === null ? "" : ` in ${detail.target.namespace}`}`,
              ]
            : []),
        ]}
      />
    </ToolPane>
  )
}

// Deletes or restarts the selected resources together.
function BulkChangePane({
  context,
  action,
  items,
  onStarted,
  frame,
}: {
  context: BulkContext
  action: BulkAction
  items: readonly BulkItem[]
  onStarted: () => void
  frame: ToolFrame
}) {
  const bulk = useBulkChange(context, action, items)
  return (
    <ToolPane
      {...frame}
      title={bulk.title}
      description="Check what will be changed before you start"
      dirty={false}
    >
      <BulkChangeTool
        tool={bulk}
        action={action}
        // If it cannot be started (another operation is running), do not close the pane.
        onStart={() => {
          if (bulk.onStart()) onStarted()
        }}
        onCancel={frame.onClose}
      />
    </ToolPane>
  )
}

// Cleans up finished Pods together.
function CleanUpPane({
  context,
  scope,
  onStarted,
  frame,
}: {
  context: BulkContext
  scope: NamespaceScope
  onStarted: () => void
  frame: ToolFrame
}) {
  const cleanUp = useCleanUp(context, scope)
  return (
    <ToolPane
      {...frame}
      title="Clean up finished pods"
      description="Delete pods that succeeded or failed"
      dirty={false}
    >
      <CleanUpTool
        cleanUp={cleanUp}
        onStart={() => {
          if (cleanUp.onStart()) onStarted()
        }}
        onCancel={frame.onClose}
      />
    </ToolPane>
  )
}

// Comparison table of the workloads in two places.
function CompareWorkloadsPane({
  api,
  connectionId,
  namespace,
  frame,
}: {
  api: ClusterApi
  connectionId: string
  namespace: string
  frame: ToolFrame
}) {
  const comparison = useWorkloadComparison(api, connectionId, namespace)
  return (
    <ToolPane
      {...frame}
      title="Compare Workloads"
      description="Images and replicas in two clusters or namespaces"
      dirty={false}
    >
      <CompareWorkloadsTool comparison={comparison} />
    </ToolPane>
  )
}

// Creation from multi-document YAML.
function ImportManifestPane({
  api,
  desktop,
  connection,
  connectionName,
  access,
  kinds,
  kindsUnread,
  colorScheme,
  frame,
  onOpenResource,
  onCreated,
}: {
  api: ClusterApi
  desktop: DesktopApi
  connection: ClusterConnection
  connectionName: string
  access: WriteAccess
  kinds: readonly ResourceKind[]
  kindsUnread: boolean
  colorScheme: ColorScheme
  frame: ToolFrame
  // Close this pane and open what was created. The caller asks about unsaved work.
  onOpenResource: (ref: ResourceRef) => void
  onCreated: (made: unknown[]) => void
}) {
  const [text, setText] = useState("")
  const files = useManifestFiles(desktop, setText)
  const defaultNamespace = defaultNamespaceOf(connection)
  const locate = (manifest: unknown) => {
    const ref = createdRef(
      manifest,
      [...kinds, ...BUILT_IN_KINDS],
      defaultNamespace,
    )
    return ref && (() => onOpenResource(ref))
  }
  const importing = useManifestImport(api, connection.id, text, {
    access,
    kinds,
    kindsUnread,
    defaultNamespace,
    contextSetsNamespace: Boolean(connection.namespace),
    locate,
    onCreated,
  })
  return (
    <ToolPane
      {...frame}
      title="New From YAML"
      description={`Create resources in ${connectionName}, in the order they are written`}
      dirty={importing.dirty}
      saving={importing.creating}
      unconfirmed={importing.unconfirmed}
      result={importing.result}
    >
      <ImportManifestTool
        text={text}
        onChange={setText}
        files={files}
        importing={importing}
        readOnly={access.kind === "readOnly"}
        colorScheme={colorScheme}
      />
    </ToolPane>
  )
}

// Match between local YAML and the live object in the cluster.
function CompareManifestPane({
  api,
  desktop,
  connection,
  connectionName,
  kinds,
  text,
  onTextChange,
  colorScheme,
  frame,
  onOpenYaml,
}: {
  api: ClusterApi
  desktop: DesktopApi
  connection: ClusterConnection
  connectionName: string
  kinds: readonly ResourceKind[]
  text: string
  onTextChange: Dispatch<SetStateAction<string>>
  colorScheme: ColorScheme
  frame: ToolFrame
  onOpenYaml: (ref: ResourceRef) => void
}) {
  const files = useManifestFiles(desktop, onTextChange)
  const comparison = useCompareManifests(api, connection.id, text, {
    kinds,
    defaultNamespace: defaultNamespaceOf(connection),
  })
  return (
    <ToolPane
      {...frame}
      title="Compare YAML"
      description={`Compare manifests with the resources in ${connectionName}. Nothing is changed.`}
      dirty={false}
    >
      <CompareManifestTool
        text={text}
        onChange={onTextChange}
        files={files}
        comparison={comparison}
        colorScheme={colorScheme}
        onOpenYaml={onOpenYaml}
      />
    </ToolPane>
  )
}

// Result of searching all clusters. It re-renders every time progress arrives, so the state is
// confined here.
function ClusterSearchPane({
  api,
  text,
  kind,
  kindsOf,
  unconnected,
  ...view
}: Omit<ComponentProps<typeof ClusterSearchResults>, "search"> & {
  api: ClusterApi
  text: string
  kind: ResourceKind | string | null
  kindsOf: TabKindsOf
  unconnected: readonly UnconnectedTab[]
}) {
  const search = useClusterSearch(api, { text, kind, kindsOf, unconnected })
  return <ClusterSearchResults search={search} {...view} />
}

// Adding a resource. Starts writing from a template or from passed text (recreate, copy) and
// creates it.
function CreatePane({
  api,
  desktop,
  connectionId,
  connectionName,
  kind,
  start,
  defaultNamespace,
  contextSetsNamespace,
  kinds,
  access,
  reconnects,
  changes,
  refusals,
  brief,
  colorScheme,
  frame,
  onCreated,
  onOpenResource,
}: {
  api: ClusterApi
  desktop: DesktopApi
  connectionId: string
  connectionName: string
  kind: ResourceKind
  // Text used instead of the template.
  start?: CreateStart
  // Where text without a namespace is created (the namespace of the connected context, or default),
  // and whether the context specifies a namespace. Used for the template and for the warning on
  // text without a namespace.
  defaultNamespace: string
  contextSetsNamespace: boolean
  // Kinds in the cluster (including discovered CRDs). Used to decide whether the kind in the text
  // is namespaced.
  kinds: readonly ResourceKind[]
  access: WriteAccess
  // Number of successful reconnects of this connection. When it advances, re-read the kind
  // definitions.
  reconnects: number
  // Number of times something was created or changed in this tab.
  changes: number
  // Reads rejected for lack of permission (refusals of DetailContext).
  refusals: DetailContext["refusals"]
  // Shorten the failure reason if it is the one shown on the connection row.
  brief: (reason: string) => string
  colorScheme: ColorScheme
  frame: ToolFrame
  // Receives the create response (the created resource).
  onCreated: (created: unknown, warnings: string[]) => void
  // Close this pane and open another resource in the detail pane. The caller asks about unsaved
  // work.
  onOpenResource: (ref: ResourceRef) => void
}) {
  // The template's namespace is fixed to the writable scope at the time of opening. Changing the
  // scope later does not recreate the text being written.
  const [namespace] = useState(() => scopeNamespace(access) ?? defaultNamespace)
  const template = useMemo(
    () => (start ? start.manifest : manifestTemplate(kind, namespace)),
    [start, kind, namespace],
  )
  // Location of what the text refers to.
  const locate = (manifest: unknown) =>
    createdRef(manifest, [...kinds, ...BUILT_IN_KINDS], defaultNamespace)
  const editor = useManifestEditor(
    api,
    connectionId,
    "create",
    template,
    onCreated,
    {
      described: true,
      reconnects,
      brief,
      // For kinds with no fixed-content template, list the required fields from the cluster's
      // definition.
      expand: !start && !hasTemplateBody(kind),
      scope: { defaultNamespace, contextSetsNamespace, kinds },
      locate,
    },
  )
  // The kind and namespace used to look up examples are those written in the text. While it is
  // half-written and unreadable, use the kind from when it was opened.
  const written = (editor.value ?? {}) as CreatedObject
  // Even for text with no name yet (including generateName only), the kind and namespace are
  // determined.
  const writtenPlace =
    editor.value === null
      ? null
      : createdRef(
          { ...written, metadata: { name: "", ...written.metadata } },
          [...kinds, ...BUILT_IN_KINDS],
          defaultNamespace,
        )
  const examples = useFieldExamples(api, connectionId, {
    kind: editor.value === null ? kind : (writtenPlace?.kind ?? null),
    namespace:
      typeof written.metadata?.namespace === "string"
        ? written.metadata.namespace
        : defaultNamespace,
    text: editor.text,
    reconnects,
    brief,
  })
  const reachability = usePolicyPreview(
    api,
    connectionId,
    {
      mode: "create",
      manifest: editor.value,
      // Keep the fields while the text is half-written and unreadable.
      original: template,
      defaultNamespace,
    },
    {
      blocked: editor.hasErrors ? "Fix the errors in the manifest first" : null,
      clock: previewClock,
      brief,
    },
  )
  const problems = useReferenceProblems(api, connectionId, {
    problems: editor.problems,
    manifest: editor.value,
    text: editor.text,
    // Text without a namespace is created in the default namespace.
    namespace:
      typeof written.metadata?.namespace === "string" &&
      written.metadata.namespace !== ""
        ? written.metadata.namespace
        : defaultNamespace,
    active: true,
    reconnects,
    reloads: changes,
    refusals,
    brief,
  })
  const lock = use(LockReasonContext)
  const addFile = useAddFromFile(api, desktop, {
    editor,
    kind: dataKindOfKind(kind),
    creating: true,
    locked: access.kind === "readOnly" ? lock : null,
  })
  const { unconfirmed } = editor
  const webhookLinks = useBlockingWebhooks(
    api,
    connectionId,
    kinds,
    editor.failure?.reason ?? unconfirmed?.reason ?? "",
  ).map((ref) => ({
    label: `Open ${refLabel(ref)}`,
    onSelect: () => onOpenResource(ref),
  }))
  const found = unconfirmed?.checked?.object ?? null
  const result = confirmResult(unconfirmed, {
    checking: editor.busy === "confirming",
    now: Date.now(),
    open:
      found === null
        ? undefined
        : { label: "Open the resource", onSelect: () => onCreated(found, []) },
    causes: webhookLinks,
  })
  const destination = start ? locate(editor.value) : null
  const scheduled = useCreateForecasts(
    writtenPlace,
    start?.manifest,
    editor.value,
    true,
  )
  const forecasts =
    reachability.items || scheduled
      ? sortForecasts([...(reachability.items ?? []), ...(scheduled ?? [])])
      : null

  return (
    <ToolPane
      {...frame}
      title={`New ${kind.kind}`}
      description="Write a manifest and create the resource"
      dirty={editor.dirty}
      saving={editor.saving}
      unconfirmed={unconfirmedNote(unconfirmed)}
      result={result}
    >
      <ManifestEditor
        text={editor.text}
        notes={
          start && [
            `Create adds ${
              destination
                ? `${refLabel(destination)}${destination.namespace ? ` in ${destination.namespace}` : ""}`
                : "this resource"
            } to ${connectionName}.`,
            ...start.notes,
            ...(start.removed.length > 0
              ? [`Fields removed: ${start.removed.join(", ")}`]
              : []),
          ]
        }
        problems={problems}
        readOnly={access.kind === "readOnly"}
        saveLocked={manifestLock(
          access,
          editor.value,
          editor.namespaced,
          defaultNamespace,
        )}
        colorScheme={colorScheme}
        canSave={editor.canSave}
        dirty={editor.dirty}
        busy={editor.busy}
        failure={editor.failure}
        failureLinks={webhookLinks}
        assist={editor.assist}
        schemaNote={editor.schemaNote}
        examples={examples}
        menu={[...addFile.menu, ...reachability.menu]}
        forecasts={
          forecasts &&
          (editor.hasErrors
            ? { state: "invalid" }
            : { state: "ready", items: forecasts })
        }
        preview={reachability}
        panel={addFile.view && <AddFromFile view={addFile.view} />}
        notice={editor.notice || addFile.notice}
        saveLabel="Create"
        onChange={editor.setText}
        onSave={() => void editor.save()}
      />
    </ToolPane>
  )
}
