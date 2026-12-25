"""Tests for the Nano RPC client and proof-of-work handling.

The RPC tests replace ``urllib.request.urlopen`` (not ``_rpc``), so the real
request building and answer parsing run. Answers marked "recorded" were
captured from a public Nano node on 2026-12-25 (the proxy's rate-limit fields
are left out); they show that a node answers with top-level fields.
"""

import io
import json
import urllib.error
import urllib.request
from decimal import Decimal

import pytest

from coinbase_agentkit.wallet_providers.nano_wallet_provider import (
    NanoWalletProvider,
    NanoWalletProviderConfig,
)

from .conftest import MOCK_ADDRESS, MOCK_RPC_URL, MOCK_TO, TEST_SEED, TEST_WORK_THRESHOLD

GENESIS = "nano_3t6k35gi95xu6tergt6p69ck76ogmitsa8mnijtpxm9fkcm736xtoncuohr3"

# recorded: account_balance for the genesis account
RECORDED_ACCOUNT_BALANCE = {
    "balance": "325586539664609129644855132177",
    "pending": "2309418301431779301202604311183361",
    "receivable": "2309418301431779301202604311183361",
}
# recorded: account_info with representative=true for the genesis account
RECORDED_ACCOUNT_INFO = {
    "frontier": "023B94B7D27B311666C8636954FE17F1FD2EAA97A8BAC27DE5084FBBD5C6B02C",
    "open_block": "991CF190094C00F0B68E2E5F75F6BEE95A2E0BD93CEAA4A6734DB9F19B728948",
    "representative_block": "023B94B7D27B311666C8636954FE17F1FD2EAA97A8BAC27DE5084FBBD5C6B02C",
    "balance": "325586539664609129644855132177",
    "modified_timestamp": "1598514077",
    "block_count": "44",
    "account_version": "2",
    "confirmation_height": "44",
    "confirmation_height_frontier": "023B94B7D27B311666C8636954FE17F1FD2EAA97A8BAC27DE5084FBBD5C6B02C",
    "representative": GENESIS,
}
# recorded: receivable with count=1, source=true for the genesis account
RECORDED_RECEIVABLE = {
    "blocks": {
        "06B95C8A7EC4116E5BD907CD6DC65D310E065992A2E1D02F337D1A8308DEBC14": {
            "amount": "1000000000000000000000000",
            "source": "nano_3qbyt454tuybjt54t13ten5t8yqegmf78b5bqippp3f7xugriweddy39ehmm",
        }
    }
}
# recorded: receivable for an account with nothing pending
RECORDED_RECEIVABLE_EMPTY = {"blocks": ""}
# recorded: account_info for an unopened account
RECORDED_NOT_FOUND = {"error": "Account not found"}

# Official vector from the docs.nano.org RPC reference (work_generate example):
# hash 718CC2...79E2 with work 2b3d689bbcb21dca has difficulty fffffff93c41ec94,
# which passes the send threshold.
DOCS_ROOT = "718CC2121C3E641059BC1C2CFC45666C99E8AE922F7A807B7D07B62C995D79E2"
DOCS_SEND_WORK = "2b3d689bbcb21dca"
# The work_validate example pair on the same page: real difficulty ffffffd21c3933f4,
# valid for a receive but NOT for a send.
DOCS_RECEIVE_ONLY_WORK = "2bf29ef00786a6bc"


class FakeUrlopen:
    """Stand-in for urllib.request.urlopen that replays queued answers."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.requests = []

    def __call__(self, req, timeout=None):
        """Record the request and return (or raise) the next queued answer."""
        self.requests.append(
            {
                "url": req.full_url,
                "body": json.loads(req.data.decode()),
                "headers": dict(req.header_items()),
                "timeout": timeout,
            }
        )
        answer = self.answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return io.BytesIO(json.dumps(answer).encode())


@pytest.fixture
def clean_env(monkeypatch):
    """Unset the endpoint variables so the defaults apply."""
    monkeypatch.delenv("NANO_RPC_URL", raising=False)
    monkeypatch.delenv("NANO_WORK_URL", raising=False)


def _provider(monkeypatch, *answers, **config):
    fake = FakeUrlopen(*answers)
    monkeypatch.setattr(urllib.request, "urlopen", fake)
    config.setdefault("seed", TEST_SEED)
    return NanoWalletProvider(NanoWalletProviderConfig(**config)), fake


# =========================================================
# RPC answers are top-level JSON
# =========================================================


def test_get_balance_reads_top_level_balance(clean_env, monkeypatch):
    """account_balance's top-level 'balance' is read, exactly."""
    provider, fake = _provider(monkeypatch, RECORDED_ACCOUNT_BALANCE, rpc_url=MOCK_RPC_URL)
    assert provider.get_balance() == Decimal("0.325586539664609129644855132177")
    req = fake.requests[0]
    assert req["url"] == MOCK_RPC_URL
    assert req["body"] == {"action": "account_balance", "account": MOCK_ADDRESS}
    assert req["headers"]["User-agent"] == NanoWalletProvider.USER_AGENT


