"""Ponte entre o console e o agente SafeOne publicado no watsonx Orchestrate.

O navegador nunca vê a API key: o console troca a chave por um token IAM do IBM Cloud
e chama o endpoint de chat do agente (`/v1/orchestrate/{agent_id}/chat/completions`).

Configuração (variáveis de ambiente ou arquivo `console/.env`, ignorado pelo Git):
    WXO_API_KEY        API key da instância (Orchestrate → Settings → API details)
    WXO_INSTANCE_URL   URL da instância (padrão: instância do hackathon em eu-de)
    WXO_AGENT_ID       ID do agente orquestrador SafeOne
"""
from __future__ import annotations

import os
import pathlib
import re
import time
from typing import Any

import httpx

ROOT = pathlib.Path(__file__).resolve().parent
IAM_URL = "https://iam.cloud.ibm.com/identity/token"
DEFAULT_INSTANCE_URL = "https://api.eu-de.watson-orchestrate.cloud.ibm.com/instances/7985a5a5-619f-4b31-a5ae-7aa22de60432"
DEFAULT_AGENT_ID = "023f06d8-17cc-47b2-affc-b96e82f4c6c6"
ACCOUNT_RE = re.compile(r"\bACC-\d{3,6}\b")
# Às vezes o modelo recusa ou devolve a mensagem padrão do Orchestrate em vez de responder;
# apertar de novo costuma resolver, então o console repete sozinho antes de mostrar.
MAX_ATTEMPTS = 3
REFUSAL_RE = re.compile(
    r"n[ãa]o (?:posso|consigo|sou capaz de|tenho como) (?:te )?(?:ajudar|gerar|responder|atender|processar|fornecer|realizar)"
    r"|desculpe,? (?:mas )?n[ãa]o"
    r"|\bI(?:'m| am)? (?:sorry|unable|not able)\b|\bI can(?:not|'t)\b"
    r"|searched my knowledge base|might have information related to your query",
    re.IGNORECASE,
)
REFUSAL_MAX_LEN = 400


def looks_like_refusal(text: str) -> bool:
    """Resposta vazia ou recusa curta. Respostas longas (dossiês) nunca contam como recusa."""
    text = (text or "").strip()
    return not text or (len(text) <= REFUSAL_MAX_LEN and bool(REFUSAL_RE.search(text)))

_token: dict[str, Any] = {"value": None, "expires_at": 0.0}


class WatsonError(RuntimeError):
    """Falha ao falar com o Orchestrate, com mensagem pronta para o analista."""


def _load_env_file() -> None:
    """Lê `console/.env` (KEY=valor por linha) sem sobrescrever variáveis já definidas."""
    env = ROOT / ".env"
    if not env.exists():
        return
    for line in env.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


_load_env_file()


def _cfg() -> dict[str, str]:
    return {
        "api_key": os.environ.get("WXO_API_KEY", "").strip(),
        "instance_url": os.environ.get("WXO_INSTANCE_URL", DEFAULT_INSTANCE_URL).strip().rstrip("/"),
        "agent_id": os.environ.get("WXO_AGENT_ID", DEFAULT_AGENT_ID).strip(),
    }


def status() -> dict[str, Any]:
    cfg = _cfg()
    return {"configured": bool(cfg["api_key"]), "instance_url": cfg["instance_url"], "agent_id": cfg["agent_id"]}


def _iam_token(client: httpx.Client, api_key: str) -> str:
    """Token IAM em cache; renova um minuto antes de expirar."""
    if _token["value"] and time.time() < _token["expires_at"] - 60:
        return _token["value"]
    res = client.post(
        IAM_URL,
        data={"grant_type": "urn:ibm:params:oauth:grant-type:apikey", "apikey": api_key},
        headers={"Accept": "application/json"},
    )
    if res.status_code != 200:
        raise WatsonError("A API key do Orchestrate foi recusada pelo IBM Cloud. Confira WXO_API_KEY.")
    body = res.json()
    _token["value"] = body["access_token"]
    _token["expires_at"] = time.time() + int(body.get("expires_in", 3600))
    return _token["value"]


