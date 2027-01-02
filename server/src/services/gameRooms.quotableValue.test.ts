import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'quotable-test-')), 'db.sqlite')
const { quotableValue } = await import('./gameRooms.ts')

test('a ranking with no number quotes none, so Kaká is 12th and not "12th, 0 goals"', () => {
  assert.equal(quotableValue(0, null), null)
  assert.equal(quotableValue(0, ''), null)
  assert.equal(quotableValue(undefined, undefined), null)
})

test('a real number still goes out', () => {
  assert.equal(quotableValue(54, null), 54)
  assert.equal(quotableValue(0, 'points'), 0)
})
