-- Notifications now go to the people in a game, and to people the host has
-- played with, which is read from seats. A seat taken before its phone had
-- registered was never told which phone it was, so without this the players
-- there have been so far would stop hearing about games until they next
-- joined one.
--
-- By name, which 0116 rightly refused to do for handing somebody a seat. This
-- only decides who is told about a game, only looks back, and only where
-- exactly one working phone goes by that name.
UPDATE game_participants
SET device_id = (
  SELECT d.id FROM push_devices d
  WHERE d.disabled_at IS NULL
    AND lower(trim(d.display_name)) = lower(trim(game_participants.display_name)))
WHERE device_id IS NULL AND user_id IS NULL
  AND (SELECT COUNT(*) FROM push_devices d
       WHERE d.disabled_at IS NULL
         AND lower(trim(d.display_name)) = lower(trim(game_participants.display_name))) = 1;
