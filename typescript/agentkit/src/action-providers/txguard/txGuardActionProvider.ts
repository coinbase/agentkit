import { z } from "zod";
import { Action, ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { sanitizeOnchainMetadata } from "../../utils";
import { filterTxGuardResponse, readTxGuardResponse } from "./response";
import { EvmWalletProvider, WalletProvider } from "../../wallet-providers";
import {
  CheckAddressSchema,
  CheckTokenSchema,
  CheckTypedDataSchema,
  PreflightTxSchema,
  SafeSendTransactionSchema,
  TxGuardChain,
  TXGUARD_CHAINS,
  WalletGuardSchema,
} from "./schemas";

const DEFAULT_BASE_URL = "https://txguard.app";
const SOLANA_MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";

const EVM_CHAINS: Record<string, TxGuardChain> = {
  "1": "ethereum",
  "10": "optimism",
  "56": "bsc",
  "100": "gnosis",
  "130": "unichain",
  "137": "polygon",
  "324": "zksync",
  "8453": "base",
  "42161": "arbitrum",
  "43114": "avalanche",
  "59144": "linea",
  "534352": "scroll",
};

/** Configuration for the TxGuard action provider. */
export interface TxGuardActionProviderConfig {
  /** API base URL. Defaults to https://txguard.app. Must use HTTPS, except for localhost. */
  baseUrl?: string;
  /** Fetch implementation, primarily for testing or custom transports. */
  fetchImpl?: typeof fetch;
  /** An x402 payment-enabled fetch used when enablePaidReports is true. */
  paidFetch?: typeof fetch;
  /** TxGuard credit pass key. Sent only when enablePaidReports is true. */
  apiKey?: string;
  /** Explicit developer opt-in to paid reports. Defaults to false; the agent cannot enable it. */
  enablePaidReports?: boolean;
  /** Expose the safe_send_transaction action, which can broadcast EVM transactions. Defaults to false. */
  enableSafeSend?: boolean;
  /** Allow safe_send_transaction to broadcast WARN verdicts. BLOCK and unknown verdicts never send. */
  allowWarnings?: boolean;
  /** Policy preset used by wallet_guard. Set by the developer, not by the agent. */
  policyPreset?: "default" | "strict" | "defi" | "nft";
  /** Custom policy used by wallet_guard. */
  policy?: Record<string, unknown>;
  /** Request timeout in milliseconds. Defaults to 15000. */
  timeoutMs?: number;
}

/** Result returned by TxGuard. */
export interface TxGuardResult {
  [key: string]: unknown;
  verdict: "ALLOW" | "WARN" | "BLOCK";
  tier: "free" | "paid";
}

/**
 * Resolve an AgentKit network to a supported TxGuard chain.
 *
 * @param network - The wallet network.
 * @returns The TxGuard chain, or undefined when the network is unsupported.
 */
export function resolveTxGuardChain(network: Network): TxGuardChain | undefined {
  if (network.protocolFamily === "svm") {
    if (network.chainId !== undefined) {
      return network.chainId === SOLANA_MAINNET_GENESIS ? "solana" : undefined;
    }
    return network.networkId === "solana-mainnet" ? "solana" : undefined;
  }
  if (network.protocolFamily !== "evm") return undefined;
  if (network.chainId !== undefined) {
    const id = String(network.chainId);
    return Object.prototype.hasOwnProperty.call(EVM_CHAINS, id) ? EVM_CHAINS[id] : undefined;
  }
  const name = (network.networkId ?? "").replace(/-mainnet$/, "");
  return TXGUARD_CHAINS.find(c => c !== "solana" && c === name);
}

/**
 * Validate an address for the target chain.
 *
 * @param address - Address to validate.
 * @param chain - Target chain.
 * @returns The validated address.
 */
function validateAddress(address: string, chain: TxGuardChain): string {
  const valid =
    chain === "solana"
      ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)
      : /^0x[0-9a-fA-F]{40}$/.test(address);
  if (!valid) throw new Error(`Invalid address for ${chain}`);
  return address;
}

