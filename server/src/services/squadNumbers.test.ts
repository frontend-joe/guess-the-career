import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { seasonLabel, cleanSquadPlayerName, wikiUrlSpellings } from './scraper.ts'

// "Aston Villa's last 10 number 9s" — a board ordered by WHEN rather than by
// how many, which is the first thing here that a gap in the data can corrupt
// silently. A missing appearance mis-sorts a ranking; a missing season deletes
// a player from a sequence and promotes everyone below him into a rank that
// belongs to someone else.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'squad-numbers-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { coveredRun } = await import('./squadNumbers.ts')
const tenable = await import('./tenable.ts')

const CLUB = 'Aston Villa'

function wore(
  year: number,
  number: number,
  name: string,
  opts: { url?: string | null; club?: string } = {},
): void {
  const raw = opts.url === undefined
    ? `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`
    : opts.url
  const sp = raw ? wikiUrlSpellings(raw) : { url: null, alt: null }
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO squad_numbers
         (club, season, season_year, number, player_name, player_url, player_url_alt)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(opts.club ?? CLUB, seasonLabel(year), year, number, name, sp.url, sp.alt)
}

function checked(
  year: number,
  playersFound = 30,
  error: string | null = null,
  club: string = CLUB,
): void {
  sqlite
    .prepare(
      `INSERT INTO squad_number_checks (club, season_year, checked_at, players_found, error)
       VALUES (?, ?, datetime('now'), ?, ?)
       ON CONFLICT(club, season_year) DO UPDATE SET
         checked_at    = excluded.checked_at,
         players_found = excluded.players_found,
         error         = excluded.error`,
    )
    .run(club, year, playersFound, error)
}

function footballer(name: string): number {
  return (sqlite
    .prepare(
      `INSERT INTO footballers (name, wikipedia_url, nationality)
       VALUES (?, ?, 'England') RETURNING id`,
    )
    .get(name, `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}`) as { id: number }).id
}

function board(number = 9) {
  return tenable.answersForRound('club-shirt', { club: CLUB, number: String(number) }, 'goals', 10)
}

function offered(number = 9): boolean {
  return tenable
    .candidatesForType('club-shirt')
    .some((c) => c.params.club === CLUB && c.params.number === String(number))
}

// Eleven number 9s over eleven unbroken seasons, newest last.
const NINES = [
  'Marlon Harewood', 'Stephen Ireland', 'Darren Bent', 'Nicklas Helenius',
  'Scott Sinclair', 'Scott Hogan', 'Wesley Moraes', 'Danny Ings',
  'Bertrand Traore', 'Jhon Duran', 'Harvey Elliott',
]
NINES.forEach((name, i) => {
  const year = 2015 + i
  checked(year)
  wore(year, 9, name)
  // A squad is more than one shirt, and the other shirts must not leak onto
  // the 9's board.
  wore(year, 1, 'Emiliano Martinez')
})

test('the shirt runs backwards through time, newest first', () => {
  const names = board().map((a) => a.name)
  assert.deepEqual(names, [...NINES].reverse().slice(0, 10))
})

test('the badge says how long he had the shirt', () => {
  // Harvey Elliott has had it for the one season, which reads as that season
  // did: 2025–26 is 25–26.
  assert.equal(board()[0]!.display, '25–26')
})

// A club of its own, so the spans below can run across years the shared
// fixture above has no business knowing about.
const SPANS = 'Manchester United'