def test_account_info_asks_for_representative(clean_env, monkeypatch):
    """account_info is asked for the representative, which nodes omit by default."""
    provider, fake = _provider(monkeypatch, RECORDED_ACCOUNT_INFO, rpc_url=MOCK_RPC_URL)
    info = provider._account_info()
    assert info["representative"] == GENESIS
    assert info["frontier"] == RECORDED_ACCOUNT_INFO["frontier"]
    assert fake.requests[0]["body"]["representative"] == "true"


def test_account_info_without_representative_raises(clean_env, monkeypatch):
    """An answer with no representative is refused instead of guessed."""
    answer = {k: v for k, v in RECORDED_ACCOUNT_INFO.items() if k != "representative"}
    provider, _ = _provider(monkeypatch, answer, rpc_url=MOCK_RPC_URL)
    with pytest.raises(RuntimeError, match="representative"):
        provider._account_info()


def test_receivable_reads_recorded_blocks(clean_env, monkeypatch):
    """Receivable asks for sources and maps the recorded answer."""
    provider, fake = _provider(monkeypatch, RECORDED_RECEIVABLE, rpc_url=MOCK_RPC_URL)
    assert provider.receivable() == [
        {
            "hash": "06B95C8A7EC4116E5BD907CD6DC65D310E065992A2E1D02F337D1A8308DEBC14",
            "amount": 1000000000000000000000000,
            "source": "nano_3qbyt454tuybjt54t13ten5t8yqegmf78b5bqippp3f7xugriweddy39ehmm",
        }
    ]
    assert fake.requests[0]["body"]["source"] == "true"


def test_receivable_empty_string(clean_env, monkeypatch):
    """A node answers "blocks": "" when nothing is pending."""
    provider, _ = _provider(monkeypatch, RECORDED_RECEIVABLE_EMPTY, rpc_url=MOCK_RPC_URL)
    assert provider.receivable() == []


def test_missing_balance_field_raises(clean_env, monkeypatch):
    """An answer without 'balance' is an error, not a zero balance."""
    provider, _ = _provider(monkeypatch, {"result": {"balance": "1"}}, rpc_url=MOCK_RPC_URL)
    with pytest.raises(RuntimeError, match="no 'balance' field"):
        provider.get_balance()


# =========================================================
# error field and endpoints
# =========================================================


def test_error_field_raises_without_fallback(clean_env, monkeypatch):
    """A node's 'error' answer is raised and not retried on the fallback node."""
    provider, fake = _provider(monkeypatch, RECORDED_NOT_FOUND)
    with pytest.raises(RuntimeError, match="Account not found"):
        provider._account_info()
    assert len(fake.requests) == 1


def test_default_endpoints_and_fallback(clean_env, monkeypatch):
    """With no endpoint configured, an unreachable first node falls back to the second."""
    provider, fake = _provider(
        monkeypatch, urllib.error.URLError("unreachable"), RECORDED_ACCOUNT_BALANCE
    )
    assert provider._rpc_urls == list(NanoWalletProvider.DEFAULT_RPC_URLS)
    assert provider._rpc_url == "https://rainstorm.city/api"
    assert provider.get_balance() == Decimal("0.325586539664609129644855132177")
    assert [r["url"] for r in fake.requests] == [
        "https://rainstorm.city/api",
        "https://node.somenano.com/proxy",
    ]


def test_configured_endpoint_has_no_fallback(clean_env, monkeypatch):
    """A configured endpoint is the only one used."""
    provider, fake = _provider(
        monkeypatch, urllib.error.URLError("unreachable"), rpc_url=MOCK_RPC_URL
    )
    with pytest.raises(RuntimeError, match="call failed"):
        provider.get_balance()
    assert len(fake.requests) == 1


def test_work_url_from_env(clean_env, monkeypatch):
    """NANO_WORK_URL sets the work_generate endpoint."""
    monkeypatch.setenv("NANO_WORK_URL", "https://work.example")
    provider = NanoWalletProvider(NanoWalletProviderConfig(seed=TEST_SEED))
    assert provider._work_url == "https://work.example"


