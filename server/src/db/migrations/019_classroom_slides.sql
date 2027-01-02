-- WhatsApp links, and each room's own copy of the Google Slides deck, filled in by the platform. Additive only.

-- The event's WhatsApp community, and the two links an admin gives for each room's slides.
ALTER TABLE events ADD COLUMN IF NOT EXISTS whatsapp_url TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS whatsapp_url TEXT;
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS feedback_url TEXT;
-- The Active Champ award goes to one student, not to a project, so it is kept with the room.
ALTER TABLE rooms ADD COLUMN IF NOT EXISTS active_champ TEXT;

-- The room's slides. A row appears when an admin presses "Generate slides"; deck_id is NULL until the copy exists.
CREATE TABLE IF NOT EXISTS room_decks (
  room_id       INTEGER PRIMARY KEY REFERENCES rooms (id) ON DELETE CASCADE,
  -- Goes up each time an admin asks for a new copy, so an answer about the old copy is ignored.
  copy_no       INTEGER NOT NULL DEFAULT 1,
  deck_id       TEXT,
  -- A fingerprint of what the slides show now. Different from what they should show = an update is due.
  version       TEXT,
  tried_version TEXT,
  tried_at      TIMESTAMPTZ,
  problem       TEXT,
  updated_at    TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS room_decks_deck_idx ON room_decks (deck_id) WHERE deck_id IS NOT NULL;

-- The one master deck. Only a hash of its key is kept.
CREATE TABLE IF NOT EXISTS slides_connection (
  id           INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  key_hash     TEXT,
  master_id    TEXT,
  master_name  TEXT,
  -- The address the deck's script uses for the platform: QR codes on the slides start with it.
  site         TEXT,
  last_seen_at TIMESTAMPTZ
);

-- As for the other newer tables: closed to Supabase's own web API, open to the app.
ALTER TABLE room_decks ENABLE ROW LEVEL SECURITY;
ALTER TABLE slides_connection ENABLE ROW LEVEL SECURITY;

-- down:
-- DROP TABLE IF EXISTS slides_connection;
-- DROP TABLE IF EXISTS room_decks;
-- ALTER TABLE rooms DROP COLUMN IF EXISTS active_champ, DROP COLUMN IF EXISTS feedback_url, DROP COLUMN IF EXISTS whatsapp_url;
-- ALTER TABLE events DROP COLUMN IF EXISTS whatsapp_url;
