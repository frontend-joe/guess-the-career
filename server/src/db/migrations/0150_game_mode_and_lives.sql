-- How a room is played, chosen when it is created.
--
-- `mode` is 'collaborate' (anybody guesses at any time, as every room before
-- this did) or 'turns' (one player at a time, in seat order).
--
-- `lives` is how many wrong answers a round allows: NULL for unlimited, or 1
-- to 5. They belong to the room in 'collaborate' and to each player in
-- 'turns', and every round starts with a full set. What has been spent is not
-- stored. It is counted from game_guesses, because a guess that was wrong a
-- moment ago can be put right by a background lookup or by the host, and a
-- count gives the life back without anybody having to remember to.
ALTER TABLE game_rooms ADD COLUMN mode TEXT NOT NULL DEFAULT 'collaborate';
ALTER TABLE game_rooms ADD COLUMN lives INTEGER;

-- Whose turn it is. NULL in every 'collaborate' round.
ALTER TABLE game_round_instances ADD COLUMN turn_participant_id INTEGER;
