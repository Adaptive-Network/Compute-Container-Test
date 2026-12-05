-- Runs once, on the first start of the postgres container.
create database keycloak;
create database app;
\connect app
\i /docker-entrypoint-initdb.d/schema.sql.inc
