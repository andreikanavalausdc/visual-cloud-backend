-- Run in one transaction as the owner of the Users database.
\getenv users_role USERS_DB_USERNAME
\ir users-email-verification.sql
\ir users-password-reset.sql
\ir install-profile.sql
REVOKE ALL ON app.email_verifications, app.password_resets FROM :"users_role";
GRANT EXECUTE ON FUNCTION app.issue_email_verification(text, text) TO :"users_role";
GRANT EXECUTE ON FUNCTION app.confirm_email(text) TO :"users_role";
GRANT EXECUTE ON FUNCTION app.issue_password_reset(text, text) TO :"users_role";
GRANT EXECUTE ON FUNCTION app.reset_password(text, text) TO :"users_role";
