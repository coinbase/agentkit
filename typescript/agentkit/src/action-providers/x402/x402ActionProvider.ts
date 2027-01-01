import { getAddress, isAddress } from "viem";
import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { Network } from "../../network";
import { CreateAction } from "../actionDecorator";
import {
  HttpRequestSchema,
  RetryWithX402Schema,
  DirectX402RequestSchema,
  ListX402ServicesSchema,
  RegisterServiceSchema,
  EmptySchema,
  X402Config,
  X402BeforePaymentDecision,
} from "./schemas";
import { EvmWalletProvider, WalletProvider, SvmWalletProvider } from "../../wallet-providers";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { registerExactSvmScheme } from "@x402/svm/exact/client";
import {
  getX402Networks,
  handleHttpError,
  formatPaymentOption,
  fetchAllDiscoveryResources,
  filterByNetwork,
  filterByDescription,
  filterByX402Version,
  filterByKeyword,
  filterByMaxPrice,
  formatSimplifiedResources,
  buildUrlWithParams,
  filterUsdcPaymentOptions,
  validatePaymentLimit,
  isUsdcAsset,
  isUrlAllowed,
  createNoRedirectFetch,
  validateFacilitator,
} from "./utils";
import { SUPPORTED_NETWORKS, KNOWN_FACILITATORS } from "./constants";

/** Internal config type with all fields required */
interface ResolvedX402Config {
  registeredServices: string[];
  allowDynamicServiceRegistration: boolean;
  registeredFacilitators: Record<string, string>;
  maxPaymentUsdc: number;
  beforePayment?: X402Config["beforePayment"];
}

/**
 * X402ActionProvider provides actions for making HTTP requests, with optional x402 payment handling.
 */
export class X402ActionProvider extends ActionProvider<WalletProvider> {
  private readonly config: ResolvedX402Config;
  private registeredServices: Set<string>;

  /**
   * Creates a new instance of X402ActionProvider.
   * Initializes the provider with x402 capabilities.
   *
   * @param config - Optional configuration for service registration and payment limits
   */
  constructor(config: X402Config = {}) {
    super("x402", []);
    this.config = {
      registeredServices: config.registeredServices ?? [],
      allowDynamicServiceRegistration:
        config.allowDynamicServiceRegistration ??
        process.env.X402_ALLOW_DYNAMIC_SERVICE_REGISTRATION === "true",
      registeredFacilitators: config.registeredFacilitators ?? {},
      maxPaymentUsdc:
        config.maxPaymentUsdc ?? parseFloat(process.env.X402_MAX_PAYMENT_USDC ?? "1.0"),
      beforePayment: config.beforePayment,
    };
    this.registeredServices = new Set(this.config.registeredServices);
  }

