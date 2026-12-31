-- Total registrations: every sign-up from the registration page's Google Sheet, for every city, in one table.
-- Check-in events fill themselves from it by city, so nobody imports a list per event any more.
-- Additive only.

-- One row per booking: a person (phone) and the slot they chose. Booking another slot adds a row.
CREATE TABLE IF NOT EXISTS registrations (
  id            SERIAL PRIMARY KEY,
  phone         TEXT NOT NULL,
  name          TEXT NOT NULL,
  college       TEXT NOT NULL DEFAULT '',
  -- The city as typed on the form, and the city it stands for ('hyderabad'). NULL city = needs an admin.
  city_raw      TEXT NOT NULL DEFAULT '',
  city          TEXT,
  -- An admin chose the city by hand: a later sync must not change it back.
  city_by_admin BOOLEAN NOT NULL DEFAULT false,
  address       TEXT,
  standard      TEXT,
  stream        TEXT,
  slot_date     DATE,
  source        TEXT,
  medium        TEXT,
  campaign      TEXT,
  invite_code   TEXT,
  url           TEXT,
  bootcamp_id   TEXT,
  registered_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS registrations_booking_idx ON registrations (phone, (COALESCE(slot_date, DATE '1900-01-01')));
CREATE INDEX IF NOT EXISTS registrations_city_idx ON registrations (city, slot_date);

-- Other spellings an admin has matched to a city ("secunderabad" → hyderabad). Applied to every later sync.
CREATE TABLE IF NOT EXISTS city_aliases (
  alias      TEXT PRIMARY KEY,
  city       TEXT NOT NULL,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- When the sheet (or the registration platform) last reached us, and what it sent. One row per channel.
CREATE TABLE IF NOT EXISTS registration_sync_state (
  channel      TEXT PRIMARY KEY,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_rows_at TIMESTAMPTZ,
  last_result  JSONB
);

-- People an admin took out of an event: the automatic list must not add them again.
CREATE TABLE IF NOT EXISTS event_removals (
  event_id       INTEGER NOT NULL REFERENCES events (id) ON DELETE CASCADE,
  participant_id INTEGER NOT NULL REFERENCES participants (id) ON DELETE CASCADE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (event_id, participant_id)
);

-- Off for events that already exist, so a deploy never changes a list someone prepared. New check-in events turn it on.
ALTER TABLE events ADD COLUMN IF NOT EXISTS auto_registrations BOOLEAN NOT NULL DEFAULT false;

-- from_registrations: added automatically from the city's registrations (not by an import or at the venue).
-- booked_slot: the date they booked, which may be another date than this event's.
ALTER TABLE event_participants ADD COLUMN IF NOT EXISTS from_registrations BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE event_participants ADD COLUMN IF NOT EXISTS booked_slot DATE;

-- Supabase also serves tables over its own web API. Row level security with no policy closes that door for
-- these tables; the app connects as their owner and is not affected.
ALTER TABLE registrations ENABLE ROW LEVEL SECURITY;
ALTER TABLE city_aliases ENABLE ROW LEVEL SECURITY;
ALTER TABLE registration_sync_state ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_removals ENABLE ROW LEVEL SECURITY;

-- down:
-- DROP TABLE IF EXISTS event_removals, registration_sync_state, city_aliases, registrations;
-- ALTER TABLE events DROP COLUMN IF EXISTS auto_registrations;
-- ALTER TABLE event_participants DROP COLUMN IF EXISTS from_registrations, DROP COLUMN IF EXISTS booked_slot;
