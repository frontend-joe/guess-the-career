import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'spell-years-')), 'db.sqlite')

const { spellsOverlap, spellYears } = await import('../db/client.ts')

// A season is written by the year it starts in, so the end of a spell is the
// year AFTER the last one played. Without that, every pair of consecutive
// spells at one club would read as the same spell: "2013–2014" and
// "2014–2015" share the number 2014 and share no football at all.
test('consecutive spells do not overlap', () => {
  assert.equal(spellsOverlap('2013–2014', '2014–2015'), false)
  assert.equal(spellsOverlap('2007–2011', '2011–2014'), false)
  assert.equal(spellsOverlap('2011', '2007–2011'), false)
})

test('a restated spell overlaps its own restatement', () => {
  // The Luis Suárez case: "2022–2023" is what Wikipedia said, "2022" is what
  // it says now, and they are one season at Nacional either way.
  assert.equal(spellsOverlap('2022–2023', '2022'), true)
  assert.equal(spellsOverlap('2002', '2002–2003'), true)
  assert.equal(spellsOverlap('2014–2020', '2014–2020'), true)
})

test('a spell with one end open runs to it', () => {
  // "2024–" is still going, so anything from 2024 on is inside it.
  assert.deepEqual(spellYears('2024–'), { from: 2024, to: Number.POSITIVE_INFINITY })
  assert.equal(spellsOverlap('2024–', '2026'), true)
  assert.equal(spellsOverlap('2024–', '2023'), false)
  // "–2005" is a spell nobody recorded the start of.
  assert.deepEqual(spellYears('–2005'), { from: Number.NEGATIVE_INFINITY, to: 2005 })
  assert.equal(spellsOverlap('–2005', '2001–2002'), true)
})

test('years nothing can be read from fall back to being the same text', () => {
  assert.equal(spellYears('–'), null)
  assert.equal(spellsOverlap('–', '–'), true)
  assert.equal(spellsOverlap('–', '2002'), false)
  // A lost last digit still has a readable start.
  assert.deepEqual(spellYears('2006–200x'), { from: 2006, to: 2007 })
})
