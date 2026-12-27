CREATE OR REPLACE FUNCTION app.register_account(p_email text, p_username text, p_password_hash text)
RETURNS TABLE (id uuid, email text, username text)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  INSERT INTO app.users AS account (email, username, password_hash)
  VALUES (p_email, p_username, p_password_hash)
  ON CONFLICT DO NOTHING
  RETURNING account.id, account.email, account.username;
$$;

REVOKE ALL ON FUNCTION app.register_account(text, text, text) FROM PUBLIC;
