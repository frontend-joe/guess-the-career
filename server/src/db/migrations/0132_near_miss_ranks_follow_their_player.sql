-- A guess records WHICH ANSWER it was by the rank that answer was in, and a
-- mid-round correction re-ranked every answer without moving the guesses
-- with them. So every near miss made before a correction ended up describing
-- whoever moved into its slot, and the history screen — which reads those
-- ranks back to say who nearly had what — credited them to the wrong names.
--
-- The guesses themselves still say what was said, so the rank can be put
-- back: a near miss names exactly one answer of its round. Only where that
-- is unambiguous; a name that matches two answers of the same round is left
-- alone rather than guessed at.
UPDATE game_guesses
   SET matched_rank = (
         SELECT a.rank FROM game_round_answers a
          WHERE a.instance_id = game_guesses.instance_id
            AND (a.name_norm = game_guesses.raw_norm OR a.surname_norm = game_guesses.raw_norm)
       )
 WHERE verdict = 'near'
   AND matched_rank IS NOT NULL
   AND (
         SELECT COUNT(*) FROM game_round_answers a
          WHERE a.instance_id = game_guesses.instance_id
            AND (a.name_norm = game_guesses.raw_norm OR a.surname_norm = game_guesses.raw_norm)
       ) = 1;
