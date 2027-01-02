-- Which kinds of notification a phone has turned off, as a JSON array of the
-- group keys in services/push.ts. Off rather than on, so a kind invented later
-- arrives on for everybody instead of silently off. `muted` stays as the
-- switch for all of them at once.
ALTER TABLE push_devices ADD COLUMN off_groups TEXT NOT NULL DEFAULT '[]';
