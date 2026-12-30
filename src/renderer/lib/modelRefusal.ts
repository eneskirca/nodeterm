// Refuse an unknown `--model` at open time — ONLY on a confident negative (issue #519).
//
// `--model` used to be a pure pass-through: an id the CLI does not know reached it verbatim and
// failed inside the session on its first turn, leaving an idle node that looks healthy (so every
// `--after` behind it armed against a station that never started). The only list this machine can
// check an id against is the model gateway's own catalogue (`agent:discover-models`, primed by
// Canvas into `useModelGateway`), and that list only describes what the agent can run when the
// agent actually TALKS to that gateway. So the rule is "refuse only when we are sure", and every
// rule below is a reason to pass through instead:
//
//  - no model, or an agent outside GATEWAY_LIST_AUTHORITATIVE (claude, copilot). Custom agents merge
//    their own env last and may point anywhere; grok, cursor and antigravity have their own
//    catalogues; codex ignores the base-URL env we emit (measured, see the constant).
//  - a launch command override, global (Settings → Agents) or the project's: a wrapper may point the
//    agent anywhere.
//  - the launch mode is `subscription` (the gateway env is stripped), or no gateway is configured.
//  - the catalogue is not a finished, non-empty read of the CURRENT gateway settings (loading,
//    error, empty, or a result for settings the user has since edited).
//  - the project the node opens in is unknown here, is a relay tab, or its project settings carry
//    an agent env override. Or it is an SSH project: the gateway env is delivered best-effort there
//    (skipped without a remote home or uploader), and this side cannot tell whether it arrived.
//  - the list holds a wildcard route (`anthropic/*`): it is a pattern, not the full set of ids.
//  - claude's own aliases (`sonnet`, `opus`, `haiku`, `opusplan`, `sonnet[1m]`, …): the CLI
//    resolves them itself to a full id, which the gateway may list under that full name.
//
// Matching tolerates the provider prefix a gateway catalogue may carry (`anthropic/claude-x`) in
// either direction, case, and a snapshot date on one side only (`claude-haiku-4-5` is accepted
// upstream while lists carry `claude-haiku-4-5-20251001`). The list is read once per settings edit,
// so a negative is confirmed against a FRESH read before anything is refused
// (`confirmUnknownModel`): the gateway may have gained the model, or its key changed, since.
//
// Known residuals, stated: claude's settings.json `env` can still override the base URL, and a
// gateway may route ids it does not list. Then a refusal is wrong; the reply names the list and how
// to proceed, so it costs one retry.

import { GATEWAY_LIST_AUTHORITATIVE } from '@shared/agents/config'
import type { GatewayModel, ModelGatewaySettings } from '@shared/agents/model-gateway'
import type { AgentLaunchMode } from '@shared/types'
import type { ProjectLaunchInfo } from '@shared/project-settings'

const GATEWAY_ROUTED: ReadonlySet<string> = new Set(GATEWAY_LIST_AUTHORITATIVE)

/** Which saved gateway settings a catalogue answer belongs to. `null` = no gateway configured. */
export function gatewayCatalogueKey(settings: ModelGatewaySettings | undefined): string | null {
  const baseUrl = settings?.baseUrl?.trim() ?? ''
  const apiKey = settings?.apiKey?.trim() ?? ''
  if (!baseUrl || !apiKey) return null
  return JSON.stringify([baseUrl, apiKey, settings?.discoveryPath?.trim() ?? ''])
}

export interface ModelCatalogue {
  models: readonly GatewayModel[]
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** `gatewayCatalogueKey` of the settings this answer was read for. */
  forKey: string | null
}

export interface ModelRefusalInput {
  agentId: string
  model: string | undefined
  catalogue: ModelCatalogue
  gateway: ModelGatewaySettings | undefined
  launchMode: AgentLaunchMode | undefined
  /** The opening project's launch info; `null`/`undefined` = not known here (pass through). */
  projectInfo: ProjectLaunchInfo | null | undefined
  /** The opening project is a relay tab (its terminals run on another machine's settings). */
  relay?: boolean
  /** The opening project is an SSH project (gateway env delivery there is best-effort). */
  ssh?: boolean
  /** The user's global launch command for this agent (`settings.agentLaunchCommands`). */
  launchOverride?: string
}

