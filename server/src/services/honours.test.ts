import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as cheerio from 'cheerio'
import { scrapeHonours } from './scraper.ts'

// A trophy and the year it was lost share a line, and reading the line as a
// loss threw the win away with it.
//
// Nwankwo Kanu had not one honour on record — no European Cup from Ajax, no
// FA Cups from Arsenal — because every one of those lines also mentions a
// runner-up. He was therefore not an answer to "Arsenal players who have won
// the Champions League", which he won in 1995, and the room noticed.

const honours = (items: string[]) =>
  scrapeHonours(
    cheerio.load(
      `<div class="mw-heading mw-heading2"><h2 id="Honours">Honours</h2></div>
       <ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>
       <div class="mw-heading mw-heading2"><h2 id="References">References</h2></div>`,
    ),
  )

test('a win counts even when the line also records a defeat', () => {
  const h = honours([
    'UEFA Champions League: 1994–95; runner-up: 1995–96',
    'FA Cup: 2001–02, 2002–03; runner-up: 2000–01',
  ])
  assert.equal(h.honors_champions_league, 1)
  assert.equal(h.honors_fa_cup, 2)
})

test('a line that is only a defeat still counts nothing', () => {
  // The trophy name itself carries the word, so the namepart never matches.
  const h = honours([
    'UEFA Champions League runner-up: 2005–06',
    'FA Cup runner-up: 2000–01',
    'FIFA World Cup runners-up: 2006',
  ])
  assert.equal(h.honors_champions_league, 0)
  assert.equal(h.honors_fa_cup, 0)
  assert.equal(h.honors_world_cup, 0)
})

test('an individual medal is not the trophy', () => {
  const h = honours([
    'FIFA Club World Cup Silver Ball: 2013',
    'FIFA World Cup Bronze Ball: 2010',
  ])
  assert.equal(h.honors_club_world_cup, 0)
  assert.equal(h.honors_world_cup, 0)
})

test('a placing in brackets is not a win', () => {
  const h = honours(["Ballon d'Or: 1996 (26th place)", "Ballon d'Or: 1997"])
  assert.equal(h.honors_ballon_dor, 1)
})

test('third place does not become a World Cup', () => {
  // The mixed line the counter was written for, now reachable at all.
  const h = honours(['FIFA World Cup: 2014, third place: 2006, 2010'])
  assert.equal(h.honors_world_cup, 1)
})

test('a youth tournament is not the senior one', () => {
  const h = honours([
    'UEFA European Under-21 Championship: 1994',
    'FIFA U-20 World Cup: 2003',
  ])
  assert.equal(h.honors_euros, 0)
  assert.equal(h.honors_world_cup, 0)
})
