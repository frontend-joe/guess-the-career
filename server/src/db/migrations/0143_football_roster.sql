-- Every footballer who ever played, so a guess never waits on Wikipedia.
--
-- An unknown name used to cost up to four Wikipedia searches, five article
-- scrapes and a category fetch, all inside the guess, and the answer to the
-- only question being asked — "is this a footballer, and which one?" — was
-- already a matter of public record. This table holds it: one row per person
-- Wikidata files as an association football player who has an English
-- article, which is about 208,000 men and 14,000 women.
--
-- The women are kept deliberately. The scrape used to import them and then
-- delete them again, because a name is not enough to tell them apart from the
-- men; holding the row is what lets the answer be "a real player, not one of
-- ours" without a single fetch.
--
-- This is a shadow of a source, not a source: it says who exists, never what
-- they did. Career statistics, honours and club spells still come from the
-- article, and `wikipedia_url` is how the two meet.
CREATE TABLE IF NOT EXISTS football_roster (
  qid           TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  -- Written with the same normalize() the board uses, so a roster lookup and
  -- a board lookup cannot disagree about what a name is.
  name_norm     TEXT NOT NULL,
  surname_norm  TEXT NOT NULL,
  wikipedia_url TEXT UNIQUE,
  sex           TEXT,
  born          TEXT,
  nationality   TEXT,
  refreshed_at  TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_roster_name_norm    ON football_roster(name_norm);
CREATE INDEX IF NOT EXISTS idx_roster_surname_norm ON football_roster(surname_norm);
CREATE INDEX IF NOT EXISTS idx_roster_url          ON football_roster(wikipedia_url);
