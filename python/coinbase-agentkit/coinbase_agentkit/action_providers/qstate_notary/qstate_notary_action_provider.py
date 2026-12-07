"""qstate notary action provider: post-quantum notary receipts paid over x402."""

from __future__ import annotations

import base64
import hashlib
import json
import math
import re
from typing import Any

import requests
from pydantic import ValidationError
from x402 import x402ClientSync
from x402.http.clients.requests import x402_requests
from x402.mechanisms.evm import EthAccountSigner
from x402.mechanisms.evm.exact.register import register_exact_evm_client

from ...network import Network
from ...wallet_providers.evm_wallet_provider import EvmWalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from .schemas import (
    HASH_HEX_LENGTH,
    NotarizeBatchSchema,
    NotarizeHashSchema,
    QstateNotaryConfig,
    VerifyReceiptSchema,
)

BASE_MAINNET_CAIP2 = "eip155:8453"
BASE_USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"
TIMEOUT_SECONDS = 60


class QstateNotaryActionProvider(ActionProvider[EvmWalletProvider]):
    """Notarizes digests with the qstate post-quantum notary.

    A receipt is signed with ML-DSA-87 (FIPS 204) and SLH-DSA-SHAKE-256f (FIPS 205) over the
    digest, a context label, the notary's UTC time and a nonce, so it stays verifiable if ECDSA is
    broken. Notarizing is paid per call in USDC on Base over x402 ($0.01 per digest, $0.10 per
    batch of up to 1,000); verifying is free. The notary runs the open-source qstate crate
    (https://github.com/Mattbusel/qstate), checked against NIST ACVP test vectors and fuzzed in CI.
    """

    def __init__(self, config: QstateNotaryConfig | None = None):
        super().__init__("qstate_notary", [])
        config = config or QstateNotaryConfig()
        base_url = config.base_url.rstrip("/")
        if not base_url.startswith("https://"):
            raise ValueError(f"qstate notary base_url must use https: {base_url}")
        if not math.isfinite(config.max_payment_usdc) or config.max_payment_usdc < 0:
            raise ValueError(
                f"Invalid max_payment_usdc {config.max_payment_usdc!r}: must be a non-negative number"
            )
        self._base_url = base_url
        self._max_payment_usdc = config.max_payment_usdc

    @create_action(
        name="notarize_hash",
        description="""
Notarizes one digest with the qstate post-quantum notary and returns a signed receipt.
The receipt is signed with ML-DSA-87 (FIPS 204) and SLH-DSA-SHAKE-256f (FIPS 205) over the digest, the optional context label, the notary's UTC time and a nonce.
Costs $0.01 in USDC on Base, paid automatically over x402 from the agent's wallet.
Give either 'hash' (a hex digest) or 'text' (hashed locally with sha256; only the digest is sent).
Keep the returned receipt: anyone can check it later with verify_receipt or offline with the notary's public key.
""",
        schema=NotarizeHashSchema,
    )
    def notarize_hash(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Notarize one digest (or a text hashed locally with sha256).

        Args:
            wallet_provider: The EVM wallet that pays for the call.
            args: The digest or text, digest algorithm and optional context.

        Returns:
            str: JSON with the receipt and the payment proof, or an error.

        """
        try:
            validated = NotarizeHashSchema(**args)
            if validated.text is not None:
                digest = hashlib.sha256(validated.text.encode("utf-8")).hexdigest()
            else:
                digest = _normalize_hash(validated.hash or "", validated.hash_alg)
        except (ValidationError, ValueError) as error:
            return _error(error)
        body: dict[str, Any] = {"hash": digest, "hash_alg": validated.hash_alg}
        if validated.context is not None:
            body["context"] = validated.context
        return self._paid_post(wallet_provider, "/api/notarize", body)

    @create_action(
        name="notarize_batch",
        description="""
Notarizes 1 to 1,000 digests with the qstate post-quantum notary under one signature.
Returns one receipt signed with ML-DSA-87 and SLH-DSA-SHAKE-256f over the RFC 9162 Merkle root of the digests, plus an inclusion proof (index, audit_path) per digest.
Costs $0.10 in USDC on Base for the whole batch, paid automatically over x402 from the agent's wallet.
Use it instead of notarize_hash when there are several digests to notarize.
""",
        schema=NotarizeBatchSchema,
    )
    def notarize_batch(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Notarize up to 1,000 digests under one signature over their Merkle root.

        Args:
            wallet_provider: The EVM wallet that pays for the call.
            args: The digests, digest algorithm and optional context.

        Returns:
            str: JSON with the batch receipt, the inclusion proofs and the payment proof, or an error.

        """
        try:
            validated = NotarizeBatchSchema(**args)
            hashes = [_normalize_hash(h, validated.hash_alg) for h in validated.hashes]
        except (ValidationError, ValueError) as error:
            return _error(error)
        body: dict[str, Any] = {"hashes": hashes, "hash_alg": validated.hash_alg}
        if validated.context is not None:
            body["context"] = validated.context
        return self._paid_post(wallet_provider, "/api/notarize/batch", body)

    @create_action(
        name="verify_receipt",
        description="""
Verifies a qstate notary receipt (free, no payment).
Pass the receipt object returned by notarize_hash or notarize_batch.
For a batch receipt, also pass 'item' with the hash, index and audit_path of the one digest to check.
The receipt is valid only if both the ML-DSA-87 and the SLH-DSA-SHAKE-256f signatures verify.
""",
        schema=VerifyReceiptSchema,
    )
    def verify_receipt(self, args: dict[str, Any]) -> str:
        """Verify a notary receipt with the notary's free verify endpoint.

        Args:
            args: The receipt and, for a batch receipt, the inclusion proof of one digest.

        Returns:
            str: JSON with the verification result, or an error.

        """
        try:
            validated = VerifyReceiptSchema(**args)
            body: dict[str, Any] = {"receipt": validated.receipt}
            if validated.item is not None:
                body["item"] = validated.item
            response = requests.post(
                f"{self._base_url}/api/verify",
                json=body,
                timeout=TIMEOUT_SECONDS,
                allow_redirects=False,
            )
            return json.dumps(
                {
                    "success": response.status_code == 200,
                    "status": response.status_code,
                    "data": _parse_body(response),
                },
                indent=2,
            )
        except (ValidationError, ValueError, requests.RequestException) as error:
            return _error(error)

    def supports_network(self, network: Network) -> bool:
        """Payments are accepted in USDC on Base mainnet only.

        Args:
            network: The network to check.

        Returns:
            bool: True on Base mainnet.

        """
        return network.protocol_family == "evm" and network.network_id == "base-mainnet"

    def _paid_post(
        self, wallet_provider: EvmWalletProvider, path: str, body: dict[str, Any]
    ) -> str:
        """POST to a paid notary endpoint, paying its x402 terms with the agent's wallet."""
        url = f"{self._base_url}{path}"
        try:
            session = x402_requests(self._create_x402_client(wallet_provider))
            response = session.post(url, json=body, timeout=TIMEOUT_SECONDS, allow_redirects=False)
        except Exception as error:  # the x402 SDK raises several unrelated error types
            return _error(error)

        data = _parse_body(response)
        if response.status_code != 200:
            return json.dumps(
                {
                    "success": False,
                    "message": f"The notary answered {response.status_code}; nothing was settled.",
                    "status": response.status_code,
                    "data": data,
                },
                indent=2,
            )
        proof_header = response.headers.get("payment-response")
        payment_proof: Any = None
        if proof_header:
            try:
                payment_proof = json.loads(base64.b64decode(proof_header))
            except ValueError:
                payment_proof = {"raw": proof_header}
        return json.dumps({"success": True, "data": data, "paymentProof": payment_proof}, indent=2)

    def _create_x402_client(self, wallet_provider: EvmWalletProvider) -> x402ClientSync:
        """x402 client that pays only USDC on Base, capped at max_payment_usdc per call."""
        client = x402ClientSync()
        client.set_spend_controls({"max_amount_per_payment": self._max_payment_usdc})

        def base_usdc_only(version: int, requirements: list[Any]) -> list[Any]:
            return [
                r
                for r in requirements
                if r.scheme == "exact"
                and r.network == BASE_MAINNET_CAIP2
                and str(r.asset).lower() == BASE_USDC.lower()
            ]

        client.register_policy(base_usdc_only)
        register_exact_evm_client(
            client, EthAccountSigner(wallet_provider.to_signer()), networks=BASE_MAINNET_CAIP2
        )
        return client


def _normalize_hash(value: str, hash_alg: str) -> str:
    digest = value.strip().lower().removeprefix("0x")
    if re.fullmatch(r"[0-9a-f]+", digest) is None or len(digest) != HASH_HEX_LENGTH[hash_alg]:
        raise ValueError(f"A {hash_alg} digest is {HASH_HEX_LENGTH[hash_alg]} hex characters.")
    return digest


def _parse_body(response: requests.Response) -> Any:
    try:
        return response.json()
    except ValueError:
        return response.text


def _error(error: Exception) -> str:
    return json.dumps({"success": False, "error": str(error)}, indent=2)


def qstate_notary_action_provider(
    config: QstateNotaryConfig | None = None,
) -> QstateNotaryActionProvider:
    """Create a new qstate notary action provider.

    Args:
        config: Optional base URL and per-call payment cap.

    Returns:
        QstateNotaryActionProvider: A new qstate notary action provider instance.

    """
    return QstateNotaryActionProvider(config)
