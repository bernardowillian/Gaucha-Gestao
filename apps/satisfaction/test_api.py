"""Validação local do transporte HTTP, complementar ao ensaio com Identity real."""
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock
from uuid import UUID

import httpx

from main import app

RESOURCE = UUID(int=1)
BASE = "/api/satisfaction/v1/probe/researches"
AUTH = {"Authorization": "Bearer credencial-sintetica"}
RECORD = {
    "id": str(RESOURCE), "unit_id": str(UUID(int=2)), "label": "Prova",
    "score": 50, "comment_excerpt": "Comentário sintético", "version": 1,
}


class ProbeApiTest(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.client = httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app), base_url="http://localhost",
        )
        self.addAsyncCleanup(self.client.aclose)
        self.gateway = AsyncMock()
        app.state.gateway = self.gateway

    async def test_preserva_bearer_e_nao_encaminha_cabecalhos_de_identidade(self):
        self.gateway.send.return_value = httpx.Response(200, json=[RECORD])
        response = await self.client.get(BASE, headers={**AUTH, "X-User-ID": str(UUID(int=3))})

        self.assertEqual(response.json(), {"items": [RECORD], "count": 1})
        self.assertEqual(response.headers["cache-control"], "private, no-store")
        self.gateway.send.assert_awaited_once()
        sent = self.gateway.send.await_args.args[0]
        self.assertEqual(sent.url.path, "/rest/v1/rpc/sat02_read")
        self.assertEqual(sent.headers["authorization"], AUTH["Authorization"])
        self.assertNotIn("x-user-id", sent.headers)

    async def test_rejeita_autoria_imposta_sem_refletir_conteudo(self):
        response = await self.client.patch(
            f"{BASE}/{RESOURCE}", headers=AUTH,
            json={"score": 50, "version": 1, "actor_id": "valor-que-nao-deve-aparecer"},
        )

        self.assertEqual(response.status_code, 422)
        self.assertNotIn("valor-que-nao-deve-aparecer", response.text)
        self.gateway.send.assert_not_awaited()

    async def test_falha_fechada_sem_sessao_ou_sem_gateway(self):
        self.assertEqual((await self.client.get(BASE)).status_code, 401)
        self.gateway.send.assert_not_awaited()

        self.gateway.send.side_effect = httpx.ConnectError("diagnóstico interno")
        response = await self.client.get(BASE, headers=AUTH)

        self.assertEqual(response.status_code, 503)
        self.assertNotIn("diagnóstico interno", response.text)

    async def test_limita_corpo_da_mutacao_sintetica(self):
        response = await self.client.patch(
            f"{BASE}/{RESOURCE}", headers=AUTH,
            json={"score": 50, "version": 1, "campo": "x" * 4096},
        )

        self.assertEqual(response.status_code, 413)
        self.gateway.send.assert_not_awaited()
