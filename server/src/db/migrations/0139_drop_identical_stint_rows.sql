-- The same row, twice.
--
-- The youth backfill inserts the youth rows it scrapes and nothing else, on
-- the understanding that its targets are players who have none — so it never
-- had to delete first. Run with ?all=true that understanding is gone: every
-- player with an article is a target, and the ones who already had a youth
-- career got a second copy of it. Marco Branca's card showed Grosseto twice
-- and Cagliari twice; Totti had three doubled rows.
--
-- This is deliberately the STRICTEST comparison in the codebase, and not the
-- club_key() sweep of 0117 and 0118. Those collapse two rows that describe
-- one spell in different words. What is wrong here is narrower and the loose
-- key would do real damage to it: a survey of all 98,205 rows found 102
-- colliding groups under the 0118 rule, and 43 of them are a player with two
-- separate loans at one club inside a single calendar year — Barry Hayles at
-- Cheltenham in 2008, seven games then five — which are two spells with two
-- tallies and must both survive. Only a row identical in every field is a
-- copy. There are 59 such pairs, and the earliest id of each is kept, because
-- its sort_order is the one the career was scraped in.
--
-- The backfill no longer leaves these behind (it clears a player's youth rows
-- before writing the new ones), so this is a one-off sweep.

DELETE FROM career_stints
 WHERE id IN (
   SELECT d.id FROM career_stints d
     JOIN career_stints k
       ON k.footballer_id = d.footballer_id
      AND k.stint_type = d.stint_type
      AND k.years = d.years
      AND k.club = d.club
      AND k.apps IS d.apps
      AND k.goals IS d.goals
      AND k.club_wikipedia_url IS d.club_wikipedia_url
      AND k.id < d.id);
