import { test } from 'node:test'
import assert from 'node:assert/strict'

import { scrapeWikipedia } from './scraper.ts'

// A career section runs until the next section header. Wikipedia does not
// always end one with a header: a sub-infobox — a module — ends it with a
// subheader instead, and its rows are a label and a data cell, which is
// exactly the shape of a career row.
//
// Richard Rufus's page carries a "Criminal information" module after his
// international career, and his card listed Status / Convicted and Penalty /
// seven and a half years imprisonment among his England caps.

const realFetch = globalThis.fetch

function page(sections: string): void {
  const html = `
    <html><body>
      <h1 id="firstHeading">Test Player</h1>
      <table class="infobox vcard">
        <tbody>
          <tr><th class="infobox-header">Personal information</th></tr>
          ${sections}
        </tbody>
      </table>
    </body></html>`
  globalThis.fetch = (async () => new Response(html, { status: 200 })) as typeof globalThis.fetch
}

const INTERNATIONAL = `
  <tr><th colspan="4" class="infobox-header">International career</th></tr>
  <tr>
    <th class="infobox-label">1996–1997</th>
    <td class="infobox-data infobox-data-a">England U21</td>
    <td class="infobox-data infobox-data-b">6</td>
    <td class="infobox-data infobox-data-c">(0)</td>
  </tr>`

const CRIMINAL = `
  <tr><td colspan="2" class="infobox-subheader"><b>Criminal information</b></td></tr>
  <tr><th class="infobox-label">Status</th><td class="infobox-data">Convicted</td></tr>
  <tr><th class="infobox-label">Penalty</th><td class="infobox-data">seven years</td></tr>`

test.after(() => {
  globalThis.fetch = realFetch
})

test('a module after a career section ends it, rather than joining it', async () => {
  page(INTERNATIONAL + CRIMINAL)
  const { stints } = await scrapeWikipedia('https://en.wikipedia.org/wiki/Test_Player')

  assert.deepEqual(
    stints.map((s) => [s.stint_type, s.years, s.club]),
    [['international', '1996–1997', 'England U21']],
  )
})

test('a module between two sections does not take the second one with it', async () => {
  page(
    CRIMINAL +
      `<tr><th colspan="4" class="infobox-header">Senior career*</th></tr>
       <tr>
         <th class="infobox-label">1993–2004</th>
         <td class="infobox-data infobox-data-a">Charlton Athletic</td>
         <td class="infobox-data infobox-data-b">288</td>
         <td class="infobox-data infobox-data-c">(12)</td>
       </tr>`,
  )
  const { stints } = await scrapeWikipedia('https://en.wikipedia.org/wiki/Test_Player')

  assert.deepEqual(stints.map((s) => [s.stint_type, s.club, s.apps]), [
    ['senior', 'Charlton Athletic', 288],
  ])
})
