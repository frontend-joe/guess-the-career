-- One more word the `reason` column can say. See 0135 and 0144.
--
-- `league_unknown`: the player fits everything the round asked except that we
-- cannot say whether he played in its league, because the seasons his club
-- spent there are missing or unreadable in club_seasons. It used to be
-- `not_in_round`, which is the opposite claim.
--
-- The row stays `resolved` with the player attached, so the list of these is
-- the list of club histories worth filling in, and survives a restart.
SELECT 1;