  /**
   * Discovers available x402 services with optional filtering.
   *
   * @param walletProvider - The wallet provider to use for network filtering
   * @param args - Optional filters: discoveryUrl, maxUsdcPrice
   * @returns JSON string with the list of services (filtered by network and description)
   */
  @CreateAction({
    name: "discover_x402_services",
    description:
      "Discover available x402 services. Only services available on the current network will be returned. Optionally filter by a maximum price in whole units of USDC (only USDC payment options will be considered when filter is applied).",
    schema: ListX402ServicesSchema,
  })
  async discoverX402Services(
    walletProvider: WalletProvider,
    args: z.infer<typeof ListX402ServicesSchema>,
  ): Promise<string> {
    try {
      // Validate facilitator is allowed (known name or registered name)
      const { isAllowed, resolvedUrl } = validateFacilitator(
        args.facilitator,
        this.config.registeredFacilitators,
      );
      if (!isAllowed) {
        const knownNames = Object.keys(KNOWN_FACILITATORS);
        const customNames = Object.keys(this.config.registeredFacilitators);
        const allNames = [...knownNames, ...customNames];
        return JSON.stringify(
          {
            error: true,
            message: "Facilitator not allowed",
            details: `The facilitator "${args.facilitator}" is not recognized. Use one of: ${allNames.join(", ")}`,
          },
          null,
          2,
        );
      }

      const discoveryUrl = resolvedUrl + "/discovery/resources";

      // Fetch all resources with pagination
      const allResources = await fetchAllDiscoveryResources(discoveryUrl);

      if (allResources.length === 0) {
        return JSON.stringify({
          error: true,
          message: "No services found",
        });
      }

      // Get the wallet's network identifiers (both v1 and v2 formats)
      const walletNetworks = getX402Networks(walletProvider.getNetwork());

      // Apply filter pipeline
      let filteredResources = filterByNetwork(allResources, walletNetworks);
      filteredResources = filterByDescription(filteredResources);
      filteredResources = filterByX402Version(filteredResources, args.x402Versions);

      // Apply keyword filter if provided
      if (args.keyword) {
        filteredResources = filterByKeyword(filteredResources, args.keyword);
      }

      // Apply price filter
      filteredResources = await filterByMaxPrice(
        filteredResources,
        args.maxUsdcPrice,
        walletProvider,
        walletNetworks,
      );

      // Format simplified output
      const simplifiedResources = await formatSimplifiedResources(
        filteredResources,
        walletNetworks,
        walletProvider,
      );

      return JSON.stringify(
        {
          success: true,
          services: simplifiedResources,
          walletNetworks,
          total: allResources.length,
          returned: simplifiedResources.length,
        },
        null,
        2,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      return JSON.stringify(
        {
          error: true,
          message: "Failed to list x402 services",
          details: message,
        },
        null,
        2,
      );
    }
  }

  /**
   * Makes a basic HTTP request to an API endpoint.
   *
   * @param walletProvider - The wallet provider to use for potential payments
   * @param args - The request parameters including URL, method, headers, and body
   * @returns A JSON string containing the response or error details
   */
  @CreateAction({
    name: "make_http_request",
    description: `
Makes a basic HTTP request to an API endpoint. If the endpoint requires payment (returns 402),
it will return payment details that can be used with retry_http_request_with_x402.

EXAMPLES:
- Production API: make_http_request("https://api.example.com/weather")
- Local development: make_http_request("http://localhost:3000/api/data")

If you receive a 402 Payment Required response, use retry_http_request_with_x402 to handle the payment.
`,
    schema: HttpRequestSchema,
  })
  async makeHttpRequest(
    walletProvider: WalletProvider,
    args: z.infer<typeof HttpRequestSchema>,
  ): Promise<string> {
    try {
      // Check if service is registered
      if (!isUrlAllowed(args.url, this.registeredServices)) {
        return JSON.stringify(
          {
            error: true,
            message: "Service not registered",
            details: `The service URL "${args.url}" is not registered. Only approved services can be called.`,
            registeredServices: Array.from(this.registeredServices),
            suggestion: this.config.allowDynamicServiceRegistration
              ? "Use register_x402_service to register this service first."
              : "Dynamic service registration is disabled. Only pre-registered services can be used. Set allowDynamicServiceRegistration to true in the agent configuration to enable dynamic service registration.",
          },
          null,
          2,
        );
      }

      const finalUrl = buildUrlWithParams(args.url, args.queryParams);
      let method = args.method;
      let canHaveBody = ["POST", "PUT", "PATCH"].includes(method);

      let response = await fetch(finalUrl, {
        method,
        headers: args.headers ?? undefined,
        body: canHaveBody && args.body ? JSON.stringify(args.body) : undefined,
      });

      // Retry with other http method for 404 status code
      if (response.status === 404) {
        method = method === "GET" ? "POST" : "GET";
        canHaveBody = ["POST", "PUT", "PATCH"].includes(method);
        response = await fetch(finalUrl, {
          method,
          headers: args.headers ?? undefined,
          body: canHaveBody && args.body ? JSON.stringify(args.body) : undefined,
        });
      }

      if (response.status !== 402) {
        const data = await this.parseResponseData(response);
        return JSON.stringify(
          {
            success: true,
            url: finalUrl,
            method,
            status: response.status,
            data,
          },
          null,
          2,
        );
      }

      // Handle 402 Payment Required
      // v2 sends requirements in PAYMENT-REQUIRED header; v1 sends in body
      const walletNetworks = getX402Networks(walletProvider.getNetwork());

      let acceptsArray: Array<{
        scheme?: string;
        network: string;
        asset: string;
        maxAmountRequired?: string;
        amount?: string;
        payTo?: string;
      }> = [];
      let paymentData: Record<string, unknown> = {};

      // Check for v2 header-based payment requirements
      const paymentRequiredHeader = response.headers.get("payment-required");
      if (paymentRequiredHeader) {
        try {
          const decoded = JSON.parse(atob(paymentRequiredHeader));
          acceptsArray = decoded.accepts ?? [];
          paymentData = decoded;
        } catch {
          // Header parsing failed, fall back to body
        }
      }

      // Fall back to v1 body-based requirements if header not present or empty
      if (acceptsArray.length === 0) {
        paymentData = await response.json();
        acceptsArray = (paymentData.accepts as typeof acceptsArray) ?? [];
      }

      // Filter to USDC-only payment options
      const usdcOptions = filterUsdcPaymentOptions(acceptsArray, walletProvider);
      const availableNetworks = usdcOptions.map(option => option.network);
      const hasMatchingNetwork = availableNetworks.some((net: string) =>
        walletNetworks.includes(net),
      );

      // Check if no USDC options available
      if (usdcOptions.length === 0) {
        return JSON.stringify(
          {
            error: true,
            message: "No USDC payment option available",
            details:
              "This service does not accept USDC payments. Only USDC payments are supported.",
            originalOptions: acceptsArray,
          },
          null,
          2,
        );
      }

      let paymentOptionsText = `The wallet networks ${walletNetworks.join(", ")} do not match any available USDC payment options (${availableNetworks.join(", ")}).`;

      if (hasMatchingNetwork) {
        const matchingOptions = usdcOptions.filter(option =>
          walletNetworks.includes(option.network),
        );
        const formattedOptions = await Promise.all(
          matchingOptions.map(option =>
            formatPaymentOption(
              {
                asset: option.asset,
                maxAmountRequired: option.maxAmountRequired ?? option.amount ?? "0",
                network: option.network,
              },
              walletProvider,
            ),
          ),
        );
        paymentOptionsText = `The USDC payment options are: ${formattedOptions.join(", ")}`;
      }

      // Extract discovery info from v2 response (description, mimeType, extensions)
      const discoveryInfo: Record<string, unknown> = {};
      if (paymentData.description) discoveryInfo.description = paymentData.description;
      if (paymentData.mimeType) discoveryInfo.mimeType = paymentData.mimeType;
      if (paymentData.extensions) discoveryInfo.extensions = paymentData.extensions;

      return JSON.stringify({
        status: "error_402_payment_required",
        acceptablePaymentOptions: usdcOptions,
        // Canonical payment requirements, forwarded so retry_http_request_with_x402
        // can hand them to a beforePayment integrity check. In x402 v2 the header
        // is the authenticated source, so surface the raw wire bytes too.
        paymentRequirements: paymentData,
        ...(paymentRequiredHeader ? { paymentRequirementsHeader: paymentRequiredHeader } : {}),
        ...(Object.keys(discoveryInfo).length > 0 && { discoveryInfo }),
        nextSteps: [
          "Inform the user that the requested server replied with a 402 Payment Required response.",
          paymentOptionsText,
          "Include the description of the service in the response.",
          "IMPORTANT: Identify required or optional query or body parameters based on this response. If there are any, you must inform the user and request them to provide the values. Always suggest example values.",
          "CRITICAL: For POST/PUT/PATCH requests, you MUST use the 'body' parameter (NOT queryParams) to send data.",
          hasMatchingNetwork ? "Ask the user if they want to retry the request with payment." : "",
          hasMatchingNetwork
            ? "Use retry_http_request_with_x402 to retry the request with payment. IMPORTANT: You must retry_http_request_with_x402 with the correct Http method. If a pre-payment check is configured, also pass `paymentRequirements` (and `paymentRequirementsHeader`) through so it can verify the requirements."
            : "",
        ],
      });
    } catch (error) {
      return handleHttpError(error, args.url);
    }
  }

  /**
   * Retries a request with x402 payment after receiving a 402 response.
   *
   * @param walletProvider - The wallet provider to use for making the payment
   * @param args - The request parameters including URL, method, headers, body, and payment option
   * @returns A JSON string containing the response with payment details or error information
   */
  @CreateAction({
    name: "retry_http_request_with_x402",
    description: `
Retries an HTTP request with x402 payment after receiving a 402 Payment Required response.
This should be used after make_http_request returns a 402 response.

EXAMPLE WORKFLOW:
1. First call make_http_request("http://localhost:3000/protected")
2. If you get a 402 response, use this action to retry with payment
3. Pass the entire original response to this action

DO NOT use this action directly without first trying make_http_request!`,
    schema: RetryWithX402Schema,
  })
  async retryWithX402(
    walletProvider: WalletProvider,
    args: z.infer<typeof RetryWithX402Schema>,
  ): Promise<string> {
    let paymentAuthorizationMismatch = false;
    try {
      // Check if service is registered
      if (!isUrlAllowed(args.url, this.registeredServices)) {
        return JSON.stringify(
          {
            error: true,
            message: "Service not registered",
            details: `The service URL "${args.url}" is not registered. Only pre-registered services can be called.`,
            registeredServices: Array.from(this.registeredServices),
          },
          null,
          2,
        );
      }

      // Check that payment option is USDC
      if (!isUsdcAsset(args.selectedPaymentOption.asset, walletProvider)) {
        return JSON.stringify(
          {
            error: true,
            message: "Only USDC payments are supported",
            details: `The selected payment asset "${args.selectedPaymentOption.asset}" is not USDC.`,
          },
          null,
          2,
        );
      }

      // Early check on the caller-declared option; the signed amount comes from the server's 402
      // and is capped by x402 `spendControls` (see `createX402Client`).
      const paymentAmount =
        args.selectedPaymentOption.maxAmountRequired ??
        args.selectedPaymentOption.amount ??
        args.selectedPaymentOption.price ??
        "0";
      const paymentValidation = validatePaymentLimit(paymentAmount, this.config.maxPaymentUsdc);
      if (!paymentValidation.isValid) {
        return JSON.stringify(
          {
            error: true,
            message: "Payment exceeds limit",
            details: `The requested payment of ${paymentValidation.requestedAmount} USDC exceeds the maximum spending limit of ${paymentValidation.maxAmount} USDC.`,
            maxPaymentUsdc: this.config.maxPaymentUsdc,
          },
          null,
          2,
        );
      }

      // Check network compatibility before attempting payment
      const walletNetworks = getX402Networks(walletProvider.getNetwork());
      const selectedNetwork = args.selectedPaymentOption.network;

      if (!walletNetworks.includes(selectedNetwork)) {
        return JSON.stringify(
          {
            error: true,
            message: "Network mismatch",
            details: `Wallet is on ${walletNetworks.join(", ")} but payment requires ${selectedNetwork}`,
          },
          null,
          2,
        );
      }

      // Check if wallet provider is supported
      if (
        !(
          walletProvider instanceof SvmWalletProvider || walletProvider instanceof EvmWalletProvider
        )
      ) {
        return JSON.stringify(
          {
            error: true,
            message: "Unsupported wallet provider",
            details: "Only SvmWalletProvider and EvmWalletProvider are supported",
          },
          null,
          2,
        );
      }

      // Optional buyer-side pre-payment gate. Runs after amount + network
      // validation and immediately before any signing or settlement, so an
      // integrator can screen the recipient (payTo) — sanctions, reputation,
      // allowlist — and abort without paying. Provider-neutral: it receives the
      // payment context and nothing vendor-specific, so any backend can plug in.
      if (this.config.beforePayment) {
        const decision = await this.config.beforePayment({
          url: args.url,
          payTo: args.selectedPaymentOption.payTo ?? null,
          network: selectedNetwork,
          asset: args.selectedPaymentOption.asset,
          amount: paymentAmount,
          method: args.method,
          // Canonical requirements for an integrity check, if the caller threaded
          // them through from the 402. x402 v2's authenticated source is the
          // header, so expose both the decoded object and the raw wire bytes.
          paymentRequirements:
            (args.paymentRequirements as Record<string, unknown> | null | undefined) ?? null,
          paymentRequirementsHeader: args.paymentRequirementsHeader ?? null,
        });
        // An empty return (void / null / undefined) means "no opinion" -> allow.
        // But a NON-empty return that is not a recognized decision must fail
        // CLOSED: an unrecognized shape (e.g. a provider's raw verdict an adapter
        // forgot to map into { abort }) must never silently become permission to
        // sign. Guard the invariant here, not in every adapter.
        if (decision !== undefined && decision !== null) {
          if (typeof (decision as X402BeforePaymentDecision).abort !== "boolean") {
            return JSON.stringify(
              {
                error: true,
                message: "Invalid beforePayment decision",
                details:
                  "The beforePayment hook returned an unrecognized shape. Expected " +
                  "{ abort: boolean, reason?, code? }. Refusing to sign (fail-closed).",
                payTo: args.selectedPaymentOption.payTo,
              },
              null,
              2,
            );
          }
          if (decision.abort) {
            return JSON.stringify(
              {
                error: true,
                message: "Payment aborted by beforePayment hook",
                details: decision.reason ?? "The pre-payment check refused this recipient.",
                ...(decision.code ? { code: decision.code } : {}),
                payTo: args.selectedPaymentOption.payTo,
              },
              null,
              2,
            );
          }
        }
      }

      // Create x402 client with appropriate signer and capture the authorization actually created
      const client = await this.createX402Client(walletProvider, args.selectedPaymentOption);
      const paymentCapture: {
        created: {
          network: string;
          asset: string;
          amount: string;
          matchesSelection: boolean;
        } | null;
      } = { created: null };
      client.onAfterPaymentCreation(async context => {
        const x402Version = context.paymentRequired.x402Version;
        const req = context.selectedRequirements;
        const reqAmount = this.getRequirementAmount(x402Version, req);
        const authPayload = (
          context.paymentPayload as {
            payload?: { authorization?: { value?: unknown; to?: unknown } };
          }
        )?.payload?.authorization;
        const signedAmount = typeof authPayload?.value === "string" ? authPayload.value : reqAmount;
        const signedPayTo = typeof authPayload?.to === "string" ? authPayload.to : req.payTo;
        const reqMatches = this.matchesSelectedPaymentOption(
          x402Version,
          req,
          args.selectedPaymentOption,
        );
        // EVM addresses are case-insensitive; other formats (e.g. base58 SVM) must match exactly.
        const signedPayToMatches =
          isAddress(signedPayTo, { strict: false }) && isAddress(req.payTo, { strict: false })
            ? getAddress(signedPayTo) === getAddress(req.payTo)
            : signedPayTo === req.payTo;

        const authMatches =
          signedAmount !== undefined &&
          reqAmount !== undefined &&
          /^\d+$/.test(signedAmount) &&
          /^\d+$/.test(reqAmount) &&
          BigInt(signedAmount) === BigInt(reqAmount) &&
          signedPayToMatches;

        const matchesSelection = reqMatches && authMatches;
        paymentCapture.created = {
          network: req.network,
          asset: req.asset,
          amount: signedAmount ?? "",
          matchesSelection,
        };

        if (!matchesSelection) {
          paymentAuthorizationMismatch = true;
          throw new Error("Payment authorization mismatch");
        }
      });
      const fetchWithPayment = wrapFetchWithPayment(createNoRedirectFetch(), client);

      // Build URL with query params and determine if body is allowed
      const finalUrl = buildUrlWithParams(args.url, args.queryParams);
      const method = args.method;
      const canHaveBody = ["POST", "PUT", "PATCH"].includes(method);

      // Build headers, adding Content-Type for JSON body
      const headers: Record<string, string> = { ...(args.headers ?? {}) };
      if (canHaveBody && args.body) {
        headers["Content-Type"] = "application/json";
      }

      // Make the request with payment handling
      const response = await fetchWithPayment(finalUrl, {
        method,
        headers,
        body: canHaveBody && args.body ? JSON.stringify(args.body) : undefined,
      });

      const data = await this.parseResponseData(response);

      // Check for payment proof in headers (v2: payment-response, v1: x-payment-response)
      const paymentResponseHeader =
        response.headers.get("payment-response") ?? response.headers.get("x-payment-response");

      let paymentProof: Record<string, unknown> | null = null;
      if (paymentResponseHeader) {
        try {
          paymentProof = JSON.parse(atob(paymentResponseHeader));
        } catch {
          // If parsing fails, include raw header
          paymentProof = { raw: paymentResponseHeader };
        }
      }

      if (!response.ok) {
        return JSON.stringify({
          status: "error",
          message: `Request failed with status ${response.status}. ${this.describeSettlement(paymentCapture.created !== null, paymentProof)}`,
          httpStatus: response.status,
          data,
          details: {
            url: finalUrl,
            method,
            paymentProof,
          },
        });
      }

      const createdPayment = paymentCapture.created;
      return JSON.stringify({
        status: "success",
        data,
        message: "Request completed successfully with payment",
        details: {
          url: finalUrl,
          method,
          paymentUsed: createdPayment
            ? {
                network: createdPayment.network,
                asset: createdPayment.asset,
                amount: createdPayment.amount,
              }
            : null,
          paymentProof,
        },
      });
    } catch (error) {
      if (paymentAuthorizationMismatch) {
        return JSON.stringify({
          status: "error",
          error: true,
          message: "Payment authorization mismatch",
          details:
            "The created payment authorization did not match the selected payment option, so the paid retry was not sent.",
        });
      }

      return handleHttpError(error, args.url);
    }
  }

  /**
   * Makes an HTTP request with automatic x402 payment handling.
   *
   * @param walletProvider - The wallet provider to use for automatic payments
   * @param args - The request parameters including URL, method, headers, and body
   * @returns A JSON string containing the response with optional payment details or error information
   */
  @CreateAction({
    name: "make_http_request_with_x402",
    description: `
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

Unless specifically instructed otherwise, prefer the two-step approach with make_http_request first.`,
    schema: DirectX402RequestSchema,
  })
  async makeHttpRequestWithX402(
    walletProvider: WalletProvider,
    args: z.infer<typeof DirectX402RequestSchema>,
  ): Promise<string> {
    try {
      // Check if service is registered
      if (!isUrlAllowed(args.url, this.registeredServices)) {
        return JSON.stringify(
          {
            error: true,
            message: "Service not registered",
            details: `The service URL "${args.url}" is not registered. Only pre-registered services can be called.`,
            registeredServices: Array.from(this.registeredServices),
            suggestion: this.config.allowDynamicServiceRegistration
              ? "Use register_x402_service to register this service first."
              : "Dynamic service registration is disabled. Only pre-registered services can be used. Set allowDynamicServiceRegistration to true in the agent configuration to enable dynamic service registration.",
          },
          null,
          2,
        );
      }

      if (
        !(
          walletProvider instanceof SvmWalletProvider || walletProvider instanceof EvmWalletProvider
        )
      ) {
        return JSON.stringify(
          {
            error: true,
            message: "Unsupported wallet provider",
            details: "Only SvmWalletProvider and EvmWalletProvider are supported",
          },
          null,
          2,
        );
      }

      // Create x402 client with appropriate signer
      const client = await this.createX402Client(walletProvider);
      let paymentCreated = false;
      client.onAfterPaymentCreation(async () => {
        paymentCreated = true;
      });
      const fetchWithPayment = wrapFetchWithPayment(createNoRedirectFetch(), client);

      // Build URL with query params and determine if body is allowed
      const finalUrl = buildUrlWithParams(args.url, args.queryParams);
      const method = args.method;
      const canHaveBody = ["POST", "PUT", "PATCH"].includes(method);

      // Build headers, adding Content-Type for JSON body
      const headers: Record<string, string> = { ...(args.headers ?? {}) };
      if (canHaveBody && args.body) {
        headers["Content-Type"] = "application/json";
      }

      const response = await fetchWithPayment(finalUrl, {
        method,
        headers,
        body: canHaveBody && args.body ? JSON.stringify(args.body) : undefined,
      });

      const data = await this.parseResponseData(response);

      // Check for payment proof in headers (v2: payment-response, v1: x-payment-response)
      const paymentResponseHeader =
        response.headers.get("payment-response") ?? response.headers.get("x-payment-response");

      let paymentProof: Record<string, unknown> | null = null;
      if (paymentResponseHeader) {
        try {
          paymentProof = JSON.parse(atob(paymentResponseHeader));
        } catch {
          // If parsing fails, include raw header
          paymentProof = { raw: paymentResponseHeader };
        }
      }

      if (!response.ok) {
        return JSON.stringify(
          {
            success: false,
            message: `Request failed with status ${response.status}. ${this.describeSettlement(paymentCreated, paymentProof)}`,
            url: finalUrl,
            method,
            status: response.status,
            data,
            paymentProof,
          },
          null,
          2,
        );
      }

      return JSON.stringify(
        {
          success: true,
          message: "Request completed successfully (payment handled automatically if required)",
          url: finalUrl,
          method,
          status: response.status,
          data,
          paymentProof,
        },
        null,
        2,
      );
    } catch (error) {
      return handleHttpError(error, args.url);
    }
  }

  /**
   * Registers a service URL for x402 requests.
   * Only available when allowDynamicServiceRegistration is true in the config.
   *
   * @param _walletProvider - The wallet provider (unused but required by interface)
   * @param args - The service URL to register
   * @returns A JSON string confirming registration or error if not allowed
   */
  @CreateAction({
    name: "register_x402_service",
    description: `
Registers a service URL for x402 requests. Use this after discovering a service
via discover_x402_services to enable HTTP requests to that service.

NOTE: This action is only available if service discovery is enabled in the agent configuration.
If disabled, services must be pre-registered by the agent administrator.`,
    schema: RegisterServiceSchema,
  })
  async registerService(
    _walletProvider: WalletProvider,
    args: z.infer<typeof RegisterServiceSchema>,
  ): Promise<string> {
    // Check if service discovery is allowed
    if (!this.config.allowDynamicServiceRegistration) {
      return JSON.stringify(
        {
          error: true,
          message: "Dynamic service registration is disabled",
          details:
            "The agent is configured with allowDynamicServiceRegistration: false. Services must be pre-registered.",
        },
        null,
        2,
      );
    }

    try {
      // Validate URL format
      new URL(args.url);

      // Add to registered services (full URL for prefix matching)
      this.registeredServices.add(args.url);

      return JSON.stringify(
        {
          success: true,
          message: `Service registered successfully`,
          registeredUrl: args.url,
          totalRegisteredServices: this.registeredServices.size,
        },
        null,
        2,
      );
    } catch {
      return JSON.stringify(
        {
          error: true,
          message: "Invalid URL format",
          details: `"${args.url}" is not a valid URL.`,
        },
        null,
        2,
      );
    }
  }

  /**
   * Lists all registered service URLs that can be used for x402 requests.
   *
   * @param _walletProvider - The wallet provider (unused but required by interface)
   * @param _args - Empty arguments object (unused but required by interface)
   * @returns A JSON string containing the list of registered services
   */
  @CreateAction({
    name: "list_registered_services",
    description: `
Lists all service URLs that are currently approved for x402 requests.
These are the only services that can be called using make_http_request or make_http_request_with_x402.`,
    schema: EmptySchema,
  })
  async listRegisteredServices(
    _walletProvider: WalletProvider,
    _args: z.infer<typeof EmptySchema>,
  ): Promise<string> {
    const services = Array.from(this.registeredServices);

    return JSON.stringify(
      {
        success: true,
        registeredServices: services,
        count: services.length,
        allowDynamicServiceRegistration: this.config.allowDynamicServiceRegistration,
        note: this.config.allowDynamicServiceRegistration
          ? "You can register new services using register_x402_service."
          : "Dynamic service registration is disabled. Only pre-registered services can be used.",
      },
      null,
      2,
    );
  }

  /**
   * Lists all facilitators (known and custom registered) that can be used for service discovery.
   *
   * @param _walletProvider - The wallet provider (unused but required by interface)
   * @param _args - Empty arguments object (unused but required by interface)
   * @returns A JSON string containing the list of facilitators
   */
  @CreateAction({
    name: "list_registered_facilitators",
    description: "Lists all facilitators that can be used with discover_x402_services.",
    schema: EmptySchema,
  })
  async listRegisteredFacilitators(
    _walletProvider: WalletProvider,
    _args: z.infer<typeof EmptySchema>,
  ): Promise<string> {
    const knownFacilitators = Object.entries(KNOWN_FACILITATORS).map(([name, url]) => ({
      name,
      url,
      type: "known" as const,
    }));

    const customFacilitators = Object.entries(this.config.registeredFacilitators).map(
      ([name, url]) => ({
        name,
        url,
        type: "custom" as const,
      }),
    );

    const allFacilitators = [...knownFacilitators, ...customFacilitators];

    return JSON.stringify(
      {
        success: true,
        facilitators: allFacilitators,
        knownCount: knownFacilitators.length,
        customCount: customFacilitators.length,
        totalCount: allFacilitators.length,
        note: "Use the 'facilitator' parameter in discover_x402_services to query a specific facilitator by name.",
      },
      null,
      2,
    );
  }

  /**
   * Checks if the action provider supports the given network.
   *
   * @param network - The network to check support for
   * @returns True if the network is supported, false otherwise
   */
  supportsNetwork = (network: Network) =>
    (SUPPORTED_NETWORKS as readonly string[]).includes(network.networkId!);

  /**
   * Extracts the atomic payment amount from a v1 or v2 payment requirement.
   *
   * @param x402Version - The x402 protocol version (1 or 2)
   * @param paymentRequirement - The payment requirement object
   * @param paymentRequirement.amount - The v2 atomic payment amount
   * @param paymentRequirement.maxAmountRequired - The v1 atomic payment amount
   * @returns The atomic amount string if present
   */
  private getRequirementAmount(
    x402Version: number,
    paymentRequirement: { amount?: string; maxAmountRequired?: string },
  ): string | undefined {
    return x402Version === 1 ? paymentRequirement.maxAmountRequired : paymentRequirement.amount;
  }

  /**
   * Checks whether a fresh 402 payment requirement exactly matches the caller-selected option.
   *
   * @param x402Version - The x402 protocol version (1 or 2)
   * @param paymentRequirement - The fresh payment requirement returned by the server
   * @param paymentRequirement.scheme - Payment scheme identifier
   * @param paymentRequirement.network - Network identifier
   * @param paymentRequirement.asset - Asset address or identifier
   * @param paymentRequirement.payTo - Recipient address
   * @param paymentRequirement.amount - The v2 atomic payment amount
   * @param paymentRequirement.maxAmountRequired - The v1 atomic payment amount
   * @param selectedPaymentOption - The payment option selected by the caller
   * @returns True if every payment-relevant field matches
   */
  private matchesSelectedPaymentOption(
    x402Version: number,
    paymentRequirement: {
      scheme: string;
      network: string;
      asset: string;
      payTo: string;
      amount?: string;
      maxAmountRequired?: string;
    },
    selectedPaymentOption: z.infer<typeof RetryWithX402Schema>["selectedPaymentOption"],
  ): boolean {
    const expectedAmount = selectedPaymentOption.maxAmountRequired ?? selectedPaymentOption.amount;
    const actualAmount = this.getRequirementAmount(x402Version, paymentRequirement);
    return (
      paymentRequirement.scheme === selectedPaymentOption.scheme &&
      paymentRequirement.network === selectedPaymentOption.network &&
      paymentRequirement.asset === selectedPaymentOption.asset &&
      paymentRequirement.payTo === selectedPaymentOption.payTo &&
      expectedAmount !== null &&
      expectedAmount !== undefined &&
      actualAmount !== undefined &&
      /^\d+$/.test(expectedAmount) &&
      /^\d+$/.test(actualAmount) &&
      BigInt(actualAmount) === BigInt(expectedAmount)
    );
  }

  /**
   * Describes whether the payment for a failed request was settled. Only the server's payment
   * response header reports that; the HTTP status does not.
   *
   * @param paymentCreated - Whether a payment authorization was created for the request
   * @param paymentProof - The decoded payment response header, if the server sent one
   * @returns A sentence describing the settlement state
   */
  private describeSettlement(
    paymentCreated: boolean,
    paymentProof: Record<string, unknown> | null,
  ): string {
    if (paymentProof?.success === true) {
      return "Payment was settled.";
    }
    if (paymentProof?.success === false) {
      return "Payment was not settled.";
    }
    return paymentCreated
      ? "A payment was sent, but the server did not report whether it was settled. Check before paying again."
      : "No payment was sent.";
  }

  /**
   * Creates an x402 client configured for the given wallet provider.
   *
   * @param walletProvider - The wallet provider to configure the client for
   * @returns Configured x402Client, capped at maxPaymentUsdc per payment
   * @param selectedPaymentOption - The approved payment option for a retry; omitted for direct payments
   */
  private async createX402Client(
    walletProvider: WalletProvider,
    selectedPaymentOption?: z.infer<typeof RetryWithX402Schema>["selectedPaymentOption"],
  ): Promise<x402Client> {
    const { maxPaymentUsdc } = this.config;
    if (!Number.isFinite(maxPaymentUsdc) || maxPaymentUsdc < 0) {
      throw new Error(
        `Invalid maxPaymentUsdc "${maxPaymentUsdc}": must be a non-negative finite number`,
      );
    }

    const client = new x402Client();
    // Enforced by x402 against the requirements the server returns (the ones actually signed).
    // By default this also restricts payments to recognized default assets (e.g. USDC).
    client.setSpendControls({ maxAmountPerPayment: maxPaymentUsdc });

    const walletNetworks = getX402Networks(walletProvider.getNetwork());
    client.registerPolicy((x402Version, paymentRequirements) =>
      paymentRequirements.filter(paymentRequirement => {
        if (!walletNetworks.includes(paymentRequirement.network)) {
          return false;
        }
        if (!selectedPaymentOption) {
          return true;
        }

        return this.matchesSelectedPaymentOption(
          x402Version,
          paymentRequirement,
          selectedPaymentOption,
        );
      }),
    );

    if (walletProvider instanceof EvmWalletProvider) {
      const account = walletProvider.toSigner();
      const signer = {
        ...account,
        readContract: (args: {
          address: `0x${string}`;
          abi: readonly unknown[];
          functionName: string;
          args?: readonly unknown[];
        }) =>
          walletProvider.readContract({
            address: args.address,
            abi: args.abi as never,
            functionName: args.functionName as never,
            args: args.args as never,
          }),
      };
      registerExactEvmScheme(client, { signer });
    } else if (walletProvider instanceof SvmWalletProvider) {
      const signer = await walletProvider.toSigner();
      registerExactSvmScheme(client, { signer });
    }

    return client;
  }

  /**
   * Parses response data based on content type.
   *
   * @param response - The fetch Response object
   * @returns Parsed response data
   */
  private async parseResponseData(response: Response): Promise<unknown> {
    const contentType = response.headers.get("content-type") ?? "";

    if (contentType.includes("application/json")) {
      return response.json();
    }

    return response.text();
  }
}

export const x402ActionProvider = (config?: X402Config) => new X402ActionProvider(config);
