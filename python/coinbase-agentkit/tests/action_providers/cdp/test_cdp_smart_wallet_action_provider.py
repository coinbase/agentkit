"""Tests for CDP Smart Wallet action provider."""

import importlib
import json
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, Mock, patch

import pytest

from coinbase_agentkit.action_providers.cdp.cdp_smart_wallet_action_provider import (
    CdpSmartWalletActionProvider,
    cdp_smart_wallet_action_provider,
)
from coinbase_agentkit.action_providers.cdp.schemas import SwapSchema
from coinbase_agentkit.network import Network

# Mock constants
MOCK_ETH_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
MOCK_USDC_ADDRESS = (
    "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"  # lowercase to match schema validation
)
MOCK_WALLET_ADDRESS = "0x1234567890123456789012345678901234567890"
MOCK_SWAP_USER_OP_HASH = "0xswap789"
MOCK_APPROVAL_TX_HASH = "0xapproval123"
MOCK_PAYMASTER_URL = "https://paymaster.example.com"


@pytest.fixture
def mock_cdp_client():
    """Create a mock CDP client."""
    client = Mock()
    client.__aenter__ = AsyncMock(return_value=client)
    client.__aexit__ = AsyncMock(return_value=None)

    # Mock EVM methods
    client.evm = Mock()
    client.evm.get_swap_price = AsyncMock()
    client.evm.get_account = AsyncMock()
    client.evm.send_transaction = AsyncMock()
    client.evm.wait_for_transaction_receipt = AsyncMock()

    return client


@pytest.fixture
def mock_smart_wallet_provider():
    """Create a mock Smart Wallet provider."""
    provider = Mock()
    provider.get_address.return_value = MOCK_WALLET_ADDRESS
    provider.get_client.return_value = Mock()
    provider._get_cdp_sdk_network.return_value = "base"
    provider.wait_for_transaction_receipt = Mock()
    provider.send_transaction = Mock()
    provider._paymaster_url = MOCK_PAYMASTER_URL
    provider._get_smart_account = AsyncMock()
    provider._web3 = Mock()

    # Mock CDP server account (not eth_account.Account)
    provider._owner = Mock()  # This should NOT be an eth_account.Account instance

    # Mock web3 contract calls for token details - need to handle different tokens
    def mock_contract_side_effect(address, abi):
        mock_contract = Mock()
        # Return different values based on the address
        if address.lower() == MOCK_USDC_ADDRESS:
            mock_contract.functions.decimals.return_value.call.return_value = 6
            mock_contract.functions.name.return_value.call.return_value = "USDC"
        else:  # Default to ETH
            mock_contract.functions.decimals.return_value.call.return_value = 18
            mock_contract.functions.name.return_value.call.return_value = "ETH"
        return mock_contract

    provider._web3.eth.contract.side_effect = mock_contract_side_effect

    return provider


@pytest.fixture
def mock_smart_account():
    """Create a mock CDP smart account."""
    account = Mock()
    account.quote_swap = AsyncMock()
    account.wait_for_user_operation = AsyncMock()
    return account


@pytest.fixture
def mock_swap_quote():
    """Create a mock swap quote."""
    quote = Mock()
    quote.liquidity_available = True
    quote.issues = None
    quote.to_amount = "990000000000000000"  # 0.99 ETH
    quote.min_to_amount = "980000000000000000"  # 0.98 ETH
    quote.execute = AsyncMock()
    return quote


@pytest.fixture
def action_provider():
    """Create a CDP Smart Wallet action provider instance."""
    return CdpSmartWalletActionProvider()


