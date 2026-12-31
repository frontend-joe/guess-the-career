import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The shadow roster's parse and write.
//
// Everything here is offline on purpose: the fetch is one function and the
// parse is another precisely so the shape Wikidata sends can be asserted
// without asking Wikidata for it.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'roster-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()
const { parseRosterSlice, saveRosterRows, rosterSlices, rosterCount, fetchRosterSlice, RETRY_BACKOFF } =
  await import('./rosterImport.ts')

// The real ladder waits 5s, 10s then 15s. Proving it climbs does not require
// living through it.
RETRY_BACKOFF.ms = 2

const MALE = 'http://www.wikidata.org/entity/Q6581097'
const FEMALE = 'http://www.wikidata.org/entity/Q6581072'

function body(bindings: Record<string, string>[]): string {
  return JSON.stringify({
    results: {
      bindings: bindings.map((b) =>
        Object.fromEntries(Object.entries(b).map(([k, v]) => [k, { value: v }])),
      ),
    },
  })
}

test('a slice parses into rows the table can hold', () => {
  const rows = parseRosterSlice(body([
    {
      p: 'http://www.wikidata.org/entity/Q615',
      name: 'Lionel Messi',
      article: 'https://en.wikipedia.org/wiki/Lionel_Messi',
      sex: MALE,
      dob: '1987-06-24T00:00:00Z',
      citizenLabel: 'Argentina',
    },
  ]))
  assert.equal(rows.length, 1)
  assert.deepEqual(rows[0], {
    qid: 'Q615',
    name: 'Lionel Messi',
    wikipedia_url: 'https://en.wikipedia.org/wiki/Lionel_Messi',
    sex: 'male',
    born: '1987-06-24',
    nationality: 'Argentina',
  })
})

test('a player with no English article is not a row', () => {
  // Wikidata knows thousands of players English Wikipedia has never written
  // about. There is nothing for the scrape to read and nothing to join to.
  const rows = parseRosterSlice(body([
    { p: 'http://www.wikidata.org/entity/Q1', name: 'Unwritten Player', sex: MALE },
  ]))
  assert.deepEqual(rows, [])
})

test('sex is recorded, including when it is neither value we know', () => {
  const rows = parseRosterSlice(body([
    { p: 'http://www.wikidata.org/entity/Q2', name: 'A Woman', article: 'https://en.wikipedia.org/wiki/A_Woman', sex: FEMALE },
    { p: 'http://www.wikidata.org/entity/Q3', name: 'Unstated', article: 'https://en.wikipedia.org/wiki/Unstated' },
  ]))
  assert.deepEqual(rows.map((r) => r.sex), ['female', null])
})

test('a row is written with the same normalisation the board uses', () => {
  saveRosterRows(parseRosterSlice(body([
    { p: 'http://www.wikidata.org/entity/Q4', name: 'Luka Modrić', article: 'https://en.wikipedia.org/wiki/Luka_Modri%C4%87', sex: MALE },
  ])))
  const row = sqlite
    .prepare('SELECT name, name_norm, surname_norm FROM football_roster WHERE qid = ?')
    .get('Q4') as { name: string; name_norm: string; surname_norm: string }
  // The accent is folded exactly as a guess of "Modric" would be.
  assert.equal(row.name, 'Luka Modrić')
  assert.equal(row.name_norm, 'luka modric')
  assert.equal(row.surname_norm, 'modric')
})

test('a re-run refreshes a row instead of doubling it', () => {
  const first = body([
    { p: 'http://www.wikidata.org/entity/Q5', name: 'Mover Onwards', article: 'https://en.wikipedia.org/wiki/Mover_Onwards', sex: MALE, citizenLabel: 'France' },
  ])
  saveRosterRows(parseRosterSlice(first))
  const before = rosterCount()
  saveRosterRows(parseRosterSlice(body([
    { p: 'http://www.wikidata.org/entity/Q5', name: 'Mover Onwards', article: 'https://en.wikipedia.org/wiki/Mover_Onwards', sex: MALE, citizenLabel: 'Senegal' },
  ])))
  assert.equal(rosterCount(), before)
  const row = sqlite
    .prepare('SELECT nationality FROM football_roster WHERE qid = ?').get('Q5') as { nationality: string }
  assert.equal(row.nationality, 'Senegal')
})

test('two Wikidata items on one article do not fail the batch', () => {
  // An unfinished merge. Either item answers the only question the gate asks,
  // so the second is dropped rather than allowed to take the slice down.
  const res = saveRosterRows(parseRosterSlice(body([
    { p: 'http://www.wikidata.org/entity/Q6', name: 'Twice Filed', article: 'https://en.wikipedia.org/wiki/Twice_Filed', sex: MALE },
    { p: 'http://www.wikidata.org/entity/Q7', name: 'Twice Filed', article: 'https://en.wikipedia.org/wiki/Twice_Filed', sex: MALE },
  ])))
  assert.equal(res.written, 1)
  assert.equal(res.skipped, 1)
})

