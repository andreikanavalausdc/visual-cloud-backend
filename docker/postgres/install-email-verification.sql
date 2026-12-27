-- Run in one transaction as the owner of the Users database.
\getenv users_role USERS_DB_USERNAME
\ir users-email-verification.sql
-- Refresh the profile function to enforce verification on writes as well as reads.
\ir install-profile.sql
REVOKE ALL ON app.email_verifications FROM :"users_role";
GRANT EXECUTE ON FUNCTION app.issue_email_verification(text, text) TO :"users_role";
GRANT EXECUTE ON FUNCTION app.confirm_email(text) TO :"users_role";
