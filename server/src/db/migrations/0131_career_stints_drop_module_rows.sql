-- A career section in a Wikipedia infobox ran until the next section header,
-- and a sub-infobox — a "Criminal information" module, say — ends one with a
-- subheader instead. Its rows are a label and a data cell, the same shape as
-- a career row, so they were stored as spells: Richard Rufus's card gave him
-- Status / Convicted and Penalty / seven and a half years imprisonment among
-- his England caps. The scraper now stops at a module; this clears what it
-- already wrote.
--
-- A career row always carries a year, even when only one end of the spell is
-- known ("–2005") or the last digit is lost ("2006–200x"). A row whose years
-- are words and no digits at all is not a spell.
DELETE FROM career_stints
WHERE years GLOB '*[A-Za-z]*'
  AND years NOT GLOB '*[0-9]*';