const SAFE_ID = /^[A-Za-z0-9._:/@+\[\]-]{1,120}$/
const CLAUDE_ALIAS = /^[a-z]+(\[1m\])?$/i

/** True when every precondition for a confident answer holds — before looking at the id. */
function catalogueApplies(input: Omit<ModelRefusalInput, 'model'>): boolean {
  if (!GATEWAY_ROUTED.has(input.agentId)) return false
  if (input.launchMode === 'subscription' || input.relay || input.ssh) return false
  if (input.launchOverride?.trim()) return false
  const key = gatewayCatalogueKey(input.gateway)
  const c = input.catalogue
  return !!key && c.status === 'ready' && c.forKey === key && c.models.length > 0
}

/** Whether checking `model` could refuse at all, so a caller can skip any lookup it would need. */
export function modelCheckApplies(input: Omit<ModelRefusalInput, 'projectInfo'>): boolean {
  const m = input.model?.trim()
  if (!m || !catalogueApplies({ ...input, projectInfo: undefined })) return false
  return !(input.agentId === 'claude' && CLAUDE_ALIAS.test(m))
}

/** A trailing snapshot date (`-20251001`, `@20251001`, `-2025-10-01`) or `-latest`. */
const SNAPSHOT_SUFFIX = /[-@](\d{8}|\d{4}-\d{2}-\d{2}|latest)$/

function sameId(a: string, b: string): boolean {
  return a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`)
}

function listed(models: readonly GatewayModel[], model: string): boolean {
  const m = model.toLowerCase()
  const bare = m.replace(SNAPSHOT_SUFFIX, '')
  return models.some(({ id }) => {
    if (id.includes('*')) return true
    const l = id.toLowerCase()
    // One side at a time: two DIFFERENT dates are two different ids.
    return sameId(l, m) || sameId(l.replace(SNAPSHOT_SUFFIX, ''), m) || sameId(l, bare)
  })
}

/** The refusal sentence, or null to pass `--model` through unchanged. */
export function unknownModelRefusal(input: ModelRefusalInput): string | null {
  if (!modelCheckApplies(input)) return null
  const info = input.projectInfo
  if (!info) return null
  const env = info.resolved.agents.env?.value
  if (info.resolved.agents.launchCmd || (env && Object.keys(env).length > 0)) return null
  const model = input.model!.trim()
  if (listed(input.catalogue.models, model)) return null
  // claude's `[1m]` picks a context window and never reaches the wire.
  if (input.agentId === 'claude' && listed(input.catalogue.models, model.replace(/\[1m\]$/i, ''))) return null
  // Ids come from the gateway's answer and land in an agent's reply: only plain ones are quoted.
  const ids = input.catalogue.models.map((x) => x.id).filter((id) => SAFE_ID.test(id))
  const sample = ids.slice(0, 8).join(', ') + (ids.length > 8 ? `, … (${ids.length} in all)` : '')
  const shown = SAFE_ID.test(input.model!.trim()) ? input.model!.trim() : 'that id'
  return (
    `--model "${shown}" is not in the model list your model gateway reports for ` +
    `${input.agentId} (${sample}). Nothing was opened. Use an id from that list, or omit --model ` +
    'to launch on the default model.'
  )
}

/** `unknownModelRefusal`, with a negative confirmed against a fresh read of the gateway's list. The
 *  round trip is paid only by a call about to be refused; a re-read that fails (null) passes. */
export async function confirmUnknownModel(
  input: ModelRefusalInput,
  reread: () => Promise<ModelCatalogue | null>
): Promise<string | null> {
  if (!unknownModelRefusal(input)) return null
  const catalogue = await reread()
  return catalogue ? unknownModelRefusal({ ...input, catalogue }) : null
}
