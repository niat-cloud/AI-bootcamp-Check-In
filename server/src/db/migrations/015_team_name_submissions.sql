-- College events can take submissions in two ways (events.checkin_enabled = false):
--   roster:    the college's list is imported with classrooms; a team lead adds teammates by phone number.
--   team_name: no list and no phone numbers. The admin adds halls, each with its own QR code; a team scans
--              it, enters a team name (unique in the event) and submits its project.
-- Check-in events ignore this setting. Additive only.
ALTER TABLE events ADD COLUMN IF NOT EXISTS submission_mode TEXT NOT NULL DEFAULT 'roster'
  CHECK (submission_mode IN ('roster', 'team_name'));
