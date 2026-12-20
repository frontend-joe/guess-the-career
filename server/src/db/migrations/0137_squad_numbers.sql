-- Who wore which shirt, club by club, season by season.
--
-- "Name the last 10 Aston Villa number 9s" is a question the database could
-- not begin to answer, and not for want of players: the number simply is not
-- recorded anywhere we hold. A footballer's own article carries a squad number
-- for the club he is at today and none at all for any spell before it, so
-- walking players — the obvious way in — cannot work however many of them we
-- walk. The shirt is only ever written down on the club's own season article,
-- which lists the whole squad with numbers against it.
--
-- So this is read club-season by club-season, one page each, and it is the
-- first table here whose grain is a club and a year rather than a player.
--
-- player_url is what identifies the man, and it is deliberately the ONLY thing
-- that does. Squad tables name the same player "Sinclair" one season and
-- "Scott Sinclair" the next, and both link to the same article; the display
-- name then comes from our own record, joined on footballers.wikipedia_url at
-- query time rather than resolved to an id once and stored. Stored, the link
-- would be a lie the moment the player it could not find got scraped, and
-- these rows are written by a club crawl that knows nothing about when that
-- happens. The column is unique, so the live join costs nothing.
--
-- player_name is kept for the rows that link to nothing — a player we have
-- never scraped is still evidence that the shirt was occupied, and a board
-- that quietly skipped him would promote whoever came next into a rank that
-- is not his.
CREATE TABLE squad_numbers (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  club          TEXT    NOT NULL,
  season        TEXT    NOT NULL,
  season_year   INTEGER NOT NULL,
  number        INTEGER NOT NULL,
  player_name   TEXT    NOT NULL,
  player_url    TEXT,
  source_url    TEXT,
  UNIQUE (club, season_year, number, player_name)
);

CREATE INDEX idx_squad_numbers_club_number ON squad_numbers (club, number, season_year);

-- Which club-seasons we have actually looked at, and what we found.
--
-- This table is the round's conscience, and without it the round should not
-- ship. A ranked "most appearances" board that is missing a season just gets
-- somebody's order wrong. An ordered sequence that is missing a season DELETES
-- an answer: the room names a genuine Villa number 9, the board has never
-- heard of him, and he goes down red. Being able to say "we have an unbroken
-- run of seasons from here to here" is the only thing that makes the question
-- safe to ask, and a club-season we have never fetched is indistinguishable
-- from one where the shirt went unworn unless we write the fetch down.
--
-- players_found = 0 with no error means the season has no article, or none we
-- could read. Either way it is a hole, and a hole ends the run.
CREATE TABLE squad_number_checks (
  club          TEXT    NOT NULL,
  season_year   INTEGER NOT NULL,
  checked_at    TEXT    NOT NULL,
  players_found INTEGER NOT NULL,
  error         TEXT,
  PRIMARY KEY (club, season_year)
);
