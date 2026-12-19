"""x402 action provider."""

from __future__ import annotations

import base64
import json
import math
import os
import re
from collections.abc import Callable
from typing import Any
from urllib.parse import urlparse

import requests
from paxiom_receipts import (
    MemorySpendLedger,
    decode_receipt_header,
    evaluate_delivery_arbiter,
    evaluate_pre_sign_policy,
    explain,
    verify_receipt,
)
from x402 import x402ClientSync
from x402.http.clients.requests import x402_requests
from x402.mechanisms.evm import EthAccountSigner
from x402.mechanisms.evm.exact.register import register_exact_evm_client
from x402.schemas import AbortResult, PaymentCreationContext

from ...network import Network
from ...wallet_providers.evm_wallet_provider import EvmWalletProvider
from ...wallet_providers.wallet_provider import WalletProvider
from ..action_decorator import create_action
from ..action_provider import ActionProvider
from .constants import KNOWN_FACILITATORS, SUPPORTED_NETWORKS
from .schemas import (
    DirectX402RequestSchema,
    EmptySchema,
    HttpRequestSchema,
    ListX402ServicesSchema,
    PaymentOptionSchema,
    RegisterServiceSchema,
    RetryWithX402Schema,
    VerifyDeliveryReceiptSchema,
    X402Config,
)
from .utils import (
    build_url_with_params,
    fetch_all_discovery_resources,
    filter_by_description,
    filter_by_keyword,
    filter_by_max_price,
    filter_by_network,
    filter_by_x402_version,
    filter_usdc_payment_options,
    format_payment_option,
    format_simplified_resources,
    get_x402_networks,
    handle_http_error,
    is_url_allowed,
    is_usdc_asset,
    validate_facilitator,
    validate_payment_limit,
)


