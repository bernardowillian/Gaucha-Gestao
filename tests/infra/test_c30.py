"""Guardas da composição persistente, sem Docker, rede ou segredos reais."""
import hashlib
import re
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
          create function core.f() returns void language sql as $body$ delete from core.profiles $body$;
          revoke all on function core.f() from public;
          grant execute on function core.f() to authenticated;
          insert into core.permissions(key) values ('x') on conflict do nothing;
          commit;"""
        self.assertEqual(self.classes(additive), ["aditiva"])
        for source in ("create or replace function public.f() returns int language sql as 'select 1';",
                       "alter table core.profiles add constraint c check (true);",
                       "create unique index on core.profiles (name);",
                       "revoke select on core.profiles from authenticated;"):
            self.assertEqual(self.classes(source), ["adiante"], source)
        for source in ("drop table core.profiles;", "delete from core.profiles;", "truncate core.profiles;",
                       "update core.profiles set active = false;", "do $$ begin null; end $$;",
                       "select public.qualquer();", "alter table core.profiles drop column name;",
                       "alter table core.profiles alter column name type int;",
                       "alter table core.profiles add column x text not null;",
                       "alter table core.profiles add column x text, drop column name;",
                       "insert into core.permissions(key) values ('x') on conflict (key) do update set key='y';",
                       "/* comentário */ DROP SCHEMA core CASCADE"):
            self.assertEqual(self.classes(source), ["risco"], source)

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
        for head, integrated, message in (("b" * 40, sha, "não é o deste"), (sha + "-dirty", sha, "alterações"),
                                          (sha, "c" * 40, "integrado")):
            with patch.object(c30, "release", return_value=head), \
                    patch.object(update, "git", return_value=integrated), \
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

    def test_link_swap_keeps_the_previous_version(self):
        for name in ("antiga", "nova"):
            (self.path / name).mkdir()
        link = self.path / "current"
        link.symlink_to(self.path / "antiga")
        update.point(link, self.path / "nova")
        self.assertEqual(link.resolve(), (self.path / "nova").resolve())
        self.assertTrue((self.path / "antiga").is_dir())

    def test_rollback_refuses_code_behind_a_behavior_changing_schema(self):
        journal = {"from": "a" * 40, "to": "b" * 40, "migrations": {"9_m.sql": "adiante"}}
        (self.path / update.LAST).write_text(__import__("json").dumps(journal))
        with patch.object(c30, "STATE", self.path), patch.object(c30, "up") as up, \
                self.assertRaisesRegex(SystemExit, "Corrigir adiante"):
            update.rollback({})
        up.assert_not_called()


if __name__ == "__main__":
    unittest.main()
