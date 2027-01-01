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

test('the lower names England shares are qualified too', () => {
  // Dunfermline Athletic's seasons page writes "League One" and links it
  // nowhere, so the link cannot help and this list is all that stands between
  // four Scottish seasons and the English third tier — a league the rounds
  // ask about since League One joined them.
  assert.equal(league('League One', 2014), 'League One (non-English)')
  assert.equal(league('Second Division', 1985), 'Second Division (non-English)')
  assert.equal(league('League Two', 2014), 'League Two (non-English)')
  // An English club keeps every one of them.
  assert.equal(league('League One', 2014, 'england'), 'League One')
  assert.equal(league('Second Division', 1985, 'england'), 'Second Division')
  // A name nobody shares is never qualified, whoever the club is.
  assert.equal(league('Serie A', 2000), 'Serie A')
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
  // A tier means nothing without a country to read it in: every country has
  // its own answer, so without one it stays raw.
  assert.equal(league('1', 2015), '1')
  // England has an answer of its own, and it is not Germany's — see the
  // English tier tests at the bottom of this file.
  assert.equal(league('1', 2015, 'england'), 'Premier League')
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

test('an English tier number is the competition that tier was that year', () => {
  // Coventry's seasons page has a Tier column, so every season of it was
  // stored under a league called "1" or "2". Youssef Chippo has no career
  // statistics table, so his two Premier League seasons there rested entirely
  // on this column: they resolved to nothing and he had no Premier League
  // record at all.
  assert.equal(league('1', 1999, 'england'), 'Premier League')
  assert.equal(league('1', 2000, 'england'), 'Premier League')
  assert.equal(league('2', 2001, 'england'), 'EFL Championship')
  assert.equal(league('2', 2002, 'england'), 'EFL Championship')

  // The break is 1992-93, when the Premier League took the top tier's name and
  // moved every name below it down one.
  assert.equal(league('1', 1991, 'england'), 'First Division')
  assert.equal(league('1', 1992, 'england'), 'Premier League')
  assert.equal(league('2', 1991, 'england'), 'Second Division')
  assert.equal(league('2', 1992, 'england'), 'EFL Championship')
  assert.equal(league('3', 1991, 'england'), 'Third Division')
  assert.equal(league('3', 1992, 'england'), 'Second Division')
  assert.equal(league('3', 2004, 'england'), 'League One')
  assert.equal(league('4', 1992, 'england'), 'Third Division')
  assert.equal(league('4', 2004, 'england'), 'League Two')
})

test('an English tier is not mapped to a competition that did not exist yet', () => {
  // The third tier was two regional divisions until 1958 and there was no
  // fourth at all, so a bare number on a 1930s row names nothing and must be
  // left as it is rather than invented into a competition.
  assert.equal(league('3', 1930, 'england'), '3')
  assert.equal(league('4', 1930, 'england'), '4')
  // The top two have been one competition each throughout, so they resolve
  // however far back the page goes.
  assert.equal(league('1', 1930, 'england'), 'First Division')
  assert.equal(league('2', 1930, 'england'), 'Second Division')
})

test('a bare tier number is a competition only for a club we can place', () => {
  // The same digit is a tier on every country's seasons page. Without a
  // country to vouch for the club it stays what it was.
  assert.equal(league('1', 1999), '1')
  assert.equal(league('2', 1999), '2')
  // And a German club still reads it as German football's tiers, not
  // England's — the branch above this one is untouched.
  assert.equal(league('1', 1999, 'germany'), 'Bundesliga')
  assert.equal(league('2', 1999, 'germany'), '2. Bundesliga')
})

test('the names already understood are not shadowed by the tier rules', () => {
  // A tier rule only ever sees a bare digit, so every spelling that worked
  // before still reaches the branch that handled it.
  assert.equal(league('Div 1', 1985, 'england'), 'First Division')
  assert.equal(league('Premier League', 2005, 'england'), 'Premier League')
  assert.equal(league('Championship', 2010, 'england'), 'EFL Championship')
  // Including a cell whose tier was written in brackets and stripped: what is
  // left is the competition's name, not the number.
  assert.equal(league('Premier League (1)', 2005, 'england'), 'Premier League')
})

test('every way an English page writes League One is League One', () => {
  // Swansea's 2007-08 was stored as "League 1", which no round has heard of,
  // and it cost Ferrie Bodde 33 appearances. See migration 0147.
  for (const raw of ['League 1', 'Lge 1', 'L1', 'Lg1', 'Lg 1', 'FL1', 'EFL One', 'EFL LeagueOne', 'One', 'Lge 1 †', 'League One ‡']) {
    assert.equal(league(raw, 2007, 'england'), 'League One', raw)
  }
  assert.equal(league('Chmp', 2010, 'england'), 'EFL Championship')
  assert.equal(league('CChampionship', 2010, 'england'), 'EFL Championship')
  assert.equal(league('League 2', 2007, 'england'), 'League 2')
})

test('League One did not exist before 2004, or outside England', () => {
  assert.equal(league('League 1', 1998, 'england'), 'League 1')
  // Alloa and Dijon both write "L1", and mean Scotland and Ligue 1.
  assert.equal(league('L1', 2012), 'L1')
  assert.equal(league('League 1', 2012), 'League 1')
})