test('the slices cover every birth year and the players without one', () => {
  const slices = rosterSlices(new Date('2026-12-31T00:00:00Z'))
  assert.equal(slices[0], 1850)
  assert.equal(slices.at(-2), 2026)
  // The residue: Wikidata has no birth date for plenty of older players, and
  // a year loop alone would never reach them.
  assert.equal(slices.at(-1), null)
})

test('a label the service could not find is not allowed to become a name', () => {
  // The service answers with the Q-id when it has no label in any language
  // asked for. "Q12345" is not a name and must never be one a guess matches.
  const rows = parseRosterSlice(JSON.stringify({
    results: {
      bindings: [{
        p: { value: 'http://www.wikidata.org/entity/Q99999' },
        pLabel: { value: 'Q99999' },
        article: { value: 'https://en.wikipedia.org/wiki/Nameless' },
      }],
    },
  }))
  assert.deepEqual(rows, [])
})

test('a name filed only as en-gb still arrives', () => {
  // The hole the coverage check found: a strict lang()="en" filter dropped
  // Harry Maguire, Francesco Totti and Federico Valverde, all of whom have the
  // occupation and an English article. The label service is asked for
  // en, en-gb and mul, and answers in ?pLabel.
  const rows = parseRosterSlice(JSON.stringify({
    results: {
      bindings: [{
        p: { value: 'http://www.wikidata.org/entity/Q165772' },
        pLabel: { value: 'Harry Maguire' },
        article: { value: 'https://en.wikipedia.org/wiki/Harry_Maguire' },
        sex: { value: 'http://www.wikidata.org/entity/Q6581097' },
        dob: { value: '1993-03-05T00:00:00Z' },
      }],
    },
  }))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'Harry Maguire')
  assert.equal(rows[0].sex, 'male')
})

test('a slice cut off mid-answer is asked for again, not counted as empty', async () => {
  // Twelve slices of the first full run died here: the query service answered
  // 200 and then stopped partway through a name. Nothing retried it, because
  // nothing had failed -- and a year that comes back empty is indistinguishable
  // from a year nobody was born in, which is a hole the gate turns real
  // footballers away for.
  const whole = JSON.stringify({
    results: {
      bindings: [{
        p: { value: 'http://www.wikidata.org/entity/Q615' },
        pLabel: { value: 'Steven Gerrard' },
        article: { value: 'https://en.wikipedia.org/wiki/Steven_Gerrard' },
        sex: { value: 'http://www.wikidata.org/entity/Q6581097' },
      }],
    },
  })
  let calls = 0
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    calls++
    // Cut off at the same place a real truncation lands: inside a string.
    const body = calls === 1 ? whole.slice(0, whole.length - 40) : whole
    return new Response(body, { status: 200 })
  }) as typeof fetch
  try {
    const rows = await fetchRosterSlice(1980)
    assert.equal(calls, 2, 'the truncated answer should have been asked for again')
    assert.deepEqual(rows.map((r) => r.name), ['Steven Gerrard'])
  } finally {
    globalThis.fetch = realFetch
  }
})

test('a year that will not come back whole comes back in quarters', async () => {
  // Five slices of a full run spent every retry and still died. Asking the
  // same question a fifth time is not a plan; asking a smaller one is.
  const person = (q: string, name: string) => ({
    p: { value: `http://www.wikidata.org/entity/${q}` },
    pLabel: { value: name },
    article: { value: `https://en.wikipedia.org/wiki/${name.replace(/ /g, '_')}` },
    sex: { value: 'http://www.wikidata.org/entity/Q6581097' },
  })
  const whole = JSON.stringify({ results: { bindings: [person('Q1', 'Whole Year')] } })
  let wholeCalls = 0
  const quarters: number[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: unknown) => {
    const url = decodeURIComponent(String(input))
    const m = /MONTH\(\?dob\) > (\d+)/.exec(url)
    if (!m) {
      // Every whole-year attempt comes back cut off, every time.
      wholeCalls++
      return new Response(whole.slice(0, whole.length - 30), { status: 200 })
    }
    const qtr = Number(m[1]) / 3 + 1
    quarters.push(qtr)
    return new Response(
      JSON.stringify({ results: { bindings: [person(`Q10${qtr}`, `Player Q${qtr}`)] } }),
      { status: 200 },
    )
  }) as typeof fetch
  try {
    const rows = await fetchRosterSlice(1977)
    assert.equal(wholeCalls, 4, 'the whole year should be tried four times before splitting')
    assert.deepEqual(quarters, [1, 2, 3, 4], 'then every quarter of it, in order')
    assert.deepEqual(rows.map((r) => r.name), ['Player Q1', 'Player Q2', 'Player Q3', 'Player Q4'])
  } finally {
    globalThis.fetch = realFetch
  }
})

test('a quarter that will not come back either gives up rather than dividing forever', async () => {
  // The split is one deep on purpose. A quarter that cannot be read is a
  // failure to report, not a reason to start asking for months.
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => new Response('{"results": {"bind', { status: 200 })) as typeof fetch
  try {
    await assert.rejects(
      () => fetchRosterSlice(1977),
      /roster slice 1977 Q1 came back unreadable/,
    )
  } finally {
    globalThis.fetch = realFetch
  }
})
