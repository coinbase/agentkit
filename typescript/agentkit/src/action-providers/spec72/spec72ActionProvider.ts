import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { SPEC72_BASE_URL, SPEC72_DEFAULT_TIMEOUT_MS, SPEC72_ENDPOINTS } from "./constants";
import {
  AddressRiskSchema,
  PayGuardSchema,
  PromptFirewallSchema,
  TokenRiskSchema,
  TxCheckSchema,
} from "./schemas";
import { Spec72ActionProviderConfig } from "./types";
import {
  formatSpec72Error,
  normalizeSpec72BaseUrl,
  postSpec72Endpoint,
  sanitizeSpec72Error,
} from "./utils";

/**
 * Spec72ActionProvider gives AI agents deterministic pre-flight security checks
 * before paying an x402 endpoint, signing an EVM transaction, interacting with
 * an unknown address/token, or acting on untrusted text.
 *
 * All checks are advisory only.
 */
export class Spec72ActionProvider extends ActionProvider {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly allowUnsafeCustomHostKey: boolean;

  /**
   * Constructor for the Spec72ActionProvider class.
   *
   * @param config - Optional configuration (apiKey, baseUrl, timeoutMs, allowUnsafeCustomHostKey).
   * @throws If config.baseUrl is set and is not an https:// URL on the host spec72.dev.
   */
  constructor(config: Spec72ActionProviderConfig = {}) {
    super("spec72", []);

    try {
      const envKey = process.env.SPEC72_API_KEY?.trim();
      this.apiKey = config.apiKey?.trim() || envKey || undefined;
      this.baseUrl = normalizeSpec72BaseUrl(config.baseUrl || SPEC72_BASE_URL);
      this.timeoutMs =
        typeof config.timeoutMs === "number" &&
        Number.isFinite(config.timeoutMs) &&
        config.timeoutMs > 0
          ? config.timeoutMs
          : SPEC72_DEFAULT_TIMEOUT_MS;
      this.allowUnsafeCustomHostKey =
        config.allowUnsafeCustomHostKey ?? process.env.SPEC72_ALLOW_UNSAFE_KEY_HOST === "1";
    } catch (error: unknown) {
      let apiKey = this.apiKey;
      if (!apiKey) {
        try {
          apiKey = config.apiKey?.trim() || process.env.SPEC72_API_KEY?.trim() || undefined;
        } catch {
          apiKey = undefined;
        }
      }
      throw new Error(sanitizeSpec72Error(error, apiKey));
    }
  }

  /**
   * Pre-payment policy and x402 endpoint safety check.
   *
   * @param args - Payment or endpoint check parameters.
   * @returns A JSON string with the Spec72 Pay Guard decision or x402 payment terms.
   */
  @CreateAction({
    name: "pay_guard",
    description: `Pre-payment policy and x402 endpoint check via Spec72 Pay Guard.
Call this before sending an agent payment or paying an unfamiliar x402 endpoint.
Supports payment mode (payee + amount + network + optional inline policy) or endpoint mode (https:// endpoint_url probed once unpaid).
Returns an allow / block / needs-confirmation decision and reasons.
Important notes:
- Advisory only; does not execute or guarantee payments.
- Priced at $0.005 USDC via x402 v2 (Base, Polygon, Solana) or prepaid SPEC72_API_KEY.
- If called without payment/key, returns structured HTTP 402 x402 v2 payment terms.`,
    schema: PayGuardSchema,
  })
  async payGuard(args: z.infer<typeof PayGuardSchema>): Promise<string> {
    return this.runAction(SPEC72_ENDPOINTS.payGuard, args);
  }

  /**
   * Pre-sign EVM transaction, EIP-712 typed-data, ERC-4337 UserOp, or EIP-7702 check.
   *
   * @param args - Transaction or signature payload to inspect.
   * @returns A JSON string with score, verdict, findings, and recommended_action.
   */
  @CreateAction({
    name: "tx_check",
    description: `Pre-sign EVM transaction, EIP-712 typed-data, ERC-4337 UserOperation, or EIP-7702 authorization check via Spec72.
Call this before signing an EVM transaction or typed-data request.
Decodes approvals, Permit/Permit2, transferFrom, multicall, flags unlimited approvals and drainer patterns, and simulates execution.
Important notes:
- Advisory only; does not guarantee absence of risk.
- Priced at $0.02 USDC via x402 v2 (Base, Polygon, Solana) or prepaid SPEC72_API_KEY.`,
    schema: TxCheckSchema,
  })
  async txCheck(args: z.infer<typeof TxCheckSchema>): Promise<string> {
    return this.runAction(SPEC72_ENDPOINTS.txCheck, args);
  }

