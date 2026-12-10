import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { join, dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import * as schema from './schema.ts'
import { normalizeClubAlias } from '../services/scraper.ts'
import { positionBucketKey } from '../services/positions.ts'

const __dirname = dirname(fileURLToPath(import.meta.url))

// DATABASE_PATH must point at a mounted volume in production. Railway's
// container filesystem is ephemeral and railway.toml cannot declare a volume
// (config-as-code doesn't support it), so this is set in the dashboard and
// nothing in the repo can enforce it. What we can do is make a wrong value
// obvious instead of silent — see reportDatabase() below.
const dbPath = process.env.DATABASE_PATH ?? './data/db.sqlite'

// Captured before the file is opened: better-sqlite3 creates it on open, so
// after this line "did it already exist?" is unanswerable.
const existedAtBoot = existsSync(dbPath)

export const sqlite = new Database(dbPath)
sqlite.pragma('journal_mode = WAL')
sqlite.pragma('foreign_keys = ON')
// Explicit rather than relying on the 5s default: a long admin backfill holds
// the write lock, and every other request has to be willing to wait for it.
sqlite.pragma('busy_timeout = 5000')

export interface DatabaseInfo {
  path: string
  existedAtBoot: boolean
  sizeBytes: number
  footballers: number
}

export function databaseInfo(): DatabaseInfo {
  let footballers = 0
  try {
    footballers = (sqlite.prepare('SELECT COUNT(*) AS n FROM footballers').get() as { n: number }).n
  } catch {
    // Pre-migration or a brand-new file; 0 is the honest answer.
  }
  return {
    path: resolve(dbPath),
    existedAtBoot,
    sizeBytes: existsSync(dbPath) ? statSync(dbPath).size : 0,
    footballers,
  }
}

// Say out loud which database we are on. If a volume is ever detached or
// DATABASE_PATH is lost, the next deploy silently starts on an empty file and
// everything still "works" — this line is what makes that visible.
export function reportDatabase(): void {
  const info = databaseInfo()
  const mb = (info.sizeBytes / 1_000_000).toFixed(1)
  console.log(`Database: ${info.path} (${mb} MB, ${info.footballers} footballers)`)
  if (!info.existedAtBoot) {
    console.warn(`⚠ Database did not exist at boot and was CREATED at ${info.path}.`)
    console.warn('⚠ If this is production, DATABASE_PATH is not pointing at the volume and data is being lost.')
  }
}

const TRANSLITERATE: Record<string, string> = {
  ı: 'i', ł: 'l', ø: 'o', đ: 'd', ð: 'd',
  æ: 'a', œ: 'o', ħ: 'h', ŋ: 'n', ŧ: 't',
  þ: 'th', ß: 'ss',
}
const TRANSLIT_RE = /[ıłøđðæœħŋŧþß]/g

export function normalizeName(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(TRANSLIT_RE, c => TRANSLITERATE[c] ?? c)
}

// Custom function for accent-insensitive search
sqlite.function('normalize', (s: unknown) => {
  if (typeof s !== 'string') return s
  return normalizeName(s)
})

// Canonicalize a club name in SQL (strips loan/→ markers and applies the club
// alias map, e.g. "Borussia Dortmund" → "Dortmund", "Internazionale" → "Inter
// Milan"). Lets raw-SQL games/rebuilds collapse the same club stored under
// different names. Mirrors normalizeClubAlias() in services/scraper.ts.
sqlite.function('normalize_club_alias', (s: unknown) => {
  if (typeof s !== 'string') return s
  return normalizeClubAlias(s)
})

// The same club, written any way at all. normalize_club_alias knows the
// spellings somebody has written down in CLUB_ALIASES; this knows the ones
// nobody has to. It takes the canonical name and drops its accents, its case
// and every character that is not a letter or a digit, so "Al Hilal" and
// "Al-Hilal" — which are one hyphen apart, which no alias connects, and which
// Neymar had both of for the same three appearances — come out the same.
//
// Deliberately blunter than normalize_club_alias, and used where the question
// is "have we already got this exact spell" rather than "which club is this".
// It cannot tell two clubs apart that differ only by punctuation, and no two
// in the data do.
export function clubKey(club: string): string {
  return normalizeName(normalizeClubAlias(club)).replace(/[^a-z0-9]/g, '')
}

sqlite.function('club_key', (s: unknown) => {
  if (typeof s !== 'string') return s
  return clubKey(s)
})

/**
 * The seasons a spell covers, as a half-open range of years.
 *
 * Half-open because a season is written by the year it starts in: "2013–2014"
 * and "2014–2015" are two consecutive spells, not two overlapping ones, and a
 * bare "2022" is the 2022-23 season rather than an instant. So the end is the
 * year AFTER the last one played, and a single year runs to the next.
 *
 * An open spell ("2024–") runs forever, and one with no beginning ("–2005")
 * has always been going; both are what Wikipedia prints when only one end of
 * it was recorded. Null is a years string with no year in it at all, which
 * nothing can be compared against.
 */
export function spellYears(years: string): { from: number; to: number } | null {
  const found = years.match(/\d{4}/g)
  if (!found) return null
  const nums = found.map(Number)
  const openEnd = /[–-]\s*$/.test(years.trim())
  const openStart = /^\s*[–-]/.test(years.trim())
  if (nums.length === 1) {
    if (openEnd) return { from: nums[0], to: Number.POSITIVE_INFINITY }
    if (openStart) return { from: Number.NEGATIVE_INFINITY, to: nums[0] }
    return { from: nums[0], to: nums[0] + 1 }
  }
  return { from: nums[0], to: Math.max(nums[1], nums[0] + 1) }
}

/**
 * Whether two years strings describe the same spell.
 *
 * The question the duplicate checks in the routes ask is "have we already got
 * this", and they asked it by comparing the years letter for letter. Wikipedia
 * rewrites those: Luis Suárez's second spell at Nacional was "2022–2023" when
 * it was first scraped and is "2022" now, so the next game to top him up added
 * it a second time and his card listed Nacional three times.
 *
 * Years that cannot be read fall back to being equal or not, which is where
 * this started.
 */
export function spellsOverlap(a: string, b: string): boolean {
  const x = spellYears(a)
  const y = spellYears(b)
  if (!x || !y) return a === b
  return x.from < y.to && y.from < x.to
}

sqlite.function('spells_overlap', (a: unknown, b: unknown) => {
  if (typeof a !== 'string' || typeof b !== 'string') return a === b ? 1 : 0
  return spellsOverlap(a, b) ? 1 : 0
})

// Which of the four jobs on a pitch a player did, as something SQL can ask
// about: '|defender|midfielder|' for somebody who was both. See
// services/positions.ts for why the answer is a set rather than one word, and
// why all three columns go in.
sqlite.function('position_buckets', (custom: unknown, position: unknown, prose: unknown) =>
  positionBucketKey(
    typeof custom === 'string' ? custom : null,
    typeof position === 'string' ? position : null,
    typeof prose === 'string' ? prose : null,
  ),
)

export const db = drizzle(sqlite, { schema })

export function runMigrations() {
  sqlite.exec(`CREATE TABLE IF NOT EXISTS _migrations (
    name TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`)

  // Seed 0001 as already-applied for existing DBs so the ALTER TABLE in 0002
  // doesn't run on a column that already exists from a prior init.
  const tablesExist = (() => {
    try { sqlite.prepare('SELECT 1 FROM footballers LIMIT 1').get(); return true } catch { return false }
  })()
  const anyMigrations = sqlite.prepare('SELECT 1 FROM _migrations LIMIT 1').get()
  if (tablesExist && !anyMigrations) {
    sqlite.prepare('INSERT INTO _migrations (name) VALUES (?)').run('0001_init.sql')
  }

  const files = readdirSync(join(__dirname, 'migrations'))
    .filter(f => f.endsWith('.sql'))
    .sort()

  for (const name of files) {
    const already = sqlite.prepare('SELECT 1 FROM _migrations WHERE name = ?').get(name)
    if (already) continue
    const sql = readFileSync(join(__dirname, 'migrations', name), 'utf-8')
    sqlite.transaction(() => {
      sqlite.exec(sql)
      sqlite.prepare('INSERT INTO _migrations (name) VALUES (?)').run(name)
    })()
  }
}
