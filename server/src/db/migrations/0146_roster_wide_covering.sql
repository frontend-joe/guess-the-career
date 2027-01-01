-- The wide roster scan, made index-only.
--
-- rosterMatches falls back to a whole-first-letter scan when the exact
-- surname is unknown, which is every nonsense guess and every misspelling.
-- On 221,000 rows that read 13,000 index entries and then went to the table
-- for each one, because the columns it needed were not in the index: 591ms,
-- synchronous, inside a guess. A room guessing quickly saw the second chip
-- arrive a beat late, which is exactly what it was -- every guess in the
-- room queued behind one scan.
--
-- These two carry everything that scan selects, so SQLite answers it from
-- the index alone and never touches the table. Same rows, 11ms.
--
-- wikipedia_url is in them only because the scan filters on it; a row
-- without an article is not a candidate, and testing that in the table
-- would put the row lookup straight back.
CREATE INDEX IF NOT EXISTS idx_roster_wide_name
  ON football_roster(surname_norm, name_norm, wikipedia_url, qid);
CREATE INDEX IF NOT EXISTS idx_roster_wide_title
  ON football_roster(title_surname_norm, title_norm, wikipedia_url, qid);