# =========================================================
# send and receive through the real RPC client
# =========================================================


def test_send_with_supplied_work_at_real_threshold(clean_env, monkeypatch):
    """A send carries the supplied work, checked at the real send threshold."""
    account_info = dict(RECORDED_ACCOUNT_INFO, frontier=DOCS_ROOT, balance=str(10**30))
    provider, fake = _provider(monkeypatch, account_info, {"hash": "AB" * 32}, rpc_url=MOCK_RPC_URL)
    assert provider.native_transfer(MOCK_TO, Decimal("0.5"), work=DOCS_SEND_WORK) == "AB" * 32
    process = fake.requests[1]["body"]
    assert process["action"] == "process"
    assert process["subtype"] == "send"
    assert "do_work" not in process
    block = process["block"]
    assert block["work"] == DOCS_SEND_WORK
    assert block["previous"] == DOCS_ROOT
    assert block["representative"] == GENESIS  # kept, not replaced
    assert int(block["balance"]) == 10**30 // 2


def test_send_accepts_work_generate_answer(clean_env, monkeypatch):
    """A mapping with a 'work' field (a work_generate answer) is accepted."""
    account_info = dict(RECORDED_ACCOUNT_INFO, frontier=DOCS_ROOT, balance=str(10**30))
    provider, fake = _provider(monkeypatch, account_info, {"hash": "AB" * 32}, rpc_url=MOCK_RPC_URL)
    provider.native_transfer(MOCK_TO, Decimal("0.5"), work={"work": DOCS_SEND_WORK})
    assert fake.requests[1]["body"]["block"]["work"] == DOCS_SEND_WORK


def test_send_refuses_receive_level_work(clean_env, monkeypatch):
    """Work that only meets the receive threshold is refused for a send, before publishing."""
    account_info = dict(RECORDED_ACCOUNT_INFO, frontier=DOCS_ROOT, balance=str(10**30))
    provider, fake = _provider(monkeypatch, account_info, rpc_url=MOCK_RPC_URL)
    with pytest.raises(ValueError, match="below the fffffff800000000 threshold"):
        provider.native_transfer(MOCK_TO, Decimal("0.5"), work=DOCS_RECEIVE_ONLY_WORK)
    assert len(fake.requests) == 1  # account_info only, no process


def test_send_uses_work_url(clean_env, monkeypatch):
    """With a work URL, work_generate gets the frontier and the send threshold."""
    account_info = dict(RECORDED_ACCOUNT_INFO, frontier=DOCS_ROOT, balance=str(10**30))
    provider, fake = _provider(
        monkeypatch,
        account_info,
        {"work": DOCS_SEND_WORK, "difficulty": "fffffff93c41ec94"},
        {"hash": "AB" * 32},
        rpc_url=MOCK_RPC_URL,
        work_url="https://work.example",
    )
    provider.native_transfer(MOCK_TO, Decimal("0.5"))
    work_req = fake.requests[1]
    assert work_req["url"] == "https://work.example"
    assert work_req["body"] == {
        "action": "work_generate",
        "hash": DOCS_ROOT,
        "difficulty": "fffffff800000000",
    }
    assert work_req["timeout"] == NanoWalletProvider.WORK_TIMEOUT_S
    assert fake.requests[2]["body"]["block"]["work"] == DOCS_SEND_WORK


def test_work_url_error_field_raises(clean_env, monkeypatch):
    """A work_generate 'error' answer is raised and nothing is published."""
    account_info = dict(RECORDED_ACCOUNT_INFO, frontier=DOCS_ROOT, balance=str(10**30))
    provider, fake = _provider(
        monkeypatch,
        account_info,
        {"error": "Failed to generate work"},
        rpc_url=MOCK_RPC_URL,
        work_url="https://work.example",
    )
    with pytest.raises(RuntimeError, match="work_generate error"):
        provider.native_transfer(MOCK_TO, Decimal("0.5"))
    assert len(fake.requests) == 2


def test_process_old_block_returns_local_hash(clean_env, monkeypatch):
    """'Old block' (already published) returns the block's own hash."""
    account_info = dict(RECORDED_ACCOUNT_INFO, frontier=DOCS_ROOT, balance=str(10**30))
    provider, fake = _provider(
        monkeypatch, account_info, {"error": "Old block"}, rpc_url=MOCK_RPC_URL
    )
    result = provider.native_transfer(MOCK_TO, Decimal("0.5"), work=DOCS_SEND_WORK)
    assert result == provider._hash_block(fake.requests[1]["body"]["block"])


