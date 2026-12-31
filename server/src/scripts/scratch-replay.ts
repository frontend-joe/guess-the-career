import { readFileSync } from 'node:fs'
type Review = { raw: string; status: string; reason: string | null; resolved_name: string | null }
type Rejection = { raw: string; reason: string; url: string }
async function main() {
  const { runMigrations } = await import('../db/client.ts')
  runMigrations()
  const { rosterVerdict } = await import('../services/rosterLookup.ts')
  const d = JSON.parse(readFileSync(process.env.LOOKUPS!, 'utf8')) as
    { reviews: Review[]; rejections: Rejection[] }

  const falseRefusals: string[] = []
  const saved: string[] = []
  const stillSearches: string[] = []
  let resolved = 0, unresolved = 0
  for (const r of d.reviews) {
    const v = rosterVerdict(r.raw)
    const refused = v.kind === 'nobody' || v.kind === 'not_male'
    if (r.status === 'resolved') {
      resolved++
      if (refused) falseRefusals.push(`${r.raw} -> was ${r.resolved_name} [${v.kind}]`)
    } else {
      unresolved++
      ;(refused ? saved : stillSearches).push(`${r.raw} [${v.kind}]`)
    }
  }
  console.log(`REVIEWS ${d.reviews.length}: ${resolved} resolved, ${unresolved} not`)
  console.log(`  real players the gate would WRONGLY refuse: ${falseRefusals.length}`)
  for (const f of falseRefusals) console.log('    !', f)
  console.log(`  dead guesses refused with no fetch at all: ${saved.length} of ${unresolved}`)
  console.log(`  dead guesses that still cost a search:     ${stillSearches.length}`)
  for (const s of stillSearches.slice(0, 15)) console.log('    -', s)

  let caught = 0
  const missedRejections: string[] = []
  for (const r of d.rejections) {
    const v = rosterVerdict(r.raw)
    if (v.kind === 'nobody' || v.kind === 'not_male') caught++
    else missedRejections.push(`${r.raw} [${v.kind}] ${r.url}`)
  }
  console.log(`REJECTIONS ${d.rejections.length}: ${caught} now cost nothing, ${missedRejections.length} still import-then-delete`)
  for (const m of missedRejections.slice(0, 15)) console.log('    -', m)
}
main()
