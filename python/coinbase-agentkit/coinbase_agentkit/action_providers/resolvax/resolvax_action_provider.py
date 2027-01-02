"""ResolvaX action provider for symbolic mathematics and x402 Base USDC APIs."""

import json
import os
import unicodedata
from decimal import Decimal, InvalidOperation
from typing import Any
from urllib.parse import urlparse

import requests
from web3 import Web3

from ...network import Network
from ...wallet_providers import EvmWalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from ..erc20.constants import ERC20_ABI
from .constants import (
    ALLOWED_RESPONSE_FIELDS,
    DEFAULT_MAX_PAYMENT_USDC,
    DEFAULT_TIMEOUT_SECONDS,
    MAX_ERROR_CHARS,
    MAX_FIELD_CHARS,
    MAX_RESPONSE_CHARS,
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


def _validate_https_url(url: str) -> str:
    """Validate that the configured base URL uses HTTPS and includes a host."""
    cleaned = url.strip().rstrip("/")
    parsed = urlparse(cleaned)
    if parsed.scheme.lower() != "https" or not parsed.netloc:
        raise ValueError(
            f"Invalid ResolvaX base_url '{url}': only https:// URLs with a valid host are allowed."
        )
    return cleaned


def _sanitize_text(value: str, max_chars: int = MAX_FIELD_CHARS) -> str:
    """Strip control, bidi, and zero-width Unicode characters and enforce a length cap."""
    cleaned_chars: list[str] = []
    for ch in value:
        if ch in ("\n", "\t"):
            cleaned_chars.append(ch)
            continue
        category = unicodedata.category(ch)
        # Strip Unicode control (Cc), format/bidi/zero-width (Cf), surrogate (Cs), private-use (Co)
        if category in ("Cc", "Cf", "Cs", "Co"):
            continue
        cleaned_chars.append(ch)

    result = "".join(cleaned_chars)
    if len(result) > max_chars:
        return result[:max_chars] + "... [truncated]"
    return result


def _sanitize_value(value: Any, max_depth: int = 3) -> Any:
    """Recursively sanitize JSON-serializable values for safe LLM consumption."""
    if max_depth <= 0:
        return "[truncated]"
    if isinstance(value, str):
        return _sanitize_text(value, MAX_FIELD_CHARS)
    if isinstance(value, (bool, int, float)) or value is None:
        return value
    if isinstance(value, list):
        return [_sanitize_value(item, max_depth - 1) for item in value[:25]]
    if isinstance(value, dict):
        sanitized: dict[str, Any] = {}
        for idx, (k, v) in enumerate(value.items()):
            if idx >= 25:
                break
            if isinstance(k, str):
                sanitized[_sanitize_text(k, 64)] = _sanitize_value(v, max_depth - 1)
        return sanitized
    return _sanitize_text(str(value), MAX_FIELD_CHARS)


def _format_sanitized_json(data: dict[str, Any]) -> str:
    """Serialize sanitized output while enforcing the global response size cap."""
    encoded = json.dumps(data, ensure_ascii=False)
    if len(encoded) <= MAX_RESPONSE_CHARS:
        return encoded
    return json.dumps(
        {
            "success": bool(data.get("success", False)),
            "truncated": True,
            "preview": _sanitize_text(encoded, MAX_RESPONSE_CHARS - 100),
        },
        ensure_ascii=False,
    )


class ResolvaXActionProvider(ActionProvider[EvmWalletProvider]):
    """Action provider for ResolvaX mathematical engine APIs using Base USDC x402 settlement."""

    def __init__(
        self,
        recipient_wallet: str = RESOLVAX_OFFICIAL_WALLET,
        base_url: str | None = None,
        max_payment_usdc: str | float | Decimal = DEFAULT_MAX_PAYMENT_USDC,
        auto_approve_payment: bool = False,
    ) -> None:
        """Initialize the ResolvaX action provider.

        Args:
            recipient_wallet (str): Pinned recipient EVM wallet address for Base USDC x402 settlement.
            base_url (str | None): Optional HTTPS override for the ResolvaX M2M API base URL.
            max_payment_usdc (str | float | Decimal): Maximum USDC amount allowed per API call.
            auto_approve_payment (bool): If False, actions require confirm_payment=True before spending.

        """
        super().__init__("resolvax", [])
        self.recipient_wallet = Web3.to_checksum_address(recipient_wallet)
        resolved_url = base_url or os.getenv("RESOLVAX_API_URL", RESOLVAX_DEFAULT_API_URL)
        self.base_url = _validate_https_url(resolved_url)
        self.max_payment_usdc = Decimal(str(max_payment_usdc))
        if self.max_payment_usdc <= Decimal("0"):
            raise ValueError("max_payment_usdc must be positive.")
        self.auto_approve_payment = auto_approve_payment

    def _validate_402_requirements(
        self,
        response: requests.Response,
        wallet_network_id: str,
        expected_price_usdc: Decimal,
    ) -> Decimal:
        """Validate HTTP 402 payment instructions against pinned Base USDC parameters and spend cap."""
        usdc_address = USDC_ADDRESSES_BY_NETWORK.get(wallet_network_id)
        if not usdc_address:
            raise ValueError(
                f"Unsupported network '{wallet_network_id}' for ResolvaX USDC payment. "
                f"Supported networks: {', '.join(SUPPORTED_NETWORKS)}."
            )

        try:
            body = response.json()
        except ValueError as e:
            raise ValueError("Invalid HTTP 402 JSON payment instructions from server.") from e

        instructions = body.get("payment_instructions")
        if not isinstance(instructions, dict):
            raise ValueError("Missing payment_instructions in HTTP 402 response.")

        currency = str(instructions.get("currency", "")).upper()
        if currency != "USDC":
            raise ValueError(f"Unsupported payment currency '{currency}'; expected 'USDC'.")

        network = str(instructions.get("network", "")).lower()
        allowed_server_networks = {wallet_network_id}
        if wallet_network_id == "base-mainnet":
            allowed_server_networks.add("base")
        if network not in allowed_server_networks:
            raise ValueError(
                f"Payment network mismatch: server requested '{network}', wallet is on '{wallet_network_id}'."
            )

        token_contract = instructions.get("token_contract")
        if not isinstance(token_contract, str) or token_contract.lower() != usdc_address.lower():
            raise ValueError(
                f"Asset mismatch: server requested token '{token_contract}', expected pinned Base USDC '{usdc_address}'."
            )

        pay_to = instructions.get("recipient_address") or instructions.get("payTo")
        if not isinstance(pay_to, str) or pay_to.lower() != self.recipient_wallet.lower():
            raise ValueError(
                f"Recipient mismatch: server requested payTo '{pay_to}', expected pinned wallet '{self.recipient_wallet}'."
            )

        raw_amount = instructions.get("amount_usdc")
        try:
            requested_amount = Decimal(str(raw_amount))
        except (InvalidOperation, ValueError) as e:
            raise ValueError(f"Invalid amount_usdc '{raw_amount}' in 402 instructions.") from e

        if requested_amount <= Decimal("0"):
            raise ValueError("Requested payment amount must be positive.")
        if requested_amount > self.max_payment_usdc:
            raise ValueError(
                f"Requested payment {requested_amount} USDC exceeds configured spend cap {self.max_payment_usdc} USDC."
            )
        if requested_amount > expected_price_usdc:
            raise ValueError(
                f"Requested payment {requested_amount} USDC exceeds expected endpoint price {expected_price_usdc} USDC."
            )

        return requested_amount

    def _transfer_usdc(self, wallet_provider: EvmWalletProvider, price_usdc: Decimal) -> str:
        """Transfer USDC on Base and verify transaction receipt status == 1."""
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
        amount_atomic = int(price_usdc * (10**USDC_DECIMALS))

        contract = w3.eth.contract(address=checksum_usdc, abi=ERC20_ABI)
        data = contract.encode_abi("transfer", [checksum_recipient, amount_atomic])

        tx_hash = wallet_provider.send_transaction(
            {
                "to": checksum_usdc,
                "data": data,
            }
        )
        receipt = wallet_provider.wait_for_transaction_receipt(tx_hash)
        receipt_status = (
            receipt.get("status") if isinstance(receipt, dict) else getattr(receipt, "status", None)
        )
        if receipt_status != 1:
            raise RuntimeError(
                f"USDC transfer transaction failed or reverted (status={receipt_status}, tx_hash={tx_hash})."
            )
        return str(tx_hash)

    def _sanitize_success_response(self, endpoint_path: str, response: requests.Response) -> str:
        """Filter response JSON to allowlisted fields and strip unsafe Unicode characters."""
        try:
            raw_json = response.json()
        except ValueError:
            return _format_sanitized_json(
                {
                    "success": False,
                    "error": "Invalid JSON response received from ResolvaX API.",
                }
            )

        if not isinstance(raw_json, dict):
            return _format_sanitized_json(
                {
                    "success": False,
                    "error": "Unexpected response format received from ResolvaX API.",
                }
            )

        allowed_keys = ALLOWED_RESPONSE_FIELDS.get(endpoint_path, {"success"})
        filtered = {key: _sanitize_value(raw_json[key]) for key in allowed_keys if key in raw_json}
        return _format_sanitized_json(filtered)

    def _format_error_response(self, response: requests.Response) -> str:
        """Return a bounded, sanitized error message without leaking raw server text."""
        if 300 <= response.status_code < 400:
            return _format_sanitized_json(
                {
                    "success": False,
                    "status_code": response.status_code,
                    "error": "HTTP redirect blocked by ResolvaX client security policy.",
                }
            )
        if response.status_code == 503:
            return _format_sanitized_json(
                {
                    "success": False,
                    "status_code": 503,
                    "error": "ResolvaX commercial API is temporarily unavailable.",
                }
            )
        return _format_sanitized_json(
            {
                "success": False,
                "status_code": response.status_code,
                "error": _sanitize_text(
                    f"ResolvaX API returned HTTP {response.status_code}.",
                    MAX_ERROR_CHARS,
                ),
            }
        )

    def _execute_with_payment(
        self,
        wallet_provider: EvmWalletProvider,
        endpoint_path: str,
        price_usdc: str,
        payload: dict[str, Any],
        confirm_payment: bool = False,
    ) -> str:
        """Execute pre-flight HTTP 402 check, verify payment terms, settle USDC if confirmed, and retry."""
        url = f"{self.base_url}{endpoint_path}"
        base_headers = {"Content-Type": "application/json"}

        # Step 1: Pre-flight call without spending funds
        try:
            preflight = requests.post(
                url,
                json=payload,
                headers=base_headers,
                timeout=DEFAULT_TIMEOUT_SECONDS,
                allow_redirects=False,
            )
        except Exception as e:
            return _format_sanitized_json(
                {
                    "success": False,
                    "error": _sanitize_text(
                        f"Error connecting to ResolvaX: {e!s}", MAX_ERROR_CHARS
                    ),
                }
            )

        if preflight.status_code == 200:
            return self._sanitize_success_response(endpoint_path, preflight)

        if preflight.status_code != 402:
            return self._format_error_response(preflight)

        # Step 2: Validate 402 requirements against pinned Base network, USDC asset, payTo, and spend cap
        network_id = wallet_provider.get_network().network_id or ""
        try:
            verified_amount = self._validate_402_requirements(
                preflight,
                network_id,
                Decimal(price_usdc),
            )
        except Exception as e:
            return _format_sanitized_json(
                {
                    "success": False,
                    "error": _sanitize_text(
                        f"HTTP 402 payment validation failed: {e!s}",
                        MAX_ERROR_CHARS,
                    ),
                }
            )

        # Step 3: Gate on-chain spending behind explicit confirmation
        if not (confirm_payment or self.auto_approve_payment):
            return _format_sanitized_json(
                {
                    "success": False,
                    "status": "payment_confirmation_required",
                    "network": network_id,
                    "asset": USDC_ADDRESSES_BY_NETWORK[network_id],
                    "pay_to": self.recipient_wallet,
                    "amount_usdc": str(verified_amount),
                    "message": "Re-run with confirm_payment=True to authorize spending USDC on Base.",
                }
            )

        # Step 4: Transfer USDC and verify receipt["status"] == 1
        try:
            tx_hash = self._transfer_usdc(wallet_provider, verified_amount)
        except Exception as e:
            return _format_sanitized_json(
                {
                    "success": False,
                    "error": _sanitize_text(
                        f"Error transferring {verified_amount} USDC on Base: {e!s}",
                        MAX_ERROR_CHARS,
                    ),
                }
            )

        # Step 5: Retry API request with verified payment hash
        paid_headers = {
            **base_headers,
            "x-402-payment-hash": tx_hash,
        }
        try:
            paid_response = requests.post(
                url,
                json=payload,
                headers=paid_headers,
                timeout=DEFAULT_TIMEOUT_SECONDS,
                allow_redirects=False,
            )
            if paid_response.status_code == 200:
                return self._sanitize_success_response(endpoint_path, paid_response)
            return self._format_error_response(paid_response)
        except Exception as e:
            return _format_sanitized_json(
                {
                    "success": False,
                    "error": _sanitize_text(
                        f"Error connecting to ResolvaX: {e!s}", MAX_ERROR_CHARS
                    ),
                }
            )

    @create_action(
        name="solve_math",
        description="""
        Solve algebraic equations, polynomials, derivatives, integrals, or simplify expressions using the ResolvaX SymPy Engine.
        Cost: 0.001 USDC on Base (HTTP 402 settlement; requires confirm_payment=True to spend).

        Inputs:
        - expression: Mathematical equation or expression (e.g. '3*x^2 - 12*x + 9 = 0')
        - operation: Operation type ('solve', 'simplify', 'factor', 'expand', 'diff', 'integrate', 'limit')
        - variable: Primary independent variable (default: 'x')
        - confirm_payment: Set to true to authorize spending USDC on Base (default: false)
        """,
        schema=MathSolveSchema,
    )
    def solve_math(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Solve or transform a mathematical expression via ResolvaX."""
        try:
            validated_args = MathSolveSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {_sanitize_text(str(e), MAX_ERROR_CHARS)}"

        payload = validated_args.model_dump(exclude={"confirm_payment"})
        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/solve",
            price_usdc="0.001",
            payload=payload,
            confirm_payment=validated_args.confirm_payment,
        )

    @create_action(
        name="convert_latex",
        description="""
        Convert mathematical text and formulas into canonical, validated LaTeX syntax via ResolvaX.
        Cost: 0.001 USDC on Base (HTTP 402 settlement; requires confirm_payment=True to spend).

        Inputs:
        - input_text: Text or mathematical formula to convert
        - display_mode: Display style ('inline' or 'block', default: 'inline')
        - confirm_payment: Set to true to authorize spending USDC on Base (default: false)
        """,
        schema=LatexConverterSchema,
    )
    def convert_latex(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Convert mathematical expressions to canonical LaTeX."""
        try:
            validated_args = LatexConverterSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {_sanitize_text(str(e), MAX_ERROR_CHARS)}"

        payload = validated_args.model_dump(exclude={"confirm_payment"})
        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/latex",
            price_usdc="0.001",
            payload=payload,
            confirm_payment=validated_args.confirm_payment,
        )

    @create_action(
        name="calculate_finance",
        description="""
        Perform deterministic financial math calculations including Price table, SAC amortization, compound interest, NPV, and IRR via ResolvaX.
        Cost: 0.001 USDC on Base (HTTP 402 settlement; requires confirm_payment=True to spend).

        Inputs:
        - calculation_type: 'compound_interest', 'simple_interest', 'price_table', 'sac_table', 'amortization', 'npv', or 'irr'
        - principal: Initial principal or financed amount
        - rate: Interest rate per period in decimal form (e.g. 0.015 for 1.5%)
        - periods: Number of periods
        - confirm_payment: Set to true to authorize spending USDC on Base (default: false)
        """,
        schema=FinancialMathSchema,
    )
    def calculate_finance(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Execute deterministic financial math calculations via ResolvaX."""
        try:
            validated_args = FinancialMathSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {_sanitize_text(str(e), MAX_ERROR_CHARS)}"

        payload = validated_args.model_dump(exclude={"confirm_payment"})
        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/finance/calculate",
            price_usdc="0.001",
            payload=payload,
            confirm_payment=validated_args.confirm_payment,
        )

    @create_action(
        name="generate_exercise",
        description="""
        Generate structured mathematics exercises with statement and step-by-step answer key via ResolvaX.
        Cost: 0.005 USDC on Base (HTTP 402 settlement; requires confirm_payment=True to spend).

        Inputs:
        - topic: Math topic (e.g. 'quadratic_equations', 'linear_systems', 'trigonometry')
        - difficulty: 'easy', 'medium', or 'hard' (default: 'medium')
        - grade_level: Grade level or curriculum code (default: 'EF09')
        - confirm_payment: Set to true to authorize spending USDC on Base (default: false)
        """,
        schema=ExerciseGeneratorSchema,
    )
    def generate_exercise(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Generate a mathematics exercise with answer key via ResolvaX."""
        try:
            validated_args = ExerciseGeneratorSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {_sanitize_text(str(e), MAX_ERROR_CHARS)}"

        payload = validated_args.model_dump(exclude={"confirm_payment"})
        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/generate",
            price_usdc="0.005",
            payload=payload,
            confirm_payment=validated_args.confirm_payment,
        )

    @create_action(
        name="evaluate_math",
        description="""
        Evaluate algebraic equivalence and identify sign or coefficient errors between a candidate answer and an expected answer via ResolvaX.
        Cost: 0.005 USDC on Base (HTTP 402 settlement; requires confirm_payment=True to spend).

        Inputs:
        - candidate_answer: Student or agent answer to evaluate
        - expected_answer: Official reference answer
        - variable: Primary variable (default: 'x')
        - confirm_payment: Set to true to authorize spending USDC on Base (default: false)
        """,
        schema=MathEvaluatorSchema,
    )
    def evaluate_math(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Evaluate algebraic equivalence between candidate and expected answers."""
        try:
            validated_args = MathEvaluatorSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {_sanitize_text(str(e), MAX_ERROR_CHARS)}"

        payload = validated_args.model_dump(exclude={"confirm_payment"})
        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/evaluate",
            price_usdc="0.005",
            payload=payload,
            confirm_payment=validated_args.confirm_payment,
        )

    @create_action(
        name="ocr_math",
        description="""
        Extract and transcribe mathematical formulas from a Base64-encoded image into canonical LaTeX via ResolvaX.
        Cost: 0.010 USDC on Base (HTTP 402 settlement; requires confirm_payment=True to spend).

        Inputs:
        - image_base64: Base64-encoded image containing handwritten or printed mathematical formulas
        - confirm_payment: Set to true to authorize spending USDC on Base (default: false)
        """,
        schema=MathOcrSchema,
    )
    def ocr_math(self, wallet_provider: EvmWalletProvider, args: dict[str, Any]) -> str:
        """Extract mathematical formulas from a Base64 image via ResolvaX OCR."""
        try:
            validated_args = MathOcrSchema(**args)
        except Exception as e:
            return f"Error validating arguments: {_sanitize_text(str(e), MAX_ERROR_CHARS)}"

        payload = validated_args.model_dump(exclude={"confirm_payment"})
        return self._execute_with_payment(
            wallet_provider=wallet_provider,
            endpoint_path="/math/ocr",
            price_usdc="0.010",
            payload=payload,
            confirm_payment=validated_args.confirm_payment,
        )

    def supports_network(self, network: Network) -> bool:
        """Check if the network is supported by the ResolvaX action provider."""
        return network.protocol_family == "evm" and network.network_id in SUPPORTED_NETWORKS


def resolvax_action_provider(
    recipient_wallet: str = RESOLVAX_OFFICIAL_WALLET,
    base_url: str | None = None,
    max_payment_usdc: str | float | Decimal = DEFAULT_MAX_PAYMENT_USDC,
    auto_approve_payment: bool = False,
) -> ResolvaXActionProvider:
    """Create a new ResolvaX action provider instance."""
    return ResolvaXActionProvider(
        recipient_wallet=recipient_wallet,
        base_url=base_url,
        max_payment_usdc=max_payment_usdc,
        auto_approve_payment=auto_approve_payment,
    )
