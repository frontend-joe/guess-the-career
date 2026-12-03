import { test } from 'node:test'
import assert from 'node:assert/strict'
import { wikiArticleUrl, isWikiArticleHref } from './scraper.ts'

// Which links count as articles. Every scrape that follows a link to another
// player, club or competition goes through here, and the old inline test —
// href.startsWith('/wiki/') — knew only the shape the old PHP parser emitted.

test('the old parser shape still resolves', () => {
  assert.equal(wikiArticleUrl('/wiki/FC_Twente'), 'https://en.wikipedia.org/wiki/FC_Twente')
})

test('Parsoid spellings resolve too', () => {
  // The bug. Wikipedia now serves Parsoid HTML on plenty of articles, and it
  // writes the href out in full or relative to the page. Neither begins with
  // "/wiki/", so club_wikipedia_url came back null on every stint of every
  // player — and with it clubs.wikipedia_url, and with that the club_seasons
  // backfill, which has nothing to scrape without a URL.
  const twente = 'https://en.wikipedia.org/wiki/FC_Twente'
  assert.equal(wikiArticleUrl('https://en.wikipedia.org/wiki/FC_Twente'), twente)
  assert.equal(wikiArticleUrl('http://en.wikipedia.org/wiki/FC_Twente'), twente)
  assert.equal(wikiArticleUrl('//en.wikipedia.org/wiki/FC_Twente'), twente)
  assert.equal(wikiArticleUrl('./FC_Twente'), twente)
})

test('a non-article link is not an article', () => {
  assert.equal(wikiArticleUrl(null), null)
  assert.equal(wikiArticleUrl(''), null)
  assert.equal(wikiArticleUrl('#cite_note-1'), null)
  assert.equal(wikiArticleUrl('https://example.com/FC_Twente'), null)
  // Another project is a different article about a different thing as far as
  // everything downstream is concerned.
  assert.equal(wikiArticleUrl('https://de.wikipedia.org/wiki/FC_Twente'), null)
  // A red link carries its target in a query string off index.php.
  assert.equal(wikiArticleUrl('/w/index.php?title=Foo&action=edit&redlink=1'), null)
})

test('a fragment is trimmed rather than followed', () => {
  assert.equal(
    wikiArticleUrl('/wiki/FC_Twente#Honours'),
    'https://en.wikipedia.org/wiki/FC_Twente',
  )
})

test('namespaced pages are rejected, in both href shapes', () => {
  // The reason this is a separate function: the colon test cannot be applied
  // to the href any more, because an absolute URL has one in "https:" long
  // before the title starts.
  assert.equal(isWikiArticleHref('/wiki/FC_Twente'), true)
  assert.equal(isWikiArticleHref('https://en.wikipedia.org/wiki/FC_Twente'), true)
  assert.equal(isWikiArticleHref('/wiki/File:Twente.png'), false)
  assert.equal(isWikiArticleHref('https://en.wikipedia.org/wiki/Category:Dutch_footballers'), false)
  assert.equal(isWikiArticleHref('https://example.com/x'), false)
})
