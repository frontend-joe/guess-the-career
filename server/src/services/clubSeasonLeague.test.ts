import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanDivisionCell, seasonLeague, type ClubCountry } from './scraper.ts'

// Which competition a club-seasons row belongs to. club_seasons is what
// resolves a league for every player whose own career statistics carry none,
// so a row stored under a name nothing recognises removes that player from
// league rounds entirely and silently.

const league = (raw: string, year: number, country: ClubCountry = null) =>
  seasonLeague(cleanDivisionCell(raw), year, country)

test('a bracketed tier is stripped whichever numeral it is written in', () => {
  // The bug: only the Arabic form was handled. Valencia's seasons list writes
  // the Roman one, so nine seasons of Amedeo Carboni's La Liga career were
  // filed under "La Liga (I)" and he was not an answer to "Italy La Liga
  // players" despite 245 appearances.
  assert.equal(league('La Liga (I)', 2000), 'La Liga')
  assert.equal(league('La Liga (1)', 2000), 'La Liga')
  assert.equal(league('Bundesliga (I)', 1995), 'Bundesliga')
  assert.equal(league('Serie A (tier 1)', 1995), 'Serie A')
  // Promotion arrows go too, as they always did.
  assert.equal(league('La Liga (I) ↑', 2000), 'La Liga')
})

test('a bracket that is not a tier is left alone', () => {
  // Only a numeral is decoration. These say which competition it is.
  assert.equal(cleanDivisionCell('Div 3(S)'), 'Div 3(S)')
  assert.equal(cleanDivisionCell('Div Two(W)'), 'Div Two(W)')
  assert.equal(cleanDivisionCell('Série C (CE)'), 'Série C (CE)')
})

test('a foreign league that shares an English name is qualified, not adopted', () => {
  // Brann's "First Division (VI)" is the sixth tier of Norwegian football.
  // Stripping the tier is what makes this reachable: before it, the string
  // did not look like an English competition at all.
  assert.equal(league('First Division (VI)', 1980), 'First Division (non-English)')
  // Scotland's top flight was called the Premier League too. This is the case
  // the canon veto was written for; it must survive the new branch.
  assert.equal(league('Premier League', 2005), 'Premier League (non-English)')
  // And an English club keeps the English name.
  assert.equal(league('Premier League', 2005, 'england'), 'Premier League')
})

test('English abbreviations still resolve by year', () => {
  // "Div 1" is the top flight until 1991-92 and the second tier after it.
  assert.equal(league('Div 1', 1985, 'england'), 'First Division')
  assert.equal(league('Div 1', 1995, 'england'), 'EFL Championship')
  assert.equal(league('Championship', 2010, 'england'), 'EFL Championship')
  // Not applied to clubs we cannot vouch are English.
  assert.equal(league('Div 1', 1985), 'Div 1')
})

test('an unrecognised competition keeps its own name', () => {
  // Never null: a caller asking whether a spell stayed in one league has to
  // be able to see the seasons that fell outside the five we rank.
  assert.equal(league('Eredivisie', 2000), 'Eredivisie')
  assert.equal(league('Segunda División (II)', 2007), 'Segunda División')
})

test('German abbreviations resolve for a German club', () => {
  // The bug: nothing matched them, so Schalke's 63 seasons were stored under
  // "BL" and dropped out of the Bundesliga rounds — taking with them every
  // player whose own career statistics were missing, since a non-null league
  // here suppresses the fallback that reads one off another player's table.
  assert.equal(league('BL', 2001, 'germany'), 'Bundesliga')
  assert.equal(league('1. BL', 2001, 'germany'), 'Bundesliga')
  assert.equal(league('1.BL', 2001, 'germany'), 'Bundesliga')
  assert.equal(league('2.BL', 2001, 'germany'), '2. Bundesliga')
  assert.equal(league('2. BL', 2001, 'germany'), '2. Bundesliga')
})

test('a bare tier number is a competition only for a German club', () => {
  // Augsburg's column is headed "Tier" and holds nothing but 1, 2 and 3.
  assert.equal(league('1', 2015, 'germany'), 'Bundesliga')
  assert.equal(league('2', 2008, 'germany'), '2. Bundesliga')
  assert.equal(league('3', 2010, 'germany'), '3. Liga')
  // A tier means nothing without a country to read it in. An English club's
  // "1" is the First Division or the Championship depending on the year, and
  // every other country has its own answer, so it stays raw.
  assert.equal(league('1', 2015), '1')
  assert.equal(league('1', 2015, 'england'), '1')
})

test('a German tier is not mapped to a competition that did not exist yet', () => {
  // The top flight was the Oberliga until the Bundesliga was founded in 1963,
  // the second tier the Regionalliga until 1974, and the third a patchwork
  // until the 3. Liga arrived in 2008. Reading a tier number as today's
  // competition would invent appearances in a league nobody played in.
  assert.equal(league('1', 1958, 'germany'), '1')
  assert.equal(league('BL', 1958, 'germany'), 'BL')
  assert.equal(league('2', 1970, 'germany'), '2')
  assert.equal(league('3', 2000, 'germany'), '3')
  // And the year the competition does exist, it resolves.
  assert.equal(league('1', 1963, 'germany'), 'Bundesliga')
})

test('a German club still reads the names that were already understood', () => {
  // The country flag adds the abbreviations; it must not displace the shared
  // canon, which already handled the pages that write the name out.
  assert.equal(league('Bundesliga', 1995, 'germany'), 'Bundesliga')
  assert.equal(league('Bundesliga (I)', 1995, 'germany'), 'Bundesliga')
  // A German club's unrecognised division keeps its own name, as ever.
  assert.equal(league('Regionalliga Süd', 1998, 'germany'), 'Regionalliga Süd')
})
