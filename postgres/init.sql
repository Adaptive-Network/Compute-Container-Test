-- Runs once, on the first start of the postgres container.
create database keycloak;
create database app;   -- the web UI's database (web/schema.sql); the API has none
\connect app
\i /docker-entrypoint-initdb.d/schema.sql.inc
