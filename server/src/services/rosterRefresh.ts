import { sqlite } from '../db/client.ts'
import { rosterIsStale } from './rosterImport.ts'
import { getBackfillStatus, startBackfill } from './backfill.ts'

// Keeping the roster current, without a scheduler.
//
// There is no cron in this server and an in-memory timer would not survive a
// deploy — every push to main redeploys, so a timer set at boot would in
// practice never be the same process that reached September. So the
// question is not "has six months passed" but "is what we hold older than the
// window-close it should have been rebuilt since", which is a fact about the rows and
// is true again on the next boot if this one is interrupted. See
// rosterIsStale.

const DAY_MS = 24 * 60 * 60 * 1000

/** Somebody is mid-game. A 179-slice Wikidata walk can wait. */
function roomIsLive(): boolean {
  const row = sqlite
    .prepare(
      `SELECT COUNT(*) AS n FROM game_rooms
        WHERE ended_at IS NULL AND status != 'lobby'`,
    )
    .get() as { n: number }
  return row.n > 0
}

/**
 * Start the refresh if it is due, nothing else is running, and nobody
 * is playing.
 *
 * Deliberately gives up rather than queues: checked again in a day, and the
 * refresh is only ever one day late. Turning a room's guesses into a crawl to
 * save a few hours on a twice-a-year job is the wrong trade.
 */
export function refreshRosterIfStale(now = new Date()): boolean {
  if (!rosterIsStale(now)) return false
  if (getBackfillStatus().running) return false
  if (roomIsLive()) {
    console.log('[roster] refresh is due but a game is live; waiting')
    return false
  }
  console.log('[roster] refresh is due; starting the post-window import')
  return startBackfill('roster')
}

/**
 * Check on boot and once a day after.
 *
 * The boot check is the one that matters — a deploy lands far more often than
 * a day passes — and the daily one only exists so an instance that happens to
 * stay up across a window closing does not sit on a stale roster until the next
 * push. Unref'd so it never holds the process open.
 */
export function watchRosterFreshness(): void {
  refreshRosterIfStale()
  setInterval(() => refreshRosterIfStale(), DAY_MS).unref()
}
