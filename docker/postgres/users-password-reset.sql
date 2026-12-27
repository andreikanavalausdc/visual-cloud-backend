-- Version 0 matches existing Auth sessions until the first credential change.
ALTER TABLE app.users ADD COLUMN IF NOT EXISTS credential_version integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS app.password_resets (
  user_id uuid PRIMARY KEY REFERENCES app.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
REVOKE ALL ON app.password_resets FROM PUBLIC;

-- One increment per update, even if several credentials change together.
CREATE OR REPLACE FUNCTION app.invalidate_credentials() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  NEW.credential_version := OLD.credential_version + 1;
  DELETE FROM app.password_resets WHERE user_id = OLD.id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.invalidate_credentials() FROM PUBLIC;

CREATE OR REPLACE TRIGGER invalidate_credentials
  BEFORE UPDATE OF password_hash, email, is_active, email_verified_at ON app.users
  FOR EACH ROW WHEN (
    OLD.password_hash IS DISTINCT FROM NEW.password_hash
    OR OLD.email IS DISTINCT FROM NEW.email
    OR (OLD.is_active AND NOT NEW.is_active)
    OR (OLD.email_verified_at IS NOT NULL AND NEW.email_verified_at IS NULL)
  )
  EXECUTE FUNCTION app.invalidate_credentials();

-- Serialize issue, redemption and credential changes on the same user row.
CREATE OR REPLACE FUNCTION app.issue_password_reset(p_email text, p_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  account_id uuid;
  issued timestamptz;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  SELECT id INTO account_id FROM app.users
    WHERE email = p_email AND is_active AND email_verified_at IS NOT NULL
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  issued := clock_timestamp();
  INSERT INTO app.password_resets AS previous (user_id, email, token_hash, issued_at, expires_at)
    VALUES (account_id, p_email, p_hash, issued, issued + interval '30 minutes')
    ON CONFLICT (user_id) DO UPDATE
      SET email = excluded.email, token_hash = excluded.token_hash,
          issued_at = excluded.issued_at, expires_at = excluded.expires_at
      WHERE previous.issued_at <= excluded.issued_at - interval '60 seconds'
        AND previous.token_hash <> excluded.token_hash;
  RETURN FOUND;
EXCEPTION WHEN unique_violation THEN
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION app.issue_password_reset(text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.reset_password(p_hash text, p_password_hash text)
RETURNS TABLE (user_id uuid, credential_version integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  account_id uuid;
  current_email text;
BEGIN
  IF p_password_hash IS NULL OR p_password_hash !~ '^\$pbkdf2-sha256\$600000\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$'
    THEN RETURN; END IF;

  SELECT u.id, u.email INTO account_id, current_email
    FROM app.users u JOIN app.password_resets r ON r.user_id = u.id
    WHERE r.token_hash = p_hash AND r.email = u.email AND u.is_active
      AND u.email_verified_at IS NOT NULL AND u.password_hash <> p_password_hash
    FOR UPDATE OF u;
  IF NOT FOUND THEN RETURN; END IF;

  -- Recheck after acquiring the user lock. Another transaction may have rotated the link.
  DELETE FROM app.password_resets AS r
    WHERE r.user_id = account_id AND r.email = current_email AND r.token_hash = p_hash
      AND r.expires_at > clock_timestamp();
  IF NOT FOUND THEN RETURN; END IF;

  RETURN QUERY UPDATE app.users AS u SET password_hash = p_password_hash
    WHERE u.id = account_id
    RETURNING u.id, u.credential_version;
END $$;
REVOKE ALL ON FUNCTION app.reset_password(text, text) FROM PUBLIC;