class TestCdpSmartWalletActionProvider:
    """Test cases for CDP Smart Wallet Action Provider."""

    def test_provider_initializes(self):
        """Test provider initializes correctly."""
        provider = cdp_smart_wallet_action_provider()
        assert isinstance(provider, CdpSmartWalletActionProvider)
        assert provider.name == "cdp_smart_wallet"

    def test_supports_network(self, action_provider):
        """Test network support returns True for all networks."""
        # Test EVM networks
        evm_network = Network(protocol_family="evm", network_id="base-mainnet")
        assert action_provider.supports_network(evm_network) is True

        # Test non-EVM networks
        svm_network = Network(protocol_family="svm", network_id="solana-devnet")
        assert action_provider.supports_network(svm_network) is True

    def test_get_cdp_sdk_network_mapping(self, action_provider):
        """Test CDP SDK network mapping."""
        assert action_provider._get_cdp_sdk_network("base-mainnet") == "base"
        assert action_provider._get_cdp_sdk_network("base-sepolia") == "base-sepolia"

        with pytest.raises(ValueError, match="Unsupported network for smart wallets"):
            action_provider._get_cdp_sdk_network("ethereum-mainnet")

    @patch("coinbase_agentkit.action_providers.cdp.swap_utils.get_token_details")
    @patch("asyncio.get_event_loop")
    def test_get_swap_price_base_mainnet(
        self,
        mock_get_event_loop,
        mock_get_token_details,
        action_provider,
        mock_smart_wallet_provider,
        mock_cdp_client,
    ):
        """Test get_swap_price on base-mainnet."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-mainnet"
        )
        mock_smart_wallet_provider.get_client.return_value = mock_cdp_client

        mock_get_token_details.return_value = {
            "from_token_decimals": 18,
            "to_token_decimals": 6,
            "from_token_name": "ETH",
            "to_token_name": "USDC",
        }

        mock_swap_price = Mock()
        mock_swap_price.to_amount = "990000"  # 0.99 USDC
        mock_cdp_client.evm.get_swap_price.return_value = mock_swap_price

        # Mock the event loop
        mock_loop = Mock()
        mock_loop.run_until_complete.return_value = mock_swap_price
        mock_get_event_loop.return_value = mock_loop

        args = {
            "from_token": MOCK_ETH_ADDRESS,
            "to_token": MOCK_USDC_ADDRESS,
            "from_amount": "0.1",
            "slippage_bps": 100,
        }

        # Execute
        result = action_provider.get_swap_price(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is True
        assert parsed_result["fromAmount"] == "0.1"
        assert parsed_result["fromTokenName"] == "ETH"
        assert parsed_result["toTokenName"] == "USDC"
        assert parsed_result["slippageBps"] == 100

    @patch("coinbase_agentkit.action_providers.cdp.swap_utils.get_token_details")
    @patch("asyncio.get_event_loop")
    def test_get_swap_price_base_sepolia(
        self,
        mock_get_event_loop,
        mock_get_token_details,
        action_provider,
        mock_smart_wallet_provider,
        mock_cdp_client,
    ):
        """Test get_swap_price on base-sepolia."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-sepolia"
        )
        mock_smart_wallet_provider.get_client.return_value = mock_cdp_client

        mock_get_token_details.return_value = {
            "from_token_decimals": 18,
            "to_token_decimals": 6,
            "from_token_name": "ETH",
            "to_token_name": "USDC",
        }

        mock_swap_price = Mock()
        mock_swap_price.to_amount = "990000"
        mock_cdp_client.evm.get_swap_price.return_value = mock_swap_price

        # Mock the event loop
        mock_loop = Mock()
        mock_loop.run_until_complete.return_value = mock_swap_price
        mock_get_event_loop.return_value = mock_loop

        args = {"from_token": MOCK_ETH_ADDRESS, "to_token": MOCK_USDC_ADDRESS, "from_amount": "0.1"}

        # Execute
        result = action_provider.get_swap_price(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is True

    def test_get_swap_price_unsupported_network(self, action_provider, mock_smart_wallet_provider):
        """Test get_swap_price returns error for unsupported networks."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="ethereum-mainnet"
        )

        args = {"from_token": MOCK_ETH_ADDRESS, "to_token": MOCK_USDC_ADDRESS, "from_amount": "0.1"}

        # Execute
        result = action_provider.get_swap_price(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is False
        assert (
            "CDP Swap API for smart wallets is currently only supported on Base networks"
            in parsed_result["error"]
        )

    @patch("coinbase_agentkit.action_providers.cdp.swap_utils.get_token_details")
    def test_get_swap_price_api_error(
        self, mock_get_token_details, action_provider, mock_smart_wallet_provider, mock_cdp_client
    ):
        """Test get_swap_price handles API errors."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-mainnet"
        )
        mock_smart_wallet_provider.get_client.return_value = mock_cdp_client

        mock_get_token_details.return_value = {
            "from_token_decimals": 18,
            "to_token_decimals": 6,
            "from_token_name": "ETH",
            "to_token_name": "USDC",
        }

        mock_cdp_client.evm.get_swap_price.side_effect = Exception("API Error")

        args = {"from_token": MOCK_ETH_ADDRESS, "to_token": MOCK_USDC_ADDRESS, "from_amount": "0.1"}

        # Execute
        result = action_provider.get_swap_price(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is False
        assert "Error fetching swap price: API Error" in parsed_result["error"]

    def test_swap_no_owner_error(self, action_provider):
        """Test swap returns error when owner is missing."""
        # Setup mock wallet provider without _owner attribute
        mock_wallet_provider = Mock()
        mock_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-mainnet"
        )
        # Don't set _owner attribute
        del mock_wallet_provider._owner

        args = {"from_token": MOCK_ETH_ADDRESS, "to_token": MOCK_USDC_ADDRESS, "from_amount": "0.1"}

        # Execute
        result = action_provider.swap(mock_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is False
        assert "Smart wallet owner account is not a CDP server account" in parsed_result["error"]

    @patch("coinbase_agentkit.action_providers.cdp.swap_utils.get_token_details")
    @patch("asyncio.get_event_loop")
    def test_swap_successful_execution(
        self,
        mock_get_event_loop,
        mock_get_token_details,
        action_provider,
        mock_smart_wallet_provider,
        mock_cdp_client,
        mock_smart_account,
        mock_swap_quote,
    ):
        """Test successful swap execution."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-mainnet"
        )
        mock_smart_wallet_provider.get_client.return_value = mock_cdp_client
        mock_smart_wallet_provider._get_smart_account.return_value = mock_smart_account

        mock_get_token_details.return_value = {
            "from_token_decimals": 18,
            "to_token_decimals": 6,
            "from_token_name": "ETH",
            "to_token_name": "USDC",
        }

        mock_smart_account.quote_swap.return_value = mock_swap_quote

        mock_swap_result = Mock()
        mock_swap_result.user_op_hash = MOCK_SWAP_USER_OP_HASH
        mock_swap_quote.execute.return_value = mock_swap_result

        # Mock user operation receipt
        mock_receipt = Mock()
        mock_receipt.status = "complete"
        mock_smart_account.wait_for_user_operation.return_value = mock_receipt

        # Mock the event loop
        mock_loop = Mock()

        # The actual result that gets returned from the async function
        async_result = {
            "success": True,
            "transactionHash": MOCK_SWAP_USER_OP_HASH,
            "fromAmount": "0.1",
            "fromTokenName": "ETH",
            "fromToken": MOCK_ETH_ADDRESS,
            "toAmount": "0.99",
            "minToAmount": "0.98",
            "toTokenName": "USDC",
            "toToken": MOCK_USDC_ADDRESS,
            "slippageBps": 100,
            "network": "base-mainnet",
        }
        mock_loop.run_until_complete.return_value = async_result
        mock_get_event_loop.return_value = mock_loop

        args = {
            "from_token": MOCK_ETH_ADDRESS,
            "to_token": MOCK_USDC_ADDRESS,
            "from_amount": "0.1",
            "slippage_bps": 100,
        }

        # Execute
        result = action_provider.swap(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is True
        assert parsed_result["transactionHash"] == MOCK_SWAP_USER_OP_HASH
        assert parsed_result["fromAmount"] == "0.1"
        assert parsed_result["fromTokenName"] == "ETH"
        assert parsed_result["toTokenName"] == "USDC"

    def test_swap_unsupported_network(self, action_provider, mock_smart_wallet_provider):
        """Test swap returns error for unsupported networks."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="ethereum-mainnet"
        )

        args = {"from_token": MOCK_ETH_ADDRESS, "to_token": MOCK_USDC_ADDRESS, "from_amount": "0.1"}

        # Execute
        result = action_provider.swap(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is False
        assert (
            "CDP Swap API for smart wallets is currently only supported on Base networks"
            in parsed_result["error"]
        )

    @patch("coinbase_agentkit.action_providers.cdp.swap_utils.get_token_details")
    def test_swap_no_liquidity_available(
        self,
        mock_get_token_details,
        action_provider,
        mock_smart_wallet_provider,
        mock_cdp_client,
        mock_smart_account,
        mock_swap_quote,
    ):
        """Test swap returns error when liquidity is not available."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-mainnet"
        )
        mock_smart_wallet_provider.get_client.return_value = mock_cdp_client
        mock_smart_wallet_provider._get_smart_account.return_value = mock_smart_account

        mock_get_token_details.return_value = {
            "from_token_decimals": 18,
            "to_token_decimals": 6,
            "from_token_name": "ETH",
            "to_token_name": "USDC",
        }

        mock_swap_quote.liquidity_available = False
        mock_smart_account.quote_swap.return_value = mock_swap_quote

        args = {"from_token": MOCK_ETH_ADDRESS, "to_token": MOCK_USDC_ADDRESS, "from_amount": "0.1"}

        # Execute
        result = action_provider.swap(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is False
        assert "No liquidity available to swap" in parsed_result["error"]

    @patch("coinbase_agentkit.action_providers.cdp.swap_utils.get_token_details")
    def test_swap_insufficient_balance(
        self,
        mock_get_token_details,
        action_provider,
        mock_smart_wallet_provider,
        mock_cdp_client,
        mock_smart_account,
        mock_swap_quote,
    ):
        """Test swap returns error when balance is insufficient."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-mainnet"
        )
        mock_smart_wallet_provider.get_client.return_value = mock_cdp_client
        mock_smart_wallet_provider._get_smart_account.return_value = mock_smart_account

        mock_get_token_details.return_value = {
            "from_token_decimals": 18,
            "to_token_decimals": 6,
            "from_token_name": "ETH",
            "to_token_name": "USDC",
        }

        # Mock insufficient balance
        mock_balance_issue = Mock()
        mock_balance_issue.current_balance = "50000000000000000"  # 0.05 ETH
        mock_issues = Mock()
        mock_issues.balance = mock_balance_issue
        mock_swap_quote.issues = mock_issues
        mock_smart_account.quote_swap.return_value = mock_swap_quote

        args = {"from_token": MOCK_ETH_ADDRESS, "to_token": MOCK_USDC_ADDRESS, "from_amount": "0.1"}

        # Execute
        result = action_provider.swap(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is False
        assert "Balance is not enough to perform swap" in parsed_result["error"]
        assert "but only have 0.05 ETH" in parsed_result["error"]

    @patch("coinbase_agentkit.action_providers.cdp.swap_utils.get_token_details")
    @patch("web3.Web3")
    @patch("asyncio.get_event_loop")
    def test_swap_with_approval_transaction(
        self,
        mock_get_event_loop,
        mock_web3,
        mock_get_token_details,
        action_provider,
        mock_smart_wallet_provider,
        mock_cdp_client,
        mock_smart_account,
        mock_swap_quote,
    ):
        """Test swap handles approval transaction when allowance is insufficient."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-mainnet"
        )
        mock_smart_wallet_provider.get_client.return_value = mock_cdp_client
        mock_smart_wallet_provider._get_smart_account.return_value = mock_smart_account
        mock_smart_wallet_provider.send_transaction.return_value = MOCK_APPROVAL_TX_HASH
        mock_smart_wallet_provider.wait_for_transaction_receipt.return_value = Mock(
            status="complete"
        )

        mock_get_token_details.return_value = {
            "from_token_decimals": 6,  # USDC decimals
            "to_token_decimals": 18,  # ETH decimals
            "from_token_name": "USDC",
            "to_token_name": "ETH",
        }

        # Mock Web3 contract for approval
        mock_contract = Mock()
        mock_contract.encodeABI.return_value = "0xapprovaldata"
        mock_web3_instance = Mock()
        mock_web3_instance.eth.contract.return_value = mock_contract
        mock_web3.return_value = mock_web3_instance

        # Mock allowance issue
        mock_allowance_issue = Mock()
        mock_allowance_issue.required_allowance = "100000000000000000"
        mock_allowance_issue.current_allowance = "0"
        mock_issues = Mock()
        mock_issues.allowance = mock_allowance_issue
        mock_swap_quote.issues = mock_issues
        mock_smart_account.quote_swap.return_value = mock_swap_quote

        mock_swap_result = Mock()
        mock_swap_result.user_op_hash = MOCK_SWAP_USER_OP_HASH
        mock_swap_quote.execute.return_value = mock_swap_result

        # Mock user operation receipt
        mock_receipt = Mock()
        mock_receipt.status = "complete"
        mock_smart_account.wait_for_user_operation.return_value = mock_receipt

        # Mock the event loop
        mock_loop = Mock()
        async_result = {
            "success": True,
            "transactionHash": MOCK_SWAP_USER_OP_HASH,
            "approvalTxHash": MOCK_APPROVAL_TX_HASH,
            "fromAmount": "100",
            "fromTokenName": "USDC",
            "fromToken": MOCK_USDC_ADDRESS,
            "toAmount": "0.04",  # Some ETH amount
            "minToAmount": "0.039",
            "toTokenName": "ETH",
            "toToken": MOCK_ETH_ADDRESS,
            "slippageBps": 100,
            "network": "base-mainnet",
        }
        mock_loop.run_until_complete.return_value = async_result
        mock_get_event_loop.return_value = mock_loop

        args = {
            "from_token": MOCK_USDC_ADDRESS,  # Using USDC to trigger approval
            "to_token": MOCK_ETH_ADDRESS,
            "from_amount": "100",
        }

        # Execute
        result = action_provider.swap(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is True
        assert parsed_result["approvalTxHash"] == MOCK_APPROVAL_TX_HASH
        assert parsed_result["transactionHash"] == MOCK_SWAP_USER_OP_HASH

    @patch("coinbase_agentkit.action_providers.cdp.swap_utils.get_token_details")
    def test_swap_execution_error(
        self,
        mock_get_token_details,
        action_provider,
        mock_smart_wallet_provider,
        mock_cdp_client,
        mock_smart_account,
        mock_swap_quote,
    ):
        """Test swap handles execution errors."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-mainnet"
        )
        mock_smart_wallet_provider.get_client.return_value = mock_cdp_client
        mock_smart_wallet_provider._get_smart_account.return_value = mock_smart_account

        mock_get_token_details.return_value = {
            "from_token_decimals": 18,
            "to_token_decimals": 6,
            "from_token_name": "ETH",
            "to_token_name": "USDC",
        }

        mock_smart_account.quote_swap.return_value = mock_swap_quote
        mock_swap_quote.execute.side_effect = Exception("Swap execution failed")

        args = {"from_token": MOCK_ETH_ADDRESS, "to_token": MOCK_USDC_ADDRESS, "from_amount": "0.1"}

        # Execute
        result = action_provider.swap(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is False
        assert "Swap failed: Swap execution failed" in parsed_result["error"]

    @patch("coinbase_agentkit.action_providers.cdp.swap_utils.get_token_details")
    def test_swap_user_operation_reverted(
        self,
        mock_get_token_details,
        action_provider,
        mock_smart_wallet_provider,
        mock_cdp_client,
        mock_smart_account,
        mock_swap_quote,
    ):
        """Test swap handles user operation revert."""
        # Setup
        mock_smart_wallet_provider.get_network.return_value = Network(
            protocol_family="evm", network_id="base-mainnet"
        )
        mock_smart_wallet_provider.get_client.return_value = mock_cdp_client
        mock_smart_wallet_provider._get_smart_account.return_value = mock_smart_account

        mock_get_token_details.return_value = {
            "from_token_decimals": 18,
            "to_token_decimals": 6,
            "from_token_name": "ETH",
            "to_token_name": "USDC",
        }

        mock_smart_account.quote_swap.return_value = mock_swap_quote

        mock_swap_result = Mock()
        mock_swap_result.user_op_hash = MOCK_SWAP_USER_OP_HASH
        mock_swap_quote.execute.return_value = mock_swap_result

        # Mock failed user operation receipt
        mock_receipt = Mock()
        mock_receipt.status = "failed"
        mock_smart_account.wait_for_user_operation.return_value = mock_receipt

        args = {"from_token": MOCK_ETH_ADDRESS, "to_token": MOCK_USDC_ADDRESS, "from_amount": "0.1"}

        # Execute
        result = action_provider.swap(mock_smart_wallet_provider, args)
        parsed_result = json.loads(result)

        # Verify
        assert parsed_result["success"] is False
        assert "Swap transaction reverted" in parsed_result["error"]


class TestSwapSchemaForSmartWallet:
    """Test cases for SwapSchema validation with smart wallet."""

    def test_swap_schema_valid_input(self):
        """Test SwapSchema validates correct input."""
        valid_input = {
            "from_token": MOCK_ETH_ADDRESS,
            "to_token": MOCK_USDC_ADDRESS,
            "from_amount": "0.1",
        }

        schema = SwapSchema(**valid_input)
        assert schema.from_token == MOCK_ETH_ADDRESS
        assert schema.to_token == MOCK_USDC_ADDRESS
        assert schema.from_amount == "0.1"
        assert schema.slippage_bps == 100  # Default value

    def test_swap_schema_with_optional_slippage(self):
        """Test SwapSchema validates input with optional slippageBps."""
        valid_input = {
            "from_token": MOCK_USDC_ADDRESS,
            "to_token": MOCK_ETH_ADDRESS,
            "from_amount": "100",
            "slippage_bps": 50,
        }

        schema = SwapSchema(**valid_input)
        assert schema.slippage_bps == 50

    def test_swap_schema_invalid_missing_fields(self):
        """Test SwapSchema fails validation when missing required fields."""
        invalid_input = {
            "from_token": MOCK_ETH_ADDRESS,
            # missing to_token and from_amount
        }

        with pytest.raises(ValueError):
            SwapSchema(**invalid_input)

    def test_swap_schema_invalid_token_address(self):
        """Test SwapSchema fails validation with invalid token address."""
        invalid_input = {
            "from_token": "not-an-address",
            "to_token": MOCK_USDC_ADDRESS,
            "from_amount": "0.1",
        }

        with pytest.raises(ValueError, match="Invalid Ethereum address format"):
            SwapSchema(**invalid_input)

    def test_swap_schema_invalid_amount(self):
        """Test SwapSchema fails validation with invalid amount."""
        invalid_input = {
            "from_token": MOCK_ETH_ADDRESS,
            "to_token": MOCK_USDC_ADDRESS,
            "from_amount": "-1.0",
        }

        with pytest.raises(ValueError, match="Amount must be greater than 0"):
            SwapSchema(**invalid_input)

    def test_swap_schema_invalid_slippage_range(self):
        """Test SwapSchema fails validation with slippage out of range."""
        invalid_input = {
            "from_token": MOCK_ETH_ADDRESS,
            "to_token": MOCK_USDC_ADDRESS,
            "from_amount": "0.1",
            "slippage_bps": 20000,  # > 10000
        }

        with pytest.raises(ValueError):
            SwapSchema(**invalid_input)


# Regression tests for the Permit2 approval receipt check (coinbase/agentkit#1592). Unlike the
# mocked-loop test above, these run the swap coroutine, so the receipt check actually executes.

A1_FROM_TOKEN = "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"
A1_TO_TOKEN = "0x4200000000000000000000000000000000000006"


def _a1_provider_with(receipt_status):
    """Build a smart-wallet provider whose approval receipt carries `receipt_status`."""
    wallet = Mock()
    wallet.get_network.return_value = Network(protocol_family="evm", network_id="base-mainnet")
    wallet.send_transaction.return_value = "0xapproval"
    wallet.wait_for_transaction_receipt.return_value = Mock(status=receipt_status)
    wallet._paymaster_url = None

    # A quote that reports an allowance issue, so the approval branch is taken.
    quote = Mock()
    quote.liquidity_available = True
    issues = Mock(spec=["allowance"])  # spec so hasattr(issues, "balance") is False
    issues.allowance = Mock(required_allowance="1", current_allowance="0")
    quote.issues = issues
    quote.execute = AsyncMock(return_value=Mock(user_op_hash="0xuserop"))

    smart_account = Mock()
    smart_account.quote_swap = AsyncMock(return_value=quote)
    # The user-operation receipt genuinely is a string status; only the approval
    # receipt above comes from web3.py.
    smart_account.wait_for_user_operation = AsyncMock(return_value=Mock(status="complete"))
    wallet._get_smart_account = AsyncMock(return_value=smart_account)

    @asynccontextmanager
    async def _client(*_a, **_k):
        yield Mock()

    wallet.get_client.return_value = _client()
    return wallet


def _a1_run_swap(wallet):
    provider = CdpSmartWalletActionProvider()
    with (
        patch.object(provider, "_get_client", return_value=wallet.get_client.return_value),
        patch.object(
            importlib.import_module(
                "coinbase_agentkit.action_providers.cdp.cdp_smart_wallet_action_provider"
            ),
            "get_token_details",
            return_value={
                "from_token_decimals": 6,
                "to_token_decimals": 18,
                "from_token_name": "USDC",
                "to_token_name": "WETH",
            },
        ),
        patch.object(
            importlib.import_module(
                "coinbase_agentkit.action_providers.cdp.cdp_smart_wallet_action_provider"
            ),
            "Web3",
        ) as web3,
    ):
        web3.return_value.eth.contract.return_value.encodeABI.return_value = "0xdata"
        return provider.swap(
            wallet,
            {
                "from_token": A1_FROM_TOKEN,
                "to_token": A1_TO_TOKEN,
                "from_amount": "1",
                "slippage_bps": 100,
            },
        )


def test_swap_approval_accepts_integer_receipt_status():
    """web3.py approval receipts carry status 1 on success; that must not read as a failure."""
    result = _a1_run_swap(_a1_provider_with(1))
    assert "Approval transaction failed" not in str(result)


def test_swap_approval_rejects_reverted_receipt():
    """Stop the swap when the approval receipt has status 0 (reverted)."""
    result = _a1_run_swap(_a1_provider_with(0))
    assert "Approval transaction failed" in str(result)


def test_swap_approval_still_accepts_string_status():
    """The string form the code was written for keeps working."""
    result = _a1_run_swap(_a1_provider_with("complete"))
    assert "Approval transaction failed" not in str(result)