def test_open_block_work_root_is_account_public_key(clean_env, monkeypatch):
    """For an open block, work is computed over the account public key."""
    send_hash = "06B95C8A7EC4116E5BD907CD6DC65D310E065992A2E1D02F337D1A8308DEBC14"
    provider, fake = _provider(
        monkeypatch,
        {"amount": "1000", "contents": {"type": "state"}},
        RECORDED_NOT_FOUND,
        {"hash": "CD" * 32},
        rpc_url=MOCK_RPC_URL,
    )
    provider.RECEIVE_WORK_THRESHOLD = TEST_WORK_THRESHOLD
    assert provider.receive(send_hash) == "CD" * 32
    block = fake.requests[2]["body"]["block"]
    assert block["previous"] == NanoWalletProvider.ZERO_HASH
    pubkey = provider._public_key_from_address(MOCK_ADDRESS)
    assert provider._work_root(block) == pubkey
    assert NanoWalletProvider.work_difficulty(pubkey, block["work"]) >= int(TEST_WORK_THRESHOLD, 16)


def test_receive_reraises_other_errors(clean_env, monkeypatch):
    """Only 'Account not found' means unopened; a transport failure is raised."""
    provider, _ = _provider(
        monkeypatch,
        {"amount": "1000"},
        urllib.error.URLError("timed out"),
        rpc_url=MOCK_RPC_URL,
    )
    with pytest.raises(RuntimeError, match="call failed"):
        provider.receive("06B95C8A7EC4116E5BD907CD6DC65D310E065992A2E1D02F337D1A8308DEBC14")


# =========================================================
# proof-of-work vectors
# =========================================================


def test_real_thresholds():
    """Send and receive thresholds are the current (epoch v2) values."""
    assert NanoWalletProvider.SEND_WORK_THRESHOLD == "fffffff800000000"
    assert NanoWalletProvider.RECEIVE_WORK_THRESHOLD == "fffffe0000000000"
    assert "ffffffc000000000" not in (
        NanoWalletProvider.SEND_WORK_THRESHOLD,
        NanoWalletProvider.RECEIVE_WORK_THRESHOLD,
    )


@pytest.mark.parametrize(
    "root,work,difficulty",
    [
        # nanolib tests/test_work.py
        ("a" * 64, "f" * 16, "46e40fa5344e2450"),
        # feeless src/pow/work.rs tests
        (
            "2387767168f9453db0eca227c79d7e7a31b78cafb58bd9cdee630881c70979b8",
            "c3f097857cc7106b",
            "fffffff867b3146b",
        ),
        (
            "2387767168f9453db0eca227c79d7e7a31b78cafb58bd9cdee630881c70979ba",
            "b58e13f297179bc2",
            "fffffffb6fc1b4a6",
        ),
        (
            "2387767168f9453db0eca227c79d7e7a31b78cafb58bd9cdee630881c70979ba",
            "0000000000000000",
            "357abcab02726362",
        ),
        # docs.nano.org RPC reference, work_generate example
        (DOCS_ROOT, DOCS_SEND_WORK, "fffffff93c41ec94"),
        (DOCS_ROOT, DOCS_RECEIVE_ONLY_WORK, "ffffffd21c3933f4"),
    ],
)
def test_work_difficulty_vectors(root, work, difficulty):
    """work_difficulty matches published vectors."""
    assert NanoWalletProvider.work_difficulty(root, work) == int(difficulty, 16)


def test_receive_only_work_against_real_thresholds():
    """The docs work_validate pair meets the receive threshold but not the send one."""
    d = NanoWalletProvider.work_difficulty(DOCS_ROOT, DOCS_RECEIVE_ONLY_WORK)
    assert d >= int(NanoWalletProvider.RECEIVE_WORK_THRESHOLD, 16)
    assert d < int(NanoWalletProvider.SEND_WORK_THRESHOLD, 16)


@pytest.mark.parametrize(
    "threshold,expected",
    [("ff00000000000000", "0000000000000080"), ("ffff000000000000", "0000000000000ae2")],
)
def test_generate_work_low_threshold(threshold, expected):
    """The local generator finds the first qualifying nonce at a low test threshold."""
    work = NanoWalletProvider.generate_work(DOCS_ROOT, threshold, start=0)
    assert work == expected
    assert NanoWalletProvider.work_difficulty(DOCS_ROOT, work) >= int(threshold, 16)
