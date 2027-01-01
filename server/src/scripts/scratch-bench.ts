import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'bench-')), 'db.sqlite')
const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

// 8,913 footballers, as production holds.
const ins = sqlite.prepare(
  "INSERT INTO footballers (name, surname, wikipedia_url) VALUES (?, ?, ?)",
)
const first = ['James','John','Peter','Marko','Ryan','Sam','Tom','Luis','Carlos','Ibrahim']
const last = ['Smith','Jones','Shearer','Zouma','Crouch','Huth','Begovic','Pennant','Adam','Walters']
sqlite.transaction(() => {
  for (let i = 0; i < 8913; i++) {
    const f = first[i % first.length]
    const l = `${last[i % last.length]}${i % 700}`
    ins.run(`${f} ${l}`, l, `https://en.wikipedia.org/wiki/P${i}`)
  }
})()

const t = (label: string, fn: () => void, n = 20) => {
  fn()
  const s = performance.now()
  for (let i = 0; i < n; i++) fn()
  console.log(`${label.padEnd(34)} ${((performance.now() - s) / n).toFixed(1).padStart(7)} ms`)
}

const KNOWN = `SELECT id, name, normalize(name) = normalize(?) AS whole FROM footballers
   WHERE normalize(name) = normalize(?)
      OR (surname IS NOT NULL AND normalize(surname) = normalize(?))
   ORDER BY whole DESC LIMIT 8`
t('knownPlayersNamed (8,913 rows)', () => {
  sqlite.prepare(KNOWN).all('Shearer12', 'Shearer12', 'Shearer12')
})
