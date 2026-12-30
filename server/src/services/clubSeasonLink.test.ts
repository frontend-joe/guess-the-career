import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanDivisionCell, linkedDivision, seasonLeague } from './scraper.ts'

// What a division cell LINKS to, when its words and its link disagree.
//
// A seasons page writes Shakhtar Donetsk's division as "Premier League" and
// links it to the Ukrainian Premier League. Reading the words alone put all
// 36 of those seasons in England's competition, and every player there whose
// own article has no career-statistics table was placed by them: Matuzalem's
// 25 goals for Shakhtar made him a near miss on "Brazilian Premier League
// players (most goals)".

const league = (raw: string, year: number, country: any = null, href: string | null = null) =>
  seasonLeague(cleanDivisionCell(raw), year, country, linkedDivision(href))

test('a link to another country\'s competition overrules the cell', () => {
  assert.equal(
    league('Premier League', 2005, 'england', '/wiki/2005%E2%80%9306_Ukrainian_Premier_League'),
    'Ukrainian Premier League',
  )
  // Scotland's, which is what wrongly vouched-for clubs were claiming.
  assert.equal(
    league('Premier League', 2005, 'england', '/wiki/Scottish_Premier_League'),
    'Scottish Premier League',
  )
  assert.equal(
    league('First Division', 1995, 'england', '/wiki/Scottish_First_Division'),
    'Scottish First Division',
  )
  // League One reaches further than the old veto did, because the rounds ask
  // about it now.
  assert.equal(
    league('League One', 2014, 'england', '/wiki/Scottish_League_One'),
    'Scottish League One',
  )
})

test('a link that agrees, or spells the same competition, changes nothing', () => {
  assert.equal(
    league('Premier League', 2005, 'england', '/wiki/Premier_League'),
    'Premier League',
  )
  // The season article of the English competition, under its old name.
  assert.equal(
    league('Premier League', 2003, 'england', '/wiki/2003%E2%80%9304_FA_Premier_League'),
    'Premier League',
  )
  assert.equal(
    league('Championship', 2010, 'england', '/wiki/2010%E2%80%9311_Football_League_Championship'),
    'EFL Championship',
  )
})

test('only a shared name can be overruled', () => {
  // Serie A belongs to nobody else, so even a surprising link leaves it alone.
  assert.equal(league('Serie A', 2000, null, '/wiki/Serie_B'), 'Serie A')
  assert.equal(league('Eredivisie', 2000, null, '/wiki/Eerste_Divisie'), 'Eredivisie')
})

test('a link that names no competition is ignored', () => {
  // The club's own season article is the common case, and it says nothing
  // about which division the season was played in.
  assert.equal(linkedDivision('/wiki/2003%E2%80%9304_Arsenal_F.C._season'), null)
  assert.equal(linkedDivision('/wiki/List_of_Millwall_F.C._seasons'), null)
  assert.equal(linkedDivision(null), null)
  assert.equal(linkedDivision('#cite_note-1'), null)
  assert.equal(
    league('Premier League', 2005, 'england', '/wiki/2005%E2%80%9306_Arsenal_F.C._season'),
    'Premier League',
  )
  // And with no link at all the old rules still decide, veto included.
  assert.equal(league('Premier League', 2005), 'Premier League (non-English)')
})

test('the year in front of a competition is stripped, however it is written', () => {
  assert.equal(linkedDivision('/wiki/2008%E2%80%9309_Ukrainian_Premier_League'), 'Ukrainian Premier League')
  assert.equal(linkedDivision('/wiki/1992_Ukrainian_Premier_League'), 'Ukrainian Premier League')
  assert.equal(linkedDivision('/wiki/2008-09_Scottish_Premier_League'), 'Scottish Premier League')
  assert.equal(linkedDivision('/wiki/1999%E2%80%932000_Scottish_Premier_League'), 'Scottish Premier League')
})