def _collect_text(node: Any, out: list[str]) -> None:
    """Junta os trechos de texto da resposta, qualquer que seja o formato de `choices`."""
    if isinstance(node, str):
        if node.strip():
            out.append(node)
    elif isinstance(node, list):
        for item in node:
            _collect_text(item, out)
    elif isinstance(node, dict):
        if node.get("role") not in (None, "assistant"):
            return
        for key in ("text", "content", "message"):
            if key in node:
                _collect_text(node[key], out)


def extract_text(body: dict[str, Any]) -> str:
    parts: list[str] = []
    for choice in body.get("choices") or []:
        _collect_text(choice.get("message") or choice.get("delta") or choice, parts)
    seen: list[str] = []
    for p in parts:
        if p not in seen:
            seen.append(p)
    return "\n\n".join(seen).strip()


def chat(message: str, thread_id: str | None = None, context: dict[str, Any] | None = None) -> dict[str, Any]:
    """Envia uma mensagem ao agente SafeOne e devolve texto, thread e contas citadas.

    Se o agente recusar, devolver texto vazio ou o Orchestrate falhar com erro 5xx, repete a
    mesma pergunta na mesma conversa (como o analista faria apertando de novo), até MAX_ATTEMPTS.
    """
    result: dict[str, Any] | None = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            result = _chat_once(message, thread_id, context)
        except WatsonError as exc:
            if not getattr(exc, "retryable", False) or attempt == MAX_ATTEMPTS:
                raise
            continue
        if not looks_like_refusal(result["raw_text"]):
            break
        thread_id = result["thread_id"] or thread_id
    assert result is not None
    result.pop("raw_text")
    result["attempts"] = attempt
    return result


def _chat_once(message: str, thread_id: str | None, context: dict[str, Any] | None) -> dict[str, Any]:
    cfg = _cfg()
    if not cfg["api_key"]:
        raise WatsonError("SafeOne AI não configurado: defina WXO_API_KEY em console/.env.")

    payload: dict[str, Any] = {"messages": [{"role": "user", "content": message}], "stream": False}
    if context:
        payload["context"] = context
    url = f"{cfg['instance_url']}/v1/orchestrate/{cfg['agent_id']}/chat/completions"

    with httpx.Client(timeout=httpx.Timeout(120.0, connect=15.0)) as client:
        try:
            headers = {"Authorization": f"Bearer {_iam_token(client, cfg['api_key'])}", "Content-Type": "application/json"}
            if thread_id:
                headers["X-IBM-THREAD-ID"] = thread_id
            res = client.post(url, json=payload, headers=headers)
        except httpx.TimeoutException:
            raise WatsonError("A conexão com o SafeOne AI demorou demais. Tente novamente.") from None
        except httpx.RequestError:
            raise WatsonError("Não foi possível conectar ao SafeOne AI. Verifique a conexão e tente novamente.") from None
        if res.status_code == 401:
            _token["value"] = None
            raise WatsonError("Token do Orchestrate expirado ou inválido. Tente de novo.")
        if res.status_code >= 400:
            error = WatsonError(f"O Orchestrate respondeu com erro {res.status_code}.")
            error.retryable = res.status_code >= 500
            raise error
        try:
            body = res.json()
        except ValueError:
            raise WatsonError("O SafeOne AI retornou uma resposta inválida. Tente novamente.") from None

    # O modelo às vezes escreve "ACC‑900001" com hífen não separável; normaliza para o grafo achar a conta
    text = extract_text(body).replace("‑", "-").replace("‐", "-")
    return {
        "text": text,
        "raw_text": text,
        "thread_id": body.get("thread_id") or thread_id,
        "accounts": list(dict.fromkeys(ACCOUNT_RE.findall(text))),
    }
