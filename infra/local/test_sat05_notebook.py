"""Negativas da retomada local, sem Docker, contas ou sessão real."""
import unittest
from unittest.mock import patch
from uuid import uuid4

import sat05_notebook as runtime


class Retomada(unittest.TestCase):
    def setUp(self):
        self.record = dict(user=str(uuid4()), unit=str(uuid4()), generation=7,
                           started=["transfer", "worker"], pending=False)
        self.sql = self.enterContext(patch.object(runtime, "sql", return_value="t"))
        self.docker = self.enterContext(patch.object(runtime, "docker", return_value="worker"))
        self.login = self.enterContext(patch.object(runtime, "technical_session"))
        self.enterContext(patch.object(runtime, "save"))

    def resume(self):
        runtime.bind("worker", self.record, [self.record], "transfer")

    def test_partida_inalterada_preserva_sessao(self):
        self.resume()
        self.sql.assert_called_once()
        self.login.assert_not_called()

    def test_revogacao_externa_ou_escopo_divergente(self):
        for state in ("", "f"):
            self.sql.return_value = state
            with self.assertRaises(SystemExit):
                self.resume()
        self.docker.assert_not_called()
        self.login.assert_not_called()

    def test_drenagem_incompleta_bloqueia_login(self):
        self.record.update(pending=True)
        self.sql.side_effect = ["f", "f"]
        with self.assertRaises(SystemExit):
            self.resume()
        self.login.assert_not_called()

    def test_titular_divergente_nao_vincula(self):
        self.record.update(pending=True, email="fixture@example.test", password="fixture")
        self.sql.side_effect = ["f", "t"]
        self.login.return_value = (b"", str(uuid4()), str(uuid4()))
        with self.assertRaises(SystemExit):
            self.resume()
        self.assertEqual(self.sql.call_count, 2)


if __name__ == "__main__":
    unittest.main()
