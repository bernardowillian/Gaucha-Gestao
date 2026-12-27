-- Executado somente em PGDATA novo. Marca o banco persistente autorizado da C30.
-- Os ensaios descartáveis usam o mesmo marcador com instância própria.
\getenv c30_instance_id C30_INSTANCE_ID
create schema infra_control;
revoke all on schema infra_control from public, anon, authenticated;
create table infra_control.target (
  environment text not null check (environment = 'c30_persistent'),
  instance_id text not null check (instance_id ~ '^[a-f0-9]{32}$'),
  singleton boolean primary key default true check (singleton)
);
insert into infra_control.target(environment, instance_id) values ('c30_persistent', :'c30_instance_id');
create table infra_control.migrations (version text primary key, sha256 text not null);
revoke all on all tables in schema infra_control from public, anon, authenticated;
