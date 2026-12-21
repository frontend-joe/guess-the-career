import { test } from 'node:test'
import assert from 'node:assert/strict'

import { scrapeWikipedia } from './scraper.ts'

// A footballer's nationality comes from the "Representing <country>" header
// when the page has one. The hCard markup that header is built from — th.adr
// wrapping a .country-name link — is not its own: an infobox that breaks a
// career into club sections gives every section header the same classes.
//
// So the FIRST th.adr on Chris Löwe's page said Borussia Dortmund and the
// first on Antônio da Silva's said VfB Stuttgart, and both men went into the
// database with a club where their country should be. They then stood on a
// Dortmund board headed "10 different nationalities" as nationalities.

const realFetch = globalThis.fetch
test.after(() => { globalThis.fetch = realFetch })

function page(headers: string): void {
  const html = `
    <html><body>
      <h1 id="firstHeading">Test Player</h1>
      <table class="infobox vcard">
        <tbody>
          <tr><th class="infobox-header">Personal information</th></tr>
          <tr><th class="infobox-label">Place of birth</th>
              <td class="infobox-data">Plauen, Germany</td></tr>
          ${headers}
        </tbody>
      </table>
    </body></html>`
  globalThis.fetch = (async () => new Response(html, { status: 200 })) as typeof globalThis.fetch
}

const CLUB_SECTION = `
  <tr><th colspan="3" class="infobox-header adr">
    <span class="country-name"><a href="/wiki/X">Borussia Dortmund</a></span>
  </th></tr>`

const REPRESENTING = `
  <tr><th colspan="3" class="adr">
    Representing <span class="country-name"><a href="/wiki/Y">Croatia</a></span>
  </th></tr>`

test('a club section header is not a nationality', async () => {
  page(CLUB_SECTION)
  const r = await scrapeWikipedia('https://en.wikipedia.org/wiki/Test_Player')
  assert.notEqual(r.nationality, 'Borussia Dortmund')
  // And the birthplace still answers, which is what it was always for.
  assert.equal(r.nationality, 'Germany')
})

test('a Representing header still is one', async () => {
  page(REPRESENTING)
  const r = await scrapeWikipedia('https://en.wikipedia.org/wiki/Test_Player')
  assert.equal(r.nationality, 'Croatia')
})

test('the country is found past a club section that came first', async () => {
  // Antônio da Silva's page has three club headers before anything else.
  page(CLUB_SECTION + CLUB_SECTION + REPRESENTING)
  const r = await scrapeWikipedia('https://en.wikipedia.org/wiki/Test_Player')
  assert.equal(r.nationality, 'Croatia')
})
