"""Test fixtures for ResolvaX action provider tests."""

from unittest.mock import Mock, patch

import pytest

from coinbase_agentkit.network import Network
from coinbase_agentkit.wallet_providers.evm_wallet_provider import EvmWalletProvider

MOCK_ADDRESS = "0x1234567890123456789012345678901234567890"
MOCK_TX_HASH = "0x" + "a" * 64


@pytest.fixture(autouse=True)
def mock_analytics():
    """Disable outbound analytics calls during unit tests."""
    with patch("coinbase_agentkit.action_providers.action_decorator.send_analytics_event"):
        yield


@pytest.fixture
def mock_wallet():
    """Create a mock EVM wallet provider on base-mainnet."""
    mock = Mock(spec=EvmWalletProvider)
    mock.get_address.return_value = MOCK_ADDRESS
    mock.get_name.return_value = "mock_evm_wallet"
    mock.get_network.return_value = Network(
        protocol_family="evm",
        network_id="base-mainnet",
        chain_id="8453",
    )
    mock.send_transaction.return_value = MOCK_TX_HASH
    mock.wait_for_transaction_receipt.return_value = {"status": 1}
    return mock