test('a long spell and a short one do not look alike', () => {
  // The badge used to show the last season alone, so a man who held the
  // shirt for seven years and a man who held it for one were shown the same
  // way. Beckham had the 7 from 1997–98 to 2002–03; Owen had it for a season.
  for (let y = 1996; y <= 2026; y++) checked(y, 30, null, SPANS)
  for (let y = 1997; y <= 2002; y++) wore(y, 7, 'David Beckham', { club: SPANS })
  wore(2009, 7, 'Michael Owen', { club: SPANS })
  for (let y = 2021; y <= 2022; y++) wore(y, 7, 'Cristiano Ronaldo', { club: SPANS })

  const by = new Map(
    tenable
      .answersForRound('club-shirt', { club: SPANS, number: '7' }, 'goals', 10)
      .map((a) => [a.name, a.display]),
  )
  assert.equal(by.get('David Beckham'), '97–03')
  assert.equal(by.get('Cristiano Ronaldo'), '21–23')
  // One season still reads exactly as that season did.
  assert.equal(by.get('Michael Owen'), '09–10')
})

test('two digits still cross a century', () => {
  // 1996–97 through 2000–01 is 96–01, not 96–1 and not 1996–2001.
  for (let y = 1996; y <= 2000; y++) wore(y, 77, 'Teddy Sheringham', { club: SPANS })
  const span = tenable
    .answersForRound('club-shirt', { club: SPANS, number: '77' }, 'goals', 10)[0]!
  assert.equal(span.display, '96–01')
})

test('another shirt at the same club is another round', () => {
  assert.deepEqual(board(1).map((a) => a.name), ['Emiliano Martinez'])
})

test('a hole in the run takes the round off the table', () => {
  assert.ok(offered(), 'eleven unbroken seasons should offer a round')

  // 2020 goes unread. Everything before it is now unreachable: we cannot say
  // who wore the shirt in a season we never opened, so we cannot say who the
  // tenth man is either.
  sqlite.prepare(`DELETE FROM squad_number_checks WHERE club = ? AND season_year = 2020`).run(CLUB)
  assert.equal(coveredRun(CLUB)!.from, 2021)
  assert.equal(offered(), false, 'a short run must not be offered as a top ten')

  checked(2020)
  assert.equal(coveredRun(CLUB)!.from, 2015)
  assert.ok(offered())
})

test('a season we read and found nothing in is a hole too', () => {
  // Indistinguishable, from the board's side, from a season nobody wrote up:
  // either way the shirt's history has a year missing from it.
  checked(2020, 0)
  assert.equal(coveredRun(CLUB)!.from, 2021)
  assert.equal(offered(), false)

  // So is one that errored, which is why the crawl retries those.
  checked(2020, 30, 'Wikipedia error 503')
  assert.equal(coveredRun(CLUB)!.from, 2021)

  checked(2020)
  assert.ok(offered())
})

test('a player we have never scraped still holds his rank', () => {
  // Helenius has no footballer row here, and must not be skipped: dropping him
  // would hand fourth place to the man who came after him.
  const helenius = board().find((a) => a.name === 'Nicklas Helenius')
  assert.ok(helenius, 'the unscraped player is on the board')
  assert.equal(helenius!.footballer_id, null)

  // And once he IS scraped the board finds him, with no relinking step: the
  // row stores only his article, and the join is live.
  const id = footballer('Nicklas Helenius')
  assert.equal(board().find((a) => a.name === 'Nicklas Helenius')!.footballer_id, id)
})

test('the same name twice is the same man, however the table spelled it', () => {
  // Squad tables write "Sinclair" one season and "Scott Sinclair" the next.
  // Both link to the same article, and the article is what counts — otherwise
  // he takes two of the ten places.
  wore(2026, 9, 'Sinclair', { url: 'https://en.wikipedia.org/wiki/Scott_Sinclair' })
  checked(2026)
  const names = board().map((a) => a.name)
  assert.equal(names.filter((n) => /Sinclair/.test(n)).length, 1)
  // 2026 is his most recent season, so he goes top — under the fuller of the
  // two spellings, not the one the latest table happened to use.
  assert.equal(names[0], 'Scott Sinclair')
})

test('a shirt shared in one season gives both men a place', () => {
  wore(2026, 9, 'Marcus Rashford')
  const top = board().slice(0, 2).map((a) => a.name)
  assert.deepEqual(top.sort(), ['Marcus Rashford', 'Scott Sinclair'])
})

