-- Invite codes: each one belongs to a person who brings in registrations. The code and its source come from
-- the registrations; a super admin adds the person's name. Additive only.
CREATE TABLE IF NOT EXISTS invite_codes (
  code        TEXT PRIMARY KEY,
  source      TEXT,
  person_name TEXT,
  updated_by  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO invite_codes (code, source)
SELECT upper(split_part(btrim(invite_code), ' ', 1)), mode() WITHIN GROUP (ORDER BY lower(source))
FROM registrations WHERE btrim(COALESCE(invite_code, '')) <> ''
GROUP BY 1
ON CONFLICT (code) DO NOTHING;

-- As for the other registration tables: closed to Supabase's own web API, open to the app.
ALTER TABLE invite_codes ENABLE ROW LEVEL SECURITY;

-- down:
-- DROP TABLE IF EXISTS invite_codes;
