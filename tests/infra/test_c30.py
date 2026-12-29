"""Guardas da composição persistente, sem Docker, rede ou segredos reais."""
import contextlib
import hashlib
import io
import json
import os
import re
import signal
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "infra/c30"))
import c30  # noqa: E402
import migration_guard  # noqa: E402
import update  # noqa: E402


class Guards(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name)

    def configured(self):
        config = self.path / "config"
        c30.init(config, "https://c30.example.test", self.path / "data", mount="")
        return config, c30.settings(config)

    def test_origin_is_exact_https(self):
        for value in ("http://a.test", "https://*.a.test", "https://a.test/", "https://a.test/x", "*", ""):
            with self.assertRaises(SystemExit):
                c30.parse_origin(value)

    def test_configuration_is_bound_to_the_machine_and_never_overwritten(self):
        config, values = self.configured()
        self.assertEqual(values["C30_PROJECT"], "gaucha-c30")
        self.assertIn("127.0.0.1", (ROOT / "infra/c30/compose.yaml").read_text())
        self.assertNotIn("172.30.248.", (config / "pg_hba.conf").read_text().replace(values["C30_SAT_PREFIX"], "x"))
        with self.assertRaises(SystemExit):
            c30.init(config, "https://c30.example.test", self.path / "other", mount="")
        other = self.path / "machine-id"
        other.write_text("f" * 32)
        with patch.object(c30, "MACHINE_ID", other), self.assertRaisesRegex(SystemExit, "outra máquina"):
            c30.settings(config)

    def test_environment_project_and_private_mode_are_required(self):
        config, values = self.configured()
        for key, value in (("C30_ENVIRONMENT", "local_dev"), ("C30_PROJECT", "gaucha-gestao-local"),
                           ("C30_PROJECT", "erp-contratos-temp")):
            c30.write_env(config, {**values, key: value})
            with self.assertRaises(SystemExit):
                c30.settings(config)
        c30.write_env(config, values)
        (config / "c30.env").chmod(0o644)
        with self.assertRaisesRegex(SystemExit, "privado"):
            c30.settings(config)

    def test_unmounted_disk_or_missing_data_is_refused(self):
        _, values = self.configured()
        c30.check_mount(values)
        with self.assertRaisesRegex(SystemExit, "montado"):
            c30.check_mount({**values, "C30_MOUNT": str(self.path)})
        (self.path / "data/storage").rmdir()
        with self.assertRaisesRegex(SystemExit, "ausente"):
            c30.check_mount(values)

    def test_network_overlap_is_detected(self):
        self.assertEqual(c30.overlapping("172.30.248", ["172.30.0.0/16", "10.0.0.0/8", "fd00::/64"]),
                         ["172.30.0.0/16"])

    def test_ledger_must_be_a_prefix_with_the_same_bytes(self):
        files = []
        for name in ("1_a.sql", "2_b.sql"):
            (self.path / name).write_text(name)
            files.append(self.path / name)
        hashes = {"1_a.sql": hashlib.sha256(b"1_a.sql").hexdigest()}
        self.assertEqual(c30.pending_migrations(files, ["1"], hashes), files[1:])
        for ledger, recorded in ((["2"], hashes), (["1"], {}), (["1"], {"1_a.sql": "0" * 64}),
                                 (["1", "2", "3"], hashes)):
            with self.assertRaises(SystemExit):
                c30.pending_migrations(files, ledger, recorded)

    def test_pending_backup_journal_blocks_restart(self):
        _, values = self.configured()
        (self.path / "thaw.json").write_text("{}")
        with patch.object(c30, "STATE", self.path), patch.object(c30, "up") as up:
            c30.reconcile(values)
        up.assert_not_called()

    def test_tools_start_in_isolated_mode_as_systemd_runs_them(self):
        for name in ("c30.py", "update.py"):
            result = subprocess.run([sys.executable, "-I", "-B", str(ROOT / "infra/c30" / name), "--help"],
                                    capture_output=True, text=True, timeout=30)
            self.assertEqual(result.returncode, 0, name + ": " + result.stderr[-300:])

    def test_same_service_images_as_the_validated_composition(self):
        def images(path):
            return set(re.findall(r"image: (public\.ecr\.aws/\S+@sha256:[a-f0-9]{64})", path.read_text()))

        persistent = images(ROOT / "infra/c30/compose.yaml")
        self.assertEqual(len(persistent), 3)
        self.assertLessEqual(persistent, images(ROOT / "infra/local/compose.yaml"))

    def test_pending_update_blocks_restart(self):
        _, values = self.configured()
        (self.path / c30.UPDATE_JOURNAL).write_text("{}")
        with patch.object(c30, "STATE", self.path), patch.object(c30, "up") as up:
            with self.assertRaisesRegex(SystemExit, "atualização pendente"):
                c30.reconcile(values)
        up.assert_not_called()


