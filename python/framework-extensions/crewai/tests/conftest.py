"""Configure pytest for the CrewAI extension test suite."""

import os

import pytest

# CrewAI checks this when the test modules first import it.
os.environ["CREWAI_DISABLE_TELEMETRY"] = "true"


@pytest.fixture(autouse=True)
def disable_analytics(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keep wallet creation and action invocation offline."""
    monkeypatch.setattr(
        "coinbase_agentkit.wallet_providers.wallet_provider.send_analytics_event",
        lambda event: None,
    )
    monkeypatch.setattr(
        "coinbase_agentkit.action_providers.action_decorator.send_analytics_event",
        lambda event: None,
    )
