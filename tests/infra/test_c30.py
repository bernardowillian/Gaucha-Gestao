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


if __name__ == "__main__":
    unittest.main()
