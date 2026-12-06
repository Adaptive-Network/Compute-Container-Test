-- Runs once, on the first start of the postgres container.
create database keycloak;
create database app;   -- the web UI's database; tables come from Drizzle migrations: npm run db:migrate --prefix web
