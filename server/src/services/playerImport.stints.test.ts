import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// What a player learned mid-round keeps of their career.
//
// The infobox has three career sections. A player added from the admin keeps
// all of them, because applyScrapeResult writes the whole list — so their
// card shows an International career section. A player the GAME learned, by
// somebody shouting a name at a board, kept the senior spells and threw the
// rest away, so their card had no such section and no explanation for why.
// André Onana: four club rows, and 53 Cameroon caps nowhere on the page.
//
// Caps are stored now, and so is youth. Youth was dropped on purpose for as
// long as it could only subtract — a youth stint is the only thing
// PLAYER_CLUB's youth-only exclusion reads — and the academy rounds turned
// that round: dropped, it means a player the game learns mid-round can never
// be an answer to "Manchester United youth players" however plainly his
// infobox says he was one.

process.env.DATABASE_PATH = join(mkdtempSync(join(tmpdir(), 'stints-test-')), 'db.sqlite')

const { runMigrations, sqlite } = await import('../db/client.ts')
runMigrations()

const { resolveOrCreateFootballer } = await import('./playerImport.ts')

const realFetch = globalThis.fetch
test.after(() => {
  globalThis.fetch = realFetch
})

const ARTICLE = `
  <html><body>
    <h1 id="firstHeading">André Onana</h1>
    <table class="infobox vcard"><tbody>
      <tr><th class="infobox-header">Personal information</th></tr>
      <tr><th class="infobox-label">Height</th><td class="infobox-data">2.02 m (6 ft 8 in)</td></tr>

      <tr><th colspan="4" class="infobox-header">Youth career</th></tr>
      <tr>
        <th class="infobox-label"><span>2010–2015</span></th>
        <td class="infobox-data">Barcelona</td>
      </tr>

      <tr><th colspan="4" class="infobox-header">Senior career*</th></tr>
      <tr>
        <th class="infobox-label"><span>Years</span></th>
        <td class="infobox-data infobox-data-a">Team</td>
        <td class="infobox-data infobox-data-b">Apps</td>
        <td class="infobox-data infobox-data-c">(Gls)</td>
      </tr>
      <tr>
        <th class="infobox-label"><span>2016–2022</span></th>
        <td class="infobox-data infobox-data-a">Ajax</td>
        <td class="infobox-data infobox-data-b">148</td>
        <td class="infobox-data infobox-data-c">(0)</td>
      </tr>
      <tr>
        <th class="infobox-label"><span>2023–</span></th>
        <td class="infobox-data infobox-data-a">Manchester United</td>
        <td class="infobox-data infobox-data-b">72</td>
        <td class="infobox-data infobox-data-c">(0)</td>
      </tr>

      <tr><th colspan="4" class="infobox-header">International career‡</th></tr>
      <tr>
        <th class="infobox-label"><span>2016–</span></th>
        <td class="infobox-data infobox-data-a">Cameroon</td>
        <td class="infobox-data infobox-data-b">53</td>
        <td class="infobox-data infobox-data-c">(0)</td>
      </tr>
    </tbody></table>
  </body></html>`

test('a player the game learns keeps every section of their career', async () => {
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input)
    if (url.includes('list=search')) {
      return new Response(JSON.stringify({ query: { search: [{ title: 'André Onana' }] } }), {
        status: 200,
      })
    }
    if (url.includes('/wiki/')) return new Response(ARTICLE, { status: 200 })
    throw new Error(`unexpected fetch: ${url}`)
  }) as typeof globalThis.fetch

  const { id, created } = await resolveOrCreateFootballer('André Onana', 'Manchester United')
  assert.ok(id != null, 'the candidate scraped and matched the hint')
  assert.equal(created, true)

  const stints = sqlite
    .prepare('SELECT stint_type, club, apps FROM career_stints WHERE footballer_id = ? ORDER BY sort_order')
    .all(id) as { stint_type: string; club: string; apps: number | null }[]

  // The section that was missing from the card.
  const caps = stints.filter((s) => s.stint_type === 'international')
  assert.deepEqual(
    caps.map((s) => [s.club, s.apps]),
    [['Cameroon', 53]],
  )

  // Still both club spells, in infobox order, unchanged by the above.
  assert.deepEqual(
    stints.filter((s) => s.stint_type === 'senior').map((s) => s.club),
    ['Ajax', 'Manchester United'],
  )

  // And the youth section, which is an answer in its own right now. Without
  // it this player is wrong on every academy board he belongs to.
  assert.deepEqual(
    stints.filter((s) => s.stint_type === 'youth').map((s) => s.club),
    ['Barcelona'],
  )

  // And his height, which was never saved: "not recorded" reads as "not
  // tall", so the board of players 6'6" and over turned away a man of 202cm.
  const { deriveList } = await import('./randomLists.ts')
  assert.ok(deriveList('over-6ft5')?.some((p) => p.id === id))
})
