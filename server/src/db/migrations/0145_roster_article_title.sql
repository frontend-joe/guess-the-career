-- The article title is a second name, and often the better one.
--
-- The roster imported Wikidata's label and ignored the title of the article
-- it links to. Those disagree for 18,844 of 221,529 people -- 8.5% -- and the
-- disagreement is usually a real alternate name somebody would shout: the
-- label says "James Lang" where the article says "Jimmy Lang". Occasionally
-- it is worse than that: Anthony Martial's item is labelled "Felipe Hernández
-- del Ángel", vandalism nobody has reverted, while its sitelink is correct.
--
-- So the roster holds both and a guess may match either.
ALTER TABLE football_roster ADD COLUMN title_norm TEXT NOT NULL DEFAULT '';
ALTER TABLE football_roster ADD COLUMN title_surname_norm TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_roster_title_norm ON football_roster(title_norm);
CREATE INDEX IF NOT EXISTS idx_roster_title_surname_norm ON football_roster(title_surname_norm);
