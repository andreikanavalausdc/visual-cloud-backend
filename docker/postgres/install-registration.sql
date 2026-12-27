-- psql entry point for both new and existing Users databases. Run in one transaction.
\getenv users_role USERS_DB_USERNAME
\ir users-open-registration.sql
GRANT EXECUTE ON FUNCTION app.register_account(text, text, text) TO :"users_role";
