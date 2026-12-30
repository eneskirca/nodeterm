import { readFileSync } from 'fs'
import path from 'path'
import { randomUUID } from 'crypto'
import { platform } from './platform'
import { writeFileAtomic } from './fs-atomic'

/**
 * An id this process minted whose write has not landed (or failed), keyed by file path.
 *
 * Without it, every call on a fresh install before the async write finished minted ANOTHER uuid.
 * initLicense kept the first one for the Stripe checkout URL and the status polls, while the file
 * (last write wins) held a later one that verify() and every other reader used, so a Pro purchase
 * made in the first session was bound to an id nothing else ever sent. It also counted the install
 * twice. The file is still read first on every call, so a stored id always wins.
 */
const unsaved = new Map<string, string>()

// Stable anonymous machine id, persisted in userData (shared with telemetry).
export function getDeviceId(): string {
  const file = path.join(platform().userDataDir, 'device-id')
  try {
    const existing = readFileSync(file, 'utf-8').trim()
    if (existing) return existing
  } catch {
    // not created yet
  }
  const pending = unsaved.get(file)
  if (pending) return pending
  const id = randomUUID()
  unsaved.set(file, id)
  // Cleared only once the id is on disk: a failed write keeps it, so the rest of this session
  // stays on one id (the next launch mints again, as before).
  void writeFileAtomic(file, id).then(
    () => unsaved.delete(file),
    () => {}
  )
  return id
}
