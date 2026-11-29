import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as cheerio from 'cheerio'
import { deathDateIn } from './scraper.ts'

// The age clue was computed from the birth date and today, because nothing on
// file recorded a death. Eddy Brown — Coventry centre forward, 1948 to 1964,
// fourth on their all-time scorers list — came up on a clue card as "Age 100".
// He died in 2012, aged 86.
//
// These are the real cells off the real pages. Two infobox templates reach
// this code and they do not agree on how to write a date down.

const cell = (html: string) => cheerio.load(`<table><tr><td>${html}</td></tr></table>`)('td')

test('the football infobox: a printed date with a hidden ISO copy beside it', () => {
  // Eddy Brown, en.wikipedia.org/wiki/Eddy_Brown, "Date of death".
  const brown = cell('12 July 2012<span style="display:none">(2012-07-12)</span> (aged 86)')
  assert.equal(deathDateIn(brown), '2012-07-12')

  // Alfredo Di Stéfano, same template, same shape.
  const diStefano = cell('7 July 2014<span style="display:none">(2014-07-07)</span> (aged 88)')
  assert.equal(deathDateIn(diStefano), '2014-07-07')
})

test('the person infobox: the dday microformat', () => {
  const dday = cell('<span style="display:none">(<span class="dday deathdate">2006-11-17</span>)</span>17 November 2006')
  assert.equal(deathDateIn(dday), '2006-11-17')
})

test('a printed date and nothing else, either way round', () => {
  assert.equal(deathDateIn(cell('3 March 1989')), '1989-03-03')
  assert.equal(deathDateIn(cell('March 3, 1989')), '1989-03-03')
  // A one-digit day is padded, because the column is compared as text.
  assert.equal(deathDateIn(cell('9 May 1972')), '1972-05-09')
})

test('a bare year stays a bare year', () => {
  // Enough to know the man has died. Not enough to say how old he was, and
  // the caller is the one that has to keep those apart — see the age clue.
  assert.equal(deathDateIn(cell('1998')), '1998')
  assert.equal(deathDateIn(cell('1998 (aged 71)')), '1998')
})

test('the age in brackets is never mistaken for a date', () => {
  // "(aged 86)" is Wikipedia's own arithmetic over the two dates we already
  // have. 86 is not a year and must not become one.
  assert.equal(deathDateIn(cell('(aged 86)')), null)
  assert.equal(deathDateIn(cell('')), null)
  assert.equal(deathDateIn(cell('Unknown')), null)
})

test('a citation marker does not break the parse', () => {
  assert.equal(deathDateIn(cell('12 July 2012[1]<span style="display:none">(2012-07-12)</span>')), '2012-07-12')
  assert.equal(deathDateIn(cell('1998[2]')), '1998')
})

test('a full date is never reduced to its year', () => {
  // The bare-year branch runs last precisely so it cannot steal this.
  assert.equal(deathDateIn(cell('1 January 2001')), '2001-01-01')
})