/**
 * Validate a configured API URL.
 *
 * @param input - The configured URL.
 * @returns The URL without trailing slashes.
 */
function normalizeBaseUrl(input: string): string {
  const url = new URL(input);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw new Error("TxGuard baseUrl must use HTTPS (HTTP is allowed only for localhost)");
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new Error("TxGuard baseUrl must not contain credentials, a query or a fragment");
  }
  return url.toString().replace(/\/+$/, "");
}

/** Result guidance shared by all TxGuard actions. */
const VERDICTS = `
The result contains ALLOW, WARN or BLOCK. Do not proceed on BLOCK.
On WARN, stop and ask the user to review the risks. If the check fails, do not treat the operation as safe.`;

/**
 * Pre-sign transaction, token, address and typed-data screening with TxGuard.
 */
export class TxGuardActionProvider extends ActionProvider {
  private readonly config: TxGuardActionProviderConfig;
  private readonly baseUrl: string;
  private readonly timeoutMs: number;

  /**
   * Create a TxGuard action provider.
   *
   * @param config - Provider configuration.
   */
  constructor(config: TxGuardActionProviderConfig = {}) {
    super("txguard", []);
    this.config = { ...config };
    this.baseUrl = normalizeBaseUrl(config.baseUrl ?? DEFAULT_BASE_URL);
    this.timeoutMs = config.timeoutMs ?? 15000;
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs <= 0 || this.timeoutMs > 120000) {
      throw new Error("TxGuard timeoutMs must be an integer between 1 and 120000");
    }
    if (config.enablePaidReports && !config.paidFetch && !config.apiKey) {
      throw new Error("TxGuard enablePaidReports requires paidFetch or apiKey");
    }
  }

  /**
   * Simulate an unsigned transaction before signing.
   *
   * @param walletProvider - The wallet provider.
   * @param args - Transaction to simulate.
   * @returns A JSON string with the verdict or an error.
   */
  @CreateAction({
    name: "preflight_tx",
    description: `Simulate an unsigned transaction on live chain state with TxGuard before sending it.
For EVM, provide to and, when applicable, the exact data and value of the intended transaction.
For Solana, provide the base64-encoded serialized transaction.
The chain and sender default to the agent's wallet. This action does not sign or send anything.${VERDICTS}`,
    schema: PreflightTxSchema,
  })
  async preflightTx(
    walletProvider: WalletProvider,
    args: z.infer<typeof PreflightTxSchema>,
  ): Promise<string> {
    return this.respond(() => this.simulate(walletProvider, args));
  }

  /**
   * Screen a token for honeypots and other risks.
   *
   * @param walletProvider - The wallet provider.
   * @param args - Token to screen.
   * @returns A JSON string with the verdict or an error.
   */
  @CreateAction({
    name: "check_token",
    description: `Screen an ERC-20 or Solana token with TxGuard before buying, selling or swapping.
Checks for honeypots, buy and sell taxes, and administrative controls. Defaults to the agent's wallet network.${VERDICTS}`,
    schema: CheckTokenSchema,
  })
  async checkToken(
    walletProvider: WalletProvider,
    args: z.infer<typeof CheckTokenSchema>,
  ): Promise<string> {
    return this.respond(async () => {
      const p = CheckTokenSchema.parse(args);
      const chain = this.chain(walletProvider, p.chain);
      return this.request("/v1/token-check", "/v1/token-verdict", {
        chain,
        token: validateAddress(p.token, chain),
        ...(p.amountNative !== undefined ? { amountNative: p.amountNative } : {}),
      });
    });
  }

  /**
   * Screen an EIP-712 typed-data payload before signing.
   *
   * @param walletProvider - The wallet provider.
   * @param args - Typed data to screen.
   * @returns A JSON string with the verdict or an error.
   */
  @CreateAction({
    name: "check_typed_data",
    description: `Screen EIP-712 typed data with TxGuard before signing, including Permit, Permit2, Seaport and Safe transactions.
Pass the exact payload as a JSON string. This action does not sign the payload.${VERDICTS}`,
    schema: CheckTypedDataSchema,
  })
  async checkTypedData(
    walletProvider: WalletProvider,
    args: z.infer<typeof CheckTypedDataSchema>,
  ): Promise<string> {
    return this.respond(async () => {
      const p = CheckTypedDataSchema.parse(args);
      const chain = this.chain(walletProvider, p.chain);
      this.requireEvm(chain);
      const typedData: unknown = JSON.parse(p.typedData);
      if (!typedData || typeof typedData !== "object" || Array.isArray(typedData)) {
        throw new Error("typedData must be a JSON object");
      }
      return this.request("/v1/typed-data-check", "/v1/typed-data-report", {
        chain,
        typedData,
        signer: this.sender(walletProvider, chain, p.signer),
        ...(p.expectedSpender
          ? { expectedSpender: validateAddress(p.expectedSpender, chain) }
          : {}),
      });
    });
  }

  /**
   * Screen a wallet or contract address.
   *
   * @param walletProvider - The wallet provider.
   * @param args - Address to screen.
   * @returns A JSON string with the verdict or an error.
   */
  @CreateAction({
    name: "check_address",
    description: `Screen a recipient, spender or contract address with TxGuard before transferring funds or granting an approval.
Defaults to the agent's wallet network.${VERDICTS}`,
    schema: CheckAddressSchema,
  })
  async checkAddress(
    walletProvider: WalletProvider,
    args: z.infer<typeof CheckAddressSchema>,
  ): Promise<string> {
    return this.respond(async () => {
      const p = CheckAddressSchema.parse(args);
      const chain = this.chain(walletProvider, p.chain);
      return this.request("/v1/address-check", "/v1/address-report", {
        chain,
        address: validateAddress(p.address, chain),
      });
    });
  }

  /**
   * Check an EVM transaction against a developer-configured policy.
   *
   * @param walletProvider - The wallet provider.
   * @param args - Transaction and optional token.
   * @returns A JSON string with the verdict or an error.
   */
  @CreateAction({
    name: "wallet_guard",
    description: `Check an EVM transaction and an optional token against the safety policy configured by the developer.
Use this when the developer has configured a TxGuard policy. This action does not send the transaction.${VERDICTS}`,
    schema: WalletGuardSchema,
  })
  async walletGuard(
    walletProvider: WalletProvider,
    args: z.infer<typeof WalletGuardSchema>,
  ): Promise<string> {
    return this.respond(async () => {
      const p = WalletGuardSchema.parse(args);
      const chain = this.chain(walletProvider, p.chain);
      this.requireEvm(chain);
      return this.request("/v1/guard", "/v1/guard-report", {
        chain,
        tx: {
          from: this.sender(walletProvider, chain),
          to: validateAddress(p.to, chain),
          data: p.data ?? "0x",
          value: p.value ?? "0",
        },
        ...(p.token ? { token: validateAddress(p.token, chain) } : {}),
        ...(this.config.policyPreset ? { preset: this.config.policyPreset } : {}),
        ...(this.config.policy !== undefined ? { policy: this.config.policy } : {}),
      });
    });
  }

  /**
   * Simulate an EVM transaction and send it only if the verdict permits it.
   *
   * @param walletProvider - The EVM wallet provider.
   * @param args - Transaction to send.
   * @returns A JSON string describing whether the transaction was sent.
   */
  @CreateAction({
    name: "safe_send_transaction",
    description: `Simulate an EVM transaction with TxGuard and broadcast it from the agent's wallet on its current network only if permitted.
By default, only ALLOW permits broadcasting. This action sends real funds; use preflight_tx for simulation only.`,
    schema: SafeSendTransactionSchema,
  })
  async safeSendTransaction(
    walletProvider: WalletProvider,
    args: z.infer<typeof SafeSendTransactionSchema>,
  ): Promise<string> {
    let preflight: TxGuardResult;
    let tx: { to: `0x${string}`; data: `0x${string}`; value: bigint };
    try {
      if (!this.config.enableSafeSend) throw new Error("TxGuard safe sending is disabled");
      if (!(walletProvider instanceof EvmWalletProvider)) {
        throw new Error("safe_send_transaction requires an EVM wallet provider");
      }
      const p = SafeSendTransactionSchema.parse(args);
      const chain = this.chain(walletProvider);
      this.requireEvm(chain);
      const to = validateAddress(p.to, chain) as `0x${string}`;
      const from = walletProvider.getAddress();
      tx = {
        to,
        data: (p.data ?? "0x") as `0x${string}`,
        value: BigInt(p.value ?? "0"),
      };
      if (tx.value >= 2n ** 256n) throw new Error("Transaction value exceeds uint256");
      preflight = await this.simulate(walletProvider, {
        chain,
        from,
        to: tx.to,
        data: tx.data,
        value: tx.value.toString(),
      });
      if (this.chain(walletProvider) !== chain || walletProvider.getAddress() !== from) {
        throw new Error("Wallet network or address changed during simulation");
      }
    } catch (error) {
      return this.error(error, { sent: false, blocked: true });
    }
    if (
      preflight.verdict === "BLOCK" ||
      (preflight.verdict === "WARN" && !this.config.allowWarnings)
    ) {
      return JSON.stringify({ sent: false, blocked: true, preflight });
    }
    try {
      const txHash = await walletProvider.sendTransaction(tx);
      return JSON.stringify({ sent: true, blocked: false, txHash, preflight });
    } catch (error) {
      return this.error(error, {
        sent: null,
        blocked: false,
        preflight,
        note: "Broadcast failed or its outcome is unknown. Check the wallet history before retrying.",
      });
    }
  }

  /**
   * Check whether TxGuard supports the wallet network.
   *
   * @param network - The network.
   * @returns True for supported mainnets.
   */
  supportsNetwork(network: Network): boolean {
    return resolveTxGuardChain(network) !== undefined;
  }

  /**
   * Return the actions available to this wallet. Broadcasting is disabled unless explicitly enabled.
   *
   * @param walletProvider - The wallet provider.
   * @returns The available actions.
   */
  getActions(walletProvider: WalletProvider): Action[] {
    return super
      .getActions(walletProvider)
      .filter(
        action =>
          action.name !== "TxGuardActionProvider_safe_send_transaction" ||
          (this.config.enableSafeSend === true && walletProvider instanceof EvmWalletProvider),
      );
  }

  /**
   * Build and submit a simulation request.
   *
   * @param walletProvider - The wallet provider.
   * @param args - Transaction input.
   * @returns The TxGuard result.
   */
  private async simulate(
    walletProvider: WalletProvider,
    args: z.infer<typeof PreflightTxSchema>,
  ): Promise<TxGuardResult> {
    const p = PreflightTxSchema.parse(args);
    const chain = this.chain(walletProvider, p.chain);
    if (chain === "solana") {
      if (!p.transaction) throw new Error("A base64 serialized transaction is required for Solana");
      if (
        p.to !== undefined ||
        p.from !== undefined ||
        p.data !== undefined ||
        p.value !== undefined
      ) {
        throw new Error("For Solana, provide only the serialized transaction");
      }
      return this.request("/v1/verdict", "/v1/preflight", { chain, transaction: p.transaction });
    }
    if (!p.to) throw new Error("to is required for EVM transactions");
    if (p.transaction !== undefined) {
      throw new Error("transaction is only supported for Solana");
    }
    return this.request("/v1/verdict", "/v1/preflight", {
      chain,
      from: this.sender(walletProvider, chain, p.from),
      to: validateAddress(p.to, chain),
      data: p.data ?? "0x",
      value: p.value ?? "0",
    });
  }

  /**
   * Determine the target chain without silently falling back to another network.
   *
   * @param walletProvider - The wallet provider.
   * @param explicit - Chain explicitly requested by the caller.
   * @returns The target chain.
   */
  private chain(walletProvider: WalletProvider, explicit?: TxGuardChain): TxGuardChain {
    const chain = explicit ?? resolveTxGuardChain(walletProvider.getNetwork());
    if (!chain) throw new Error("TxGuard does not support the wallet network");
    return chain;
  }

  /**
   * Infer the sender only when the wallet address belongs to the same protocol family.
   *
   * @param walletProvider - The wallet provider.
   * @param chain - Target EVM chain.
   * @param explicit - Explicit sender.
   * @returns The sender address.
   */
  private sender(walletProvider: WalletProvider, chain: TxGuardChain, explicit?: string): string {
    if (explicit !== undefined) return validateAddress(explicit, chain);
    if (walletProvider.getNetwork().protocolFamily !== "evm") {
      throw new Error("Specify an EVM sender when the wallet is not an EVM wallet");
    }
    return validateAddress(walletProvider.getAddress(), chain);
  }

  /**
   * Reject chains that are not EVM.
   *
   * @param chain - Target chain.
   */
  private requireEvm(chain: TxGuardChain): void {
    if (chain === "solana") throw new Error("This action supports EVM chains only");
  }

  /**
   * Call the TxGuard API and validate the response.
   *
   * @param freePath - Free endpoint.
   * @param paidPath - Paid endpoint.
   * @param body - Request body.
   * @returns The validated result.
   */
  private async request(
    freePath: string,
    paidPath: string,
    body: Record<string, unknown>,
  ): Promise<TxGuardResult> {
    const paid = this.config.enablePaidReports === true;
    const transport =
      (paid ? this.config.paidFetch : undefined) ?? this.config.fetchImpl ?? globalThis.fetch;
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (paid && this.config.apiKey) headers["X-TxGuard-Key"] = this.config.apiKey;

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new Error(`TxGuard request timed out after ${this.timeoutMs} ms`));
      }, this.timeoutMs);
    });
    try {
      return await Promise.race([
        timeout,
        (async () => {
          const response = await transport(this.baseUrl + (paid ? paidPath : freePath), {
            method: "POST",
            headers,
            body: JSON.stringify(body),
            redirect: "error",
            signal: controller.signal,
          });
          if (!response.ok) throw new Error(`TxGuard HTTP ${response.status}`);
          const result: unknown = await readTxGuardResponse(response, controller);
          if (!result || typeof result !== "object" || Array.isArray(result)) {
            throw new Error("TxGuard returned an invalid response");
          }
          const record = result as Record<string, unknown>;
          const verdict = record.verdict;
          if (verdict !== "ALLOW" && verdict !== "WARN" && verdict !== "BLOCK") {
            throw new Error("TxGuard returned an unknown or missing verdict");
          }
          // Return only allowlisted, sanitized safety findings.
          const details = filterTxGuardResponse(record);
          const checked: TxGuardResult = {
            ...details,
            verdict,
            tier: paid ? "paid" : "free",
          };
          return checked;
        })(),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  /**
   * Serialize a check result or error for the agent.
   *
   * @param check - The check to run.
   * @returns A JSON string.
   */
  private async respond(check: () => Promise<TxGuardResult>): Promise<string> {
    try {
      return JSON.stringify(await check());
    } catch (error) {
      return this.error(error);
    }
  }

  /**
   * Serialize a fail-closed error without exposing credentials.
   *
   * @param error - The error.
   * @param extra - Additional response fields.
   * @returns A JSON string.
   */
  private error(error: unknown, extra: Record<string, unknown> = {}): string {
    let message = error instanceof Error ? error.message : String(error);
    if (this.config.apiKey) message = message.split(this.config.apiKey).join("[redacted]");
    message = sanitizeOnchainMetadata(message.replace(/[\r\n\t]+/g, " "), 200);
    return JSON.stringify({
      ...extra,
      error: message,
      message: "TxGuard check or action failed. Do not treat this as a safe result.",
    });
  }
}

/**
 * Create a TxGuard action provider.
 *
 * @param config - Optional provider configuration.
 * @returns A new TxGuard action provider.
 */
export const txGuardActionProvider = (config: TxGuardActionProviderConfig = {}) =>
  new TxGuardActionProvider(config);
