-- The man on the back of the shirt is Gabriel.
--
-- Wikipedia titles him Gabriel Magalhães, as an encyclopedia has to, and the
-- game took that title as the name. So a room shouting the only name anybody
-- has ever called him — the one printed on his shirt, the one the commentary
-- says — got a red chip, twice in one round, from two different players.
--
-- This is the Raúl case exactly: an article has to tell two Raúls apart and
-- nobody watching has to. Renamed here and PINNED, because `name` is the one
-- field a rescrape writes straight from the article title, and without the
-- pin this correction would last until the next bulk rescrape walks past him.
-- See migration 0127.
--
-- The surname is deliberately left alone. Magalhães is still his surname and
-- still scores; shortening it to match the display name is the Alisson
-- mistake — it would take "Becker" off the board to put "Alisson" on it.
--
-- Keyed on the name Wikipedia gave him, so this is a no-op on any database
-- where somebody has already renamed him by hand.
UPDATE footballers
   SET name = 'Gabriel', name_pinned = 1
 WHERE name = 'Gabriel Magalhães'
   AND wikipedia_url LIKE 'https://en.wikipedia.org/wiki/Gabriel_Magalh%';
