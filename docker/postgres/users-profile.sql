-- Existing accounts retain their original identity and have no custom profile until edited.
ALTER TABLE app.users
  ADD COLUMN IF NOT EXISTS display_name text
    CONSTRAINT users_display_name_check CHECK (
      display_name = btrim(display_name)
      AND display_name !~ U&'[\0001-\001F\007F-\009F\2028\2029]'
      -- Supplementary characters occupy two UTF-16 code units in the browser.
      AND length(display_name) + length(regexp_replace(display_name, U&'[^\+010000-\+10FFFF]', '', 'g')) BETWEEN 1 AND 40
    ),
  ADD COLUMN IF NOT EXISTS avatar_color text
    CONSTRAINT users_avatar_color_check CHECK (avatar_color IN ('violet', 'mint', 'blue', 'amber', 'rose', 'gray'));

-- Remove the previous entry point so every write must check the session version.
DROP FUNCTION IF EXISTS app.update_profile(uuid, jsonb);

-- A missing key preserves the stored value. A JSON null explicitly removes it.
CREATE OR REPLACE FUNCTION app.update_profile(p_id uuid, changes jsonb, p_credential_version integer)
RETURNS TABLE (id uuid, email text, username text, display_name text, avatar_color text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  UPDATE app.users AS u
     SET display_name = CASE WHEN changes ? 'display_name' THEN changes ->> 'display_name' ELSE u.display_name END,
         avatar_color = CASE WHEN changes ? 'avatar_color' THEN changes ->> 'avatar_color' ELSE u.avatar_color END
   WHERE u.id = p_id AND u.is_active AND u.email_verified_at IS NOT NULL
     AND u.credential_version = p_credential_version
     AND jsonb_typeof(changes) = 'object'
     AND changes <> '{}'::jsonb AND changes - 'display_name' - 'avatar_color' = '{}'::jsonb
     AND (NOT changes ? 'display_name' OR jsonb_typeof(changes -> 'display_name') IN ('string', 'null'))
     AND (NOT changes ? 'avatar_color' OR jsonb_typeof(changes -> 'avatar_color') IN ('string', 'null'))
  RETURNING u.id, u.email, u.username, u.display_name, u.avatar_color;
$$;

REVOKE ALL ON FUNCTION app.update_profile(uuid, jsonb, integer) FROM PUBLIC;
