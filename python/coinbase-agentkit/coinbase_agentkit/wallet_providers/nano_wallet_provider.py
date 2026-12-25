"""Nano (XNO) wallet provider.

Nano is a feeless, self-custodial, sub-second-finality digital currency — a
settlement rail with no per-transfer network fee, no gas, and no issuer that
can freeze or reverse a payment. This provider gives an agent the same
``WalletProvider`` interface AgentKit already exposes for EVM and Solana, so a
Nano rail slots in next to them.

Why a signed-block provider
---------------------------
Nano transacts by submitting **signed state blocks** to the network, not by
signing a message over the wire. Every balance-changing action on an account
is one ``state`` block that carries the account's whole current state:

- ``account`` — the sender/receiver account's ``nano_`` address
- ``previous`` — the account's current frontier (head block hash), or ``0``
  when the account is still unopened (the block is then an *open* block)
- ``representative`` — the account's representative (kept constant)
- ``balance`` — the account's *resulting* balance after the block, in raw
- ``link`` — the destination account's **public key hash** for a send, or the
  **send block hash** being received for a receive
- ``signature`` — Ed25519 (Blake2b) signature over the block hash
- ``work`` — a proof-of-work nonce above the network threshold

The amount transferred is the *difference* between ``balance`` on consecutive
blocks: a send debits the sender's balance by ``amount``, a receive credits
the recipient's by the same. Because the block carries the resulting balance
and the network enforces monotonicity, a receive is required for the recipient
to learn it was paid and spend the funds.

About work (proof-of-work)
--------------------------
Every block carries a small proof-of-work nonce. Its difficulty is
``u64_le(blake2b(digest_size=8)(u64_le(work) || root))``, where ``root`` is
the block's ``previous`` hash, or the account public key for an open block.
Thresholds are not uniform: a **send** needs ``fffffff800000000`` (about
2^29 hashes on average), a **receive/open** needs ``fffffe0000000000``
(about 2^23 hashes). The older epoch-1 value ``ffffffc000000000`` is too
weak for a send today.

Work comes from, in this order:

1. a ``work`` value passed to :meth:`NanoWalletProvider.native_transfer` or
   :meth:`NanoWalletProvider.receive` (precomputed, e.g. right after the
   previous block was confirmed);
2. a ``work_generate`` endpoint set by ``work_url`` or ``NANO_WORK_URL``
   (a node or work server with work generation enabled);
3. a local pure-Python loop (see :meth:`NanoWalletProvider.generate_work`).

Work from every source is checked locally against the threshold before the
block is published.

RPC
---
The provider speaks the standard Nano node JSON-RPC (``account_info``,
``account_balance``, ``receivable``, ``block_info``, ``process``). Nodes
answer with top-level fields and report failures in an ``error`` field. Set
``rpc_url`` or ``NANO_RPC_URL`` to use your own node; otherwise the provider
uses ``https://rainstorm.city/api`` and falls back to
``https://node.somenano.com/proxy`` when the first cannot be reached.
"""

from __future__ import annotations

import hashlib
import json
import os
import secrets
import urllib.request
from collections.abc import Mapping
from decimal import Decimal, InvalidOperation, localcontext
from typing import Any

from pydantic import BaseModel, Field

from ..network import Network
from .wallet_provider import WalletProvider


class NanoWalletProviderConfig(BaseModel):
    """Configuration for NanoWalletProvider.

    A ``seed`` is required to sign blocks (send / receive). An account with no
    seed is read-only: it can report balance and receivable funds but cannot
    publish blocks.
    """

    address: str | None = Field(
        None, description="The Nano account (address) the provider controls"
    )
    seed: str | None = Field(
        None,
        description="64-hex seed used to derive the signing key (required to send/receive)",
    )
    rpc_url: str | None = Field(
        None, description="Nano RPC endpoint (default: NANO_RPC_URL, else public nodes)"
    )
    work_url: str | None = Field(
        None,
        description="work_generate endpoint (default: NANO_WORK_URL, else local work)",
    )


