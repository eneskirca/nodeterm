import { registerUpdatePrepIpc } from './update-prep'
import { installOpenLinks } from './open-link-wiring'
import { nodetermUrlFromArgv } from '../shared/open-link'
import { createRemoteContextEnsure } from '../core/remote-context-ensure'
import { removeRetiredLiveLinkData } from '../core/retired-data-cleanup'
import { isKnownRemoteCodexAccount } from '../core/remote-ssh/codex-home'
import { createRemoteCodexContext, type RemoteCodexContextTarget } from '../core/remote-ssh/codex-context'
import { subagentReplay } from '../core/subagent-replay'
import { registerAgentStatusSnapshotIpc } from '../core/agent-status-snapshot'
import { grokHomeDir, grokSessionDir, grokSessionsDir } from '../core/agents/grok-paths'
import { join, resolve, posix } from 'path'
import { startSessionNameSweep, displayNodeTitle } from '../core/session-name-sweep'
import { startTriggerService } from '../core/trigger-service'
import { readAgentSessionName, type AgentSessionNameDeps } from '../core/agent-session-name'
import { readFile, readdir as fsReaddir, realpath as fsRealpath, lstat as fsLstat, writeFile as fsWriteFile } from 'fs/promises'
import { existsSync, statSync, openSync, fstatSync, readFileSync, closeSync } from 'fs'
import { homedir, hostname } from 'os'
import { randomUUID } from 'crypto'
import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeImage, Notification, powerMonitor, safeStorage, screen, shell, systemPreferences, webContents } from 'electron'
import { IPC } from '../shared/ipc'

// Debug log ring (issue #78): capture the process console from the first line — a packaged app
// swallows it entirely, and the boot path is where the interesting warnings are. The ring is
// in-memory and redacted at its push boundary; the panel/IPC side is gated on the setting.
const logBuffer = new LogBuffer()
installLogSink(logBuffer)
// Process-death telemetry: a GPU-process crash used to leave
// no trace at all. Registered here, before 'ready', because the GPU process launches during boot
// and can die there. LOG ONLY — Chromium respawns the GPU process itself; see process-health-log.ts.
const childProcessGoneLine = createChildProcessGoneLog()
app.on('child-process-gone', (_event, details) => {
  const { level, msg } = childProcessGoneLine(details)
  console[level](`[process] ${msg}`)
})
import { nativeMux, setNativeWindowsAgentOptIn, useNativeSsh } from '../core/remote-ssh/native/native-runtime'
import { writeFilesToClipboard } from './clipboard-files'
import { writeWindowsFileDrop } from './clipboard-files-win'
import { micConsentDecision, micSettingsUrl } from './mic-consent'
import { pickProjectIcon } from './project-icon-upload'
import { allowGuestNavigation } from './webview-nav'
import { appEntryUrlFor, decideMainFrameNavigation, isSafeExternalUrl } from './navigation-guard'
import { installWebviewZoom } from './webview-zoom'
import { hostOsFromPlatform, sshServerCopy } from '../shared/ssh-server'
import { macTitleBarOptions, trafficLightPositionFor } from './window-chrome'
import { resolveTabBarHeight } from '@shared/window-chrome-metrics'
import { guestContextMenuTemplate } from './webview-context-menu'
import { BrowserControlLedger } from './browser-control-ledger'
import {
  recordOpenProjectGrant,
  isGranted as projectGrantedTo,
  atCap as projectGrantsAtCap,
  clearCaller as clearProjectGrants,
  gateProjectTarget,
  gateOpenProject,
  PROJECT_TARGETABLE_VERBS,
  OPEN_PROJECT_GRANT_CAP
} from '../core/project-grants'
import { BrowserLeaseManager, BrowserSession } from './browser-lease'
import { CdpEventBus, type Sendable } from './browser-actions'
import { RefTable } from './browser-refs'
import {
  driveBrowser,
  resolveBrowserTarget,
  type BrowserResolve,
  type LiveGuest
} from './browser-drive'
import { parseBrowserArgs } from '../core/browser-verb'
import { STRICT_CONTROL_REFUSAL } from '../core/agents/node-identity-policy'
import {
  revokeBrowserNode,
  revokeBrowserByOwner,
  revokeBrowserByProject,
  revokeAllBrowser,
  type RevocationTargets
} from './browser-revocation'
import { registerFsHandlers } from '../core/fs-handlers'
import { TrackpadGestureLedger } from './trackpad-gesture'
import { LogBuffer } from '../core/log-buffer'
import { installLogSink, splitTag } from '../core/log-sink'
import { registerLogHandlers } from '../core/log-handlers'
import {
  registerBrowserGuest,
  type BrowserGuest,
  type BrowserSurfaceKind
} from './browser-guest-registry'
import { appendBoardLogVia, registerBoardLogHandlers, type BoardLogRoute } from '../core/board-log-handlers'
import {
  createDeliveryQueue,
  restoreDeliveryQueue,
  deliverFromControl,
  deliverBoardCommentFromUi,
  deliverStationNotice,
  isDeliverRequest,
  messagingEnabledVia,
  onMessagingAgentEvent,
  ptyPaneProbeDeps,
  setDeliveryQueue,
  type AgentMessagingDeps
} from '../core/agents/agent-messaging'
import { registerStationNoticeIpc, StationNoticeMonitor } from '../core/agents/station-notice'
import {
  StationOutcomeStore,
  clearOutcomesAfterControl,
  handleReportOutcome,
  registerStationOutcomeIpc,
  OUTCOME_FACT
} from '../core/station-outcome-store'
import { DurableFactFile, flushAllDurableFactsSync } from '../core/durable-state'
import { QUEUE_FACT } from '../core/agents/delivery-queue'
import {
  HANDOVER_FACT,
  StationHandoverTracker,
  registerStationHandoverIpc
} from '../core/station-handover'
import { afterSuccessFlagRefusal } from '../shared/station-outcome'
import { stationRecipient } from '../shared/station-notice'
import type { RemoteLogExec } from '../core/board-log'
import type { PtyCreateOptions, TranscriptPresence } from '../shared/types'
import { boardLogRemotePath } from '../core/board-log'
import { PtyManager } from '../core/pty-manager'
import { desktopHeadlessRequest, launchHeadless } from '../core/headless-launch'
import { WorkspaceStore } from '../core/workspace-store'
import type { RemoteNodeInput } from '../core/project-node-append'
import type { CardLabelEdit } from '../core/project-kanban-write'
import { WorkspaceWatcher } from '../core/workspace-watcher'
import { SettingsStore } from '../core/settings-store'
import { registerAgentEnvIpc } from '../core/agent-env-ipc'
import { presenceHub } from '../core/presence/hub'
import { SshStore } from './ssh-store'
import { GitService } from '../core/git-service'
import { ProjectTrustStore } from '../core/project-trust-store'
import { ProjectSetupService } from '../core/project-setup-service'
import {
  makeProjectTrustRequester,
  registerProjectSetupHandlers,
  type ProjectSetupHandlerDeps
} from '../core/project-setup-handlers'
import { registerProjectLaunchInfoHandlers } from '../core/project-launch-info-handlers'
import { registerWorktreeSharedPathsHandlers } from '../core/worktree-shared-paths-handlers'
import { makeProjectSpawnOverrides } from '../core/project-spawn-overrides'
import { makeLocalSetupRunner } from '../core/project-setup-runner-local'
import { makeSshSetupRunner } from './remote-ssh/ssh-setup-runner'
import { createShareTeamHandlers, SHARE_INSTALL_TIMEOUT_MS } from './remote-ssh/share-team'
import { registerShareTeamIpc } from './remote-ssh/share-team-ipc'
import { registerGitHubIntegration } from '../core/github/integration'
import {
  answerGitHubRead,
  GITHUB_READ_VERBS,
  resolveGitHubReadProject
} from '../core/github/control-read'
import { registerBoardDispatchReportIpc } from '../core/board-dispatch-report'
import { releaseOnRendererDeparture } from './renderer-client-release'
import { runGitHubCliCommand } from '../core/github/credentials'
import {
  ElectronGitHubSecretStore,
  ElectronSecretStore,
  registerElectronGitHubControl
} from './github-control'
import {
  migrateLegacyModelGatewayKey,
  MODEL_GATEWAY_SECRET_FILE,
  ModelGatewayCredentialService
} from '../core/model-gateway-credentials'
import {
  claudeAccountEnv,
  generateCommitMessage,
  generateGroupName,
  generateTerminalName
} from '../core/commit-message'
import { initUpdater, type UpdaterHandle } from './updater'
import { requestRendererFlush } from './renderer-flush'
import { configureCheck, fetchCheck, fetchPopupImage } from '../core/check'
import {
  hookServer,
  OPEN_PROJECT_CONTROL_REFUSAL,
  REPORT_ISSUE_CONTROL_REFUSAL,
  GITHUB_READ_CONTROL_REFUSAL
} from '../core/agents/hook-server'
import { reportIssue } from '../core/github/report-issue-service'
import { ReportLedgerStore } from '../core/github/report-ledger'
import { projectCapabilityGrantedFor } from '../shared/project-capability-consent'
import { askpassServer, ensureAskpassScript } from './remote-ssh/ssh-askpass'
import { appSshAgent } from './remote-ssh/ssh-agent'
import {
  localHeldPermissionIo,
  startPendingSweep,
  isValidPendingId,
  syntheticAnsweredEvent
} from '../core/agents/pending-approvals'
import { answerHeldPermission, isStructuredTicket, type HeldPermissionIo } from '../core/agents/permission-decision'
import type { AnswerPermissionPayload } from '../shared/agents/permission-answer'
import { setMainWindow, getMainWindow, sendToMain, closeAction, createCrashReloadPolicy } from './main-window'
import { createChildProcessGoneLog, createHangTracker, formatRenderProcessGone } from './process-health-log'
import { WINDOW_VISIBILITY_EVENTS, windowVisibilitySignal } from './window-visibility'
import {
  detachedProjectIds,
  menuTarget,
  onDetachedChange,
  popoutForProject,
  popoutProjectOf,
  registerPopout,
  saveScopeFor,
  sendToAppWindows,
  windowShowingProject,
  appWindowContents,
  isAppWindow,
  type PopoutWindowLike
} from './popout-windows'
import { popoutHash } from '../shared/popout-window'
import { clearKeyState, keyStateOf, setKeyState } from './window-key-state'
import {
  MENU_ITEM_ID_CLOSE,
  MENU_ITEM_ID_KANBAN,
  MENU_ITEM_ID_MINIMIZE,
  MENU_ITEM_ID_SETTINGS,
  closeStandsDownInTerminal,
  installKeydownIntercepts,
  menuItemIdsToSuspend,
  menuStandsDown,
  navigationClearsRecording,
  policyStandsDown,
  resolveInterceptBindings,
  type KeydownInterceptBindings
} from './keydown-intercept'
import {
  normalizeTerminalShortcutPolicy,
  type TerminalShortcutPolicy
} from '../shared/keybindings'
import {
  initNotchHud,
  applyNotchHudSettings,
  type NotchHudTunables,
  destroyNotchHud,
  notchHudOnAgentEvent,
  notchHudOnContextUpdate,
  assertRegularDockPresence
} from './notch-hud'
import {
  initAgentStatusMirror,
  onMirrorFlush,
  flush as flushAgentStatusMirror,
  recordAgentEvent,
  recordQuestionResult,
  turnInterruptEvent,
  ignoreQuestionHook,
  ackDone,
  recordRawToolEvent,
  recordContextUsage,
  setMirrorSettingsProvider,
  mirrorClaudeSessionIdFlag,
  setMirrorLiveNodesProvider,
  setMirrorUsageProvider,
  buildMirrorUsage,
  onInboxActionable,
  onNodeStateChange,
  onNodeNowChange,
  isEventUnresolved,
  type MirrorSettings,
  setNodeSessionName,
  setNodeHibernated,
  seedNodeIdentities,
  sessionNameSweepEntries,
  nodeState,
  nodeSessionName,
  workingNodes,
  mirrorEntry,
  pendingTicketsFor,
  openAskFor,
  nodesForAgentSession
} from '../core/agent-status-mirror'
import { mirrorCustomAgents } from '../core/mirror-custom-agents'
import { paneOwnerProject } from '../core/agents/pane-ownership'
import { createPushNotify, createLiveUpdatePush } from '../core/push-notify'
import { createGrantsAccessor, type PushGrant } from '../core/push-grants'
import { createRemoteGrantsCache } from '../core/remote-push-grants'
import { applyPhoneReadAck, createAckSweeper, type AckSweepHandlers } from '../core/ack-sweep'
import { createSessionReaper } from '../core/session-budget'
import { initKeepAwake } from './keep-awake'
import type { KeepAwakeTracker } from '../core/keep-awake'
import { startSessionMemoryService, sshScopePredicate } from '../core/session-memory-service'
import { startDevPortsService } from '../core/dev-ports-service'
import { createMemoryPressureMonitor } from '../core/memory-pressure'
import { createPtyPressureMonitor } from '../core/pty-pressure'
import { registerPtmxLimitHandler } from './ptmx-limit'
import { getDeviceId } from '../core/device-id'
import { createPushWebhookClient } from '../core/push-webhook'
import { PUSH_WEBHOOK_DEFAULT_API_BASE } from '../shared/push-webhook'
import { initRemoteStatusPush } from './remote-ssh/remote-status-push'
import { initCanvasSync } from '../core/canvas-sync'
import { retainUntilDismissed } from './notifications'
import { appUserModelIdFor, notificationSettingsTarget } from './app-identity'
import {
  resolveBackgroundOnClose,
  shouldShowBackgroundHint,
  BACKGROUND_HINT,
  BACKGROUND_HINT_MARKER,
  claimOnceMarker
} from './background-mode'
import { createBackgroundTray, type BackgroundTray } from './tray'
import { normalizeUnread, trayIconPath, type TrayState } from './tray-model'
import { planBadge, rasterizeBadge } from './taskbar-badge'
import { createSubagentTail } from '../core/subagent-tail'
import { createCursorSubagentTracker } from '../core/cursor-subagents'
import { ClaudeSubagentLifecycle } from '../core/claude-subagent-lifecycle'
import { claudeSubagentTranscriptPath, isClaudeAgentId } from '../shared/agents/claude-subagents'
import { createContextTail, type TaskNotification } from '../core/context-tail'
import { remoteControlHandler } from '../core/remote-control-scan'
import { registerContextEnsureIpc } from '../core/context-ensure'
import { grokContextParse, GROK_SIGNALS_FILE } from '../core/grok-signals'
import { applyCursorRaw, cursorContextParse, readCursorContextSource, releaseCursorRaw } from '../core/cursor-chat'
import { GROK_CHAT_HISTORY_FILE } from '../core/agents/grok-paths'
import { createGrokSubagentFormatter } from '../core/grok-subagent-format'
import { geminiContextParse } from '../core/gemini-session'
import { antigravityContextParse, rememberAntigravityModel } from '../core/antigravity-session'
import { codexContextParse, codexContextModel } from '../core/codex-session'
import { createCodexSubagentFormatter } from '../core/codex-subagent-format'
import { codexHome } from '../core/usage/codex-usage'
import { isAsyncSubagentLaunch, isCursorPayload, grokRawFields, type NormalizedAgentEvent } from '../shared/agents/normalize'
import { applyGrokHookSession } from '../core/grok-hook-session'
import { agentAccountColor } from '../shared/agents/account-color'
import { capabilityAgentId } from '../shared/agents/config'
import { setRemoteTranscriptReader, TITLE_TAIL_BYTES } from '../core/transcript-reader'
import {
  locateRemoteTranscriptCommand,
  remoteTranscriptRoots
} from '../core/remote-transcript-locate'
import { readChatCatalog, registerChatCatalogIpc, type ChatCatalogDeps } from '../core/chat-catalog'
import { registerRecentConversationsIpc } from '../core/recent-conversations'
import { readChatTranscript, registerTranscriptIpc, type TranscriptIpcDeps } from '../core/transcript-ipc'
import { createReadRemoteGrokChat } from '../core/remote-grok-chat'
import { createHostChat, mirrorChatSendRefusal } from './remote/host-chat'
import type { ChatSendOutcome, HostChatReply, RendererChatStatus } from '../shared/mobile-chat'
import {
  createReadRemotePage,
  locateRemoteTranscriptRef,
  remotePresenceFromLocate,
  remoteTargetForNode,
  forgetLocatedRef,
  rememberHookRef,
  type RemoteRefLookup,
  type RemoteTranscriptRefCache
} from './remote-transcript-page'
import { createReadRemoteCodexPage } from './remote-codex-chat-page'
import { createRemoteContextTail } from './remote-context-tail'
import { createRemoteSubagentTail } from './remote-subagent-tail'
import { remoteFileOver, type RemoteFileRef } from './remote-ssh/remote-file'
import { createRemoteTitleReader } from './remote-title-reader'
import {
  checkMasterArgs,
  childArgs,
  controlPathFor,
  parseRemoteSessionNames,
  remoteListSessionsArgs,
  remotePaneCommandArgs
} from '../core/remote-ssh/control-master'
import { planRemoteWorkspacePoll } from './remote-workspace-poll'
import { planSshPrewarm, runSshPrewarm } from '../core/remote-ssh/ssh-prewarm'
import { sessionName } from '../core/tmux-naming'
import { posixQuote, sshHostKey, type SshConnection } from '../shared/ssh'
import { remoteKillHost } from '../core/pending-remote-kills'
import { buildHandoff, type HandoffRemote } from './handoff'
import { contextLinkShimPath, initContextLink, setNodeTranscript } from '../core/context-link'
import { wireClaudePaneOrigin } from '../core/agents/claude-pane-origin'
import { transcriptPathOf } from '../core/context-link-core'
import { initCanvasControl, canvasControlShimPath } from './canvas-control'
import { DRY_RUN_VERBS, dryRunRequested, dryRunRefusal } from '../shared/control-verbs'
import { browserFlagRefusal, issueFlagRefusal } from '../core/canvas-control-core'
import { afterPrFlagRefusal } from '../shared/pr-wait'
import { arrangeArgsRefusal } from '../shared/arrange-verb'
import { geometryArgsRefusal } from '../shared/geometry-verbs'
import { CONTROL_REQUEST_TIMEOUT_MS } from '../shared/control-confirm'
import { createControlForwarder, type ControlForwardReply } from './control-forward'
import { claimOpenedBrowser } from './browser-open-claim'
import { initTranscriptIndex, searchTranscripts } from '../core/transcript-index'
import { initTelemetry } from './telemetry'
import { initClaudeUsage } from './claude-usage'
import {
  readWindowState,
  resolveWindowBounds,
  trackWindowState,
  writeWindowState
} from './window-state'
import { remoteCodexUsageTargets } from '../core/usage/remote-codex-usage'
import { remoteUsageTargets } from '../core/usage/remote-claude-usage'
import { initLicense, isPremium, getStoredEntitlement, setLicenseNetworkConsent } from '../core/license'
import { initProjectLimit } from '../core/project-limit'
import { readMachineHashResult } from '../core/machine-id'
import { WhisperModelStore } from '../core/speech/whisper-models'
import { SpeechService } from '../core/speech/speech-service'
import { registerSpeechIpc } from '../core/speech/register-ipc'
import { initClaudeAccounts } from './claude-accounts'
import { initCodexAccounts } from './codex-accounts'
import { claudeCliCaps, registerClaudeCliIpc, type ClaudeCliCaps } from '../core/claude-cli'
import type { CodexCliCaps } from '../shared/types'
import { registerGrokCliIpc } from '../core/grok-cli'
import { registerCursorCliIpc } from '../core/cursor-cli'
import { refreshCodexIdentityCaps, registerCodexIdentityIpc } from '../core/codex-identity-caps'
import { codexCliCaps, registerCodexCliIpc } from '../core/codex-cli'
import { registerWallpaperIpc, setWallpaperImageOps, setWallpaperMediaUrl } from '../core/wallpaper'
import { nativeImageWallpaperOps } from './wallpaper-native-image'
import { registerRunConfigIpc, stopAllRunWatches } from '../core/run-service'
import { registerSimulatorIpc, setSimulatorNodeRefusal, shutdownOwnedSimulators, stopAllSimulators } from '../core/simulator/simulator-service'
import { SIMULATOR_SSH_HINT } from '../shared/simulator'
import { stopAllRecordings } from '../core/simulator/simulator-actions'
import {
  bindCodexThreadIdentity,
  setCodexThreadIdentityAuthSecret,
  writeCodexThreadIdentity
} from '../core/codex-identity-proxy'
import { codexThreadExists, startCodexThread } from '../core/codex-session-name'
import { codexUsageAccounts } from '../core/codex-accounts-core'
import { codexHomeFor } from '../core/codex-config-dir'
import { loadOrCreateNodeAuthSecret } from '../core/agents/node-auth-secret'
import { initNodeTokens, refreshNodeTokens } from '../core/agents/node-token-service'
import {
  claudeConfigDirFor,
  linkedClaudeConfigDirs,
  registerClaudeAccountsSource
} from '../core/claude-config-dir'
import {
  isSafeLocalTranscriptPath,
  isSafeRemoteTranscriptPath,
  remoteAccountConfigDirAbs
} from '../core/claude-accounts-core'
import {
  createIntegrationLifecycle,
  detectExistingIntegrations,
  registerIntegrationLifecycle,
  resolveIntegrationConsentAtBoot
} from '../core/agent-integrations'
import { registerIntegrationIpc } from '../core/agent-integrations-ipc'
import { remoteIntegrationPlan } from '../shared/agent-integrations'
import { createPairingService } from './pairing-service'
import {
  initRemoteHost,
  loadOrCreateKeyPair,
  relayAllowed,
  API_BASE as RELAY_API_BASE,
  RELAY_URL
} from './remote/host-service'
import { initStandingHost } from './remote/standing-host'
import { initRelayHost } from './remote/relay-host-service'
import { PIN_ROLES, phonePins, retireLegacyPinFile } from './remote/approved-devices'
import { revokeAllPhones, revokePeerKey } from './remote/peer-revoke'
import { publicKeyToB64, type KeyPair } from './remote/e2ee'
import { popProverFor } from '../core/relay/relay-pop'
import { connectRelayClient, type RelayClientSession } from './remote/relay-client'
import { relayPtyDataKey } from '../shared/relay-pty-channel'
import { decodeOffer } from './remote/pairing'
import { isJoinCode } from '../core/relay/join-code'
import { connectHostedTeam, removeHostedBookmark } from './remote/hosted-join'
import { BookmarkStore, publicBookmark } from './remote/relay-bookmarks'
import { loadOrCreatePeerKeyPair } from './remote/peer-identity'
import { initSshProject, onSshProjectStatus } from './remote-ssh/ssh-project'
import { resyncProjectAgents, RESYNC_TRANSCRIPT_TAIL_BYTES } from './remote-ssh/agent-resync'
import { setGitRemoteResolver, type GitRemoteRef } from '../core/remote-ssh/remote-git'
import { SshFs, sshAppendArgs, sshTailArgs, sshSizeArgs, sshWriteArgs } from './ssh-fs'
import { makeRemoteWorkspaceIO } from './remote-workspace-io'
import {
  registerMediaScheme,
  initMediaProtocol,
  allowMediaPath,
  writeAgentHtml
} from './media-protocol'
import { initPlatform, platform } from '../core/platform'
import { electronPlatform } from './platform-electron'
import { wirePeerRegistry } from './peer-registry'
import { WEBGL_CONTEXT_CAP_DESKTOP } from '../shared/webgl'

// Dev-only: NT_MULTI lets a SECOND instance run (host + client testing on one machine) with an
// isolated userData via NT_USER_DATA — its own device-id/session/license/workspace. Never active
// in packaged builds. Must run before the stores below resolve userData paths.
const NT_MULTI = !app.isPackaged && !!process.env.NT_MULTI
if (NT_MULTI && process.env.NT_USER_DATA) app.setPath('userData', process.env.NT_USER_DATA)

// Raise Chromium's per-page WebGL context cap (default ~16) — a busy canvas wants more
// GPU-rendered terminals than that. The renderer raises its own budget to match at boot
// (main.tsx → setWebglBudget); see src/shared/webgl.ts for the invariant. Must be appended
// before app 'ready' or the switch is silently ignored.
app.commandLine.appendSwitch('max-active-webgl-contexts', String(WEBGL_CONTEXT_CAP_DESKTOP))

// A throwaway NT_MULTI sandbox must not touch the real Keychain. The "node-terminal Safe Storage"
// entry is keyed by the app NAME, which a dev instance shares with the installed app, so every
// launch prompted for the login password and logged a scary os_crypt error when dismissed. The
// mock keychain keeps safeStorage available in-process (no prompt, no error) while storing
// nothing in the OS; the only consumer is the relay identity keypair, which already has a
// documented plaintext fallback. Never set this for a real build: it would silently downgrade
// at-rest encryption of that key.
if (NT_MULTI && process.platform === 'darwin') app.commandLine.appendSwitch('use-mock-keychain')

// First thing in bootstrap: install the Electron CorePlatform so anything in src/core
// (wired in later tasks) can resolve platform() at boot. Placed after the NT_MULTI
// userData override so userDataDir reads the final path; nothing consumes it yet.
// Held: a relay peer's inbound RPC is answered from THIS instance's handler table (corePlatform
// .dispatch / .cast — see platform-electron.ts). `platform()` only exposes the CorePlatform half.
const corePlatform = electronPlatform()
initPlatform(corePlatform)

const settingsStore = new SettingsStore()
// ⌘M / ⌘W are registry commands (`node.toggleMarkdown` / `node.close`), so what the window
// intercepts follows the user's settings. Resolved LAZILY (first keystroke, long after
// `settingsStore.init()` in `whenReady`) rather than at module load, where `get()` would still be
// DEFAULT_SETTINGS and every override would be missed until the next save; recomputed on
// `onChange`, which fires after a successful save. Never per keystroke — sanitize is real work.
const interceptIsMac = process.platform === 'darwin'
let interceptBindings: KeydownInterceptBindings | null = null
const currentInterceptBindings = (): KeydownInterceptBindings =>
  (interceptBindings ??= resolveInterceptBindings(settingsStore.get().keybindings, interceptIsMac))
// The user's terminal-shortcut policy, memoized on exactly the same terms and for exactly the same
// reason as `interceptBindings` above: lazily on first keystroke (module load is before
// `settingsStore.init()`, where every stored value still reads as DEFAULT_SETTINGS), recomputed on
// `onChange`, never per keystroke. Normalized through the shared helper so an unknown value from a
// hand-edited settings.json reads as the default `app-first` — i.e. as "keep intercepting", which
// is the direction that leaves the app working.
// FIRST-READ STALENESS IS BENIGN, and the ordering is what makes it so: `settingsStore.init()` runs
// in `whenReady` well before `createWindow` → `buildAppMenu`, whose trailing `syncMenuForStandDown`
// is the earliest possible read of this memo — so the value it latches is already the user's saved
// policy, never DEFAULT_SETTINGS, and every later change arrives on `onChange`. The memo can
// therefore only ever hold what settings.json says.
let interceptPolicy: TerminalShortcutPolicy | null = null
const currentInterceptPolicy = (): TerminalShortcutPolicy =>
  (interceptPolicy ??= normalizeTerminalShortcutPolicy(settingsStore.get().terminalShortcutPolicy))
settingsStore.onChange((s) => {
  interceptBindings = resolveInterceptBindings(s.keybindings, interceptIsMac)
  interceptPolicy = normalizeTerminalShortcutPolicy(s.terminalShortcutPolicy)
  // A policy flip changes the stood-down answer with no focus event behind it, so the menu leg
  // owes a sync here too. (`buildAppMenu` re-runs on this same hook and syncs at its end, so this
  // is belt-and-braces for the ordering between the two `onChange` subscribers — cheap, and not
  // something to leave to subscriber registration order.)
  syncMenuForStandDown()
})
// TWO bits the RENDERER owns and main only mirrors. Both are module-level `let`s read through a
// closure, exactly like `interceptBindings` above: the window is created later and can be recreated
// (macOS dock reopen), so nothing may capture a value.
//
// 1. `shortcutRecording` — Settings' shortcut recorder is armed: stand every intercept down so the
//    chord the user presses reaches the recorder. Without it, recording ⌘W CLOSES THE SELECTED
//    NODES — a claimed chord never reaches the page, so the recorder's own preventDefault cannot
//    save it. It ALSO drives the menu leg (`menuStandsDown` → `syncMenuForStandDown`, called from
//    this bit's IPC receiver), which is what lets a menu-owned chord — ⌘M, ⌘⇧B, ⌘,, off-mac
//    Ctrl+W — reach the recorder instead of the item that owns it.
// 2. `terminalFocused` — an xterm holds keyboard focus, which under the `terminal-first` policy
//    means the intercepts stand down so the terminal gets the chord. `before-input-event` fires
//    before any renderer handler could answer, so the answer has to be sitting here in advance;
//    `renderer/lib/terminalFocusMirror.ts` keeps it current and change-deduped.
//
// FAIL-SAFE DIRECTION, and it is the same one for both: every uncertainty resolves to `false`
// (intercepts ON — the app as it behaved before either feature). The alternative is ⌘W/⌘M/⌘0
// silently handed back to the application MENU app-wide, with no component left alive to release
// the bit. So EVERY way the page that set one can stop existing owes a clear, and `createWindow`
// wires three — window `closed`, `render-process-gone`, and a main-frame navigation (⌘R). That is
// three known paths, not a proof of exhaustiveness: a fourth would show up as "⌘W stopped working
// after I did X", so add its reset beside the others rather than assuming this list is closed.
// The two bits are cleared TOGETHER, by one function called at all three sites, because they die
// for the same reason (the page is gone) and a reset that remembered only one of them would be
// invisible until a user hit the policy path.
//
// ONE RULE FOR A FOURTH RESET, and it is specific to `terminalFocused`: only clear it where the
// renderer's DOCUMENT is ending. The mirror is change-deduped and never re-asserts — it holds its
// own `last` and reports only on a change — so clearing main's bit under a page that is still
// alive and still focused on its terminal strands the two out of sync (`last === true` there,
// `false` here) with no event that will ever reconcile them, and the policy is dead until the user
// happens to click away and back. The three below are safe precisely because each one means that
// page, and its mirror, are gone. `shortcutRecording` has no such constraint (the recorder
// re-arms), so do not reason about the two bits interchangeably.
// PER WINDOW since pop-out windows (`window-key-state.ts`): each window's intercepts read its own
// bits, and the menu leg reads the FOCUSED app window's (see `syncMenuForStandDown`).
// The main window's renderer id, kept here because `main-window.ts` forgets the window in its own
// `closed` listener, which runs before ours. Only that page listens for `nodeterm://` links.
let mainRendererId: number | null = null
// Each app window's share of the unread badge (see the `appSetBadge` handler). `applyBadge` is
// assigned once the handlers are registered; before that a page cannot have reported anything.
const badgeShareBySender = new Map<number, number>()
let applyBadge = (): void => {}
const clearRendererKeyState = (webContentsId: number): void => {
  clearKeyState(webContentsId)
  // The page that reported this share is gone; a reloaded page reports its own again.
  if (badgeShareBySender.delete(webContentsId)) applyBadge()
  // The same page death ends the `nodeterm://` link listener: hold links again until the next page
  // says it is ready (a link must not be sent into a renderer that is not there to show it). Only
  // the MAIN window's page counts: links are sent to it alone and only it may say `ready`
  // (open-link-wiring.ts), so a pop-out closing or reloading must not hold links for a main
  // window that is still listening.
  if (webContentsId === mainRendererId) openLinks.notReady()
  // The menu leg follows the same state, so it must follow it here too — otherwise a crash or a
  // reload while stood down would leave Window ▸ Minimize disabled with nothing left to re-enable
  // it, i.e. ⌘M dead app-wide. Safe before any window exists: it no-ops without a menu.
  syncMenuForStandDown()
}
const sshStore = new SshStore()
const ptyManager = new PtyManager()
// Dictation: local whisper.cpp models live under userData, one dir per install (same convention
// as the tmux config / scrollback-store). onProgress pushes { id, pct } to the renderer the same
// way agent-status events do (sendToMain — resolves the live window at send time).
const whisperModels = new WhisperModelStore({
  dir: join(app.getPath('userData'), 'speech-models'),
  onProgress: (id, pct) => sendToAppWindows(IPC.speechProgress, { id, pct })
})
const speechService = new SpeechService({ models: whisperModels, isPremium })

// Relay PEER sinks (docs/remote-sessions.md 4b) — the desktop mirror of src/server/index.ts's
// setFlowController / setResyncProvider / onClientGone. Wired at boot, BEFORE any peer can register
// (4c), because a peer that leaves must hand its pty subscriptions back: `unregisterPeerSink` calls
// `onPeerGone` → `dropClient`, and nothing else tells the pty layer that subscriber is gone (a
// vanished peer sends no `pty:kill`) — the pause it owed would freeze the shared terminal for every
// viewer. Inert with zero peers: the registry holds no sink, so none of this ever runs.
// Wired once here — do not double-wire (4b Task 4). A second wirePeerRegistry() call would silently
// overwrite these deps (last write wins), so keep this the sole call site in src/main.
// Releases a departed client's GitHub issue subscriptions (and the 60 s poll they keep alive).
// Relay peers call it from onPeerGone; the app window from releaseOnRendererDeparture.
let dropGitHubClient: ((id: number) => void) | undefined
wirePeerRegistry({
  setFlow: (id, sid, resume, owner) => ptyManager.setFlow(id, sid, resume, owner),
  captureForResync: (sid) => ptyManager.captureForResync(sid),
  onPeerGone: (id) => {
    ptyManager.dropClient(id)
    dropGitHubClient?.(id)
  }
})

// Set once the app window is ready; used by the quit hooks to tear down SSH-project masters and
// (via the closures below) to resolve a live SSH project's ControlMaster for remote workspace IO.
let sshProjectManager: ReturnType<typeof initSshProject> | undefined

// The standalone Codex relay bundle (`out/main/codex-relay.js`, built by scripts/build-codex-relay.mjs
// after electron-vite build), uploaded to a Linux host for managed Codex accounts. Read once, beside
// the main entry so the same `__dirname` resolves in dev and inside a packaged asar. Single-fd read
// (open→fstat→read the SAME descriptor) — no stat-then-read on the path. Empty string on any miss so
// the SSH manager degrades to "no managed Codex runtime" instead of throwing.
let codexRelayBundleCache: string | undefined
async function loadCodexRelayBundle(): Promise<string> {
  if (codexRelayBundleCache !== undefined) return codexRelayBundleCache
  try {
    const fd = openSync(join(__dirname, 'codex-relay.js'), 'r')
    try {
      // fstat the OPEN descriptor (not the path) and read the SAME fd — a regular-file check with no
      // stat-then-read window. A non-regular entry (fifo/dir/device) is treated as "no bundle".
      codexRelayBundleCache = fstatSync(fd).isFile() ? readFileSync(fd, 'utf8') : ''
    } finally {
      closeSync(fd)
    }
  } catch {
    codexRelayBundleCache = ''
  }
  return codexRelayBundleCache
}
// Remote SSH IO for the workspace store: mirrors each SSH project's <remoteCwd>/.nodeterm/project.json
// over that project's live master. Resolves the ref lazily — the manager is created after the window
// is ready — and fails open (no-op) while the project is disconnected.
const workspaceSshFs = new SshFs((args, stdin) =>
  sshProjectManager ? sshProjectManager.sshRun(args, stdin) : Promise.resolve({ code: 1, stdout: '' })
)
const remoteWorkspaceIO = makeRemoteWorkspaceIO(
  (projectId) => sshProjectManager?.refForProject(projectId) ?? null,
  workspaceSshFs,
  // A throttled trailing write that fails after its optimistic ack re-owes the mirror, so the
  // next save retries instead of believing the server file landed.
  (projectId) => workspaceStore.markUnmirrored(projectId)
)
const workspaceStore = new WorkspaceStore(remoteWorkspaceIO)
// Pop-out project windows (docs/popout-windows.md): a save may only write the projects its
// sending WINDOW owns — a pop-out its one project, everything else all but the popped-out ones —
// and a pop-out's save is forwarded to the main window so its serialized copy of that project
// never goes stale (the main window shows a ghosted tab for it and edits nothing).
workspaceStore.setSaveScopeResolver(saveScopeFor)
workspaceStore.onProjectSaved = (_projectId, project, scope) => {
  if (scope?.kind === 'popout') sendToMain(IPC.windowPopoutProjectSaved, project)
}
/** The window that shows the project owning `nodeId` — its pop-out, else the main window. For
 *  every per-node round trip main starts (a control request, a browser popup, a notification
 *  click): the node's canvas is mounted in exactly one window, and only that window can answer. */
const windowForNode = (nodeId: string | undefined): PopoutWindowLike | ReturnType<typeof getMainWindow> => {
  const projectId = nodeId
    ? workspaceStore.persistedCanvases().find((c) => c.nodes.some((n) => n.id === nodeId))?.id
    : undefined
  return windowShowingProject(projectId)
}
// Watch each local ref's project.json for outside edits (git pull, a teammate's commit).
// Self-writes match the store's last-written cache and are ignored. Re-synced after every
// store load/save via onPersist; disposed on quit next to ptyManager.killAll().
const workspaceWatcher = new WorkspaceWatcher({
  paths: () => workspaceStore.localRefPaths(),
  isSelfWrite: (p, c) => workspaceStore.isSelfWrite(p, c),
  onExternalChange: (filePath) => {
    void workspaceStore.readLocalRefByPath(filePath).then((changed) => {
      if (changed) sendToAppWindows(IPC.workspaceExternalChange, changed)
    })
  }
})
workspaceStore.onPersist = () => {
  workspaceWatcher.sync()
  refreshNodeTokens()
}
// "Which host owns this node?", answered WITHOUT a live session — the persisted index, not the
// in-memory `Session`. A delete arrives precisely when there may be nothing attached (an app
// restart, the offscreen release, the park timer, a project that is not even open), and core used
// to read remoteness off the dying session alone: the remote `kill-session` was then skipped in
// silence and the node's `nt-<id>` kept running on the host. See core/remote-end.ts.
//
// Wired here rather than in `ptyManager.init` because it needs BOTH the workspace store and the
// SSH-project manager, and the manager is created much later — `sshProjectManager` is read inside
// the closure, so an early delete simply sees no live master and records the debt.
// The Server Edition wires none: it has no SSH-project manager, so its deletes stay local.
ptyManager.setRemoteNodeOwner((nodeId) => {
  const projectId = workspaceStore.sshProjectIdForNode(nodeId)
  if (!projectId) return null
  // The persisted endpoint is what makes the host NAMEABLE while it is unreachable — without it a
  // debt could not be keyed, and an undeliverable kill would have to be dropped again.
  const server = workspaceStore.projectTargetInfo(projectId)?.ssh?.server
  if (!server) return null
  // The LIVE conn (not the persisted one) when there is a master: it carries this run's pinned
  // agent socket and trust provenance, and it is the same handle `killSessions` runs over.
  const ref = sshProjectManager?.refForProject(projectId)
  return {
    projectId,
    // Host AND port: a debt for this node must be paid to this endpoint, not to another machine
    // that shares its `user@host` behind a different port.
    ...remoteKillHost(ref?.conn ?? server),
    remote: ref ? { conn: ref.conn, controlPath: ref.controlPath } : undefined
  }
})
// The core half of "a remote node is never spawned locally" for a node whose OWN fields do not say
// it is remote (issue #1186): those fields arrive through the SSH project's shared file, which the
// host's desktop also writes. The owning project's index entry is the machine-local fact.
ptyManager.setSshProjectCheck((projectId) => workspaceStore.sshProjectIds().includes(projectId))
// WHERE a phone's relay `pty.attach` runs, and with what env — decided in core
// (`PtyManager.prepareRelayAttach` / `core/relay-attach-plan.ts`) from THIS machine's records, never
// from the phone's words. Before this the relay attach ran `tmux new-session -A` on the LOCAL socket
// for any node id, so an SSH project's node opened on the phone first came up as a local shell in
// this machine's `$HOME`, and a local node created by the phone got no agent/account/cwd env.
// Same late-binding reason as above for `sshProjectManager`: an attach before the manager exists
// sees no master and is refused, never spawned locally.
ptyManager.setRelayNodeResolver({
  placements: (nodeId) => workspaceStore.relayNodePlacements(nodeId),
  refFor: (scopeId) => sshProjectManager?.spawnRefFor(scopeId),
  projectIsRemote: (projectId) => !!workspaceStore.projectTargetInfo(projectId)?.ssh
})
const gitService = new GitService()

// Project setup/archive runner (SDD: 2026-08-19-project-settings-trust). The trust store is keyed
// by LOCATION, never project id (hostile-project-json), so one instance covers every project.
// `readSettings` reuses WorkspaceStore's own resolution instead of re-reading disk. `ProjectSetupService`
// already matches `ProjectSetupHandlerService`'s shape, so it is passed straight through — the
// TRUST boundary (deriving rootPath/ssh/projectName from THIS machine's own index by projectId,
// never the renderer, and re-validating `worktreePath` against the project's actual git worktrees)
// lives centrally in `registerProjectSetupHandlers` itself (project-setup-handlers.ts), shared with
// the Server Edition below instead of re-implemented per shell.
const projectTrustStore = new ProjectTrustStore()
const projectSetupService = new ProjectSetupService({
  trust: projectTrustStore,
  readSettings: (projectId) => workspaceStore.readProjectSettings(projectId),
  runLocal: makeLocalSetupRunner(),
  // The ssh leg streams over the project's LIVE ControlMaster, resolved lazily (the manager is
  // created only once the window is ready) on the FULL endpoint — host+user+port+remoteCwd, not the
  // cwd alone: the default remoteCwd is `~`, and one `user@host` can be several machines on
  // different ports. A project with no matching live connection resolves to null and the runner
  // reports that as a failed run rather than dialing a fresh connection. Server Edition has no
  // ssh-project manager at all, so it wires `runLocal` only and an ssh target there stays
  // `{status:'skipped', reason:'unavailable'}`.
  runSsh: makeSshSetupRunner((endpoint) => sshProjectManager?.refForEndpoint(endpoint) ?? null),
  // The trust prompt goes to THIS window only — never `platform().broadcast`, which also fans out
  // to every relay peer (a paired phone, another desktop). Broadcasting it would hand a guest the
  // shared script bodies (the exact bytes being approved) and put the host's own trust dialog on
  // their screen. Same main-window-only push the ssh passphrase prompt uses; with the window closed
  // (macOS) the prompt is simply not delivered and the run rides out its expiry as `unanswered`,
  // which is the fail-closed direction.
  //
  // With pop-out windows "this window" is the app window the user is in when the prompt is raised
  // (a setup run starts from a worktree created there), else the main window. The dismissal goes
  // to every app window: it names a request id, so a window that never showed it ignores it.
  sendConsent: (channel, payload) => {
    if (channel !== IPC.projectSetupConsentRequest) {
      sendToAppWindows(channel, payload)
      return
    }
    const focused = BrowserWindow.getFocusedWindow()
    if (focused && !focused.isDestroyed() && isAppWindow(focused)) focused.webContents.send(channel, payload)
    else sendToMain(channel, payload)
  }
})
const projectSetupDeps: ProjectSetupHandlerDeps = {
  projectTargetInfo: (projectId) => workspaceStore.projectTargetInfo(projectId),
  worktreeList: (repoPath) => gitService.worktreeList(repoPath)
}
registerProjectSetupHandlers(corePlatform, projectSetupService, projectSetupDeps)
// `worktree:materialize-shared` — same sibling-registrar shape and the SAME trust boundary as the
// setup runner (rootPath/ssh derived from THIS process's index by projectId, `worktreePath`
// re-validated against the project's actual git worktrees); the sharedPaths LIST is read here by
// projectId, never taken off the wire. Reuses the very `projectTargetInfo`/`worktreeList` the setup
// deps already carry, plus the store's own settings resolution.
registerWorktreeSharedPathsHandlers(corePlatform, {
  readSettings: (projectId) => workspaceStore.readProjectSettings(projectId),
  targetInfo: projectSetupDeps.projectTargetInfo,
  worktreeList: projectSetupDeps.worktreeList
})
// `project-settings:launch-info` — a sibling registrar (not a widening of
// WorkspaceStore.registerIpc()) sharing the trust store constructed above.
registerProjectLaunchInfoHandlers(corePlatform, workspaceStore, projectTrustStore)
// The SAME settings + trust pieces, aimed at the SPAWN (consumption Task 4): a session opened for a
// project gets that project's env and terminal program, with the shared half admitted only by the
// trust verdict `launch-info` reports from. `requestTrust` reuses the very requester the
// `projectSetupRequestTrust` channel uses, so a spawn that refuses a shared value raises exactly the
// dialog the renderer's own ask would — single-flighted inside `ensureFamilyTrusted`, so five nodes
// launching at once raise one. Wired here (not in `ptyManager.init`) so both shells can call it
// wherever their stores happen to be constructed.
ptyManager.setProjectSpawnOverrides(
  makeProjectSpawnOverrides({
    readSettings: (projectId) => workspaceStore.readProjectSettings(projectId),
    targetInfo: (projectId) => workspaceStore.projectTargetInfo(projectId),
    trust: projectTrustStore,
    requestTrust: makeProjectTrustRequester(projectSetupService, projectSetupDeps)
  })
)

// Markers delimiting the `projects.list` relay blob. The iOS client splits on these exact
// strings to recover [workspace.json | newline-joined tmux session names | agent-status.json],
// matching the SSH browse pipeline it already uses — keep them in sync with NodetermProjects.swift.
const NT_PROJECTS_MARK = '--NT-PROJECTS-SPLIT--'
const NT_STATUS_MARK = '--NT-STATUS-SPLIT--'

/**
 * Build the marker-delimited projects blob served over the relay's `projects.list` RPC. Reads the
 * same files the SSH browse path reads locally on the host (no SSH): `workspace.json` +
 * `agent-status.json` under userData, plus the live nodeterm tmux session names. Every read is
 * best-effort (missing files degrade to an empty section) so this never throws.
 */
async function listProjectsOutput(): Promise<string> {
  const dir = app.getPath('userData')
  // Serve the ASSEMBLED v2-shaped workspace, never the raw workspace.json. Post-migration the file
  // is a v3 index ({version:3, entries:[…]}) whose local-ref entries hold no node data at all — the
  // paired iOS client decodes `{ projects: [Project] }`, so a raw v3 file lists zero projects.
  // load() re-reads each ref's .nodeterm/project.json and returns {version:2, projects:[…]}; it is
  // idempotent (and re-syncs the watcher via onPersist), so calling it here is safe.
  const workspace = await workspaceStore
    // Read-only: a phone listing projects mid git-merge must NOT sideline a conflict-marked
    // project.json to `.corrupt-<ts>` (the probe/watcher-path fix); sideline is boot/renderer-only.
    .load({ sideline: false })
    .then((w) => JSON.stringify(w))
    .catch(() => '')
  const status = await readFile(join(dir, 'agent-status.json'), 'utf8').catch(() => '')
  const sessions = (await ptyManager.listNodetermSessions().catch(() => [])).join('\n')
  return `${workspace}\n${NT_PROJECTS_MARK}\n${sessions}\n${NT_STATUS_MARK}\n${status}`
}

// Remote git routing is scoped to the ACTIVE project only (set via `git:set-active-remote`).
// A global cwd-keyed match would misroute when two SSH projects share a remote path, or when a
// LOCAL project's cwd equals a connected SSH project's remoteCwd. The renderer drives this on every
// project switch: the active SSH project's ref, or null for a local project (→ all git runs local).
let activeRemote: { cwd: string; ref: GitRemoteRef } | null = null

// The single app window is tracked in ./main-window (setMainWindow/getMainWindow) and
// resolved AT SEND TIME everywhere — a closure-captured window goes stale after the
// macOS close→dock-reopen cycle and silently swallows every send.
// True from the first before-quit on: lets window close-events through (see hide-on-close).
let quitting = false

// Confirm-before-quit gate. Set once the user has answered "Quit" in the dialog below, or when
// a quit is app-initiated rather than user-initiated (auto-update restart) and should not be
// interrupted by a prompt for a decision already made. `pending` dedupes concurrent triggers
// (shortcut + menu + window-close firing in the same tick) into a single dialog.
let quitConfirmed = false
let skipQuitConfirmation = false
let quitConfirmationPending = false

/** Resolves true once quitting may proceed. Shows a native confirm dialog (all platforms) on
 * first call; a Quit answer is remembered so the re-issued app.quit() below is not re-prompted.
 * Read at ASK TIME, not captured: the Settings toggle must apply to the very next ⌘Q. */
function confirmQuit(parentWin: BrowserWindow | null): Promise<boolean> {
  if (!settingsStore.get().confirmBeforeQuit) return Promise.resolve(true)
  if (quitConfirmed || skipQuitConfirmation) return Promise.resolve(true)
  if (quitConfirmationPending) return Promise.resolve(false)
  quitConfirmationPending = true
  const opts = {
    type: 'question' as const,
    buttons: ['Cancel', 'Quit'],
    defaultId: 0,
    cancelId: 0,
    title: 'Quit nodeterm?',
    message: 'Quit nodeterm?',
    detail: 'Terminal sessions keep running in the background and will still be here next time you open nodeterm.'
  }
  // Off macOS a background-mode window may be HIDDEN (tray Quit): a dialog parented to it would be
  // modal to an invisible window, so it is shown unparented there. macOS keeps its sheet as before.
  const parentUsable =
    !!parentWin && !parentWin.isDestroyed() && (process.platform === 'darwin' || parentWin.isVisible())
  const p = parentUsable && parentWin ? dialog.showMessageBox(parentWin, opts) : dialog.showMessageBox(opts)
  return p.then(({ response }) => {
    quitConfirmationPending = false
    const confirmed = response === 1
    if (confirmed) quitConfirmed = true
    return confirmed
  })
}

// Windows/Linux background mode (src/main/background-mode.ts): with it on, closing the window hides
// it to a notification-area tray instead of quitting, so the phone relay host, hook server,
// notifications and updater keep running — what the Dock does for macOS. The tray exists exactly
// while the mode resolves on (`syncBackgroundTray`, on boot + every settings change) and is torn
// down in before-quit. Its state is fed from facts main already holds — the unread count the
// renderer sends for the badge, and the phone-access setting — never from the hook-event stream.
let backgroundTray: BackgroundTray | undefined
const trayState: TrayState = { unread: 0, phoneAccess: false, updateReady: null }
// The updater's guarded restart path, for the tray's "Restart to update" item (set in whenReady).
let updater: UpdaterHandle | undefined

/** Hide-on-close is in force off macOS only while the tray actually exists: a tray that failed to
 *  construct must not turn the window's × into a hide with no way back. */
function backgroundOnCloseActive(): boolean {
  return process.platform !== 'darwin' && !!backgroundTray
}

function showMainWindowFromBackground(): void {
  const w = getMainWindow()
  if (w) {
    if (w.isMinimized()) w.restore()
    w.show()
    w.focus()
  } else if (BrowserWindow.getAllWindows().length === 0) {
    createWindow()
  }
}

function syncBackgroundTray(): void {
  const s = settingsStore.get()
  trayState.phoneAccess = !!s.phoneAccessEnabled
  const want = !quitting && resolveBackgroundOnClose(s.runInBackgroundOnClose, process.platform)
  if (!want) {
    backgroundTray?.destroy()
    backgroundTray = undefined
    return
  }
  if (backgroundTray) {
    backgroundTray.update({ ...trayState })
    return
  }
  try {
    backgroundTray = createBackgroundTray({
      iconPath: trayIconPath({
        isPackaged: app.isPackaged,
        resourcesPath: process.resourcesPath,
        devBuildDir: join(__dirname, '../../build'),
        join
      }),
      initial: { ...trayState },
      // Quit is the ordinary app.quit(): before-quit (and its confirm dialog) runs exactly as for
      // Ctrl+Q. `quitting` is NOT set here — a cancelled confirm must leave the × hiding again.
      onAction: (action) =>
        action === 'open'
          ? showMainWindowFromBackground()
          : action === 'restart-update'
            ? updater?.restartToUpdate()
            : app.quit()
    })
  } catch (e) {
    console.warn('[tray] could not create the notification-area icon; window close will quit', e)
    backgroundTray = undefined
  }
}

/** The window was just hidden into the tray: tell the user once per install that the app is still
 *  running (on Windows a vanished window otherwise reads as "it quit"). */
function noteBackgroundHide(): void {
  // Policy first (platform + background mode), then claim the marker with ONE exclusive create —
  // no exists-check followed by a separate write (see claimOnceMarker).
  if (!shouldShowBackgroundHint({ platform: process.platform, backgroundOnClose: backgroundOnCloseActive(), alreadyShown: false })) return
  const claim = claimOnceMarker(join(app.getPath('userData'), BACKGROUND_HINT_MARKER), new Date().toISOString())
  if (claim === 'already') return
  if (claim === 'failed') console.warn('[tray] could not record the background hint marker')
  if (!Notification.isSupported()) return
  const n = new Notification({ title: BACKGROUND_HINT.title, body: BACKGROUND_HINT.body })
  n.on('click', showMainWindowFromBackground)
  retainUntilDismissed(n)
  n.show()
}

// Keep-awake tracker (created in whenReady next to the notch HUD, disposed in before-quit).
let keepAwake: KeepAwakeTracker | undefined

// Browser <webview> guest webContents id → the browser node (and which of its two surfaces) it
// belongs to. Used today for new-window capture; every entry is proven to BE a <webview> before it
// lands here — see `registerBrowserGuest`.
const browserGuests = new Map<number, BrowserGuest>()

// Node → live tail bookkeeping, so closing a node (× → pty:destroy) releases its file tailers.
// Without this, a node closed mid-run never emits SessionEnd/PostToolUse, so context-tail (1s
// poll) and subagent-tail (400ms poll) would keep stat/read-ing forever. Keyed by node id.
// nodeId → the agent session id of whichever hook-capable CLI runs in that node (claude's, and
// since the grok branch in the raw listener, grok's).
const nodeContextSession = new Map<string, string>()
const nodeSubagents = new Map<string, Set<string>>() // nodeId → active subagent tool_use_ids

// Windows toast identity, BEFORE any Notification and before ready (src/main/app-identity.ts):
// without it Electron's generated `electron.app.<name>` id matches no Start-menu shortcut and
// toasts are dropped or mis-attributed — silently. Null (no call) on macOS/Linux.
{
  const aumid = appUserModelIdFor({ platform: process.platform, isPackaged: app.isPackaged, execPath: process.execPath })
  if (aumid) app.setAppUserModelId(aumid)
}

// Enforce a single instance. A second instance would re-attach every node's tmux session
// (`new-session -A -D`), whose `-D` detaches the first instance's clients — leaving
// "[detached (from session ...)]" dead terminals. Bail out and focus the existing window
// instead. (This guards against a stray real GUI launch.)
const gotSingleInstanceLock = NT_MULTI || app.requestSingleInstanceLock()

/** Bring the window forward because the USER launched us again: a second launch, or a click on a
 *  `nodeterm://` link (which reaches us as a second launch on Windows/Linux, `open-url` on macOS).
 *  The one raise both share — see window-raise.guard.test.ts. */
function raiseForUserLaunch(): void {
  const win = getMainWindow()
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

// `nodeterm://` links (main/open-link.ts). Created before `ready` so a link that cold-starts the app
// is held until the renderer says it is listening. NT_MULTI dev sandboxes take links only when
// asked (NODETERM_DEV_PROTOCOL=1, for a live test beside the installed app) and never register the
// scheme: it belongs to the real app.
const openLinks = installOpenLinks({
  userDataDir: () => app.getPath('userData'),
  indexEntries: () => workspaceStore.linkProjectEntries(),
  loadIndex: () => workspaceStore.load({ sideline: false }),
  raise: raiseForUserLaunch,
  enabled: () => settingsStore.get().allowOpenLinks === true
})
const linksEnabled = !NT_MULTI || process.env.NODETERM_DEV_PROTOCOL === '1'
if (linksEnabled) {
  // macOS delivers a clicked link as `open-url`, including the one that launched the app — which
  // is why the listener goes on in `will-finish-launching`, before `ready`.
  app.on('will-finish-launching', () => {
    app.on('open-url', (event, url) => {
      event.preventDefault()
      openLinks.receive(url)
    })
  })
  // Windows/Linux: the link that launched us is on our own argv.
  const coldLink = nodetermUrlFromArgv(process.argv)
  if (coldLink) openLinks.receive(coldLink)
  // Register as the scheme's handler. A packaged build always; a dev run only when asked
  // (NODETERM_DEV_PROTOCOL=1), because registering the bare Electron binary would take the scheme
  // away from the installed app until it next launches.
  if (app.isPackaged) {
    app.setAsDefaultProtocolClient('nodeterm')
  } else if (!NT_MULTI && process.env.NODETERM_DEV_PROTOCOL === '1' && process.argv[1]) {
    app.setAsDefaultProtocolClient('nodeterm', process.execPath, [resolve(process.argv[1])])
  }
}

if (!gotSingleInstanceLock) {
  app.quit()
} else {
  app.on('second-instance', (_event, argv) => {
    // Windows/Linux: a link clicked while we run starts a second instance carrying it. The link
    // service raises the window itself when it has something to show, so a rate-limited link (or
    // one while links are off) does not pull the window forward.
    const url = nodetermUrlFromArgv(argv)
    if (url && linksEnabled) {
      openLinks.receive(url)
      return
    }
    if (!url) raiseForUserLaunch()
  })
}

// Declare the nt-media:// scheme privileged BEFORE the app is ready (required by Electron).
// The actual request handler is installed post-ready via initMediaProtocol().
registerMediaScheme()

// Raise the soft file-descriptor limit (macOS/Linux; no-op elsewhere). macOS launches GUI apps
// with a soft limit of 256, which a canvas full of terminals genuinely needs to exceed: every
// attached PTY holds a master fd here, plus hook-server sockets and transcript tails. 256 was
// hit in the field (posix_spawnp failures with ~34 terminals in one project).
if (process.platform !== 'win32' && typeof process.setFdLimit === 'function') {
  try {
    process.setFdLimit(8192)
  } catch (e) {
    console.warn('[main] could not raise fd limit', e)
  }
}

/**
 * Build the native application menu. The View submenu is the home of the Snap-to-Grid mode
 * toggle (with a real native checkmark — `checked` reflects `settings.autoAlignGrid`), plus Fit
 * View and the Kanban / Canvas view toggle. Menu clicks send IPC to the renderer, which owns the
 * canvas state.
 *
 * Rebuilt on every settings change (see the `settingsStore.onChange` hook in `whenReady`) so the
 * Snap-to-Grid checkmark and the Kanban/Canvas label stay live — the renderer is the sole settings
 * writer, so a change persists through `settingsStore` and fires this rebuild. No reverse IPC.
 */
function buildAppMenu(win: BrowserWindow): void {
  const isMac = process.platform === 'darwin'
  const s = settingsStore.get()
  const send = (channel: string): void => {
    // Resolved at CLICK time: the focused app window, a pop-out included (menuTarget).
    const target = menuTarget(BrowserWindow.getFocusedWindow(), win)
    if (!target.isDestroyed()) target.webContents.send(channel)
  }
  // ONE object, placed into BOTH templates below (mac's app menu, off-mac's own `Settings` menu),
  // so `MENU_ITEM_ID_SETTINGS` resolves on every platform — which is why `menuItemIdsToSuspend`
  // lists it unconditionally. ⌘, is an ordinary registry command (`app.settings`), not an
  // intercepted chord: the menu just takes it above the page, and disabling this item under the
  // stand-down is the only way it can reach a focused terminal.
  const settingsItem: Electron.MenuItemConstructorOptions = {
    id: MENU_ITEM_ID_SETTINGS,
    label: isMac ? 'Settings…' : 'Settings',
    accelerator: 'CmdOrCtrl+,',
    click: () => send(IPC.appOpenSettings)
  }
  // The kanban toggle's label depends on which view is active. The renderer owns that state; main
  // can't read it, so the label is generic and the renderer's handler decides direction. (A live
  // label would need a reverse-IPC the renderer drives on toggle — out of scope for this change.)
  const viewSubmenu: Electron.MenuItemConstructorOptions[] = [
    // Restored from Electron's default View menu, which the custom menu replaced. Reloading the
    // renderer is a real recovery lever and safe here: the tmux sessions live in the MAIN process,
    // so a reload only re-hydrates the canvas from the workspace store — it never drops a session
    // (same path the crash-reload policy uses). No interceptor claims ⌘R, so the accelerator is
    // honest (unlike ⌘0, which `installKeydownIntercepts` owns for zoom-to-100%).
    //
    // These two carry NO id and are the NAMED EXCEPTION to the stand-down (see
    // `menuItemIdsToSuspend`): ⌘R / ⌘⇧R keep working over a focused terminal under terminal-first,
    // because a renderer wedged badly enough to stop dispatching keys is exactly when the user
    // needs the lever — and the reload is also what resets `terminalFocused` / `shortcutRecording`
    // in main. Do not "complete" the suspend list with them.
    { role: 'reload' },
    { role: 'forceReload' },
    { role: 'toggleDevTools' },
    { type: 'separator' },
    {
      label: 'Snap to Grid',
      type: 'checkbox',
      checked: s.autoAlignGrid === true,
      click: () => send(IPC.appToggleAutoAlign)
    },
    {
      // No accelerator: `installKeydownIntercepts` already claims ⌘0 for zoom-to-100% before the
      // renderer sees it, so labelling this item "⌘0" would show a shortcut that does something
      // else. The item stays click-only; the renderer's own Shift+1 chord is the keyboard route to
      // Fit View.
      label: 'Fit View',
      click: () => send(IPC.appFitView)
    },
    {
      // `viewSubmenu` goes into BOTH templates, so this id resolves on every platform (the same
      // reason `menuItemIdsToSuspend` lists it unconditionally). ⌘⇧B is a registry command
      // (`view.kanbanToggle`) the menu happens to own above the page; suspending the item is what
      // lets a terminal-first user's ⌘⇧B reach the shell like every other chord.
      id: MENU_ITEM_ID_KANBAN,
      label: 'Toggle Kanban Board',
      accelerator: 'CmdOrCtrl+Shift+B',
      click: () => send(IPC.appToggleKanban)
    },
    { type: 'separator' },
    // Also restored from the default menu: Enter Full Screen (Ctrl+⌘F on mac, F11 on Linux).
    { role: 'togglefullscreen' }
  ]
  const template: Electron.MenuItemConstructorOptions[] = isMac
    ? [
        {
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            settingsItem,
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' }
          ]
        },
        {
          label: 'Edit',
          submenu: [
            { role: 'undo' },
            { role: 'redo' },
            { type: 'separator' },
            { role: 'cut' },
            { role: 'copy' },
            { role: 'paste' },
            { role: 'pasteAndMatchStyle' },
            { role: 'delete' },
            { role: 'selectAll' }
          ]
        },
        { label: 'View', submenu: viewSubmenu },
        {
          label: 'Window',
          // `id` on minimize: `syncMenuForStandDown` disables it while EITHER stand-down is in
          // effect — a terminal focused under terminal-first, or an armed shortcut recorder — so
          // ⌘M falls through to the terminal, or to the recorder, instead of minimizing the
          // window. mac has no `{role:'close'}` here at all — which is why the intercept is ⌘W's
          // only handler on mac.
          submenu: [
            { role: 'minimize', id: MENU_ITEM_ID_MINIMIZE },
            { role: 'zoom' },
            { type: 'separator' },
            { role: 'front' }
          ]
        }
      ]
    : [
        { label: 'File', submenu: [{ role: 'quit' }] },
        {
          label: 'Edit',
          submenu: [
            { role: 'undo' },
            { role: 'redo' },
            { type: 'separator' },
            { role: 'cut' },
            { role: 'copy' },
            { role: 'paste' },
            { role: 'delete' },
            { role: 'selectAll' }
          ]
        },
        { label: 'View', submenu: viewSubmenu },
        { label: 'Settings', submenu: [settingsItem] },
        // Both ids matter off-mac: `{role:'close'}` owns Ctrl+W here, which is readline's kill-word
        // in a terminal — a stand-down that left it enabled would CLOSE the window on a keystroke
        // a terminal-first user meant for their shell.
        {
          label: 'Window',
          submenu: [
            { role: 'minimize', id: MENU_ITEM_ID_MINIMIZE },
            { role: 'close', id: MENU_ITEM_ID_CLOSE }
          ]
        }
      ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
  // A REBUILD resets every item to `enabled: true`, and this function runs on every settings
  // change — so without this line, a terminal-first user with a terminal focused would have ⌘M
  // silently start minimizing again the moment they toggled any unrelated setting. The sync is
  // idempotent and cheap; it belongs at the end of every path that installs a menu, not only at
  // the paths where the stand-down state changes.
  syncMenuForStandDown()
}

/**
 * Enable/disable the menu items whose ACCELERATORS would otherwise beat a stand-down.
 *
 * **Two stand-downs share this leg**, composed by `menuStandsDown(shortcutRecording, policy,
 * terminalFocused)`: the terminal-first policy (below) and an armed Settings shortcut RECORDER.
 * The recorder needs it for the same structural reason and a different destination — a menu
 * accelerator is handled above the page, so while it was armed ⌘M minimized the window, ⌘⇧B opened
 * the kanban board behind the dialog and ⌘, re-opened Settings, none of them recordable. With the
 * items suspended those chords reach the recorder. **Reload is still not among them** (see below),
 * so ⌘R / ⌘⇧R remain unrecordable by design. The two INTERCEPT thunks stay independent parameters
 * on `installKeydownIntercepts`; only this single `enabled` boolean ORs them.
 *
 * `installKeydownIntercepts` standing down means only that main stops calling `preventDefault` —
 * the key then reaches the page, and if the page ignores it, the MENU, which is handled above the
 * page either way. So under `terminal-first` with a terminal focused, ⌘M would still hit
 * `{role:'minimize'}` and (Windows/Linux) Ctrl+W would still hit `{role:'close'}` — the latter
 * closing the window on what a terminal user means as readline's kill-word, i.e. strictly worse
 * than not having the policy at all. Disabling the item suppresses its accelerator, so the chord
 * falls through: page → the renderer's dispatcher (terminal context under terminal-first, where
 * nothing matches) → xterm → the PTY. That is what makes "everything reaches the shell" true for
 * ⌘M and Ctrl+W too, not just for ⌘0 and mac's ⌘W.
 *
 * The list is `menuItemIdsToSuspend` and it also carries **Toggle Kanban Board (⌘⇧B)** and
 * **Settings (⌘,)** on every platform. Those two are not intercepted chords at all — they are
 * ordinary registry commands the menu simply takes above the page, which is why the dispatcher
 * never sees them and could not stand them down itself. **Reload (⌘R / ⌘⇧R) is the named
 * exception** and stays live while stood down; see `menuItemIdsToSuspend`'s comment for why.
 *
 * Called from every place the composed answer can change — the `ui:terminal-focus` receiver, the
 * `ui:shortcut-recording` receiver (the recorder arms and disarms once per chord the user records),
 * the policy recompute in `settingsStore.onChange`, `clearRendererKeyState` (which clears BOTH
 * bits), and the end of `buildAppMenu` (a rebuild resets `enabled`). NEVER per keystroke: this is a
 * menu mutation, and `before-input-event` is the one path in the app where work is measured in
 * keystrokes.
 *
 * FAIL-SAFE: a missing menu, or an item id that no longer resolves, does nothing at all. That
 * leaves the pre-feature behaviour (menu enabled, intercepts deciding), which is the direction
 * where the app still works — the cost is that a silent id drift is invisible, which is why both
 * sides of the lookup use the same exported constants rather than string literals.
 *
 * KNOWN COST, deliberate: while either stand-down holds, every suspended item — Window ▸ Minimize,
 * View ▸ Toggle Kanban Board, Settings, and off-mac Window ▸ Close — is greyed out to the MOUSE as
 * well. They re-enable the moment focus leaves the terminal, or the recorder disarms (and the
 * traffic-light button is unaffected), so this is a visible but self-healing trade. The alternative
 * — rebuilding the whole menu without those accelerators on every focus change — costs a menu
 * rebuild per click between the canvas and a terminal, and closes any menu the user has open. For
 * the recorder the trade is smaller still: the greyed items sit behind a modal dialog the user
 * opened to record a chord, and the alternative was four chords they could not bind at all.
 *
 * UNTESTED, and here is why: this is Electron menu mutation reached through the module-level
 * `Menu` singleton inside `src/main/index.ts`, which no test imports (the same gap the intercept
 * WIRING has — see `keydown-intercept.ts`'s header on why the decision lives in a pure module).
 * The testable parts were extracted: `menuStandsDown` (the composed state) over `policyStandsDown`
 * (the policy half) and `menuItemIdsToSuspend` (the list, including the mac/non-mac asymmetry), all
 * pinned in `keydown-intercept.test.ts`.
 */
function syncMenuForStandDown(): void {
  const menu = Menu.getApplicationMenu()
  if (!menu) return
  // The menu is one per app, so it follows the window the user is in (the focused app window, else
  // the main window) — the same resolution menu clicks use (`menuTarget`).
  const main = getMainWindow() as unknown as BrowserWindow | null
  const target = main ? menuTarget(BrowserWindow.getFocusedWindow(), main) : null
  const { shortcutRecording, terminalFocused } = keyStateOf(
    target && !target.isDestroyed() ? target.webContents.id : null
  )
  const enabled = !menuStandsDown(shortcutRecording, currentInterceptPolicy(), terminalFocused)
  for (const id of menuItemIdsToSuspend(interceptIsMac)) {
    const item = menu.getMenuItemById(id)
    if (item) item.enabled = enabled
  }
  // The CLOSE item's extra, policy-independent stand-down (issue #383): off-mac its role owns the
  // Ctrl+W accelerator above the page, and while a terminal has focus that keystroke is readline's
  // kill-word. Applied ON TOP of the shared suspension — the item must never be MORE enabled than
  // the shared rule says. Mac has no close item in the template, so the lookup is null there and
  // this is a no-op by construction.
  if (closeStandsDownInTerminal(interceptIsMac, terminalFocused)) {
    const close = menu.getMenuItemById(MENU_ITEM_ID_CLOSE)
    if (close) close.enabled = false
  }
}

/** The macOS trackpad-vs-mouse ledger for one window (see the comment at its call in
 *  `createWindow`). Shared with pop-out windows: their canvas routes the wheel the same way. */
function attachTrackpadGestureLedger(win: BrowserWindow): void {
  // Attached on macOS ONLY (issue #535; pinned at source level by trackpad-gesture.test.ts).
  if (process.platform === 'darwin') {
    const trackpadLedger = new TrackpadGestureLedger()
    const sendGesture = (active: boolean): void => {
      if (!win.isDestroyed()) win.webContents.send(IPC.canvasTrackpadGesture, active)
    }
    win.webContents.on('input-event', (_event, input) => {
      const active = trackpadLedger.observe(input.type)
      if (active !== null) sendGesture(active)
    })
    // A gesture cannot survive a focus loss, and an End that never arrives (⌘Tab / hide / minimize
    // mid-scroll) would otherwise leave the ledger stuck open for the life of the window — with
    // wheel zoom silently dead until restart. `reset()` reports whether anything was actually
    // open, so an ordinary blur between gestures sends nothing.
    win.on('blur', () => {
      if (trackpadLedger.reset()) sendGesture(false)
    })
  }
}

/** The renderer's own preferences: one definition for the main window and every pop-out, so a
 *  pop-out can never be a less locked-down page than the main window. */
function rendererWebPreferences(): Electron.WebPreferences {
  return {
    preload: join(__dirname, '../preload/index.js'),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: false,
    // Enables the <webview> tag used by WebNode (embedded content stays locked down —
    // no nodeintegration is set on the webview element itself).
    webviewTag: true,
    // Chromium's built-in PDF viewer is gated behind `plugins`, and without it an EditorNode
    // showing a .pdf renders nothing at all. This is not the old NPAPI/Flash surface (that is
    // long gone from Chromium) — in a current Electron the only thing it turns on is the PDF
    // viewer. The browser (Server Edition) needs no equivalent: it has the viewer already.
    plugins: true
  }
}

/** Linux gets its window/taskbar icon from the bundled png (no app bundle supplies one there);
 *  mac/win are untouched — an icon would do nothing useful and could clobber the bundled .icns. */
function linuxWindowIcon(): string | undefined {
  if (process.platform !== 'linux') return undefined
  return app.isPackaged ? join(process.resourcesPath, 'icon.png') : join(__dirname, '../../build/icon.png')
}

/** Lock every window to the app's own origin: external links go to the system browser, a
 *  top-level navigation away from the app is refused (defense in depth), popups are denied. */
const rendererIndexPath = join(__dirname, '../renderer/index.html')

function lockNavigationToApp(win: BrowserWindow): void {
  // Open external links in the system browser — only safe schemes (no file://, no custom
  // protocol handlers). Reachable from remotely-fetched announcement URLs and rendered
  // markdown links, so the allowlist mirrors the shellOpenExternal IPC handler.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })

  // Main-frame navigation is allowed ONLY back to the entry document (reload / dev HMR); a safe
  // external URL goes to the OS; everything else is blocked. "Any file://" used to be allowed, and
  // a relative link in rendered markdown resolved to another file:// path and wiped the canvas —
  // policy + reasoning in navigation-guard.ts.
  const appEntryUrl = appEntryUrlFor(process.env['ELECTRON_RENDERER_URL'], rendererIndexPath)
  win.webContents.on('will-navigate', (e, url) => {
    const decision = decideMainFrameNavigation(url, appEntryUrl)
    if (decision === 'allow') return
    e.preventDefault()
    if (decision === 'external') void shell.openExternal(url)
  })
}

/**
 * A pop-out asked to save before it closes: main sends `window:popout-flush`, the renderer
 * commits its canvas + saves and answers `window:popout-flushed`. Bounded, because a renderer that
 * is wedged (or already gone) must not hold the window open — the ack means "you may close me",
 * and a save that did not land is the same debounced-autosave exposure the main window has on
 * quit. Keyed by webContents id so two pop-outs closing at once cannot answer for each other.
 */
const POPOUT_FLUSH_TIMEOUT_MS = 2500
const pendingPopoutFlush = new Map<number, () => void>()
function requestPopoutFlush(win: BrowserWindow): Promise<void> {
  return new Promise((resolve) => {
    const id = win.webContents.id
    const done = (): void => {
      clearTimeout(timer)
      pendingPopoutFlush.delete(id)
      resolve()
    }
    const timer = setTimeout(done, POPOUT_FLUSH_TIMEOUT_MS)
    pendingPopoutFlush.set(id, done)
    win.webContents.send(IPC.windowPopoutFlush)
  })
}

/** Ask EVERY app window's renderer to write its pending canvas edits (quit, restart-to-update).
 *  Each window saves only what it owns (`saveScopeFor`), so flushing the main window alone left a
 *  pop-out's last debounce of edits behind. Each request is capped and never rejects. */
function flushAppRenderers(): Promise<unknown> {
  return Promise.all(appWindowContents().map((wc) => requestRendererFlush(wc, ipcMain)))
}

/** Bring a pop-out to the front. Every caller is a CLICK — the ghosted tab, a sidebar row, a
 *  notification (see window-raise.guard.test.ts, which counts these). */
function raisePopout(win: PopoutWindowLike): void {
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/**
 * A pop-out project window: the same renderer, loaded with `#popout=<id>` so it boots as that
 * one project (docs/popout-windows.md). It is a full app window — same preload, same
 * lock-down, same keydown intercepts, same trackpad ledger — with three differences from
 * `createWindow`: it does not become THE main window (main-window.ts still names one), it does
 * not join presence (the user would see themselves twice in the facepile), and closing it hands
 * the project back rather than hiding: `close` first asks the renderer to flush (bounded), then
 * really closes, and the registry's `closed` handler is what returns ownership to the main window.
 */
function createPopoutWindow(projectId: string): BrowserWindow {
  // Cascade from the main window, a size step down: visibly a second window, not a replacement.
  const main = getMainWindow() as unknown as BrowserWindow | null
  const base = main && !main.isDestroyed() ? main.getBounds() : { x: 80, y: 80, width: 1400, height: 900 }
  const win = new BrowserWindow({
    x: base.x + 48,
    y: base.y + 48,
    width: Math.max(900, Math.round(base.width * 0.85)),
    height: Math.max(600, Math.round(base.height * 0.85)),
    show: false,
    backgroundColor: '#1e1e1e',
    title: NT_MULTI ? 'node-terminal (test instance)' : 'node-terminal',
    icon: linuxWindowIcon(),
    ...macTitleBarOptions(process.platform, resolveTabBarHeight(settingsStore.get().tabBarHeight)),
    webPreferences: rendererWebPreferences()
  })
  registerPopout(projectId, win)
  const clientId = win.webContents.id
  // Minimize / restore send the same "backgrounded" signal the main window's do, so a minimized
  // pop-out's terminals count as offscreen and the reclaim levers can run there too
  // (renderer/terminal/window-backgrounded.ts). A pop-out never hides itself (its close closes),
  // so a raw `hide` — macOS occlusion — never counts: `hiddenByApp` stays false.
  for (const ev of WINDOW_VISIBILITY_EVENTS) {
    win.on(ev as 'hide', () => {
      const signal = windowVisibilitySignal(ev, { hiddenByApp: false })
      if (signal && !win.isDestroyed()) win.webContents.send(IPC.appWindowVisibility, signal)
    })
  }
  win.on('closed', () => {
    // Same reasoning as the main window's `closed`: a destroyed window sends no `pty:kill`, so
    // its pty subscriptions must be dropped here or its sessions stay paused/attached forever.
    ptyManager.dropClient(clientId)
    pendingPopoutFlush.get(clientId)?.()
    clearRendererKeyState(clientId) // its keyboard bits die with its page (same three sites as main)
  })
  const crashReload = createCrashReloadPolicy()
  win.webContents.on('render-process-gone', (_event, details) => {
    ptyManager.dropClient(clientId)
    pendingPopoutFlush.get(clientId)?.()
    clearRendererKeyState(clientId)
    if (quitting || win.isDestroyed()) return
    // The hash survives a reload, so the page comes back as the SAME pop-out. Past the budget the
    // window closes and the project returns to the main window — a dead pop-out must not hold a
    // project hostage the way a dead main window holds the app.
    const action = crashReload(details.reason, Date.now())
    if (action === 'reload') win.webContents.reload()
    else if (action === 'give-up') win.destroy()
  })
  attachTrackpadGestureLedger(win)
  // FIRST PAINT ONLY — `once`, never `on`, the #737 rule. The user tore a tab off to get this
  // window, which is the user action the raise guard requires.
  win.once('ready-to-show', () => win.show())
  let flushed = false
  win.on('close', (e) => {
    // On quit this handshake is skipped: `before-quit` (and the updater's restart) has already
    // asked EVERY app window to flush (`flushAppRenderers`, capped), this one included.
    // Any other close asks the renderer to save first: a close that skipped it would lose one
    // autosave debounce of edits in a window the user deliberately closed.
    if (quitting || flushed) return
    e.preventDefault()
    flushed = true
    void requestPopoutFlush(win).finally(() => {
      if (!win.isDestroyed()) win.close()
    })
  })
  installKeydownIntercepts(
    win,
    currentInterceptBindings,
    interceptIsMac,
    () => keyStateOf(clientId).shortcutRecording,
    () => policyStandsDown(currentInterceptPolicy(), keyStateOf(clientId).terminalFocused),
    () => closeStandsDownInTerminal(interceptIsMac, keyStateOf(clientId).terminalFocused)
  )
  win.webContents.on('did-start-navigation', (details) => {
    if (navigationClearsRecording(details)) clearRendererKeyState(clientId)
  })
  lockNavigationToApp(win)
  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'] + popoutHash(projectId))
  } else {
    // `hash` is appended by Electron with its own '#'.
    win.loadFile(rendererIndexPath, { hash: popoutHash(projectId).slice(1) })
  }
  return win
}

function createWindow(): BrowserWindow {
  // On Linux the window/taskbar icon is not supplied by an app bundle (unlike macOS),
  // so set it explicitly from the bundled png (extraResources). mac/win are untouched —
  // an icon there would do nothing useful and could clobber the bundled .icns.
  const linuxIcon = linuxWindowIcon()
  // Reopen where the user left off (issue: the window forgot its size/position every launch).
  // A throwaway NT_MULTI sandbox is deliberately excluded: it may share the real app's userData,
  // and a dev instance must not move the window of the app being developed.
  const windowStateDir = NT_MULTI ? null : app.getPath('userData')
  const restored = resolveWindowBounds(
    windowStateDir ? readWindowState(windowStateDir) : null,
    // Work areas, not full display bounds: a saved position is checked against the space a window
    // can actually occupy, which excludes the macOS menu bar, a GNOME top bar and any dock.
    screen.getAllDisplays().map((d) => d.workArea),
    { width: 1400, height: 900 }
  )
  const win = new BrowserWindow({
    ...restored.bounds,
    show: false,
    backgroundColor: '#1e1e1e',
    // NT_MULTI instances are throwaway dev sandboxes: label the window so a second instance is
    // never mistaken for the real one (the dock already shows the Electron icon in dev).
    title: NT_MULTI ? 'node-terminal (test instance)' : 'node-terminal',
    icon: linuxIcon,
    // Integrate the macOS traffic lights into our top bar (modern Mac app look). Both options are
    // macOS-only in Electron, and the renderer's tab bar reserves its 86px of left padding for
    // exactly this window shape — so state the platform here rather than leaving it to Electron to
    // ignore the values elsewhere (issue #564). Windows/Linux keep their native frame, unchanged.
    // The lights are centred on the user's tab-bar height (Settings → Appearance); a later change
    // re-centres them live through the `settingsStore.onChange` hook below.
    ...macTitleBarOptions(process.platform, resolveTabBarHeight(settingsStore.get().tabBarHeight)),
    webPreferences: rendererWebPreferences()
  })

  // Maximize BEFORE the first paint. The window is `show: false` until `ready-to-show`, so doing it
  // here means it is simply born maximized — maximizing after `show()` is a visible jump from the
  // restored size to full screen on every single launch.
  if (restored.maximize) win.maximize()
  // Track from here on. The saves are debounced through ordinary resizing and flushed on `close`,
  // so an ordinary quit always records the final state and a crash costs at most one gesture.
  if (windowStateDir) {
    const stopTrackingWindowState = trackWindowState(win, (state) =>
      // Best-effort by contract: a window geometry that failed to save is not worth a dialog, and
      // the previous record stands.
      void writeWindowState(windowStateDir, state)
    )
    win.on('closed', stopTrackingWindowState)
  }

  // Register as the live main window (send-time resolution via getMainWindow/sendToMain).
  setMainWindow(win)

  // Team presence: this window is one peer. With nobody else connected the renderer draws nothing
  // (≤1 peer = zero cost); it matters when a phone joins over the relay, or when this desktop
  // hosts. Its ClientId is the webContents id — the same id space sendTo/handleWithSender use.
  // `closed` (not `close` — which only hides the window on macOS) is the real departure.
  // (The id is captured up front: reading `win.webContents` after 'closed' throws — the window and
  // its webContents are destroyed by then.)
  const presenceId = win.webContents.id
  mainRendererId = presenceId
  presenceHub.join(presenceId, 'desktop')
  // The GitHub board's subscriptions, released on every way this page can go: closed, crashed,
  // or replaced by a reload (which reuses this webContents id with nothing subscribed).
  releaseOnRendererDeparture(win, win.webContents, () => dropGitHubClient?.(presenceId))
  win.on('closed', () => {
    presenceHub.leave(presenceId)
    // This webContents is a pty SUBSCRIBER (co-attach: one pty, N subscribers, keyed by the
    // webContents id). A destroyed window sends no `pty:kill`, so without this it would stay
    // subscribed forever: the pty client is never released, the detach-time scrollback snapshot
    // is skipped, and a session it had paused via flow control could never be resumed — the next
    // client to co-attach to that node would inherit a frozen terminal. The tmux sessions
    // themselves keep running, exactly as they do on quit (killAll).
    ptyManager.dropClient(presenceId)
    // The window that armed the recorder — or reported a focused terminal — is gone, so nothing
    // can ever release either bit. Leaving one set would suppress ⌘W/⌘M/⌘0 for the NEXT window too
    // (the flags outlive the window; a dock reopen builds a fresh one). Same shape as the
    // dropClient above: state this window owned, released where its departure is observed.
    clearRendererKeyState(presenceId)
  })
  // A crashed/killed renderer is the same story, minus the window: drop its subscriptions so the
  // reloaded renderer reattaches to live sessions instead of inheriting the dead one's state.
  // And actually reload — a dead renderer otherwise leaves the window a permanent blank page
  // (both projects, every terminal). Bounded by the policy so a boot-path crash can't loop;
  // past the budget the user decides. The tmux sessions all live in this process, so a reload
  // costs nothing but the canvas re-hydrating from the workspace store.
  // Trackpad-vs-mouse ground truth for the canvas wheel router: macOS wraps trackpad scrolls and
  // pinches in gesture begin/end events a wheel mouse never emits, visible only here in main.
  // The ledger reduces the raw stream (which includes every ~120Hz pointer packet — observe() is
  // one prefix test on the hot path) to edge transitions, so the renderer hears a few messages per
  // physical gesture. See main/trackpad-gesture.ts and canvas/wheel-gesture.ts for the two halves
  // of the contract.
  //
  // Attached on macOS ONLY (issue #535). It used to be unconditional on the grounds that these
  // events never fire elsewhere — but Chromium synthesizes gesture scroll events for TOUCHSCREEN
  // scrolling on Windows and Linux too, so a touch-enabled non-mac machine paid per-gesture IPC
  // for a flag the renderer's router discards off macOS. Gating the attach makes the "desktop
  // macOS only" contract true by construction rather than by the consumer's good manners.
  attachTrackpadGestureLedger(win)
  const crashReload = createCrashReloadPolicy()
  // Renderer hangs: Electron declares one after its own input-ack timeout and clears it on the
  // next ack. One line when declared, one with the duration when it ends; logged, never acted on.
  const hangs = createHangTracker()
  win.on('unresponsive', () => {
    const line = hangs.unresponsive(Date.now())
    if (line) console[line.level](`[process] ${line.msg}`)
  })
  win.on('responsive', () => {
    const line = hangs.responsive(Date.now())
    if (line) console[line.level](`[process] ${line.msg}`)
  })
  win.webContents.on('render-process-gone', (_event, details) => {
    // The ring's only record that the page died — the reload below wipes the renderer's own console.
    const gone = formatRenderProcessGone(details)
    console[gone.level](`[process] ${gone.msg}`)
    // A hang open on the dead page ends with it; the reloaded page's first hang is a new one.
    hangs.reset()
    ptyManager.dropClient(presenceId)
    // A dead renderer sends no disarm and no focus-lost report. The reloaded page mounts no
    // recorder and no terminal, so without this the user would come back to an app where ⌘W does
    // nothing at all (recording) or minimizes the window (stood down).
    clearRendererKeyState(presenceId)
    if (quitting || win.isDestroyed()) return
    const action = crashReload(details.reason, Date.now())
    if (action === 'reload') {
      win.webContents.reload()
    } else if (action === 'give-up') {
      void dialog
        .showMessageBox(win, {
          type: 'error',
          message: 'The window keeps crashing',
          detail: `The interface process died repeatedly (${details.reason}). Your terminal sessions are still running.`,
          buttons: ['Reload', 'Not Now'],
          defaultId: 0,
          cancelId: 1
        })
        .then(({ response }) => {
          if (response === 0 && !win.isDestroyed()) win.webContents.reload()
        })
    }
  })

  // FIRST PAINT ONLY — `once`, never `on` (issue #737).
  //
  // `ready-to-show` fires on the first paint of EVERY main-frame navigation, not once per window.
  // MEASURED on Electron 42.9.1 (the reporter ran 42.10.0): a `webContents.reload()` on a VISIBLE
  // window emits it a second time, with `isVisible()` already true. The crash auto-reload above is
  // an unattended background navigation, so a persistent listener called `win.show()` on a window
  // that was already showing — and on macOS `show()` activates the app. That is nodeterm raising
  // itself over whatever the user had just ⌘Tabbed to, with no user action anywhere in the chain.
  //
  // Nothing may bring the window forward without a user action. The exceptions are enumerated in
  // `window-raise.guard.test.ts`, and all of them are a click: a notification tap, a HUD row, a
  // Dock activate, a second launch, a file dropped onto a terminal.
  //
  // The gate is FIRST PAINT, not `isVisible()`. After macOS hide-on-close the window is hidden but
  // alive, and an `isVisible()` gate would then `show()` it on a background reload — the same bug
  // inverted, raising a window the user had deliberately put away.
  win.once('ready-to-show', () => win.show())
  // The main window is a regular app window; establishing its Dock presence explicitly means the
  // later focusable:false Notch HUD panel can never leave the app looking like an accessory.
  win.on('show', () => assertRegularDockPresence())
  // Tell the renderer when the window is put away / brought back, so a tray-hidden (Windows
  // default), hide-on-close (macOS) or minimized window lets its terminals count as offscreen and
  // the existing reclaim levers give memory back (renderer/terminal/window-backgrounded.ts). Every
  // platform; the mapping is the pure main/window-visibility.ts.
  let windowHiddenByApp = false
  // `hiddenByApp` is set right before the close branch's own `win.hide()`: on macOS Electron also
  // emits `hide` for a window that is merely OCCLUDED (or ⌘H-hidden), and that must not count.
  for (const ev of WINDOW_VISIBILITY_EVENTS) {
    win.on(ev as 'hide', () => {
      const signal = windowVisibilitySignal(ev, { hiddenByApp: windowHiddenByApp })
      if (ev === 'show' || ev === 'restore') windowHiddenByApp = false
      if (signal && !win.isDestroyed()) win.webContents.send(IPC.appWindowVisibility, signal)
    })
  }
  // Windows: the taskbar flash raised by an unread rise (appSetBadge) ends when the user comes back.
  if (process.platform === 'win32') win.on('focus', () => win.flashFrame(false))

  // macOS: closing the window hides it instead of destroying it. The app deliberately
  // outlives its window (tmux sessions, hook server, updater); destroying the window
  // would leave every window-bound subsystem (agent-status forwarding, tails, updater,
  // license events) pointing at a dead webContents after a dock-reopen.
  // A fullscreen window must LEAVE fullscreen before it hides: hiding in place strands the
  // window's empty Space as a black screen (issue #78 / electron/electron#20263). The
  // transition is async, so the hide waits for `leave-full-screen`; `leavingFullScreen`
  // keeps a second ⌘W during the transition from stacking another listener.
  let leavingFullScreen = false
  win.on('close', (e) => {
    const action = closeAction(process.platform, quitting, win.isFullScreen(), backgroundOnCloseActive())
    if (action === 'hide') {
      e.preventDefault()
      windowHiddenByApp = true
      win.hide()
      // Off macOS this is a background-mode hide (nothing is quitting, so no confirm gate either).
      if (process.platform !== 'darwin') noteBackgroundHide()
      return
    }
    if (action === 'leave-fullscreen-then-hide') {
      e.preventDefault()
      if (!leavingFullScreen) {
        leavingFullScreen = true
        win.once('leave-full-screen', () => {
          leavingFullScreen = false
          if (!win.isDestroyed() && !quitting) {
            windowHiddenByApp = true
            win.hide()
          }
        })
        win.setFullScreen(false)
      }
      return
    }
    // action === 'default': the window is really closing. On Windows/Linux the native title-bar
    // × reaches this directly (no app.quit() first), so the confirm gate must sit here too, not
    // only in before-quit — otherwise the window (and with it the only place to show a dialog)
    // would already be gone by the time we asked.
    if (!quitConfirmed && !skipQuitConfirmation) {
      e.preventDefault()
      void confirmQuit(win).then((ok) => {
        if (ok) app.quit()
      })
    }
  })

  // Steal ⌘M / ⌘W / ⌘0 back from Electron's default application menu (minimize / close /
  // resetZoom) and forward each to the renderer instead. The decision — and, importantly, what it
  // must REFUSE — is in `keydown-intercept.ts`, where it can be pressed by a test. The first two
  // are the user's effective `node.toggleMarkdown` / `node.close` bindings (⌘0 is not remappable).
  // The two suspensions are separate thunks on purpose (see `installKeydownIntercepts`): the
  // recorder suspends ALWAYS, the policy only while the mirror says a terminal has focus. Both are
  // read per keystroke — the settings memo and the mirror both change under a live window.
  installKeydownIntercepts(
    win,
    currentInterceptBindings,
    interceptIsMac,
    () => keyStateOf(presenceId).shortcutRecording,
    () => policyStandsDown(currentInterceptPolicy(), keyStateOf(presenceId).terminalFocused),
    // The close leg's own, policy-independent stand-down (issue #383) — see the predicate's doc.
    () => closeStandsDownInTerminal(interceptIsMac, keyStateOf(presenceId).terminalFocused)
  )

  // The THIRD way the page that armed a recorder (or reported terminal focus) can go away: a
  // reload. The View menu above restores `{role:'reload'}` / `{role:'forceReload'}`, and ⌘R/⌘⇧R are
  // accelerators — handled above the page, so the recorder cannot preventDefault its way out of
  // one, and a same-process reload fires neither `closed` nor `render-process-gone`.
  // `navigationClearsRecording` is the (tested) filter: a same-document navigation is the SAME page
  // with the recorder still armed and the terminal still focused, and a subframe is not this page
  // at all.
  win.webContents.on('did-start-navigation', (details) => {
    if (navigationClearsRecording(details)) clearRendererKeyState(presenceId)
  })

  lockNavigationToApp(win)

  // Load the electron-vite dev server if present, otherwise the built file.
  if (process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    win.loadFile(rendererIndexPath)
  }

  return win
}

app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return // losing second instance — quitting; don't touch tmux

  // Harden every <webview> guest (WebNode runs its page in its own webContents, so the main
  // window's setWindowOpenHandler / will-navigate above don't cover it). Registered once at
  // startup for all current and future guests.
  app.on('web-contents-created', (_e, contents) => {
    // Mirror renderer consoles into the debug ring (issue #78) — a packaged app swallows them
    // too, and React error boundaries report through console.error. All webContents kinds:
    // the main window and webview guests alike.
    contents.on('console-message', (event) => {
      try {
        const level = event.level === 'error' ? 'error' : event.level === 'warning' ? 'warn' : 'info'
        // Keep the renderer's own [tag] prefixes — the deliberate field traces ([nodeterm]
        // healed-swap strands, [glyphgrid] attach/geometry warnings) are exactly what this panel
        // is for, and they triage by tag. Untagged lines fall back to 'renderer'.
        const { tag, rest } = splitTag(String(event.message ?? ''))
        logBuffer.push({ level, tag: tag || 'renderer', msg: rest })
      } catch {
        /* logging must never break a page */
      }
    })
    installWebviewZoom(contents, process.platform === 'darwin')
    if (contents.getType() !== 'webview') return
    // Web nodes may only show http(s) pages, jailed nt-media:// content, or origin-gated
    // local file:// pages (policy + tests in webview-nav.ts).
    contents.on('will-navigate', (e, url) => {
      if (!allowGuestNavigation(contents.getURL(), url)) e.preventDefault()
    })
    // A browser node's guest requested a new window → open it as another browser node
    // (never a real popup). Only http(s); other schemes are dropped. The map is consulted
    // live at call time, so a guest registered later (on dom-ready) is seen when a popup fires.
    contents.setWindowOpenHandler(({ url }) => {
      const sourceNodeId = browserGuests.get(contents.id)?.nodeId
      if (sourceNodeId && /^https?:\/\//i.test(url)) {
        windowForNode(sourceNodeId)?.webContents.send(IPC.browserNewWindow, { url, sourceNodeId })
      }
      return { action: 'deny' }
    })
    // Electron ships no context menu for web content, so a right-click inside a guest page did
    // nothing at all. Passing `frame` is what turns on macOS's own AutoFill, Writing Tools and
    // Services submenus (off by default in Electron): that is the "AutoFill > Passwords..." row
    // on a password field. Template and its refusals: webview-context-menu.ts.
    contents.on('context-menu', (_e, params) => {
      const template = guestContextMenuTemplate(
        {
          linkURL: params.linkURL,
          srcURL: params.srcURL,
          mediaType: params.mediaType,
          hasImageContents: params.hasImageContents,
          isEditable: params.isEditable,
          selectionText: params.selectionText,
          misspelledWord: params.misspelledWord,
          dictionarySuggestions: params.dictionarySuggestions,
          editFlags: params.editFlags,
          canGoBack: contents.navigationHistory.canGoBack(),
          canGoForward: contents.navigationHistory.canGoForward()
        },
        {
          back: () => contents.navigationHistory.goBack(),
          forward: () => contents.navigationHistory.goForward(),
          reload: () => contents.reload(),
          // Same route a popup takes: a new browser node, never a real window.
          openLinkInNode: (url) => {
            const sourceNodeId = browserGuests.get(contents.id)?.nodeId
            if (sourceNodeId) windowForNode(sourceNodeId)?.webContents.send(IPC.browserNewWindow, { url, sourceNodeId })
          },
          copyText: (text) => clipboard.writeText(text),
          copyImage: () => contents.copyImageAt(params.x, params.y),
          replaceMisspelling: (word) => contents.replaceMisspelling(word),
          inspect: () => contents.inspectElement(params.x, params.y)
        }
      )
      // `frame` is null once the frame navigated away or died; the menu still opens, just without
      // the AppKit additions.
      Menu.buildFromTemplate(template).popup(params.frame ? { frame: params.frame } : {})
    })
  })

  settingsStore.init()
  // The linked-account resolver's one source of truth on this shell. Registered as
  // soon as settings exist — not down beside `initTranscriptIndex`, where the other account wiring
  // sits — because EVERY config-dir resolution has to be able to see it, including the earliest:
  // the mirror settings provider is a lazy callback and an agent-status flush can fire from the
  // `claudeCliCaps()` probe before boot reaches that point. An unregistered source means "no
  // linked accounts", so such a flush would advertise a managed dir that does not exist for a
  // linked row, and the phone would launch under it. The Server Edition registers the identical
  // getter at the same point in its own boot.
  registerClaudeAccountsSource(() => settingsStore.get().claudeAccounts ?? [])
  const gatewayCredentials = new ModelGatewayCredentialService(
    new ElectronSecretStore(app.getPath('userData'), safeStorage, MODEL_GATEWAY_SECRET_FILE)
  )
  await gatewayCredentials.init()
  try {
    const migratedGateway = await migrateLegacyModelGatewayKey(
      settingsStore.get().modelGateway,
      gatewayCredentials
    )
    if (migratedGateway) {
      await settingsStore.save({ ...settingsStore.get(), modelGateway: migratedGateway })
    }
  } catch (error) {
    // Preserve the legacy literal in settings when the keyring/file write fails; migration can
    // retry next launch, and the user never loses their only copy of the credential.
    console.warn('[model-gateway] could not migrate the legacy API key to secret storage', error)
  }
  // Agent-integration consent (issue #744): an install from before this feature (our own hook
  // scripts are on disk) is grandfathered as enabled, so nobody's badges or canvas control silently
  // stop on upgrade. Decided BEFORE the renderer can load settings and before any install, and once
  // per install: a first boot without evidence is marked fresh and never grandfathered later (#1149).
  try {
    const grandfathered = resolveIntegrationConsentAtBoot(
      settingsStore.get(),
      detectExistingIntegrations(app.getPath('userData'))
    )
    if (grandfathered) await settingsStore.save(grandfathered)
  } catch (error) {
    console.warn('[integrations] could not record the grandfathered consent', error)
  }
  settingsStore.registerIpc()
  sshStore.registerIpc()
  // Gateway discovery/credential IPC (peer-reachable by design; the renderer never receives a
  // stored literal key, and discovery resolves key REFERENCES only for the saved gateway URL).
  registerAgentEnvIpc(() => settingsStore.get().modelGateway, gatewayCredentials)
  // The `${env:VAR}` snapshot for custom-agent expansion is DESKTOP-WINDOW-ONLY, so it is a raw
  // `ipcMain.handle` on purpose (see the handler-table comment in platform-electron.ts): a
  // `platform().handle` registration would answer relay peers too — a paired phone or remote tab
  // could read every API key in this process's environment. The browser/relay bridges hardcode
  // an empty snapshot instead, and expansion there degrades to the missing-env refusal.
  ipcMain.handle(IPC.envSnapshot, () => {
    const out: Record<string, string> = {}
    for (const [k, v] of Object.entries(process.env)) {
      if (typeof v === 'string') out[k] = v
    }
    return out
  })
  ptyManager.init(
    () => settingsStore.get(),
    () => gatewayCredentials.readForHost()
  )
  ptyManager.registerIpc()
  workspaceStore.registerIpc()
  gitService.registerIpc()
  presenceHub.registerIpc()
  registerSpeechIpc({
    handle: (channel, fn) => corePlatform.handle(channel, fn),
    service: speechService,
    models: whisperModels,
    settings: () => settingsStore.get(),
    licenseToken: () => getStoredEntitlement(),
    apiBase: RELAY_API_BASE
  })
  // Electron-only mic consent: not core-bound (systemPreferences is main-process-only), so it's
  // a raw ipcMain handler like the other Electron-only surfaces (dialogs, shell, media) rather
  // than going through registerSpeechIpc/corePlatform.
  ipcMain.handle(IPC.speechMicConsent, async () => micConsentDecision(process.platform, systemPreferences))
  // Fixed allowlisted URL per OS (never renderer-supplied); false where there is no such page.
  ipcMain.handle(IPC.speechOpenMicSettings, async () => {
    const url = micSettingsUrl(process.platform)
    if (!url) return false
    await shell.openExternal(url)
    return true
  })
  registerClaudeCliIpc()
  // Invariant 11 for probes: registered in BOTH shells, or session-id minting silently works on
  // the desktop and not in the browser, with nothing to say which.
  registerGrokCliIpc()
  registerCursorCliIpc()
  registerCodexIdentityIpc()
  // What THIS machine's codex accepts for `--ask-for-approval`. Lazy + memoized inside the probe,
  // so registering it costs nothing until the first Codex launch line asks.
  registerCodexCliIpc()
  // Windows has no sips: convert (thumbnails, Windows stills, oversized imports) with Chromium's
  // own decoder. macOS keeps sips and Linux keeps no converter, byte for byte.
  if (process.platform === 'win32') setWallpaperImageOps(nativeImageWallpaperOps)
  // Aerial wallpapers (macOS) stream through nt-media://; core allowlists only the clips and
  // thumbnails its own manifest scan found.
  setWallpaperMediaUrl(allowMediaPath)
  registerWallpaperIpc(settingsStore)
  registerRunConfigIpc()
  registerSimulatorIpc()
  // A node of an SSH project would show THIS machine's devices inside another machine's project.
  setSimulatorNodeRefusal((nodeId) => (workspaceStore.sshProjectIdForNode(nodeId) !== undefined ? `${SIMULATOR_SSH_HINT}.` : null))
  // Warm the `claude --version` probe now (it spawns a login shell + node, ~sub-second) so the
  // renderer's first `claude.cliCaps()` — awaited on the launch path of a cold-restored agent
  // node — resolves from cache instead of racing the probe into a conservative "no auto".
  void claudeCliCaps()

  // REACHABILITY (4c): a handler registered through `corePlatform` serves BOTH the local window
  // (it is still `ipcMain.handle`, bit-for-bit) AND a relay peer (answered from the platform's
  // handler table — a peer has no webContents, so a raw `ipcMain.handle` is invisible to it).
  // Everything core-bound — it acts on THIS machine's state, which is exactly what a remote tab
  // is looking at — goes on the platform. The raw `ipcMain` registrations that remain further down
  // are deliberate: each one must act on the USER's machine (dialogs, shell, notifications,
  // updater) or is part of the host's own trust/relay control plane (pairing, remote:*, accounts).
  corePlatform.handle(IPC.commitGenerate, (cwd: string) =>
    generateCommitMessage(cwd, settingsStore.get())
  )

  ipcMain.handle(IPC.mediaAllow, (_e, absPath: string) => allowMediaPath(absPath))
  ipcMain.handle(IPC.mediaWriteHtml, (_e, html: string) => writeAgentHtml(html))

  ipcMain.on(
    IPC.browserRegister,
    (_e, webContentsId: number, nodeId: string, surface?: BrowserSurfaceKind) => {
      // `surface` is passed through UNCHANGED, including when it is absent. Both mount sites
      // (BrowserNode and the kanban CardModal) still send two arguments, so today it is always
      // absent — and defaulting it to 'canvas' here would record every modal guest as a canvas
      // guest, which is a false claim a later reverse lookup cannot detect. See `BrowserGuest`.
      if (
        !registerBrowserGuest(browserGuests, webContentsId, nodeId, surface, (id) =>
          webContents.fromId(id) ?? null
        )
      ) {
        // Loud, because the symptom otherwise is "popups from this node stopped opening" with
        // nothing anywhere to explain it.
        console.warn('[browser] refused guest registration', { webContentsId, nodeId, surface })
      }
    }
  )
  ipcMain.on(IPC.browserUnregister, (_e, webContentsId: number) => {
    // The browser node's guest is going away (node closed, project closed/switched, or a discard).
    // Revoke any control lease on it — LIFECYCLE, so no user-stop tombstone. Read the node id BEFORE
    // dropping the guest. A no-op for a node that was never driven.
    const nodeId = browserNodeIdForGuest(webContentsId)
    browserGuests.delete(webContentsId)
    if (nodeId) pushBrowserLeases(revokeBrowserNode(nodeId, browserRevocation, { userStopped: false }))
  })

  // The naming agent runs LOCALLY on captured output, so it needs a cwd that exists on THIS
  // machine. An SSH-project node's `data.cwd` is a path on the REMOTE host — spawning there fails
  // (ENOENT) and the ✦ button silently did nothing. The cwd carries no meaning for naming (the
  // terminal output is in the prompt), so a remote node falls back to '' → runAgent's os.homedir().
  const localNamingCwd = (keys: string[], cwd: string): string =>
    keys.some((k) => ptyManager.sshRemoteForNode(k)) ? '' : cwd

  // The naming agent runs under the NODE's managed Claude account (same resolution as the pty
  // spawn: a known, non-pending local account whose dir exists), else the system `~/.claude`.
  // Without this every ✦ request went out as the system login — which may be logged out or
  // expired even while the node's own account works fine.
  const namingEnv = (accountId?: string): NodeJS.ProcessEnv | undefined => {
    if (!accountId) return undefined
    const acct = settingsStore.get().claudeAccounts.find((a) => a.id === accountId)
    if (!acct || acct.pending || acct.host) return undefined
    const dir = claudeConfigDirFor(accountId)
    return existsSync(dir) ? claudeAccountEnv(process.env, dir) : undefined
  }

  corePlatform.handle(
    IPC.ptyGenerateName,
    async (persistKey: string, cwd: string, accountId?: string) =>
      generateTerminalName(
        await ptyManager.captureSession(persistKey),
        localNamingCwd([persistKey], cwd),
        settingsStore.get(),
        namingEnv(accountId)
      )
  )

  corePlatform.handle(IPC.ptyGenerateGroupName, async (memberKeys: string[], cwd: string) => {
    const contents = await Promise.all(memberKeys.map((k) => ptyManager.captureSession(k)))
    return generateGroupName(contents, localNamingCwd(memberKeys, cwd), settingsStore.get())
  })

  corePlatform.handle(IPC.ptyCapture, (persistKey: string, full?: boolean) =>
    ptyManager.captureSession(persistKey, full)
  )

  // The early-attach gate (see PtyManager.remoteSessionConfirmed). Registered here rather than in
  // core's shared pty block because only the desktop shell has SSH projects at all; the browser
  // bridge answers a documented `false`.
  corePlatform.handle(
    IPC.ptyRemoteSessionConfirmed,
    (persistKey: string, sshRemote: { controlPath: string; conn: SshConnection }) =>
      ptyManager.remoteSessionConfirmed(persistKey, sshRemote)
  )

  // The late cold-start check (PtyCreateResult.freshUnverified). Registered in core's shared pty
  // block below on the server side too — this one is here beside its sibling.
  corePlatform.handle(IPC.ptySessionAge, (persistKey: string) => ptyManager.sessionAgeSeconds(persistKey))

  // #925: canvas-control `--run-now` / `run`, desktop only. Registered here rather than in core's
  // shared `registerIpc`, so a Server Edition browser cannot reach it (the server starts nodes
  // through its own HeadlessNodeFactory). A relay peer does reach this table, and is refused
  // host-side because the channel is in `HOST_ONLY_CHANNELS` (shared/host-control). All logic lives
  // in core/headless-launch: `desktopHeadlessRequest` strips `sshRemote`, `viewerId` and `clearEnv`
  // and forces release + requirePersistent. The renderer refuses an SSH node before any claim (the primary fence); the
  // `requireRemote` it sets for an SSH-project node is kept here, so core's `spawnNew` refusal
  // stands behind that fence as a belt.
  corePlatform.handle(
    IPC.ptyLaunchHeadless,
    (req: { ptyOptions: PtyCreateOptions; command: string }) =>
      launchHeadless(ptyManager, desktopHeadlessRequest(req))
  )

  // Gemini's title read needs the transcript path its own context tail already tracks (nothing
  // scans for it). That tail is created ~600 lines below with the rest of the hook plumbing, while
  // this deps object is consumed by the ptyReadSessionName handler just under here and by the
  // session-name sweep further down — so the association is held in a `let` that the tail's
  // creation assigns, NOT closed over as a `const` declared later. The difference matters: closing
  // over the later `const` makes an early call a TDZ **ReferenceError**, and `TerminalNode`'s poll
  // does not catch its `readSessionName` rejection — one throw kills that node's poll chain for the
  // whole mount. A poll CAN fire early: `sessionId` is persisted in localStorage, so a cold
  // relaunch has one before any hook arrives. Undefined-until-assigned degrades instead: no path,
  // no name, next tick tries again. `pathFor` likewise answers undefined for a session no hook has
  // been seen for and for a remote (SSH) gemini node, which the tails deliberately never track —
  // all of which mean "no name", never a throw.
  let geminiTranscriptPathFor: ((sessionId: string) => string | undefined) | undefined
  const agentSessionNameDeps: AgentSessionNameDeps = {
    geminiPathFor: (sessionId) => geminiTranscriptPathFor?.(sessionId)
  }

  // The reader is selected by the NODE's agent (core/agent-session-name.ts — the one copy of that
  // rule, shared with the sweep below and with the Server Edition), so no reader ever searches
  // another's tree. `agentId` is a TRAILING optional argument, so every pre-grok caller resolves
  // through the claude reader unchanged.
  corePlatform.handle(
    IPC.ptyReadSessionName,
    (sessionId: string, accountId?: string, agentId?: string) =>
      readAgentSessionName(sessionId ?? '', accountId, agentId, agentSessionNameDeps)
  )

  // Pop-out project windows (docs/popout-windows.md). Raw ipcMain on purpose: these act on THIS
  // machine's windows, never on a core, so a relay peer must not reach them. Every handler that
  // raises a window is sender-guarded to an app window (the main one or a pop-out): a <webview>
  // guest is a webContents in this process too, and "raise a window" must stay a click's power.
  const isAppWindowSender = (senderId: number): boolean =>
    getMainWindow()?.webContents.id === senderId || popoutProjectOf(senderId) !== null
  // "Close this window" closes the window that ASKED, never the focused one. With one window the
  // two were the same. A pop-out that boots without its project asks before it has ever been
  // shown, and the focused window at that moment is the main one: the main window closed and the
  // empty pop-out stayed. Sender-guarded like every window call here.
  ipcMain.on(IPC.appCloseWindow, (event) => {
    if (!isAppWindowSender(event.sender.id)) return
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
  ipcMain.handle(IPC.windowPopout, (event, projectId: unknown) => {
    if (typeof projectId !== 'string' || !projectId) return { ok: false, error: 'no project id' }
    // Only the main window tears tabs off: a pop-out shows one project and cannot hand one out.
    if (getMainWindow()?.webContents.id !== event.sender.id) {
      return { ok: false, error: 'only the main window can open a project in its own window' }
    }
    const existing = popoutForProject(projectId)
    if (existing) {
      raisePopout(existing)
      return { ok: true }
    }
    // The new window is booted from the project as LAST SAVED (the store's memory slice), so the
    // caller must have saved first — the renderer awaits its own writeDisk before asking.
    if (!workspaceStore.lastSavedProject(projectId)) {
      return { ok: false, error: 'the project has not been saved yet — try again in a moment' }
    }
    createPopoutWindow(projectId)
    return { ok: true }
  })
  ipcMain.handle(IPC.windowFocusProject, (event, projectId: unknown) => {
    if (!isAppWindowSender(event.sender.id) || typeof projectId !== 'string') return
    const win = popoutForProject(projectId)
    if (win) raisePopout(win)
  })
  ipcMain.handle(IPC.windowClosePopout, (event, projectId: unknown) => {
    if (!isAppWindowSender(event.sender.id) || typeof projectId !== 'string') return
    // `close`, not `destroy`: the window's own close handler runs the flush handshake first.
    popoutForProject(projectId)?.close()
  })
  ipcMain.handle(IPC.windowFocusNode, (event, projectId: unknown, nodeId: unknown) => {
    if (!isAppWindowSender(event.sender.id)) return
    if (typeof projectId !== 'string' || typeof nodeId !== 'string' || !nodeId) return
    const win = popoutForProject(projectId)
    if (!win) return
    raisePopout(win)
    win.webContents.send(IPC.appFocusNode, nodeId)
  })
  ipcMain.handle(IPC.windowDetached, () => detachedProjectIds())
  // A pop-out reads the peer table WITHOUT joining (it is the same person as the main window); the
  // diffs after this reach it through `broadcast`. Pop-out senders only — nobody else needs it.
  ipcMain.handle(IPC.windowPresencePeers, (event) =>
    popoutProjectOf(event.sender.id) !== null ? presenceHub.peers() : [])
  ipcMain.on(IPC.windowPopoutFlushed, (event) => pendingPopoutFlush.get(event.sender.id)?.())
  // The main window mirrors the set (ghosted tabs, save scope is main's own business).
  onDetachedChange((ids) => sendToMain(IPC.windowDetachedChange, ids))
  // The menu's stand-down follows the FOCUSED app window's keyboard bits, so moving between the main
  // window and a pop-out owes a sync — a window change is not a focus-mirror event in either page.
  app.on('browser-window-focus', (_e, focused) => {
    syncMenuForStandDown()
    // Windows: the taskbar flash an unread rise raised on the MAIN window (`appSetBadge`) is for a
    // user who is not looking at the app; coming back to it through a pop-out ends it too.
    if (process.platform === 'win32' && isAppWindow(focused)) {
      const main = getMainWindow() as unknown as BrowserWindow | null
      if (main && !main.isDestroyed()) main.flashFrame(false)
    }
  })

  // Settings' shortcut recorder arming/disarming. Guarded on the sender being the live main window
  // (the same `getMainWindow()?.webContents.id !== event.sender.id` test `registerElectronGitHubControl`
  // uses): a <webview> guest — a browser node showing an arbitrary page — is a webContents in this
  // process too, and this bit disables the app's own keyboard shortcuts. Resolved at call time, not
  // captured, because the window can be closed and recreated on macOS.
  ipcMain.on(IPC.uiShortcutRecording, (event, active: boolean) => {
    if (!isAppWindowSender(event.sender.id)) return
    setKeyState(event.sender.id, { shortcutRecording: active === true })
    // The menu leg follows recording too (`menuStandsDown`), so an arm/disarm owes a sync — that is
    // what lets ⌘M, ⌘⇧B, ⌘, and off-mac Ctrl+W reach the recorder instead of the menu item that
    // owns them. A recorder arms and disarms once per chord the user records, which is the right
    // cadence for a menu mutation; NEVER per keystroke (same rule as the focus mirror below). It
    // must be INSIDE the guard for the same reason as there: a rejected sender must not move the
    // menu either.
    syncMenuForStandDown()
  })

  // The terminal-focus mirror, under the SAME sender guard and for a sharper version of the same
  // reason: a <webview> guest is a webContents in this process, and this bit decides whether the
  // window claims ⌘W/⌘M/⌘0 at all — an arbitrary page in a browser node could otherwise hand
  // itself the window's shortcuts by claiming a terminal is focused. `focused === true` so a
  // malformed payload reads as NOT focused, the fail-safe direction (intercepts on).
  ipcMain.on(IPC.uiTerminalFocus, (event, focused: boolean) => {
    if (!isAppWindowSender(event.sender.id)) return
    setKeyState(event.sender.id, { terminalFocused: focused === true })
    // The mirror is change-deduped, so this fires only on a real focus transition — the right
    // cadence for a menu mutation, and the reason the sync is here rather than on the keystroke
    // path. It must be INSIDE the guard: a rejected sender must not move the menu either.
    syncMenuForStandDown()
  })

  // Bring the window forward after a file is dropped into a terminal. On macOS a drag-drop from
  // another app does NOT activate the destination app, so without this the drag-source keeps OS
  // keyboard focus and the user types into the wrong application. The window the file was dropped
  // INTO (the sender's: the main window or a pop-out; not the focused window — there may be none)
  // restores + shows + focuses.
  ipcMain.on(IPC.appFocusWindow, (event) => {
    // The SAME sender guard as `uiShortcutRecording` / `uiTerminalFocus` above, and for the same
    // reason: a <webview> guest — a browser node showing an arbitrary page — is a webContents in
    // this process, and this is the one renderer-reachable `app.focus({steal:true})` in the app.
    // Without the guard a page could activate nodeterm over whatever the user was doing (the
    // no-unconsented-raise rule of issue #737). Its two neighbours were guarded; this was not.
    if (!isAppWindowSender(event.sender.id)) return
    const w = BrowserWindow.fromWebContents(event.sender)
    if (!w || w.isDestroyed()) return
    if (w.isMinimized()) w.restore()
    w.show()
    // On macOS `win.focus()` alone won't pull us in front of the still-active drag-source app —
    // app-level focus with `steal` is what actually activates us across apps.
    if (process.platform === 'darwin') app.focus({ steal: true })
    w.focus()
  })

  // System-clipboard write from the MAIN process. Renderer/preload `clipboard` access is deprecated
  // in Electron (logs a warning per call); the renderer sends this instead. Text only, fire-and-forget.
  ipcMain.on(IPC.clipboardWrite, (_e, text: string) => {
    if (typeof text === 'string') clipboard.writeText(text)
  })
  ipcMain.handle(IPC.clipboardWriteFiles, (_e, paths: unknown) =>
    writeFilesToClipboard(paths, {
      platform: process.platform,
      isFile: (path) => statSync(path).isFile(),
      writeBuffer: (format, buffer) => clipboard.writeBuffer(format, buffer),
      writeWindowsFileDrop: (paths) => writeWindowsFileDrop(paths)
    })
  )

  // Unread badge: number of agent nodes with unread output. macOS → the Dock badge ('' clears);
  // Windows → a taskbar overlay icon + a flash when the count rises in the background; Linux →
  // nothing. The decision is the pure `planBadge` (taskbar-badge.ts). The same count feeds the
  // background-mode tray's tooltip/menu (de-duplicated there, so a resend rebuilds nothing).
  let lastBadgeCount: number | null = null // null until the first report: that one is a baseline
  ipcMain.on(IPC.appSetBadge, (e, count: number) => {
    // Every app window reports the unread count of the nodes IT shows (a popped-out project's
    // nodes count in its pop-out, `alertsHere`), so the badge is the SUM of the live windows'
    // reports — a single last-writer value flipped between the two windows' counts. A window's
    // share is dropped where its page ends (`clearRendererKeyState`, the same three sites).
    const share = normalizeUnread(count)
    if (share > 0) badgeShareBySender.set(e.sender.id, share)
    else badgeShareBySender.delete(e.sender.id)
    applyBadge()
  })
  applyBadge = (): void => {
    let total = 0
    for (const share of badgeShareBySender.values()) total += share
    const n = normalizeUnread(total)
    const win = getMainWindow() as unknown as BrowserWindow | null
    // "Unfocused" means no app window has focus: a focused pop-out is the user looking at the app.
    const plan = planBadge(process.platform, n, lastBadgeCount, isAppWindow(BrowserWindow.getFocusedWindow()))
    lastBadgeCount = n
    trayState.unread = n
    backgroundTray?.update({ ...trayState })
    if (plan.dock !== undefined && app.dock) app.dock.setBadge(plan.dock)
    if (plan.overlay !== undefined && win && !win.isDestroyed()) {
      if (plan.overlay === null) {
        win.setOverlayIcon(null, '')
      } else {
        const img = nativeImage.createFromBitmap(rasterizeBadge(plan.overlay.label, 16), { width: 16, height: 16 })
        img.addRepresentation({ scaleFactor: 2, width: 32, height: 32, buffer: rasterizeBadge(plan.overlay.label, 32) })
        win.setOverlayIcon(img, plan.overlay.description)
      }
    }
    if (plan.flash && win && !win.isDestroyed()) win.flashFrame(true)
  }

  // Show an OS notification — but only when the window is in the background. Clicking it
  // brings the app forward and asks the renderer to focus the originating node.
  // Resolves 'shown' | 'failed' | 'skipped' so the renderer can SEE a macOS permission
  // denial (UNErrorCodeNotificationsNotAllowed) instead of it dying silently — that broke
  // once already after an Electron upgrade invalidated the ncprefs signature record.
  ipcMain.handle(
    IPC.appNotify,
    async (e, payload: { title: string; body: string; nodeId: string; force?: boolean }) => {
      // The window that asked is the one showing the node (the renderer alerts only for projects
      // it owns — a pop-out for its own), so ITS focus is the one that says "the user is looking".
      // Asking the main window's instead notified a user sitting in the pop-out on that node.
      const win = BrowserWindow.fromWebContents(e.sender) ?? getMainWindow()
      if (!win || !Notification.isSupported()) return 'skipped'
      // `force` (permission request / confirmation) shows even when focused; normal
      // completion notifications only show when the window is in the background.
      if (!payload.force && win.isFocused()) return 'skipped'
      const n = new Notification({ title: payload.title, body: payload.body })
      n.on('click', () => {
        // Re-resolve at click time — the window may have been hidden/recreated since, and the
        // node's project may live in a pop-out window by now.
        const w = windowForNode(payload.nodeId)
        if (!w) return
        if (w.isMinimized()) w.restore()
        w.show()
        w.focus()
        if (payload.nodeId) w.webContents.send(IPC.appFocusNode, payload.nodeId)
      })
      // Without a retained reference the wrapper gets GC'd and the click handler dies —
      // clicking would then only activate the app, never focus the originating node.
      retainUntilDismissed(n)
      return await new Promise<'shown' | 'failed'>((resolve) => {
        // macOS reports delivery async; if neither event lands quickly, assume shown
        // (Windows/Linux never emit 'failed').
        const timer = setTimeout(() => resolve('shown'), 1500)
        n.on('show', () => {
          clearTimeout(timer)
          resolve('shown')
        })
        n.on('failed', (_ev, error) => {
          clearTimeout(timer)
          console.warn('[notify] OS rejected the notification:', error)
          resolve('failed')
        })
        n.show()
      })
    }
  )

  // Deep-link to the OS notification settings so the user can re-grant a denied
  // permission (macOS never re-prompts once the app's record exists). The URL is a
  // main-side constant — deliberately NOT routed through shellOpenExternal's
  // http(s)-only allowlist, which must stay closed to renderer-supplied strings.
  ipcMain.handle(IPC.appOpenNotificationSettings, () => {
    const target = notificationSettingsTarget(process.platform)
    if (target) void shell.openExternal(target)
  })

  // The open-project count rides /v1/check only while the Settings → Privacy telemetry toggle is
  // on, and only once the workspace index is known (core/check.ts). Both read per call.
  configureCheck({
    openProjects: () => workspaceStore.openProjectCount(),
    telemetryEnabled: () => settingsStore.get().telemetryEnabled
  })
  ipcMain.handle(IPC.announcementsFetch, async () => (await fetchCheck()).messages)
  ipcMain.handle(IPC.announcementsPopups, async () => (await fetchCheck()).popups)
  ipcMain.handle(IPC.announcementsPopupImage, (_e, sha256: string) => fetchPopupImage(String(sha256)))
  ipcMain.handle(IPC.appUpdatePolicy, async () => (await fetchCheck()).update)

  // Writable base dir for app-managed files (e.g. default git worktree location). On the platform:
  // a remote tab derives the default worktree path from it, and the worktree lives on THIS host.
  corePlatform.handle(IPC.appUserDataDir, () => app.getPath('userData'))

  // Phone pairing (nodeterm iOS "scan a QR" flow): a one-shot LAN listener that installs the
  // phone's Ed25519 key into ~/.ssh/authorized_keys. The completion result is forwarded to the
  // window over `pairing:done` so the settings section can show the paired/timeout state.
  const pairingService = createPairingService({
    getSettings: () => settingsStore.get(),
    getEntitlement: getStoredEntitlement,
    loadHostKeyPair: loadOrCreateKeyPair,
    relayEndpoint: RELAY_URL,
    apiBase: RELAY_API_BASE,
    relayAllowed
  }, {
    // A phone "Remove" must also revoke its RELAY trust: unpin and cut its live relay sessions.
    // Which pin is that phone's is unknowable here, so every phone pin goes (peer-revoke.ts).
    revokePhoneRelayTrust: revokeAllPhones
  })
  ipcMain.handle(IPC.pairingStart, (event) =>
    pairingService.start((result) => {
      // The window whose Settings started the pairing (a pop-out can open Settings too); resolved
      // when the result arrives, so a window closed meanwhile falls back to the main one.
      const asker = BrowserWindow.fromWebContents(event.sender)
      const w = asker && !asker.isDestroyed() && isAppWindow(asker) ? asker : getMainWindow()
      if (w && !w.isDestroyed()) w.webContents.send(IPC.pairingDone, result)
    })
  )
  ipcMain.handle(IPC.pairingStop, () => pairingService.stop())
  ipcMain.handle(IPC.pairingProbeSsh, () => pairingService.probeSsh())
  // Same pattern as appOpenNotificationSettings: a main-side constant deep link, NOT routed
  // through shellOpenExternal's http(s)-only allowlist (which silently drops non-http URLs —
  // the "Open System Settings" button did nothing when it sent the URL from the renderer).
  // The URL comes from `sshServerCopy`, the SAME table the renderer prints its copy from, so the
  // button can never appear on a platform this handler opens nothing for (issue #572: on Windows
  // it offered a macOS `x-apple.systempreferences:` link that is inert there).
  ipcMain.handle(IPC.pairingOpenRemoteLoginSettings, () => {
    const url = sshServerCopy(hostOsFromPlatform(process.platform)).settingsUrl
    if (url) void shell.openExternal(url)
  })
  ipcMain.handle(IPC.pairingListDevices, () => pairingService.listDevices())
  ipcMain.handle(IPC.pairingRevokeDevice, (_e, id: string) => pairingService.revokeDevice(id))
  // Push webhook management. The proof of ownership is made HERE with the relay host secret key,
  // which never reaches the renderer; the minted token passes through to it exactly once and is
  // not kept by this process (core/push-webhook.ts).
  const pushWebhook = createPushWebhookClient({
    isPackaged: () => app.isPackaged,
    // The same local check the host-mode push path uses (refreshPushIdentity below): no paired
    // phone ⇒ the host key is not read (a first read creates it) and the backend is not called.
    hasPairedPhone: async () =>
      (await phonePins.load()).pubkeys.length > 0 || (await pairingService.listDevices()).length > 0,
    loadHost: async () => {
      const kp = await loadOrCreateKeyPair()
      return { hostDeviceId: getDeviceId(), publicKey: kp.publicKey, secretKey: kp.secretKey, label: hostname() }
    }
  })
  ipcMain.handle(IPC.pairingWebhookStatus, () => pushWebhook.status())
  ipcMain.handle(IPC.pairingWebhookMint, () => pushWebhook.mint())
  ipcMain.handle(IPC.pairingWebhookRevoke, () => pushWebhook.revoke())
  ipcMain.handle(IPC.pairingWebhookEndpoint, () => process.env.NODETERM_API_BASE || PUSH_WEBHOOK_DEFAULT_API_BASE)

  // Revoking a bridged PEER must CUT THE LIVE SESSION, not just unpin it (revocation.ts): unpinning
  // refuses only the NEXT handshake, while the open relay socket keeps full shell access — "the
  // person I just removed is still sitting in my terminal, typing". `revokePeerKey` (peer-revoke.ts)
  // is the one primitive: it unpins the key from every role store and closes every live session it
  // holds on every host surface (standing phone host, interactive phone host, Team Access). Host-
  // security control plane, so it stays on raw ipcMain: a remote peer must never be able to revoke.
  ipcMain.handle(IPC.remoteRevokePeer, (_e, peerKeyB64: string) =>
    revokePeerKey(String(peerKeyB64), PIN_ROLES)
  )

  ipcMain.on(IPC.shellReveal, (_e, p: string) => {
    if (p) shell.showItemInFolder(p)
  })

  ipcMain.on(IPC.shellOpenPath, (_e, p: string) => {
    if (p) void shell.openPath(p)
  })

  ipcMain.on(IPC.shellOpenExternal, (_e, url: string) => {
    if (isSafeExternalUrl(url)) void shell.openExternal(url)
  })

  // Project-icon upload: open a file dialog and re-encode the pick to a bounded PNG data URL, main
  // side (never trust a user file straight onto Project.icon — see project-icon-upload.ts).
  ipcMain.handle(IPC.shellPickProjectIcon, (e) =>
    pickProjectIcon(BrowserWindow.fromWebContents(e.sender))
  )

  // The Explorer/Editor fs surface: ONE registrar (core/fs-handlers.ts) shared by this shell and
  // the Server Edition, over the same pure core/fs-ops — so local, browser and peer filesystem
  // behaviour cannot drift. Registered on the platform, so a remote tab's Explorer/editor works.
  // `localProjectCwd` is how a canvas image finds the project's own `.nodeterm/images/`. It
  // answers undefined for an SSH project (its cwd is on the host, and the image node reads
  // locally) and for a relay tab (not in this index at all) — both take the app-local fallback.
  // `whiteboardLocation` is the same idea for a whiteboard, except that a folder project kept in app
  // data keeps its boards in its own app-data root (see `whiteboardLocationForProject`).
  registerFsHandlers(corePlatform, {
    localProjectCwd: (projectId: string) => workspaceStore.sideFilesFolderForProject(projectId),
    whiteboardLocation: (projectId: string) => workspaceStore.whiteboardLocationForProject(projectId)
  })

  const githubSecret = new ElectronGitHubSecretStore(app.getPath('userData'), safeStorage)
  const github = registerGitHubIntegration({
    platform: corePlatform,
    userDataDir: app.getPath('userData'),
    project: (projectId) => workspaceStore.githubProject(projectId),
    detectRepository: (project) =>
      gitService.originUrl(project.ssh?.remoteCwd ?? project.cwd ?? ''),
    secret: githubSecret,
    run: runGitHubCliCommand
  })
  dropGitHubClient = (id) => github.service.dropClient(id)
  // What the renderer's board dispatch holds, reported for the `issues` control verb (display only).
  const boardDispatchReports = registerBoardDispatchReportIpc(corePlatform)
  // Machine-local record of what has already been reported, per project — never git-shared, or a
  // cloned repo could hand this machine a pre-loaded "already reported" ledger.
  const reportLedger = new ReportLedgerStore(app.getPath('userData'))
  registerElectronGitHubControl(
    ipcMain,
    () => getMainWindow()?.webContents.id,
    github.controller
  )

  // SSH-project Explorer/Editor fs: the remote analog of the fs:* handlers above, scoped to a
  // project's ControlMaster. One SshFs bound to the SSH-project manager's own ssh runner (the SAME
  // runner RemoteFile reuses — just forwarding stdin so writes work), resolved lazily because
  // sshProjectManager is created below. The ref is looked up per call; a call before the manager
  // exists, or for an unconnected project, finds no ref and fails open ([]/''/false).
  const sshFs = new SshFs((args, stdin) =>
    sshProjectManager ? sshProjectManager.sshRun(args, stdin) : Promise.resolve({ code: 1, stdout: '' })
  )
  const sshFsRefFor = (projectId: string) => sshProjectManager?.refForProject(projectId)
  ipcMain.handle(IPC.sshFsList, (_e, projectId: string, p: string) => {
    const ref = sshFsRefFor(projectId)
    return ref ? sshFs.listDir(ref, p) : Promise.resolve([])
  })
  ipcMain.handle(IPC.sshFsRead, (_e, projectId: string, p: string) => {
    const ref = sshFsRefFor(projectId)
    return ref ? sshFs.readText(ref, p) : Promise.resolve('')
  })
  ipcMain.handle(IPC.sshFsReadBinary, (_e, projectId: string, p: string) => {
    const ref = sshFsRefFor(projectId)
    return ref ? sshFs.readBinary(ref, p) : Promise.resolve('')
  })
  ipcMain.handle(IPC.sshFsWrite, (_e, projectId: string, p: string, content: string) => {
    const ref = sshFsRefFor(projectId)
    return ref ? sshFs.writeText(ref, p, content) : Promise.resolve(false)
  })
  ipcMain.handle(IPC.sshFsMkdir, (_e, projectId: string, p: string) => {
    const ref = sshFsRefFor(projectId)
    return ref ? sshFs.mkdir(ref, p) : Promise.resolve(false)
  })
  ipcMain.handle(IPC.sshFsExists, (_e, projectId: string, p: string) => {
    const ref = sshFsRefFor(projectId)
    return ref ? sshFs.exists(ref, p) : Promise.resolve(false)
  })
  ipcMain.handle(IPC.sshFsQuickOpen, (_e, projectId: string, cwd: string) => {
    const ref = sshFsRefFor(projectId)
    return ref ? sshFs.listQuickOpenFiles(ref, cwd) : Promise.resolve([])
  })

  // Board-log: same CorePlatform registrar as the Server Edition (core/board-log-handlers.ts), with
  // a desktop router that adds SSH routing on top of the local-cwd/unsupported the server also does.
  // A connected SSH project (refForProject → a ref with a remoteCwd) reads/writes/fingerprints over
  // its ControlMaster; anything else falls to the local folder cwd, then unsupported.
  // Extracted so the agent-messaging delivery trace can append THROUGH the same router the IPC
  // handler uses (appendBoardLogVia) instead of restating the local/remote/unsupported decision.
  const boardLogRouter = {
    route: (projectId: string): BoardLogRoute => {
      const ref = sshProjectManager?.refForProject(projectId)
      if (ref?.remoteCwd) {
        const run = (args: string[], stdin?: string) =>
          sshProjectManager!.sshRun(args, stdin)
        const exec: RemoteLogExec = {
          append: async (p, line) => {
            const { code } = await run(sshAppendArgs(ref.conn, ref.controlPath, p, line))
            if (code !== 0) throw new Error('board-log ssh append failed')
          },
          tail: async (p, lines) => {
            const { code, stdout } = await run(sshTailArgs(ref.conn, ref.controlPath, p, lines))
            return code === 0 ? stdout : ''
          }
        }
        const remotePath = boardLogRemotePath(ref.remoteCwd)
        const fingerprint = async (): Promise<string> => {
          const { code, stdout } = await run(sshSizeArgs(ref.conn, ref.controlPath, remotePath))
          if (code !== 0) throw new Error('board-log ssh fingerprint failed')
          return stdout.trim()
        }
        return { kind: 'remote', remoteCwd: ref.remoteCwd, exec, fingerprint }
      }
      const cwd = workspaceStore.boardLogRootForProject(projectId)
      if (cwd) return { kind: 'local', cwd }
      return { kind: 'unsupported' }
    }
  }
  const boardLog = registerBoardLogHandlers(corePlatform, boardLogRouter)
  registerLogHandlers(corePlatform, logBuffer, () => settingsStore.get().debugLogPanel)

  // Agent messaging (the `send`/`reply` control verbs). Canvas.tsx forwards the validated verb
  // here; everything that authorizes or performs the delivery reads MAIN's stores. See
  // src/core/agents/agent-messaging.ts for the whole map.
  const messagingDeps: AgentMessagingDeps = {
    ...ptyPaneProbeDeps(ptyManager),
    sendEnvelope: (id, envelope, expected) => ptyManager.sendEnvelope(id, envelope, expected),
    envelopePasteReady: (id) => ptyManager.envelopePasteReady(id),
    // Attached OR released-but-running: see AgentMessagingDeps.hasLiveSession.
    hasLiveSession: (id) => ptyManager.sessionExists(id),
    projects: () => workspaceStore.persistedCanvases(),
    isRemoteNode: (id) => !!ptyManager.sshRemoteForNode(id),
    // GLOBAL CONSTRAINT 11: every delivery path is gated behind the per-project switch. The switch
    // is the `agentMessaging` capability GRANT (projectCapabilityGrantedFor — never the raw file
    // bit): an explicit `true` in the hostile git-shared project.json needs this machine's 'kept'
    // answer to the clone notice, an explicit `false` is off, and an ABSENT value is answered by
    // this machine's settings.json `agentMessagingDefault` (OFF by default). Read per call off the
    // store's index and the settings store, so a decline, an off-toggle or a default change
    // takes effect on the very next delivery.
    messagingEnabled: messagingEnabledVia(
      (id) => workspaceStore.capabilityProjectFor(id),
      () => settingsStore.get()
    ),
    // Runtime pane ownership: which project actually SPAWNED the target's pane this run
    // (core/agents/pane-ownership.ts). The gate trusts this over the attacker-writable store to
    // decide whose grant applies; unproven ⇒ refused (PR #237 fix round 2).
    paneOwnerProject: (id) => paneOwnerProject(id),
    // A node opened off screen without `--run-now` has no pane yet: queued, not refused.
    heldLaunch: (projectId, id) => workspaceStore.heldLaunch(projectId, id),
    customAgents: () => settingsStore.get().customAgents,
    appendBoardLog: (projectId, entry) => appendBoardLogVia(boardLogRouter, projectId, entry)
  }
  // Deliver-on-idle (PR 7): the process-lifetime bounded queue, built by the service factory so its
  // trace + sender-facing legs are wired (and unit-tested) in one place. Its `deliver` is
  // `runDelivery` against these SAME deps, so a flush re-runs the whole gate chain (ownership, grant,
  // flow) against live state — the flush-time re-validation. The flush trigger is the target's own
  // `done` event, already fed to `onMessagingAgentEvent` below. A TTL expiry is board-logged to the
  // sender's project AND held in the trace ring (never a silent drop). `wake`/`isHibernated` are
  // RENDERER state (Eco lives in `useAgentStatus`, the wake registry in the renderer's
  // agent-restart) with no main-side signal today: the BUSY-target leg is fully wired here, and the
  // hibernated leg's renderer→main wake is an explicitly-recorded residual (see the PR body).
  // Durable across an app restart (<userData>/orchestration-state/delivery-queue.json): restored
  // below, once the status mirror is loaded and every listener is wired — see delivery-queue.ts for
  // what a restart does to a queued message (TTL keeps running, same session only, sender told).
  const deliveryQueueFile = new DurableFactFile(QUEUE_FACT, { userDataDir: corePlatform.userDataDir })
  messagingDeps.queue = createDeliveryQueue(messagingDeps, { durable: deliveryQueueFile })
  setDeliveryQueue(messagingDeps.queue)
  ipcMain.handle(IPC.agentMessageDeliver, async (_e, raw: unknown) => {
    if (!isDeliverRequest(raw))
      return { ok: false, error: 'malformed agent-message request. Do not retry.' }
    const { reply } = await deliverFromControl(raw, messagingDeps)
    return reply
  })
  // A board comment that @mentions a session (the comment composer's send). Raw ipcMain on purpose —
  // invisible to relay peers (platform-electron.ts, invariant 4c) — and guarded to a live app
  // window (the main one, or the pop-out whose board the comment was written on), because a
  // <webview> guest is a webContents in this process too and this handler types into a pane. Everything else (the mention↔target check, scope, ownership, switch, flow, the
  // envelope, the queue) is `deliverBoardCommentFromUi`, over the SAME deps the agent verbs use.
  ipcMain.handle(IPC.agentBoardCommentDeliver, async (event, raw: unknown) => {
    if (!isAppWindowSender(event.sender.id))
      return { ok: false, error: 'board comments are delivered only from an app window.' }
    return deliverBoardCommentFromUi(raw, messagingDeps)
  })

  // Station-failure notices (src/core/agents/station-notice.ts): when a station an agent opened
  // stops — its turn errored, its CLI died, or it sat on an unanswered prompt while the agent that
  // opened it idled — that agent is told ONCE. The recipient comes from MAIN's persisted canvases
  // (the station's `openedBy` plus that agent's rope to it), never from the renderer; the canvas
  // leg (board-log line + chip) needs no switch, the pane leg is the messaging service above with
  // every one of its gates, the per-project `agentMessaging` switch included.
  // Shared with `report-outcome --notify-opener` (#1356): same recipient, same delivery.
  const stationOpener = {
    recipientFor: (id: string) => stationRecipient(workspaceStore.persistedCanvases(), id),
    deliver: (notice: Parameters<typeof deliverStationNotice>[0]) =>
      deliverStationNotice(notice, messagingDeps)
  }
  const stationNotices = new StationNoticeMonitor({
    now: () => Date.now(),
    recipientFor: stationOpener.recipientFor,
    // The mirror's correlated, unanswered question — the one fact that says a station is really
    // waiting on a human (station-notice.ts: permission prompts are not a trigger).
    pendingQuestionOf: (id) => mirrorEntry(id)?.pendingQuestion?.toolUseId,
    appendBoardLog: (projectId, entry) => appendBoardLogVia(boardLogRouter, projectId, entry),
    deliver: stationOpener.deliver,
    publish: (views) => sendToAppWindows(IPC.stationNoticeChanged, views),
    // The memoized index scan, not `getNode` (which re-parses a project file per call): the sweep
    // asks this for every node it tracks.
    exists: (id) => workspaceStore.projectIdsForNode(id).length > 0
  })
  stationNotices.start()
  // A queued notice's final outcome (flushed or expired) comes back here, so its chip never says
  // "queued" about a message that has since landed or lapsed.
  messagingDeps.onQueuedResult = (req, outcome) => stationNotices.onQueuedResult(req, outcome)
  registerStationNoticeIpc(corePlatform, () => stationNotices)
  // Station task outcomes (`report-outcome`, src/core/station-outcome-store.ts): what each station
  // said about its OWN task, read by the renderer's `--after-success` gate. Held here, in main, so a
  // renderer reload does not lose it; pushed whole to the window on every change.
  // Durable across an app restart too (station-outcomes.json), each report bound to the session
  // that made it; `loadFromDisk()` runs below, after the status mirror it compares against.
  const stationOutcomesFile = new DurableFactFile(OUTCOME_FACT, { userDataDir: corePlatform.userDataDir })
  const stationOutcomes = new StationOutcomeStore(
    (records) => sendToAppWindows(IPC.stationOutcomeChanged, records),
    {
      durable: stationOutcomesFile,
      sessionOf: (id) => {
        const m = mirrorEntry(id)
        return m ? { sessionId: m.sessionId, agentId: m.agentId } : undefined
      }
    }
  )
  registerStationOutcomeIpc(corePlatform, () => stationOutcomes)
  // A `send` / `reply` hands a station new work — decided by when the message REACHES its pane (a
  // queued one marks the station "work pending" until it lands), never by when the control answer
  // comes back. The messaging service reports those moments; the store applies the rule.
  // The same hand-over moments also hold plain `--after` (src/core/station-handover.ts): a station
  // handed new work is not "done" until a turn that started after the hand-over has ended. Pushed
  // whole to the window, whose launch loop reads it. Durable (station-handovers.json), loaded below
  // between the reports and the queue.
  const stationHandoversFile = new DurableFactFile(HANDOVER_FACT, { userDataDir: corePlatform.userDataDir })
  const stationHandovers = new StationHandoverTracker(
    (records) => sendToAppWindows(IPC.stationHandoverChanged, records),
    Date.now,
    stationHandoversFile
  )
  registerStationHandoverIpc(corePlatform, () => stationHandovers)
  messagingDeps.onHandover = (ev) => {
    stationOutcomes.onHandover(ev)
    stationHandovers.onHandover(ev)
  }

  ipcMain.handle(IPC.dialogSelectFolder, async () => {
    const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] })
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
  })

  ipcMain.handle(IPC.dialogSelectFile, async () => {
    const result = await dialog.showOpenDialog({ properties: ['openFile'] })
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]
  })

  // The hook server starts BEFORE the window exists: an SSH project the renderer auto-reconnects
  // on load calls remoteHooks.setup with getHook()'s LIVE port/token, and a start racing behind
  // that connect hands it port 0 — setup then bails fail-open and, on a reused live-orphan
  // ControlMaster, the master keeps serving a PREVIOUS app run's `-R` hook forward: every remote
  // hook POST dies against a dead port with zero symptoms beyond "statuses stay idle". The
  // listeners (setListener/setRawListener/setControlHandler) attach later, which the server
  // tolerates — early hook POSTs are simply dropped, never mis-routed.
  const hookStartupWarning = await hookServer.startForApp()
  // The durable orchestration facts belong to the instance that owns the hook endpoint, exactly
  // like the request ledger (which `hookServer.start()` only loads when it wins the endpoint). A
  // second instance on the same userData that lost it must neither restore them — it would expire,
  // and tell senders about, messages the owning instance still holds — nor overwrite their files.
  if (hookStartupWarning) {
    for (const f of [deliveryQueueFile, stationOutcomesFile, stationHandoversFile]) f.standDown()
  }
  // ---- Node identity (src/core/agents/node-auth-secret.ts) ------------------------------------
  // One secret does two jobs: it arms the hook server's per-node capability (closing the "shared
  // bearer can name any sibling node" hole) and it signs the codex thread → node records the hook
  // prelude reads back. On the desktop it is sealed via safeStorage; if secure storage is
  // unavailable the load rejects and we FAIL OPEN — identity stays unavailable (legacy mode),
  // `codexIdentityCaps()` answers `shared: false`, every launch line stays the bare `codex`, and
  // nothing is half-armed. Never throws up the boot path.
  // The escape hatch for per-route enforcement, read LIVE so flipping it in Settings takes effect
  // on the next request. Wired OUTSIDE the try: it is not part of arming the secret, and a machine
  // running in legacy mode is precisely one whose owner may need it.
  hookServer.setIdentityStrictOverride(() => settingsStore.get().hookIdentityStrict)
  try {
    const nodeAuthSecret = await loadOrCreateNodeAuthSecret()
    hookServer.setNodeAuthSecret(nodeAuthSecret)
    // Keep signing bound codex thread records with the same secret so they keep verifying.
    setCodexThreadIdentityAuthSecret(nodeAuthSecret)
    // Materialise a token file for every node in every persisted project. This is what makes the
    // upgrade invisible: an already-running session becomes verified at its next hook event, no
    // restart. Safe if the secret is absent — the service no-ops into legacy mode.
    initNodeTokens({ canvases: () => workspaceStore.persistedCanvases() })
  } catch (error) {
    console.warn('[node-identity] no secret — hook identity unavailable, running legacy', error)
    // Issue #1088: a verified-only refusal must be able to say the cause is this instance.
    hookServer.setNodeIdentityUnavailable(error)
  }
  // Probes the CLI for `--remote`, installs the launcher, and publishes the construction-time
  // answer. MUST stay after the secret above and before the window: it is what unblocks
  // `codexIdentityCaps()`, which the renderer's first Codex launch line waits on. NOT awaited —
  // the probe is a login-shell lookup plus up to two `--help` spawns, and nothing in the boot
  // chain should queue behind it; callers of `codexIdentityCaps()` wait for it instead of being
  // told "no". Reordering it later only delays that answer; leaving it out would stall those
  // callers until their own timeout, so it is not optional.
  void refreshCodexIdentityCaps()
  hookServer.setCodexIdentityListener((ev) => sendToAppWindows(IPC.codexIdentity, ev))
  // A node still on a canvas is "live". A thread whose recorded owner is gone (node deleted, or a
  // workspace that no longer holds it) is free to be re-claimed; one whose owner is still there is
  // not, and the launcher then falls back rather than putting two clients on one conversation.
  const codexNodeIsLive = (nodeId: string): boolean => !!workspaceStore.getNode(nodeId)
  // `agent` is the pane's own label plus the grant the route derived from it; passing it is what
  // makes the record name its agent instead of leaving the sh prelude to guess `codex`. Omitting it
  // compiles perfectly — the destructure would just ignore the field — so the feature would ship
  // INERT on this shell with a green typecheck. `codex-identity-record-wiring.test.ts` pins it.
  hookServer.setCodexThreadStartHandler(async ({ nodeId, cwd, hookEndpoint, accountId, agent }) => {
    const threadId = await startCodexThread(cwd)
    writeCodexThreadIdentity(threadId, nodeId, hookEndpoint, undefined, accountId, agent)
    return threadId
  })
  hookServer.setCodexThreadBindHandler(async ({ nodeId, threadId, hookEndpoint, accountId, agent }) => {
    // Ask the app-server whether this conversation exists BEFORE recording that a node owns it.
    // The id reaching us is whatever the node persisted — it can be stale, or from a session that
    // ran under plain codex and the shared server has never heard of. Binding it anyway writes a
    // record and then execs `codex --remote unix:// resume <id>`, which dies with "no rollout
    // found" AFTER exec, where nothing can fall back any more. Refusing here IS the fallback.
    if (!(await codexThreadExists(threadId))) {
      throw new Error('Codex thread is unknown to the shared app-server')
    }
    bindCodexThreadIdentity(
      threadId,
      nodeId,
      hookEndpoint,
      codexNodeIsLive,
      undefined,
      accountId,
      agent
    )
  })
  // SSH_ASKPASS relay (ssh-project.ts): lets the ControlMaster, which has no tty, route a
  // passphrase-protected identity file's prompt back through the app instead of failing auth.
  // MUST NOT be fatal: binding a unix socket under ~/.nodeterm can fail for filesystem reasons
  // (bad ownership, a $HOME that cannot bind AF_UNIX), and this await sits in the boot chain
  // before createWindow with no catch above it. A failed relay costs passphrase prompts (envFor
  // then hands out no askpass env, the pre-feature behavior); it must never cost the window.
  await askpassServer.start().catch((e) => console.error('[ssh-askpass] relay disabled:', e))
  const askpassScriptPath = await ensureAskpassScript(app.getPath('userData')).catch((e) => {
    console.error('[ssh-askpass] script generation failed, relay disabled:', e)
    return undefined
  })
  const win = createWindow()
  // Windows/Linux background-mode tray — created now if the mode resolves on, and re-synced on
  // every settings change (the Behavior toggle, and the phone-access row it shows).
  syncBackgroundTray()
  settingsStore.onChange(() => syncBackgroundTray())
  if (hookStartupWarning) {
    console.error('[agent-hooks]', hookStartupWarning)
    void dialog.showMessageBox(win, { type: 'warning', title: 'Agent hooks unavailable', message: hookStartupWarning })
  }
  // NT_MULTI instances are throwaway dev sandboxes. The dock badge is the one marker that is
  // always visible on macOS (the window title is hidden by titleBarStyle: 'hiddenInset', and the
  // dev dock icon/name are Electron's own), so a test instance can never be mistaken for the
  // real app.
  if (NT_MULTI && process.platform === 'darwin') app.dock?.setBadge('TEST')
  // Flip `quitting` before quitAndInstall so the window's close-event actually closes (not hides);
  // quitAndInstall closes all windows then calls app.quit(), which our hide-on-close would block.
  // Also skip the confirm dialog — this is a restart-to-update the user already asked for via the
  // "Restart to update" card, not an exit, and a modal here would just block the install.
  // Both flags flip only when the install REALLY starts (on macOS: after Squirrel.Mac staged the
  // update — updater.ts `restartToUpdate`), and are put back if it then fails.
  updater = initUpdater({
    onBeforeRestart: () => {
      quitting = true
      skipQuitConfirmation = true
    },
    onRestartAborted: () => {
      quitting = false
      skipQuitConfirmation = false
    },
    onUpdateReady: (version) => {
      trayState.updateReady = version
      backgroundTray?.update({ ...trayState })
    },
    // Every app window, pop-outs included (the default flushes and asks the main window only).
    flushRenderer: flushAppRenderers,
    appFocused: () => isAppWindow(BrowserWindow.getFocusedWindow()),
    // The switch as it stands at boot (issue #898); later changes arrive through `onChange` below.
    autoInstallUpdates: settingsStore.get().autoInstallUpdates
  })
  // Settings → Updates takes effect without a restart (issue #898).
  settingsStore.onChange((s) => updater?.setAutoInstallUpdates(s.autoInstallUpdates))
  // Prepare-for-update (Windows session host, issue #829). The user confirmed the whole flow in
  // its own dialog, so the quit at its end skips the ordinary quit confirmation, like the
  // restart-to-update above.
  registerUpdatePrepIpc({
    mainWebContents: () => getMainWindow()?.webContents,
    persistentSessions: () => settingsStore.get().tmuxEnabled !== false,
    quit: () => {
      quitting = true
      skipQuitConfirmation = true
      app.quit()
    }
  })
  // Mirror live agent status to <userData>/agent-status.json for the external mobile host agent.
  initAgentStatusMirror()
  // The orchestration facts an earlier run left on disk, in THIS order: station reports first
  // (their session check reads the mirror just restored), then the hand-over holds, then the
  // delivery queue (it replays into both), whose restore
  // replays a `queued` hand-over per waiting message (rebuilding "work pending") and ends, with the
  // sender told, every message whose TTL ran out while the app was down.
  stationOutcomes.loadFromDisk()
  stationHandovers.loadFromDisk()
  // The queue waits for the workspace INDEX: an entry that lapsed while the app was down is expired
  // here, and its sender leg (board-log line in the sender's project) resolves projects through the
  // index, which nothing else has loaded yet at this point of boot (the renderer's own
  // `workspace.load` comes later). Read-only load (`sideline: false`), like the relay path's.
  const bootWorkspaceLoad = workspaceStore.load({ sideline: false })
  void restoreDeliveryQueue(messagingDeps.queue, deliveryQueueFile, {
    ready: bootWorkspaceLoad
  })

  /** The one display-title rule for everything the HOST sends out (push alerts, Live Activity
   *  updates, the notch capsule): the live session name unless the node was hand-renamed. */
  const displayTitleFor = (nodeId: string): string | undefined =>
    displayNodeTitle(nodeId, {
      sessionName: nodeSessionName,
      node: (id) => {
        const n = workspaceStore.getNode(id)
        return n ? { title: n.title, titleAuto: n.titleAuto } : undefined
      }
    })

  // Keep every agent node's session name fresh in the mirror — including nodes no canvas has
  // mounted (the phone lists them all; see core/session-name-sweep.ts).
  startSessionNameSweep({
    entries: sessionNameSweepEntries,
    node: (nodeId) => {
      const n = workspaceStore.getNode(nodeId)
      return n ? { accountId: n.accountId, titleAuto: n.titleAuto } : undefined
    },
    // Same router the IPC handler above uses — the sweep sees every TITLE_READ_CAPABLE agent, so
    // resolving a grok or gemini node through claude's reader would scan ~/.claude/projects once a
    // minute for an id that can never be there.
    resolve: (sessionId, accountId, agentId) =>
      readAgentSessionName(sessionId, accountId, agentId, agentSessionNameDeps),
    publish: setNodeSessionName
    // `supports` is deliberately NOT passed: the rule (TITLE_READ_CAPABLE, since the sweep only
    // READS a name) is core's default, `supportsTitleRead`. A copy here would be a second place to
    // get it wrong, and getting it wrong is invisible — the wrong list silently skips an agent's
    // nodes with every test still green.
  })
  // Trigger nodes (issue #493): the whole host-side machine — arm store, scheduler, delivery with
  // its deliver-on-idle queue, and the mirror's idle signal — composed ONCE in core
  // (`startTriggerService`); this shell only supplies its seams. Identical call in
  // src/server/index.ts. Arming still has no IPC/UI (phase 4), so nothing fires in production yet.
  startTriggerService({
    userDataDir: app.getPath('userData'),
    listCanvases: () => workspaceStore.persistedCanvases(),
    getNode: (nodeId) => workspaceStore.getNode(nodeId),
    sendText: (nodeId, text) => ptyManager.sendText(nodeId, text),
    paneCommand: (nodeId) => ptyManager.paneCommand(nodeId),
    handle: (channel, handler) => platform().handle(channel, handler)
  })
  // macOS Notch HUD (docs/notch-hud.md): walking agent mascots by the notch. darwin + setting only;
  // reads the same agent-status seams the mirror does. Live-toggled via settings below.
  //
  // Create the HUD only AFTER the main window is visible. The HUD is a focusable:false (non-
  // activating) panel; if it is shown while the main window is still loading (created with
  // show:false, shown on 'ready-to-show'), it can be the only orderFront-ed window on screen and
  // demote the app to accessory — the Dock icon then disappears. Gating on the main window's first
  // 'show' guarantees a regular window has established the app's Dock presence first.
  const notchTunables = (): NotchHudTunables => {
    const s = settingsStore.get()
    return {
      enabled: s.notchHud,
      notchWidth: s.notchWidth,
      align: s.notchAlign,
      offsetY: s.notchOffsetY,
      hoverExpand: s.notchHoverExpand,
      percentMode: s.usagePercentMode,
      reduceMotion: s.reduceMotion
    }
  }
  const startNotchHud = (): void =>
    initNotchHud({ getNodeTitle: displayTitleFor, windowForNode: (id) => windowForNode(id) }, notchTunables())
  if (win.isVisible()) startNotchHud()
  else win.once('show', startNotchHud)
  buildAppMenu(win)
  // Rebuild the native menu on every settings change so the View → Snap to Grid checkmark (and
  // any future live label) tracks the renderer's setting. The renderer is the sole settings
  // writer; a change persists through `settingsStore`, which fires this hook. No reverse IPC.
  // Keep-awake re-reads its enable flag on the same edge.
  // The traffic lights sit INSIDE the tab bar on macOS, so a bar-height change re-centres them —
  // a bar that shrinks under lights left at the old y looks broken at once. Change-gated: the
  // hook fires on every settings write and the position call is a native round trip.
  let trafficLightBarHeight = resolveTabBarHeight(settingsStore.get().tabBarHeight)
  settingsStore.onChange((s) => {
    applyNotchHudSettings(notchTunables())
    buildAppMenu(win)
    keepAwake?.refresh()
    const barHeight = resolveTabBarHeight(s.tabBarHeight)
    if (barHeight !== trafficLightBarHeight && process.platform === 'darwin' && !win.isDestroyed()) {
      trafficLightBarHeight = barHeight
      win.setWindowButtonPosition(trafficLightPositionFor(barHeight))
      // Every pop-out draws the same tab bar from the same setting, so its lights move too.
      for (const id of detachedProjectIds()) {
        const p = popoutForProject(id) as unknown as BrowserWindow | null
        p?.setWindowButtonPosition(trafficLightPositionFor(barHeight))
      }
    }
  })
  // Keep awake while agents work (docs/superpowers/specs/2026-08-18-keep-awake-design.md): hold an
  // idle-sleep power assertion while a LOCAL agent node is working, released the moment the last
  // one stops. Folds the same mirror edges the notch does; the stale sweep's synthetic end
  // (WORKING_STALE_MS) is the leak backstop for exits that never send their own edge.
  keepAwake = initKeepAwake({
    enabled: () => settingsStore.get().keepAwakeWhileAgentsWork,
    // SSH-homed nodes work on the remote host — they must not pin THIS machine awake.
    isRemoteNode: (nodeId) => workspaceStore.sshProjectIdForNode(nodeId) !== undefined
  })
  onNodeStateChange((c) => keepAwake?.onChange(c))
  // Converge to the mirror on two occasions the edge stream cannot cover:
  //  - boot: an app relaunch (auto-update, crash) does not stop a tmux-backed run, and
  //    loadPersisted deliberately restores its `working` entry WITHOUT firing edges;
  //  - every mirror flush: a SessionStart mid-working resets the entry silently (upstream keeps
  //    that edge-free to protect the new turn's Live Activity), which also disarms the stale
  //    sweep — but the reset schedules a flush itself, so this sync releases moments later.
  keepAwake.sync(workingNodes().map((w) => w.nodeId))
  onMirrorFlush(() => keepAwake?.sync(workingNodes().map((w) => w.nodeId)))
  // Advertise launch settings to the mobile companion through the mirror. The provider is
  // consulted at every flush (heartbeat ≤60s), so a settings change propagates without extra
  // plumbing. Caps arrive async: re-flush once the memoized probe answers.
  let localClaudeCaps: ClaudeCliCaps | undefined
  void claudeCliCaps()
    .then((c) => {
      localClaudeCaps = c
      void flushAgentStatusMirror()
    })
    .catch(() => {})
  // codex's own probe, on the same re-flush plumbing and for the reason CLAUDE.md gives: a gate fed
  // by a version probe belongs to the agent it probes. This one publishes the host's
  // `--ask-for-approval` vocabulary so a phone-launched Codex node cannot send a value this CLI
  // removed (issue #785).
  let localCodexCaps: CodexCliCaps | undefined
  void codexCliCaps()
    .then((c) => {
      localCodexCaps = c
      void flushAgentStatusMirror()
    })
    .catch(() => {})
  // Lets the mirror drop an identity-only entry (a session id kept past the 6 h state expiry)
  // once its node is gone from every project. `undefined` = cannot know = keep, TTL-bounded.
  setMirrorLiveNodesProvider(() => workspaceStore.knownNodeIds())
  setMirrorSettingsProvider((): MirrorSettings => {
    const s = settingsStore.get()
    return {
      claudePermissionMode: s.claudePermissionMode,
      autoSupported: localClaudeCaps?.autoPermissionMode === true,
      // A phone starting a Claude session here may then mint `--session-id` and register the node
      // with it (MirrorSettings.claudeSessionIdFlag). Unprobed / older CLI ⇒ absent ⇒ bare command.
      ...mirrorClaudeSessionIdFlag(localClaudeCaps?.sessionIdFlag),
      ...(localCodexCaps?.approvalValues
        ? { codexApprovalValues: localCodexCaps.approvalValues }
        : {}), // unprobed ⇒ absent ⇒ the reader uses the baseline vocabulary
      // Only a SEEN `true`: a phone-launched plain Codex TUI must carry `--no-daemon` too, or it
      // joins the auto-started shared app-server and runs as another node (shared/agents/codex-daemon).
      ...(localCodexCaps?.noDaemon === true ? { codexNoDaemon: true } : {}),
      claudeAccounts: (s.claudeAccounts ?? [])
        .filter((a) => !a.host && !a.pending)
        .map((a) => ({ id: a.id, dir: claudeConfigDirFor(a.id) })),
      // Derived binary names only — never the launch command/env (see core/mirror-custom-agents.ts).
      customAgents: mirrorCustomAgents(s.customAgents),
      // A phone must never type POSIX shell syntax into a win32 host's pane (core/relay-launch.ts).
      hostPlatform: process.platform
    }
  })
  // The host-authoritative facts a phone's relay launch (`pty.attach { launch }`) is built from:
  // the same probes and settings the mirror advertises. Read fresh per launch.
  ptyManager.setRelayLaunchContext(() => {
    const s = settingsStore.get()
    const localClaude = new Set((s.claudeAccounts ?? []).filter((a) => !a.host && !a.pending).map((a) => a.id))
    const localCodex = new Set((s.codexAccounts ?? []).filter((a) => !a.host && !a.pending).map((a) => a.id))
    return {
      customAgents: s.customAgents ?? [],
      claudeAutoSupported: localClaudeCaps?.autoPermissionMode === true,
      codexApprovalValues: localCodexCaps?.approvalValues ?? null,
      codexNoDaemon: localCodexCaps?.noDaemon === true,
      // Provider-matched: a claude agent never runs under a codex home, or the reverse.
      isKnownAccount: (id, agentId) => {
        const cap = capabilityAgentId(agentId)
        return cap === 'claude' ? localClaude.has(id) : cap === 'codex' ? localCodex.has(id) : false
      },
      env: process.env
    }
  })
  // Desktop → paired-phone APNs push (spec: apns-push). Feeds off the SAME actionable-event seam
  // the mobile Inbox uses (`onInboxActionable`), so it fires exactly on approval/question (post-
  // dedup) + done (turn edge). The host public key (identity every paired phone pinned) + paired
  // flag load async and refresh on a cheap interval, so a mid-run pairing / keyring-unlock is
  // picked up without re-wiring; the getter is sync.
  //
  // GRANTED-MODE FALLBACK (spec: 2026-07-21-push-grants; owner-approved "B"). The desktop ALSO
  // wires the SSH-possession push grants the Server Edition uses (src/server/index.ts) — a phone
  // that reached this Mac by plain SSH drops a signed, device-scoped grant at
  // `~/.nodeterm/push-grants/<deviceId>.grant` on the Mac's own fs. `resolveSendTarget` sends BOTH
  // legs whenever both are live — host mode for the relay-paired phones, one Bearer POST per grant
  // for the SSH-only ones. It used to be either/or (host wins), which meant a SINGLE relay-paired
  // phone silenced every SSH-only phone on this Mac: host mode fans out over the backend's
  // `relay_devices` rows, where an SSH-only phone has no row at all. The per-device exclusion that
  // would prevent the reverse cost (a phone that is paired AND granted gets two pushes) is not
  // expressible here — a grant is keyed by the phone's deviceId, `phonePins` stores only
  // NaCl box pubkeys, and nothing on this machine maps one to the other. See the long note on
  // `resolveSendTarget` in core/push-notify.ts.
  const pushGrants = createGrantsAccessor()
  // ...and the REMOTE half of the same idea. A Mac-driven SSH project's phone can only reach the
  // HOST, so its grant is dropped there, not here — without this sweep an SSH-only user got no
  // push at all (no paired phone, no local grant ⇒ `resolveTarget` silently returns null). Filled
  // by a timer below; `get()` is sync so it can sit behind `getGrants`. See
  // core/remote-push-grants.ts.
  const remoteGrants = createRemoteGrantsCache()
  /** This machine's own grants (untagged) plus every connected host's (tagged `host`). They are NOT
   *  collapsed per phone any more: one phone that reached both this Mac and an SSH host dropped a
   *  different token on each, each signed for its connectionId for THAT host, and push-notify routes
   *  a node's events to the grants of the node's own host (`grantHostFor` below). Collapsing them
   *  sent a remote host's events under another host's grant, past the phone's per-host mute
   *  (issue #435). */
  const allPushGrants = (): PushGrant[] => [...pushGrants.get(), ...remoteGrants.get()]
  /** The SSH host a node lives on, for the granted leg's per-host routing — or undefined for a
   *  local node. Resolved from the project's INDEX entry (`projectTargetInfo`), not the live
   *  connection: a remote node whose host is momentarily disconnected must still not fall back to
   *  "local" and ride out under this Mac's own grant. An ssh project with no resolvable host key
   *  gets a key that matches no grant, so its events are dropped from the granted leg rather than
   *  misattributed (the relay leg still carries them). */
  const pushGrantHostFor = (nodeId: string): string | undefined => {
    const projectId = workspaceStore.sshProjectIdForNode(nodeId)
    if (!projectId) return undefined
    const ssh = workspaceStore.projectTargetInfo(projectId)?.ssh
    return ssh ? sshHostKey(ssh.server) : `ssh:${projectId}`
  }
  /** A 401/403 could be on either side's token; neither accessor knows the other's. */
  const markPushGrantDead = (grant: string): void => {
    pushGrants.markDead(grant)
    remoteGrants.markDead(grant)
  }
  let pushHostKeyB64: string | null = null
  // The same key pair, kept so push can prove possession of it (relay-pop.ts). Only a prover closed
  // over it ever leaves this scope (`popProverFor`); the secret key itself is never passed on.
  let pushHostKeys: KeyPair | null = null
  let pushHasPairedPhone = false
  const refreshPushIdentity = async (): Promise<void> => {
    try {
      // A relay-approved phone pin, OR a paired phone that has not re-approved over the relay since
      // the pin stores were split (approved-devices.ts retires the old mixed file, so every phone
      // re-prompts SAS once — push must not go silent in the meantime).
      pushHasPairedPhone =
        (await phonePins.load()).pubkeys.length > 0 || (await pairingService.listDevices()).length > 0
    } catch {
      pushHasPairedPhone = false
    }
    // No paired destination means no host-mode push can be sent. Avoid touching macOS
    // Safe Storage at boot in that state: locally signed development builds otherwise trigger
    // a Keychain ACL prompt even though there is nobody to notify.
    if (!pushHasPairedPhone) {
      pushHostKeyB64 = null
      pushHostKeys = null
      return
    }
    try {
      const kp = await loadOrCreateKeyPair()
      pushHostKeys = kp
      pushHostKeyB64 = publicKeyToB64(kp.publicKey)
    } catch {
      // Keyring locked / transient read error: keep the last-known key (never clobber identity).
    }
  }
  void refreshPushIdentity()
  const pushIdentityTimer = setInterval(() => void refreshPushIdentity(), 60_000)
  pushIdentityTimer.unref?.()
  // Presence-aware alert deferral (spec: presence-aware-push; owner UX call). Hold phone ALERTS
  // while the user is actively at THIS Mac (noise); release them the moment they go idle or lock
  // the screen (exactly the right time). Presence = powerMonitor: idle < 180s AND not screen-locked.
  // A 15s poll detects the present→away idle edge; the lock event fires the flush immediately. Only
  // createPushNotify (alerts) is deferred — the live-update stream stays ambient. When the setting
  // is off, isUserPresent() is always false ⇒ nothing is ever held ⇒ exact legacy behavior.
  const PRESENCE_IDLE_AWAY_SECS = 180
  let screenLocked = false
  const presenceAwayListeners = new Set<() => void>()
  const isUserPresent = (): boolean => {
    if (settingsStore.get().mobilePushPresenceAware === false) return false
    if (screenLocked) return false
    try {
      return powerMonitor.getSystemIdleTime() < PRESENCE_IDLE_AWAY_SECS
    } catch {
      return false // powerMonitor unavailable (e.g. no session) ⇒ treat as away, send immediately
    }
  }
  const firePresenceAway = (): void => {
    for (const cb of presenceAwayListeners) {
      try {
        cb()
      } catch {
        // A held-flush subscriber must never break its siblings.
      }
    }
  }
  let wasPresent = isUserPresent()
  powerMonitor.on('lock-screen', () => {
    screenLocked = true
    wasPresent = false
    firePresenceAway()
  })
  powerMonitor.on('unlock-screen', () => {
    screenLocked = false
    wasPresent = isUserPresent()
  })
  const presenceTimer = setInterval(() => {
    const present = isUserPresent()
    if (wasPresent && !present) firePresenceAway() // present → away: flush held alerts
    wasPresent = present
  }, 15_000)
  presenceTimer.unref?.()
  createPushNotify({
    subscribe: onInboxActionable,
    getHostIdentity: () =>
      pushHostKeyB64
        ? {
            hostDeviceId: getDeviceId(),
            hostPublicKeyB64: pushHostKeyB64,
            hostLabel: hostname(),
            hasPairedPhone: pushHasPairedPhone,
            // Host-mode push proves possession of the host key through a hostAuth session.
            prove: pushHostKeys ? popProverFor(pushHostKeys) : undefined
          }
        : null,
    // Granted-mode fallback (unpaired / no relay identity → push to SSH-dropped grants; see the
    // block comment above). resolveTarget keeps a single sender: host wins when paired.
    getGrants: allPushGrants,
    markGrantDead: markPushGrantDead,
    grantHostFor: pushGrantHostFor,
    hostLabel: () => hostname(),
    mobilePushEnabled: () => settingsStore.get().mobilePushEnabled !== false,
    mobilePushNeedsYou: () => settingsStore.get().mobilePushNeedsYou !== false,
    mobilePushDone: () => settingsStore.get().mobilePushDone !== false,
    isPackaged: () => app.isPackaged,
    // The node's canvas/sidebar display title, so the phone can title the alert
    // "<Needs you|Completed> — <nodeTitle>" (see workspace-store.getNodeTitle for the freshness note).
    getNodeTitle: displayTitleFor,
    // Presence-aware deferral wiring (alerts only).
    isUserPresent,
    subscribePresence: (cb) => {
      presenceAwayListeners.add(cb)
      return () => presenceAwayListeners.delete(cb)
    },
    isEventUnresolved: (nodeId, eventId) => isEventUnresolved(nodeId, eventId)
  })
  // Desktop → paired-phone Live Activity updates (spec: interactive-push-live-activities). Feeds off
  // the mirror's state-edge + activity/context seams, throttles activity ticks (≥20s/node), and
  // POSTs to /v1/push/live-update. Same host identity + granted-mode fallback as notify (a
  // plain-SSH phone's grants also drive Live Activities), plus its own `mobileLiveActivities`
  // sub-gate under the `mobilePushEnabled` master. Presence deferral does NOT apply here — the
  // live-update stream is ambient (activity/context ticks), so it is never held.
  createLiveUpdatePush({
    subscribeStateChange: onNodeStateChange,
    subscribeNowChange: onNodeNowChange,
    getHostIdentity: () =>
      pushHostKeyB64
        ? {
            hostDeviceId: getDeviceId(),
            hostPublicKeyB64: pushHostKeyB64,
            hostLabel: hostname(),
            hasPairedPhone: pushHasPairedPhone,
            // Host-mode push proves possession of the host key through a hostAuth session.
            prove: pushHostKeys ? popProverFor(pushHostKeys) : undefined
          }
        : null,
    getGrants: allPushGrants,
    markGrantDead: markPushGrantDead,
    grantHostFor: pushGrantHostFor,
    hostLabel: () => hostname(),
    mobilePushEnabled: () => settingsStore.get().mobilePushEnabled !== false,
    mobileLiveActivities: () => settingsStore.get().mobileLiveActivities !== false,
    isPackaged: () => app.isPackaged,
    getNodeTitle: displayTitleFor
  })
  // And push each connected SSH project's slice of it onto its host
  // (`~/.nodeterm/agent-status-<projectId>.json`): hook events tunnel from the host to THIS
  // process, so that file is the only agent-status source a phone browsing the host directly
  // can read. sshProjectManager is created below — the closures look it up per call.
  initRemoteStatusPush({
    onFlush: onMirrorFlush,
    flush: flushAgentStatusMirror,
    // A project handed to a hosted team runs on the server core now: this desktop has no status
    // to push for it.
    sshProjectIds: () => workspaceStore.pollableSshProjectIds(),
    nodeIdsFor: (projectId) => workspaceStore.sshProjectNodeIds(projectId),
    push: (projectId, json) =>
      sshProjectManager ? sshProjectManager.pushAgentStatus(projectId, json) : Promise.resolve(),
    settingsFor: (projectId) => {
      const s = settingsStore.get()
      const home = sshProjectManager?.remoteHomeFor(projectId)
      const hostKey = sshProjectManager?.hostKeyFor(projectId)
      return {
        claudePermissionMode: s.claudePermissionMode,
        // The phone launches claude on the REMOTE host — its CLI is the gate, never the local one.
        autoSupported: sshProjectManager?.remoteAutoPermFor(projectId) === true,
        // Same rule for `--session-id`: the HOST's own `claude --help` answered, or nothing rides.
        ...mirrorClaudeSessionIdFlag(sshProjectManager?.remoteClaudeSessionIdFlagFor(projectId)),
        // `codexApprovalValues` is deliberately ABSENT from an SSH slice: the session runs the HOST's
        // codex, the only remote codex probe asks about `--no-daemon` (not the approval vocabulary),
        // and publishing this machine's vocabulary for another machine's binary is the cross-host
        // guess the whole gate exists to prevent. Absent ⇒ the baseline vocabulary ⇒ Manual
        // degrades honestly instead of a value the host may have removed.
        //
        // `codexNoDaemon` IS the host's own answer (core/remote-ssh/codex-no-daemon-probe.ts), so it
        // may ride — only as a seen `true`.
        ...(sshProjectManager?.remoteCodexNoDaemonFor(projectId) ? { codexNoDaemon: true as const } : {}),
        ...(home && hostKey
          ? {
              claudeAccounts: (s.claudeAccounts ?? [])
                .filter((a) => a.host === hostKey && !a.pending)
                .map((a) => ({ id: a.id, dir: remoteAccountConfigDirAbs(home, a.id) }))
            }
          : {}), // unresolved home ⇒ no accounts advertised (fail-open), autoSupported still ships
        // Settings-global, and the pane on the host runs the same launch command — so the same
        // derived binaries apply. The slice is a file ON the host: raw commands/env never go there.
        customAgents: mirrorCustomAgents(s.customAgents)
      }
    }
  })
  // Canvas sync: the same reflector the Server Edition boots. With a single window clientIds()
  // returns one id, so on the desktop today it is a no-op — wired for parity (and for the
  // relay-host / multi-window futures), not because Electron needs it right now.
  initCanvasSync()

  // Agent hooks: install the managed hook script into each agent's config, then start the
  // local HTTP server that receives hook posts and forwards normalized events to the renderer.
  // A raw listener drives the transcript-tailing features (context meter + subagent transcript),
  // which need the raw transcript_path the NormalizedAgentEvent intentionally drops.
  const subagentTail = createSubagentTail(({ toolUseId, chunk }) => {
    subagentReplay.touch(toolUseId) // a streaming subagent is alive: keep it in the reload replay
    corePlatform.broadcast(IPC.agentSubagentActivity, { toolUseId, chunk })
  })
  // Claude's two subagent signal paths merged into one card per child (native SubagentStart/Stop
  // win once a session sends them — core/claude-subagent-lifecycle.ts). Every normalized event
  // passes through it before any consumer; a card it ends or replaces stops that key's live
  // transcript tail, local or remote. Same wiring as the Server Edition's (src/server/agent-status.ts).
  // The remote names below are declared further down; onRelease only runs once hooks flow.
  const claudeSubagents = new ClaudeSubagentLifecycle({
    onRelease: (key) => {
      subagentTail.finish(key)
      if (remoteSubagentResolving.has(key)) remoteSubagentCancel.add(key)
      remoteSubagentTail.untrack(key)
    }
  })
  // Async subagents (Claude's default) end via a <task-notification> queued into the PARENT
  // transcript — their PostToolUse is only a launch ack (see the raw listener below). The
  // context tails already read that transcript, so they surface the notification here and we
  // emit the synthetic subagent-end the hooks never send, then release the transcript tail.
  /**
   * A tool RESULT landed in a tracked transcript. Only interesting while the node is still in
   * needs-you: an `AskUserQuestion` the user declined with Esc fires no PostToolUse and no Stop, so
   * nothing ever moved the node off NEEDS YOU — badge, notch capsule and phone card all stuck until
   * the next prompt. A matching session + tool-use ID proves the ask settled; `working` is the honest next state (Claude
   * carries on with "User declined to answer questions"), and any real event corrects it anyway.
   */
  const onToolResult = (sessionId: string, toolUseId: string): void => {
    let nodeId: string | undefined
    for (const [nid, sid] of nodeContextSession) if (sid === sessionId) nodeId = nid
    if (!nodeId) return
    const ev = recordQuestionResult(nodeId, sessionId, toolUseId)
    if (ev) corePlatform.broadcast(IPC.agentStatus, ev)
  }
  /**
   * The transcript recorded an interrupt marker (Esc / Ctrl+C). Claude sends no hook for an
   * interrupted turn, so without this the node stayed RUNNING until the stale sweep. The mirror
   * acts only when the marker names the node's CURRENT turn (`recordTurnInterrupt`), so a marker
   * read back from history changes nothing. Same handler in src/server/agent-status.ts.
   */
  const onTurnInterrupted = (sessionId: string, turnId: string): void => {
    let nodeId: string | undefined
    for (const [nid, sid] of nodeContextSession) if (sid === sessionId) nodeId = nid
    if (!nodeId) return
    // Through the SAME fan-out as a hook event (declared further down, called only once hooks
    // flow): the mirror records it, and the Notch HUD, agent messaging and station notices see it.
    const ev = turnInterruptEvent(nodeId, sessionId, turnId)
    if (ev) emitAgentStatus(ev)
  }
  const onTaskNotification = (sessionId: string, n: TaskNotification): void => {
    let nodeId: string | undefined
    for (const [nid, sid] of nodeContextSession) if (sid === sessionId) nodeId = nid
    if (!nodeId) return
    const taskDoneEvent = {
      nodeId,
      agentId: 'claude',
      sessionId,
      kind: 'subagent-end',
      toolUseId: n.toolUseId,
      result: n.result,
      subagentSignal: 'transcript'
    } satisfies NormalizedAgentEvent
    // Through the lifecycle like every other event: in a session that sends native hooks the card
    // is keyed by the child's agent_id, and this tool-keyed end is re-keyed onto it (idempotent).
    for (const out of claudeSubagents.apply(taskDoneEvent)) {
      corePlatform.broadcast(IPC.agentStatus, out)
      recordAgentEvent(out)
    }
    subagentTail.finish(n.toolUseId)
    remoteSubagentTail.untrack(n.toolUseId)
    nodeSubagents.get(nodeId)?.delete(n.toolUseId)
  }
  // Cursor's subagent END (its hooks never send one) and child tail; same tracker in the server.
  const cursorSubagents = createCursorSubagentTracker({
    tail: subagentTail,
    emit: (ev) => {
      corePlatform.broadcast(IPC.agentStatus, ev)
      recordAgentEvent(ev)
    }
  })
  // Every context tail pushes through here, so an agent's meter reaches the renderer, the Notch HUD
  // and the phone's context ring identically whichever CLI produced the numbers. `broadcast` is the
  // main window (sendToMain) plus every non-quiet relay peer. A joined team tab does not subscribe
  // `context:update`, so its meter stays empty (docs/hosted-team-relay.md, follow-ups).
  const pushContextUpdate = (payload: unknown): void => {
    corePlatform.broadcast(IPC.contextUpdate, payload)
    // Feed the macOS Notch HUD the model name (keyed by sessionId; no-op off/non-darwin).
    notchHudOnContextUpdate(payload as Parameters<typeof notchHudOnContextUpdate>[0])
    // Feed the mirror's per-node context ring (mobile-usage-inbox). The context tail keys by
    // sessionId; map it back to the node via the raw-listener's nodeId↔sessionId association.
    const cw = payload as { nodeId?: string; sessionId?: string; usedPercent?: number }
    for (const [nid, sid] of nodeContextSession) {
      if ((cw.nodeId ? nid === cw.nodeId : sid === cw.sessionId) && typeof cw.usedPercent === 'number') {
        recordContextUsage(nid, cw.usedPercent)
        break
      }
    }
  }
  // Claude Remote Control on/off, read from the transcript (no hook exists). ONE handler for the
  // local and the SSH tail; the Server Edition wires the same core helper.
  const onRemoteControl = remoteControlHandler(nodeContextSession, (u) =>
    corePlatform.broadcast(IPC.agentRemoteControl, u)
  )
  const contextTail = createContextTail(pushContextUpdate, { onTaskNotification, onToolResult, onTurnInterrupted, onRemoteControl })
  // ONE TAIL PER AGENT, each with its own parser — not one tail switching on an agent id, which
  // would mean changing `ContextTail.track(sessionId, path)` and the four call sites that depend on
  // it. The poller (offset reads, torn-line carry, change-gated push) is written once in
  // createContextTail; only the token keys differ, so only `parse` differs. Neither gets
  // onTaskNotification/onToolResult: both are claude transcript features (the task-notification
  // sniff exists because claude's hooks never send the async subagent's real end; codex's
  // SubagentStop hook IS the real end, so its subagent cards need no transcript sniffing —
  // and the declined-ask rescue is claude-only too).
  const geminiContextTail = createContextTail(pushContextUpdate, { parse: geminiContextParse })
  // Hand the gemini session-name reader its path authority (declared above the handlers that use
  // it, assigned here where the tail exists).
  geminiTranscriptPathFor = (sessionId) => geminiContextTail.pathFor(sessionId)
  const codexContextTail = createContextTail(pushContextUpdate, { parse: codexContextParse })
  // grok's third tail. `wholeFile` is not a tuning knob: signals.json is a whole JSON document
  // rewritten in place, so an offset read yields a fragment that never parses and the meter
  // would freeze after its first fill with nothing to say so. Invariant 11 — the Server
  // Edition creates the same tail the same way in src/server/agent-status.ts.
  const grokContextTail = createContextTail(pushContextUpdate, {
    parse: grokContextParse,
    wholeFile: true
  })
  // cursor's fourth tail. Its numbers are in a SQLite store, not a text file, so `readSource` replaces
  // the byte read (stat-gated on the db + WAL). Same construction in both shells (invariant 11).
  const cursorContextTail = createContextTail(pushContextUpdate, {
    parse: cursorContextParse,
    readSource: readCursorContextSource
  })
  const antigravityContextTail = createContextTail(pushContextUpdate, {
    parse: antigravityContextParse,
    wholeFile: true
  })
  // Remote (SSH-project) counterparts: a node whose pty runs on a remote host has its Claude
  // transcript on that host, so its meter / subagent transcript / search must read over the
  // project's ControlMaster. One RemoteFile bound to the SSH-project manager's own ssh runner
  // (so reads reuse the live master); resolved lazily — sshProjectManager is created below but
  // these are only invoked once a remote hook POST arrives, long after init. Fail-open: a read
  // before the manager exists returns a non-zero code (RemoteFile maps that to empty).
  // `remoteFileOver` also decides the queue each read stands in: the context tails' polls are
  // background, a read a person asked for (⌘M, search, a title) is not — see `SshChildPriority`.
  const remoteFile = remoteFileOver(() => sshProjectManager)
  const remoteContextTail = createRemoteContextTail(win, remoteFile, { onTaskNotification, onToolResult, onTurnInterrupted, onRemoteControl })
  const remoteCodexContextTail = createRemoteContextTail((usage) => {
    const scoped = remoteCodexContext.publish(usage)
    if (scoped) pushContextUpdate(scoped)
  }, remoteFile, { parse: codexContextParse, parseModel: codexContextModel })
  // Persisted SSH ownership remains remote while the master is down or before PTY co-attach.
  // Named (not inline) because the codex ⌘M reader (`readRemoteCodexPage` below) resolves a node's
  // host, account and master through the SAME three functions: the meter and the chat can never
  // disagree about where a codex node's rollout lives.
  const remoteCodexTargetFor = (nodeId: string): RemoteCodexContextTarget | null | undefined => {
    const projectId = workspaceStore.sshProjectIdForNode(nodeId)
    const live = ptyManager.sshRemoteForNode(nodeId)
    if (!projectId && !live) return undefined
    const rt = live ?? (projectId ? sshProjectManager?.refForProject(projectId) : undefined)
    const node = workspaceStore.getNode(nodeId)
    if (!rt || !node) return null
    return { conn: rt.conn, controlPath: rt.controlPath,
      remoteHome: sshProjectManager?.remoteHomeForControlPath(rt.controlPath), accountId: node.accountId,
      connectionKey: sshProjectManager?.connectionKeyForControlPath(rt.controlPath) }
  }
  const knownRemoteCodexAccount = (id: string, target: RemoteCodexContextTarget): boolean =>
    isKnownRemoteCodexAccount(settingsStore.get().codexAccounts ?? [], id, sshHostKey(target.conn))
  const runRemoteCodex = (target: RemoteCodexContextTarget, command: string): Promise<{ code: number; stdout: string }> =>
    sshProjectManager
      ? sshProjectManager.sshRun(childArgs(target.conn, target.controlPath, command))
      : Promise.resolve({ code: 1, stdout: '' })
  const remoteCodexContext = createRemoteCodexContext({
    targetFor: remoteCodexTargetFor,
    knownAccount: knownRemoteCodexAccount,
    run: runRemoteCodex,
    tail: remoteCodexContextTail,
    onTrack: (nodeId, sessionId) => { nodeContextSession.set(nodeId, sessionId) },
    onClear: (nodeId, sessionId) => {
      notchHudOnContextUpdate({ nodeId, sessionId, cleared: true })
      corePlatform.broadcast(IPC.contextUpdate, { nodeId, sessionId, cleared: true,
        usedTokens: 0, windowTokens: 0, usedPercent: 0, model: null, updatedAt: Date.now() })
    }
  })
  const remoteSubagentTail = createRemoteSubagentTail(win, remoteFile)
  // Remote transcript ref learned from the hook raw-listener, keyed by sessionId — lets the
  // search/chat read handlers (which receive only sessionId + cwd) read remotely without a
  // nodeId. Only remote sessions are ever inserted, so local reads stay on the local reader.
  const remoteTranscriptBySession = new Map<string, RemoteFileRef>()
  // Subset of the above that WE located by asking the host (no hook event ever fed it). Tracked
  // separately so a stale entry can be dropped on a failed read without touching the hook-fed
  // ones — see `readRemoteTranscript`.
  const locatedTranscriptSessions = new Set<string>()
  const remoteTranscriptRefs: RemoteTranscriptRefCache = {
    bySession: remoteTranscriptBySession,
    located: locatedTranscriptSessions
  }
  // Route the session-name read (the node-title poll) through the same remote ref. An SSH
  // project's agent runs on the remote host, so its transcript is NOT under the local
  // `~/.claude/projects` — without this, `/rename` never reached the node title on remote nodes
  // (and the poll re-scanned the local root every 4s for nothing). Returning null for an unknown
  // sessionId keeps every local node on the local reader. The ssh tail read is skipped while the
  // remote context tail's offset for the SAME path has not moved (the file has not grown); a
  // tail tracking a different path answers "unknown", which always reads.
  setRemoteTranscriptReader(
    createRemoteTitleReader({
      refFor: (sessionId) => remoteTranscriptBySession.get(sessionId),
      offsetFor: (sessionId) =>
        remoteContextTail.pathFor(sessionId) === remoteTranscriptBySession.get(sessionId)?.path
          ? remoteContextTail.offsetFor(sessionId)
          : null,
      readTail: (ref) => remoteFile.readTail(ref, TITLE_TAIL_BYTES)
    })
  )
  // toolUseIds whose remote subagent file resolution was cancelled (PostToolUse / node close
  // arrived before the file appeared) — checked by the async resolver to avoid a late track.
  // Bounded by `remoteSubagentResolving`: a cancel flag is only added (and only matters) while a
  // resolver is in flight, and the resolver clears BOTH sets in its `finally` once it settles, so
  // neither set can accumulate dead ids over the app lifetime.
  const remoteSubagentCancel = new Set<string>()
  // toolUseIds with an in-flight `resolveRemoteSubagentFile` poll. PostToolUse / node-close only
  // raise a cancel flag while resolution is still running (otherwise the add would leak).
  const remoteSubagentResolving = new Set<string>()

  // Resolve a remote subagent's transcript FILE (`agent-<id>.jsonl`) by matching the spawning
  // toolUseId inside its sibling `.meta.json` — the remote analogue of the local subagent tail's
  // dir scan (the remote tail takes a resolved file path, so we resolve it here). The file
  // appears shortly after PreToolUse, so we poll briefly over the master. Fail-open throughout.
  const resolveRemoteSubagentFile = async (
    rt: { conn: import('../shared/ssh').SshConnection; controlPath: string },
    parentTranscript: string,
    toolUseId: string
  ): Promise<string | undefined> => {
    if (!sshProjectManager) return undefined
    const dir = parentTranscript.replace(/\.jsonl$/, '') + '/subagents'
    // grep -lF prints the matching meta path; `… /*.meta.json` glob is left unquoted to expand.
    const cmd = `grep -lF ${posixQuote(toolUseId)} ${posixQuote(dir)}/*.meta.json 2>/dev/null | head -1`
    for (let i = 0; i < 12; i++) {
      if (remoteSubagentCancel.has(toolUseId)) return undefined
      const { stdout } = await sshProjectManager.sshRun(childArgs(rt.conn, rt.controlPath, cmd))
      const meta = stdout.trim()
      if (meta) return meta.replace(/\.meta\.json$/, '.jsonl')
      await new Promise((r) => setTimeout(r, 600))
    }
    return undefined
  }
  // Read at most the last 5 MB of a transcript (mirrors transcript-reader's READ_CAP_BYTES) —
  // the remote read fetches the tail over ssh, then reuses the SAME pure parsers as local, so
  // the returned shape is byte-identical to the local reader.
  const REMOTE_TRANSCRIPT_CAP = 5 * 1024 * 1024

  // Is this node remote by the shell's OWN records: a live remote pty, or an SSH-project node (an
  // idle tab, or any node after a restart, has no pty). Never a renderer-supplied flag.
  const isRemoteTranscriptNode = (nodeId: string): boolean =>
    !!ptyManager.sshRemoteForNode(nodeId) || workspaceStore.sshProjectIdForNode(nodeId) !== undefined
  // The tri-state host locate (ref / clean miss / could not ask) — see `locateRemoteTranscriptRef`.
  const locateRemoteRef = (
    q: { sessionId: string | undefined; cwd: string | undefined; accountId: string | undefined; nodeId: string | undefined },
    target: (nodeId: string) => { conn: import('../shared/ssh').SshConnection; controlPath: string } | undefined
  ): Promise<RemoteRefLookup> =>
    locateRemoteTranscriptRef(q, {
      cache: remoteTranscriptRefs,
      isRemote: isRemoteTranscriptNode,
      target,
      remoteHome: (controlPath) => sshProjectManager?.remoteHomeForControlPath(controlPath) ?? undefined,
      command: (remoteHome, { sessionId, cwd, accountId }) => {
        let accountDir: string | undefined
        if (accountId) {
          // A hand-edited project.json can carry any string; the helper validates and throws.
          try {
            accountDir = remoteAccountConfigDirAbs(remoteHome, accountId)
          } catch {
            accountDir = undefined
          }
        }
        return locateRemoteTranscriptCommand(remoteTranscriptRoots(remoteHome, accountDir), cwd, sessionId)
      },
      run: (rt, cmd) =>
        sshProjectManager
          ? sshProjectManager.sshRun(childArgs(rt.conn, rt.controlPath, cmd))
          : Promise.resolve({ code: 1, stdout: '' }),
      isSafePath: (p, remoteHome) => isSafeRemoteTranscriptPath(p, remoteHome)
    })

  /**
   * The remote ref for a session, resolving it on the HOST when no hook event has registered one.
   *
   * `remoteTranscriptBySession` is fed only by hook POSTs, and a tmux session outlives the app —
   * so after an app restart an IDLE remote agent node has no ref, and the local resolvers below
   * would search this machine's disk for a session that exists only on the host (finding nothing,
   * or another local session that happens to share the cwd). Asking the host directly is what the
   * node id buys us; a hit is cached under the sessionId so the title poll and the next read get
   * it for free. Every "no ref" (a clean miss or a failure) collapses to `undefined` here, which is
   * what these fall-back callers want; a caller that must tell them apart uses `locateRemoteRef`.
   *
   * `remote` overrides the live-pty lookup for callers that already know which host the node runs
   * on. `PtyManager.kill()` forgets a session on detach, so a backgrounded project's nodes are
   * absent from that map — and the reconnect resync runs on exactly those nodes. Absent ⇒ the
   * lookup, i.e. the pre-existing behavior byte for byte.
   */
  const remoteTranscriptRefFor = async (
    sessionId: string | undefined,
    cwd: string | undefined,
    accountId: string | undefined,
    nodeId: string | undefined,
    remote?: { conn: import('../shared/ssh').SshConnection; controlPath: string }
  ): Promise<RemoteFileRef | undefined> => {
    const r = await locateRemoteRef(
      { sessionId, cwd, accountId, nodeId },
      (id) => remote ?? ptyManager.sshRemoteForNode(id)
    )
    return typeof r === 'object' ? r : undefined
  }

  // Presence over the SAME tri-state locate (see `remotePresenceFromLocate`): a node with no live
  // pty resolves through its SSH project's master instead of reading as "not remote". sessionId
  // only (no cwd): presence is about THIS id, never the cwd's newest transcript.
  const remoteTranscriptPresence = (
    sessionId: string,
    accountId: string | undefined,
    nodeId: string | undefined
  ): Promise<TranscriptPresence | null> =>
    remotePresenceFromLocate(sessionId, () =>
      locateRemoteRef({ sessionId, cwd: undefined, accountId, nodeId }, sshTargetForNode)
    )

  /**
   * Read a remote transcript through a ref, forgetting refs WE located once they stop reading.
   * `cap` is the tail window in bytes; it defaults to the full reader's cap, so every caller that
   * wants a transcript to READ is unchanged. A caller that only wants to know how the last few
   * records look (the reconnect resync) passes a much smaller one — see
   * RESYNC_TRANSCRIPT_TAIL_BYTES.
   *
   * Without this the panel's Retry replays a dead path forever (the transcript was deleted, or the
   * session moved) because the cache lookup comes first. A hook-fed ref is deliberately left in
   * place on an empty read — that is usually a transient master hiccup, and dropping it would send
   * the next read down the LOCAL resolver, i.e. to the wrong machine.
   */
  const readRemoteTranscript = async (
    sessionId: string,
    ref: RemoteFileRef,
    cap: number = REMOTE_TRANSCRIPT_CAP
  ): Promise<string> => {
    const text = await remoteFile.readTail(ref, cap)
    if (!text) forgetLocatedRef(remoteTranscriptRefs, sessionId)
    return text
  }

  // Both read channels now live in core (the Server Edition serves the very same handlers); the
  // ONE thing this shell adds is the remote leg, which needs a ControlMaster. `null` means "not a
  // remote session", which is the signal for core to take its local path.
  // Named so the phone Chat verbs (hostBridge.chat) read through the SAME deps as the ⌘M panel.
  // The master a remote transcript read goes over: the live pty's, else the node's SSH PROJECT's —
  // an unmounted node (idle tab, after a restart) has no pty, and resolving it only through the pty
  // read it as "not remote" and sent the read to THIS machine's disk.
  const sshTargetForNode = (nodeId: string) =>
    remoteTargetForNode(nodeId, {
      live: (id) => ptyManager.sshRemoteForNode(id),
      projectIdFor: (id) => workspaceStore.sshProjectIdForNode(id),
      refForProject: (projectId) => sshProjectManager?.refForProject(projectId)
    })
  const transcriptIpcDeps: TranscriptIpcDeps = {
    pathFor: (sessionId) => contextTail.pathFor(sessionId),
    readRemote: async ({ sessionId, cwd, accountId, nodeId }) => {
      const ref = await remoteTranscriptRefFor(sessionId, cwd, accountId, nodeId, nodeId ? sshTargetForNode(nodeId) : undefined)
      return ref ? await readRemoteTranscript(sessionId!, ref) : null
    },
    // The paged ⌘M read: a RANGED read on the host (window + file size in one ssh round trip)
    // instead of `readTail`'s 5 MB, which this leg used to pull on every panel open and every
    // turn-end reload. Same ref resolution and same forget-a-located-ref-on-failure rule as
    // `readRemoteTranscript`; the path it reads is already jailed by `isSafeRemoteTranscriptPath`.
    readRemotePage: createReadRemotePage({
      cache: remoteTranscriptRefs,
      // Tri-state: a clean miss on the host ('absent') and a failure to ask ('unreadable') end
      // differently — "no transcript" vs "couldn't read" — on the ⌘M panel and the phone alike.
      refFor: (q) => locateRemoteRef(q, sshTargetForNode),
      readPage: (ref, before, maxBytes) => remoteFile.readTranscriptPage(ref, before, maxBytes),
      // A subagent's file, derived from the parent ref, passes the SAME host jail the parent did.
      isSafePath: (p, ref) =>
        isSafeRemoteTranscriptPath(p, sshProjectManager?.remoteHomeForControlPath(ref.controlPath) ?? undefined)
    }),
    // CODEX's own two legs (`readChatTranscript` routes a codex node here, never through claude's
    // `pathFor` / `readRemotePage` above): the hint its context tail learned from a hook, and the
    // remote page — located on the host through the same resolvers as its remote context meter.
    codexPathFor: (sessionId) => codexContextTail.pathFor(sessionId),
    readRemoteCodexPage: createReadRemoteCodexPage({
      targetFor: remoteCodexTargetFor,
      knownAccount: knownRemoteCodexAccount,
      run: runRemoteCodex,
      readPage: (ref, before, maxBytes) => remoteFile.readTranscriptPage(ref, before, maxBytes)
    }),
    remoteExists: async ({ sessionId, accountId, nodeId }) =>
      sessionId ? await remoteTranscriptPresence(sessionId, accountId, nodeId) : null,
    // Remoteness from THIS shell's records (live pty or SSH project), so every read channel refuses
    // to answer a remote node from this machine's disk — ⌘M, the find-bar index, presence.
    isRemoteNode: isRemoteTranscriptNode,
    // A remote GROK node's conversation, read on its host by session id (grok's file lives under the
    // host's $GROK_HOME, and the hook-derived local map names a path on the wrong machine). Same
    // remoteness and same master resolution as the claude legs above; the phone's `chat.page` reads
    // through this object too.
    readRemoteGrok: createReadRemoteGrokChat({
      isRemote: isRemoteTranscriptNode,
      target: sshTargetForNode,
      run: (rt, cmd) =>
        sshProjectManager
          ? sshProjectManager.sshRun(childArgs(rt.conn, rt.controlPath, cmd))
          : Promise.resolve({ code: 1, stdout: '' })
    })
  }
  registerTranscriptIpc(transcriptIpcDeps)
  // The ⌘M composer's `/` catalog. Core reads a local node's folders itself; the one thing this shell
  // adds is the remote leg — ONE ssh round trip over the node's master (the same resolution the
  // transcript legs above use), so an SSH node's commands and skills are the HOST's.
  // Named: the phone's `chat.status` catalog (hostBridge.chat) reads through the same deps.
  const chatCatalogDeps: ChatCatalogDeps = {
    isRemoteNode: isRemoteTranscriptNode,
    runRemote: async (nodeId, cmd) => {
      const rt = sshTargetForNode(nodeId)
      if (!rt || !sshProjectManager) return null
      return sshProjectManager.sshRun(childArgs(rt.conn, rt.controlPath, cmd))
    }
  }
  registerChatCatalogIpc(chatCatalogDeps)
  // "Open recent": this machine's agent histories (both shells register it — core/recent-conversations.ts).
  registerRecentConversationsIpc()

  initTranscriptIndex(() => settingsStore.get().claudeAccounts ?? [])
  corePlatform.handle(IPC.transcriptSearch, (query: string) => searchTranscripts(query))
  // Populate the context meter without a live hook event: the renderer calls this on mount (the
  // continuing session may be idle after a restart). The routing — which agent's locator, which
  // agent's tail, local or remote — lives in core so the Server Edition serves it too; this shell
  // supplies the one thing core cannot have, the remote leg (it needs a ControlMaster).
  registerContextEnsureIpc({
    scopeKey: ({ nodeId }) => nodeId ? remoteCodexContext.scopeKey(nodeId) : undefined,
    // One tail per agent, matching the hook raw-listener's routing exactly. `undefined` is the
    // legacy call shape and stays on claude's tail. Grok is absent on purpose: its meter reads a
    // hook-derived `signals.json` path that no locator can reconstruct after a restart, so it has
    // nothing to rehydrate from and gets no meter rather than somebody else's numbers.
    tailFor: (agentId) => {
      switch (agentId) {
        case undefined:
        case 'claude':
          return contextTail
        case 'codex':
          return codexContextTail
        case 'gemini':
          return geminiContextTail
        case 'cursor':
          return cursorContextTail
        case 'antigravity':
          return antigravityContextTail
        default:
          return undefined
      }
    },
    ensureRemote: createRemoteContextEnsure({
      isRemoteNode: (nodeId) => !!ptyManager.sshRemoteForNode(nodeId) || !!workspaceStore.sshProjectIdForNode(nodeId),
      codex: remoteCodexContext.ensure,
      claude: remoteContextTail,
      locateClaude: ({ sessionId, cwd, accountId, nodeId }) =>
        remoteTranscriptRefFor(sessionId, cwd, accountId, nodeId)
    })
  })
  // The remote half of a handoff. Same three-line shape as the context-link deps above and for
  // the same reason: reading (and here also WRITING) on an SSH project's host is the one thing
  // the handoff builder cannot answer for itself. Absent deps ⇒ local-only, as before.
  const handoffRemote: HandoffRemote = {
    isRemoteNode: (nodeId) => !!ptyManager.sshRemoteForNode(nodeId),
    hookedTranscriptPath: (nodeId) => transcriptPathOf(nodeId),
    readRemoteFile: async (nodeId, filePath, maxBytes) => {
      const rt = ptyManager.sshRemoteForNode(nodeId)
      if (!rt) return null
      const text = await remoteFile.readTail(
        { conn: rt.conn, controlPath: rt.controlPath, path: filePath },
        maxBytes
      )
      return text || null
    },
    writeRemoteFile: async (nodeId, filePath, content) => {
      const rt = ptyManager.sshRemoteForNode(nodeId)
      if (!rt || !sshProjectManager) return false
      try {
        const { code } = await sshProjectManager.sshRun(
          sshWriteArgs(rt.conn, rt.controlPath, filePath, content),
          content
        )
        return code === 0
      } catch {
        return false
      }
    }
  }
  corePlatform.handle(
    IPC.handoffBuild,
    (
      sessionId: string,
      agentId: string,
      sourceNodeId: string,
      cwd: string | undefined,
      accountId: string | undefined
    ) => buildHandoff({ sessionId, agentId, sourceNodeId, cwd, accountId, remote: handoffRemote })
  )

  // Agent-integration consent (issue #744): the ONE writer of user-owned agent config on this
  // machine — status hooks and skills, per consented agent, system dirs and every local managed /
  // linked account dir. Nothing is written for an agent the user has not enabled; a declined one
  // is cleaned up. Re-runs whenever the consent or the local account list changes.
  const integrations = createIntegrationLifecycle({
    settings: () => settingsStore.get(),
    userDataDir: () => app.getPath('userData'),
    shims: () => ({ canvas: canvasControlShimPath(), context: contextLinkShimPath() })
  })
  registerIntegrationLifecycle(integrations)
  integrations.reconcile()
  settingsStore.onChange((s) => integrations.onSettingsChanged(s))
  registerIntegrationIpc(integrations)
  // Fan a normalized agent event to BOTH consumers: the renderer's agentStatus store (canvas badge)
  // and the mobile-facing mirror. Named so the deterministic-approval answer handler below can reuse
  // it for the optimistic flip.
  const emitAgentStatus = (e: NormalizedAgentEvent): void => {
    // Claude subagent events first become one card per child (claudeSubagents); every other event
    // comes back as itself, so for them this loop runs exactly once, over `e`.
    for (const out of claudeSubagents.apply(e)) {
      // Record FIRST: recordAgentEvent computes the stash-priority classification and returns the
      // event ENRICHED for a needs-you edge (a question strips its pendingId), so the canvas keys off
      // the same single source of truth as the mirror/phone. Then broadcast the enriched event.
      const enriched = recordAgentEvent(out) ?? out
      // The hand-over tracker FIRST: it stamps when a station's turn starts and ends, and the
      // messaging queue below may flush new work into the station on this very `done`.
      stationHandovers.onAgentEvent(enriched)
      // A station that starts a DIFFERENT session drops the report its old one made — before the
      // renderer hears the event, so no `--after-success` can fire on it in between.
      stationOutcomes.onAgentEvent(enriched)
      // Every app window (the main one and each pop-out) and every relay peer: a joined team tab
      // keeps the host's agent status in its own session store (a scoped guest hears only its
      // project's nodes — filterScopedEvent). `broadcast` reaches all three.
      corePlatform.broadcast(IPC.agentStatus, enriched)
      // Feed the macOS Notch HUD its prompt (ev.task on newTurn) + subagent grouping (no-op off/non-darwin).
      notchHudOnAgentEvent(enriched)
      // Agent messaging taps the SAME stream: the sender's newTurn resets its fan-out budget, and
      // an open delivery receipt watch is satisfied by the target's verified advance.
      onMessagingAgentEvent(enriched)
      // …and so does the station-failure monitor: an errored turn, a needs-you edge, and the
      // successful turn that re-arms a station's notice all ride this one stream.
      stationNotices.onAgentEvent(enriched)
    }
  }
  hookServer.setListener(emitAgentStatus)
  // Cursor NEEDS YOU: up to three pane reads per tool call still pending (core/agents/cursor-approval.ts).
  hookServer.setPaneReader((nodeId) => ptyManager.captureSession(nodeId))
  // Deterministic hook-reply approvals (docs/hook-reply-approvals.md): the canvas Approve/Deny
  // buttons (and any relay client) answer a held Claude permission hook here. Route by the node's
  // project: an SSH project's hook runs on the REMOTE host (write over its ControlMaster), a local
  // project's on THIS machine (write under os.homedir() — the hook uses $HOME, which may differ from
  // the project cwd). pendingId is validated before it is interpolated into any path/command.
  // The held request's I/O for a node — shared with the phone's `agent.answer` (hostBridge.chat) so
  // both answer paths reach the SAME host the same way.
  const heldPermissionIoFor = (nodeId: string, pendingId: string): HeldPermissionIo => {
    const sshProjectId = workspaceStore.sshProjectIdForNode(nodeId)
    return sshProjectId && sshProjectManager
      ? {
          readPending: () => sshProjectManager!.readPendingRequest(sshProjectId, pendingId),
          write: (content) => sshProjectManager!.writePendingAnswer(sshProjectId, pendingId, content)
        }
      : localHeldPermissionIo(pendingId, homedir())
  }
  corePlatform.handle(IPC.agentAnswerPermission, async (payload: AnswerPermissionPayload) => {
    const { nodeId, pendingId } = payload ?? ({} as AnswerPermissionPayload)
    if (typeof nodeId !== 'string' || !isValidPendingId(pendingId)) return false
    // The ONE answer body both shells share (core/agents/permission-decision.ts): read the held
    // request on the host the agent runs on, validate + build the decision there, write it back.
    // A structured answer is refused without a readable request; the legacy words are not.
    const io = heldPermissionIoFor(nodeId, pendingId)
    const res = await answerHeldPermission(pendingId, { decision: payload.decision, answer: payload.answer }, io)
    // Optimistic flip: on a successful write, emit the same synthetic "answered" transition the
    // held hook's second POST will produce, so the NEEDS YOU badge clears instantly instead of
    // waiting for that POST to round-trip. The later hook POST is an idempotent duplicate (a
    // same-state working re-assert is a no-op). See docs/hook-reply-approvals.md.
    if (res.ok && res.decision) {
      const ev = syntheticAnsweredEvent(nodeId, pendingId, res.decision)
      if (ev) emitAgentStatus(ev)
    }
    return res.ok
  })
  // Read-a-finished-session ack (this feature): the renderer's unread-clear funnel calls it when the
  // just-read node's latest state is `done`. The mirror resolves the node's done inbox event(s)
  // (phone Inbox archives the card) and re-sends an 'end' live-update so the paired phone dismisses
  // its lingering DONE Live Activity. Fire-and-forget; the mirror no-ops with no unresolved done.
  corePlatform.handle(IPC.agentSubagentSnapshot, () => subagentReplay.snapshot())
  // The host's per-node agent states off the mirror, for a relay tab that joins late (bug D).
  registerAgentStatusSnapshotIpc(corePlatform)
  corePlatform.handle(IPC.agentAckDone, (nodeId: string) => {
    ackDone(nodeId)
  })
  // Phone→host read-acks (this feature, the other direction): the phone drops
  // `~/.nodeterm/acks/<nodeId>.seen` on the SESSION host when it READS a finished session. For each
  // ack: `ackDone` (mirror resolves the done event → phone Inbox archives it + the paired phone's
  // DONE Live Activity dismisses) AND `agent:unread-clear` so the desktop renderer drops the node's
  // unread flag WITHOUT re-acking (external clear — the ack already happened phone-side; a re-ack
  // would loop). ONE 15s cadence drives BOTH: the LOCAL fs sweep (cheap dir-mtime gate) for
  // local-project nodes, and a REMOTE sweep of each connected SSH project's host over its
  // ControlMaster (a Mac→SSH node's acks land on the REMOTE fs, invisible to the local sweep).
  // sshProjectManager is created below; the tick resolves it lazily.
  // Session budget: reap long-idle DETACHED nt- tmux sessions on THIS machine under memory
  // pressure or past a count cap (core/session-budget.ts — the tmux counterpart of the WebGL
  // budget). Attached sessions are never touched; a reaped node cold-restores on next open.
  // The cap covers this instance's own sessions; another nodeterm's go only under real pressure.
  // Local sockets only — a remote SSH host's sessions are reaped by that host's own
  // nodeterm-server (under pressure), never across the wire. Timer is unref'd; no explicit stop needed.
  // `shadowed` subtracts our own control-mode shadows from tmux's attached flag: a shadow is a real
  // tmux client but NOT a watcher, so a shadowed session must stay exactly as cullable as an idle
  // detached one (see PtyManager.shadowedTmuxSessions).
  // `readMem: hostMemReader()` — the SAME platform-aware reader the memory-pressure monitor uses,
  // and for the same reason. On darwin it returns null, so `planReap` sees no pressure signal and
  // only the detached-count cap can trigger a cull.
  //
  // Available BYTES is not macOS's pressure signal. Measured on a 24 GB Mac (2026-08-12): 82% used,
  // 8.38 GB compressed, 1.77 GB swap in use — and macOS's own Memory Pressure graph GREEN. A
  // 10%-available watermark fires in states the OS itself calls healthy, so a byte trigger there
  // culls sessions on a machine macOS says is fine. Fixing readMemInfo made the bytes HONEST; it
  // did not make them the right instrument.
  //
  // This is not a regression of the reaper's purpose on macOS: the count cap still bounds
  // accumulation, the pty-pressure monitor covers the resource that actually ran out, and the
  // session-memory panel gives the user the visibility to cull deliberately.
  const sessionReaper = createSessionReaper({
    tmuxBin: () => ptyManager.getTmuxBin(),
    shadowed: (socket) => ptyManager.shadowedTmuxSessions(socket),
    // No tmux (Windows): the session host's sessions are reaped under the same budget rules.
    sessionHost: () => ptyManager.sessionHostReaperBackend()
  })
  sessionReaper.start()
  // Memory pressure (core/memory-pressure.ts): the reaper's own 10-minute timer is the steady
  // state; this is the fast path. On a watermark crossing the renderer runs its reclaim levers
  // (hidden WebGL contexts, parked terminals) and a CRITICAL reading also sweeps the reaper NOW
  // rather than waiting out its timer. Both levers are idempotent and the monitor re-fires at most
  // once a minute. The send goes through `sendToMain`, which resolves the window AT SEND TIME and
  // no-ops while it is closed (macOS keeps the app alive without one) — the monitor's own
  // try/catch is the backstop, not the primary.
  //
  // The kernel leg (macOS only — absent elsewhere) is the one that actually fires there: the byte
  // leg is silent on darwin and main's RSS never nears 4 GB. It runs the renderer levers ONLY, on an
  // escalation of `kern.memorystatus_vm_pressure_level` (at most once per KERNEL_LEVER_GAP_MS at
  // the same severity, so a flapping level does not re-run them); a kernel CRITICAL deliberately does
  // NOT sweep the reaper yet — that is a separate, separately measured step (#211).
  createMemoryPressureMonitor({
    onPressure: (severity) => {
      sendToAppWindows(IPC.appMemoryPressure, severity)
      if (severity === 'critical') void sessionReaper.sweep()
    },
    onKernelPressure: (severity) => sendToAppWindows(IPC.appMemoryPressure, severity)
  }).start()
  // Pty-device pressure (core/pty-pressure.ts): the OTHER way this machine runs out, and the one
  // that actually happened. The memory monitor above could not see it — during the 2026-08-11
  // incident RAM was plentiful while `/dev/ttys*` was full, so the reaper never woke and the user
  // got no warning at all, just terminals that stopped opening. Same shape as the memory leg: tell
  // the renderer (which raises a banner) on every band change, and sweep the reaper NOW on
  // critical — a reaped detached session returns its pty device, which is exactly the resource in
  // short supply. Transitions only, re-announced at most every five minutes.
  //
  // The sweep is passed `pressure: 'pty'` because a bare `sweep()` here would plan NOTHING: the
  // budget's own triggers are memory and a detached-count cap, and the incident profile clears
  // both (healthy RAM, under the cap). The reason grants the same batch allowance low memory
  // would and widens no exemption — attached and in-grace sessions stay untouchable.
  const ptyPressure = createPtyPressureMonitor({
    onLevel: (reading) => {
      sendToAppWindows(IPC.ptyPressure, reading)
      if (reading.level === 'critical') void sessionReaper.sweep({ pressure: 'pty' })
    }
  })
  ptyPressure.start()
  // The banner's "Fix automatically…" button. Registered, never called on our own initiative: it
  // raises `kern.tty.ptmx_max` behind macOS's own admin-password dialog. Its success re-announces
  // through the monitor's funnel, so the banner clears without waiting out the next tick.
  registerPtmxLimitHandler(corePlatform, { announce: (reading) => ptyPressure.announce(reading) })
  // Session memory (docs/superpowers/specs/2026-08-10-session-memory-panel-design.md): the pill's
  // cheap RAM read plus the on-demand per-session breakdown. An SSH project's sessions live on ITS
  // host, so they are read THERE over the project's ControlMaster — the same injection Context Link
  // and remote usage use (core owns the command + the parsing, main owns the master).
  // `sshProjectManager` is assigned far below, so both closures resolve it lazily; they only ever
  // run after a project has connected.
  startSessionMemoryService({
    tmuxBin: () => ptyManager.getTmuxBin(),
    // Zellij-backed sessions are not in the tmux sweep; the panel says how many it did not measure.
    unmeasuredSessions: () => ptyManager.zellijSessionCount(),
    // Windows (no tmux): the session host's sessions; undefined where it is not the backend.
    sessionHost: () => ptyManager.sessionHostListing(),
    // The panel's "nodeterm itself" group: pids, types and CPU time only. Memory
    // is NOT taken from here — on macOS `memory.workingSetSize` is resident size and misses the GPU
    // helper's IOSurfaces (footprint 1557-1845 MB vs 96-153 MB), and `privateBytes` is Windows-only;
    // core looks each pid up in the sweep's own footprint table instead. Called once per panel
    // sweep, never on a timer.
    appProcesses: () =>
      app.getAppMetrics().map((m) => ({
        pid: m.pid,
        type: m.type,
        ...(typeof m.cpu.cumulativeCPUUsage === 'number' ? { cpuSeconds: m.cpu.cumulativeCPUUsage } : {})
      })),
    remote: {
      // Identity, not liveness: a DISCONNECTED SSH project is still someone else's machine, and
      // `connectedHosts()` alone would answer "local" for it — exactly the window the service's
      // refusal exists for. The workspace index is the connection-independent source; the live
      // masters are OR-ed in for a project the index has not (yet) listed. See sshScopePredicate.
      isRemoteProject: sshScopePredicate({
        sshProjectIds: () => workspaceStore.sshProjectIds(),
        connectedProjectIds: () =>
          (sshProjectManager?.connectedHosts() ?? []).map((h) => h.projectId)
      }),
      run: async (projectId, command) => {
        const mgr = sshProjectManager
        const ref = mgr?.refForProject(projectId)
        if (!mgr || !ref) return null
        try {
          const { code, stdout } = await mgr.sshRun(childArgs(ref.conn, ref.controlPath, command))
          // Gated on the exit code, unlike the usage runner: every command in the generated script
          // ends `|| true`, so a completed read exits 0 unconditionally. A non-zero code therefore
          // means ssh itself could not run it — a dead ControlMaster reports exactly that, with an
          // EMPTY stdout ("Control socket connect(…): No such file or directory" goes to stderr).
          // Passing that empty string on would leave "the host answered nothing" to be inferred
          // from a missing marker; `null` says "we could not look" outright.
          if (code !== 0) return null
          return stdout
        } catch {
          return null
        }
      }
    }
  })
  // Live links were retired (2026-11): remove the old store's files (sealed link secrets, password
  // hashes) from userData once per boot. Never throws; ENOENT is the normal case.
  void removeRetiredLiveLinkData(corePlatform.userDataDir)
  // Dev-server ports (CLAUDE.md → Dev-server ports). Same identity predicate and the same
  // exit-code-gated runner shape as session memory above; forwarding rides the project's master.
  const devPorts = startDevPortsService({
    tmuxBin: () => ptyManager.getTmuxBin(),
    // Windows: the session host's panes, probed with one PowerShell call (core/dev-ports.ts).
    sessionHost: () => ptyManager.sessionHostListing(),
    remote: {
      isRemoteProject: sshScopePredicate({
        sshProjectIds: () => workspaceStore.sshProjectIds(),
        connectedProjectIds: () =>
          (sshProjectManager?.connectedHosts() ?? []).map((h) => h.projectId)
      }),
      run: async (projectId, command) => {
        const mgr = sshProjectManager
        const ref = mgr?.refForProject(projectId)
        if (!mgr || !ref) return null
        try {
          // The script always ends with an unconditional echo: a non-zero code is ssh itself failing.
          const { code, stdout } = await mgr.sshRun(childArgs(ref.conn, ref.controlPath, command))
          return code === 0 ? stdout : null
        } catch {
          return null
        }
      },
      forward: {
        refForProject: (projectId) => sshProjectManager?.refForProject(projectId),
        run: (args) =>
          sshProjectManager ? sshProjectManager.sshRun(args) : Promise.resolve({ code: -1, stdout: '' })
      }
    }
  })
  // A node's session ending (delete, recycle) takes its dev server with it — cancel its forwards.
  ptyManager.onSessionEnded((nodeId) => void devPorts.registry?.nodeEnded(nodeId))
  // A master that went away took its listeners with it; forget them so the menu offers again.
  onSshProjectStatus((e) => {
    if (e.status !== 'connected' && e.status !== 'connecting') devPorts.registry?.projectDisconnected(e.projectId)
  })
  // One handler pair for every phone read-ack arrival path: the local `.seen` sweep, the SSH hosts'
  // remote sweep below, and the relay's `inbox.ack` (relay-only hosts — see hostBridge.relayExtras).
  // The unread clear goes to every app window: a popped-out project's node shows its own dot.
  const phoneReadAckHandlers: AckSweepHandlers = {
    ackDone,
    onUnreadClear: (id) => sendToAppWindows(IPC.agentUnreadClear, id)
  }
  const ackSweeper = createAckSweeper({ handlers: phoneReadAckHandlers })
  let remoteAckSweepBusy = false
  const ackSweepTimer = setInterval(() => {
    ackSweeper.sweep()
    if (remoteAckSweepBusy || !sshProjectManager) return
    remoteAckSweepBusy = true
    void sshProjectManager
      .sweepRemoteAcks()
      .then((ids) => {
        for (const id of ids) applyPhoneReadAck(id, phoneReadAckHandlers)
      })
      .catch(() => {})
      .finally(() => {
        remoteAckSweepBusy = false
      })
  }, 15_000)
  ackSweepTimer.unref?.()
  // Push grants on the connected SSH hosts (core/remote-push-grants.ts). Its own, slower cadence:
  // unlike an ack — which the phone waits on — a grant only has to be fresh by the time something
  // is actually pushed, and the phone re-drops it long before it expires. One ssh exec per
  // connected host per minute, and none at all with no SSH project open.
  let remoteGrantSweepBusy = false
  const grantSweepTimer = setInterval(() => {
    if (remoteGrantSweepBusy || !sshProjectManager) return
    remoteGrantSweepBusy = true
    void sshProjectManager
      .readRemoteGrants()
      .then((grants) => remoteGrants.set(grants))
      .catch(() => {})
      .finally(() => {
        remoteGrantSweepBusy = false
      })
  }, 60_000)
  grantSweepTimer.unref?.()
  // Sweep stale request/answer files (~/.nodeterm/pending) on boot + hourly — orphans from killed
  // sessions that never got an answer. Local only; a remote host runs its own sweep if it hosts
  // nodeterm, else the files age out harmlessly.
  startPendingSweep(homedir())
  // Security: hook POSTs now arrive over the remote reverse tunnel too (SSH Phase 2a), so a
  // forged/remote POST could set transcript_path to an arbitrary LOCAL path (e.g. ~/.ssh/id_rsa)
  // and have the app read it. The tails read the LOCAL filesystem; legitimate LOCAL transcripts
  // live under the system default `~/.claude/projects` OR a managed account's
  // `{userData}/claude-accounts/<id>/projects` (id-validated so a forged POST can't traverse out
  // — see isSafeLocalTranscriptPath). Phase 2a does NOT tail remote transcripts (that's 2b), so we
  // jail transcript_path to those roots and skip the read otherwise. Returns the path only when it
  // resolves under an allowed root.
  const safeTranscriptPath = (tp: string | undefined): string | undefined => {
    if (!tp) return undefined
    const abs = resolve(tp)
    // codexHome() honors $CODEX_HOME — a relocated codex (the snap-codex case this project has hit
    // before) would otherwise fail the jail and its meter would silently never fill.
    // grokHomeDir() honors $GROK_HOME for the same reason and with the same failure shape: closed,
    // so a relocated grok home would silently never resolve a context link. BOTH shells pass it
    // (invariant 11) — a jail widened in one shell only is a feature the Server Edition lacks with
    // nothing to say so.
    // Linked accounts' dirs come from SETTINGS, never from the POST — `<dir>/projects/**` only,
    // so `~/.claude-2/.ssh` is as refused as it ever was. Without them the meter and the subagent
    // cards silently never fill for a pane running the user's own CLAUDE_CONFIG_DIR.
    return isSafeLocalTranscriptPath(
      abs,
      homedir(),
      app.getPath('userData'),
      codexHome(),
      grokHomeDir(),
      linkedClaudeConfigDirs()
    )
      ? abs
      : undefined
  }
  // Remote analogue of safeTranscriptPath: a remote node's transcript_path is a remote absolute
  // path arriving over the reverse tunnel — a forged POST must not read an arbitrary remote file.
  // The jail (both allowed roots, incl. a managed remote account's) is pure + unit-tested in
  // claude-accounts-core.
  const safeRemoteTranscriptPath = (
    tp: string | undefined,
    remoteHome: string | undefined
  ): string | undefined => {
    if (!tp) return undefined
    const abs = posix.resolve(tp)
    return isSafeRemoteTranscriptPath(abs, remoteHome) ? abs : undefined
  }
  const SUBAGENT_TOOLS = new Set(['Agent', 'Task'])
  // Hook server validates session-env capacity and caller identity once for both shells.
  hookServer.setRawListener((agentId, nodeId, payload, _meta) => {
    if (agentId === 'cursor') {
      // One shared step (core/cursor-chat.ts `applyCursorRaw`): subagent cards, the meter, and the
      // child-event guard. A remote node gets cards but no meter (its chat is on the host).
      applyCursorRaw(
        {
          tail: cursorContextTail,
          subagents: cursorSubagents,
          nodeSession: nodeContextSession,
          isRemote: (id) => !!(ptyManager.sshRemoteForNode(id) || workspaceStore.sshProjectIdForNode(id))
        },
        nodeId,
        payload
      )
      return
    }
    if (agentId === 'grok') {
      // This branch records two associations, neither of which grok's envelope states outright.
      // Everything the claude path does below hangs off `transcript_path`. Grok DOES send one --
      // `transcriptPath`, MEASURED on 1.0.13 in 14 of 15 captured payloads -- but it names
      // `updates.jsonl`, which holds no readable conversation, so this path deliberately ignores
      // the advertised value and derives the session directory instead. Core
      // owns the node/session/directory transition (`applyGrokHookSession`) so desktop and Server
      // Edition cannot implement different event branches. Written inline, that transition existed
      // in two copies and neither knew it. (An earlier version of this comment claimed PostCompact
      // mints a NEW session id and retires the prior one. Measured on 1.0.13: it does not —
      // `pre_compact` and `post_compact` carry the SAME id — and the branch that acted on the
      // belief is gone. SessionEnd is the only event that retires an id.)
      //
      // What stays HERE is what needs a shell to exist: the per-shell context tail and the phone
      // mirror. `plan` carries the decoded event/session/cwd, so the dialect is still decoded in
      // exactly one place.
      const plan = applyGrokHookSession(nodeId, payload, nodeContextSession)
      // Context meter: grok's numbers are NOT in the transcript, so the advertised `transcriptPath`
      // has nothing here to point at. They live in
      // `signals.json`, the sibling of `chat_history.jsonl`, which is why this tail is tracked from
      // the DERIVED directory rather than from a hook field — and why it is created with
      // `wholeFile` (that file is rewritten in place, not appended to).
      if (plan.sessionId && plan.cwd) {
        const dir = grokSessionDir({
          sessionsDir: grokSessionsDir(),
          cwd: plan.cwd,
          sessionId: plan.sessionId
        })
        if (dir) grokContextTail.track(plan.sessionId, join(dir, GROK_SIGNALS_FILE))
      }
      // node → what it is doing NOW (the phone's per-node activity line).
      //
      // §8.3 of docs/grok-agent.md said grok's file hooks "never send PreToolUse", so calling this
      // was a no-op and it was deleted. MEASURED on 1.0.13 (2026-09-02), that is wrong in wording
      // and right in effect: grok DOES publish the event, spelled `pre_tool_use` — its own
      // snake_case — and `recordRawToolEvent` gates on the exact string `PreToolUse`, so the gate
      // never matched. The blocker was a SPELLING, not an absence, which is why deleting the call
      // looked correct and closed the door on a working feature.
      //
      // Translated here rather than by loosening that gate: the mirror is claude-shaped on purpose.
      // `toolActivity` knows grok's fifteen tool names, so the line reads "Reading fichero.txt",
      // never a claude phrase.
      const g = grokRawFields(payload)
      if (nodeId && plan.event === 'pretooluse' && g.toolName) {
        recordRawToolEvent(nodeId, {
          hook_event_name: 'PreToolUse',
          tool_name: g.toolName,
          tool_input: g.toolInput
        })
      }
      // The turn is over: clear the activity line the same way the claude path does.
      if (nodeId && (plan.event === 'stop' || plan.event === 'sessionend')) {
        recordRawToolEvent(nodeId, { hook_event_name: 'Stop' })
      }
      // 3. SUBAGENT CARDS. Keyed by `subagentId` — the per-instance id, and the ONLY id both
      // events share. On SubagentStart `sessionId` is the PARENT's; on SubagentStop it is the
      // CHILD's own. Keying on it would file the start and the stop under different cards, and the
      // started one would never close: a badge lit forever, with no error to show for it.
      //
      // The child's transcript is DERIVED from `subagentId`, never taken from the payload's
      // `transcriptPath`. On the start that path is the PARENT's session — following it paints the
      // parent's conversation inside the child's card, full and plausible and somebody else's — and
      // on the stop the directory is finally the child's but the file is still `updates.jsonl`,
      // which parses to nothing. Both spellings of that trap are documented at `handoff/locate.ts`.
      if (g.subagentId && g.cwd) {
        if (g.event === 'subagentstart') {
          const childDir = grokSessionDir({
            sessionsDir: grokSessionsDir(),
            cwd: g.cwd,
            sessionId: g.subagentId
          })
          if (childDir) {
            subagentTail.trackFile(
              g.subagentId,
              join(childDir, GROK_CHAT_HISTORY_FILE),
              createGrokSubagentFormatter
            )
            if (nodeId) {
              const set = nodeSubagents.get(nodeId) ?? new Set<string>()
              set.add(g.subagentId)
              nodeSubagents.set(nodeId, set)
            }
          }
        } else if (g.event === 'subagentstop') {
          subagentTail.finish(g.subagentId)
          if (nodeId) nodeSubagents.get(nodeId)?.delete(g.subagentId)
        }
      }
      // A CHILD's teardown is not this node's. `session_end` carries `subagentType` only in a
      // subagent session (measured: 2 of the 4 captured ends had it, and those two were the
      // children). Without this guard a subagent finishing would forget the PARENT's session
      // directory and clear its context tail — the node would go quiet mid-turn.
      if (g.event === 'sessionend' && g.subagentType) return
      // Forgetting the MAP entry and untracking the TAIL are two different things and neither
      // substitutes for the other: `applyGrokHookSession` did the first (and does it for PostCompact
      // too, which this call site cannot see). The tail is this shell's, so it is released here.
      if (plan.forgetSessionId) grokContextTail.untrack(plan.forgetSessionId)
      return
    }
    // gemini and codex both carry `transcript_path` in their hook envelope (gemini: the base input
    // schema of its bundled `docs/hooks/reference.md:48-58`; codex: the same claude-shaped envelope,
    // whose own hook wire structs name session_id/transcript_path/cwd/hook_event_name), so the
    // meter needs no path DERIVATION the way grok's does — only its own token reader. The path is
    // jailed by the same `safeTranscriptPath` claude uses (widened to those two agents' transcript
    // roots), because a forged POST could otherwise aim a file read at an arbitrary local path.
    if (agentId === 'gemini' || agentId === 'codex') {
      const p = payload as {
        session_id?: string
        transcript_path?: string
        hook_event_name?: string
        agent_id?: string
      }
      // Resolve on the owning host. Child rollouts cannot replace the parent's context.
      if (nodeId && (ptyManager.sshRemoteForNode(nodeId) || workspaceStore.sshProjectIdForNode(nodeId))) {
        if (agentId === 'codex') void remoteCodexContext.hook(nodeId, p)
        return
      }
      // Codex subagent events (spawn_agent), BEFORE the meter track: every agent_id-tagged event
      // carries the PARENT's session_id with the CHILD's rollout as transcript_path (measured,
      // codex-cli 0.146.0 — SubagentStart and the child's own tool events alike), so falling
      // through would re-point the parent's context meter at the child's rollout. The tail is the
      // shared subagentTail instance: releaseNodeTails/SessionEnd cleanup then covers codex ids
      // through the same nodeSubagents bookkeeping claude uses.
      if (agentId === 'codex' && p.agent_id) {
        if (p.hook_event_name === 'SubagentStart') {
          subagentTail.trackFile(
            p.agent_id,
            safeTranscriptPath(p.transcript_path),
            createCodexSubagentFormatter
          )
          if (nodeId) {
            const set = nodeSubagents.get(nodeId) ?? new Set<string>()
            set.add(p.agent_id)
            nodeSubagents.set(nodeId, set)
          }
        } else if (p.hook_event_name === 'SubagentStop') {
          subagentTail.finish(p.agent_id)
          if (nodeId) nodeSubagents.get(nodeId)?.delete(p.agent_id)
        }
        return
      }
      const transcriptPath = safeTranscriptPath(p.transcript_path)
      const tail = agentId === 'gemini' ? geminiContextTail : codexContextTail
      if (p.session_id && transcriptPath) tail.track(p.session_id, transcriptPath)
      if (nodeId && p.session_id) nodeContextSession.set(nodeId, p.session_id)
      // gemini subscribes SessionEnd (GEMINI_HOOK_EVENTS); codex does NOT today (CODEX_EVENTS stops
      // at Stop), so for codex the tail is released by `releaseNodeTails` on pty:destroy/recycle
      // instead. Handling it here regardless costs nothing and is correct the day codex's event
      // list grows.
      if (p.hook_event_name === 'SessionEnd' && p.session_id) tail.untrack(p.session_id)
      return
    }
    if (agentId === 'antigravity') {
      const p = payload as {
        conversationId?: string
        transcriptPath?: string
        modelName?: string
      }
      rememberAntigravityModel(p.modelName)
      const transcriptPath = safeTranscriptPath(p.transcriptPath)
      if (p.conversationId && transcriptPath) {
        antigravityContextTail.track(p.conversationId, transcriptPath)
      }
      if (nodeId && p.conversationId) nodeContextSession.set(nodeId, p.conversationId)
      if (nodeId && p.conversationId && transcriptPath) {
        setNodeTranscript(nodeId, p.conversationId, transcriptPath)
      }
      return
    }
    if (agentId !== 'claude') return
    // Mirror the per-node "what it's doing now" activity line for the phone (mobile-usage-inbox).
    // Runs BEFORE the local/remote split so it covers remote (SSH) nodes too — it needs only
    // tool_name/tool_input, never the transcript path the split routes on.
    recordRawToolEvent(nodeId, payload)
    // Cursor runs claude.sh too (Claude settings import), often with a CHILD's chat id: recording it
    // here re-pointed the node's session, so the parent's cursor tail leaked past pty:destroy.
    if (isCursorPayload(payload)) return
    // Claude's native subagent hooks, BEFORE the child-event gate below: that gate ignores every
    // agent_id-tagged payload, and these carry the CHILD's agent_id with the PARENT's
    // transcript_path. All they drive here is the child's own transcript tail, started at
    // SubagentStart at the path derived from the parent's (the start does not name the file; the
    // stop does, too late) — on the node's host for a remote node, jailed like every other remote
    // path, and with no meta.json polling over ssh. The stop needs nothing here: the lifecycle's
    // onRelease ends the tail. Same branch as the Server Edition's, plus the remote leg.
    const native = payload as { hook_event_name?: string; agent_id?: unknown; transcript_path?: string }
    if (native.hook_event_name === 'SubagentStart' || native.hook_event_name === 'SubagentStop') {
      if (native.hook_event_name === 'SubagentStart' && isClaudeAgentId(native.agent_id)) {
        const agentChild = native.agent_id
        const rtn = nodeId ? ptyManager.sshRemoteForNode(nodeId) : undefined
        let tracked = false
        if (rtn) {
          const parent = safeRemoteTranscriptPath(
            native.transcript_path,
            sshProjectManager?.remoteHomeForControlPath(rtn.controlPath)
          )
          const file = parent ? claudeSubagentTranscriptPath(parent, agentChild) : undefined
          if (file) {
            remoteSubagentTail.track(agentChild, { conn: rtn.conn, controlPath: rtn.controlPath, path: file })
            tracked = true
          }
        } else {
          const parent = safeTranscriptPath(native.transcript_path)
          const file = parent ? claudeSubagentTranscriptPath(parent, agentChild) : undefined
          subagentTail.trackFile(agentChild, file)
          tracked = !!file
        }
        if (nodeId && tracked) {
          const set = nodeSubagents.get(nodeId) ?? new Set<string>()
          set.add(agentChild)
          nodeSubagents.set(nodeId, set)
        }
      }
      return
    }
    if (ignoreQuestionHook(nodeId, payload)) return
    const p = payload as {
      hook_event_name?: string
      session_id?: string
      transcript_path?: string
      tool_name?: string
      tool_use_id?: string
      tool_response?: { status?: string; isAsync?: boolean }
    }
    // An async subagent's PostToolUse is only the launch ack — keep tailing its transcript;
    // the real end (task-notification via the context tails) releases it.
    const asyncLaunch = p.hook_event_name === 'PostToolUse' && isAsyncSubagentLaunch(p.tool_response)
    // REMOTE node: route to the remote tails/search, jailing the path under the project's remote
    // ~/.claude/projects. Diverges from the local path ONLY when the node has a live ssh remote.
    const rt = nodeId ? ptyManager.sshRemoteForNode(nodeId) : undefined
    if (rt) {
      const remoteHome = sshProjectManager?.remoteHomeForControlPath(rt.controlPath)
      const transcriptPath = safeRemoteTranscriptPath(p.transcript_path, remoteHome)
      if (p.session_id && transcriptPath) {
        const ref: RemoteFileRef = { conn: rt.conn, controlPath: rt.controlPath, path: transcriptPath }
        remoteContextTail.track(p.session_id, ref, _meta.contextWindow)
        // Hook-fed from now on: a later failed read must not drop it (see remote-transcript-page).
        rememberHookRef(remoteTranscriptRefs, p.session_id, ref)
      }
      if (nodeId && p.session_id) nodeContextSession.set(nodeId, p.session_id)
      // Context Link: remember the node's transcript path for remote nodes too. This branch used
      // to `return` without it, which is why a remote node was never readable through a link —
      // the local locators are no substitute (they search the wrong machine's disk, so
      // resolveLinkTranscript deliberately refuses them for remote nodes). The path stored is the
      // JAILED one, so a forged POST cannot aim a link read at an arbitrary remote file.
      if (nodeId && p.session_id && transcriptPath) setNodeTranscript(nodeId, p.session_id, transcriptPath)
      if (p.hook_event_name === 'SessionEnd' && p.session_id) {
        remoteContextTail.untrack(p.session_id)
        remoteTranscriptBySession.delete(p.session_id)
        locatedTranscriptSessions.delete(p.session_id)
      }
      if (p.tool_use_id && p.tool_name && SUBAGENT_TOOLS.has(p.tool_name) && transcriptPath) {
        const toolUseId = p.tool_use_id
        // Once this session has sent a native SubagentStart, the child brings its own tail there;
        // resolving a tool-keyed one would only poll the host with ssh execs for the same file.
        if (p.hook_event_name === 'PreToolUse' && !claudeSubagents.isNative(nodeId, p.session_id)) {
          remoteSubagentCancel.delete(toolUseId)
          remoteSubagentResolving.add(toolUseId)
          // Resolve the remote subagent file asynchronously (it appears shortly after), then track.
          // The `finally` always clears both bookkeeping sets so they can't accumulate dead ids.
          void resolveRemoteSubagentFile(rt, transcriptPath, toolUseId)
            .then((file) => {
              if (file && !remoteSubagentCancel.has(toolUseId)) {
                remoteSubagentTail.track(toolUseId, { conn: rt.conn, controlPath: rt.controlPath, path: file })
              }
            })
            .finally(() => {
              remoteSubagentResolving.delete(toolUseId)
              remoteSubagentCancel.delete(toolUseId)
            })
          if (nodeId) {
            const set = nodeSubagents.get(nodeId) ?? new Set<string>()
            set.add(toolUseId)
            nodeSubagents.set(nodeId, set)
          }
        } else if (p.hook_event_name === 'PostToolUse' && !asyncLaunch) {
          // Only cancel an in-flight resolve; if it already settled, adding here would leak.
          if (remoteSubagentResolving.has(toolUseId)) remoteSubagentCancel.add(toolUseId)
          remoteSubagentTail.untrack(toolUseId)
          if (nodeId) nodeSubagents.get(nodeId)?.delete(toolUseId)
        }
      }
      // Session over → release any still-tracked async subagent tails for this node.
      if (p.hook_event_name === 'SessionEnd' && nodeId) {
        for (const toolUseId of nodeSubagents.get(nodeId) ?? []) {
          if (remoteSubagentResolving.has(toolUseId)) remoteSubagentCancel.add(toolUseId)
          remoteSubagentTail.untrack(toolUseId)
        }
        nodeSubagents.delete(nodeId)
      }
      return
    }
    const transcriptPath = safeTranscriptPath(p.transcript_path)
    // Context-window meter: tail the session transcript (any event carrying both fields).
    if (p.session_id && transcriptPath) contextTail.track(p.session_id, transcriptPath, _meta.contextWindow)
    if (nodeId && p.session_id) nodeContextSession.set(nodeId, p.session_id)
    if (nodeId && p.session_id && transcriptPath) setNodeTranscript(nodeId, p.session_id, transcriptPath)
    if (p.hook_event_name === 'SessionEnd' && p.session_id) contextTail.untrack(p.session_id)
    // Subagent live transcript: track on PreToolUse / finish on PostToolUse for subagent tools.
    if (p.tool_use_id && p.tool_name && SUBAGENT_TOOLS.has(p.tool_name)) {
      if (p.hook_event_name === 'PreToolUse') {
        // Once this session has sent a native SubagentStart, the child brings its own tail there
        // (keyed by its agent_id); a tool-keyed tail would only read the same file twice.
        if (!claudeSubagents.isNative(nodeId, p.session_id)) subagentTail.track(p.tool_use_id, transcriptPath)
        if (nodeId) {
          const set = nodeSubagents.get(nodeId) ?? new Set<string>()
          set.add(p.tool_use_id)
          nodeSubagents.set(nodeId, set)
        }
      } else if (p.hook_event_name === 'PostToolUse' && !asyncLaunch) {
        subagentTail.finish(p.tool_use_id)
        if (nodeId) nodeSubagents.get(nodeId)?.delete(p.tool_use_id)
      }
    }
    // Session over → release any still-tracked async subagent tails for this node (their
    // task-notifications will never arrive once the session is gone).
    if (p.hook_event_name === 'SessionEnd' && nodeId) {
      for (const toolUseId of nodeSubagents.get(nodeId) ?? []) subagentTail.finish(toolUseId)
      nodeSubagents.delete(nodeId)
    }
  })

  // Releasing tails when a node's session ENDS — whichever way it ends. pty-manager handles the
  // same two channels to kill the tmux session; this extra listener tears down the per-node file
  // tailers so they stop polling a now-dead session:
  //  - pty:destroy — the user clicked × (the node is gone);
  //  - pty:recycle — "move into worktree" (the node stays, but its session is replaced, so the
  //    tails of the OLD session's transcript are just as dead; the respawned agent re-registers
  //    them under its new session id via the hook events).
  const releaseNodeTails = (nodeId: string): void => {
    claudeSubagents.forgetNode(nodeId)
    remoteCodexContext.release(nodeId)
    cursorSubagents.release(nodeId)
    releaseCursorRaw(nodeId)
    hookServer.releaseCursorNode(nodeId)
    const sessionId = nodeContextSession.get(nodeId)
    if (sessionId) {
      // Untrack both tails — untracking a non-tracked session is a no-op, so this is safe
      // regardless of whether the closed node was local or remote (avoids an ordering race
      // with pty-manager's own ptyDestroy handler clearing the ssh-remote registration).
      // Every agent's tail is untracked, not just claude's: `nodeContextSession` now holds gemini
      // and codex sessions too, and a tail nobody releases keeps polling a dead session's file
      // once a second forever. Only one of these can be tracking any given sessionId.
      contextTail.untrack(sessionId)
      geminiContextTail.untrack(sessionId)
      codexContextTail.untrack(sessionId)
      grokContextTail.untrack(sessionId)
      cursorContextTail.untrack(sessionId)
      antigravityContextTail.untrack(sessionId)
      remoteContextTail.untrack(sessionId)
      remoteTranscriptBySession.delete(sessionId)
      locatedTranscriptSessions.delete(sessionId)
      nodeContextSession.delete(nodeId)
    }
    const subs = nodeSubagents.get(nodeId)
    if (subs) {
      for (const toolUseId of subs) {
        subagentTail.finish(toolUseId)
        // Only cancel an in-flight resolve; if it already settled, adding here would leak.
        if (remoteSubagentResolving.has(toolUseId)) remoteSubagentCancel.add(toolUseId)
        remoteSubagentTail.untrack(toolUseId)
      }
      nodeSubagents.delete(nodeId)
    }
  }
  // A SECOND listener on these channels (PtyManager registers its own): both fire, in registration
  // order, on ipcMain AND in the platform's listener table — so a peer closing a node releases the
  // host's tails too, instead of leaking them.
  corePlatform.on(IPC.ptyDestroy, (nodeId: string) => releaseNodeTails(nodeId))
  corePlatform.on(IPC.ptyRecycle, (nodeId: string) => releaseNodeTails(nodeId))
  // Which claude may speak for a node (#1112, #1153): the pane tty from THIS shell's PtyManager.
  // Same call as the Server Edition's (hook-verified-parity.test.ts).
  wireClaudePaneOrigin({
    hooks: hookServer,
    paneOwner: (nodeId) => ptyManager.paneOwner(nodeId),
    cannotRead: (nodeId) =>
      !ptyManager.sshRemoteForNode(nodeId) && !!workspaceStore.sshProjectIdForNode(nodeId),
    on: (channel, cb) => corePlatform.on(channel, cb),
    destroyChannel: IPC.ptyDestroy,
    recycleChannel: IPC.ptyRecycle
  })
  // Agent canvas control: the spawned agent's `nodeterm` CLI POSTs a verb to the hook server,
  // which we forward to the renderer and await a reply. A pending-request map (keyed by a random
  // requestId) bridges the two async hops; both the reply and the timeout below clear the entry.
  // The window is generous because a confirm-gated verb waits on a human, not on the renderer.
  // IMPORTED, not declared here: the renderer needs the same number to make an agent-requested
  // confirm dialog collect itself once this timer has already abandoned the request (main sends
  // no expiry event), and two copies of the deadline is the drift this repo keeps paying for.
  // See @shared/control-confirm.
  // The map and its timer live in `control-forward.ts`, where a timeout answers INDETERMINATE (the
  // renderer is not cancelled and may still act) and a late answer is handed back to the request
  // ledger rather than dropped — see that module's header.
  const controlForwarder = createControlForwarder({ timeoutMs: CONTROL_REQUEST_TIMEOUT_MS })
  // Who owns which agent-opened browser node, THIS app run only. In-memory, never persisted, never
  // read from project.json (Task 4.3/4.4). Consumed by PR 5 (attach/lease), PR 6 (indicator/Stop).
  const browserLedger = new BrowserControlLedger()
  // Holds the debugger lease per driven browser node. Built and unit-tested in PR 5. PR 7 wires each
  // guest's `webContents.debugger` into a BrowserSession and starts the idle sweep; a driving verb
  // there will call `browserLedger.touchLease(...)` + `pushBrowserLeases()` so the chip lights up.
  // No verb attaches a guest yet, so nothing sets a live lease today — but revocation (Stop + the
  // automatic triggers) is fully live, because `release` is a no-op-safe detach for a node with no
  // session. Owned here so all the wiring has one home. See browser-lease.ts / browser-revocation.ts.
  const browserLeases = new BrowserLeaseManager()
  // @ref bookkeeping (Task 5.5), one table for every driven node; nav bumps a node's generation.
  const browserRefs = new RefTable()
  // Per-node event bus (fixed CDP event set → our own state) and the `debugger.on('message')`
  // listener we registered for it, kept so a teardown removes exactly that listener (a released and
  // re-created session must not leave a duplicate listener firing on the same debugger).
  const browserBuses = new Map<string, CdpEventBus>()
  const browserMsgListeners = new Map<
    string,
    { dbg: { removeListener(event: string, fn: (...a: unknown[]) => void): void }; fn: (...a: unknown[]) => void }
  >()
  // Tear down the driver-side state for one node (its lease/session is being released). Removes the
  // exact message listener and forgets the bus + refs, so nothing keeps driving a released node.
  const browserDriverTeardown = (nodeId: string): void => {
    const l = browserMsgListeners.get(nodeId)
    if (l) {
      try {
        l.dbg.removeListener('message', l.fn)
      } catch {
        /* a destroyed debugger throws; the map cleanup below is what matters */
      }
      browserMsgListeners.delete(nodeId)
    }
    browserBuses.delete(nodeId)
    browserRefs.forget(nodeId)
  }
  // Revocation releases the lease (detach + reject in-flight) AND tears down the driver state, in one
  // place, whatever triggered it — so a Stop can never leave a page still drivable.
  const browserRevocation: RevocationTargets = {
    leases: {
      release: (nodeId: string) => {
        browserLeases.release(nodeId)
        browserDriverTeardown(nodeId)
      }
    },
    ledger: browserLedger
  }
  // The live control session + event bus for a node's CANVAS <webview> guest (Task 2.2: the canvas
  // surface is the only drivable one — a modal guest is never driven). Attaching is LAZY inside the
  // session, so getting one costs no debugger attach; that is what keeps "ledger.get() before any
  // attach" literally true. Returns null when the guest's page is gone (the memory saver released
  // it), which the drive gate turns into the named discard refusal.
  const canvasGuestWcId = (browserNodeId: string): number | undefined => {
    let unknownSurface: number | undefined
    for (const [wcId, g] of browserGuests) {
      if (g.nodeId !== browserNodeId) continue
      if (g.surface === 'canvas') return wcId
      // `surface` is `undefined` until both mount sites are threaded (guest-registry): treat it as
      // the canvas fallback (the common case is one canvas guest), but NEVER drive a `'modal'` one.
      if (g.surface === undefined) unknownSurface = wcId
    }
    return unknownSurface
  }
  const browserSessionFor = (browserNodeId: string): LiveGuest | null => {
    const wcId = canvasGuestWcId(browserNodeId)
    if (wcId === undefined) return null
    const wc = webContents.fromId(wcId)
    if (!wc || wc.isDestroyed()) return null
    const existing = browserLeases.get(browserNodeId)
    const existingBus = browserBuses.get(browserNodeId)
    if (existing && existingBus) return { session: existing as unknown as Sendable, bus: existingBus }
    // Fresh driver: the bus bumps this node's ref generation on a main-frame navigation / context
    // clear (Task 5.5), the session pushes its lease to the ledger + renderer on every verb (which is
    // what lights the driving chip), and the message listener feeds the fixed CDP event set into the
    // bus — nothing is streamed to the agent.
    const bus = new CdpEventBus(() => browserRefs.bumpGeneration(browserNodeId))
    const session = new BrowserSession({
      nodeId: browserNodeId,
      debugger: wc.debugger,
      // A 0×0 placeholder: coordinates are unused by --nav/--read, and the pointer verbs (PR 8) call
      // BrowserSession.refreshViewport() from Page.getLayoutMetrics before every dispatch, which
      // OVERRIDES this at send time — so a bounded mouse event validates against the real page.
      viewport: () => ({ viewport: { width: 0, height: 0 } }),
      isDevToolsOpen: () => {
        try {
          return wc.isDevToolsOpened()
        } catch {
          return false
        }
      },
      onLeaseChange: (until) => {
        browserLedger.touchLease(browserNodeId, until)
        pushBrowserLeases()
      }
    })
    const fn = (_e: unknown, method: string, params: unknown): void => bus.emit(method, params)
    wc.debugger.on('message', fn)
    browserLeases.set(browserNodeId, session)
    browserBuses.set(browserNodeId, bus)
    browserMsgListeners.set(browserNodeId, {
      dbg: wc.debugger as unknown as { removeListener(e: string, f: (...a: unknown[]) => void): void },
      fn: fn as unknown as (...a: unknown[]) => void
    })
    return { session: session as unknown as Sendable, bus }
  }
  // The 60s idle detach (browser-lease.ts): drop the debugger attachment on nodes gone quiet, so an
  // attachment never outlives its usefulness. The session stays in the map and re-attaches on the
  // next verb; only the debugger handle is released. Unref'd so it never holds the process open.
  const browserIdleSweep = setInterval(() => browserLeases.sweepIdle(Date.now()), 30_000)
  browserIdleSweep.unref?.()
  // Push the current driven-lease set to the renderer (chip / rope / kill row). `stopped` ids drop
  // from the chip immediately, skipping the anti-flicker linger — that is how an explicit Stop hides
  // at once while a merely-idle lease fades.
  // Every app window: the set names NODES, and a popped-out project's browser node draws its chip
  // (and its Stop row) in its own window.
  const pushBrowserLeases = (stopped: string[] = []): void => {
    sendToAppWindows(IPC.browserLeaseChanged, {
      active: browserLedger.activeLeasesForPush(Date.now()),
      stopped
    })
  }
  // Reverse the guest map: which node id owns this <webview> guest? Used to revoke on a browser
  // node's teardown (its guest unregisters). Absent guest → no id → nothing to revoke.
  const browserNodeIdForGuest = (webContentsId: number): string | undefined =>
    browserGuests.get(webContentsId)?.nodeId
  // Stop agent control of ONE node — the chip button and the node context menu. USER-initiated, so
  // it leaves the tombstone: a later drive from that owner is refused by the named human act.
  ipcMain.on(IPC.browserStop, (_e, nodeId: string) => {
    pushBrowserLeases(revokeBrowserNode(nodeId, browserRevocation, { userStopped: true }))
  })
  // Stop-all — the Settings kill row. Also user-initiated.
  ipcMain.on(IPC.browserStopAll, () => {
    pushBrowserLeases(revokeAllBrowser(browserRevocation, { userStopped: true }))
  })
  // A project's browser-control switch went OFF (read live in the renderer, never cached at lease
  // start). User-initiated: a human turned it off.
  ipcMain.on(IPC.browserStopProject, (_e, projectId: string) => {
    pushBrowserLeases(revokeBrowserByProject(projectId, browserRevocation))
  })
  // The OWNER agent node closed or restarted (pty teardown/recycle) → its browser leases die with
  // its verified identity. A SECOND listener on these channels alongside releaseNodeTails above;
  // both fire. LIFECYCLE, so no user-stop tombstone. A restart mints a fresh identity that cannot
  // drive the old node anyway, so revoking is the honest state.
  corePlatform.on(IPC.ptyDestroy, (nodeId: string) =>
    pushBrowserLeases(revokeBrowserByOwner(nodeId, browserRevocation))
  )
  corePlatform.on(IPC.ptyRecycle, (nodeId: string) =>
    pushBrowserLeases(revokeBrowserByOwner(nodeId, browserRevocation))
  )
  // The caller's PROJECT GRANTS die with its node too (issue #338, spec P3) — same teardown
  // anchor, same reasoning as the browser leases above: a grant is consent given to a running
  // session, and a recycle mints a fresh identity that must re-earn its targeting rights via
  // open-project. App restart clears the whole in-memory ledger by construction.
  corePlatform.on(IPC.ptyDestroy, (nodeId: string) => clearProjectGrants(nodeId))
  corePlatform.on(IPC.ptyRecycle, (nodeId: string) => clearProjectGrants(nodeId))
  // App quit: detach every debugger lease. A second `before-quit` listener alongside the module-
  // level flush one (both fire); scoped here so it can reach `browserRevocation`. No push — the
  // window is going away. LIFECYCLE, so no tombstone (the in-memory ledger is gone on quit anyway).
  app.on('before-quit', () => {
    revokeAllBrowser(browserRevocation, { userStopped: false })
    // Reload-on-save watchers die with the app; the runs themselves live on in tmux.
    stopAllRunWatches()
    // Simulator views' helpers exit with their stdin; end them explicitly at quit.
    stopAllSimulators()
    stopAllRecordings()
  })
  ipcMain.on(
    IPC.agentControlResult,
    (
      _e,
      payload: { requestId: string; ok: boolean; message?: string; result?: unknown; error?: string }
    ) => controlForwarder.answer(payload)
  )
  // The `browser` verb resolve round-trip (Task 7.2). Main asks the renderer to resolve a source
  // node's owning project, control-capability and the LIVE per-project capability value; the renderer
  // answers here. Modelled on the control forwarder (`control-forward.ts`), but its own map with its
  // own short (2s) timeout so a slow canvas can NEVER consume the 120s pending-control budget.
  const pendingBrowserResolve = new Map<string, (r: BrowserResolve) => void>()
  ipcMain.on(
    IPC.browserControlResolveResult,
    (
      _e,
      payload: {
        requestId: string
        ok: boolean
        refusal?: string
        projectId?: string
        projectCwd?: string
        sourceControlCapable?: boolean
        capabilityOn?: boolean
        sourceTitle?: string
        browserTitle?: string
      }
    ) => {
      const resolve = pendingBrowserResolve.get(payload.requestId)
      if (!resolve) return
      pendingBrowserResolve.delete(payload.requestId)
      resolve(
        payload.ok
          ? {
              ok: true,
              projectId: payload.projectId ?? '',
              projectCwd: payload.projectCwd,
              sourceControlCapable: payload.sourceControlCapable === true,
              capabilityOn: payload.capabilityOn === true,
              sourceTitle: payload.sourceTitle,
              browserTitle: payload.browserTitle
            }
          : { ok: false, refusal: payload.refusal ?? 'source node is not on an open canvas' }
      )
    }
  )
  // Ask the renderer to resolve a source node — the `ask` closure `resolveBrowserTarget` races
  // against its own 2s timeout. The renderer NEVER runs a CDP command; it answers existence + project
  // + capability only.
  const askRendererResolve = (sourceNodeId: string, browserNodeId: string): Promise<BrowserResolve> => {
    const w = windowForNode(sourceNodeId)
    if (!w || w.isDestroyed()) {
      return Promise.resolve({ ok: false, refusal: 'source node is not on an open canvas' })
    }
    const requestId = randomUUID()
    const answered = new Promise<BrowserResolve>((resolve) => {
      pendingBrowserResolve.set(requestId, resolve)
    })
    // `browserNodeId` rides along so the renderer can report the browser node's title for the cookie
    // trace; it is NOT part of the security decision (owner + capability + allowlist stay main-side).
    w.webContents.send(IPC.browserControlResolve, { requestId, sourceNodeId, browserNodeId })
    return answered.finally(() => pendingBrowserResolve.delete(requestId))
  }
  // The `browser` verb's whole main-side drive: parse (pure), identity belt, resolve round-trip, then
  // the gate + drive (owner + LIVE capability + CDP allowlist all decided here in MAIN). A capability
  // read that comes back OFF revokes as it refuses (detach + drop + tombstone). See browser-drive.ts.
  const handleBrowserVerb = async (
    nodeId: string,
    args: Record<string, string>,
    verified: boolean
  ): Promise<{ ok: boolean; message?: string; error?: string }> => {
    const parsed = parseBrowserArgs(args)
    if ('error' in parsed) return { ok: false, error: parsed.error, message: parsed.error }
    // Identity is checked first (the belt to hook-server's verified-only gate for STRICT verbs): a
    // non-verified caller learns nothing, and no resolve round-trip is even made.
    if (!verified) return { ok: false, error: STRICT_CONTROL_REFUSAL, message: STRICT_CONTROL_REFUSAL }
    const resolve = await resolveBrowserTarget(parsed.node, () => askRendererResolve(nodeId, parsed.node))
    const result = await driveBrowser(
      { call: parsed, ownerNodeId: nodeId, verified, resolve },
      {
        ledger: browserLedger,
        refs: browserRefs,
        sessionFor: browserSessionFor,
        revoke: (id) => pushBrowserLeases(revokeBrowserNode(id, browserRevocation, { userStopped: true })),
        // The cookie-read trace (PR 9): appended in-process, BEFORE the read, through the same board-log
        // routing the IPC handler uses. A false return (no reachable log / write failed) refuses the read.
        appendBoardLog: (projectId, entry) => boardLog.append(projectId, entry),
        // The screenshot jail + write (PR 9). realpath/lstat canonicalize the project-dir jail; writeFile
        // lands the PNG. All node:fs — never a caller path reaching CDP.
        screenshotIO: {
          realpath: (p) => fsRealpath(p),
          lstat: (p) => fsLstat(p),
          writeFile: (p, d) => fsWriteFile(p, d)
        }
      }
    )
    return result.ok
      ? { ok: true, message: result.message }
      : { ok: false, error: result.message, message: result.message }
  }
  // The caller's OWNING project, by node membership in main's own persisted store — the same
  // source `resolveDeliveryScope` trusts. `undefined` = not in any saved project (a brand-new
  // node inside the save debounce, or an id main never saved): the project gates fail closed.
  const projectIdOfNode = (id: string): string | undefined =>
    workspaceStore.persistedCanvases().find((c) => c.nodes.some((n) => n.id === id))?.id
  /**
   * `report-issue`, answered entirely in MAIN like `browser` and for the same reason: the GitHub
   * credential, the repository resolution and the network call are all main-side, and the renderer
   * is the more attackable half. There is deliberately no confirmation dialog — an agent that hits
   * a product gap while nobody is watching is the case this verb exists for — so the gates below
   * are the whole of the consent, and each one refuses on its own:
   *
   *   - node identity must be `verified` (already enforced at the hook-server route; this is the
   *     belt every other verified-only verb in this file also wears);
   *   - the report goes to the CALLER'S OWN project, never a `--project` id. Reporting into
   *     somebody else's repository is not something an agent should reach by naming an id, so the
   *     flag does not exist rather than being gated;
   *   - the per-project capability must be GRANTED — the file bit AND this machine's 'kept'
   *     answer — read per call off the store, exactly as messaging's switch is, so revoking it
   *     stops the next report rather than the one after a restart.
   */
  const handleReportIssueVerb = async (
    nodeId: string,
    args: Record<string, string>,
    verified: boolean
  ): Promise<{ ok: boolean; message?: string; error?: string }> => {
    const refuse = (error: string) => ({ ok: false, error, message: error })
    if (!verified) return refuse(REPORT_ISSUE_CONTROL_REFUSAL)
    const projectId = projectIdOfNode(nodeId)
    // Unresolved caller ⇒ fail closed, the same rule the project gates above follow: we cannot
    // name the repository a report belongs to, and guessing one is the failure mode this whole
    // feature is shaped around.
    if (!projectId) {
      return refuse(
        'report-no-project: this node is not in a saved project, so there is no repository to ' +
        'report to. Do not retry.'
      )
    }
    return reportIssue(
      {
        contextForProject: async (id) => {
          const context = await github.controller.contextForProject(id)
          return { repository: context.repository, client: context.client }
        },
        granted: () =>
          projectCapabilityGrantedFor(
            workspaceStore.capabilityProjectFor(projectId),
            'agentIssueReporting',
            settingsStore.get()
          ),
        loadLedger: (id) => reportLedger.load(id),
        saveLedger: (id, ledger) => reportLedger.save(id, ledger),
        env: { version: app.getVersion(), os: process.platform, edition: 'desktop' }
      },
      {
        projectId,
        dryRun: dryRunRequested(args),
        input: {
          kind: args.kind ?? '',
          title: args.title ?? '',
          detail: args.body ?? '',
          ...(args.output ? { excerpt: args.output } : {}),
          ...(args.agent ? { agent: args.agent } : {})
        }
      }
    ).then((result) =>
      result.ok
        ? {
            ok: true,
            message: result.action === 'dry-run' && result.preview
              ? `${result.message}\n\n${result.preview}`
              : result.message
          }
        : { ok: false, error: result.error, message: result.message }
    )
  }
  hookServer.setControlHandler(async ({ verb, nodeId, args, verified, onLateAnswer }) => {
    // When the request ARRIVED — before a `write` / `run` typed anything. The hand-over tracker
    // stamps the new work with it, so a turn the typed text starts is always later.
    const requestAt = Date.now()
    // `--dry-run` (issue #532) is honoured by the spawn verbs only, and this gate runs FIRST —
    // before the browser intercept, the open-project gates and the renderer forward — because a
    // verb that cannot dry-run must REFUSE rather than silently perform: a `close --dry-run`
    // that closes is worse than no flag at all. Supported verbs pass through with the flag
    // intact; their renderer dispatch case stops before the mutation.
    if (dryRunRequested(args) && !DRY_RUN_VERBS.has(verb)) {
      const msg = dryRunRefusal(verb)
      return { ok: false, error: msg, message: msg }
    }
    // `--issue` (a GitHub issue reference for a new agent session): its shape is refused HERE,
    // before the renderer ever sees it, by the same gate the Server Edition's parser runs. The
    // renderer resolves `#N` against the project's repository and re-parses with the same grammar.
    const issueRefusal = issueFlagRefusal(verb, args)
    if (issueRefusal) return { ok: false, error: issueRefusal, message: issueRefusal }
    // `browser` / `open-browser` unknown flags (#539): same placement, same reason — without it a
    // desktop `open-browser --width 375` answered a normal `opened browser <id>`.
    const browserRefusal = browserFlagRefusal(verb, args)
    if (browserRefusal) return { ok: false, error: browserRefusal, message: browserRefusal }
    // `--after-pr` / `--pr-deadline`: same placement and same reason. Whether the pull request
    // exists in the board's repository is the renderer's question (`resolvePrWaitFor`).
    const afterPrRefusal = afterPrFlagRefusal(verb, args)
    if (afterPrRefusal) return { ok: false, error: afterPrRefusal, message: afterPrRefusal }
    // `--after-success` / `--success-deadline`, and the refused `--after <id>:ok` form: same
    // placement, same reason. Whether a named station exists and can report is the renderer's.
    const afterSuccessRefusal = afterSuccessFlagRefusal(verb, args)
    if (afterSuccessRefusal) return { ok: false, error: afterSuccessRefusal, message: afterSuccessRefusal }
    // `arrange`'s flag shape (`--nodes` with `--group`, an unknown `--layout` on the `--group` form,
    // `--layout lineage` on the `--nodes` form): same placement, same reason. This handler never
    // runs `parseControlRequest`, so without the gate here those requests reached the renderer and
    // ran as a grid.
    const arrangeRefusal = verb === 'arrange' ? arrangeArgsRefusal(args) : null
    if (arrangeRefusal) return { ok: false, error: arrangeRefusal, message: arrangeRefusal }
    // `resize` / `place` / `list --geometry` / a coordinate or size flag on `move` (issue #1288): same
    // placement, same reason — without it `move --nodes a --x 10` reached the renderer and pulled a
    // framed node out to the top level, and a bad `--width` would be the renderer's to explain.
    const geometryRefusal = geometryArgsRefusal(verb, args)
    if (geometryRefusal) return { ok: false, error: geometryRefusal, message: geometryRefusal }
    // A station's report about ITSELF: recorded in main's store, board-logged on its own card, and
    // never forwarded — there is no canvas work in it, and the renderer hears the store's push.
    if (verb === 'report-outcome') {
      return handleReportOutcome(
        { nodeId, args, verified },
        {
          store: stationOutcomes,
          now: () => Date.now(),
          projectIdOfNode,
          appendBoardLog: (projectId, entry) => appendBoardLogVia(boardLogRouter, projectId, entry),
          opener: stationOpener
        }
      )
    }
    // `browser` is answered in MAIN and never forwarded to the renderer's agent-control dispatch:
    // the debugger handle and the CDP allowlist are main-side, and the renderer is the more
    // attackable half. Every other verb still round-trips to the renderer below.
    if (verb === 'browser') return handleBrowserVerb(nodeId, args, verified)
    // Answered in MAIN for the same reasons as `browser`; see handleReportIssueVerb.
    if (verb === 'report-issue') return handleReportIssueVerb(nodeId, args, verified)
    // ── `open-project` + `--project` targeting, gated in MAIN before anything is forwarded
    // (issue #338 PR 1). The renderer never sees an invalid cwd or an unauthorized `--project`.
    // The verb itself is verified-only at the hook-server route (requiresVerified) — by the time
    // an open-project reaches this wrapper, `verified` is true; the gates below are main's own
    // belt plus everything identity cannot answer (SSH caller, cwd validity, the grant cap).
    if (verb === 'open-project') {
      const refuse = (error: string) => ({ ok: false, error, message: error })
      if (!verified) return refuse(OPEN_PROJECT_CONTROL_REFUSAL)
      // The rules themselves are the PURE gateOpenProject (project-grants.ts) — caller-unresolved
      // fail-closed, SSH-caller local-only, cap-before-consent, cwd resolved once — proven
      // red-capable branch by branch in project-grants.test.ts. This wrapper only feeds it main's
      // own stores and returns its refusals unforwarded.
      const callerProjectId = projectIdOfNode(nodeId)
      const gate = gateOpenProject({
        callerProjectId,
        callerIsSsh: callerProjectId
          ? workspaceStore.projectMetaFor(callerProjectId)?.ssh
          : undefined,
        atCap: projectGrantsAtCap(nodeId),
        rawCwd: args.cwd ?? '',
        statFn: (p) => statSync(p)
      })
      if ('refuse' in gate) return refuse(gate.refuse)
      // The RESOLVED path — never the raw argument — is what the renderer (PR 2's dialog, the
      // dedupe, the store) sees. Single resolution, in main, right here.
      args = { ...args, cwd: gate.resolvedCwd }
    } else if (PROJECT_TARGETABLE_VERBS.has(verb) && args.project !== undefined) {
      // Open verbs carrying `--project`: own-or-granted only (spec §3, P2), decided against
      // main's own store + ledger. Anything else is refused without forwarding.
      const meta = workspaceStore.projectMetaFor(args.project)
      const gate = gateProjectTarget({
        verified,
        verb,
        targetProjectId: args.project,
        callerProjectId: projectIdOfNode(nodeId),
        targetIsSsh: meta?.ssh,
        granted: projectGrantedTo(nodeId, args.project)
      })
      if (gate !== 'allow') return { ok: false, error: gate.refuse, message: gate.refuse }
    }
    // `issues` / `prs`: the board's GitHub lane for agents, READ-ONLY and answered in MAIN from the
    // GitHub service's cache (core/github/control-read.ts) — no GitHub request, no canvas, never
    // forwarded. After the `--project` gate above, so a targeted read is own-or-granted.
    if (GITHUB_READ_VERBS.has(verb)) {
      // A second guard behind the route's `requiresVerified`, like open-project's: the project read
      // is resolved from the caller's node, so an unverified caller must never reach it.
      if (!verified) return { ok: false, error: GITHUB_READ_CONTROL_REFUSAL, message: GITHUB_READ_CONTROL_REFUSAL }
      const resolved = resolveGitHubReadProject({
        verb,
        callerProjectId: projectIdOfNode(nodeId),
        targetProjectId: args.project,
        grantsOtherProjects: true
      })
      if ('refuse' in resolved) return { ok: false, error: resolved.refuse, message: resolved.refuse }
      return answerGitHubRead(verb, resolved.projectId, args, {
        snapshot: (id) => github.service.controlSnapshot(id),
        agentState: (id) => nodeState(id),
        dispatch: (id) => boardDispatchReports.forProject(id),
        now: () => Date.now()
      })
    }
    // The window whose canvas holds the source node: a popped-out project answers from its own
    // window, everything else from the main one (docs/popout-windows.md).
    const target = windowForNode(nodeId)
    if (!target) return { ok: false, error: 'window unavailable' }
    // What main does with the renderer's answer, as ONE step the forwarder runs on whichever answer
    // arrives: on time, or LATE — after the 120 s wait below gave up — before the request ledger
    // stores it for a retry to replay. A late answer is the same answer, only later: the node exists
    // and this caller opened it, so it owes exactly what an on-time answer owes. Keeping it off this
    // path replayed "opened browser b1" for a browser its opener could never drive.
    const finishAnswer = (answer: ControlForwardReply): ControlForwardReply => {
      // Record browser ownership the moment an open-browser succeeds — and ONLY when the caller's
      // identity verdict for THIS request was `verified` (main's own verdict, not anything off the
      // wire or project.json). A `legacy`/warned caller may open a browser but owns nothing, so it
      // can drive nothing. The owner is the verified caller (`nodeId`); the project id + partition
      // ride along from the renderer's reply for release-by-project and the indicator. This is the
      // browser sibling of pane-ownership's record-at-fresh-spawn. See browser-open-claim.ts,
      // browser-control-ledger.ts and browser-ownership-source.test.ts (ownership is NEVER read
      // from Project.ropes).
      if (claimOpenedBrowser(browserLedger, { verb, ownerNodeId: nodeId, verified }, answer, Date.now())) {
        // A claim carries no live lease (a verb sets that in PR 7), so this does not light the chip;
        // it keeps the renderer's view consistent from the moment ownership exists.
        pushBrowserLeases()
      }
      // Record a project grant the moment an open-project succeeds — the open-browser ledger
      // pattern above, same conditions: ONLY when the caller's identity verdict for THIS request
      // was `verified` (main's own verdict, never anything off the wire) AND the renderer's reply
      // carries a non-empty projectId. (open-project never claims a request-ledger row, so it never
      // gets a late answer; it is here so no finishing step can be left off one path.)
      if (verb === 'open-project') {
        // The whole decision (verified && ok && string projectId → grant; cap race detection) is
        // the PURE recordOpenProjectGrant — proven branch by branch in project-grants.test.ts.
        // 'cap' = the pre-forward atCap() check passed but a concurrent open-project from the same
        // caller filled the last slot while this one was in flight (PR #362 review, M1): the
        // caller must NOT hear ok while holding no targeting right, so the named refusal replaces
        // the success reply. Nothing is lost — open-project is idempotent (B1), so a re-run once
        // grants have cleared returns the same project id and records the grant.
        if (recordOpenProjectGrant(nodeId, answer, verified) === 'cap') {
          console.warn(
            `[project-grants] grant cap raced for caller ${nodeId}: open-project succeeded but ` +
              'the grant was not recorded; replying open-project-grant-cap'
          )
          return { ok: false, error: OPEN_PROJECT_GRANT_CAP, message: OPEN_PROJECT_GRANT_CAP }
        }
      }
      // New work typed into a station by `write` / `run` withdraws its older outcome report — the
      // "new task" rule in src/core/station-outcome-store.ts. On the answer (prompt or late), and
      // only on success. `send` / `reply` go through `messagingDeps.onHandover` instead: their
      // answer can be `queued`, long before the message reaches the pane.
      clearOutcomesAfterControl(stationOutcomes, verb, args, answer, nodeId)
      // …and holds plain `--after` on that station until a turn after it ends.
      stationHandovers.noteControlAnswer(verb, args, answer, nodeId, requestAt)
      return answer
    }
    // The timeout is NAMED, and what it says depends on the verb and on whether the request ledger
    // holds a row for this call (`controlTimeoutError`): a DENIAL is a different answer (`denied by
    // user`, final), and only a confirm-gated verb, whose dialog dismisses itself at the same
    // deadline (ConfirmState.expiresAt), may be called safe to retry. An open is not cancelled by
    // main giving up, so its timeout is indeterminate and its late answer goes back to the request
    // ledger through `onLateAnswer` — finished first.
    const result = await controlForwarder.forward(
      verb,
      (requestId) =>
        target.webContents.send(IPC.agentControl, { requestId, sourceNodeId: nodeId, verb, args }),
      { onLate: onLateAnswer, finish: finishAnswer }
    )
    return result
  })
  initMediaProtocol()

  // Context Link reads happen HERE, on the desktop, which is what lets a remote (SSH-project)
  // node's transcript be read at all: it lives on the host, behind the project's ControlMaster.
  // These three deps are the whole of what `src/core` cannot answer for itself. Fail-open
  // throughout — a failed remote read renders as "no transcript yet", never as an error.
  initContextLink(ptyManager, {
    isRemoteNode: (nodeId) => !!ptyManager.sshRemoteForNode(nodeId),
    readRemoteFile: async (nodeId, filePath, maxBytes) => {
      const rt = ptyManager.sshRemoteForNode(nodeId)
      if (!rt) return null
      const text = await remoteFile.readTail(
        { conn: rt.conn, controlPath: rt.controlPath, path: filePath },
        maxBytes
      )
      return text || null
    },
    runRemoteCommand: async (nodeId, command) => {
      const rt = ptyManager.sshRemoteForNode(nodeId)
      if (!rt || !sshProjectManager) return null
      try {
        const { code, stdout } = await sshProjectManager.sshRun(childArgs(rt.conn, rt.controlPath, command))
        return code === 0 ? stdout : null
      } catch {
        return null
      }
    }
  })
  initCanvasControl()
  // Usage service + the mobile `usage` mirror block (mobile-usage-inbox): poll all local managed
  // accounts alongside the system account, and re-flush the mirror on every cache update. The
  // provider pairs the service's cache with the settings account labels at flush time; SSH slices
  // drop it (filterMirrorForNodes) — a host answers only for its own local credentials.
  const localClaudeAccountIds = (): string[] =>
    (settingsStore.get().claudeAccounts ?? []).filter((a) => !a.host && !a.pending).map((a) => a.id)
  // Local managed Codex accounts, each paired with the isolated home its auth.json lives in, for
  // the per-account usage fan-out (S6 §4.3). Remote (`host`) accounts have no local home; pending
  // ones have no auth yet — both are excluded, exactly like the Claude list above.
  const localCodexAccounts = (): Array<{
    id: string
    home: string
    label: string
    email?: string | null
  }> =>
    codexUsageAccounts(
      (settingsStore.get().codexAccounts ?? []).filter((a) => !a.host && !a.pending),
      codexHomeFor
    )
  const usageService = initClaudeUsage(win, {
    localAccounts: localClaudeAccountIds,
    codexAccounts: localCodexAccounts,
    onCacheUpdate: () => {
      void flushAgentStatusMirror()
    },
    // A phone may be reading the mirror's `usage` block even with the window unfocused: relay-paired
    // (approved device) or SSH-with-a-push-grant. When so, keep polling on the background cadence so
    // the phone's bars/resets stay live instead of fossilizing at the last focused poll.
    mirrorMayBeRead: () => pushHasPairedPhone || allPushGrants().length > 0,
    // Remote (SSH host) Claude usage. Same shape as the Context Link remote deps: core owns the
    // command and the parsing, main owns the ControlMaster. `sshProjectManager` is assigned just
    // below, so both closures read it lazily — they only ever run after a project has connected.
    remote: {
      targets: () => {
        const connected = sshProjectManager?.connectedHosts() ?? []
        return [...remoteUsageTargets(connected, settingsStore.get().claudeAccounts ?? []),
          ...remoteCodexUsageTargets(connected.map(c => ({ ...c,
            remoteHome: sshProjectManager?.remoteHomeFor(c.projectId),
            connectionKey: sshProjectManager?.connectionKeyFor(c.projectId)
          })), settingsStore.get().codexAccounts ?? [])]
      },
      run: async (target, command) => {
        const mgr = sshProjectManager
        const ref = mgr?.refForProject(target.projectId)
        if (!mgr || !ref) return null
        if (mgr.hostKeyFor(target.projectId) !== target.hostKey) return null
        if (target.provider === 'codex' &&
            (mgr.connectionKeyFor(target.projectId) !== target.connectionKey ||
             mgr.remoteHomeFor(target.projectId) !== target.remoteHome)) return null
        try {
          const { stdout } = await mgr.sshRun(childArgs(ref.conn, ref.controlPath, command))
          // Deliberately not gated on the exit code: the remote script exits 0 on its own
          // short-circuits but curl's exit status rides through on a network failure, and the
          // marker block is what says whether the read completed.
          return stdout
        } catch {
          return null
        }
      }
    }
  })
  setMirrorUsageProvider(() =>
    buildMirrorUsage(
      usageService.snapshot(),
      settingsStore.get().claudeAccounts ?? [],
      Date.now(),
      settingsStore.get().systemAccountLabel
    )
  )
  initTelemetry(() => settingsStore.get())
  // The free-tier open-project limit (core/project-limit.ts). Its state goes to THIS machine's
  // window only: sendToMain, never platform().broadcast, which also fans out to every relay peer
  // (the state carries this host's Pro and DO_NOT_TRACK facts). The Server Edition does not run it.
  // Its first check read waits for the boot workspace load, the one the delivery queue waits on: read
  // before the index is loaded, the open-project count is unknown and would not ride that read.
  const projectLimit = initProjectLimit({
    openProjects: () => workspaceStore.openProjectCount(),
    machineHash: readMachineHashResult,
    notify: (s) => sendToMain(IPC.projectLimitChanged, s),
    ready: bootWorkspaceLoad
  })
  settingsStore.onChange(() => projectLimit.pushIfChanged())
  // DO_NOT_TRACK consent for license and allowance calls (docs/project-limit.md): Settings →
  // Privacy, read on every gated call so revoking it applies at once. Installed BEFORE initLicense,
  // whose launch refresh runs immediately. Only `licenseNetworkGate()` callers read it — never
  // telemetry or the check feed. (Giving consent does not trigger a refresh: license.ts exposes
  // none, so the next license call is the 6 h refresh, an activate or an upgrade; a claim reads the
  // gate itself.)
  setLicenseNetworkConsent(() => settingsStore.get().licenseNetworkConsent === true)
  // A license change can change Pro for the project limit, which nothing else would tell the renderer.
  initLicense(() => {
    projectLimit.pushIfChanged()
  })
  // Lazy getter: sshProjectManager is created just below, so a remote account op (which only runs
  // after the user has connected an SSH project) always sees the live manager.
  initClaudeAccounts(() => sshProjectManager)
  // Machine-scoped managed Codex accounts (S6). Its synchronous boot migration of legacy long
  // CODEX_HOMEs runs here, before the renderer restores its PTYs — an already-persisted managed
  // Codex node must see its migrated (SUN_LEN-safe) home on its very first spawn. Same lazy SSH
  // getter for the local→SSH transfer source leg.
  initCodexAccounts(() => sshProjectManager)
  // The jailed core bridge both phone hosts serve: typed git verbs against the real GitService
  // (cwd-jailed to the shared canvas roots inside the handlers) and phone node registration
  // through the workspace store (written as an outside edit, so the watcher broadcasts it and
  // the canvas adopts the node live).
  const hostBridge = {
    git: gitService,
    // `accountId` = the managed Claude account the phone launched the session under. It has to be
    // declared here too, or the wire's honest shape stops at this boundary — which is why this takes
    // the registrar's own `RemoteNodeInput` instead of re-listing its fields: a hand-copied shape is
    // where `agentSessionId` (the id the phone launched the agent with) would have stopped next.
    registerNode: (projectId: string, node: RemoteNodeInput) =>
      workspaceStore.appendRemoteNode(
        projectId,
        node,
        new Date(),
        // Host-derived, exactly as on the canvas: the account's default color beats the agent's,
        // so a phone-started session under a colored account is recognizable in the same way. The
        // agent decides WHICH account list answers (agentAccountColor) — the phone supplies both
        // ids, and the two lists are keyed independently. Resolved off the RAW account id: whether
        // this node is account-bound at all is `boundAccountId`'s call, made once inside the
        // registrar, which ignores this color when it refuses the binding. Re-deriving that rule
        // here would be the second copy that drifts.
        agentAccountColor(node.agentId, node.accountId, {
          claude: settingsStore.get().claudeAccounts ?? [],
          codex: settingsStore.get().codexAccounts ?? []
        })
      ),
    // The phone's Board sheet. Two verbs, both landing in the store's own read-modify-write (which
    // queues them behind save() and announces the result to the renderer, so the canvas adopts the
    // change live instead of the next autosave reverting it):
    //
    //  - `ensureBoard` seeds the default To Do / In Progress / Done columns on a project that has
    //    never had a `kanban` block. The desktop writes one only on the user's FIRST board edit
    //    (the lazy default in `lib/kanban.defaultKanban`), which is invisible there — the canvas
    //    renders the default either way — but left the phone, which knows a project only by its
    //    file, with no board to show and so no Board button at all on nearly every project.
    //  - `setCardColumn` moves one card. The phone could already do this over direct SSH, but only
    //    for a project whose folder is on THIS machine and only while the whole file still fits in
    //    one argv string.
    kanban: {
      ensureBoard: (projectId: string) => workspaceStore.ensureRemoteBoard(projectId),
      setCardColumn: (projectId: string, nodeId: string, columnId: string | null) =>
        workspaceStore.setRemoteCardColumn(projectId, nodeId, columnId),
      // The phone's long-press label sheet. Same store read-modify-write + renderer announce as the
      // card move, so a label added on the phone lands on the canvas node and the kanban card live.
      editCardLabels: (projectId: string, nodeId: string, edit: CardLabelEdit) =>
        workspaceStore.editRemoteCardLabels(projectId, nodeId, edit)
    },
    // "End session" from the phone (`pty.destroy`): the SAME two steps the desktop × performs —
    // kill the tmux session on every socket it could live on (the sweep may have seen it on either
    // — see the session-memory panel's kill rule), then take the node off its project's canvas
    // (written as an outside edit, so the watcher broadcasts it and the canvas drops the node
    // live). Node removal is best-effort by design: an unregistered phone session or an inline
    // project has no file entry to remove, and that must not fail a destroy that already landed.
    //
    // The kill is VERIFIED before the node comes off the canvas (issue #581): destroySession
    // swallows its per-step failures by design, so it can resolve having ended nothing — and
    // removing the node then would strand a live session with no canvas entry pointing at it.
    // The throw also rides back to the phone as the verb's honest error.
    destroyNode: async (nodeId: string) => {
      await ptyManager.destroySession(null, nodeId, { everySocket: true })
      if (await ptyManager.sessionExists(nodeId).catch(() => true)) {
        throw new Error('The session is still running — the host could not end it.')
      }
      await workspaceStore.removeRemoteNode(nodeId).catch(() => false)
    },
    // Relay-viewer presence (Eco × phone): a COUNT per node id, shared by the interactive host and
    // every standing-host pool session (several phones can watch at once, and one phone switching
    // sessions overlaps its old and new streams). Two consumers, both renderer-side:
    //  - `agent:remote-viewers` carries the full watched SET each change, so Eco's `isNodeWatched`
    //    stops hibernating a session someone is watching from a phone (the phone viewer used to be
    //    invisible to every attention predicate — the kanban-modal gap, one surface further out);
    //  - `agent:wake` fires on each attach, so a hibernated node someone just opened on their
    //    phone resumes its CLI — the same nudge contract as `wakeHibernatedNode` (re-reads the
    //    flag, no-ops when not hibernated or not mounted).
    remoteViewer: (() => {
      const counts = new Map<string, number>()
      // Every app window: Eco's sweep and the wake both act where the node is MOUNTED, and a
      // popped-out project's nodes are mounted in its own window (a window that does not mount the
      // node no-ops, the nudge contract above).
      const toRenderer = (channel: string, payload: unknown): void => sendToAppWindows(channel, payload)
      const broadcast = (): void => toRenderer(IPC.agentRemoteViewers, [...counts.keys()])
      return {
        attached(nodeId: string) {
          counts.set(nodeId, (counts.get(nodeId) ?? 0) + 1)
          broadcast()
          toRenderer(IPC.agentWake, nodeId)
        },
        detached(nodeId: string) {
          const n = (counts.get(nodeId) ?? 0) - 1
          if (n <= 0) counts.delete(nodeId)
          else counts.set(nodeId, n)
          broadcast()
        }
      }
    })(),
    // Renderer-nudge node actions for the phone's session-LIST long-press menu (`node.wake` /
    // `node.refresh` / `node.rename`). Each returns whether it reached a LIVE window — the verb
    // answers ok only on delivery, never on outcome (nudge contract: the renderer re-reads its
    // own state and no-ops for a node it cannot resolve). `wake` reuses the exact `agent:wake`
    // channel the attach path fires, so the renderer needs no new wiring for it; `rename` rides
    // `agent:rename-node` into the renderer's `renameSession` funnel (titleAuto:false + `/rename`
    // push) — deliberately NOT canvas:mutate's raw title write, which the session-name poll would
    // overwrite on the next tick.
    nodeActions: (() => {
      // The window that SHOWS the node (its pop-out, else the main window): the main window only
      // mirrors a popped-out project and refuses to rename its nodes.
      const deliver = (nodeId: string, channel: string, payload: unknown): boolean => {
        const target = windowForNode(nodeId)
        if (!target || target.isDestroyed()) return false
        target.webContents.send(channel, payload)
        return true
      }
      return {
        wake: (nodeId: string) => deliver(nodeId, IPC.agentWake, nodeId),
        refresh: (nodeId: string) => deliver(nodeId, IPC.agentRefreshNode, nodeId),
        rename: (nodeId: string, title: string) => deliver(nodeId, IPC.agentRenameNode, { nodeId, title })
      }
    })(),
    // The phone's Chat screen (`chat.page` / `chat.status` / `chat.send` / `agent.answer`,
    // main/remote/host-chat.ts). Everything about the node comes from THIS machine's records: the
    // workspace store (cwd resolved as the canvas sees it, account, agent) and the status mirror
    // (the live session id; the node's minted `agentSessionId` covers a restart). The page reads
    // through the ⌘M panel's own deps, the answer through the desktop answer path's own I/O, and
    // status / send ask the renderer, which owns the agent-status store and the send gate.
    chat: createHostChat({
      lookupNode: (nodeId) => {
        const node = workspaceStore.getNodeResolved(nodeId)
        if (!node) return null
        const m = mirrorEntry(nodeId)
        return {
          cwd: node.cwd,
          // The effective account for READERS (CLAUDE.md "Observed account"): the node's own
          // binding, else the account its session was observed on.
          accountId: node.accountId ?? m?.account?.accountId ?? undefined,
          agentId: node.agentId ?? m?.agentId,
          // Fallback only: host-chat asks the RENDERER's store first (what ⌘M reads).
          sessionId: m?.sessionId ?? node.agentSessionId,
          remote: workspaceStore.sshProjectIdForNode(nodeId) !== undefined
        }
      },
      hostSendRefusal: (nodeId) => mirrorChatSendRefusal(mirrorEntry(nodeId)),
      // The relay's keyed answers (`agent.key`): guarded on the host's own mirror, typed through
      // PtyManager's backend-neutral key writer.
      agentState: nodeState,
      openAsk: openAskFor,
      sendKeys: (nodeId, keys) => ptyManager.sendKeys(nodeId, keys),
      knownTickets: pendingTicketsFor,
      readTranscript: (q, rawPage) => readChatTranscript(q, rawPage, transcriptIpcDeps),
      catalog: (q) => readChatCatalog(q, chatCatalogDeps),
      answerIo: heldPermissionIoFor,
      isStructuredTicket,
      onAnswered: (nodeId, pendingId, decision) => {
        const ev = syntheticAnsweredEvent(nodeId, pendingId, decision)
        if (ev) emitAgentStatus(ev)
      },
      renderer: (() => {
        const pending = new Map<string, (reply: HostChatReply) => void>()
        ipcMain.on(IPC.hostChatReply, (e, reply: HostChatReply) => {
          // Only the main window answers; a <webview> guest is a webContents in this process too.
          // Resolved at receive time (getMainWindow), like the query below: a macOS window closed
          // and re-created must keep answering. (Sibling nodeActions still use the captured `win`.)
          const w = getMainWindow()
          if (!w || w.isDestroyed() || e.sender !== w.webContents) return
          const resolve = reply && typeof reply.requestId === 'string' ? pending.get(reply.requestId) : undefined
          if (!resolve) return
          pending.delete(reply.requestId)
          resolve(reply)
        })
        const ask = (q: { kind: 'status'; nodeId: string; agentId?: string } | {
          kind: 'send'; nodeId: string; agentId?: string; text: string; startBy: number
        } | { kind: 'session'; nodeId: string }): Promise<HostChatReply | null> => {
          const w = getMainWindow()
          if (!w || w.isDestroyed()) return Promise.resolve(null)
          const requestId = randomUUID()
          // host-chat.ts races this against its own timeout; a reply that never comes leaves only
          // this entry, dropped here when the race is lost.
          const answered = new Promise<HostChatReply>((resolve) => pending.set(requestId, resolve))
          w.webContents.send(IPC.hostChatQuery, { ...q, requestId })
          const drop = setTimeout(() => pending.delete(requestId), 30_000)
          return answered.finally(() => clearTimeout(drop))
        }
        return {
          status: async (q: { nodeId: string; agentId?: string }): Promise<RendererChatStatus | null> => {
            const r = await ask({ kind: 'status', ...q })
            return r && r.kind === 'status' ? r.status : null
          },
          send: async (q: { nodeId: string; agentId?: string; text: string; startBy: number }): Promise<ChatSendOutcome | null> => {
            const r = await ask({ kind: 'send', ...q })
            return r && r.kind === 'send' ? { result: r.result, ...(r.reason ? { reason: r.reason } : {}) } : null
          },
          session: async (q: { nodeId: string }): Promise<{ sessionId?: string } | null> => {
            const r = await ask({ kind: 'session', ...q })
            return r && r.kind === 'session' ? { sessionId: r.sessionId } : null
          }
        }
      })()
    }),
    // Relay-only-host parity verbs (Windows pairings have no SSH): a phone read-ack runs the
    // sweeper's own handler pair, and the new-project folder browser is jailed to this user's home.
    relayExtras: {
      inboxAck: (nodeId: string) => applyPhoneReadAck(nodeId, phoneReadAckHandlers),
      browse: {
        home: () => homedir(),
        fs: {
          readdir: (dir: string) => fsReaddir(dir, { withFileTypes: true }),
          exists: async (p: string) => existsSync(p)
        }
      }
    },
    // Jail roots beyond the active canvas: the phone browses EVERY project (projects.list), so
    // its fs/git access spans every local project root — not just the tab the desktop happens
    // to have focused (that gap read as "cwd is outside the shared project roots" on the phone).
    workspaceRoots: () => workspaceStore.localProjectCwds()
  }
  // The renderer owns the Eco hibernation flag (persisted in ITS localStorage) and main only
  // mirrors it — same direction as `terminalFocused`. Feeds the agent-status mirror so the phone
  // renders SLEEPING (and re-fed at renderer boot from the persisted store, so a desktop restart
  // does not blank the phone's view of a still-hibernated session).
  ipcMain.on(IPC.agentHibernated, (_e, msg: { nodeId?: unknown; on?: unknown } = {}) => {
    if (typeof msg?.nodeId !== 'string' || !msg.nodeId) return
    setNodeHibernated(msg.nodeId, msg.on === true)
  })
  // Identity seed: the renderer's persisted agentStatus store reports the session ids it holds for
  // nodes the mirror has none for (an idle, terminal-made conversation after a restart), so the
  // phone's chat view can locate the transcript before the next hook fires. Add-only and
  // validated in core; SSH projects get it through the ordinary per-project slice push.
  ipcMain.on(IPC.agentSeedIdentity, (_e, entries: unknown) => {
    seedNodeIdentities(entries)
  })
  // Retire the pre-split mixed pin file BEFORE the standing host can read anything (approved-devices.ts
  // explains why nothing in it is carried over). The standing host reads only the phone store, so
  // even a failed retire cannot auto-admit a legacy key — this is for downgrade safety and tidiness.
  void retireLegacyPinFile().then(
    (n) => { if (n > 0) console.info(`[relay] retired ${n} legacy pin(s); phones re-approve by SAS once`) },
    (err) => console.warn('[relay] could not retire the legacy pin file:', (err as Error)?.message)
  )
  initRemoteHost(win, ptyManager, listProjectsOutput, hostBridge)
  // NEW interactive relay host (Stage 4): a connecting peer desktop becomes a first-class
  // CorePlatform client of this desktop after mutual SAS approval. Runs BESIDE initRemoteHost (the
  // phone still uses the legacy flow). Inert until `relay:host:start` — a solo user pays nothing.
  // Revocation reaches its sessions via the peer-revoke.ts registry (relay-host.ts registers).
  initRelayHost(win, corePlatform, {
    // A project-scoped seat is judged message by message against THIS core's own records: which
    // projects hold a node (persisted canvases), which node a live session runs, and the project's
    // local folder. Never anything the peer sends. See core/relay/scoped-guest-policy.ts.
    scope: {
      projectsOfNode: (nodeId) => workspaceStore.projectIdsForNode(nodeId),
      nodeOfSession: (sessionId) => ptyManager.nodeOfSession(sessionId),
      projectCwd: (projectId) => workspaceStore.localCwdForProject(projectId),
      projectIsRemote: (projectId) => !!workspaceStore.projectTargetInfo(projectId)?.ssh,
      hostDataDir: app.getPath('userData'),
      // A `context:update` is keyed by the agent session; the mirror says which node runs it, so a
      // guest gets a meter only for a session of the shared project.
      nodesOfAgentSession: (sessionId) => nodesForAgentSession(sessionId)
    }
  })
  // Standing (phone) relay host: keep a host connection registered so a paired phone can reach
  // this Mac from anywhere. Honors settings.phoneAccessEnabled internally.
  const standingHost = initStandingHost(win, ptyManager, () => settingsStore.get(), listProjectsOutput, hostBridge)
  ipcMain.on(IPC.remoteStandingHostSet, (_e, enabled: boolean) => standingHost.setEnabled(!!enabled))
  // Reconcile from persisted settings on launch (starts hosting if enabled).
  standingHost.syncFromSettings()
  // Interactive relay CLIENT (Stage 4): connect OUT to another desktop's host. `connectRelayClient`
  // runs the client half of mutual SAS approval and, once BOTH humans confirm, exposes the raw rpc.ts
  // frame pipe (`relay:client:send`/`relay:client:frame`) that Task 4's RpcClient drives. This is the
  // ONLY desktop client path now — the legacy `initRemoteClient` dialect was deleted in Task 10.
  // Inert until `relay:client:connect` — a solo user pays nothing.
  {
    const relayClients = new Map<string, RelayClientSession>()
    // The hosted teams this desktop has joined by join code; each bookmark holds this device's relay
    // token for that host and is the joiner-side pin (src/main/remote/hosted-join.ts).
    const bookmarks = new BookmarkStore(join(app.getPath('userData'), 'relay-bookmarks.json'))
    const sendTo = (channel: string, ...args: unknown[]): void => {
      if (!win.isDestroyed()) win.webContents.send(channel, ...args)
    }
    ipcMain.handle(IPC.relayClientConnect, async (_e, offerCode: string): Promise<string> => {
      // No Pro gate on the client: the paywall is the HOST minting the pairing token, so a valid offer
      // is the credential (the paywall is host-side). The dev/relay gate still applies.
      if (!relayAllowed()) {
        throw new Error('Remote access is unavailable in development builds (set NODETERM_RELAY_URL).')
      }
      // A hosted team's join code (a Server Edition hosting over the relay). It runs the CORE relay
      // client with no pin store, so the host key never reaches approved-devices; the pairing-offer
      // path below is unchanged.
      if (isJoinCode(String(offerCode ?? ''))) {
        return connectHostedTeam(
          String(offerCode),
          {
            apiBase: RELAY_API_BASE,
            deviceId: getDeviceId,
            label: hostname().slice(0, 60),
            bookmarks,
            // A locked keyring rejects here (E_PEER_KEY_LOCKED) before any token is minted.
            loadKeys: loadOrCreatePeerKeyPair
          },
          { newId: randomUUID, send: sendTo, sessions: relayClients }
        )
      }
      const offer = decodeOffer(String(offerCode ?? ''))
      if (!offer) {
        throw new Error('That pairing code is invalid or incomplete.')
      }
      // Our persistent peer identity (4d: pinned on both ends). A locked keyring rejects here as
      // PeerKeyLockedError (E_PEER_KEY_LOCKED) — the identity on disk is intact and must NOT be rotated;
      // the renderer tells the human to unlock and reconnect.
      const keys = await loadOrCreatePeerKeyPair()
      const connectionId = randomUUID()
      const session = connectRelayClient({
        url: offer.relayEndpoint,
        token: offer.pairingToken,
        hostKeyB64: offer.hostPublicKeyB64,
        ourKeys: keys,
        // The SAS is known — push it so this human can compare it before the host approves.
        onSas: (s) => sendTo(IPC.relayClientSas(connectionId), s.sas()),
        // Mutually approved — the frame pipe is live.
        onApproved: () => sendTo(IPC.relayClientApproved(connectionId)),
        // An inbound rpc frame from the host (res/ev) → the renderer's RpcClient.
        onFrame: (json) => sendTo(IPC.relayClientFrame(connectionId), json),
        // pty output rides a NAMESPACED per-session channel, never the bare host id: host ids are
        // `pty-<n>` like local ones, and a bare id would land the host's output in a LOCAL xterm
        // (shared/relay-pty-channel.ts). The relay tab subscribes on the same key.
        onPtyData: (sessionId, data) => sendTo(IPC.ptyData(relayPtyDataKey(connectionId, sessionId)), data),
        onClose: () => {
          relayClients.delete(connectionId)
          sendTo(IPC.relayClientClosed(connectionId))
        }
      })
      relayClients.set(connectionId, session)
      return connectionId
    })
    // This human compared the SAS and pressed Confirm → advance the trust gate (confirm rides the
    // ENCRYPTED tunnel). An unknown id (stale event) is a no-op.
    // Preload sends `{ id }` (matching the host side's relayHostConfirm), so read the object — a
    // positional `connectionId` here would stringify to "[object Object]" and match no session,
    // silently breaking the client's half of the mutual approval (never covered by vitest — this
    // send↔on boundary only runs under real Electron).
    ipcMain.on(IPC.relayClientConfirm, (_e, msg: { id?: string } = {}) => {
      if (msg?.id) relayClients.get(String(msg.id))?.confirm()
    })
    // The renderer casts an outbound rpc frame at the host (refused inside the session before approval).
    ipcMain.on(IPC.relayClientSend, (_e, connectionId: string, json: string) => {
      relayClients.get(String(connectionId))?.send(String(json))
    })
    // `on`, not `handle`: the preload calls this via `ipcRenderer.send` (fire-and-forget), which an
    // `ipcMain.handle` would never receive — the socket would never close and the host-side presence
    // leave would never fire (the peer lingers in the host facepile).
    ipcMain.on(IPC.relayClientDisconnect, (_e, connectionId: string) => {
      const id = String(connectionId)
      relayClients.get(id)?.close()
      relayClients.delete(id)
    })
    // Raw ipcMain handlers, deliberately not on the platform: a relay peer can never reach them.
    ipcMain.handle(IPC.relayHostedBookmarks, async () => (await bookmarks.list()).map(publicBookmark))
    // Forgetting a team also forgets the device token this app run holds for it in memory.
    ipcMain.handle(IPC.relayHostedBookmarkRemove, async (_e, hostId: string) => removeHostedBookmark(String(hostId), bookmarks))
    // Share an SSH project with a hosted team (the desktop half; see share-team.ts). Here because
    // the bookmark store is block-scoped to this relay block. Every dependency resolves the ssh
    // manager lazily: it is created right after this block.
    registerShareTeamIpc(
      createShareTeamHandlers({
        ref: (projectId) => sshProjectManager?.refForProject(projectId),
        run: (args, stdin, timeoutMs) =>
          sshProjectManager ? sshProjectManager.sshRun(args, stdin, { timeoutMs }) : Promise.resolve({ code: 1, stdout: '' }),
        runInstall: (projectId, script, onChunk, signal) => {
          const r = sshProjectManager?.refForProject(projectId)
          if (!r) return Promise.resolve({ exitCode: 255 })
          // The connection is already resolved for this project; the runner's own endpoint match
          // then checks it against the same connection.
          const runner = makeSshSetupRunner(() => ({ conn: r.conn, controlPath: r.controlPath }), {
            timeoutMs: SHARE_INSTALL_TIMEOUT_MS
          })
          return runner({ script, cwd: '~', env: {}, onChunk, signal, ssh: { server: r.conn, remoteCwd: '~' } })
        },
        flushMirror: () => remoteWorkspaceIO.flush(),
        readRemoteProject: (projectId) => {
          const r = sshProjectManager?.refForProject(projectId)
          return r?.remoteCwd
            ? remoteWorkspaceIO.read(projectId, { server: r.conn, remoteCwd: r.remoteCwd })
            : Promise.resolve({ status: 'error' as const })
        },
        ownerKey: async () => publicKeyToB64((await loadOrCreatePeerKeyPair()).publicKey),
        ownerLabel: () => hostname(),
        bookmarks,
        now: () => Date.now()
      }),
      sendTo
    )
  }
  // Windows SSH projects: the opt-in to keep passphrase-unlocked keys in the Windows OpenSSH agent
  // (core/remote-ssh/native/agent-add.ts). Read at each unlock, so a toggle applies to the next one.
  setNativeWindowsAgentOptIn(() => settingsStore.get().windowsSshAgentAddKeys === true)
  sshProjectManager = initSshProject(
    workspaceStore,
    (projectId) => {
      // On (re)connect, reconcile the server's .nodeterm/project.json with our offline cache by rev.
      // A non-null result means the remote won → adopt it in the renderer (Task 7's listener does the
      // silent replace / conflict bar). null means our cache was pushed up instead, so nothing to send.
      // The .catch is load-bearing: this fires on every successful SSH connect, sendToMain THROWS
      // when the render frame is disposed (reload, crash, quit, see ssh-project.ts), and an
      // unhandled rejection is a hard main-process crash, not a log line. Right after the user
      // answers a passphrase prompt is exactly when the renderer can be mid-churn.
      void workspaceStore
        .refreshSshProject(projectId)
        .then((adopted) => {
          if (adopted) sendToAppWindows(IPC.workspaceExternalChange, adopted)
        })
        .catch(() => {})
    },
    askpassScriptPath,
    // The project's reverse hook tunnel is verified again on a freshly established master: every
    // hook event fired while it was down is gone (the POSTs are fire-and-forget and nothing queues
    // them on the host), so ask the host what is actually true for the nodes we still believe are
    // working. Fire-and-forget — this must never delay or fail the connect that has already
    // reported `connected`.
    (_projectId, controlPath, conn) => {
      void resyncProjectAgents({
        workingNodes,
        hostSessionNames: async () => {
          if (!sshProjectManager) return new Set<string>()
          const { code, stdout } = await sshProjectManager.sshRun(
            remoteListSessionsArgs(conn, controlPath)
          )
          // `list-sessions` exits non-zero when no tmux server is running — that is "no sessions",
          // not a failed read, and either way an empty set repairs nothing.
          return new Set(code === 0 ? parseRemoteSessionNames(stdout) : [])
        },
        paneCommand: async (nodeId) => {
          // The node's REMOTE pane, over this project's master. `PtyManager.paneCommand` would
          // read our live session map, which a backgrounded project has already been dropped from.
          if (!sshProjectManager) return null
          const { code, stdout } = await sshProjectManager.sshRun(
            remotePaneCommandArgs(conn, controlPath, sessionName(nodeId))
          )
          return code === 0 ? stdout.trim() || null : null
        },
        readTranscriptTail: async (nodeId, sessionId) => {
          // cwd/accountId are unknown here: with no accountId there is exactly ONE transcript root
          // (the system one), so a managed-account node without a hook-fed ref simply stays
          // undecided. A hook-fed ref (the common case) is already cached by session id. The
          // explicit `remote` is what keeps this working for a node with no live pty session.
          const ref = await remoteTranscriptRefFor(sessionId, undefined, undefined, nodeId, {
            conn,
            controlPath
          })
          // A small tail, NOT the read path's 5 MB cap: the verdict is about the last few records,
          // and a wider window only lets an ancient unmatched tool_use pin the node at `working`.
          return ref
            ? await readRemoteTranscript(sessionId, ref, RESYNC_TRANSCRIPT_TAIL_BYTES)
            : null
        },
        emit: emitAgentStatus
      }).catch(() => {
        // best-effort: a failed resync leaves the stale sweep as the backstop, exactly as today
      })
    },
    // The standalone relay bundle uploaded to a Linux host for managed Codex accounts (S6 PR 6).
    // Only executable code is ever uploaded — never a credential (Property 1). Reading it is
    // single-fd (openSync→fstatSync→readFileSync(fd)) so there is no stat-then-read TOCTOU on the
    // path, and the result is cached (the artifact never changes within an app run). A missing
    // artifact resolves to '' — `installRemoteCodexRuntime` treats an empty bundle as "no runtime"
    // and never fails a plain SSH connect over it.
    loadCodexRelayBundle,
    // Lead-pane width (issue #119) for the remote tmux conf, read at connect time so the host
    // carries the value the user last saved. 0 (the default) keeps the conf byte-identical.
    () => settingsStore.get().tmuxLeadPaneWidth,
    // The managed Claude accounts pinned to a host, whose config dirs there hold their own copies of
    // the canvas/context skills — kept current by the connect-time agent-tools check. Read per
    // check, so an account added mid-run is included. A pending account has no finished login and
    // is skipped; the refresh re-validates every id before it becomes a path.
    (hostKey) =>
      (settingsStore.get().claudeAccounts ?? []).filter((a) => a.host === hostKey && !a.pending).map((a) => a.id),
    // Agent-integration consent per SSH host (issue #744): nothing is installed on a host the user
    // has not answered for, and a declined one is cleaned up.
    {
      integrationsForHost: (hostKey) => {
        const plan = remoteIntegrationPlan(settingsStore.get(), hostKey)
        return { install: new Set(plan.install), remove: new Set(plan.remove), decided: plan.decided }
      },
      integrationReceipts: integrations.receipts
    }
  )
  settingsStore.onChange(() => sshProjectManager?.onIntegrationConsentChanged())
  // Pre-warm the ControlMasters of OPEN SSH projects, in the background, one host at a time.
  //
  // Without this the master for a project is dialed only when the user first switches to it, so the
  // first visit of every app run pays the cold establish (0.44 s at 50 ms RTT) and then the whole
  // connect-time setup chain (~3.5 s) before a terminal can attach. Both are wall-clock spent in
  // front of blank panes, and neither depends on the user having switched — so spend it while
  // nobody is waiting. Measured numbers and the planner's three rules: core/remote-ssh/ssh-prewarm.ts.
  //
  // Silent by construction: `prewarm` marks the attempt quiet, so no status event (and therefore no
  // connection banner) can come out of a project the user is not looking at — and any real connect
  // for the same project lifts that mark and takes over the attempt.
  {
    /** Let the window, the workspace load and the first canvas settle before dialing anything. */
    const PREWARM_START_MS = 4_000
    /** Gap between hosts. Sequential dialing already paces the logins; this widens it so a machine
     *  with many saved servers does not look like a login burst to a shared bastion. */
    const PREWARM_GAP_MS = 750
    setTimeout(() => {
      void (async () => {
        const mgr = sshProjectManager
        if (!mgr) return
        // The index is normally already loaded by boot; load() is idempotent and cheap, and
        // without it a slow first load would make the pre-warm a no-op for the whole run.
        // sideline:false — a read-only caller must never rename a mid-merge project.json.
        await workspaceStore.load({ sideline: false }).catch(() => {})
        const targets = planSshPrewarm({
          projects: workspaceStore.openSshProjects(),
          busy: (projectId) => mgr.isBusy(projectId)
        })
        await runSshPrewarm(targets, {
          connect: (t) => mgr.prewarm(t.projectId, t.conn, t.remoteCwd),
          busy: (projectId) => mgr.isBusy(projectId),
          delay: (ms) => new Promise((res) => setTimeout(res, ms)),
          gapMs: PREWARM_GAP_MS
          // No `stopped` predicate: nothing here is awaited by a user-facing path, and a dial in
          // flight is abandoned with the process on quit.
        })
      })().catch(() => {
        // A pre-warm that cannot even be planned changes nothing about how projects connect.
      })
    }, PREWARM_START_MS)
  }
  // Wake-from-sleep: re-validate every SSH master NOW instead of letting ServerAlive discover the
  // dead TCP ~60-75s later — until it does, every remote terminal looks alive and is dead (no
  // echo, no scroll). The small delay lets the network interface come back up first. `roundTrip`
  // is the load-bearing part: `-O check` alone answers "Master running" for a master whose TCP
  // died in the sleep (measured), so without a real round trip this pass was a no-op.
  powerMonitor.on('resume', () => {
    setTimeout(() => void sshProjectManager?.revalidateAll({ roundTrip: true }), 2000)
  })
  // While connected, poll each SSH project's server file: the mobile companion appends the
  // sessions it starts to <remoteCwd>/.nodeterm/project.json, and this is how those nodes reach
  // the live canvas without a reconnect. Read-only unless a mirror write is owed
  // (pushIfStanding:false), one `cat` per project per tick over the ControlMaster. The in-flight
  // set keeps a hung read from stacking a second poll on the same project.
  //
  // A project only HAS a master because the renderer's active-project effect connected it, which
  // left every background / never-opened SSH tab permanently unpolled: a session the phone
  // registered into one of them showed up only when the user happened to click that tab. So each
  // tick also sweeps the unconnected ones — REUSE-ONLY (see remote-workspace-poll.ts): a master
  // that is already running is adopted, a host with no live socket is never dialed.
  {
    const REMOTE_WORKSPACE_POLL_MS = 15_000
    /** How long a cached ssh endpoint map may be reused before it is re-read from the index. */
    const SSH_ENDPOINT_TTL_MS = 5 * 60_000
    const inFlight = new Set<string>()
    let endpoints = new Map<string, { conn: SshConnection; remoteCwd: string }>()
    let endpointsAt = 0
    /** The project's connection spec, from the workspace index. Loaded lazily and only when an
     *  adoption candidate exists, so a workspace with no orphan sockets never pays for it. */
    const endpointFor = async (
      projectId: string
    ): Promise<{ conn: SshConnection; remoteCwd: string } | undefined> => {
      if (Date.now() - endpointsAt > SSH_ENDPOINT_TTL_MS) {
        try {
          // sideline:false — a read-only caller must never rename a mid-merge project.json.
          const workspace = await workspaceStore.load({ sideline: false })
          endpoints = new Map(
            workspace.projects
              .filter((p) => p.ssh)
              .map((p) => [p.id, { conn: p.ssh!.server, remoteCwd: p.ssh!.remoteCwd }] as const)
          )
          endpointsAt = Date.now()
        } catch { /* keep the previous map: a failed read is not evidence the endpoints changed */ }
      }
      return endpoints.get(projectId)
    }
    setInterval(() => {
      const mgr = sshProjectManager
      if (!mgr) return
      const plan = planRemoteWorkspacePoll({
        sshProjectIds: workspaceStore.pollableSshProjectIds(),
        hasLiveRef: (projectId) => !!mgr.refForProject(projectId),
        busy: (projectId) => inFlight.has(projectId),
        // Reuse-only gate: no socket file ⇒ no master to adopt ⇒ this project is left alone.
        // Native transport (Windows): there is no socket FILE, and a connection never outlives the
        // app run — ask the transport whether it holds one for this path.
        hasControlSocket: (projectId) =>
          useNativeSsh() ? nativeMux().check(controlPathFor(projectId)) : existsSync(controlPathFor(projectId))
      })
      for (const projectId of plan.poll) {
        inFlight.add(projectId)
        void workspaceStore
          .refreshSshProject(projectId, { pushIfStanding: false })
          .then((adopted) => {
            if (adopted) sendToAppWindows(IPC.workspaceExternalChange, adopted)
          })
          .catch(() => { /* fail-open: the next tick retries */ })
          .finally(() => inFlight.delete(projectId))
      }
      for (const projectId of plan.adopt) {
        inFlight.add(projectId)
        void (async () => {
          const endpoint = await endpointFor(projectId)
          if (!endpoint) return
          // Ask the socket itself before touching connect(): a leftover file whose master is gone
          // would otherwise send connect() down the DIAL path — the one thing this sweep must not
          // do. `-O check` speaks to the local mux socket only; with no master it fails at once
          // without opening a connection.
          const { code } = await mgr.sshRun(checkMasterArgs(endpoint.conn, controlPathFor(projectId)))
          if (code !== 0) return
          // Live master → connect() takes its reuse branch (no new auth, no passphrase prompt) and
          // registers the ref, so the NEXT tick simply polls this project like any other.
          await mgr.connect(projectId, endpoint.conn, endpoint.remoteCwd)
        })()
          .catch(() => { /* fail-open: the next tick retries */ })
          .finally(() => inFlight.delete(projectId))
      }
    }, REMOTE_WORKSPACE_POLL_MS)
  }
  // Route git-service + commit-message git ops over the active SSH project's master only — and only
  // for that project's exact remoteCwd. Any other cwd (a local project, or a different connected
  // project) resolves to undefined, so the local path stays byte-identical.
  setGitRemoteResolver((cwd) => (activeRemote && activeRemote.cwd === cwd ? activeRemote.ref : undefined))
  // The renderer's active-project effect calls this on every switch: a non-null projectId of a
  // connected SSH project (whose ref carries a remoteCwd) arms remote routing; null/local disarms it.
  ipcMain.handle(IPC.gitSetActiveRemote, (_e, projectId: string | null) => {
    const ref = projectId ? sshProjectManager?.refForProject(projectId) : undefined
    activeRemote =
      ref && ref.remoteCwd
        ? { cwd: ref.remoteCwd, ref: { conn: ref.conn, controlPath: ref.controlPath } }
        : null
  })

  app.on('activate', () => {
    // With hide-on-close the window usually still exists — just re-show it. Only a truly
    // gone window (e.g. renderer crash) is recreated; createWindow re-registers it as the
    // main window, so send-time resolution keeps agent-status forwarding alive.
    const existing = getMainWindow()
    if (existing) {
      existing.show()
      existing.focus()
    } else if (BrowserWindow.getAllWindows().length === 0) {
      createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  // On macOS the app stays alive, so the async final snapshots inside killAll can complete
  // in the background; on other platforms quitting goes through before-quit below.
  // Background mode (Windows/Linux) hides rather than closes, so reaching here with it on means
  // the window was destroyed some other way — the tray stays, and its Open recreates the window.
  if (process.platform !== 'darwin' && !quitting && backgroundOnCloseActive()) return
  if (process.platform !== 'darwin') {
    app.quit()
  } else {
    void ptyManager.killAll()
    // Land any pending throttled .nodeterm mirror write BEFORE the masters die — killing a
    // master mid-write used to leave a truncated project.json on the server.
    void remoteWorkspaceIO.flush().finally(() => {
      sshProjectManager?.disconnectAll()
      // Every master is gone, so nothing can use the unlocked key; scheduled (not stop()) so a
      // quick window-reopen + reconnect inside the grace re-uses the agent instead of re-prompting.
      // Without this, a destroyed window left the key alive for the agent's full 12h backstop.
      appSshAgent.scheduleStop()
    })
  }
})

// The final scrollback snapshots are async (capture subprocess + fs.promises write) — hold
// the quit just long enough for them to land, capped so a hung tmux can never block quit.
let quitFlushed = false
app.on('before-quit', (e) => {
  // Menu Quit / Cmd+Q / Ctrl+Q reach here directly (no window-close event first), so the confirm
  // gate is repeated here for that path. quitConfirmed short-circuits this on the re-issued
  // app.quit() below once the user has answered, and on the win.close() gate's own re-issue.
  if (!quitConfirmed && !skipQuitConfirmation) {
    e.preventDefault()
    void confirmQuit(getMainWindow() as unknown as BrowserWindow | null).then((ok) => {
      if (ok) app.quit()
    })
    return
  }
  quitting = true // from here on, window close-events must NOT be turned into hide
  destroyNotchHud()
  backgroundTray?.destroy()
  backgroundTray = undefined
  // Electron releases power assertions at exit anyway; disposing keeps the hold/release log
  // honest. Clearing the ref too keeps a hook edge that lands during the quit flush (the pty
  // teardown window below) from re-holding an assertion nothing will ever release.
  keepAwake?.dispose()
  keepAwake = undefined
  workspaceWatcher.dispose()
  // A setup/archive run is a DETACHED process group (setsid, so cancel can SIGKILL the tree), which
  // means quitting without this leaves `npm ci` churning with no app left to report to — and the
  // hook/pty teardown below would never touch it. Idempotent, so the second before-quit pass (the
  // deferred app.quit()) costs nothing.
  projectSetupService.disposeAll()
  if (quitFlushed) {
    // Second pass (the deferred app.quit() below): the flush had its chance — drop the masters.
    sshProjectManager?.disconnectAll()
    // Then the app-private ssh-agent, which is the whole point of it existing: quitting nodeterm
    // forgets the unlocked key. AFTER disconnectAll so a throw here can never skip the master
    // teardown, and in this pass rather than the first, where the flush is still writing over
    // those masters. `.finally(app.quit())` above guarantees this pass runs.
    appSshAgent.stop()
    // And the askpass relay's socket file: close() is what unlinks a unix socket (process exit
    // does not), and a lingering file is one more thing the next start() has to clear.
    askpassServer.stop()
    // Hook server last among the closers, and on THIS pass so the flush window above could still
    // receive hook POSTs: stopping unlinks its socket AND its endpoint file (issue #445), so a
    // graceful quit never leaves an advertisement pointing at a dead port for the tmux sessions
    // that outlive the app. The next launch rewrites both; a crash skips this, which is what the
    // generated clients' endpoint failover exists for.
    hookServer.stop()
    // The durable orchestration facts (delivery queue, station reports): write whatever the last
    // debounce window still holds — synchronously, because an awaited write races exit.
    flushAllDurableFactsSync()
    // A SIGTERM quit (dev runners, `kill`, logout) arrives through Chromium's shutdown
    // detector, and this pass's re-issued app.quit() cannot resume the OS-initiated
    // termination the first pass preventDefault'ed: both passes run, but will-quit never
    // fires and the process lingers as a windowless shell. Everything that must land has
    // landed by this point, so give Electron a moment to finish on its own, then force the
    // exit. A normal Cmd+Q exits well inside the fuse and never reaches it.
    setTimeout(() => app.exit(0), 1500)
    return
  }
  quitFlushed = true
  e.preventDefault()
  // Pending throttled .nodeterm mirror writes must land BEFORE the ControlMasters die — killing
  // a master mid-write used to leave a truncated project.json on the server. The masters are
  // therefore kept up through the raced flush and dropped on the second before-quit pass.
  // The renderer's debounced canvas save rides the same race (src/main/renderer-flush.ts, capped
  // at 1 s and never throwing): ⌘Q / tray Quit used to drop the last ~800 ms of canvas edits. A
  // restart-to-update flushes earlier, in the updater — on macOS its windows are gone by now.
  // The renderer's save can itself queue a throttled SSH mirror write AFTER the first remote
  // flush took its snapshot, so the remote flush runs again once the renderer answered.
  // Simulators a Simulator node booted run headless, so nothing would show them after we quit:
  // shut those down (and only those). Started now so it overlaps the flush; it bounds itself
  // (OWNED_SHUTDOWN_TIMEOUT_MS) and never throws, so quit is never held by a device.
  const simulatorsDown = shutdownOwnedSimulators()
  const flush = Promise.allSettled([
    flushAppRenderers().then(() => remoteWorkspaceIO.flush()),
    remoteWorkspaceIO.flush(),
    ptyManager.killAll()
  ])
  void Promise.race([flush, new Promise((r) => setTimeout(r, 1500))])
    // Then let whisper go. A dictation still transcribing when Electron tears down the main
    // process's node env aborts the WHOLE app from inside the native addon (SIGABRT in
    // Napi::ThreadSafeFunction::CallJS) — see SpeechService.shutdown. It needs its own budget
    // because the 1500ms cap above is shorter than a transcription, and it costs nothing at
    // all when dictation is idle, which is nearly always.
    .then(() => simulatorsDown)
    .then(() => speechService.shutdown())
    .finally(() => app.quit())
})
