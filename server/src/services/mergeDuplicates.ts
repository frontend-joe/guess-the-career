import { sqlite } from '../db/client.ts'

// Scott Parker, twice.
//
// The squad crawl links players by whatever title the season page happened to
// use, and Wikipedia has a redirect for every title a player was ever filed
// under: Scott_Parker_(footballer) is Scott_Parker, Alberto_Moreno_(footballer)
// is Alberto_Moreno, and (footballer,_born_1981) is the same article as
// (footballer%2C_born_1981) with the comma spelled differently. The importer
// checked the URL it was handed and the URL the scrape echoed back — and the
// scrape echoes back the URL it was handed, so the check never caught a
// redirect at all. Nine hundred and fifty-eight rows for four hundred and
// sixty-seven men.
//
// This resolves every name clash through Wikipedia's own redirect table and
// merges the rows that turn out to be one person. It keeps the LOWEST id: the
// oldest row is the one that has been edited, pinned, photographed and
// referenced, and the newcomer is the accident.

export interface DuplicateRow {
  id: number
  name: string
  wikipedia_url: string
}

/**
 * Every footballer who shares a name with another footballer.
 *
 * Name equality is the net, not the verdict — two men really are called Alan
 * Smith. The verdict comes from the article each one points at, which is why
 * the URL comes back with them.
 */
export function duplicateNameGroups(): DuplicateRow[][] {
  const rows = sqlite
    .prepare(
      `SELECT id, name, wikipedia_url
       FROM footballers
       WHERE LOWER(TRIM(name)) IN (
         SELECT LOWER(TRIM(name)) FROM footballers
         GROUP BY LOWER(TRIM(name)) HAVING COUNT(*) > 1
       )
       ORDER BY LOWER(TRIM(name)), id`,
    )
    .all() as DuplicateRow[]

  const by = new Map<string, DuplicateRow[]>()
  for (const r of rows) {
    const key = r.name.toLowerCase().trim()
    const group = by.get(key) ?? []
    group.push(r)
    by.set(key, group)
  }
  return [...by.values()]
}

/** The article a URL names, as Wikipedia would print it. */
export function articleTitle(url: string): string {
  const slug = url.split('/wiki/')[1]
  if (!slug) return url
  let decoded = slug
  try {
    decoded = decodeURIComponent(slug)
  } catch {
    // A stray % is not percent-encoding; take the slug as written.
  }
  return decoded.replace(/_/g, ' ')
}

// Where a footballer id can be written down. Discovered rather than listed,
// because the list was already sixteen tables long when this was written and
// a merge that misses one leaves a row pointing at a man who no longer exists.
//
// Columns by name, not by declared foreign key: game_round_answers holds a
// footballer_id with no REFERENCES clause, on purpose — it is a frozen
// snapshot of a board — and it still has to be repointed, or a finished game
// loses the link to the player it was about.
function referencingColumns(): { table: string; column: string }[] {
  const tables = sqlite
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all() as { name: string }[]

  const out: { table: string; column: string }[] = []
  for (const t of tables) {
    if (t.name === 'footballers' || t.name.startsWith('sqlite_')) continue
    const cols = sqlite.prepare(`PRAGMA table_info(${JSON.stringify(t.name)})`)
      .all() as { name: string }[]
    for (const c of cols) {
      if (c.name === 'footballer_id' || c.name === 'resolved_footballer_id') {
        out.push({ table: t.name, column: c.name })
      }
    }
  }
  return out
}

// A player's own scraped record, which the keeper already has its own copy of.
// Repointing these would give him two careers.
const OWN_RECORD = ['career_statistics', 'career_stints']

/**
 * Fold `dupId` into `keeperId` and delete it.
 *
 * Every reference moves to the keeper. UPDATE OR IGNORE because some of those
 * tables are unique on (footballer_id, something) and both rows may already
 * hold the same something; the loser is then deleted by the cascade rather
 * than blocking the merge.
 *
 * The keeper's empty fields are filled from the duplicate — same article, so
 * same man, and a photo is a photo whichever row fetched it — but a field the
 * keeper already has is never overwritten, because that row is the edited one.
 */
export function mergeFootballer(keeperId: number, dupId: number): void {
  if (keeperId === dupId) return

  const keeperHas = (table: string): boolean =>
    ((sqlite
      .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE footballer_id = ?`)
      .get(keeperId) as { n: number }).n) > 0

  sqlite.transaction(() => {
    for (const { table, column } of referencingColumns()) {
      if (OWN_RECORD.includes(table) && keeperHas(table)) continue
      sqlite
        .prepare(`UPDATE OR IGNORE ${table} SET ${column} = ? WHERE ${column} = ?`)
        .run(keeperId, dupId)
    }

    for (const col of ['nationality', 'position', 'all_positions', 'born', 'photo_url']) {
      sqlite
        .prepare(
          `UPDATE footballers SET ${col} = (SELECT ${col} FROM footballers WHERE id = ?)
           WHERE id = ? AND ${col} IS NULL`,
        )
        .run(dupId, keeperId)
    }

    sqlite.prepare(`DELETE FROM footballers WHERE id = ?`).run(dupId)
  })()
}

/**
 * Point a footballer at the article his link redirects to, or merge him into
 * whoever is already there.
 *
 * The other half of the Scott Parker problem. That one was a squad page
 * linking a player under an old title and the importer taking the bait; this
 * one is the row we have had for years holding the old title itself —
 * Julio_Baptista, which Wikipedia has long since redirected to Júlio
 * Baptista. Nothing about him was wrong, but the squad crawl stores the
 * canonical title, so the join found nobody and his slot on the Arsenal 9s
 * board had no career behind it and no clue to give.
 *
 * Returns what happened, because the two outcomes are worth counting apart:
 * a link brought up to date is housekeeping, and a merge is two rows becoming
 * one.
 */
export function retargetFootballer(
  id: number,
  canonical: string,
  alt: string | null,
): 'moved' | 'merged' | 'kept' {
  const current = sqlite
    .prepare(`SELECT wikipedia_url FROM footballers WHERE id = ?`)
    .get(id) as { wikipedia_url: string } | undefined
  if (!current || current.wikipedia_url === canonical) return 'kept'

  // Either spelling: the table holds both, and the accent is the whole
  // difference between them. See wikiUrlSpellings.
  const forms = [canonical, alt].filter((u): u is string => !!u)
  const taken = sqlite
    .prepare(
      `SELECT id FROM footballers
       WHERE wikipedia_url IN (${forms.map(() => '?').join(', ')}) AND id != ?
       LIMIT 1`,
    )
    .get(...forms, id) as { id: number } | undefined

  if (taken) {
    // Both rows are the same man. The lower id is the curated one.
    const keeper = Math.min(id, taken.id)
    const dup = Math.max(id, taken.id)
    mergeFootballer(keeper, dup)
    return 'merged'
  }

  sqlite.prepare(`UPDATE footballers SET wikipedia_url = ? WHERE id = ?`).run(canonical, id)
  return 'moved'
}
