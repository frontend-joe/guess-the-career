-- One row per way a person can prove they are themselves.
--
-- users.google_id came first, in migration 0048, "reserved for a future Sign
-- in with Google". It was never used, and a column per provider is the shape
-- that stops working at the second one: Apple arrives, so does apple_id, and
-- every query that asks "who is this" grows another branch. Three providers in
-- and the answer to "has this person signed in before" is a disjunction nobody
-- can index.
--
-- A row per identity instead. A user may hold several — the same person with a
-- Google account, an Apple account and a password is one user with one display
-- name, one history and one seat, which is the entire point of having a user
-- table rather than three.
--
-- `subject` is the provider's own stable id for this person: Google's `sub`,
-- Apple's `sub`. NOT the email. Apple's private relay means an email can
-- change under us and Google's can be reassigned inside a Workspace domain,
-- while the subject is promised to be stable forever and unique within the
-- provider. It is also scoped per provider, so the UNIQUE is on the pair:
-- Google's subject 12345 and Apple's subject 12345 are different people.
--
-- `email` is what the provider said at the moment the identity was linked. It
-- is kept for support ("which account is this?") and deliberately NOT used to
-- find anybody: that lookup happens once, at link time, against users.email,
-- and is recorded here as the reason this row exists.
CREATE TABLE user_identities (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (provider, subject)
);

-- Every "which identities does this person have" query, which is the account
-- screen and the unlink that protects somebody from removing their last way in.
CREATE INDEX user_identities_user ON user_identities (user_id);

-- Anything 0048 managed to store, moved rather than stranded. Expected to move
-- nothing, because nothing ever wrote this column — written anyway, because a
-- migration that is correct only on the database it was tested against is a
-- migration that fails on the one that matters.
INSERT INTO user_identities (user_id, provider, subject, email)
SELECT id, 'google', google_id, email FROM users WHERE google_id IS NOT NULL;

-- users.google_id stays where it is, dead. Dropping it means rebuilding the
-- table, because its UNIQUE carries an index and SQLite will not drop an
-- indexed column — a rebuild of the one table every foreign key in the schema
-- points at, to reclaim a column holding nothing. The comment is the cheaper
-- fix: it is superseded by this table, it is not read, and nothing should
-- write it.
