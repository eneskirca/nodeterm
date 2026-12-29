// WHO ANSWERS A CODEX NODE'S APPROVAL REQUESTS: the person, or Codex's own reviewer.
//
// Codex can hand an escalation (a command that wants to leave the sandbox, a network call, a write
// outside the workspace) to its own reviewer model instead of the person at the pane:
// `approvals_reviewer = "auto_review"`. On the canvas that matters because a sub-node's approval
// prompt otherwise stops it until somebody reads its pane, and every canvas-control call it makes
// from inside Codex's sandbox (the shims POST to the loopback hook server, which the sandbox's
// network-off default blocks) is such an escalation.
//
// THE POLICY IS MACHINE-LOCAL, per project, in settings.json — never `.nodeterm/project.json`. The
// project file is git-shared: a policy there could be switched to "a model approves my commands" by
// a commit somebody else pushed, which is the same trap the confirm waivers avoid
// (@shared/control-confirm).
//
// HOW IT REACHES CODEX: one config override on the launch line, `-c approvals_reviewer=auto_review`.
// MEASURED on codex-cli 0.171.0 (Windows 11):
//   - it is a real, validated key: `-c approvals_reviewer=bogus` fails config load;
//   - it composes with the `--ask-for-approval on-request` nodeterm already passes;
//   - `--approve-for-me`, the CLI's own spelling of the same reviewer, does NOT: clap refuses it
//     with `--ask-for-approval` and with `--sandbox`, so it cannot ride our launch line.
// The flag is emitted only when this machine's `codex --help` lists `--approve-for-me` (the CLI that
// ships the flag ships the reviewer), so an older codex never gets a key it would refuse at load.
// The shared-identity launcher strips it before its `--remote` resume (issue #811: a permission
// override is refused there); such a node takes the reviewer from its account's config.toml.
//
// nodeterm does NOT write config.toml for this: a launch-line override changes one session and no
// file, so there is no Codex configuration file to ask the owner about.

export type CodexReviewerPolicy = 'user' | 'auto_review'

export const CODEX_REVIEWER_POLICIES: readonly CodexReviewerPolicy[] = ['user', 'auto_review']

/** What a machine with no choice recorded uses: the person answers, exactly as before this setting
 *  existed. */
export const CODEX_REVIEWER_DEFAULT: CodexReviewerPolicy = 'user'

export const CODEX_REVIEWER_LABELS: Readonly<Record<CodexReviewerPolicy, string>> = {
  user: 'Ask me',
  auto_review: "Codex's own reviewer"
}

/** settings.json `codexApprovalReviewer`. `default` = this machine's answer for every project with
 *  no entry of its own. */
export interface CodexReviewerSettings {
  default?: CodexReviewerPolicy
  projects?: Record<string, CodexReviewerPolicy>
}

export function isCodexReviewerPolicy(v: unknown): v is CodexReviewerPolicy {
  return v === 'user' || v === 'auto_review'
}

/** The policy for a project. settings.json is hand-editable, so every value is re-checked here and
 *  anything unknown reads as absent (never as the looser policy). */
export function resolveCodexReviewer(
  settings: CodexReviewerSettings | undefined | null,
  projectId?: string | null
): CodexReviewerPolicy {
  const s = settings && typeof settings === 'object' ? settings : undefined
  const projects = s?.projects && typeof s.projects === 'object' ? s.projects : undefined
  if (projectId && projects && Object.hasOwn(projects, projectId)) {
    const p = projects[projectId]
    if (isCodexReviewerPolicy(p)) return p
  }
  return isCodexReviewerPolicy(s?.default) ? s.default : CODEX_REVIEWER_DEFAULT
}

/** The project's OWN entry, or undefined when it follows the machine default. */
export function projectCodexReviewer(
  settings: CodexReviewerSettings | undefined | null,
  projectId: string
): CodexReviewerPolicy | undefined {
  const projects = settings?.projects
  if (!projects || typeof projects !== 'object' || !Object.hasOwn(projects, projectId)) return undefined
  const p = projects[projectId]
  return isCodexReviewerPolicy(p) ? p : undefined
}

/**
 * The next settings value after a change: `policy` undefined clears the project's entry (back to
 * the machine default). Entries for projects no longer in `liveProjectIds` are pruned, and invalid
 * values are dropped, so settings.json does not collect entries keyed to ids nothing can name.
 */
export function withCodexReviewer(
  settings: CodexReviewerSettings | undefined | null,
  change: { projectId?: string; policy?: CodexReviewerPolicy; machineDefault?: CodexReviewerPolicy },
  liveProjectIds: Iterable<string>
): CodexReviewerSettings {
  const live = new Set(liveProjectIds)
  const projects: Record<string, CodexReviewerPolicy> = {}
  const old = settings?.projects && typeof settings.projects === 'object' ? settings.projects : {}
  for (const [id, p] of Object.entries(old)) if (live.has(id) && isCodexReviewerPolicy(p)) projects[id] = p
  if (change.projectId) {
    if (change.policy && isCodexReviewerPolicy(change.policy)) projects[change.projectId] = change.policy
    else delete projects[change.projectId]
  }
  const def =
    change.machineDefault && isCodexReviewerPolicy(change.machineDefault)
      ? change.machineDefault
      : isCodexReviewerPolicy(settings?.default)
        ? settings!.default
        : undefined
  return {
    ...(def ? { default: def } : {}),
    ...(Object.keys(projects).length ? { projects } : {})
  }
}

/** The launch-line override, as argv words. A closed constant: nothing user-supplied reaches it. */
export const CODEX_AUTO_REVIEW_FLAGS: readonly string[] = ['-c', 'approvals_reviewer=auto_review']

/** `--approve-for-me` as an option HEADER (indent ≤ 6, then whitespace or end of line), never prose
 *  that mentions it. Same anchoring rule as `CODEX_NO_DAEMON_HELP_RE`. */
export const CODEX_APPROVE_FOR_ME_HELP_RE = /^ {0,6}--approve-for-me(\s|$)/

/** Does this `codex --help` page come from a CLI with the automatic reviewer? null = unknown. */
export function codexAutoReviewFrom(helpOutput: string | null | undefined): boolean | null {
  if (!helpOutput) return null
  return helpOutput.split(/\r?\n/).some((l) => CODEX_APPROVE_FOR_ME_HELP_RE.test(l))
}
