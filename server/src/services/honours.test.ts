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

test('a renamed competition is written as both names at once', () => {
  // Eden Hazard's 2015 League Cup, which left him off "Real Madrid players
  // who have won the League Cup". The patterns are anchored, so the pair
  // matched neither half of itself.
  const h = honours([
    'Football League Cup/EFL Cup: 2014–15; runner-up: 2018–19',
    'Intercontinental Cup/FIFA Club World Cup: 1999',
    "Ballon d'Or/FIFA Ballon d'Or: 2008, 2013, 2014",
  ])
  assert.equal(h.honors_league_cup, 1)
  assert.equal(h.honors_club_world_cup, 1)
  assert.equal(h.honors_ballon_dor, 3)
})

test('a slashed pair is one trophy, not two', () => {
  // Both halves name the League Cup and both match. Counting each would
  // double every win on the line.
  const h = honours(['League Cup/EFL Cup: 2014–15, 2017–18'])
  assert.equal(h.honors_league_cup, 2)
})

test('being nominated is not winning', () => {
  // Joe Cole's line, which gave him a Ballon d'Or: the award's own name, a
  // second colon, and a year that is not a win.
  assert.equal(honours(["Ballon d'Or: Nominated: 2006"]).honors_ballon_dor, 0)
  assert.equal(honours(["Ballon d'Or: nominee: 2006, 2008"]).honors_ballon_dor, 0)
  // And a win on the same line still counts, as everywhere else.
  assert.equal(honours(["Ballon d'Or: 2008, nominee: 2006"]).honors_ballon_dor, 1)
})

test('a youth tournament is not the senior one', () => {
  const h = honours([
    'UEFA European Under-21 Championship: 1994',
    'FIFA U-20 World Cup: 2003',
  ])
  assert.equal(h.honors_euros, 0)
  assert.equal(h.honors_world_cup, 0)
})

test('the four league titles are counted by the year', () => {
  // Giggs, Muller, Modric and Maldini, written the way their articles write it.
  assert.equal(
    honours(['Premier League: 1992–93, 1993–94, 1995–96, 1996–97']).honors_premier_league, 4,
  )
  assert.equal(honours(['Bundesliga: 2009–10, 2012–13, 2013–14']).honors_bundesliga, 3)
  assert.equal(honours(['La Liga: 2016–17, 2019–20, 2021–22, 2023–24']).honors_la_liga, 4)
  // Buffon's carries a footnote marker against the name. The namepart stops at
  // the first colon, so the marker lands on the far side of it.
  assert.equal(honours(['Serie A:[nb 1] 2001–02, 2002–03']).honors_serie_a, 2)
})

test('an award named after a league is not the league', () => {
  // The honours list of anyone who played in one of these is thick with them,
  // and every name is longer than the title itself.
  const h = honours([
    'Bundesliga Player of the Year: 2014–15',
    'Bundesliga Team of the Season: 2017–18',
    'VDV Bundesliga Newcomer of the Season: 2010',
    'La Liga top assist provider: 2016–17',
    'UEFA La Liga Team of the Season: 2016–17',
    'Serie A Goalkeeper of the Year Award: 1999, 2001',
    'Serie A Footballer of the Year: 2007–08',
    'Premier League 10 Seasons Awards (1992–93 to 2001–02): Overall Team of the Decade',
  ])
  assert.equal(h.honors_bundesliga, 0)
  assert.equal(h.honors_la_liga, 0)
  assert.equal(h.honors_serie_a, 0)
  assert.equal(h.honors_premier_league, 0)
})

test('another country wearing the same league name is not ours', () => {
  const h = honours([
    'Scottish Premier League: 2000–01',           // not the Premier League
    'Austrian Bundesliga: 2012–13',               // not the Bundesliga
    'Primera División: 2004',                     // could be any of five countries
    'Série A: 2009',                              // Brazil, spelled with its accent
    'Football League First Division: 1964–65',    // English, but before the rename
    'First Division: 1970–71',                    // English or Scottish, unknowable
  ])
  assert.equal(h.honors_premier_league, 0)
  assert.equal(h.honors_bundesliga, 0)
  assert.equal(h.honors_la_liga, 0)
  assert.equal(h.honors_serie_a, 0)
})
