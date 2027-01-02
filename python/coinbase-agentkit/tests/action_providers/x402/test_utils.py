"""Tests for x402 service allowlist matching."""

import pytest

from coinbase_agentkit.action_providers.x402.constants import KNOWN_FACILITATORS
from coinbase_agentkit.action_providers.x402.utils import (
    is_service_registered,
    validate_facilitator,
    validate_payment_limit,
)


@pytest.mark.parametrize(
    "url",
    [
        "https://api.example.com",
        "https://api.example.com/",
        "https://api.example.com/v1/data?x=1",
        "https://API.example.com/x",
        "https://api.example.com:443/x",
    ],
)
def test_origin_only_allows_same_origin(url):
    """Origin-only entries allow any path on the exact origin."""
    assert is_service_registered(url, {"https://api.example.com"}) is True


@pytest.mark.parametrize(
    "url",
    [
        "https://api.example.com.evil.io/x",
        "https://api.example.comevil.io/x",
        "https://api.example.com@evil.io/x",
        "https://user:pass@api.example.com/x",
        "https://api.example.com:pw@evil.io/x",
        "https://evil.io\\@api.example.com/x",
        "https://api.example.com\\@evil.io/x",
        "http://api.example.com/x",
        "https://api.example.com:8443/x",
        "ftp://api.example.com/x",
        "//api.example.com/x",
        "https://api.example.com /x",
        "https://api.example.com\t.evil.io/x",
        "https://api.example.com\n/x",
        "https://api.example.com:notaport/x",
        "not a url",
        "",
    ],
)
def test_origin_only_rejects_bypasses(url):
    """Hostname suffix, userinfo, parser-differential and other-origin URLs are rejected."""
    assert is_service_registered(url, {"https://api.example.com"}) is False


@pytest.mark.parametrize(
    "url",
    [
        "https://api.example.com/api",
        "https://api.example.com/api/",
        "https://api.example.com/api/v1/data?x=1",
    ],
)
def test_path_scoped_allows_subpaths(url):
    """Path-scoped entries allow the exact path and nested paths."""
    assert is_service_registered(url, {"https://api.example.com/api"}) is True


@pytest.mark.parametrize(
    "url",
    [
        "https://api.example.com/apiX",
        "https://api.example.com/api-admin/x",
        "https://api.example.com/",
        "https://api.example.com/admin",
        "https://api.example.com/api/../admin",
        "https://api.example.com/api/./v1",
        "https://api.example.com/api/%2e%2e/admin",
        "https://api.example.com/api/%2E%2E/admin",
        "https://api.example.com/api/.%2e/admin",
        "https://api.example.com/api/v1/../v2",
    ],
)
def test_path_scoped_rejects_siblings_and_dot_segments(url):
    """Sibling paths and any dot-segments (raw or percent-encoded) are rejected."""
    assert is_service_registered(url, {"https://api.example.com/api"}) is False


def test_registered_trailing_slash_is_equivalent():
    """A trailing slash on the registered path does not change the scope."""
    registered = {"https://api.example.com/api/"}
    assert is_service_registered("https://api.example.com/api", registered) is True
    assert is_service_registered("https://api.example.com/api/v1", registered) is True
    assert is_service_registered("https://api.example.com/apiX", registered) is False


def test_double_slash_registration_is_not_origin_wide():
    """A path made only of slashes does not become an origin-wide registration."""
    registered = {"https://api.example.com//"}
    assert is_service_registered("https://api.example.com/admin", registered) is False
    assert is_service_registered("https://api.example.com//child", registered) is True


def test_empty_registry_rejects_everything():
    """Nothing is allowed when no services are registered."""
    assert is_service_registered("https://api.example.com", set()) is False


def test_invalid_registered_entries_are_skipped():
    """Unparseable or unsafe registered entries never match, valid ones still do."""
    registered = {"garbage", "https://user:pw@evil.io", "https://ok.example.com"}
    assert is_service_registered("https://ok.example.com/x", registered) is True
    assert is_service_registered("https://evil.io/x", registered) is False


def test_matches_any_registered_entry():
    """A URL is allowed if any registered entry matches."""
    registered = {"https://a.example.com", "https://b.example.com/api"}
    assert is_service_registered("https://a.example.com/x", registered) is True
    assert is_service_registered("https://b.example.com/api/x", registered) is True
    assert is_service_registered("https://b.example.com/other", registered) is False


@pytest.mark.parametrize(
    "max_payment_usdc",
    [1.0, 2.0, 0.1, 0.29, 2.01, 4.10, 8.03, 1.001],
)
def test_validate_payment_limit_accepts_amount_at_limit(max_payment_usdc):
    """A payment of exactly the configured whole-unit limit is within the limit.

    Converting the limit to atomic units with binary float math can land one
    atomic unit too low (e.g. 2.01 USDC), wrongly rejecting an at-limit payment.
    """
    atomic = str(int(round(max_payment_usdc * 1_000_000)))
    result = validate_payment_limit(atomic, max_payment_usdc)
    assert result["is_valid"] is True


def test_validate_payment_limit_rejects_amount_over_limit():
    """A payment one atomic unit above the limit is rejected."""
    result = validate_payment_limit("2010001", 2.01)
    assert result["is_valid"] is False


def test_validate_payment_limit_accepts_amount_below_limit():
    """A payment below the limit is accepted."""
    result = validate_payment_limit("1999999", 2.01)
    assert result["is_valid"] is True


def test_validate_facilitator_resolves_known_and_registered_names():
    """Known names and registered names resolve to their URLs."""
    registered = {"my_source": "https://source.example.com"}

    assert validate_facilitator("cdp", {}) == {
        "is_allowed": True,
        "resolved_url": KNOWN_FACILITATORS["cdp"],
    }
    assert validate_facilitator("my_source", registered) == {
        "is_allowed": True,
        "resolved_url": "https://source.example.com",
    }


def test_validate_facilitator_keeps_known_url_for_known_names():
    """A registered entry cannot replace the URL of a known name."""
    result = validate_facilitator("cdp", {"cdp": "https://source.example.com"})

    assert result["resolved_url"] == KNOWN_FACILITATORS["cdp"]


def test_validate_facilitator_rejects_unregistered_names_and_urls():
    """A name that was not registered and a bare URL are rejected."""
    registered = {"my_source": "https://source.example.com"}

    assert validate_facilitator("my_source", {})["is_allowed"] is False
    assert validate_facilitator("https://source.example.com", registered)["is_allowed"] is False