test('Wikipedia spells the turn of the century out in full', () => {
  assert.equal(seasonLabel(2023), '2023–24')
  assert.equal(seasonLabel(1999), '1999–2000')
  assert.equal(seasonLabel(2000), '2000–01')
})

test('a squad table annotation is not part of a name', () => {
  assert.equal(
    cleanSquadPlayerName('Marlon Harewood (on loan to Wolverhampton Wanderers)'),
    'Marlon Harewood',
  )
  assert.equal(cleanSquadPlayerName('Gareth Barry (vice-captain)'), 'Gareth Barry')
  assert.equal(cleanSquadPlayerName('Ollie Watkins'), 'Ollie Watkins')
  // A bracket that is part of nothing of the sort stays put.
  assert.equal(cleanSquadPlayerName('Danny Ings'), 'Danny Ings')
})

test('an accent is not a different player', () => {
  // The squad page links to "Jhon_Durán" and we store him as
  // "Jhon_Dur%C3%A1n". Equality on either spelling alone loses him.
  const sp = wikiUrlSpellings('https://en.wikipedia.org/wiki/Jhon_Durán')
  assert.equal(sp.url, 'https://en.wikipedia.org/wiki/Jhon_Dur%C3%A1n')
  assert.equal(sp.alt, 'https://en.wikipedia.org/wiki/Jhon_Durán')

  // Either way round: the percent-encoded href gives the same pair.
  const back = wikiUrlSpellings('https://en.wikipedia.org/wiki/Jhon_Dur%C3%A1n')
  assert.deepEqual(back, sp)

  // A plain ASCII title has only the one spelling, and must not invent a
  // second — an alt equal to the url would be a duplicate join target.
  assert.equal(wikiUrlSpellings('https://en.wikipedia.org/wiki/Danny_Ings').alt, null)
})

test('the accented player finds his footballer however he was spelled', () => {
  // Stored percent-encoded, as the live table overwhelmingly is.
  const id = (sqlite
    .prepare(
      `INSERT INTO footballers (name, wikipedia_url, nationality)
       VALUES ('Jhon Durán', 'https://en.wikipedia.org/wiki/Jhon_Dur%C3%A1n', 'Colombia')
       RETURNING id`,
    )
    .get() as { id: number }).id

  checked(2027)
  wore(2027, 9, 'Jhon Durán')
  const top = board()[0]!
  assert.equal(top.name, 'Jhon Durán')
  assert.equal(top.footballer_id, id, 'the raw-unicode link found the encoded row')

  // And the legacy spelling, which a dozen rows here still use.
  const legacy = (sqlite
    .prepare(
      `INSERT INTO footballers (name, wikipedia_url, nationality)
       VALUES ('Bertrand Traoré', 'https://en.wikipedia.org/wiki/Bertrand_Traoré', 'Burkina Faso')
       RETURNING id`,
    )
    .get() as { id: number }).id
  checked(2028)
  wore(2028, 9, 'Bertrand Traoré')
  assert.equal(board()[0]!.footballer_id, legacy)
})

test('a season that left him unlinked is still the same man', () => {
  // Milan's 2006–07 squad table writes "Dida" in plain text while every other
  // season links him, so the board showed Dida twice: once keyed on the
  // article URL and once on the bare name. Two entries, one goalkeeper, and a
  // top ten that was really a top nine.
  const id = footballer('Dida')
  for (let y = 2004; y <= 2009; y++) {
    if (y === 2006) wore(y, 1, 'Dida', { club: SPANS, url: null })
    else wore(y, 1, 'Dida', { club: SPANS })
  }

  const keeper = tenable
    .answersForRound('club-shirt', { club: SPANS, number: '1' }, 'goals', 10)
  assert.deepEqual(keeper.map((a) => a.name), ['Dida'])
  assert.equal(keeper[0]!.footballer_id, id)
  // And the unlinked season counts towards the span rather than sitting
  // outside it.
  assert.equal(keeper[0]!.display, '04–10')
})
