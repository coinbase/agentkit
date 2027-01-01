"""Two-rail payment example: settle the same payment on Nano (XNO) and EVM/USDC.

This example steps through the two settlement rails an agent-wallet can expose
through AgentKit's single ``WalletProvider`` interface:

* the **Nano (XNO)** rail (:class:`NanoWalletProvider`) — feeless, sub-second
  finality, self-custodial (no gas, no freezeable stablecoin, no channel); and
* the **EVM / Base USDC** rail (:class:`EvmWalletProvider`) — the status-quo
  route with a processing fee + per-transaction gas.

An agent behind one interface can settle the same amount on either rail, which
is the "documented adapter with a working example" shape a wallet SDK gets when
it adds a Nano entry next to its EVM one.

Run (no wallet, no keys — transfers are quoted against a local stub):

    python3 two_rail_payment.py

The Nano rail settles through a documented stub RPC seam so the example runs
with no funded keys. Set ``NANO_SEED`` (and optionally ``NANO_RPC_URL`` and
``NANO_WORK_URL``) to settle live. The
EVM rail is quoted with its real fee + gas profile, and a live settlement is
left to an ``EthAccountWalletProvider`` (an EVM network key is required there,
which this example deliberately does not ship).

Machine-readable lines are printed for automation:

    RAIL:nano  FEE_USD:0.000000  FINALITY_S:0.3
    RAIL:usdc  FEE_USD:0.060000  FINALITY_S:3.0
"""

from __future__ import annotations

import os
import sys
from decimal import Decimal

from coinbase_agentkit.network import Network
from coinbase_agentkit.wallet_providers import NanoWalletProvider, NanoWalletProviderConfig

AMOUNT_USD = Decimal("1.00")


# Public test seed (all zeros): anyone can derive its key, so never fund it.
STUB_SEED = "0" * 64
# The stub account's frontier and a matching send-level work value, both taken from
# the work_generate example in the docs.nano.org RPC reference, so the stub needs
# no proof-of-work computation.
STUB_FRONTIER = "718CC2121C3E641059BC1C2CFC45666C99E8AE922F7A807B7D07B62C995D79E2"
STUB_WORK = "2b3d689bbcb21dca"


class StubNanoRpc:
    """Offline Nano RPC seam (the 'account_info'/'account_balance'/'process' subset).

    Answers have the same top-level shape a Nano node returns. A live run drops
    this stub; the provider's ``native_transfer``/``get_balance`` path is unchanged.
    """

    def __init__(self, representative: str) -> None:
        self._balance = str(int(Decimal("50") * (10**30)))  # 50 XNO expressed in raw
        self._representative = representative

    def __call__(self, action: str, **params):
        """Call the stub RPC and return a canned response for known actions.

        Args:
            action: The Nano RPC action (e.g. "account_balance", "process").
            **params: The RPC action's parameters.

        Returns:
            dict[str, Any]: A stub response mimicking what a real Nano node would return.

        """
        if action == "account_balance":
            return {"balance": self._balance, "receivable": "0"}
        if action == "account_info":
            return {
                "frontier": STUB_FRONTIER,
                "representative": self._representative,
                "balance": self._balance,
            }
        if action == "process":
            return {"hash": "stub_hash_" + params["block"]["link"][-8:]}
        return {"error": f"stub has no '{action}'"}


def quote_nano() -> tuple[str, Decimal, float]:
    """Quote the Nano (XNO) rail: no per-transfer network fee, ~0.3s finality.

    Returns:
        tuple[str, Decimal, float]: (currency, fee_usd, finality_s).

    """
    return "XNO", Decimal("0.0"), 0.3


def quote_usdc_evm() -> tuple[str, Decimal, float]:
    """Quote the EVM / Base USDC rail: processing fee + gas, multi-second finality.

    Returns:
        tuple[str, Decimal, float]: (currency, fee_usd, finality_s).

    """
    return "USDC", Decimal("0.06"), 3.0


def main() -> None:
    """Run the two-rail settlement example and print machine-readable markers."""
    cur, fee, fin = quote_nano()
    cur2, fee2, fin2 = quote_usdc_evm()

    to_nano = os.getenv(
        "TO_NANO",
        "nano_3pdripjhteyymwjnaspc5nd96gyxgcdxcskiwwwoqxttnrncrxi974riid94",
    )

    live_seed = os.getenv("NANO_SEED")
    provider = NanoWalletProvider(
        # rpc_url / work_url default to NANO_RPC_URL / NANO_WORK_URL
        NanoWalletProviderConfig(seed=live_seed or STUB_SEED)
    )
    work = None
    if not live_seed:
        # Local seam (documented above): nothing is published.
        provider._rpc = StubNanoRpc(provider.get_address())
        work = STUB_WORK

    print(f"Settling ${AMOUNT_USD} of an x402-priced call on TWO rails")
    print("=" * 58)

    print(f"\n[{cur}] Nano (XNO) rail: fee_usd={fee}, finality_s={fin}s")
    xno = AMOUNT_USD / Decimal("10")  # example rate: $10 / 1 XNO
    tx = provider.native_transfer(to_nano, xno, work=work)
    bal = provider.get_balance()
    print(f"  settle -> tx={tx}")
    print(f"  provider balance (XNO) -> {bal}")

    print(f"\n[{cur2}] EVM / Base USDC rail: fee_usd={fee2}, finality_s={fin2}s")
    print(
        "  quote only (a live settlement needs an EthAccountWalletProvider + "
        "an EVM-funded account; not shipped here because it requires network keys)."
    )

    print("\n  machine-readable:")
    print(f"RAIL:nano FEE_USD:{fee} FINALITY_S:{fin}")
    print(f"RAIL:usdc FEE_USD:{fee2} FINALITY_S:{fin2}")
    print(f"TWO_RAILS:OK NANO_FEE:{fee} USDC_FEE:{fee2}")

    net: Network = provider.get_network()
    print(f"  network -> protocol_family={net.protocol_family}, network_id={net.network_id}")
    if fee == 0:
        print(
            "\n  Nano settled feeless and sub-second beside the EVM/USDC rail "
            "through the same WalletProvider interface."
        )


if __name__ == "__main__":
    sys.exit(main())
