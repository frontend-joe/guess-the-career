import { readFileSync, writeFileSync } from 'node:fs'
async function main() {
  const { runMigrations } = await import('../db/client.ts')
  runMigrations()
  const { rosterVerdict } = await import('../services/rosterLookup.ts')
  const players = JSON.parse(readFileSync(process.env.PLAYERS!, 'utf8')) as [number, string, string][]
  const turned: [number, string, string][] = []
  const counts: Record<string, number> = {}
  for (const [id, name] of players) {
    const v = rosterVerdict(name)
    counts[v.kind] = (counts[v.kind] ?? 0) + 1
    if (v.kind === 'nobody' || v.kind === 'not_male') turned.push([id, name, v.kind])
  }
  console.log(JSON.stringify(counts))
  console.log(`turned away: ${turned.length} of ${players.length} = ${(100 * turned.length / players.length).toFixed(2)}%`)
  writeFileSync(process.env.OUT!, JSON.stringify(turned, null, 0))
}
main()
