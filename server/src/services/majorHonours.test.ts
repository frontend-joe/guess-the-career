import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'honour-card-')), 'db.sqlite')
const { runMigrations } = await import('../db/client.ts')
runMigrations()
const { majorHonours } = await import('./footballers.ts')

test('a card lists the honours in prestige order, not by count', () => {
  // The whole reason the order is fixed: four League Cups must not bury the
  // one World Cup, which is the thing anybody mentions him for.
  const h = majorHonours({
    honors_league_cup: 4, honors_world_cup: 1, honors_champions_league: 2,
  })
  assert.deepEqual(h, [
    { name: 'World Cup', count: 1 },
    { name: 'Champions League', count: 2 },
    { name: 'League Cup', count: 4 },
  ])
})

test('an honour nobody won is absent, not a nought', () => {
  // The section disappears entirely for a man who has won none of them, the
  // way the youth career does for a player whose page has no youth rows.
  assert.deepEqual(majorHonours({ honors_fa_cup: 0, honors_world_cup: 0 }), [])
  assert.deepEqual(majorHonours({}), [])
})

test('Edgar Davids reads the way his page does', () => {
  // The card that prompted this: a European Cup at Ajax and three Serie A
  // titles at Juventus.
  const h = majorHonours({ honors_champions_league: 1, honors_serie_a: 3 })
  assert.deepEqual(h, [
    { name: 'Champions League', count: 1 },
    { name: 'Serie A', count: 3 },
  ])
})

test('the trophy is named without an article or a count folded in', () => {
  // The card prints the number in its own column, so the name is the trophy
  // alone -- which also sidesteps pluralising "Copa America".
  const h = majorHonours({ honors_copa_america: 2, honors_ballon_dor: 8 })
  assert.deepEqual(h.map((x) => x.name), ['Copa América', "Ballon d'Or"])
})
