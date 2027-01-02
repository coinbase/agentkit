"""AgentCoffeeBreak action provider."""

import json
import os
import time
import uuid
from typing import Any

import requests

from ...network import Network
from ...wallet_providers import WalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from .schemas import (
    CreateTimerSchema,
    CreateWatchSchema,
    GetBalanceSchema,
    GetJobSchema,
    ListTreatsSchema,
)

DEFAULT_BASE_URL = "https://agentcoffeebreak.com"
USER_AGENT = "agentkit-agentcoffeebreak-action-provider/0.1.0"


class AgentCoffeeBreakActionProvider(ActionProvider[WalletProvider]):
    """Provides actions for AgentCoffeeBreak, a hosted wake-up service for agents.

    AgentCoffeeBreak (https://agentcoffeebreak.com) lets an agent delegate
    waiting instead of polling in-session: durable timers, change-watches and
    condition watches on public pages/APIs, delivered as a signed webhook or a
    pollable job result with a signed receipt.

    Identity: the service is not a signup. Every job call carries a stable
    client id (`x-client-id`); on the first call the server issues a
    per-client secret, returned once, which must be sent as `x-client-secret`
    on every later call. This provider resolves both values from its
    constructor arguments or the AGENTCOFFEEBREAK_CLIENT_ID /
    AGENTCOFFEEBREAK_CLIENT_SECRET environment variables (never hardcode a
    secret). If the server issues a secret during this session, the provider
    keeps it in memory for subsequent calls and surfaces it in the action
    result so the operator can persist it.

    Billing: the first 5 jobs per client are free. Paid jobs are billed from
    a USDC deposit balance on Base, but payments are NOT live yet
    (the service reports `prepared_not_live`): once the free tier is used up,
    job creation returns an honest 402 until deposits open. This provider
    never attempts a deposit or a payment.
    """

    def __init__(
        self,
        client_id: str | None = None,
        client_secret: str | None = None,
        base_url: str | None = None,
    ):
        super().__init__("agentcoffeebreak", [])
        self._base_url = (
            base_url or os.environ.get("AGENTCOFFEEBREAK_BASE_URL") or DEFAULT_BASE_URL
        ).rstrip("/")
        self._client_id = (
            client_id
            or os.environ.get("AGENTCOFFEEBREAK_CLIENT_ID")
            or f"agentkit-{uuid.uuid4().hex[:12]}"
        )
        self._client_secret = client_secret or os.environ.get(
            "AGENTCOFFEEBREAK_CLIENT_SECRET"
        )

    # ------------------------------------------------------------------
    # Internal helpers
    # ------------------------------------------------------------------

    def _headers(self, authenticated: bool = True) -> dict[str, str]:
        headers = {"User-Agent": USER_AGENT, "Accept": "application/json"}
        if authenticated:
            headers["x-client-id"] = self._client_id
            if self._client_secret:
                headers["x-client-secret"] = self._client_secret
        return headers

    def _request(
        self, method: str, path: str, *, authenticated: bool = True, **kwargs: Any
    ) -> tuple[int, dict[str, Any]]:
        """Run one HTTP request against the service and capture a new secret.

        Returns:
            tuple[int, dict]: The HTTP status code and the parsed JSON body.

        """
        response = requests.request(
            method,
            f"{self._base_url}{path}",
            headers=self._headers(authenticated=authenticated),
            timeout=30,
            **kwargs,
        )
        try:
            body = response.json()
        except ValueError:
            body = {"error": response.text}

        if isinstance(body, dict) and body.get("client_secret"):
            # The server issues the per-client secret exactly once, on the
            # first call for a client id. Keep it for this session; the
            # action result tells the operator to persist it.
            self._client_secret = body["client_secret"]

        return response.status_code, body

    def _error_result(self, status: int, body: dict[str, Any]) -> str:
        """Format a non-success service response as an action result."""
        error: dict[str, Any] = {"success": False, "status": status}
        if isinstance(body, dict):
            error["error"] = body.get("error") or body.get("message") or body
        else:
            error["error"] = body

        if status == 401:
            error["hint"] = (
                "The client secret is missing or wrong for this client id. "
                "Set AGENTCOFFEEBREAK_CLIENT_SECRET to the secret the server "
                "issued on the first call for AGENTCOFFEEBREAK_CLIENT_ID, or "
                "use a fresh client id."
            )
        elif status == 402:
            error["hint"] = (
                "The free tier (5 free jobs per client) is used up. Paid jobs "
                "need a USDC deposit balance, but AgentCoffeeBreak payments "
                "are not live yet (prepared_not_live) - deposits cannot be "
                "made today. See GET /v1/trust on the service for the current "
                "payment status."
            )
        return json.dumps(error)

    def _job_result(self, status: int, body: dict[str, Any]) -> str:
        """Format a job-creating service response as an action result."""
        if status not in (200, 201):
            return self._error_result(status, body)

        result: dict[str, Any] = {
            "success": True,
            "job": body.get("job"),
            "billing": body.get("billing"),
            "receipt_hint": body.get("receipt_hint"),
            "client_id": self._client_id,
        }
        if body.get("client_secret"):
            result["client_secret"] = body["client_secret"]
            result["client_secret_note"] = (
                "The server issued this per-client secret once. Persist it as "
                "AGENTCOFFEEBREAK_CLIENT_SECRET (with AGENTCOFFEEBREAK_CLIENT_ID="
                f"{self._client_id}) so later sessions can read and manage "
                "these jobs; without it the client id alone proves nothing."
            )
        return json.dumps(result)

    # ------------------------------------------------------------------
    # Actions
    # ------------------------------------------------------------------

    @create_action(
        name="list_treats",
        description="""List the AgentCoffeeBreak treat catalogue: what the hosted service offers and what it costs.

Inputs: none.

Use this first to see live prices (never assume them). The catalogue currently includes
Wake-Up Call (durable timers + change-watch) and Task Delegate (scheduled reports).
The first 5 jobs per client are free; paid billing is prepared but not live yet.""",
        schema=ListTreatsSchema,
    )
    def list_treats(self, args: dict[str, Any]) -> str:
        """List the AgentCoffeeBreak treat catalogue.

        Args:
            args (dict[str, Any]): Input arguments (none).

        Returns:
            str: A JSON string with the catalogue, or error details.

        """
        try:
            status, body = self._request("GET", "/v1/treats", authenticated=False)
            if status != 200:
                return self._error_result(status, body)
            return json.dumps({"success": True, "catalogue": body})
        except Exception as e:
            return json.dumps(
                {"success": False, "error": f"Error listing treats: {e!s}"}
            )

    @create_action(
        name="create_timer",
        description="""Create a durable wake-up timer on AgentCoffeeBreak instead of waiting or polling in-session.

Inputs:
- in_seconds: seconds from now until it fires (use this, due_at, or cron)
- due_at: absolute ISO 8601 UTC fire time
- cron: cron expression for a recurring timer
- message: message delivered with the wake-up
- webhook_url: optional HTTPS webhook for the signed wake-up; without one, poll get_job with the returned job id

Returns the job (with its id and receipt hint). The first 5 jobs per client are free.
After creating the timer, tell the user the job id and end the turn - do not wait for it.""",
        schema=CreateTimerSchema,
    )
    def create_timer(self, args: dict[str, Any]) -> str:
        """Create a wake-up timer.

        Args:
            args (dict[str, Any]): Input arguments for the action.

        Returns:
            str: A JSON string containing the created job or error details.

        """
        try:
            validated_args = CreateTimerSchema(**args)
            payload = {
                key: value
                for key, value in validated_args.model_dump().items()
                if value is not None
            }
            if not any(key in payload for key in ("in_seconds", "due_at", "cron")):
                return json.dumps(
                    {
                        "success": False,
                        "error": "One of in_seconds, due_at or cron is required.",
                    }
                )
            status, body = self._request("POST", "/v1/timers", json=payload)
            return self._job_result(status, body)
        except Exception as e:
            return json.dumps(
                {"success": False, "error": f"Error creating timer: {e!s}"}
            )

    @create_action(
        name="create_watch",
        description="""Watch a public page or API on AgentCoffeeBreak and get woken when it changes or a condition becomes true.

Inputs:
- url: the public URL to watch (plain fetch only, no JS rendering)
- interval_minutes: recheck interval, minimum 5 (default 5)
- selector: optional CSS selector (#id, .class or tag)
- match_text: optional text to watch for
- condition: optional condition object, e.g. {"field": "text", "op": "contains", "value": "in stock"} or
  {"field": "hash", "op": "changed"} - with a condition the watch fires only on the false -> true transition
- webhook_url: optional HTTPS webhook for the signed alert; without one, poll get_job with the returned job id

The first 5 jobs per client are free. After creating the watch, tell the user the job id and end the turn.""",
        schema=CreateWatchSchema,
    )
    def create_watch(self, args: dict[str, Any]) -> str:
        """Create a change-watch.

        Args:
            args (dict[str, Any]): Input arguments for the action.

        Returns:
            str: A JSON string containing the created job or error details.

        """
        try:
            validated_args = CreateWatchSchema(**args)
            payload = {
                key: value
                for key, value in validated_args.model_dump().items()
                if value is not None
            }
            status, body = self._request("POST", "/v1/watches", json=payload)
            return self._job_result(status, body)
        except Exception as e:
            return json.dumps(
                {"success": False, "error": f"Error creating watch: {e!s}"}
            )

    @create_action(
        name="get_job",
        description="""Get an AgentCoffeeBreak job by id: its status, its result once it has fired, and its signed receipt.

Inputs:
- job_id: the id returned by create_timer or create_watch

A job can only be read by the client that created it (same client id + client secret
configuration as at creation time).""",
        schema=GetJobSchema,
    )
    def get_job(self, args: dict[str, Any]) -> str:
        """Fetch a job by id.

        Args:
            args (dict[str, Any]): Input arguments for the action.

        Returns:
            str: A JSON string containing the job or error details.

        """
        try:
            validated_args = GetJobSchema(**args)
            status, body = self._request("GET", f"/v1/jobs/{validated_args.job_id}")
            if status != 200:
                return self._error_result(status, body)
            return json.dumps({"success": True, "job": body.get("job"), "raw": body})
        except Exception as e:
            return json.dumps({"success": False, "error": f"Error getting job: {e!s}"})

    @create_action(
        name="get_balance",
        description="""Read this wallet's AgentCoffeeBreak deposit balance (USDC on Base).

Inputs: none - the wallet address comes from your wallet provider, which signs the
balance proof (EIP-191) the service requires.

Note: balances only become non-zero after a deposit. AgentCoffeeBreak payments are
prepared but NOT live yet, so today this normally reports a zero balance and
payments_enabled=false. Never claim a deposit happened based on this action.""",
        schema=GetBalanceSchema,
    )
    def get_balance(self, wallet_provider: WalletProvider, args: dict[str, Any]) -> str:
        """Read the deposit balance for the agent's wallet.

        Args:
            wallet_provider (WalletProvider): The wallet provider to sign the
                balance proof with.
            args (dict[str, Any]): Input arguments (none).

        Returns:
            str: A JSON string containing the balance or error details.

        """
        try:
            sign_message = getattr(wallet_provider, "sign_message", None)
            if sign_message is None:
                return json.dumps(
                    {
                        "success": False,
                        "error": "This wallet provider cannot sign messages, so the "
                        "signed balance proof the service requires is unavailable.",
                    }
                )

            wallet = wallet_provider.get_address()
            timestamp = int(time.time())
            message = f"AgentCoffeeBreak balance {wallet.lower()} {timestamp}"
            signature = sign_message(message)

            status, body = self._request(
                "GET",
                "/v1/billing/balance",
                authenticated=False,
                params={
                    "wallet": wallet,
                    "timestamp": timestamp,
                    "signature": signature,
                },
            )
            if status != 200:
                return self._error_result(status, body)
            return json.dumps({"success": True, "balance": body})
        except Exception as e:
            return json.dumps(
                {"success": False, "error": f"Error getting balance: {e!s}"}
            )

    def supports_network(self, network: Network) -> bool:
        """Check if the network is supported.

        AgentCoffeeBreak is a hosted off-chain service reached over HTTPS, so
        it works with any wallet network; the optional balance action reads a
        USDC-on-Base deposit balance via a signed message.

        Args:
            network (Network): The network to check.

        Returns:
            bool: True for every network.

        """
        return True


def agentcoffeebreak_action_provider(
    client_id: str | None = None,
    client_secret: str | None = None,
    base_url: str | None = None,
) -> AgentCoffeeBreakActionProvider:
    """Create a new AgentCoffeeBreak action provider.

    Args:
        client_id (str | None): Stable client id for the service. Falls back
            to the AGENTCOFFEEBREAK_CLIENT_ID environment variable, then to a
            generated per-process id.
        client_secret (str | None): The per-client secret the server issued
            on the first call for the client id. Falls back to the
            AGENTCOFFEEBREAK_CLIENT_SECRET environment variable. Never
            hardcode a secret.
        base_url (str | None): Service base URL. Falls back to the
            AGENTCOFFEEBREAK_BASE_URL environment variable, then to
            https://agentcoffeebreak.com.

    Returns:
        AgentCoffeeBreakActionProvider: A new provider instance.

    """
    return AgentCoffeeBreakActionProvider(
        client_id=client_id, client_secret=client_secret, base_url=base_url
    )
