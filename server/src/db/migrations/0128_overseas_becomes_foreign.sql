-- "Overseas" becomes "foreign", in the words and in the key.
--
-- The slug is an internal name — nobody ever sees it — but it is stored on
-- every selected round and on every instance frozen from one, and it is how a
-- round finds its type. Rename the type without this and 245 selected rounds
-- answer to nothing: getType() returns undefined, so they cannot be dealt at
-- all, and titleFor() falls back to the string stored beside them.
UPDATE tenable_rounds       SET type = 'foreign-club' WHERE type = 'overseas-club';
UPDATE game_round_instances SET type = 'foreign-club' WHERE type = 'overseas-club';

-- Titles are re-derived from the type on the way out, so the wording follows
-- the rename on its own. This is the fallback copy — the string handed to
-- titleFor() for when the type cannot render one — and leaving it behind
-- would park the old word one failure away from the screen.
UPDATE tenable_rounds
   SET title = REPLACE(title, 'overseas players', 'foreign players')
 WHERE title LIKE '%overseas players%';

-- Deliberately NOT touching game_round_instances.title. A frozen instance is
-- what a room was actually asked, and the round_start event in its log carries
-- the same string — the board is folded from that event, so rewriting the row
-- and not the log would make a replayed round disagree with the row above it.
-- Past rounds said "overseas". They did.
