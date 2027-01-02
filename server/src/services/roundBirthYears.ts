import { fork, type ChildProcess } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { sqlite } from '../db/client.ts'
import { birthYearsOf, type Metric } from './tenable.ts'

// Counting how young each round's answers are.
//
// One round means deriving its whole pool, which is a quarter of a second or
// more, and there are thousands. SQLite here is synchronous, so doing it in
// this process would stop every game in play for each of those. It runs in a
// process of its own at low priority, saves as it goes, and a restart carries
// on from where it was.

/** Long enough that it is nearly always idle, short enough that a year of new
 *  players shows up. The numbers only decide what is offered: the board is
 *  worked out afresh when a round is chosen. */
const STALE_DAYS = 30
const CHECK_MS = 60 * 60 * 1000

// Never counted first, and among those the ones a host is likeliest to want.
const DUE = `
  FROM tenable_rounds
  WHERE category = 'football' AND enabled = 1
    AND (birth_years_at IS NULL OR birth_years_at < datetime('now', '-${STALE_DAYS} days'))`

export function nextDue(): { id: number; type: string; params: string; metric: Metric } | undefined {
  return sqlite
    .prepare(`SELECT id, type, params, metric ${DUE}
              ORDER BY birth_years_at IS NOT NULL, answer_count DESC, id LIMIT 1`)
    .get() as ReturnType<typeof nextDue>
}

/** Count one round. A round that cannot be derived is stamped all the same,
 *  or it would be the next one due for ever. */
export function countRound(round: NonNullable<ReturnType<typeof nextDue>>): void {
  let years: string | null = null
  try {
    years = JSON.stringify(birthYearsOf(round.type, JSON.parse(round.params), round.metric))
  } catch (err) {
    console.warn(`[birth-years] round ${round.id}:`, err)
  }
  sqlite
    .prepare(`UPDATE tenable_rounds SET birth_years = ?, birth_years_at = datetime('now') WHERE id = ?`)
    .run(years, round.id)
}

let child: ChildProcess | null = null

export function watchRoundBirthYears(): void {
  const check = () => {
    if (child || !nextDue()) return
    child = fork(fileURLToPath(new URL('../scripts/round-birth-years.ts', import.meta.url)))
    child.on('exit', () => { child = null })
    child.on('error', (err) => {
      console.warn('[birth-years] could not start:', err)
      child = null
    })
  }
  // After boot has finished with the disk.
  setTimeout(check, 30_000).unref()
  setInterval(check, CHECK_MS).unref()
}
