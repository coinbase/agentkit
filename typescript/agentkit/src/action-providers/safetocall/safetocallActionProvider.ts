import { getAddress } from "viem";
import { z } from "zod";
import { x402Client, x402HTTPClient, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import { getX402Networks } from "../x402/utils";
import {
  SAFETOCALL_DEFAULT_API_URL,
  SAFETOCALL_DEFAULT_MAX_PAYMENT_USDC,
  SAFETOCALL_DEFAULT_TIMEOUT_MS,
  SAFETOCALL_FREE_TIER_HEADER,
  SAFETOCALL_MAX_ERROR_LENGTH,
  SAFETOCALL_MAX_TEXT_LENGTH,
} from "./constants";
import { cleanText } from "./sanitize";
import { CheckContractBeforeSendSchema } from "./schemas";
import { createGuardedFetch, isPinnedPaymentOption, validateApiBaseUrl } from "./transport";
import { SafeToCallActionProviderConfig } from "./types";
import {
  buildCheckUrl,
  errorDetails,
  formatAnswer,
  freeTierMessage,
  parseBody,
  parsePaymentRequired,
  summarizePaymentOptions,
  utcDay,
} from "./utils";

/** Internal config type with resolved defaults */
interface ResolvedSafeToCallConfig {
  apiBaseUrl: string;
  fetch?: typeof fetch;
  payWithWallet: boolean;
  maxPaymentUsdc: number;
  useFreeTier: boolean;
  timeoutMs: number;
}

/**
 * SafeToCallActionProvider checks an EVM contract with the SafeToCall API before a transaction is
 * sent to it: recent code changes (proxy upgrades), queued timelock changes and their ETA, and who
 * can change the contract. Read-only; each check is paid per call over x402 or via the free tier.
 */
export class SafeToCallActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly config: ResolvedSafeToCallConfig;
  private freeTierCache: { key: string; header: string } | null = null;

  /**
   * Creates a new SafeToCallActionProvider.
   *
   * @param config - Optional configuration (API base URL, payment and free-tier options)
   * @throws When the API base URL is not a plain https:// URL
   */
  constructor(config: SafeToCallActionProviderConfig = {}) {
    super("safetocall", []);
    this.config = {
      apiBaseUrl: validateApiBaseUrl(
        config.apiBaseUrl || process.env.SAFETOCALL_API_URL || SAFETOCALL_DEFAULT_API_URL,
      ),
      fetch: config.fetch,
      payWithWallet: config.payWithWallet ?? false,
      maxPaymentUsdc: config.maxPaymentUsdc ?? SAFETOCALL_DEFAULT_MAX_PAYMENT_USDC,
      useFreeTier: config.useFreeTier ?? false,
      timeoutMs: config.timeoutMs ?? SAFETOCALL_DEFAULT_TIMEOUT_MS,
    };
  }

  /**
   * Checks a contract with SafeToCall.
   *
   * @param walletProvider - The wallet provider (used for the chain id, optional payment and free-tier signature)
   * @param args - The contract address, optional chain id and optional look-back window
   * @returns A JSON string with the answer, the 402 payment requirements, or an error description
   */
  @CreateAction({
    name: "check_contract_before_send",
    description: `
Checks an EVM smart contract with the SafeToCall API (read-only; sends no transaction): whether its code changed recently (for example a proxy upgrade), whether a timelock change is queued against it and when it can execute, and who can change it (single key, multisig with threshold, or timelock with delay). Useful before sending a transaction to a contract.
Inputs: address (0x + 40 hex); chainId (optional: 1, 8453, 42161, 10, 137 or 56; defaults to the chain id of the wallet's network); days (optional look-back window, 1-365, default 7).
Output: JSON with verdict (no_flags_found, caution or stop; null when the answer has no usable verdict), reason, block checked, evidence links, not_checked, unknowns and the answer's signature. no_flags_found means no listed check raised a warning signal; it is not an audit and does not cover phishing, malware or logic bugs.
Paid per call over x402 (USDC) or via a daily free tier; if neither is configured, the output holds the HTTP 402 payment requirements instead of a verdict.
`,
    schema: CheckContractBeforeSendSchema,
  })
  async checkContractBeforeSend(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof CheckContractBeforeSendSchema>,
  ): Promise<string> {
    try {
      const chainId = args.chainId ?? this.walletChainId(walletProvider);
      if (chainId === undefined) {
        return JSON.stringify(
          {
            error: true,
            message: "Chain id not available",
            details:
              "No chainId was given and the connected wallet's network has no numeric chain id.",
          },
          null,
          2,
        );
      }

      const url = buildCheckUrl(this.config.apiBaseUrl, chainId, args.address, args.days);
      const headers: Record<string, string> = { accept: "application/json" };

      let freeTierError: string | undefined;
      if (this.config.useFreeTier) {
        try {
          headers[SAFETOCALL_FREE_TIER_HEADER] = await this.freeTierHeader(walletProvider);
        } catch (error) {
          freeTierError = error instanceof Error ? error.message : String(error);
        }
      }

      const fetchImpl = this.buildFetch(walletProvider);
      const response = await fetchImpl(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(this.config.timeoutMs),
      });
      const bodyText = await response.text();

      if (response.status === 402) {
        const required = parsePaymentRequired(
          response.headers.get("payment-required") ?? response.headers.get("x-payment-required"),
          bodyText,
        );
        const { options, left } = summarizePaymentOptions(required);
        return JSON.stringify(
          {
            error: true,
            status: 402,
            message: "Payment required",
            details:
              "SafeToCall answered HTTP 402: this check is paid per call over x402. No verdict was returned." +
              (this.config.payWithWallet || this.config.fetch
                ? " If a payment was signed for this request, check the wallet before trying again."
                : " Nothing was charged."),
            paymentOptions: options,
            ...(left > 0 ? { paymentOptionsOmitted: left } : {}),
            freeTier: cleanText(
              response.headers.get("x-safetocall-free-tier") ?? "",
              SAFETOCALL_MAX_TEXT_LENGTH,
            ),
            freeTierRejected: cleanText(
              response.headers.get("x-safetocall-free-rejected") ?? freeTierError ?? "",
              SAFETOCALL_MAX_TEXT_LENGTH,
            ),
            providerPaymentConfig: {
              payWithWallet: this.config.payWithWallet,
              maxPaymentUsdc: this.config.payWithWallet ? this.config.maxPaymentUsdc : null,
              useFreeTier: this.config.useFreeTier,
              customFetch: this.config.fetch !== undefined,
            },
          },
          null,
          2,
        );
      }

      if (!response.ok) {
        return JSON.stringify(
          {
            error: true,
            status: response.status,
            message: this.statusMessage(response.status),
            details: errorDetails(bodyText),
          },
          null,
          2,
        );
      }

      const answer = parseBody(bodyText);
      if (answer === bodyText) {
        throw new Error("the answer is not valid JSON (no verdict)");
      }
      const formatted = formatAnswer(answer, { chainId, address: args.address, days: args.days });
      const remaining = response.headers.get("x-safetocall-free-remaining");
      if (remaining !== null && /^\d{1,9}$/.test(remaining)) {
        formatted.free_tier_remaining_today = Number(remaining);
      }
      return JSON.stringify(formatted, null, 2);
    } catch (error) {
      const timedOut = error instanceof Error && error.name === "TimeoutError";
      const details = cleanText(
        error instanceof Error ? error.message : String(error),
        SAFETOCALL_MAX_ERROR_LENGTH,
      );
      return JSON.stringify(
        {
          error: true,
          message: timedOut
            ? "SafeToCall request timed out (no verdict)"
            : "SafeToCall request failed",
          details: timedOut
            ? `${details}. A brand-new contract or token can take up to ~25 s to check; keep timeoutMs at 30000 or more.`
            : details,
        },
        null,
        2,
      );
    }
  }

  /**
   * Checks if the action provider supports the given network.
   *
   * @param network - The network to check
   * @returns True for EVM networks
   */
  supportsNetwork = (network: Network) => network.protocolFamily === "evm";

  /**
   * Reads the numeric chain id of the wallet's network.
   *
   * @param walletProvider - The wallet provider
   * @returns The chain id, or undefined when not available
   */
  private walletChainId(walletProvider: EvmWalletProvider): number | undefined {
    const raw = walletProvider.getNetwork().chainId;
    if (raw === undefined || !/^\d+$/.test(String(raw))) {
      return undefined;
    }
    return Number(raw);
  }

  /**
   * Builds the fetch used for a request: the configured fetch (or global fetch) without redirects and
   * with bounded responses, wrapped with x402 payment from the agent wallet when payWithWallet is
   * enabled.
   *
   * @param walletProvider - The wallet provider
   * @returns The fetch implementation
   */
  private buildFetch(walletProvider: EvmWalletProvider): typeof fetch {
    const guardedFetch = createGuardedFetch(
      this.config.fetch ?? ((input, init) => fetch(input, init)),
    );
    if (!this.config.payWithWallet) {
      return guardedFetch;
    }

    const { maxPaymentUsdc } = this.config;
    if (!Number.isFinite(maxPaymentUsdc) || maxPaymentUsdc < 0) {
      throw new Error(
        `Invalid maxPaymentUsdc "${maxPaymentUsdc}": must be a non-negative finite number`,
      );
    }

    const client = new x402Client();
    // Same pattern as the x402 action provider (spend cap, only the wallet's own network). On top of
    // that asset, recipient, network and transfer method are pinned: none of them is taken from the
    // 402 answer.
    client.setSpendControls({ maxAmountPerPayment: maxPaymentUsdc });
    const walletNetworks = getX402Networks(walletProvider.getNetwork());
    const isPayable = (x402Version: number, option: { network: string }) =>
      isPinnedPaymentOption(x402Version, option) && walletNetworks.includes(option.network);
    client.registerPolicy((x402Version, requirements) =>
      requirements.filter(requirement => isPayable(x402Version, requirement)),
    );

    const account = walletProvider.toSigner();
    const signer = {
      ...account,
      readContract: (readArgs: {
        address: `0x${string}`;
        abi: readonly unknown[];
        functionName: string;
        args?: readonly unknown[];
      }) =>
        walletProvider.readContract({
          address: readArgs.address,
          abi: readArgs.abi as never,
          functionName: readArgs.functionName as never,
          args: readArgs.args as never,
        }),
    };
    registerExactEvmScheme(client, { signer });

    // The policy above is what keeps other options from being paid; this hook runs before the client
    // selects or signs anything and gives a clear error.
    const httpClient = new x402HTTPClient(client).onPaymentRequired(async ({ paymentRequired }) => {
      const { x402Version, accepts } = paymentRequired;
      if (!Array.isArray(accepts) || !accepts.some(option => isPayable(x402Version, option))) {
        throw new Error(
          "No payment option matches the pinned payment (USDC on Base to SafeToCall's address, from a wallet on Base); nothing was signed or paid",
        );
      }
    });
    return wrapFetchWithPayment(guardedFetch, httpClient);
  }

  /**
   * Returns the X-SafeToCall-Free header value for today, signing it with the wallet once per UTC day.
   *
   * @param walletProvider - The wallet provider used to sign (EIP-191)
   * @returns The header value `<address>:<YYYY-MM-DD>:<signature>`
   */
  private async freeTierHeader(walletProvider: EvmWalletProvider): Promise<string> {
    const address = getAddress(walletProvider.getAddress());
    const day = utcDay();
    const key = `${address}|${day}`;
    if (this.freeTierCache?.key === key) {
      return this.freeTierCache.header;
    }
    const signature = await walletProvider.signMessage(freeTierMessage(address, day));
    const header = `${address}:${day}:${signature}`;
    this.freeTierCache = { key, header };
    return header;
  }

  /**
   * Describes a non-2xx status from the API.
   *
   * @param status - HTTP status
   * @returns A short description
   */
  private statusMessage(status: number): string {
    switch (status) {
      case 400:
        return "Bad request: invalid address or unsupported chain (not charged)";
      case 422:
        return "Invalid parameter (not charged)";
      case 429:
        return "Rate limited";
      case 503:
        return "Chain data unavailable (not charged)";
      default:
        return `SafeToCall API error (HTTP ${status})`;
    }
  }
}

/**
 * Creates a new SafeToCallActionProvider.
 *
 * @param config - Optional configuration
 * @returns A new SafeToCallActionProvider instance
 */
export const safeToCallActionProvider = (config?: SafeToCallActionProviderConfig) =>
  new SafeToCallActionProvider(config);
