import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isDivisionHeader, cleanDivisionCell, seasonLeague } from './scraper.ts'

// The column a seasons page keeps its division in, and what happens when it
// is not found: the table is skipped, the club gets no seasons at all, and
// that is indistinguishable from having no seasons article.

test('the header Middlesbrough actually uses is read', () => {
  assert.ok(isDivisionHeader('Div (Level)'))
})

test('the headers that already worked still work', () => {
  for (const h of ['Division', 'League', 'Tier', 'Competition', 'division', 'div']) {
    assert.ok(isDivisionHeader(h), h)
  }
})

test('a bracket is not a licence to take any column', () => {
  // "League record" spans the result columns on the same page; "League (goals)"
  // is a top-scorer column. Neither is the division.
  for (const h of ['League record', 'League (goals)', 'Top scorer', 'Pos', 'Pld', '']) {
    assert.equal(isDivisionHeader(h), false, h)
  }
})

test("Boro's own cell still resolves once the column is found", () => {
  // The 2000-01 row reads "Prem (1)".
  assert.equal(seasonLeague(cleanDivisionCell('Prem (1)'), 2001, 'england'), 'Premier League')
})
