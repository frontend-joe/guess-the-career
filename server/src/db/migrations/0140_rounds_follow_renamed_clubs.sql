-- The rounds whose club changed its name under them.
--
-- A selected round stores the club as text, and the text is only the spelling
-- its career tables carried on the day it was picked — CLUB_BY_URL takes the
-- name with the most players behind it. Two of those tipped: "Birmingham" is
-- now "Birmingham City", "AFC Bournemouth" is now "Bournemouth". The hundred
-- rounds selected under the old names went on existing and stopped meaning
-- anything: they derive nobody, so freezing one fails, no round is lined up,
-- and the host is left with a Start button that will not light and nothing on
-- screen saying why. "Aston Villa and Birmingham players" was the one that
-- found it.
--
-- The general repair lives at POST /admin/rounds/repoint, which follows any
-- rename through clubs.wikipedia_url and checks the moved round still fills a
-- board. This migration is that pass for the two names we know about, applied
-- on deploy. Only club params move: a league or a nationality that no longer
-- fills a board is a pool that genuinely shrank, and prune is for that.
--
-- UNIQUE(type, params, metric) means a round whose new name is already
-- selected cannot simply be renamed into it, so those are switched off and
-- left with their old params. The round the game can play survives; the stale
-- twin stops being offered. Deleting it is not an option here — a round a
-- game has played is referenced ON DELETE RESTRICT, and one failed delete in
-- a migration takes the whole deploy with it.

-- ── club ────────────────────────────────────────────────────────────────────
UPDATE tenable_rounds SET enabled = 0
 WHERE category = 'football'
   AND json_extract(params, '$.club') IN ('Birmingham', 'AFC Bournemouth')
   AND EXISTS (
     SELECT 1 FROM tenable_rounds b
      WHERE b.type = tenable_rounds.type AND b.metric = tenable_rounds.metric
        AND b.id <> tenable_rounds.id
        AND b.params = json_set(tenable_rounds.params, '$.club',
              CASE json_extract(tenable_rounds.params, '$.club')
                WHEN 'Birmingham' THEN 'Birmingham City'
                ELSE 'Bournemouth' END));

UPDATE tenable_rounds
   SET params = json_set(params, '$.club',
         CASE json_extract(params, '$.club')
           WHEN 'Birmingham' THEN 'Birmingham City' ELSE 'Bournemouth' END),
       title = REPLACE(title, json_extract(params, '$.club'),
         CASE json_extract(params, '$.club')
           WHEN 'Birmingham' THEN 'Birmingham City' ELSE 'Bournemouth' END)
 WHERE category = 'football'
   AND json_extract(params, '$.club') IN ('Birmingham', 'AFC Bournemouth')
   AND NOT EXISTS (
     SELECT 1 FROM tenable_rounds b
      WHERE b.type = tenable_rounds.type AND b.metric = tenable_rounds.metric
        AND b.id <> tenable_rounds.id
        AND b.params = json_set(tenable_rounds.params, '$.club',
              CASE json_extract(tenable_rounds.params, '$.club')
                WHEN 'Birmingham' THEN 'Birmingham City'
                ELSE 'Bournemouth' END));

-- ── clubA ───────────────────────────────────────────────────────────────────
UPDATE tenable_rounds SET enabled = 0
 WHERE category = 'football'
   AND json_extract(params, '$.clubA') IN ('Birmingham', 'AFC Bournemouth')
   AND EXISTS (
     SELECT 1 FROM tenable_rounds b
      WHERE b.type = tenable_rounds.type AND b.metric = tenable_rounds.metric
        AND b.id <> tenable_rounds.id
        AND b.params = json_set(tenable_rounds.params, '$.clubA',
              CASE json_extract(tenable_rounds.params, '$.clubA')
                WHEN 'Birmingham' THEN 'Birmingham City'
                ELSE 'Bournemouth' END));

UPDATE tenable_rounds
   SET params = json_set(params, '$.clubA',
         CASE json_extract(params, '$.clubA')
           WHEN 'Birmingham' THEN 'Birmingham City' ELSE 'Bournemouth' END),
       title = REPLACE(title, json_extract(params, '$.clubA'),
         CASE json_extract(params, '$.clubA')
           WHEN 'Birmingham' THEN 'Birmingham City' ELSE 'Bournemouth' END)
 WHERE category = 'football'
   AND json_extract(params, '$.clubA') IN ('Birmingham', 'AFC Bournemouth')
   AND NOT EXISTS (
     SELECT 1 FROM tenable_rounds b
      WHERE b.type = tenable_rounds.type AND b.metric = tenable_rounds.metric
        AND b.id <> tenable_rounds.id
        AND b.params = json_set(tenable_rounds.params, '$.clubA',
              CASE json_extract(tenable_rounds.params, '$.clubA')
                WHEN 'Birmingham' THEN 'Birmingham City'
                ELSE 'Bournemouth' END));

-- ── clubB ───────────────────────────────────────────────────────────────────
UPDATE tenable_rounds SET enabled = 0
 WHERE category = 'football'
   AND json_extract(params, '$.clubB') IN ('Birmingham', 'AFC Bournemouth')
   AND EXISTS (
     SELECT 1 FROM tenable_rounds b
      WHERE b.type = tenable_rounds.type AND b.metric = tenable_rounds.metric
        AND b.id <> tenable_rounds.id
        AND b.params = json_set(tenable_rounds.params, '$.clubB',
              CASE json_extract(tenable_rounds.params, '$.clubB')
                WHEN 'Birmingham' THEN 'Birmingham City'
                ELSE 'Bournemouth' END));

UPDATE tenable_rounds
   SET params = json_set(params, '$.clubB',
         CASE json_extract(params, '$.clubB')
           WHEN 'Birmingham' THEN 'Birmingham City' ELSE 'Bournemouth' END),
       title = REPLACE(title, json_extract(params, '$.clubB'),
         CASE json_extract(params, '$.clubB')
           WHEN 'Birmingham' THEN 'Birmingham City' ELSE 'Bournemouth' END)
 WHERE category = 'football'
   AND json_extract(params, '$.clubB') IN ('Birmingham', 'AFC Bournemouth')
   AND NOT EXISTS (
     SELECT 1 FROM tenable_rounds b
      WHERE b.type = tenable_rounds.type AND b.metric = tenable_rounds.metric
        AND b.id <> tenable_rounds.id
        AND b.params = json_set(tenable_rounds.params, '$.clubB',
              CASE json_extract(tenable_rounds.params, '$.clubB')
                WHEN 'Birmingham' THEN 'Birmingham City'
                ELSE 'Bournemouth' END));