class NanoWalletProvider(WalletProvider):
    """A wallet provider for the Nano (XNO) network.

    Nano has no gas and no per-transfer fee, so a transfer settles for exactly
    the amount requested. Transfers are submitted as signed ``state`` blocks;
    the provider signs with the account's Ed25519/Blake2b key derived from the
    configured seed and attaches proof-of-work that it checks locally.
    """

    #: Nano's transactional currency is XNO (1 XNO = 10^30 raw).
    RAW_PER_XNO = Decimal(10) ** 30

    #: Work threshold for a send block (>= this value).
    SEND_WORK_THRESHOLD = "fffffff800000000"
    #: Work threshold for a receive / open block (>= this value).
    RECEIVE_WORK_THRESHOLD = "fffffe0000000000"

    #: Public nodes used when neither ``rpc_url`` nor ``NANO_RPC_URL`` is set,
    #: tried in order when one cannot be reached.
    DEFAULT_RPC_URLS = ("https://rainstorm.city/api", "https://node.somenano.com/proxy")
    #: Seconds to wait for an RPC answer, and for a ``work_generate`` answer.
    RPC_TIMEOUT_S = 10
    WORK_TIMEOUT_S = 120
    USER_AGENT = "coinbase-agentkit-nano"

    #: All-zero previous-hash: the value a block uses when the account is unopened.
    ZERO_HASH = "0000000000000000000000000000000000000000000000000000000000000000"

    def __init__(self, config: NanoWalletProviderConfig):
        """Initialize the Nano wallet provider with an address and RPC endpoint.

        Args:
            config (NanoWalletProviderConfig): Configuration including the Nano
                address, an optional seed (needed to sign blocks) and an
                optional RPC URL override.

        Raises:
            ValueError: If neither ``address`` nor ``seed`` is provided, or if a
                given seed does not derive the given address.

        """
        self.config = config
        self._seed = config.seed
        configured_url = config.rpc_url or os.getenv("NANO_RPC_URL")
        self._rpc_urls: list[str] = (
            [configured_url] if configured_url else list(self.DEFAULT_RPC_URLS)
        )
        self._rpc_url: str = self._rpc_urls[0]
        self._work_url: str | None = config.work_url or os.getenv("NANO_WORK_URL") or None
        if not config.address and not self._seed:
            raise ValueError("NanoWalletProvider needs an address or a seed")
        seed_local = self._seed  # narrowed by the guard above
        addr = config.address
        if addr is None:
            assert seed_local is not None
            addr = self._derive_address(seed_local)
        self._address = addr
        if self._seed and config.address and self._derive_address(self._seed) != config.address:
            raise ValueError("the configured seed does not derive the configured address")
        self._network = Network(
            protocol_family="xno",
            network_id="nano:mainnet",
            chain_id=None,  # Nano has no EVM-style chain id
        )
        self._signing_key: Any = None
        if self._seed:
            self._signing_key = self._derive_signing_key(self._seed)

    # -------------------------------------------------------------
    # Nano helpers (kept out of the public interface)
    # -------------------------------------------------------------
    @staticmethod
    def _hex_to_bytes(h: str) -> bytes:
        return bytes.fromhex(h)

    @staticmethod
    def _bytes_to_hex(b: bytes) -> str:
        return b.hex().upper()

    @staticmethod
    def _derive_signing_key(seed: str) -> Any:
        """Derive the Ed25519 (Blake2b) signing key at index 0 of ``seed``.

        Uses the same key-derivation the reference Nano wallet uses: the
        private key is ``blake2b(seed || index_4bytes)`` with digest size 32.
        """
        from ed25519_blake2b import SigningKey

        seed_b = NanoWalletProvider._hex_to_bytes(seed)
        if len(seed_b) != 32:
            raise ValueError("a Nano seed must be 64 hex characters (32 bytes)")
        h = hashlib.blake2b(digest_size=32)
        h.update(seed_b)
        h.update((0).to_bytes(4, "big"))
        return SigningKey(h.digest())

    @staticmethod
    def _public_key_from_address(address: str) -> str:
        """Decode a ``nano_`` address's embedded public key (64 hex chars)."""
        from nanohakase.util import get_public_key_from_address

        return str(get_public_key_from_address(address))

    def _address_from_seed(self, seed: str) -> str:
        """Derive the ``nano_`` address for index 0 of ``seed``."""
        from nanohakase.util import (
            get_address_from_public_key,
        )

        sk = NanoWalletProvider._derive_signing_key(seed)
        pub = NanoWalletProvider._bytes_to_hex(sk.get_verifying_key().to_bytes())
        return str(get_address_from_public_key(pub))

    def _derive_address(self, seed: str) -> str:
        return self._address_from_seed(seed)

    def _hash_block(self, block: dict[str, Any]) -> str:
        """Compute the 32-byte hash of a ``state`` block (Blake2b preamble)."""
        b = hashlib.blake2b(digest_size=32)
        b.update(
            self._hex_to_bytes("0000000000000000000000000000000000000000000000000000000000000006")
        )
        b.update(self._hex_to_bytes(self._public_key_from_address(block["account"])))
        b.update(self._hex_to_bytes(block["previous"]))
        b.update(self._hex_to_bytes(self._public_key_from_address(block["representative"])))
        padded = hex(int(block["balance"]))[2:]
        while len(padded) < 32:
            padded = "0" + padded
        b.update(self._hex_to_bytes(padded))
        b.update(self._hex_to_bytes(block["link"]))
        return self._bytes_to_hex(b.digest())

    def _sign_block(self, block: dict[str, Any]) -> str:
        """Sign a block with the account's key; returns 128-hex signature."""
        block_hash = self._hash_block(block)
        self._require_signing()
        sig = self._signing_key.sign(self._hex_to_bytes(block_hash))
        return self._bytes_to_hex(sig)

    def _require_signing(self) -> None:
        if not self._signing_key:
            raise RuntimeError("this NanoWalletProvider is read-only: pass a seed to sign blocks")

    def _post(self, url: str, body: bytes, timeout: float) -> dict[str, Any]:
        """POST a JSON body and return the decoded JSON object."""
        req = urllib.request.Request(
            url,
            data=body,
            headers={"Content-Type": "application/json", "User-Agent": self.USER_AGENT},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode())
        if not isinstance(data, dict):
            raise ValueError(f"expected a JSON object, got {type(data).__name__}")
        return data

    def _rpc(self, action: str, **params: Any) -> dict[str, Any]:
        """Call the Nano RPC and return its JSON answer.

        A node answers with top-level fields (``{"balance": ...}``), not a
        ``result`` wrapper. An ``error`` field is raised as ``RuntimeError``.
        When the endpoint is the built-in default, an unreachable node is
        skipped for the next one; a node's ``error`` answer is never retried.
        """
        body = json.dumps({"action": action, **params}).encode()
        failure: Exception | None = None
        for url in self._rpc_urls:
            try:
                data = self._post(url, body, self.RPC_TIMEOUT_S)
            except Exception as e:
                failure = e
                continue
            if "error" in data:
                raise RuntimeError(f"Nano RPC error for action '{action}': {data['error']}")
            return data
        raise RuntimeError(f"Nano RPC call failed for action '{action}': {failure!s}") from failure

    @staticmethod
    def _require_field(data: Mapping[str, Any], field: str, action: str) -> Any:
        if field not in data or data[field] in (None, ""):
            raise RuntimeError(f"Nano RPC answer to '{action}' has no '{field}' field")
        return data[field]

    def _account_info(self) -> dict[str, Any]:
        """Return the current account state: frontier, representative, balance (raw).

        Raises ``RuntimeError`` ("Account not found") for an unopened account.
        """
        info = self._rpc("account_info", account=self._address, representative="true")
        for field in ("frontier", "representative", "balance"):
            self._require_field(info, field, "account_info")
        return info

    # -------------------------------------------------------------
    # Proof-of-work
    # -------------------------------------------------------------
    @staticmethod
    def work_difficulty(root: str, work: str) -> int:
        """Return the difficulty of ``work`` (16 hex) for a 64-hex ``root``.

        ``difficulty = u64_le(blake2b(digest_size=8)(u64_le(work) || root))``.
        The work string is the u64 in big-endian hex, so its bytes are
        reversed before hashing.
        """
        nonce = int(work, 16).to_bytes(8, "little")
        digest = hashlib.blake2b(nonce + bytes.fromhex(root), digest_size=8).digest()
        return int.from_bytes(digest, "little")

    @classmethod
    def generate_work(cls, root: str, threshold: str, start: int | None = None) -> str:
        """Compute work for ``root`` at ``threshold`` with a local pure-Python loop.

        CPU cost: one core, single thread. CPython's ``hashlib`` does roughly
        0.4 million hashes a second, so a receive/open block (threshold
        ``fffffe0000000000``, about 8.4 million hashes on average) takes about
        20 s, and a send (``fffffff800000000``, about 537 million hashes on
        average) takes about 20-25 minutes, with long tails (the 95th
        percentile is about three times the mean). For sends, prefer a
        ``work_generate`` endpoint (``NANO_WORK_URL``) or precomputed work.

        Args:
            root (str): 64-hex block root (``previous``, or the account public
                key for an open block).
            threshold (str): 16-hex minimum difficulty.
            start (int | None): First nonce to try (random when omitted).

        Returns:
            str: The work value, 16 lowercase hex characters.

        """
        thr = int(threshold, 16)
        root_b = bytes.fromhex(root)
        nonce = secrets.randbits(64) if start is None else start
        blake2b = hashlib.blake2b
        while True:
            digest = blake2b(nonce.to_bytes(8, "little") + root_b, digest_size=8).digest()
            if int.from_bytes(digest, "little") >= thr:
                return f"{nonce:016x}"
            nonce = (nonce + 1) & 0xFFFFFFFFFFFFFFFF

    def _work_root(self, block: Mapping[str, Any]) -> str:
        if block["previous"] == self.ZERO_HASH:
            return self._public_key_from_address(block["account"])
        return str(block["previous"])

    def _remote_work(self, root: str, threshold: str) -> str:
        assert self._work_url is not None
        body = json.dumps({"action": "work_generate", "hash": root, "difficulty": threshold})
        try:
            data = self._post(self._work_url, body.encode(), self.WORK_TIMEOUT_S)
        except Exception as e:
            raise RuntimeError(f"work_generate call failed: {e!s}") from e
        if "error" in data:
            raise RuntimeError(f"work_generate error: {data['error']}")
        return str(self._require_field(data, "work", "work_generate"))

    def _work_for(
        self, block: Mapping[str, Any], threshold: str, work: str | Mapping[str, Any] | None
    ) -> str:
        """Pick the block's work (given, remote, or local) and check it locally."""
        root = self._work_root(block)
        if isinstance(work, Mapping):
            work = str(self._require_field(work, "work", "work"))
        if work is None:
            work = (
                self._remote_work(root, threshold)
                if self._work_url
                else self.generate_work(root, threshold)
            )
        try:
            difficulty = self.work_difficulty(root, work)
        except ValueError as e:
            raise ValueError(f"invalid work value: {work!r}") from e
        if len(work) != 16 or difficulty < int(threshold, 16):
            raise ValueError(
                f"work {work} has difficulty {difficulty:016x}, below the {threshold} threshold"
            )
        return work.lower()

    def _process(self, block: dict[str, Any], subtype: str) -> str:
        """Publish a signed block (with work attached) and return its hash.

        If the node already holds the block (``Old block``, e.g. after a retry
        on the fallback node), the locally computed hash is returned.
        """
        try:
            result = self._rpc("process", subtype=subtype, json_block="true", block=block)
        except RuntimeError as e:
            if "old block" in str(e).lower():
                return self._hash_block(block)
            raise
        return str(self._require_field(result, "hash", "process"))

    # -------------------------------------------------------------
    # WalletProvider interface
    # -------------------------------------------------------------
    def get_address(self) -> str:
        """Get the wallet address."""
        return self._address

    def get_network(self) -> Network:
        """Get the current network."""
        return self._network

    def get_balance(self) -> Decimal:
        """Get the wallet balance in native currency (XNO).

        Returns the **available** (spendable) balance; funds awaiting a
        receive block are not included. Use :meth:`receivable` to see those.

        Returns:
            Decimal: The spendable balance in XNO.

        Raises:
            RuntimeError: If the balance cannot be fetched from the RPC.

        """
        result = self._rpc("account_balance", account=self._address)
        balance = Decimal(str(self._require_field(result, "balance", "account_balance")))
        # Raw balances reach 39 digits; the default 28-digit context would round them.
        with localcontext() as ctx:
            ctx.prec = 80
            return balance / self.RAW_PER_XNO

    def sign_message(self, message: str) -> str:
        """Sign a message with the account's Ed25519/Blake2b key.

        Nano does not use message signing for payments (transfers are signed
        blocks), but this returns a real signature when a seed is configured, so
        an agent can authenticate attestations with the same key that controls
        the account.

        Args:
            message (str): The message to sign.

        Returns:
            str: A 128-hex Ed25519/Blake2b signature of the message.

        Raises:
            RuntimeError: If the provider is read-only (no seed).

        """
        self._require_signing()
        h = hashlib.blake2b(digest_size=32)
        msg = message.encode() if isinstance(message, str) else message
        h.update(msg)
        sig = self._signing_key.sign(h.digest())
        return self._bytes_to_hex(sig)

    def get_name(self) -> str:
        """Get the name of the wallet provider."""
        return "nano_wallet_provider"

    @classmethod
    def _xno_to_raw(cls, value: Any) -> int:
        """Convert an XNO amount to exact raw.

        Works in an 80-digit context (the default 28 digits would turn
        1.234567890123456789012345678901 XNO into ...679000 raw) and refuses
        non-positive amounts and amounts finer than 1 raw instead of rounding.
        """
        try:
            amount = Decimal(str(value).strip())
        except InvalidOperation as e:
            raise ValueError(f"invalid XNO amount: {value!r}") from e
        if not amount.is_finite() or amount <= 0:
            raise ValueError(f"XNO amount must be positive: {value!r}")
        with localcontext() as ctx:
            ctx.prec = 80
            raw = amount * cls.RAW_PER_XNO
            if raw != raw.to_integral_value():
                raise ValueError(f"XNO amount finer than 1 raw: {value!r}")
            return int(raw)

    def native_transfer(
        self, to: str, value: Decimal, work: str | Mapping[str, Any] | None = None
    ) -> str:
        """Transfer the native asset (XNO).

        Builds and signs a Nano ``state`` send block. The recipient's account
        must publish a matching receive block before it can spend the funds;
        see :meth:`receive` for the recipient side.

        Args:
            to (str): The destination Nano account.
            value (Decimal): The amount to send, in XNO.
            work (str | Mapping | None): Optional precomputed work for the
                account's current frontier (16 hex, or a mapping with a
                ``work`` field such as a ``work_generate`` answer). When
                omitted, work comes from ``NANO_WORK_URL`` or is computed
                locally (slow for a send; see :meth:`generate_work`).

        Returns:
            str: The hash of the published send block confirming the transfer.

        Raises:
            RuntimeError: If the account is read-only or the block is rejected.

        """
        raw = self._xno_to_raw(value)
        self._require_signing()
        info = self._account_info()
        frontier = info["frontier"]
        representative = info["representative"]
        before_balance = int(info["balance"])
        if raw > before_balance:
            raise RuntimeError(
                f"insufficient balance: {before_balance} raw available, tried to send {raw}"
            )
        block = {
            "type": "state",
            "account": self._address,
            "previous": frontier,
            "representative": representative,
            "balance": str(before_balance - raw),
            "link": self._public_key_from_address(to),
            "link_as_account": to,
        }
        block["signature"] = self._sign_block(block)
        block["work"] = self._work_for(block, self.SEND_WORK_THRESHOLD, work)
        return self._process(block, "send")

    # -------------------------------------------------------------
    # Nano-specific receive path (the payment leg this provider exists for)
    # -------------------------------------------------------------
    def receivable(self) -> list[dict[str, Any]]:
        """List pending incoming blocks the account has not yet received.

        Nano credits a send only after the recipient publishes a receive block.
        Until then the funds are "receivable" and shown by ``account_balance``
        as pending. This is the signal an agent needs to know it was paid.

        Returns:
            list[dict]: Each ``{hash, amount, source}`` — the send block hash,
                its amount in raw, and the sending account.

        """
        result = self._rpc("receivable", account=self._address, source="true")
        blocks = result.get("blocks") or {}  # a node answers "" when nothing is pending
        if not isinstance(blocks, Mapping):
            raise RuntimeError("Nano RPC 'receivable' answer has no amounts (source ignored)")
        out = []
        for h, info in blocks.items():
            out.append(
                {
                    "hash": h,
                    "amount": int(self._require_field(info, "amount", "receivable")),
                    "source": info.get("source", ""),
                }
            )
        return out

    def receive(self, block_hash: str, work: str | Mapping[str, Any] | None = None) -> str:
        """Receive a pending send, publishing the matching ``state`` receive block.

        Credits the incoming amount to this account's balance and removes it from
        the receivable set. This is the step that makes an agent actually hold the
        Nano it was paid.

        Args:
            block_hash (str): The send block hash to receive (from :meth:`receivable`).
            work (str | Mapping | None): Optional precomputed work (see
                :meth:`native_transfer`). Local work for a receive takes about
                20 s on one CPython core.

        Returns:
            str: The hash of the published receive block.

        Raises:
            RuntimeError: If the account is read-only or the block is rejected.

        """
        self._require_signing()
        # The receive block's link is the send block hash; amount comes from the block info.
        info = self._rpc("block_info", json_block="true", hash=block_hash)
        amount = int(self._require_field(info, "amount", "block_info"))
        try:
            account_info = self._account_info()
            frontier = account_info["frontier"]
            representative = account_info["representative"]
            before_balance = int(account_info["balance"])
        except RuntimeError as e:
            if "account not found" not in str(e).lower():
                raise
            # Unopened account: this receive is the account's first (open) block.
            frontier = self.ZERO_HASH
            representative = self._address
            before_balance = 0
        block = {
            "type": "state",
            "account": self._address,
            "previous": frontier,
            "representative": representative,
            "balance": str(before_balance + amount),
            "link": block_hash,
        }
        block["signature"] = self._sign_block(block)
        block["work"] = self._work_for(block, self.RECEIVE_WORK_THRESHOLD, work)
        return self._process(block, "receive")
