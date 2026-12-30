-- One competition, several spellings — the stored rows, as migration 0129 did.
--
-- "Football League Championship" and "Football League Two" are the names the
-- competitions' own Wikipedia articles carry, which is how a seasons page's
-- division cell spells them in its LINK. The scrape now reads that link to
-- tell England's Premier League from Ukraine's, so these two have to collapse
-- to the names the rounds ask for or the link would take a correct cell's
-- name away from it.
--
-- Both are plausible cell text as well, and a row under either is a player
-- missing from the competition entirely rather than a wrong answer, so the
-- rows already stored are repaired here too. Either update may well touch
-- nothing; that is fine and is the cheaper half of being sure.

UPDATE career_statistics SET league = 'EFL Championship' WHERE league = 'Football League Championship';
UPDATE career_statistics SET league = 'League Two' WHERE league = 'Football League Two';

UPDATE club_seasons SET league = 'EFL Championship' WHERE league = 'Football League Championship';
UPDATE club_seasons SET league = 'League Two' WHERE league = 'Football League Two';