  /**
   * Screen an EVM address for sanctions, drainer, or phishing signals.
   *
   * @param args - Address screening parameters.
   * @returns A JSON string with risk score, verdict, findings, and recommended_action.
   */
  @CreateAction({
    name: "address_risk",
    description: `Screen an EVM address (0x...) via Spec72 before sending funds or granting approvals.
Checks OFAC sanctions, drainer/phishing signals, and contract/EOA risk indicators.
Important notes:
- Advisory only.
- Priced at $0.05 USDC via x402 v2 (Base, Polygon, Solana) or prepaid SPEC72_API_KEY.`,
    schema: AddressRiskSchema,
  })
  async addressRisk(args: z.infer<typeof AddressRiskSchema>): Promise<string> {
    return this.runAction(SPEC72_ENDPOINTS.addressRisk, args);
  }

  /**
   * Pre-swap ERC-20 honeypot, tax, and liquidity simulation check.
   *
   * @param args - Token address and optional chain/amount parameters.
   * @returns A JSON string with token risk score, verdict, findings, and recommended_action.
   */
  @CreateAction({
    name: "token_risk",
    description: `Pre-swap ERC-20 token risk simulation via Spec72 (Base or Ethereum).
Call this before swapping into or accepting an unfamiliar ERC-20 token.
Simulates buy, transfer, and sell behavior to detect honeypots and excessive taxes.
Important notes:
- Advisory only.
- Pay-per-call via x402, no signup. Priced at $0.008 USDC via x402 v2 (Base, Polygon, Solana) or prepaid SPEC72_API_KEY.`,
    schema: TokenRiskSchema,
  })
  async tokenRisk(args: z.infer<typeof TokenRiskSchema>): Promise<string> {
    return this.runAction(SPEC72_ENDPOINTS.tokenRisk, args);
  }

  /**
   * Deterministic prompt-injection scan on untrusted text, URLs, or tool definitions.
   *
   * @param args - Untrusted text, URL, or tool definitions to scan.
   * @returns A JSON string with verdict (pass/warn/fail), findings, and recommended_action.
   */
  @CreateAction({
    name: "prompt_firewall",
    description: `Deterministic prompt-injection scan via Spec72 Prompt Firewall.
Call this before an AI agent acts on untrusted user prompts, tool outputs, web pages, or MCP tool definitions.
Important notes:
- Advisory only.
- Pay-per-call via x402, no signup. Priced at $0.005 USDC via x402 v2 (Base, Polygon, Solana) or prepaid SPEC72_API_KEY.`,
    schema: PromptFirewallSchema,
  })
  async promptFirewall(args: z.infer<typeof PromptFirewallSchema>): Promise<string> {
    return this.runAction(SPEC72_ENDPOINTS.promptFirewall, args);
  }

  /**
   * Checks if the Spec72 action provider supports the given network.
   * True for all networks; note that tx_check, address_risk, and token_risk
   * inspect EVM payloads/addresses while pay_guard and prompt_firewall are network-agnostic.
   *
   * @param _network - The network to check.
   * @returns True for all networks.
   */
  supportsNetwork = (_network: Network): boolean => true;

  /**
   * Forwards an action's arguments to Spec72 and returns only sanitized output.
   *
   * @param endpoint - The scanner endpoint path.
   * @param args - The action arguments.
   * @returns The sanitized response or error message.
   */
  private async runAction(endpoint: string, args: unknown): Promise<string> {
    try {
      const { paymentSignature, ...payload } = args as { paymentSignature?: string };
      return await postSpec72Endpoint({
        baseUrl: this.baseUrl,
        endpoint,
        payload: payload as Record<string, unknown>,
        apiKey: this.apiKey,
        paymentSignature,
        timeoutMs: this.timeoutMs,
        allowUnsafeCustomHostKey: this.allowUnsafeCustomHostKey,
      });
    } catch (error: unknown) {
      return formatSpec72Error(endpoint, error, this.apiKey);
    }
  }
}

/**
 * Factory function for Spec72ActionProvider.
 *
 * @param config - Optional configuration options.
 * @returns A new Spec72ActionProvider instance.
 */
export const spec72ActionProvider = (config?: Spec72ActionProviderConfig) =>
  new Spec72ActionProvider(config);
