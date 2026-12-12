-- College events: every student comes from one college and already sits in their own classroom, so there is
-- no check-in. The admin imports the college's list with each student's classroom (event_participants.room_id),
-- and a team exists only once its lead submits the project with the teammates they add.
-- checkin_enabled = true is the normal event (check-in, seats and tables). Additive only.
ALTER TABLE events ADD COLUMN IF NOT EXISTS checkin_enabled BOOLEAN NOT NULL DEFAULT true;

-- Classmates are listed by room on the project page.
CREATE INDEX IF NOT EXISTS event_participants_room_idx ON event_participants (room_id) WHERE room_id IS NOT NULL;
