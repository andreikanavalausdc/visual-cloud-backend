CREATE SCHEMA app;
CREATE TABLE app.users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email=lower(email) AND email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  username text NOT NULL UNIQUE CHECK (username=lower(username) AND username=btrim(username) AND length(username) BETWEEN 1 AND 100),
  password_hash text NOT NULL CHECK (password_hash ~ '^\$pbkdf2-sha256\$600000\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$'),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (updated_at>=created_at)
);

CREATE FUNCTION app.guard_user() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog,app AS $$
BEGIN
  IF NEW.id<>OLD.id OR NEW.created_at<>OLD.created_at THEN
    RAISE EXCEPTION 'User identity is immutable' USING ERRCODE='23514';
  END IF;
  NEW.updated_at:=clock_timestamp();
  RETURN NEW;
END $$;

CREATE TRIGGER user_update BEFORE UPDATE ON app.users FOR EACH ROW EXECUTE FUNCTION app.guard_user();
