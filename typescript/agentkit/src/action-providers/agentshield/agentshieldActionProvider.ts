import { z } from "zod";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { EvmWalletProvider } from "../../wallet-providers";
import { Network } from "../../network";
import {
  AgentshieldConfig,
  InvoiceCheckSchema,
  PayeeCheckSchema,
  TransferCheckSchema,
} from "./schemas";

export const AGENTSHIELD_BASE_URL = "https://agentshield.live";
const SUPPORTED_NETWORKS = ["base-mainnet"];
const DEFAULT_MAX_PAYMENT_USDC = 0.05;
const DEFAULT_AGENT_REF = "agentkit";

/**
 * Removes null, undefined and empty string values so that only provided fields are sent.
 *
 * @param args - The action arguments
 * @returns A request body containing only the provided fields
 */
function toBody(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).filter(
      ([, value]) => value !== null && value !== undefined && value !== "",
    ),
  );
}

/**
 * AgentshieldActionProvider provides pre-payment checks from agentshield.live.
 *
 * Each check is a single HTTP request paid per call with USDC on Base via the x402
 * protocol, using the agent's EVM wallet. Unknown or incomplete input is answered with
 * an unpaid 404, so no payment is signed for it.
 */
export class AgentshieldActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly maxPaymentUsdc: number;
  private readonly agentRef: string;

  /**
   * Creates a new AgentshieldActionProvider instance.
   *
   * @param config - Optional configuration for the payment cap and the x-agent-ref header
   */
  constructor(config: AgentshieldConfig = {}) {
    super("agentshield", []);
    this.maxPaymentUsdc =
      config.maxPaymentUsdc ??
      parseFloat(process.env.AGENTSHIELD_MAX_PAYMENT_USDC ?? String(DEFAULT_MAX_PAYMENT_USDC));
    this.agentRef = config.agentRef ?? DEFAULT_AGENT_REF;
  }

  /**
   * Checks a company payee before it is paid.
   *
   * @param walletProvider - The wallet provider used to pay for the check
   * @param args - Payee identifiers
   * @returns JSON string with the check result
   */
  @CreateAction({
    name: "payee_check",
    description: `Check a company payee before an invoice or transfer to it is paid. Costs 0.05 USDC on Base, paid via x402 from the wallet.
Looks the company up in the official company register (country + number), EU VIES (vatid) and/or GLEIF (lei), compares the official legal name with the given name, and checks the IBAN format.

Inputs (send at least one of country+number, vatid or lei):
- country, number: register country (e.g. GB, FR, NO) and company number
- vatid: EU VAT id with prefix
- lei: 20-character LEI
- name: company name as written on the invoice
- iban: beneficiary IBAN

Returns decision (proceed or review), failed checks, legal_name and name_match.
This is not a sanctions screen and does not prove who holds the bank account. Unknown input is answered with an unpaid not_found result.`,
    schema: PayeeCheckSchema,
  })
  async payeeCheck(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof PayeeCheckSchema>,
  ): Promise<string> {
    const hasNumber = Boolean(args.country && args.number);
    if (!hasNumber && !args.vatid && !args.lei) {
      return JSON.stringify({
        success: false,
        error: "Provide country and number, vatid, or lei.",
      });
    }
    return this.callRoute(walletProvider, "/payee", toBody(args));
  }

  /**
   * Checks bank transfer fields before money moves.
   *
   * @param walletProvider - The wallet provider used to pay for the check
   * @param args - Transfer fields
   * @returns JSON string with the check result
   */
  @CreateAction({
    name: "transfer_check",
    description: `Check bank transfer fields before money moves. Costs 0.02 USDC on Base, paid via x402 from the wallet.
Validates the IBAN checksum and national format, the BIC, the amount and whether the currency can be sent to that country.

Inputs:
- iban: beneficiary IBAN (required)
- bic, amount, currency, reference, name: optional

Returns ok and the list of failed fields. Does not confirm the account holder.`,
    schema: TransferCheckSchema,
  })
  async transferCheck(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof TransferCheckSchema>,
  ): Promise<string> {
    return this.callRoute(walletProvider, "/transfer", toBody(args));
  }

  /**
   * Checks invoice amounts before an invoice is paid or sent.
   *
   * @param walletProvider - The wallet provider used to pay for the check
   * @param args - Invoice amounts
   * @returns JSON string with the check result
   */
  @CreateAction({
    name: "invoice_check",
    description: `Check invoice amounts before an invoice is paid or sent. Costs 0.03 USDC on Base, paid via x402 from the wallet.
Validates that net, VAT and gross agree and that the VAT rate matches the country standard rate.

Inputs:
- net, gross: decimal strings (required)
- vat, rate, country: optional

Returns ok and the list of failed fields.`,
    schema: InvoiceCheckSchema,
  })
  async invoiceCheck(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof InvoiceCheckSchema>,
  ): Promise<string> {
    return this.callRoute(walletProvider, "/invoice", toBody(args));
  }

  /**
   * Checks if the action provider supports the given network.
   * The checks are paid with USDC on Base mainnet.
   *
   * @param network - The network to check
   * @returns True if the network is supported
   */
  supportsNetwork = (network: Network) =>
    network.protocolFamily === "evm" && SUPPORTED_NETWORKS.includes(network.networkId ?? "");

  /**
   * Sends a POST request to an agentshield.live route and pays the x402 challenge.
   *
   * @param walletProvider - The wallet provider used to pay
   * @param path - The route path
   * @param body - The JSON request body
   * @returns JSON string with the result
   */
  private async callRoute(
    walletProvider: EvmWalletProvider,
    path: string,
    body: Record<string, unknown>,
  ): Promise<string> {
    try {
      const fetchWithPayment = wrapFetchWithPayment(
        (input, init) => fetch(input, { ...init, redirect: "manual" }),
        this.createX402Client(walletProvider),
      );
      const response = await fetchWithPayment(`${AGENTSHIELD_BASE_URL}${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-agent-ref": this.agentRef,
        },
        body: JSON.stringify(body),
      });

      const text = await response.text();
      let data: unknown = text;
      try {
        data = JSON.parse(text);
      } catch {
        // keep the raw text
      }

      if (response.status === 404) {
        return JSON.stringify({
          success: false,
          charged: false,
          retryable: response.headers.get("x-agentshield-retryable") !== "false",
          error: "not_found",
          data,
        });
      }
      if (!response.ok) {
        return JSON.stringify({
          success: false,
          status: response.status,
          error: `agentshield.live returned HTTP ${response.status}`,
          data,
        });
      }
      return JSON.stringify({ success: true, route: path, data });
    } catch (error) {
      return JSON.stringify({
        success: false,
        error: `Error calling agentshield.live${path}: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }

  /**
   * Creates an x402 client that pays with the wallet, capped at maxPaymentUsdc per call.
   *
   * @param walletProvider - The wallet provider used to sign the payment
   * @returns The configured x402 client
   */
  private createX402Client(walletProvider: EvmWalletProvider): x402Client {
    if (!Number.isFinite(this.maxPaymentUsdc) || this.maxPaymentUsdc < 0) {
      throw new Error(
        `Invalid maxPaymentUsdc "${this.maxPaymentUsdc}": must be a non-negative finite number`,
      );
    }
    const client = new x402Client();
    client.setSpendControls({ maxAmountPerPayment: this.maxPaymentUsdc });
    client.registerPolicy((_x402Version, requirements) =>
      requirements.filter(requirement => requirement.network === "eip155:8453"),
    );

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
    return client;
  }
}

/**
 * Factory function to create a new AgentshieldActionProvider instance.
 *
 * @param config - Optional configuration
 * @returns A new AgentshieldActionProvider
 */
export const agentshieldActionProvider = (config?: AgentshieldConfig) =>
  new AgentshieldActionProvider(config);
