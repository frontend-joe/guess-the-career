-- League titles, counted the same way the cups are.
--
-- The honours scrape kept only knockout trophies, so a round could ask who has
-- a European Cup but not who has a championship medal. These are the four
-- leagues the game cares about; each name is written the same way on every
-- article that holds one, so one column each is enough.
ALTER TABLE footballers ADD COLUMN honors_premier_league INTEGER NOT NULL DEFAULT 0;
ALTER TABLE footballers ADD COLUMN honors_bundesliga     INTEGER NOT NULL DEFAULT 0;
ALTER TABLE footballers ADD COLUMN honors_la_liga        INTEGER NOT NULL DEFAULT 0;
ALTER TABLE footballers ADD COLUMN honors_serie_a        INTEGER NOT NULL DEFAULT 0;