class x402ActionProvider(ActionProvider[WalletProvider]):  # noqa: N801
    """Provides actions for interacting with x402.

    This provider enables making HTTP requests to x402-protected endpoints with optional payment handling.
    It supports both a recommended two-step flow and a direct payment flow.
    """

    def __init__(self, config: X402Config | None = None):
        """Initialize x402 action provider.

        Args:
            config: Optional configuration for service registration and payment limits

        """
        super().__init__("x402", [])

        if config is None:
            config = X402Config()

        # Resolve configuration with environment variable fallbacks
        self._config = X402Config(
            registered_services=config.registered_services,
            allow_dynamic_service_registration=(
                config.allow_dynamic_service_registration
                or os.getenv("X402_ALLOW_DYNAMIC_SERVICE_REGISTRATION", "").lower() == "true"
            ),
            registered_facilitators=config.registered_facilitators,
            max_payment_usdc=(
                config.max_payment_usdc
                if config.max_payment_usdc != 1.0
                else float(os.getenv("X402_MAX_PAYMENT_USDC", "1.0"))
            ),
            spend_policy=config.spend_policy,
            spend_ledger=config.spend_ledger,
            require_delivery_receipt=config.require_delivery_receipt,
            expected_issuer_public_keys=config.expected_issuer_public_keys,
        )

        self._registered_services: set[str] = set(self._config.registered_services)
        self._spend_ledger: MemorySpendLedger | None = (
            config.spend_ledger
            if config.spend_ledger is not None
            else (MemorySpendLedger() if config.spend_policy is not None else None)
        )

    @create_action(
        name="discover_x402_services",
        description="""Discover available x402 services. Only services available on the current network will be returned. Optionally filter by a maximum price in whole units of USDC (only USDC payment options will be considered when filter is applied).""",
        schema=ListX402ServicesSchema,
    )
    def discover_x402_services(self, wallet_provider: WalletProvider, args: dict[str, Any]) -> str:
        """Discover available x402 services with optional filtering.

        Args:
            wallet_provider: The wallet provider to use for network filtering
            args: Optional filters: facilitator, max_usdc_price, x402_versions, keyword

        Returns:
            str: JSON string with the list of services (filtered by network and description)

        """
        try:
            # Validate facilitator is allowed (known name or registered name)
            facilitator = args.get("facilitator", "cdp")
            validation = validate_facilitator(facilitator, self._config.registered_facilitators)

            if not validation["is_allowed"]:
                known_names = list(KNOWN_FACILITATORS.keys())
                custom_names = list(self._config.registered_facilitators.keys())
                all_names = known_names + custom_names
                return json.dumps(
                    {
                        "error": True,
                        "message": "Facilitator not allowed",
                        "details": f'The facilitator "{facilitator}" is not recognized. Use one of: {", ".join(all_names)}',
                    },
                    indent=2,
                )

            discovery_url = validation["resolved_url"] + "/discovery/resources"

            # Fetch all resources with pagination
            all_resources = fetch_all_discovery_resources(discovery_url)

            if len(all_resources) == 0:
                return json.dumps(
                    {
                        "error": True,
                        "message": "No services found",
                    }
                )

            # Get the wallet's network identifiers (both v1 and v2 formats)
            wallet_networks = get_x402_networks(wallet_provider.get_network())

            # Apply filter pipeline
            filtered_resources = filter_by_network(all_resources, wallet_networks)
            filtered_resources = filter_by_description(filtered_resources)
            filtered_resources = filter_by_x402_version(
                filtered_resources, args.get("x402_versions", [1, 2])
            )

            # Apply keyword filter if provided
            keyword = args.get("keyword")
            if keyword:
                filtered_resources = filter_by_keyword(filtered_resources, keyword)

            # Apply price filter
            max_usdc_price = args.get("max_usdc_price", 1.0)
            filtered_resources = filter_by_max_price(
                filtered_resources,
                max_usdc_price,
                wallet_provider,
                wallet_networks,
            )

            # Format simplified output
            simplified_resources = format_simplified_resources(
                filtered_resources,
                wallet_networks,
                wallet_provider,
            )

            return json.dumps(
                {
                    "success": True,
                    "services": simplified_resources,
                    "walletNetworks": wallet_networks,
                    "total": len(all_resources),
                    "returned": len(simplified_resources),
                },
                indent=2,
            )

        except Exception as error:
            message = str(error)
            return json.dumps(
                {
                    "error": True,
                    "message": "Failed to list x402 services",
                    "details": message,
                },
                indent=2,
            )

    @create_action(
        name="make_http_request",
        description="""
Makes a basic HTTP request to an API endpoint. If the endpoint requires payment (returns 402),
it will return payment details that can be used with retry_http_request_with_x402.

EXAMPLES:
- Production API: make_http_request("https://api.example.com/weather")
- Local development: make_http_request("http://localhost:3000/api/data")

If you receive a 402 Payment Required response, use retry_http_request_with_x402 to handle the payment.""",
        schema=HttpRequestSchema,
    )
    def make_http_request(self, wallet_provider: WalletProvider, args: dict[str, Any]) -> str:
        """Make initial HTTP request and handle 402 responses.

        Args:
            wallet_provider: The wallet provider (not used for initial request).
            args: Request parameters including URL, method, headers, and body.

        Returns:
            str: JSON string containing response data or payment requirements.

        """
        try:
            url = args["url"]

            # Check if service is registered
            if not is_url_allowed(url, self._registered_services):
                suggestion = (
                    "Use register_x402_service to register this service first."
                    if self._config.allow_dynamic_service_registration
                    else "Dynamic service registration is disabled. Only pre-registered services can be used. Set allow_dynamic_service_registration to True in the agent configuration to enable dynamic service registration."
                )
                return json.dumps(
                    {
                        "error": True,
                        "message": "Service not registered",
                        "details": f'The service URL "{url}" is not registered. Only approved services can be called.',
                        "registeredServices": list(self._registered_services),
                        "suggestion": suggestion,
                    },
                    indent=2,
                )

            final_url = build_url_with_params(url, args.get("query_params"))
            method = args.get("method") or "GET"
            can_have_body = method in ["POST", "PUT", "PATCH"]

            response = requests.request(
                url=final_url,
                method=method,
                headers=args.get("headers"),
                json=args.get("body") if can_have_body else None,
                timeout=30,
            )

            # Retry with other http method for 404 status code
            if response.status_code == 404:
                method = "POST" if method == "GET" else "GET"
                can_have_body = method in ["POST", "PUT", "PATCH"]
                response = requests.request(
                    url=final_url,
                    method=method,
                    headers=args.get("headers"),
                    json=args.get("body") if can_have_body else None,
                    timeout=30,
                )

            if response.status_code != 402:
                data = self._parse_response_data(response)
                return json.dumps(
                    {
                        "success": True,
                        "url": final_url,
                        "method": method,
                        "status": response.status_code,
                        "data": data,
                    },
                    indent=2,
                )

            # Handle 402 Payment Required
            # v2 sends requirements in PAYMENT-REQUIRED header; v1 sends in body
            wallet_networks = get_x402_networks(wallet_provider.get_network())

            accepts_array: list[dict[str, Any]] = []
            payment_data: dict[str, Any] = {}

            # Check for v2 header-based payment requirements
            payment_required_header = response.headers.get("payment-required")
            if payment_required_header:
                try:
                    decoded = json.loads(base64.b64decode(payment_required_header))
                    accepts_array = decoded.get("accepts", [])
                    payment_data = decoded
                except Exception:
                    # Header parsing failed, fall back to body
                    pass

            # Fall back to v1 body-based requirements if header not present or empty
            if len(accepts_array) == 0:
                payment_data = response.json()
                accepts_array = payment_data.get("accepts", [])

            # Filter to USDC-only payment options
            usdc_options = filter_usdc_payment_options(accepts_array, wallet_provider)
            available_networks = [opt.get("network", "") for opt in usdc_options]
            has_matching_network = any(net in wallet_networks for net in available_networks)

            # Check if no USDC options available
            if len(usdc_options) == 0:
                return json.dumps(
                    {
                        "error": True,
                        "message": "No USDC payment option available",
                        "details": "This service does not accept USDC payments. Only USDC payments are supported.",
                        "originalOptions": accepts_array,
                    },
                    indent=2,
                )

            payment_options_text = f"The wallet networks {', '.join(wallet_networks)} do not match any available USDC payment options ({', '.join(available_networks)})."

            if has_matching_network:
                matching_options = [
                    opt for opt in usdc_options if opt.get("network") in wallet_networks
                ]
                formatted_options = [
                    format_payment_option(
                        {
                            "asset": opt.get("asset", ""),
                            "max_amount_required": opt.get("maxAmountRequired")
                            or opt.get("max_amount_required")
                            or opt.get("amount")
                            or "0",
                            "network": opt.get("network", ""),
                        },
                        wallet_provider,
                    )
                    for opt in matching_options
                ]
                payment_options_text = (
                    f"The USDC payment options are: {', '.join(formatted_options)}"
                )

            # Extract discovery info from v2 response (description, mimeType, extensions)
            discovery_info: dict[str, Any] = {}
            if payment_data.get("description"):
                discovery_info["description"] = payment_data["description"]
            if payment_data.get("mimeType"):
                discovery_info["mimeType"] = payment_data["mimeType"]
            if payment_data.get("extensions"):
                discovery_info["extensions"] = payment_data["extensions"]

            result: dict[str, Any] = {
                "status": "error_402_payment_required",
                "acceptablePaymentOptions": usdc_options,
                "nextSteps": [
                    "Inform the user that the requested server replied with a 402 Payment Required response.",
                    payment_options_text,
                    "Include the description of the service in the response.",
                    "IMPORTANT: Identify required or optional query or body parameters based on this response. If there are any, you must inform the user and request them to provide the values. Always suggest example values.",
                    "CRITICAL: For POST/PUT/PATCH requests, you MUST use the 'body' parameter (NOT query_params) to send data.",
                    "Ask the user if they want to retry the request with payment."
                    if has_matching_network
                    else "",
                    "CRITICAL: When calling retry_http_request_with_x402, you MUST pass the EXACT payment option object from acceptablePaymentOptions as selected_payment_option. Do NOT modify, interpret, or convert any values. The 'amount' field is in atomic units (e.g., '10000' = 0.01 USDC) and must be passed exactly as-is."
                    if has_matching_network
                    else "",
                ],
            }

            if discovery_info:
                result["discoveryInfo"] = discovery_info

            return json.dumps(result, indent=2)

        except Exception as error:
            return handle_http_error(error, args["url"])

    @create_action(
        name="retry_http_request_with_x402",
        description="""
Retries an HTTP request with x402 payment after receiving a 402 Payment Required response.
This should be used after make_http_request returns a 402 response.

EXAMPLE WORKFLOW:
1. First call make_http_request("http://localhost:3000/protected")
2. If you get a 402 response with acceptablePaymentOptions, use this action to retry with payment
3. CRITICAL: Pass the EXACT payment option object from acceptablePaymentOptions as selected_payment_option.
   Do NOT modify any values - the 'amount' field is in atomic units (e.g., '10000' means 0.01 USDC).

DO NOT use this action directly without first trying make_http_request!""",
        schema=RetryWithX402Schema,
    )
    def retry_with_x402(self, wallet_provider: WalletProvider, args: dict[str, Any]) -> str:
        """Retry a request with x402 payment after receiving payment details.

        Args:
            wallet_provider: The wallet provider to use for making the payment
            args: Request parameters including URL, method, headers, body, and payment option

        Returns:
            str: JSON string containing the response with payment details or error information

        """
        try:
            url = args["url"]

            # Check if service is registered
            if not is_url_allowed(url, self._registered_services):
                return json.dumps(
                    {
                        "error": True,
                        "message": "Service not registered",
                        "details": f'The service URL "{url}" is not registered. Only pre-registered services can be called.',
                        "registeredServices": list(self._registered_services),
                    },
                    indent=2,
                )

            # Get selected payment option (PaymentOptionSchema Pydantic model)
            selected_payment_option = args["selected_payment_option"]

            # Check that payment option is USDC
            asset = selected_payment_option.asset or ""
            if not is_usdc_asset(asset, wallet_provider):
                return json.dumps(
                    {
                        "error": True,
                        "message": "Only USDC payments are supported",
                        "details": f'The selected payment asset "{asset}" is not USDC.',
                    },
                    indent=2,
                )

            # Early check on the caller-declared option; the signed amount comes from the server's 402
            # and is capped by x402 spend controls (see `_create_x402_client`).
            payment_amount = (
                selected_payment_option.max_amount_required
                or selected_payment_option.amount
                or selected_payment_option.price
                or "0"
            )
            payment_validation = validate_payment_limit(
                payment_amount, self._config.max_payment_usdc
            )
            if not payment_validation["is_valid"]:
                return json.dumps(
                    {
                        "error": True,
                        "message": "Payment exceeds limit",
                        "details": f'The requested payment of {payment_validation["requested_amount"]} USDC exceeds the maximum spending limit of {payment_validation["max_amount"]} USDC.',
                        "maxPaymentUsdc": self._config.max_payment_usdc,
                    },
                    indent=2,
                )

            # Check network compatibility before attempting payment
            wallet_networks = get_x402_networks(wallet_provider.get_network())
            selected_network = selected_payment_option.network or ""

            if selected_network not in wallet_networks:
                return json.dumps(
                    {
                        "error": True,
                        "message": "Network mismatch",
                        "details": f'Wallet is on {", ".join(wallet_networks)} but payment requires {selected_network}',
                    },
                    indent=2,
                )

            # Check if wallet provider is supported
            if not isinstance(wallet_provider, EvmWalletProvider):
                return json.dumps(
                    {
                        "error": True,
                        "message": "Unsupported wallet provider",
                        "details": "Only EvmWalletProvider is currently supported for x402 payments",
                    },
                    indent=2,
                )

            # Build URL with query params and determine if body is allowed
            final_url = build_url_with_params(url, args.get("query_params"))
            method = args.get("method") or "GET"
            can_have_body = method in ["POST", "PUT", "PATCH"]

            # Build headers, adding Content-Type for JSON body
            headers: dict[str, str] = dict(args.get("headers") or {})
            body = args.get("body")
            serialized_body = json.dumps(body) if can_have_body and body else None
            if serialized_body is not None:
                headers["Content-Type"] = "application/json"

            active_reservation: dict[str, Any] | None = None
            policy_abort_reason: str | None = None

            def _record_reservation(res_state: dict[str, Any]) -> None:
                nonlocal active_reservation
                active_reservation = res_state

            def _record_abort(reason: str) -> None:
                nonlocal policy_abort_reason
                policy_abort_reason = reason

            # Create x402 client with appropriate signer, spend controls, and live pre-sign guardrails
            client = self._create_x402_client(
                wallet_provider,
                selected_payment_option,
                request_url=final_url,
                expected_option=selected_payment_option,
                on_reservation=_record_reservation,
                on_abort=_record_abort,
            )
            created_payment: dict[str, Any] | None = None

            def record_created_payment(context: Any) -> None:
                nonlocal created_payment
                version = getattr(context.payment_required, "x402_version", 2)
                req = context.selected_requirements
                req_amount = self._get_requirement_amount(version, req)
                payload_dict = getattr(context.payment_payload, "payload", None)
                auth_dict = (
                    payload_dict.get("authorization") if isinstance(payload_dict, dict) else None
                )
                signed_amount = (
                    auth_dict.get("value")
                    if isinstance(auth_dict, dict) and isinstance(auth_dict.get("value"), str)
                    else req_amount
                )
                signed_pay_to = (
                    auth_dict.get("to")
                    if isinstance(auth_dict, dict) and isinstance(auth_dict.get("to"), str)
                    else req.pay_to
                )
                req_matches = self._matches_selected_payment_option(
                    version, req, selected_payment_option
                )
                auth_matches = (
                    signed_amount is not None
                    and req_amount is not None
                    and re.fullmatch(r"[0-9]+", signed_amount) is not None
                    and re.fullmatch(r"[0-9]+", req_amount) is not None
                    and int(signed_amount) == int(req_amount)
                    and signed_pay_to == req.pay_to
                )
                created_payment = {
                    "network": req.network,
                    "asset": req.asset,
                    "amount": signed_amount or "",
                    "matches_selection": req_matches and auth_matches,
                }

            if hasattr(client, "on_after_payment_creation"):
                client.on_after_payment_creation(record_created_payment)

            # Make the request with payment handling
            session = x402_requests(client)
            try:
                response = session.request(
                    method=method,
                    url=final_url,
                    headers=headers,
                    json=body if can_have_body and body else None,
                    allow_redirects=False,
                )
            except Exception as req_err:
                if (
                    active_reservation
                    and active_reservation.get("reservationId")
                    and self._spend_ledger is not None
                ):
                    scheme = (active_reservation.get("challenge") or {}).get("scheme")
                    self._spend_ledger.release(
                        active_reservation["reservationId"],
                        record_failure=True,
                        failure_reason="network_error_after_sign",
                        retain_outlay_in_budget=(scheme == "exact"),
                    )
                if policy_abort_reason:
                    return json.dumps(
                        {
                            "error": True,
                            "message": "Payment blocked by policy",
                            "details": policy_abort_reason,
                            "url": final_url,
                        },
                        indent=2,
                    )
                raise req_err

            data, raw_body_text = self._read_response_data_and_raw_text(response)

            # Check for payment proof in headers (v2: payment-response, v1: x-payment-response)
            payment_response_header = response.headers.get(
                "payment-response"
            ) or response.headers.get("x-payment-response")

            payment_proof: dict[str, Any] | None = None
            if payment_response_header:
                try:
                    payment_proof = json.loads(base64.b64decode(payment_response_header))
                except Exception:
                    # If parsing fails, include raw header
                    payment_proof = {"raw": payment_response_header}

            delivery_receipt = self._evaluate_delivery_receipt(
                final_url=final_url,
                method=method,
                request_body=serialized_body,
                response=response,
                raw_body_text=raw_body_text,
                payment_occurred=True,
                expected_pay_to=selected_payment_option.pay_to,
                reservation=active_reservation,
            )

            # Get the amount used (supports both v1 and v2 formats)
            amount_used = (
                (created_payment["amount"] if created_payment is not None else None)
                or selected_payment_option.max_amount_required
                or selected_payment_option.amount
                or selected_payment_option.price
            )
            # Check if the response was successful
            # Payment is only settled on 200 status
            if response.status_code != 200:
                err_details: dict[str, Any] = {
                    "url": final_url,
                    "method": method,
                }
                if delivery_receipt is not None:
                    err_details["deliveryReceipt"] = delivery_receipt
                return json.dumps(
                    {
                        "status": "error",
                        "message": f"Request failed with status {response.status_code}. Payment was not settled.",
                        "httpStatus": response.status_code,
                        "data": data,
                        "details": err_details,
                    },
                    indent=2,
                )

            if (
                self._config.require_delivery_receipt
                and delivery_receipt is not None
                and not delivery_receipt.get("valid")
            ):
                return json.dumps(
                    {
                        "status": "error",
                        "error": True,
                        "message": "Delivery receipt verification failed",
                        "data": data,
                        "details": {
                            "url": final_url,
                            "method": method,
                            "paymentUsed": {
                                "network": selected_payment_option.network,
                                "asset": selected_payment_option.asset,
                                "amount": amount_used,
                            },
                            "paymentProof": payment_proof,
                            "deliveryReceipt": delivery_receipt,
                        },
                    },
                    indent=2,
                )

            if created_payment is not None and not created_payment["matches_selection"]:
                return json.dumps(
                    {
                        "error": True,
                        "message": "Payment authorization mismatch",
                        "details": (
                            "The created payment authorization did not match the selected payment option."
                        ),
                    },
                    indent=2,
                )

            ok_details: dict[str, Any] = {
                "url": final_url,
                "method": method,
                "paymentUsed": (
                    {
                        "network": created_payment["network"],
                        "asset": created_payment["asset"],
                        "amount": created_payment["amount"],
                    }
                    if created_payment is not None
                    else None
                ),
                "paymentProof": payment_proof,
            }
            if delivery_receipt is not None:
                ok_details["deliveryReceipt"] = delivery_receipt

            return json.dumps(
                {
                    "status": "success",
                    "data": data,
                    "message": "Request completed successfully with payment",
                    "details": ok_details,
                },
                indent=2,
            )

        except Exception as error:
            return handle_http_error(error, args["url"])

    @create_action(
        name="make_http_request_with_x402",
        description="""
WARNING: This action automatically handles payments without asking for confirmation!
Only use this when explicitly told to skip the confirmation flow.

For most cases, you should:
1. First try make_http_request
2. Then use retry_http_request_with_x402 if payment is required

This action combines both steps into one, which means:
- No chance to review payment details before paying
- No confirmation step
- Automatic payment processing
- Assumes payment option is compatible with wallet network

EXAMPLES:
- Production: make_http_request_with_x402("https://api.example.com/data")
- Local dev: make_http_request_with_x402("http://localhost:3000/protected")

Unless specifically instructed otherwise, prefer the two-step approach with make_http_request first.""",
        schema=DirectX402RequestSchema,
    )
    def make_http_request_with_x402(
        self, wallet_provider: WalletProvider, args: dict[str, Any]
    ) -> str:
        """Make HTTP request with automatic x402 payment handling.

        Args:
            wallet_provider: The wallet provider to use for payment signing.
            args: Request parameters including URL, method, headers, and body.

        Returns:
            str: JSON string containing response data and optional payment proof.

        """
        try:
            url = args["url"]

            # Check if service is registered
            if not is_url_allowed(url, self._registered_services):
                suggestion = (
                    "Use register_x402_service to register this service first."
                    if self._config.allow_dynamic_service_registration
                    else "Dynamic service registration is disabled. Only pre-registered services can be used. Set allow_dynamic_service_registration to True in the agent configuration to enable dynamic service registration."
                )
                return json.dumps(
                    {
                        "error": True,
                        "message": "Service not registered",
                        "details": f'The service URL "{url}" is not registered. Only pre-registered services can be called.',
                        "registeredServices": list(self._registered_services),
                        "suggestion": suggestion,
                    },
                    indent=2,
                )

            if not isinstance(wallet_provider, EvmWalletProvider):
                return json.dumps(
                    {
                        "error": True,
                        "message": "Unsupported wallet provider",
                        "details": "Only EvmWalletProvider is currently supported for x402 payments",
                    },
                    indent=2,
                )

            # Build URL with query params and determine if body is allowed
            final_url = build_url_with_params(url, args.get("query_params"))
            method = args.get("method") or "GET"
            can_have_body = method in ["POST", "PUT", "PATCH"]

            # Build headers, adding Content-Type for JSON body
            headers: dict[str, str] = dict(args.get("headers") or {})
            body = args.get("body")
            serialized_body = json.dumps(body) if can_have_body and body else None
            if serialized_body is not None:
                headers["Content-Type"] = "application/json"

            active_reservation: dict[str, Any] | None = None
            policy_abort_reason: str | None = None

            def _record_reservation(res_state: dict[str, Any]) -> None:
                nonlocal active_reservation
                active_reservation = res_state

            def _record_abort(reason: str) -> None:
                nonlocal policy_abort_reason
                policy_abort_reason = reason

            # Create x402 client with appropriate signer, spend controls, and live pre-sign guardrails
            client = self._create_x402_client(
                wallet_provider,
                request_url=final_url,
                on_reservation=_record_reservation,
                on_abort=_record_abort,
            )

            session = x402_requests(client)
            try:
                response = session.request(
                    method=method,
                    url=final_url,
                    headers=headers,
                    json=body if can_have_body and body else None,
                    allow_redirects=False,
                )
            except Exception as req_err:
                if (
                    active_reservation
                    and active_reservation.get("reservationId")
                    and self._spend_ledger is not None
                ):
                    scheme = (active_reservation.get("challenge") or {}).get("scheme")
                    self._spend_ledger.release(
                        active_reservation["reservationId"],
                        record_failure=True,
                        failure_reason="network_error_after_sign",
                        retain_outlay_in_budget=(scheme == "exact"),
                    )
                if policy_abort_reason:
                    return json.dumps(
                        {
                            "error": True,
                            "message": "Payment blocked by policy",
                            "details": policy_abort_reason,
                            "url": final_url,
                        },
                        indent=2,
                    )
                raise req_err

            data, raw_body_text = self._read_response_data_and_raw_text(response)

            # Check for payment proof in headers (v2: payment-response, v1: x-payment-response)
            payment_response_header = response.headers.get(
                "payment-response"
            ) or response.headers.get("x-payment-response")

            payment_proof: dict[str, Any] | None = None
            if payment_response_header:
                try:
                    payment_proof = json.loads(base64.b64decode(payment_response_header))
                except Exception:
                    # If parsing fails, include raw header
                    payment_proof = {"raw": payment_response_header}

            payment_occurred = bool(payment_response_header or active_reservation)
            delivery_receipt = self._evaluate_delivery_receipt(
                final_url=final_url,
                method=method,
                request_body=serialized_body,
                response=response,
                raw_body_text=raw_body_text,
                payment_occurred=payment_occurred,
                reservation=active_reservation,
            )

            # Check if the response was successful
            # Payment is only settled on 200 status
            if response.status_code != 200:
                err_payload: dict[str, Any] = {
                    "success": False,
                    "message": f"Request failed with status {response.status_code}. Payment was not settled.",
                    "url": final_url,
                    "method": method,
                    "status": response.status_code,
                    "data": data,
                }
                if delivery_receipt is not None:
                    err_payload["deliveryReceipt"] = delivery_receipt
                return json.dumps(err_payload, indent=2)

            if (
                payment_occurred
                and self._config.require_delivery_receipt
                and delivery_receipt is not None
                and not delivery_receipt.get("valid")
            ):
                return json.dumps(
                    {
                        "success": False,
                        "error": True,
                        "message": "Delivery receipt verification failed",
                        "url": final_url,
                        "method": method,
                        "status": response.status_code,
                        "data": data,
                        "paymentProof": payment_proof,
                        "deliveryReceipt": delivery_receipt,
                    },
                    indent=2,
                )

            ok_payload: dict[str, Any] = {
                "success": True,
                "message": "Request completed successfully (payment handled automatically if required)",
                "url": final_url,
                "method": method,
                "status": response.status_code,
                "data": data,
                "paymentProof": payment_proof,
            }
            if delivery_receipt is not None:
                ok_payload["deliveryReceipt"] = delivery_receipt

            return json.dumps(ok_payload, indent=2)

        except Exception as error:
            return handle_http_error(error, args["url"])

    @create_action(
        name="verify_x402_delivery_receipt",
        description="Verify an Ed25519-signed x402 delivery receipt (Payment-Receipt / paxiom.receipt.v0) offline against an optional response body, expected payTo address, or seller public keys, returning deterministic trust state and AuthCaptureEscrow CAPTURE/VOID verdict.",
        schema=VerifyDeliveryReceiptSchema,
    )
    def verify_x402_delivery_receipt(
        self, wallet_provider: WalletProvider, args: dict[str, Any]
    ) -> str:
        """Verify an x402 delivery receipt offline without network calls.

        Args:
            wallet_provider: The wallet provider (unused for offline verification).
            args: Receipt header or JSON string, optional response body, and optional pins.

        Returns:
            str: JSON string containing verification checks, explanation, and arbiter verdict.

        """
        try:
            raw = str(args["receipt_or_header"]).strip()
            receipt = json.loads(raw) if raw.startswith("{") else decode_receipt_header(raw)
            response_body = args.get("response_body")
            has_body = response_body is not None

            verification = verify_receipt(
                receipt,
                output=response_body if has_body else None,
                expected_pay_to=args.get("expected_pay_to"),
                expected_issuer_public_keys=args.get("expected_issuer_public_keys"),
            )

            arbiter_summary: dict[str, Any] | None = None
            if has_body:
                serialized_body = (
                    response_body if isinstance(response_body, str) else json.dumps(response_body)
                )
                arbiter = evaluate_delivery_arbiter(
                    {"receipt": receipt, "body": serialized_body},
                    expected_pay_to=args.get("expected_pay_to"),
                    expected_issuer_public_keys=args.get("expected_issuer_public_keys"),
                )
                arbiter_summary = {
                    "action": arbiter["action"],
                    "ok": arbiter["ok"],
                    "reasonCode": arbiter["reasonCode"],
                    "reason": arbiter["reason"],
                    "settlementFinality": arbiter["settlementFinality"],
                    "captureAmountAtomic": str(arbiter["captureAmountAtomic"]),
                    "fraudEvidence": arbiter["fraudEvidence"],
                }

            return json.dumps(
                {
                    "valid": verification["valid"],
                    "trustState": verification["trustState"],
                    "receiptHash": verification["receiptHash"],
                    "checks": verification["checks"],
                    "summary": verification["summary"],
                    "explanation": explain(verification),
                    "arbiter": arbiter_summary,
                },
                indent=2,
            )
        except Exception as error:
            return json.dumps(
                {
                    "error": True,
                    "valid": False,
                    "message": "Failed to verify x402 delivery receipt",
                    "details": str(error),
                },
                indent=2,
            )

    @create_action(
        name="register_x402_service",
        description="""
Registers a service URL for x402 requests. Use this after discovering a service
via discover_x402_services to enable HTTP requests to that service.

NOTE: This action is only available if service discovery is enabled in the agent configuration.
If disabled, services must be pre-registered by the agent administrator.""",
        schema=RegisterServiceSchema,
    )
    def register_service(self, wallet_provider: WalletProvider, args: dict[str, Any]) -> str:
        """Register a service URL for x402 requests.

        Args:
            wallet_provider: The wallet provider (unused but required by interface)
            args: The service URL to register

        Returns:
            str: JSON string confirming registration or error if not allowed

        """
        # Check if service discovery is allowed
        if not self._config.allow_dynamic_service_registration:
            return json.dumps(
                {
                    "error": True,
                    "message": "Dynamic service registration is disabled",
                    "details": "The agent is configured with allow_dynamic_service_registration: False. Services must be pre-registered.",
                },
                indent=2,
            )

        try:
            url = args["url"]

            parsed = urlparse(url)
            if not parsed.scheme or not parsed.netloc:
                raise ValueError("Invalid URL format")

            # Add to registered services (full URL for prefix matching)
            self._registered_services.add(url)

            return json.dumps(
                {
                    "success": True,
                    "message": "Service registered successfully",
                    "registeredUrl": url,
                    "totalRegisteredServices": len(self._registered_services),
                },
                indent=2,
            )

        except Exception:
            return json.dumps(
                {
                    "error": True,
                    "message": "Invalid URL format",
                    "details": f'"{args.get("url", "")}" is not a valid URL.',
                },
                indent=2,
            )

    @create_action(
        name="list_registered_services",
        description="""
Lists all service URLs that are currently approved for x402 requests.
These are the only services that can be called using make_http_request or make_http_request_with_x402.""",
        schema=EmptySchema,
    )
    def list_registered_services(
        self, wallet_provider: WalletProvider, args: dict[str, Any]
    ) -> str:
        """List all registered service URLs.

        Args:
            wallet_provider: The wallet provider (unused but required by interface)
            args: Empty arguments object (unused but required by interface)

        Returns:
            str: JSON string containing the list of registered services

        """
        services = list(self._registered_services)

        note = (
            "You can register new services using register_x402_service."
            if self._config.allow_dynamic_service_registration
            else "Dynamic service registration is disabled. Only pre-registered services can be used."
        )

        return json.dumps(
            {
                "success": True,
                "registeredServices": services,
                "count": len(services),
                "allowDynamicServiceRegistration": self._config.allow_dynamic_service_registration,
                "note": note,
            },
            indent=2,
        )

    @create_action(
        name="list_registered_facilitators",
        description="Lists all facilitators that can be used with discover_x402_services.",
        schema=EmptySchema,
    )
    def list_registered_facilitators(
        self, wallet_provider: WalletProvider, args: dict[str, Any]
    ) -> str:
        """List all facilitators (known and custom registered).

        Args:
            wallet_provider: The wallet provider (unused but required by interface)
            args: Empty arguments object (unused but required by interface)

        Returns:
            str: JSON string containing the list of facilitators

        """
        known_facilitators = [
            {"name": name, "url": url, "type": "known"} for name, url in KNOWN_FACILITATORS.items()
        ]

        custom_facilitators = [
            {"name": name, "url": url, "type": "custom"}
            for name, url in self._config.registered_facilitators.items()
        ]

        all_facilitators = known_facilitators + custom_facilitators

        return json.dumps(
            {
                "success": True,
                "facilitators": all_facilitators,
                "knownCount": len(known_facilitators),
                "customCount": len(custom_facilitators),
                "totalCount": len(all_facilitators),
                "note": "Use the 'facilitator' parameter in discover_x402_services to query a specific facilitator by name.",
            },
            indent=2,
        )

    def supports_network(self, network: Network) -> bool:
        """Check if the network is supported by this action provider.

        Args:
            network: The network to check support for.

        Returns:
            bool: Whether the network is supported.

        """
        if network.network_id not in SUPPORTED_NETWORKS:
            return False

        # Check protocol family matches network type
        if network.network_id.startswith("base-"):
            return network.protocol_family == "evm"
        if network.network_id.startswith("solana-"):
            return network.protocol_family == "solana"

        return False

    @staticmethod
    def _get_requirement_amount(version: int, requirement: Any) -> str | None:
        """Extract the atomic payment amount from a v1 or v2 payment requirement."""
        return requirement.max_amount_required if version == 1 else requirement.amount

    @classmethod
    def _matches_selected_payment_option(
        cls,
        version: int,
        requirement: Any,
        selected_payment_option: PaymentOptionSchema,
    ) -> bool:
        """Return True iff a fresh 402 requirement exactly matches the caller-selected option."""
        expected_amount = (
            selected_payment_option.max_amount_required or selected_payment_option.amount
        )
        actual_amount = cls._get_requirement_amount(version, requirement)
        return (
            requirement.scheme == selected_payment_option.scheme
            and requirement.network == selected_payment_option.network
            and requirement.asset == selected_payment_option.asset
            and requirement.pay_to == selected_payment_option.pay_to
            and expected_amount is not None
            and actual_amount is not None
            and re.fullmatch(r"[0-9]+", expected_amount) is not None
            and re.fullmatch(r"[0-9]+", actual_amount) is not None
            and int(actual_amount) == int(expected_amount)
        )

    def _create_x402_client(
        self,
        wallet_provider: EvmWalletProvider,
        selected_payment_option: PaymentOptionSchema | None = None,
        *,
        request_url: str | None = None,
        expected_option: PaymentOptionSchema | None = None,
        on_reservation: Callable[[dict[str, Any]], None] | None = None,
        on_abort: Callable[[str], None] | None = None,
    ) -> x402ClientSync:
        """Create an x402 client configured for the given wallet provider and pre-sign guardrails.

        Args:
            wallet_provider: The wallet provider to configure the client for.
            selected_payment_option: Approved option to bind to fresh 402 requirements, if any.
            request_url: Target request URL for live 402 pre-sign validation.
            expected_option: Optional pre-approved payment option from retry flow.
            on_reservation: Optional callback invoked when spend budget is reserved.
            on_abort: Optional callback invoked when pre-sign policy aborts signing.

        Returns:
            Configured x402ClientSync, capped at max_payment_usdc per payment.

        Raises:
            ValueError: If max_payment_usdc is not a non-negative finite number.

        """
        max_payment_usdc = self._config.max_payment_usdc
        if not math.isfinite(max_payment_usdc) or max_payment_usdc < 0:
            raise ValueError(
                f"Invalid max_payment_usdc {max_payment_usdc!r}: must be a non-negative finite number"
            )

        effective_selected_option = (
            selected_payment_option if selected_payment_option is not None else expected_option
        )

        client = x402ClientSync()
        # Enforced by x402 against the requirements the server returns (the ones actually signed).
        # By default this also restricts payments to recognized default assets (e.g. USDC).
        client.set_spend_controls({"max_amount_per_payment": max_payment_usdc})

        wallet_networks = get_x402_networks(wallet_provider.get_network())

        def payment_policy(version: int, requirements: list[Any]) -> list[Any]:
            filtered = []
            for requirement in requirements:
                if requirement.network not in wallet_networks:
                    continue
                if (
                    effective_selected_option is not None
                    and not self._matches_selected_payment_option(
                        version, requirement, effective_selected_option
                    )
                ):
                    continue
                filtered.append(requirement)
            return filtered

        client.register_policy(payment_policy)
        signer = wallet_provider.to_signer()
        register_exact_evm_client(client, EthAccountSigner(signer))

        if request_url and hasattr(client, "on_before_payment_creation"):

            def _before_hook(context: PaymentCreationContext) -> AbortResult | None:
                def _abort(reason: str) -> AbortResult:
                    if on_abort is not None:
                        on_abort(reason)
                    return AbortResult(reason=reason)

                sel = context.selected_requirements
                req_dict: dict[str, Any] = (
                    sel.model_dump(by_alias=True) if hasattr(sel, "model_dump") else dict(sel)
                )
                live_asset = str(req_dict.get("asset") or "")
                live_network = str(req_dict.get("network") or "")
                live_pay_to = req_dict.get("payTo") or req_dict.get("pay_to")
                live_amount = str(
                    req_dict.get("maxAmountRequired")
                    or req_dict.get("max_amount_required")
                    or req_dict.get("amount")
                    or "0"
                )

                if not is_usdc_asset(live_asset, wallet_provider):
                    return _abort(
                        f'Only USDC payments are supported; live 402 challenge requested asset "{live_asset}".'
                    )

                limit_check = validate_payment_limit(live_amount, self._config.max_payment_usdc)
                if not limit_check["is_valid"]:
                    return _abort(
                        f'Live 402 payment of {limit_check["requested_amount"]} USDC exceeds max_payment_usdc ({limit_check["max_amount"]} USDC).'
                    )

                if live_network not in wallet_networks:
                    return _abort(
                        f'Live 402 network "{live_network}" does not match wallet networks ({", ".join(wallet_networks)}).'
                    )

                if effective_selected_option is not None:
                    if (
                        effective_selected_option.asset
                        and live_asset.lower() != effective_selected_option.asset.lower()
                    ):
                        return _abort(
                            f'Live 402 asset "{live_asset}" does not match approved asset "{effective_selected_option.asset}".'
                        )
                    if effective_selected_option.pay_to and isinstance(live_pay_to, str):
                        matches_pay_to = (
                            live_pay_to.lower() == effective_selected_option.pay_to.lower()
                            if effective_selected_option.pay_to.startswith("0x")
                            else live_pay_to == effective_selected_option.pay_to
                        )
                        if not matches_pay_to:
                            return _abort(
                                f'Live 402 payTo "{live_pay_to}" does not match approved payTo "{effective_selected_option.pay_to}".'
                            )
                    exp_max = (
                        effective_selected_option.max_amount_required
                        or effective_selected_option.amount
                    )
                    if (
                        exp_max
                        and exp_max.isdigit()
                        and live_amount.isdigit()
                        and int(live_amount) > int(exp_max)
                    ):
                        return _abort(
                            f"Live 402 amount ({live_amount}) exceeds approved amount ({exp_max})."
                        )

                if self._config.spend_policy is not None:
                    eff_policy = {"allowLoopbackHttp": True, **self._config.spend_policy}
                    decision = evaluate_pre_sign_policy(
                        {"url": request_url, "challenge": req_dict},
                        eff_policy,
                        self._spend_ledger,
                    )
                    if not decision["allow"]:
                        return _abort(f'[{decision["code"]}] {decision["reason"]}')
                    if on_reservation is not None:
                        on_reservation(
                            {
                                "reservationId": decision["reservationId"],
                                "challenge": decision["challenge"],
                                "origin": decision["origin"],
                            }
                        )
                return None

            client.on_before_payment_creation(_before_hook)

        return client

    def _resolve_expected_issuer_keys(self, url: str) -> list[str] | None:
        """Resolve pinned Ed25519 seller public keys for a service URL.

        Args:
            url: Target service URL.

        Returns:
            List of base64 public keys if configured, otherwise None.

        """
        configured = self._config.expected_issuer_public_keys
        if configured is None:
            return None
        if isinstance(configured, list):
            return configured
        parsed = urlparse(url)
        origin = f"{parsed.scheme}://{parsed.netloc}".lower()
        for key_origin, keys in configured.items():
            if key_origin.lower() == origin:
                return keys
        return None

    def _evaluate_delivery_receipt(
        self,
        *,
        final_url: str,
        method: str,
        request_body: str | None,
        response: requests.Response,
        raw_body_text: str | None,
        payment_occurred: bool,
        expected_pay_to: str | None = None,
        reservation: dict[str, Any] | None = None,
    ) -> dict[str, Any] | None:
        """Evaluate post-delivery Payment-Receipt headers and update the spend ledger.

        Args:
            final_url: Final request URL including query params.
            method: HTTP method.
            request_body: Optional serialized request body.
            response: HTTP response object.
            raw_body_text: Optional raw UTF-8 response body text.
            payment_occurred: True if payment was made or reserved on this request.
            expected_pay_to: Optional expected payTo address.
            reservation: Optional active spend ledger reservation.

        Returns:
            Structured delivery receipt verdict dictionary, or None.

        """
        raw_hdr = response.headers.get("payment-receipt") or response.headers.get(
            "x-paxiom-receipt"
        )
        should_verify = bool(raw_hdr) or (
            payment_occurred and self._config.require_delivery_receipt
        )

        if not should_verify:
            if reservation and reservation.get("reservationId") and self._spend_ledger is not None:
                if response.status_code == 200:
                    self._spend_ledger.commit(reservation["reservationId"])
                else:
                    self._spend_ledger.release(
                        reservation["reservationId"],
                        record_failure=True,
                        failure_reason=f"http_{response.status_code}",
                    )
            return None

        policy = self._config.spend_policy or {}
        arbiter = evaluate_delivery_arbiter(
            {
                "origin": (reservation or {}).get("origin"),
                "reservationId": (reservation or {}).get("reservationId"),
                "challenge": (reservation or {}).get("challenge"),
                "request": {
                    "url": final_url,
                    "method": method,
                    "body": request_body or "",
                },
                "response": response,
                "body": raw_body_text or "",
            },
            ledger=self._spend_ledger,
            expected_issuer_public_keys=self._resolve_expected_issuer_keys(final_url),
            expected_pay_to=expected_pay_to,
            require_receipt=self._config.require_delivery_receipt or bool(raw_hdr),
            max_consecutive_failures=int(policy.get("maxConsecutiveFailures", 3)),
            cooldown_ms=int(policy.get("cooldownMs", 300_000)),
        )
        return {
            "valid": arbiter["ok"],
            "action": arbiter["action"],
            "reasonCode": arbiter["reasonCode"],
            "reason": arbiter["reason"],
            "settlementFinality": arbiter["settlementFinality"],
            "receiptHash": arbiter["receiptHash"],
            "paymentInfoHash": arbiter["paymentInfoHash"],
            "captureAmountAtomic": str(arbiter["captureAmountAtomic"]),
            "fraudEvidence": arbiter["fraudEvidence"],
        }

    def _read_response_data_and_raw_text(
        self, response: requests.Response
    ) -> tuple[Any, str | None]:
        """Read raw response text and parse JSON when applicable.

        Args:
            response: The requests Response object.

        Returns:
            Tuple of parsed data and raw UTF-8 text (if available).

        """
        raw_text = getattr(response, "text", None)
        content_type = response.headers.get("content-type", "")
        if isinstance(raw_text, str):
            if "application/json" in content_type:
                try:
                    return json.loads(raw_text), raw_text
                except Exception:
                    return raw_text, raw_text
            return raw_text, raw_text
        return self._parse_response_data(response), None

    def _parse_response_data(self, response: requests.Response) -> Any:
        """Parse response data based on content type.

        Args:
            response: The requests Response object

        Returns:
            Parsed response data

        """
        content_type = response.headers.get("content-type", "")

        if "application/json" in content_type:
            try:
                return response.json()
            except Exception:
                return response.text

        return response.text


def x402_action_provider(config: X402Config | None = None) -> x402ActionProvider:
    """Create a new x402 action provider.

    Args:
        config: Optional configuration for service registration and payment limits

    Returns:
        x402ActionProvider: A new x402 action provider instance.

    """
    return x402ActionProvider(config)
