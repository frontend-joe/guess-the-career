import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Migration 0140, run against the shapes production actually holds.
//
// A round stores its club as text. "Birmingham" became "Birmingham City" and
// a hundred selected rounds stopped deriving anybody — loadable, unplayable.
// The migration moves them; the UNIQUE(type, params, metric) on the table is
// the thing most likely to make it blow up on deploy, so the collision case
// is tested first.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'renamed-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const SQL = readFileSync(
  join(import.meta.dirname, '../db/migrations/0140_rounds_follow_renamed_clubs.sql'),
  'utf8',
)

function round(type: string, params: object, metric: string, title: string, enabled = 1): number {
  return (sqlite
    .prepare(
      `INSERT INTO tenable_rounds (type, params, metric, title, category, enabled)
       VALUES (?, ?, ?, ?, 'football', ?) RETURNING id`,
    )
    .get(type, JSON.stringify(params), metric, title, enabled) as { id: number }).id
}

function row(id: number): { params: string; title: string; enabled: number } {
  return sqlite
    .prepare(`SELECT params, title, enabled FROM tenable_rounds WHERE id = ?`)
    .get(id) as { params: string; title: string; enabled: number }
}

// The round the host could not start.
const pair = round(
  'two-clubs',
  { clubA: 'Aston Villa', clubB: 'Birmingham' },
  'apps',
  'Aston Villa and Birmingham players (most appearances)',
)
// The same question already selected under the new name: the stale one must
// be switched off rather than renamed into a unique-constraint failure.
const twinNew = round(
  'two-clubs',
  { clubA: 'Aston Villa', clubB: 'Birmingham City' },
  'goals',
  'Aston Villa and Birmingham City players (most goals)',
  0,
)
const twinOld = round(
  'two-clubs',
  { clubA: 'Aston Villa', clubB: 'Birmingham' },
  'goals',
  'Aston Villa and Birmingham players (most goals)',
)
const solo = round('club', { club: 'AFC Bournemouth' }, 'apps', 'AFC Bournemouth players (most appearances)')
const untouched = round('club', { club: 'Aston Villa' }, 'apps', 'Aston Villa players (most appearances)')

sqlite.exec(SQL)

test('a renamed club takes its rounds with it, params and title', () => {
  const r = row(pair)
  assert.equal(r.params, '{"clubA":"Aston Villa","clubB":"Birmingham City"}')
  assert.equal(r.title, 'Aston Villa and Birmingham City players (most appearances)')
  assert.equal(r.enabled, 1)
})

test('the key order survives, because the admin list compares the raw JSON', () => {
  // JSON.stringify writes params in the order the type built them, and the
  // candidate list matches a selected round by that exact string.
  assert.equal(row(solo).params, '{"club":"Bournemouth"}')
  assert.equal(row(solo).title, 'Bournemouth players (most appearances)')
})

test('a stale twin of a round that already exists is switched off, not renamed', () => {
  const r = row(twinOld)
  assert.equal(r.enabled, 0, 'it stops being offered')
  assert.equal(r.params, '{"clubA":"Aston Villa","clubB":"Birmingham"}', 'and keeps its old name')
  assert.equal(row(twinNew).params, '{"clubA":"Aston Villa","clubB":"Birmingham City"}')
})

test('every other round is left exactly as it was', () => {
  const r = row(untouched)
  assert.equal(r.params, '{"club":"Aston Villa"}')
  assert.equal(r.title, 'Aston Villa players (most appearances)')
  assert.equal(r.enabled, 1)
})
