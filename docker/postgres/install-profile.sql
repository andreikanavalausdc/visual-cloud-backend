-- Run in one transaction as the owner of the Users database.
\getenv users_role USERS_DB_USERNAME
\ir users-profile.sql
GRANT EXECUTE ON FUNCTION app.update_profile(uuid, jsonb, integer) TO :"users_role";
