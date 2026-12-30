/**
 * What `Runners.run` reports for a child that produced NO exit status of its own: killed by its
 * timeout or a signal, or never started. Deliberately not 0 and not 1 — see `sshRunExitCode`.
 * (124 is what `timeout(1)` exits with.)
 */
export const SSH_RUN_NO_EXIT_STATUS = 124

/**
 * The exit code of a one-shot ssh child, from the error `execFile` hands its callback.
 *
 * Only a real exit status is passed through. This used to be `err.code ?? 1`, and node reports a
 * child it killed on timeout with `code: null` — so a command that never answered came back as
 * exit **1**, which is tmux's own "can't find session". The kill-debt payment
 * (`settleOwedKills`) believes exactly 0 and 1, so one drain over a hung link read every owed
 * session as already gone and deleted the debts while the sessions kept running (issue #1420).
 * A failed read is never evidence of absence, and a timeout is the purest failed read there is.
 */
export function sshRunExitCode(err: unknown): number {
  if (!err) return 0
  const code = (err as { code?: unknown }).code
  return typeof code === 'number' ? code : SSH_RUN_NO_EXIT_STATUS
}
