"""Tests that Compound borrow/repay actions reject non-base assets."""

from decimal import Decimal
from unittest.mock import MagicMock, patch


def test_borrow_rejects_non_base_asset_before_transacting(compound_wallet, compound_provider):
    """A request to borrow WETH from a USDC market must not silently borrow USDC."""
    input_args = {"asset_id": "weth", "amount": "0.5"}

    with (
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.get_base_token_address",
            return_value="0xBaseToken",
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.format_amount_with_decimals",
            return_value=500_000_000_000_000_000,
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.get_health_ratio",
            side_effect=[Decimal("Infinity"), Decimal("2.0")],
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.get_health_ratio_after_borrow",
            return_value=Decimal("2.0"),
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.Web3"
        ) as mock_web3,
    ):
        fake_contract = MagicMock()
        fake_contract.encode_abi.return_value = "encoded_borrow_data"
        mock_web3.return_value.eth.contract.return_value = fake_contract

        result = compound_provider.borrow(compound_wallet, input_args)

    assert "Error: Cannot borrow weth" in result
    compound_wallet.send_transaction.assert_not_called()


def test_repay_rejects_non_base_asset_before_approving(compound_wallet, compound_provider):
    """A request to repay with WETH must not silently supply collateral instead of repaying debt."""
    input_args = {"asset_id": "weth", "amount": "0.5"}

    with (
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.get_base_token_address",
            return_value="0xBaseToken",
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.get_token_balance",
            return_value=500_000_000_000_000_000,
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.get_token_decimals",
            return_value=18,
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.format_amount_with_decimals",
            return_value=500_000_000_000_000_000,
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.get_health_ratio",
            side_effect=[Decimal("1.5"), Decimal("2.0")],
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.get_token_symbol",
            return_value="WETH",
        ),
        patch(
            "coinbase_agentkit.action_providers.compound.compound_action_provider.Web3"
        ) as mock_web3,
    ):
        fake_contract = MagicMock()
        fake_contract.encode_abi.return_value = "encoded_data"
        mock_web3.return_value.eth.contract.return_value = fake_contract

        result = compound_provider.repay(compound_wallet, input_args)

    assert "Error: Cannot repay weth" in result
    compound_wallet.send_transaction.assert_not_called()
