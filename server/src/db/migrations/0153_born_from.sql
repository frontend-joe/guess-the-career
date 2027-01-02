-- Only players born in or after this year, for a game with people too young
-- to know the rest. NULL is everybody.
ALTER TABLE game_rooms ADD COLUMN born_from INTEGER;

-- How many of a round's answers were born in each year, as {"1990": 4, ...},
-- so the picker can leave out the rounds a year cannot fill without deriving
-- five thousand boards to find out. Filled in by scripts/round-birth-years.ts;
-- NULL is not worked out yet.
ALTER TABLE tenable_rounds ADD COLUMN birth_years TEXT;
ALTER TABLE tenable_rounds ADD COLUMN birth_years_at TEXT;

-- A round that now asks something else has to be counted again.
CREATE TRIGGER IF NOT EXISTS tenable_rounds_recount
AFTER UPDATE OF type, params ON tenable_rounds
WHEN OLD.type IS NOT NEW.type OR OLD.params IS NOT NEW.params
BEGIN
  UPDATE tenable_rounds SET birth_years = NULL, birth_years_at = NULL WHERE id = NEW.id;
END;
