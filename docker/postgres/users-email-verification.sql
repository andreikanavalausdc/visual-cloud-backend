-- Existing accounts also need to prove ownership of their address.
ALTER TABLE app.users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;

CREATE TABLE IF NOT EXISTS app.email_verifications (
  user_id uuid PRIMARY KEY REFERENCES app.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL
);
REVOKE ALL ON app.email_verifications FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.reset_email_verification() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  NEW.email_verified_at := NULL;
  DELETE FROM app.email_verifications WHERE user_id = OLD.id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION app.reset_email_verification() FROM PUBLIC;

CREATE OR REPLACE TRIGGER reset_email_verification
  BEFORE UPDATE OF email ON app.users
  FOR EACH ROW WHEN (OLD.email IS DISTINCT FROM NEW.email)
  EXECUTE FUNCTION app.reset_email_verification();

-- Issue, confirmation and address changes all lock the user before changing the token.
CREATE OR REPLACE FUNCTION app.issue_email_verification(p_email text, p_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  account_id uuid;
  issued timestamptz;
BEGIN
  IF p_hash IS NULL OR p_hash !~ '^[0-9a-f]{64}$' THEN RETURN false; END IF;
  SELECT id INTO account_id FROM app.users
    WHERE email = p_email AND is_active AND email_verified_at IS NULL
    FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;

  issued := clock_timestamp();
  INSERT INTO app.email_verifications AS previous (user_id, email, token_hash, issued_at, expires_at)
    VALUES (account_id, p_email, p_hash, issued, issued + interval '24 hours')
    ON CONFLICT (user_id) DO UPDATE
      SET email = excluded.email, token_hash = excluded.token_hash,
          issued_at = excluded.issued_at, expires_at = excluded.expires_at
      WHERE previous.issued_at <= excluded.issued_at - interval '60 seconds'
        AND previous.token_hash <> excluded.token_hash;
  RETURN FOUND;
EXCEPTION WHEN unique_violation THEN
  RETURN false;
END $$;
REVOKE ALL ON FUNCTION app.issue_email_verification(text, text) FROM PUBLIC;

CREATE OR REPLACE FUNCTION app.confirm_email(p_hash text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  account_id uuid;
  current_email text;
BEGIN
  SELECT u.id, u.email INTO account_id, current_email
    FROM app.users u JOIN app.email_verifications v ON v.user_id = u.id
    WHERE v.token_hash = p_hash AND v.email = u.email AND u.is_active AND u.email_verified_at IS NULL
    FOR UPDATE OF u;
  IF NOT FOUND THEN RETURN false; END IF;

  -- A resend may have replaced the token while we waited for the user lock.
  DELETE FROM app.email_verifications
    WHERE user_id = account_id AND email = current_email AND token_hash = p_hash
      AND expires_at > clock_timestamp();
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE app.users SET email_verified_at = clock_timestamp() WHERE id = account_id;
  RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION app.confirm_email(text) FROM PUBLIC;
