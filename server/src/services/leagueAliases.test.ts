import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  LEAGUE_ALIASES,
  canonicalLeague,
  cleanDivisionCell,
  seasonLeague,
  type ClubCountry,
} from './scraper.ts'
import { ROUND_LEAGUES } from './tenable.ts'

// One competition, several spellings. A round asks for exactly one string, so
// a player filed under another spelling is not a wrong answer — he is not an
// answer at all, and nothing says so. See LEAGUE_ALIASES.

const league = (raw: string, year = 2000, country: ClubCountry = 'england') =>
  seasonLeague(cleanDivisionCell(raw), year, country)

test('the spelling that cost Kevin Gallacher his place', () => {
  // 198 appearances and 55 goals for Coventry, Blackburn and Newcastle, every
  // season of them stored as "FA Premier League", so he was missing from
  // "Premier League players named Kevin" where he belongs sixth.
  assert.equal(canonicalLeague('FA Premier League'), 'Premier League')
  assert.equal(league('FA Premier League'), 'Premier League')
})

test('the Championship answers to four names', () => {
  for (const spelling of [
    'EFL Championship',
    'The Championship',
    'English Championship',
    'League Championship',
  ]) {
    assert.equal(canonicalLeague(spelling), 'EFL Championship', spelling)
  }
})

test('the EFL prefix and the Football League one are the same league', () => {
  assert.equal(canonicalLeague('EFL League One'), 'League One')
  assert.equal(canonicalLeague('Football League One'), 'League One')
  assert.equal(canonicalLeague('EFL League Two'), 'League Two')
})

test('Serie A and Série A are left apart', () => {
  // Italy and Brazil. Folding them would credit Brazilian league goals to
  // Italy — the same trap the Primera División comment in LEAGUE_CANON
  // describes. Only the misaccented one-row spelling is mapped.
  assert.equal(canonicalLeague('Serie A'), 'Serie A')
  assert.equal(canonicalLeague('Série A'), 'Série A')
  assert.equal(canonicalLeague('Serié A'), 'Série A')
  assert.equal(canonicalLeague('Série B'), 'Série B')
  assert.equal(canonicalLeague('Serie B'), 'Serie B')
})

test('a league spanning more than one country keeps its own name', () => {
  // "National" is France's Championnat National on three players' pages and
  // England's National League on none of them; "National Football League" is
  // the NASL. There is no one competition to fold either into.
  assert.equal(canonicalLeague('National'), 'National')
  assert.equal(canonicalLeague('National Football League'), 'National Football League')
  assert.equal(canonicalLeague('Superliga'), 'Superliga')
  assert.equal(canonicalLeague('SuperLiga'), 'SuperLiga')
  // Case alone, on a name that is England's throughout, does fold.
  assert.equal(canonicalLeague('National league'), 'National League')
})

test('an English name on a foreign page is still qualified', () => {
  // The veto reads the canonical name, not the raw cell, so collapsing the
  // spelling cannot be a way past it. Scotland's top flight was spelt
  // "Premier League" too.
  assert.equal(league('FA Premier League', 2000, null), 'Premier League (non-English)')
  assert.equal(league('English Championship', 2000, null), 'EFL Championship (non-English)')
})

test('every alias target is a name, not another alias', () => {
  // A chain would resolve differently depending on which end you entered at,
  // and nothing here resolves twice.
  for (const target of Object.values(LEAGUE_ALIASES)) {
    assert.equal(LEAGUE_ALIASES[target], undefined, target)
  }
})

test('no alias can reach a league the rounds are drawn from by accident', () => {
  // The names in ROUND_LEAGUES are the only ones a round asks for, so an
  // alias landing on one of them moves real appearances between competitions.
  // These are the ones that should: nothing else may join them silently.
  const intended = new Set([
    'FA Premier League',
    'The Championship',
    'English Championship',
    'League Championship',
    'Football League First Division',
    'English First Division',
    'EFL League One',
    'Football League One',
    'Football League Championship',
  ])
  for (const [from, to] of Object.entries(LEAGUE_ALIASES)) {
    if (ROUND_LEAGUES.includes(to)) assert.ok(intended.has(from), `${from} -> ${to}`)
  }
})