class Updates(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.path = Path(temporary.name)

    def classes(self, *sources):
        files = []
        for index, source in enumerate(sources):
            files.append(self.path / f"{index}_m.sql")
            files[-1].write_text(source)
        return [kind for kind, _ in migration_guard.classify(files).values()]

    def test_only_recognized_statements_are_additive(self):
        additive = """begin; -- drop table x;
          create table core.novo (id uuid primary key, nota text default 'delete from x; drop');
          alter table core.novo enable row level security;
          create policy leitura on core.novo for select to authenticated using (true);
          create unique index on core.novo (nota);
          alter table core.profiles add column apelido text, add column ativo boolean not null default true;
          create schema extra;
          create function extra.f() returns void language sql as $body$ delete from core.profiles $body$;
          revoke all on function extra.f() from public, anon;
          grant execute on function extra.f() to authenticated;
          create policy "Leitura do novo" on core.novo for select to authenticated using (true);
          grant select (id, nota) on table core.novo to authenticated;
          insert into core.permissions(key) values ('x') on conflict do nothing;
          commit;"""
        self.assertEqual(self.classes(additive), ["aditiva"])
        for source in ("create or replace function public.f() returns int language sql as 'select 1';",
                       "alter table core.profiles add constraint c check (true);",
                       "create unique index on core.profiles (name);",
                       "revoke select on core.profiles from authenticated;"):
            self.assertEqual(self.classes(source), ["adiante"], source)

    def test_reviewable_business_changes_need_a_decision_but_are_not_blocked(self):
        for source in ("update core.profiles set active = false;", "do $$ begin null; end $$;",
                       "select public.qualquer();", "alter table core.profiles add column x text not null;",
                       "insert into core.permissions(key) values ('x') on conflict (key) do update set key='y';",
                       "create or replace function public.f() returns void language plpgsql as "
                       "$$ begin delete from core.profiles; end $$;",
                       "drop policy leitura on core.profiles; create policy leitura on core.profiles using (true);",
                       "drop function public.f(); create function public.f() returns int language sql as 'select 2';",
                       "alter table core.profiles drop constraint c, alter column name drop not null;",
                       "alter table core.profiles drop constraint f, add constraint f foreign key (unit_id) "
                       "references core.units on delete cascade;",
                       "do $$ begin revoke truncate, delete on core.profiles from authenticated; end $$;"):
            self.assertEqual(self.classes(source), ["adiante"], source)

    def test_recognized_data_loss_is_destructive(self):
        for source in ("drop table core.profiles;", "delete from core.profiles;", "truncate core.profiles;",
                       "alter table core.profiles drop column name;", "alter table core.profiles drop name;",
                       "alter table core.profiles add column x text, drop column name;",
                       "alter table core.profiles alter column name type int;",
                       "drop function public.f() cascade;", "/* comentário */ DROP SCHEMA core CASCADE",
                       "do $$ begin delete from core.profiles; end $$;",
                       "do $$ begin execute 'drop table core.profiles'; end $$;",
                       # A1: `if not exists` não transforma tabela existente em objeto novo.
                       "create table if not exists core.profiles(id int); alter table core.profiles drop column name;",
                       "create function core.profiles() returns int language sql as 'select 1'; "
                       "alter table core.profiles drop column name;",
                       # A2: exclusão em CTE e texto escondido por `$`, por E'...' ou por comentário aninhado.
                       "create table t as with d as (delete from core.profiles returning *) select * from d;",
                       "insert into core.p(key) with d as (delete from core.profiles returning id) select id from d;",
                       "create table a$x$ (id int); drop table core.profiles; create table b$x$ (i int);",
                       "comment on table t is E'\\''; drop table core.profiles; --';"):
            self.assertEqual(self.classes(source), ["destrutiva"], source)

    def test_unreadable_files_stay_blocked(self):
        for source in ("/* /* */ ' */ drop table core.profiles; --';", "set standard_conforming_strings = off;",
                       "create table t as select 'x' \\gexec", "\\i outro.sql", "select 'aberto;",
                       'drop table "aberta;', "do $$ begin null; end;", "do $corpo$ begin null; end $outro$;",
                       "create table t (i int); /* aberto", "select 1;\0drop table core.profiles;",
                       "drop table core.profiles; \\! true"):
            self.assertEqual(self.classes(source), ["bloqueada"], repr(source))
        path = self.path / "1_binario.sql"
        path.write_bytes(b"begin;\n\xff\xfe;\ncommit;\n")
        self.assertEqual(migration_guard.classify([path])[path.name][0], "bloqueada")
        kinds = migration_guard.classify(sorted((ROOT / "supabase/migrations").glob("*.sql")))
        self.assertNotIn("bloqueada", {kind for kind, _ in kinds.values()})

    def test_destructive_review_lists_every_affected_command_in_full(self):
        column = "coluna_com_um_nome_bem_longo_para_passar_de_sessenta_caracteres"
        path = self.path / "1_m.sql"
        path.write_text(f"begin; alter table core.profiles drop column {column}; drop table core.a; "
                        "drop table core.b; do $$ begin execute 'drop table core.c'; end $$; commit;")
        kind, reasons = migration_guard.classify([path])[path.name]
        self.assertEqual((kind, len(reasons)), ("destrutiva", 4))
        self.assertIn(column, reasons[0])
        self.assertIn("drop table core.c", reasons[3])

    def test_undetermined_compatibility_is_forward(self):
        new = "create table core.novo (id int);"
        for source in (
                # B2: sobrecarga, alteração e revogação por assinatura.
                "create function public.f(a int, b int default 0) returns int language sql as 'select 1';",
                "create function core.f(int, int) returns void language sql as ''; "
                "revoke all on function core.f(int) from authenticated;",
                "create function core.f(int) returns void language sql as ''; alter function core.f() rename to g;",
                "create procedure core.p() language sql as '';",
                "create schema if not exists core; create function core.f() returns int language sql as 'select 1';",
                # CTAS com espaços e parênteses.
                "create table t (a) as ( select public.f() );",
                "create table t (a) as\n(\n  (select 1));",
                # Vários objetos.
                new + "revoke select on core.novo, core.profiles from authenticated;",
                new + "grant select on table core.novo, core.profiles to authenticated;",
                new + "revoke select on all tables in schema core from authenticated;",
                # Tabela da política ou do gatilho ambígua.
                new + 'create policy "x on core.novo" on core.profiles for select using (true);',
                new + 'create trigger "t on core.novo" after insert on core.profiles execute function core.g();',
                new + 'alter table "core.novo" add column x int not null;',
                'create table "Perfis" (id int); alter table perfis add column x int not null;',
                # Partição e herança.
                new + "alter table core.novo attach partition core.profiles for values in (1);",
                "create table core.p (id int) partition by list (id); "
                "alter table core.p attach partition core.profiles default;",
                "create table core.filha (x int) inherits (core.profiles);",
                "create table core.filha partition of core.profiles for values in (1);",
                new + "alter table core.novo inherit core.profiles;",
                "set local search_path = core;"):
            self.assertEqual(self.classes(source)[0], "adiante", source)

    def test_only_one_transaction_is_accepted(self):
        for source in ("begin;\ncreate table a(i int);\ncommit;", "-- x\nbegin; select 'commit; begin'; commit;",
                       "do $$ begin null; end $$;",
                       "begin; create function f() returns void language plpgsql as $$ begin null; end $$; commit;"):
            self.assertTrue(migration_guard.single_transaction(source), source)
        for source in ("begin;\ncreate table a(i int); commit; begin; create table b(i int);\ncommit;",
                       "begin;\ncreate table a(i int); end; select 1;\ncommit;",
                       "begin; savepoint s; select 1; commit;", "begin; select 1; rollback; commit;",
                       "begin; select 1; /* commit */ start transaction; commit;",
                       "create table a(i int);", "do $$ begin null; end $$; select 1;"):
            self.assertFalse(migration_guard.single_transaction(source), source)

    def test_split_transaction_is_refused_before_anything_runs(self):
        path = self.path / "1_m.sql"
        path.write_text("begin;\ncreate table a(i int); commit; begin; select 1/0;\ncommit;\n")
        executed = []
        with patch.object(c30, "check_marker"), patch.object(c30, "migration_files", return_value=[path]), \
                patch.object(c30, "sql", lambda values, query, **options: executed.append(query) or ""), \
                self.assertRaisesRegex(SystemExit, "transação única"):
            c30.migrate({})
        self.assertFalse(any("create table a(i int)" in query for query in executed))
        self.assertFalse(any("insert into" in query for query in executed))

    def test_code_execution_and_privileges_are_never_additive(self):
        for source in ("create table t as select public.boom();",
                       "create materialized view v as select public.boom();",
                       "insert into t select satisfaction_control.disable_consumer('x', 1);",
                       "insert into core.permissions(key) values (public.boom());",
                       "alter table core.profiles add column x int default public.boom();",
                       "create index on core.profiles ((public.boom(id)));",
                       "create table if not exists core.profiles(id int); "
                       "alter table core.profiles disable row level security;",
                       "grant all on all tables in schema core to anon;", "grant service_role to anon;",
                       "create role evil superuser login password 'x';",
                       "create table core.novo(id int); grant select on core.novo to anon;"):
            self.assertEqual(self.classes(source), ["adiante"], source)

    def test_every_image_input_is_mapped_to_its_service(self):
        for dockerfile, context, image in (
                ("apps/core-identity/Dockerfile", "apps/core-identity", "identity"),
                ("apps/satisfaction/Dockerfile.sat05", "apps/satisfaction", "satisfaction"),
                ("infra/local/docker/kong.Dockerfile", "infra/local", "kong")):
            sources = [dockerfile]
            for line in (ROOT / dockerfile).read_text().splitlines():
                words = line.split()
                if words[:1] == ["COPY"]:
                    sources += [f"{context}/{word}" for word in words[1:-1] if not word.startswith("--")]
            for source in sources:
                self.assertTrue(update.under([source], update.INPUTS[image]), source)
        database = (ROOT / "infra/local/docker/postgres.Dockerfile").read_text()
        self.assertIn("COPY --chmod=0444 config/roles.sql ", database)
        web = (ROOT / "infra/c30/web.Dockerfile").read_text()
        for line in web.splitlines():
            if line.startswith("COPY "):
                for source in line.split()[1:-1]:
                    self.assertTrue(update.under([source], update.FRONTEND), source)

    def test_target_must_be_the_clean_integrated_head(self):
        sha = "a" * 40
        for head, integrated, extra, message in (
                ("b" * 40, sha, "", "não é o deste"), (sha + "-dirty", sha, "", "alterações"),
                (sha, "c" * 40, "", "integrado"),
                (sha, sha, "?? supabase/migrations/9_solta.sql", "não rastreados")):
            with patch.object(c30, "release", return_value=head), \
                    patch.object(update, "git", lambda *args, **options: extra if args[0] == "status" else integrated), \
                    self.assertRaisesRegex(SystemExit, message):
                update.check_target(sha)
        with self.assertRaisesRegex(SystemExit, "SHA completo"):
            update.check_target("main")

    def test_worker_with_a_pdf_in_progress_is_resumed_not_killed(self):
        calls = []

        def docker(*args, **options):
            calls.append(args[0])
            return "running" if args[0] == "ps" else ""

        with patch.object(c30, "docker", docker), patch.object(c30, "sql", return_value="1"), \
                patch.object(update.time, "sleep"), self.assertRaisesRegex(SystemExit, "em processamento"):
            update.quiesce_worker({"C30_PROJECT": "gaucha-c30"}, wait=-1)
        self.assertEqual(calls, ["ps", "pause", "unpause"])

    def test_claim_in_transit_is_not_mistaken_for_an_idle_worker(self):
        calls = []

        def docker(*args, **options):
            calls.append(args[0])
            return "running" if args[0] == "ps" else ""

        def sql(values, query, **options):
            return "1" if "pg_stat_activity" in query else "0"  # Aquisição ainda sem lease visível.

        with patch.object(c30, "docker", docker), patch.object(c30, "sql", sql), \
                patch.object(update.time, "sleep"), self.assertRaisesRegex(SystemExit, "em processamento"):
            update.quiesce_worker({"C30_PROJECT": "gaucha-c30"}, wait=-1)
        self.assertNotIn("kill", calls)

    def test_service_without_healthcheck_must_accept_connections(self):
        def docker(*args, **options):
            raise c30.Refused("C30: falha em docker --host.")

        with patch.object(c30, "docker", docker), patch.object(update.time, "sleep"), \
                self.assertRaisesRegex(SystemExit, "não aceita conexões"):
            update.probe({"C30_PROJECT": "gaucha-c30"}, "satisfaction-upload", "127.0.0.1")

    def test_link_swap_keeps_the_previous_version(self):
        for name in ("antiga", "nova"):
            (self.path / name).mkdir()
        link = self.path / "current"
        link.symlink_to(self.path / "antiga")
        update.point(link, self.path / "nova")
        self.assertEqual(link.resolve(), (self.path / "nova").resolve())
        self.assertTrue((self.path / "antiga").is_dir())


OLD, NEW, FIX = "a" * 40, "b" * 40, "c" * 40


class Scenario(unittest.TestCase):
    """apply e rollback reais sobre links e registros em disco; Docker, Git e banco simulados."""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        self.state, self.app = root / "state", root / "app"
        self.old, self.new = self.app / "releases" / OLD, self.app / "releases" / NEW
        for checkout, guard in ((self.old, "UPDATE_JOURNAL"), (self.new, "UPDATE_JOURNAL")):
            (checkout / "infra/c30").mkdir(parents=True)
            (checkout / "infra/c30/c30.py").write_text(guard)
        for name in ("inicial", "outra"):
            (self.app / "web/releases" / name).mkdir(parents=True)
        self.state.mkdir()
        (self.app / "current").symlink_to(self.old)
        (self.app / "web/current").symlink_to(self.app / "web/releases/inicial")
        self.values = {"C30_CONFIG_DIR": str(root), "C30_RELEASE": OLD, "C30_PROJECT": "gaucha-c30-ensaio-1",
                       "C30_DATA_ROOT": str(root), "C30_MOUNT": ""}
        (root / "workers.json").write_text("[]")
        self.ledger, self.hashes, self.migrations, self.services = [], {}, {}, []
        self.frontend, self.during_build = False, lambda: None
        self.busy = self.broken = None
        self.patch(c30, "STATE", self.state)
        self.patch(update, "ROOT", self.new)  # O checkout da versão pretendida.
        self.patch(update, "check_target", lambda sha: None)
        self.patch(update, "make_plan", self.plan)
        self.patch(update, "start_database", lambda values: None)
        self.patch(update, "recover", lambda values, journal: None)
        self.patch(update, "prepare_images", lambda values, plan: None)
        self.patch(update, "build_web", self.build)
        self.patch(update, "quiesce_worker", self.quiesce)
        self.patch(update, "check_health", lambda values, services: None)
        self.patch(update, "ledger_state", lambda values: (self.ledger, self.hashes))
        self.patch(update, "git", lambda *args, root=None: root.name if root else "")
        self.patch(c30, "migrate", self.migrate)
        self.patch(c30, "read_env", lambda config: {"C30_RELEASE": self.values["C30_RELEASE"]})
        self.patch(c30, "write_env", lambda config, values: None)
        self.patch(c30, "up", lambda *args, **options: None)
        self.patch(c30, "resume", lambda values, here=None: self.fail_now())
        self.patch(c30, "check_marker", lambda values: None)
        self.patch(c30, "release", lambda: NEW)
        self.patch(c30, "docker", lambda *args, **options: "")

    def patch(self, target, name, value):
        patcher = patch.object(target, name, value)
        patcher.start()
        self.addCleanup(patcher.stop)

    def plan(self, values, sha, app):
        journal = update.read_json(self.state / c30.UPDATE_JOURNAL)
        start = journal["from"] if journal else self.values["C30_RELEASE"]
        backend = bool(self.services or self.migrations)
        web = app / "web/current"
        return {"from": start, "to": sha, "current_from": str(self.app / "releases" / start),
                "web_from": journal["web_from"] if journal else os.readlink(web), "frontend": self.frontend,
                "web_deployed": start, "backend": backend, "services": self.services, "build": [],
                "migrations": dict(self.migrations), "reasons": {name: [] for name in self.migrations},
                "notices": [], "blockers": [], "resume": journal,
                "last": update.read_json(self.state / update.LAST), "web_link": os.readlink(web)}

    def build(self, values, sha, app):
        self.during_build()
        final = app / "web/releases" / sha
        final.mkdir(exist_ok=True)
        return final

    def quiesce(self, values):
        if self.busy:
            raise self.busy

    def fail_now(self):
        if self.broken:
            self.broken()

    def migrate(self, values):
        self.fail_now()
        self.ledger += [update.version_of(name) for name in self.migrations if update.version_of(name) not in self.ledger]

    def run_quietly(self, action, *args, **options):
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            return action(*args, **options)

    def apply(self, sha=NEW, **options):
        names = list(self.migrations)
        forward = [name for name, kind in self.migrations.items() if kind != "aditiva"]
        risky = [f"{name}@{sha}" for name, kind in self.migrations.items() if kind == "destrutiva"]
        self.run_quietly(update.apply, self.values, sha, options.get("authorized", names), self.app,
                         no_return=options.get("no_return", forward),
                         destructive=options.get("destructive", risky), no_backup=options.get("no_backup", risky))

    def rollback(self):
        self.run_quietly(update.rollback, self.values, self.app)

    def current(self):
        return (self.app / "current").resolve().name, (self.app / "web/current").resolve().name

    def pending(self):
        return (self.state / c30.UPDATE_JOURNAL).exists()

    def assert_reconcile_blocked(self):
        with self.assertRaisesRegex(SystemExit, "atualização pendente"):
            c30.reconcile(self.values)

    def test_each_migration_needs_authorization_and_forward_ones_a_specific_decision(self):
        self.migrations = {"1_regra.sql": "adiante"}
        for options, message in ((dict(authorized=[]), "--migration"), (dict(no_return=[]), "--sem-retorno"),
                                 (dict(no_return=["1_regra.sql", "2_outra.sql"]), "--sem-retorno")):
            with self.assertRaisesRegex(SystemExit, message):
                self.apply(**options)
        self.assertFalse(self.pending())
        self.assertEqual(self.ledger, [])

    def test_destructive_migration_needs_high_risk_authorization_bound_to_file_and_sha(self):
        self.migrations = {"1_remove.sql": "destrutiva"}
        good = [f"1_remove.sql@{NEW}"]
        for options, message in (
                (dict(destructive=[], no_backup=[]), "--destrutiva"), (dict(no_backup=[]), "--sem-backup"),
                (dict(no_return=[]), "--sem-retorno"), (dict(authorized=[]), "--migration"),
                (dict(destructive=["1_remove.sql"]), "--destrutiva"),
                (dict(destructive=[f"1_remove.sql@{OLD}"]), "--destrutiva"),
                (dict(destructive=[f"2_outra.sql@{NEW}"]), "--destrutiva"),
                (dict(destructive=[*good, f"2_outra.sql@{NEW}"]), "--destrutiva"),
                (dict(no_backup=[f"1_remove.sql@{OLD}"]), "--sem-backup")):
            with self.subTest(options=options), self.assertRaisesRegex(SystemExit, message):
                self.apply(**options)
        self.assertFalse(self.pending())
        self.assertEqual(self.ledger, [])
        self.apply()
        self.assertEqual(self.ledger, ["1"])
        self.assertIn(good[0], (self.state / update.LOG).read_text())
        with self.assertRaisesRegex(SystemExit, "já aplicada"):
            self.rollback()

    def test_failed_destructive_migration_keeps_ledger_and_needs_authorization_for_the_new_sha(self):
        self.migrations = {"1_remove.sql": "destrutiva"}

        def fail():
            raise c30.Refused("C30: constraint violada")

        self.broken = fail
        with self.assertRaisesRegex(SystemExit, "constraint"):
            self.apply()
        self.assertEqual(self.ledger, [])
        self.assert_reconcile_blocked()
        self.broken = None
        with self.assertRaisesRegex(SystemExit, "--destrutiva"):
            self.apply(FIX, destructive=[f"1_remove.sql@{NEW}"])
        self.rollback()
        self.assertFalse(self.pending())
        self.assertEqual(self.current(), (OLD, "inicial"))

    def test_failed_migration_without_commit_can_be_rolled_back(self):
        self.migrations, self.services = {"1_regra.sql": "adiante"}, ["satisfaction-worker"]

        def fail():
            raise c30.Refused("C30: constraint violada")

        self.broken = fail
        with self.assertRaisesRegex(SystemExit, "constraint"):
            self.apply()
        self.assert_reconcile_blocked()
        self.broken = None
        self.rollback()
        self.assertFalse(self.pending())
        self.assertEqual(self.current(), (OLD, "inicial"))

    def test_applied_forward_migration_refuses_rollback_and_accepts_a_descendant_fix(self):
        self.migrations = {"1_regra.sql": "adiante"}
        self.services = ["identity"]
        self.ledger = []

        def fail():
            if self.ledger:  # A migration confirmou; a falha vem depois.
                raise c30.Refused("C30: serviço não saudável")

        self.broken = fail
        with self.assertRaisesRegex(SystemExit, "não saudável"):
            self.apply()
        with self.assertRaisesRegex(SystemExit, "já aplicada"):
            self.rollback()
        self.broken, self.migrations = None, {}
        self.apply(FIX)
        self.assertFalse(self.pending())
        last = update.read_json(self.state / update.LAST)
        self.assertEqual((last["from"], last["to"], last["migrations"]), (OLD, FIX, {"1_regra.sql": "adiante"}))

    def test_busy_worker_refuses_rollback_without_changing_anything(self):
        self.services, self.frontend = ["satisfaction-worker"], True
        self.apply()
        before = (self.state / update.LAST).read_text(), self.current()
        self.busy = c30.Refused("C30: há PDF em processamento.")
        with self.assertRaisesRegex(SystemExit, "em processamento"):
            self.rollback()
        self.assertEqual(((self.state / update.LAST).read_text(), self.current()), before)
        self.assertFalse(self.pending())

    def test_failed_rollback_keeps_current_on_guarded_code_and_goes_back_one_level(self):
        self.services = ["identity"]
        self.apply()

        def fail():
            raise c30.Refused("C30: falha")

        self.broken = fail
        with self.assertRaises(SystemExit):
            self.rollback()
        self.assertEqual(self.current()[0], NEW)
        self.assert_reconcile_blocked()
        self.broken = None
        self.rollback()
        self.assertEqual(self.current()[0], OLD)
        with self.assertRaisesRegex(SystemExit, "não há atualização"):
            self.rollback()

    def signal_self(self, number):
        previous = {each: signal.getsignal(each) for each in (signal.SIGTERM, signal.SIGHUP)}
        self.addCleanup(lambda: [signal.signal(each, handler) for each, handler in previous.items()])
        for each in previous:
            signal.signal(each, update.interrupted)

        def send():
            os.kill(os.getpid(), number)

        return send

    def test_signal_before_any_change_cancels_the_update(self):
        self.services = ["satisfaction-worker"]
        send = self.signal_self(signal.SIGTERM)
        self.patch(update, "quiesce_worker", lambda values: send())
        self.patch(c30, "docker", lambda *args, **options: "running" if args[0] == "ps" else "")
        with self.assertRaises(update.Interrupted):
            self.apply()
        self.assertFalse(self.pending())
        self.assertEqual(self.current()[0], OLD)

    def test_worker_already_stopped_is_not_reported_as_unchanged(self):
        self.services = ["satisfaction-worker"]
        send = self.signal_self(signal.SIGTERM)
        self.patch(update, "quiesce_worker", lambda values: send())
        self.patch(c30, "docker", lambda *args, **options: "exited" if args[0] == "ps" else "")
        with self.assertRaises(update.Interrupted):
            self.apply()
        self.assert_reconcile_blocked()

    def test_hangup_during_services_or_rollback_keeps_the_record(self):
        self.services = ["identity"]
        self.broken = self.signal_self(signal.SIGHUP)
        saved = sys.stdout, sys.stderr
        self.addCleanup(lambda: (setattr(sys, "stdout", saved[0]), setattr(sys, "stderr", saved[1])))
        with self.assertRaises(update.Interrupted):
            self.apply()
        self.assert_reconcile_blocked()
        self.broken = self.signal_self(signal.SIGHUP)
        with self.assertRaises(update.Interrupted):
            self.rollback()
        self.assert_reconcile_blocked()
        self.assertEqual(self.current()[0], NEW)

    def test_concurrent_frontend_change_during_the_build_is_refused(self):
        self.frontend = True

        def other_operator():
            update.point(self.app / "web/current", self.app / "web/releases/outra")

        self.during_build = other_operator
        with self.assertRaisesRegex(SystemExit, "outra atualização"):
            self.apply()
        self.assertEqual(self.current()[1], "outra")


class Transition(unittest.TestCase):
    """Primeira adoção a partir de uma versão cuja retomada ignora o registro pendente."""

    def test_unguarded_version_only_accepts_the_tool_adoption(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = Path(temporary.name)
        (root / "old/infra/c30").mkdir(parents=True)
        (root / "old/infra/c30/c30.py").write_text("def reconcile(values): ...")
        (root / "app/web/releases/inicial").mkdir(parents=True)
        (root / "app/current").symlink_to(root / "old")
        (root / "app/web/current").symlink_to(root / "app/web/releases/inicial")
        values = {"C30_PROJECT": "gaucha-c30-ensaio-1", "C30_RELEASE": OLD}
        usage = type("Usage", (), {"free": update.MINIMUM_FREE})
        for services, blocked in (([], False), (["identity"], True)):
            with patch.object(update, "check_target"), patch.object(c30, "check_mount"), \
                    patch.object(c30, "STATE", root), patch.object(update, "git", return_value=OLD), \
                    patch.object(update, "changed", return_value=["infra/c30/c30.py"]), \
                    patch.object(update, "backend_changes", return_value=(services, [], [])), \
                    patch.object(c30, "unreadable", return_value=[]), \
                    patch.object(update, "pending_files", return_value=[]), \
                    patch.object(update, "unhealthy", return_value=[]), \
                    patch.object(update, "provisioned", return_value=False), \
                    patch.object(update, "docker_root", return_value=str(root)), \
                    patch.object(update.shutil, "disk_usage", return_value=usage):
                plan = update.make_plan(values, NEW, root / "app")
            self.assertEqual(any("adotar antes" in item for item in plan["blockers"]), blocked, plan["blockers"])
        self.assertTrue(plan["backend"])


class FirstUp(unittest.TestCase):
    """B1: falha antes da primeira recriação, com plano, configuração e links reais."""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.state, self.app = self.root / "state", self.root / "app"
        self.old, self.new = self.app / "releases" / OLD, self.app / "releases" / NEW
        for checkout in (self.old, self.new):
            (checkout / "infra/c30").mkdir(parents=True)
        (self.new / "infra/c30/c30.py").write_text("UPDATE_JOURNAL")
        (self.app / "web/releases/inicial").mkdir(parents=True)
        (self.app / "web/current").symlink_to(self.app / "web/releases/inicial")
        (self.app / "current").symlink_to(self.old)
        self.state.mkdir()
        self.config = self.root / "config"
        with contextlib.redirect_stdout(io.StringIO()):
            c30.init(self.config, "https://c30.example.test", self.root / "data", mount="")
        values = c30.settings(self.config)
        values["C30_RELEASE"] = OLD
        c30.write_env(self.config, values)
        self.services, self.failure = [], None
        usage = type("Usage", (), {"free": update.MINIMUM_FREE})
        for target, name, value in (
                (c30, "STATE", self.state), (update, "ROOT", self.new), (c30, "release", lambda: NEW),
                (update, "check_target", lambda sha: None), (update, "start_database", lambda values: None),
                (update, "git", lambda *args, root=None: root.name if root else ""),
                (update, "is_ancestor", lambda older, newer: True),
                (update, "changed", lambda older, newer: ["infra/c30/c30.py"]),
                (update, "backend_changes", lambda *args: (self.services, [], [])),
                (update, "pending_files", lambda values: []), (update, "unhealthy", lambda values: []),
                (update, "provisioned", lambda values: False), (update, "docker_root", lambda: str(self.root)),
                (update.shutil, "disk_usage", lambda path: usage), (update, "prepare_images", lambda *args: None),
                (update, "check_health", lambda *args: None), (c30, "unreadable", lambda: []),
                (c30, "check_mount", lambda values: None), (c30, "check_marker", lambda values: None),
                (c30, "sql", lambda values, query, **options: "0"), (c30, "docker", lambda *args, **options: ""),
                (c30, "resume", lambda values, here=None: None), (c30, "up", self.up)):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def up(self, *args, **options):
        if self.failure:
            self.failure()

    def run_tool(self, action, *args):
        values = c30.settings(self.config)  # Cada execução relê o c30.env, como na linha de comando.
        with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
            action(values, *args)

    def apply(self):
        self.run_tool(update.apply, NEW, [], self.app)

    def rollback(self):
        self.run_tool(update.rollback, self.app)

    def versions(self):
        return c30.settings(self.config)["C30_RELEASE"], (self.app / "current").resolve().name

    def refusal(self):
        def fail():
            raise c30.Refused("C30: falha em docker --host.")
        return fail

    def hangup(self):
        previous = {each: signal.getsignal(each) for each in (signal.SIGTERM, signal.SIGHUP)}
        saved = sys.stdout, sys.stderr
        self.addCleanup(lambda: [signal.signal(each, handler) for each, handler in previous.items()])
        self.addCleanup(lambda: (setattr(sys, "stdout", saved[0]), setattr(sys, "stderr", saved[1])))

        def send():
            for each in previous:
                signal.signal(each, update.interrupted)
            os.kill(os.getpid(), signal.SIGHUP)
        return send

    def test_real_plan_separates_destructive_from_unreadable_migrations(self):
        (self.old / "infra/c30/c30.py").write_text("UPDATE_JOURNAL")
        destructive, unreadable = self.root / "1_remove.sql", self.root / "2_solta.sql"
        destructive.write_text("begin;\ndrop table core.sintetica;\ncommit;\n")
        unreadable.write_text("begin;\nselect 1 \\gexec\ncommit;\n")
        unsafe = self.root / "3_dividida.sql"
        unsafe.write_text("begin;\ndrop table core.sintetica; commit; begin;\ncommit;\n")
        applied, bound = [], [f"{destructive.name}@{NEW}"]
        for file in (unreadable, unsafe):  # Com todas as autorizações possíveis.
            names = [file.name]
            with patch.object(update, "pending_files", lambda values: [file]), \
                    patch.object(c30, "migrate", applied.append), self.assertRaisesRegex(SystemExit, "recusada"):
                self.run_tool(update.apply, NEW, names, self.app, names,
                              [f"{file.name}@{NEW}"], [f"{file.name}@{NEW}"])
        self.assertEqual(applied, [])
        output = io.StringIO()
        with patch.object(update, "pending_files", lambda values: [destructive]):
            plan = update.make_plan(c30.settings(self.config), NEW, self.app)
            with contextlib.redirect_stdout(output):
                update.show(plan)
        self.assertEqual((plan["blockers"], plan["migrations"]), ([], {destructive.name: "destrutiva"}))
        for text in ("ALTO RISCO", "NÃO HÁ BACKUP", "drop table core.sintetica", f"--destrutiva {bound[0]}",
                     f"--sem-backup {bound[0]}"):
            self.assertIn(text, output.getvalue())

    def test_command_line_passes_each_authorization(self):
        received = {}
        bound = f"1_remove.sql@{NEW}"
        with patch.object(update, "apply", lambda *args, **options: received.update(options)), \
                patch.object(c30, "clean_process"), patch.object(c30, "settings", return_value={}), \
                patch.object(update.signal, "signal"):
            update.main(["apply", "--sha", NEW, "--destrutiva", bound, "--sem-backup", bound])
        self.assertEqual(received, {"no_return": [], "destructive": [bound], "no_backup": [bound]})
        for flag in ("--force", "--destrutiva-todas"):
            with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
                update.main(["apply", "--sha", NEW, flag])

    def test_failure_or_signal_at_the_first_up_is_recoverable_by_the_tool(self):
        # Sem serviços: adoção a partir de uma versão sem guarda. Com identity: atualização exclusiva.
        for services, guard in (([], "def reconcile(values): ..."), (["identity"], "UPDATE_JOURNAL")):
            for failure, error in ((self.refusal, SystemExit), (self.hangup, update.Interrupted)):
                for recovery, expected in ((self.apply, NEW), (self.rollback, OLD)):
                    with self.subTest(services=services, failure=failure.__name__, recovery=recovery.__name__):
                        (self.old / "infra/c30/c30.py").write_text(guard)
                        values = c30.settings(self.config)
                        values["C30_RELEASE"] = OLD
                        c30.write_env(self.config, values)
                        update.point(self.app / "current", self.old)
                        (self.state / update.LAST).unlink(missing_ok=True)
                        self.services, self.failure = services, failure()
                        with self.assertRaises(error):
                            self.apply()
                        journal = update.read_json(self.state / c30.UPDATE_JOURNAL)
                        self.assertEqual(journal["phase"], "configuração")
                        self.assertEqual(self.versions(), (NEW, NEW))
                        with self.assertRaisesRegex(SystemExit, "atualização pendente"):
                            c30.reconcile(c30.settings(self.config))
                        self.failure = None
                        recovery()
                        self.assertEqual(self.versions(), (expected, expected))
                        self.assertFalse((self.state / c30.UPDATE_JOURNAL).exists())


# Conjunto real de `git diff --name-status ebcc005e679d6d5560b62f9288e535897ee6de6b..HEAD` na PR #173.
# Fixado aqui porque a CI faz checkout raso, sem o histórico.
MODIFIED = (".github/workflows/infra-validate.yml", "docs/README.md", "docs/architecture/BACKUP_RECOVERY.md",
            "docs/architecture/DATA_MODEL.md", "docs/operations/C30_BACKUP_OPERATIONAL_PLAN.md",
            "docs/operations/C30_INSTALLATION.md", "infra/c30/c30.py", "infra/c30/rehearse.py",
            "tests/infra/test_c30.py")
ADDED = ("infra/c30/migration_guard.py", "infra/c30/update.py", "infra/c30/web.Dockerfile",
         "infra/c30/web.Dockerfile.dockerignore")


class Adoption(unittest.TestCase):
    """B1: a receita de compilação introduzida pela ferramenta não é mudança do frontend publicado."""

    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.repository, self.state, self.app = self.root / "repo", self.root / "state", self.root / "app"
        self.repository.mkdir()
        self.state.mkdir()
        (self.app / "releases").mkdir(parents=True)
        self.git("init", "-q")
        self.base = self.commit(*MODIFIED, "apps/web/index.html")
        self.adopted = self.commit(*MODIFIED, *ADDED)
        self.config = self.root / "config"
        with contextlib.redirect_stdout(io.StringIO()):
            c30.init(self.config, "https://c30.example.test", self.root / "data", mount="")
        values = c30.settings(self.config)
        values["C30_RELEASE"] = self.base
        c30.write_env(self.config, values)
        (self.app / "current").symlink_to(self.checkout(self.base))
        self.built = []
        usage = type("Usage", (), {"free": update.MINIMUM_FREE})
        compose = {"services": {name: {} for name in update.SERVICES}}
        for target, name, value in (
                (c30, "STATE", self.state), (update, "check_target", lambda sha: None),
                (update, "start_database", lambda values: None), (update, "definitions", lambda *args: compose),
                (update, "pending_files", lambda values: []), (update, "unhealthy", lambda values: []),
                (update, "provisioned", lambda values: False), (update, "docker_root", lambda: str(self.root)),
                (update.shutil, "disk_usage", lambda path: usage), (update, "check_health", lambda *args: None),
                (update, "build_web", self.build), (c30, "unreadable", lambda: []),
                (c30, "check_mount", lambda values: None), (c30, "check_marker", lambda values: None),
                (c30, "sql", lambda values, query, **options: "0"), (c30, "docker", lambda *args, **options: ""),
                (c30, "resume", lambda values, here=None: None), (c30, "up", lambda *args, **options: None)):
            patcher = patch.object(target, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def git(self, *args):
        return c30.run(["git", "-c", "user.name=ensaio", "-c", "user.email=ensaio@example.test",
                        "-C", str(self.repository), *args])

    def commit(self, *paths):
        for path in paths:
            file = self.repository / path
            file.parent.mkdir(parents=True, exist_ok=True)
            with file.open("a") as stream:
                stream.write("# sintético\n")
        self.git("add", "-A")
        self.git("commit", "-qm", "sintético")
        return self.git("rev-parse", "HEAD")

    def checkout(self, sha):
        path = self.app / "releases" / sha
        if not path.exists():
            c30.run(["git", "clone", "-q", str(self.repository), str(path)])
            c30.run(["git", "-C", str(path), "checkout", "-q", sha])
        return path

    def publish(self, name):
        (self.app / "web/releases" / name).mkdir(parents=True)
        update.point(self.app / "web/current", self.app / "web/releases" / name)

    def build(self, values, sha, app):
        self.built.append(sha)
        (app / "web/releases" / sha).mkdir(parents=True, exist_ok=True)
        return app / "web/releases" / sha

    def plan(self, sha):
        with patch.object(update, "ROOT", self.checkout(sha)):
            return update.make_plan(c30.settings(self.config), sha, self.app)

    def apply(self, sha):
        with patch.object(update, "ROOT", self.checkout(sha)), contextlib.redirect_stdout(io.StringIO()):
            update.apply(c30.settings(self.config), sha, [], self.app)

    def test_first_adoption_changes_only_the_tool(self):
        # Diretório publicado pela instalação, sem SHA no nome, ou nomeado pelo SHA instalado.
        for name in ("inicial", self.base):
            with self.subTest(published=name):
                self.publish(name)
                (self.state / "c30-web.json").unlink(missing_ok=True)
                values = c30.settings(self.config)
                values["C30_RELEASE"] = self.base
                c30.write_env(self.config, values)
                update.point(self.app / "current", self.checkout(self.base))
                plan = self.plan(self.adopted)
                self.assertEqual((plan["services"], plan["build"], plan["frontend"], plan["migrations"],
                                  plan["backend"], plan["blockers"]), ([], [], False, {}, True, []))
                self.apply(self.adopted)
                self.assertEqual(self.built, [])
                self.assertEqual((self.app / "web/current").resolve().name, name)
                self.assertEqual((self.app / "current").resolve().name, self.adopted)
                # Depois da adoção, o frontend continua sendo o da versão instalada, sem recompilar.
                for paths in (["docs/README.md"], ["infra/c30/update.py"]):
                    later = self.commit(*paths)
                    plan = self.plan(later)
                    self.assertEqual((plan["web_deployed"], plan["frontend"]), (self.base, False), paths)
                self.apply(later)
                self.assertEqual((self.plan(later)["web_deployed"], self.built), (self.base, []))

    def test_later_frontend_and_recipe_changes_are_still_detected(self):
        self.publish("inicial")
        self.apply(self.adopted)
        for path in ("apps/web/index.html", "infra/c30/web.Dockerfile",
                     "infra/c30/web.Dockerfile.dockerignore"):
            with self.subTest(path=path):
                self.git("checkout", "-q", self.adopted)
                changed = self.commit(path)
                self.assertTrue(self.plan(changed)["frontend"])
                later = self.commit("docs/README.md")  # Não publicada: continua pendente.
                self.assertTrue(self.plan(later)["frontend"])
        self.apply(later)
        self.assertEqual(self.built, [later])
        self.assertEqual((self.app / "web/current").resolve().name, later)
        self.assertEqual(self.plan(later)["web_deployed"], later)
        with patch.object(update, "ROOT", self.checkout(later)), contextlib.redirect_stdout(io.StringIO()):
            update.rollback(c30.settings(self.config), self.app)
        self.assertEqual((self.app / "web/current").resolve().name, "inicial")
        self.assertEqual(self.plan(later)["web_deployed"], self.base)

    def test_recipe_changed_between_introduction_and_adoption_is_detected(self):
        self.publish("inicial")
        changed = self.commit("infra/c30/web.Dockerfile")
        self.assertTrue(self.plan(changed)["frontend"])


class Ledger(unittest.TestCase):
    def test_interrupted_registration_is_completed_only_for_identical_authorized_bytes(self):
        name = sorted(path.name for path in (ROOT / "supabase/migrations").glob("*.sql"))[0]
        journal = {"to": NEW, "migrations": {name: "adiante"}}
        written = []
        for identical in (True, False):
            with patch.object(update, "ledger_state", return_value=([update.version_of(name)], {})), \
                    patch.object(update, "git", lambda *args, **options: "x" if identical else args[1]), \
                    patch.object(c30, "sql", lambda values, query, **options: written.append(query)), \
                    patch.object(update, "record"):
                if identical:
                    update.repair_ledger({}, journal)
                else:
                    with self.assertRaisesRegex(SystemExit, "difere"):
                        update.repair_ledger({}, journal)
        self.assertEqual(len(written), 1)
        self.assertIn(hashlib.sha256((ROOT / "supabase/migrations" / name).read_bytes()).hexdigest(), written[0])


if __name__ == "__main__":
    unittest.main()
