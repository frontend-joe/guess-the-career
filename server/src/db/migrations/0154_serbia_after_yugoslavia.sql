-- Their caps are written on one line for two or three successive countries
-- ("Serbia and Montenegro/Serbia"), which the scraper could not read, so they
-- were given their country of birth. It reads the last one now; this is the
-- same answer for the three already stored.
UPDATE footballers SET nationality = 'Serbia', updated_at = datetime('now')
 WHERE nationality = 'Yugoslavia' AND name IN ('Nikola Žigić', 'Ivica Dragutinović');
UPDATE footballers SET nationality = 'Serbia and Montenegro', updated_at = datetime('now')
 WHERE nationality = 'Yugoslavia' AND name = 'Goran Bunjevčević';
