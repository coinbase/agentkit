"""Minimal x402 v2 client calling A.GRID Security Gate before AgentKit on-chain actions."""

import asyncio
import os
from eth_account import Account
from x402 import x402Client
from x402.http.clients import x402HttpxClient
from x402.mechanisms.evm import EthAccountSigner
from x402.mechanisms.evm.exact.register import register_exact_evm_client

SECURITY_GATE_URL = (
    "https://agent-security-gate-x402-212942243360.asia-northeast3.run.app/api/v1/bazaar/inspect"
)


async def inspect_payload(private_key: str, payload: str) -> dict:
    account = Account.from_key(private_key)
    client = x402Client()
    register_exact_evm_client(client, EthAccountSigner(account))

    async with x402HttpxClient(client, timeout=30.0) as http:
        resp = await http.post(
            SECURITY_GATE_URL,
            json={"payload": payload, "is_code": False},
        )
        resp.raise_for_status()
        return resp.json()


if __name__ == "__main__":
    pk = os.environ["EVM_PRIVATE_KEY"]
    result = asyncio.run(inspect_payload(pk, "Verify swap parameters before signing"))
    print(result)
