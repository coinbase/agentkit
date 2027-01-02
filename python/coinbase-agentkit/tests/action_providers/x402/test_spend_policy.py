"""Unit tests for native zero-dependency x402 spend policy and reservation ledger."""

from coinbase_agentkit.action_providers.x402 import (
    MemoryX402SpendLedger,
    X402SpendPolicy,
    evaluate_x402_pre_sign_policy,
)

SELLER_EVM = "0x209693Bc6afc0C5328bA36FaF03C514EF312287C"
ATTACKER_EVM = "0xdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef"
USDC_BASE_SEPOLIA = "0x036CbD53842c5426634e7929541eC2318f3dCF7e"

BASE_CHALLENGE = {
    "scheme": "exact",
    "network": "eip155:84532",
    "asset": USDC_BASE_SEPOLIA,
    "payTo": SELLER_EVM,
    "amount": "10000",
}


def test_allowed_pay_to_evm_and_non_evm():
    """EVM addresses match case-insensitively; non-EVM addresses match case-sensitively."""
    ok = evaluate_x402_pre_sign_policy(
        "https://api.example.com/data",
        {**BASE_CHALLENGE, "payTo": SELLER_EVM.lower()},
        X402SpendPolicy(allowed_pay_to=[SELLER_EVM]),
    )
    assert ok["allow"] is True

    blocked = evaluate_x402_pre_sign_policy(
        "https://api.example.com/data",
        {**BASE_CHALLENGE, "payTo": ATTACKER_EVM},
        {"allowedPayTo": [SELLER_EVM]},
    )
    assert blocked["allow"] is False
    assert blocked["code"] == "untrusted_pay_to"

    solana_addr = "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU"
    blocked_sol = evaluate_x402_pre_sign_policy(
        "https://api.example.com/data",
        {**BASE_CHALLENGE, "payTo": solana_addr.lower()},
        X402SpendPolicy(allowed_pay_to=[solana_addr]),
    )
    assert blocked_sol["allow"] is False
    assert blocked_sol["code"] == "untrusted_pay_to"


def test_pinned_pay_to_and_allowlists():
    """Pinned per-origin payTo, scheme, network, and asset allowlists enforce fail-closed."""
    mismatch = evaluate_x402_pre_sign_policy(
        "https://api.example.com/paid",
        {**BASE_CHALLENGE, "payTo": ATTACKER_EVM},
        X402SpendPolicy(pinned_pay_to_by_origin={"https://API.EXAMPLE.COM/": SELLER_EVM}),
    )
    assert mismatch["allow"] is False
    assert mismatch["code"] == "pinned_pay_to_mismatch"

    bad_scheme = evaluate_x402_pre_sign_policy(
        "https://api.example.com/paid",
        BASE_CHALLENGE,
        X402SpendPolicy(allowed_schemes=["upto"]),
    )
    assert bad_scheme["allow"] is False
    assert bad_scheme["code"] == "disallowed_scheme"

    bad_network = evaluate_x402_pre_sign_policy(
        "https://api.example.com/paid",
        BASE_CHALLENGE,
        X402SpendPolicy(allowed_networks=["eip155:8453"]),
    )
    assert bad_network["allow"] is False
    assert bad_network["code"] == "disallowed_network"

    bad_asset = evaluate_x402_pre_sign_policy(
        "https://api.example.com/paid",
        BASE_CHALLENGE,
        X402SpendPolicy(allowed_assets=["0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"]),
    )
    assert bad_asset["allow"] is False
    assert bad_asset["code"] == "disallowed_asset"


def test_transport_security():
    """Remote HTTP is rejected while loopback HTTP is permitted by default."""
    remote = evaluate_x402_pre_sign_policy(
        "http://api.example.com/paid",
        BASE_CHALLENGE,
        X402SpendPolicy(),
    )
    assert remote["allow"] is False
    assert remote["code"] == "insecure_transport"

    local = evaluate_x402_pre_sign_policy(
        "http://localhost:3000/paid",
        BASE_CHALLENGE,
        X402SpendPolicy(),
    )
    assert local["allow"] is True


def test_rolling_window_and_session_caps():
    """In-flight reservations and committed spend count toward rolling and session caps."""
    ledger = MemoryX402SpendLedger()
    policy = X402SpendPolicy(
        max_per_call_atomic=15_000,
        max_per_origin_window_atomic=20_000,
        window_ms=60_000,
        max_session_atomic=25_000,
    )

    r1 = evaluate_x402_pre_sign_policy(
        "https://api.example.com/a", BASE_CHALLENGE, policy, ledger, now_ms=1_000
    )
    assert r1["allow"] is True

    r2 = evaluate_x402_pre_sign_policy(
        "https://api.example.com/a", BASE_CHALLENGE, policy, ledger, now_ms=1_000
    )
    assert r2["allow"] is True

    r3 = evaluate_x402_pre_sign_policy(
        "https://api.example.com/a", BASE_CHALLENGE, policy, ledger, now_ms=1_000
    )
    assert r3["allow"] is False
    assert r3["code"] == "origin_window_cap_exceeded"

    ledger.commit(r1["reservationId"], now_ms=1_000)
    ledger.commit(r2["reservationId"], now_ms=1_000)

    r4 = evaluate_x402_pre_sign_policy(
        "https://api.example.com/a", BASE_CHALLENGE, policy, ledger, now_ms=70_000
    )
    assert r4["allow"] is False
    assert r4["code"] == "session_cap_exceeded"


def test_circuit_breaker_cooldown_and_reset():
    """Consecutive failures trigger temporary origin cooldown; commit resets failure state."""
    ledger = MemoryX402SpendLedger()
    policy = X402SpendPolicy(max_consecutive_failures=2, cooldown_ms=30_000)

    for ts in (1_000, 2_000):
        dec = evaluate_x402_pre_sign_policy(
            "https://flaky.example.com/pay", BASE_CHALLENGE, policy, ledger, now_ms=ts
        )
        assert dec["allow"] is True
        ledger.release(
            dec["reservationId"],
            record_failure=True,
            failure_reason="http_500",
            retain_outlay_in_budget=False,
            max_consecutive_failures=2,
            cooldown_ms=30_000,
            now_ms=ts,
        )

    blocked = evaluate_x402_pre_sign_policy(
        "https://flaky.example.com/pay", BASE_CHALLENGE, policy, ledger, now_ms=10_000
    )
    assert blocked["allow"] is False
    assert blocked["code"] == "origin_circuit_open"

    after = evaluate_x402_pre_sign_policy(
        "https://flaky.example.com/pay", BASE_CHALLENGE, policy, ledger, now_ms=35_000
    )
    assert after["allow"] is True
    ledger.commit(after["reservationId"], now_ms=35_000)
    assert ledger.snapshot()["origins"]["https://flaky.example.com"]["consecutiveFailures"] == 0
