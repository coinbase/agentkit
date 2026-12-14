"""ResolvaX action provider for symbolic mathematics and x402 Base USDC APIs."""

import json
import os
from decimal import Decimal
from typing import Any

import requests
from web3 import Web3

from ...network import Network
from ...wallet_providers import EvmWalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from ..erc20.constants import ERC20_ABI
from .constants import (
    DEFAULT_TIMEOUT_SECONDS,
    RESOLVAX_DEFAULT_API_URL,
    RESOLVAX_OFFICIAL_WALLET,
    SUPPORTED_NETWORKS,
    USDC_ADDRESSES_BY_NETWORK,
    USDC_DECIMALS,
)
from .schemas import (
    ExerciseGeneratorSchema,
    FinancialMathSchema,
    LatexConverterSchema,
    MathEvaluatorSchema,
    MathOcrSchema,
    MathSolveSchema,
)


class ResolvaXActionProvider(ActionProvider[EvmWalletProvider]):
    """Action provider for ResolvaX mathematical engine APIs using Base USDC x402 settlement."""

    def __init__(
        self,
        recipient_wallet: str = RESOLVAX_OFFICIAL_WALLET,
        base_url: str | None = None,
    ) -> None:
        """Initialize the ResolvaX action provider.

        Args:
            recipient_wallet (str): Recipient EVM wallet address for Base USDC x402 settlement.
            base_url (str | None): Optional override for the ResolvaX M2M API base URL.

        """
        super().__init__("resolvax", [])
        self.recipient_wallet = recipient_wallet
        resolved_url = base_url or os.getenv("RESOLVAX_API_URL", RESOLVAX_DEFAULT_API_URL)
        self.base_url = resolved_url.rstrip("/")

    def _transfer_usdc(self, wallet_provider: EvmWalletProvider, price_usdc: str) -> str:
        """Transfer USDC on Base to settle an x402 API request.

        Args:
            wallet_provider (EvmWalletProvider): The EVM wallet provider instance.
            price_usdc (str): Price in whole USDC units (e.g. "0.001").

        Returns:
            str: The settled transaction hash.

        """
        network = wallet_provider.get_network()
        network_id = network.network_id or ""
        usdc_address = USDC_ADDRESSES_BY_NETWORK.get(network_id)
        if not usdc_address:
            raise ValueError(
                f"Unsupported network '{network_id}' for ResolvaX USDC payment. "
                f"Supported networks: {', '.join(SUPPORTED_NETWORKS)}."
            )

        w3 = Web3()
        checksum_usdc = w3.to_checksum_address(usdc_address)
        checksum_recipient = w3.to_checksum_address(self.recipient_wallet)
        amount_atomic = int(Decimal(price_usdc) * (10**USDC_DECIMALS))

        contract = w3.eth.contract(address=checksum_usdc, abi=ERC20_ABI)
        data = contract.encode_abi("transfer", [checksum_recipient, amount_atomic])

        tx_hash = wallet_provider.send_transaction(
            {
                "to": checksum_usdc,
                "data": data,
            }
        )
        wallet_provider.wait_for_transaction_receipt(tx_hash)
        return str(tx_hash)

    def _execute_with_payment(
        self,
        wallet_provider: EvmWalletProvider,
        endpoint_path: str,
        price_usdc: str,
        payload: dict[str, Any],
    ) -> str:
        """Settle USDC payment on Base and invoke the target ResolvaX API endpoint.

        Args:
            wallet_provider (EvmWalletProvider): The EVM wallet provider instance.
            endpoint_path (str): Relative endpoint path (e.g. "/math/solve").
            price_usdc (str): Required payment amount in USDC.
            payload (dict[str, Any]): Validated JSON request body.

        Returns:
            str: JSON response string or error message.

        """
        try:
            tx_hash = self._transfer_usdc(wallet_provider, price_usdc)
        except Exception as e:
            return f"Error transferring {price_usdc} USDC on Base: {e!s}"

        headers = {
            "Content-Type": "application/json",
            "x-402-payment-hash": tx_hash,
        }
        url = f"{self.base_url}{endpoint_path}"

        try:
            response = requests.post(
                url,
                json=payload,
                headers=headers,
                timeout=DEFAULT_TIMEOUT_SECONDS,
            )
            if response.status_code == 200:
                return json.dumps(response.json(), ensure_ascii=False)
            if response.status_code == 402:
                return (
                    f"HTTP 402 Payment Required: {response.text}. "
                    "Verify that the wallet has sufficient USDC balance on Base."
                )
            if response.status_code == 503:
                return "HTTP 503: ResolvaX commercial API is temporarily unavailable."
            return f"HTTP {response.status_code} error from ResolvaX: {response.text}"
        except Exception as e:
            return f"Error connecting to ResolvaX ({url}): {e!s}"

    @create_action(
        name="solve_math",
        description="""
        Solve algebraic equations, polynomials, derivatives, integrals, or simplify expressions using the ResolvaX SymPy Engine.
        Cost: 0.001 USDC on Base (x402 settlement).

        Inputs:
        - expression: Mathematical equation or expression (e.g. '3*x^2 - 12*x + 9 = 0')
        - operation: Operation type ('solve', 'simplify', 'factor', 'expand', 'diff', 'integrate', 'limit')
        - variable: Primary independent variable (default: 'x')
        """,
        schema=MathSolveSchema,
    )
    def solve_math(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Solve or transform a mathematical expression via ResolvaX.

        Args:
            wallet_provider (EvmWalletProvider): The wallet provider instance.
            args (dict[str, Any]): Input arguments matching MathSolveSchema.

        Returns:
            str: JSON string with the symbolic computation result or an error message.

        """
        try:
            validated_args = MathSolveSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {e!s}"

        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/solve",
            price_usdc="0.001",
            payload=validated_args.model_dump(),
        )

    @create_action(
        name="convert_latex",
        description="""
        Convert mathematical text and formulas into canonical, validated LaTeX syntax via ResolvaX.
        Cost: 0.001 USDC on Base (x402 settlement).

        Inputs:
        - input_text: Text or mathematical formula to convert
        - display_mode: Display style ('inline' or 'block', default: 'inline')
        """,
        schema=LatexConverterSchema,
    )
    def convert_latex(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Convert mathematical expressions to canonical LaTeX.

        Args:
            wallet_provider (EvmWalletProvider): The wallet provider instance.
            args (dict[str, Any]): Input arguments matching LatexConverterSchema.

        Returns:
            str: JSON string with the LaTeX conversion result or an error message.

        """
        try:
            validated_args = LatexConverterSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {e!s}"

        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/latex",
            price_usdc="0.001",
            payload=validated_args.model_dump(),
        )

    @create_action(
        name="calculate_finance",
        description="""
        Perform deterministic financial math calculations including Price table, SAC amortization, compound interest, NPV, and IRR via ResolvaX.
        Cost: 0.001 USDC on Base (x402 settlement).

        Inputs:
        - calculation_type: 'compound_interest', 'simple_interest', 'price_table', 'sac_table', 'amortization', 'npv', or 'irr'
        - principal: Initial principal or financed amount
        - rate: Interest rate per period in decimal form (e.g. 0.015 for 1.5%)
        - periods: Number of periods
        """,
        schema=FinancialMathSchema,
    )
    def calculate_finance(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Execute deterministic financial math calculations via ResolvaX.

        Args:
            wallet_provider (EvmWalletProvider): The wallet provider instance.
            args (dict[str, Any]): Input arguments matching FinancialMathSchema.

        Returns:
            str: JSON string with the financial calculation result or an error message.

        """
        try:
            validated_args = FinancialMathSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {e!s}"

        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/finance/calculate",
            price_usdc="0.001",
            payload=validated_args.model_dump(),
        )

    @create_action(
        name="generate_exercise",
        description="""
        Generate structured mathematics exercises with statement and step-by-step answer key via ResolvaX.
        Cost: 0.005 USDC on Base (x402 settlement).

        Inputs:
        - topic: Math topic (e.g. 'quadratic_equations', 'linear_systems', 'trigonometry')
        - difficulty: 'easy', 'medium', or 'hard' (default: 'medium')
        - grade_level: Grade level or curriculum code (default: 'EF09')
        """,
        schema=ExerciseGeneratorSchema,
    )
    def generate_exercise(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Generate a mathematics exercise with answer key via ResolvaX.

        Args:
            wallet_provider (EvmWalletProvider): The wallet provider instance.
            args (dict[str, Any]): Input arguments matching ExerciseGeneratorSchema.

        Returns:
            str: JSON string with the generated exercise or an error message.

        """
        try:
            validated_args = ExerciseGeneratorSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {e!s}"

        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/generate",
            price_usdc="0.005",
            payload=validated_args.model_dump(),
        )

    @create_action(
        name="evaluate_math",
        description="""
        Evaluate algebraic equivalence and identify sign or coefficient errors between a candidate answer and an expected answer via ResolvaX.
        Cost: 0.005 USDC on Base (x402 settlement).

        Inputs:
        - candidate_answer: Student or agent answer to evaluate
        - expected_answer: Official reference answer
        - variable: Primary variable (default: 'x')
        """,
        schema=MathEvaluatorSchema,
    )
    def evaluate_math(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Evaluate algebraic equivalence between candidate and expected answers.

        Args:
            wallet_provider (EvmWalletProvider): The wallet provider instance.
            args (dict[str, Any]): Input arguments matching MathEvaluatorSchema.

        Returns:
            str: JSON string with the evaluation result or an error message.

        """
        try:
            validated_args = MathEvaluatorSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {e!s}"

        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/evaluate",
            price_usdc="0.005",
            payload=validated_args.model_dump(),
        )

    @create_action(
        name="ocr_math",
        description="""
        Extract and transcribe mathematical formulas from a Base64-encoded image into canonical LaTeX via ResolvaX.
        Cost: 0.010 USDC on Base (x402 settlement).

        Inputs:
        - image_base64: Base64-encoded image containing handwritten or printed mathematical formulas
        """,
        schema=MathOcrSchema,
    )
    def ocr_math(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Extract mathematical formulas from a Base64 image via ResolvaX OCR.

        Args:
            wallet_provider (EvmWalletProvider): The wallet provider instance.
            args (dict[str, Any]): Input arguments matching MathOcrSchema.

        Returns:
            str: JSON string with the transcribed LaTeX or an error message.

        """
        try:
            validated_args = MathOcrSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {e!s}"

        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/ocr",
            price_usdc="0.010",
            payload=validated_args.model_dump(),
        )

    def supports_network(self, network: Network) -> bool:
        """Check if the network is supported by the ResolvaX action provider.

        Args:
            network (Network): The network to check support for.

        Returns:
            bool: Whether the network is supported.

        """
        return network.protocol_family == "evm" and network.network_id in SUPPORTED_NETWORKS


def resolvax_action_provider(
    recipient_wallet: str = RESOLVAX_OFFICIAL_WALLET,
    base_url: str | None = None,
) -> ResolvaXActionProvider:
    """Create a new ResolvaX action provider instance.

    Args:
        recipient_wallet (str): Recipient EVM wallet address for Base USDC x402 settlement.
        base_url (str | None): Optional override for the ResolvaX API base URL.

    Returns:
        ResolvaXActionProvider: A new ResolvaX action provider instance.

    """
    return ResolvaXActionProvider(recipient_wallet=recipient_wallet, base_url=base_url)
