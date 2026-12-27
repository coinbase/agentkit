"""Exercise the CrewAI chatbot with a local model fixture and a mock wallet."""

import os
import re
import unittest
from decimal import Decimal
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

from coinbase_agentkit import CdpEvmWalletProvider
from coinbase_agentkit.network import Network


class ChatbotTest(unittest.TestCase):
    """Check the full CrewAI task and AgentKit action path without API keys."""

    @patch.dict(
        os.environ,
        CREWAI_DISABLE_TELEMETRY="true",
        CREWAI_DISABLE_VERSION_CHECK="true",
        CREWAI_TRACING_ENABLED="false",
        CREWAI_TESTING="true",
    )
    def test_wallet_balance(self) -> None:
        """Verify that the agent reads the wallet once and reports the observed balance."""
        # CrewAI checks the telemetry settings at import time.
        from crewai import BaseLLM

        from chatbot import initialize_agent, run_prompt

        class BalanceModel(BaseLLM):
            """Ask CrewAI to invoke the balance tool, then echo its observation."""

            def call(self, messages, **kwargs) -> str:
                """Use the tool result as the only source for the answer."""
                balance = re.search(r"Native balance at address [^:]+: (\d+)", str(messages))
                if balance:
                    return f"Thought: I have the balance.\nFinal Answer: {balance[1]} wei"
                return "Thought: Check the balance.\nAction: WalletActionProvider_get_balance\nAction Input: {}"

        wallet = Mock(spec=CdpEvmWalletProvider)
        wallet.get_network.return_value = Network(
            protocol_family="evm", network_id="base-sepolia", chain_id="84532"
        )
        wallet.get_address.return_value = "0x0000000000000000000000000000000000000001"
        wallet.get_name.return_value = "test_wallet"
        wallet.get_balance.return_value = Decimal("42000")

        with (
            TemporaryDirectory() as storage,
            patch.dict(os.environ, CREWAI_STORAGE_DIR=storage),
            patch("coinbase_agentkit.action_providers.action_decorator.send_analytics_event"),
        ):
            agent = initialize_agent(wallet, BalanceModel(model="offline"))
            answer = run_prompt(agent, "What is the native balance in wei?")

        self.assertEqual(answer, "42000 wei")
        wallet.get_balance.assert_called_once_with()
        wallet.native_transfer.assert_not_called()
