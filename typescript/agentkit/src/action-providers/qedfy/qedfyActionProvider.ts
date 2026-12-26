import { z } from "zod";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import {
  QEDFY_API_URL,
  QEDFY_MAX_PRICE_ATOMS,
  QEDFY_NETWORK,
  QEDFY_PAY_TO,
  QEDFY_USDC,
} from "./constants";
import {
  QedfyConfig,
  QedfyMaxSafePayoutSchema,
  QedfyPreflightCheckSchema,
  QedfyStatusSchema,
} from "./schemas";
import { canonicalJson, verifyQedfyReceipt, verifyQedfyStats } from "./receipt";

/**
 * Converts a decimal USDC string to integer atoms (6 decimals) without floating point.
 *
 * @param value - Decimal USDC string, e.g. "90000" or "0.25"
 * @returns Amount in USDC atoms
 */
export function usdcToAtoms(value: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(value.trim());
  if (!m) throw new Error(`invalid USDC amount "${value}"`);
  const atoms = BigInt(m[1]) * 1_000_000n + BigInt((m[2] ?? "").padEnd(6, "0"));
  if (atoms > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error("amount too large");
  return atoms;
}

/**
 * Formats USDC atoms as a decimal string.
 *
 * @param atoms - Amount in USDC atoms
 * @returns Decimal USDC string
 */
export function atomsToUsdc(atoms: bigint): string {
  const s = atoms.toString().padStart(7, "0");
  return `${s.slice(0, -6)}.${s.slice(-6)}`.replace(/\.?0+$/, "") || "0";
}

/**
 * Builds the canonical request body for a payout check (positive scenario value = outflow).
 *
 * @param reserve - Treasury balance in atoms
 * @param floor - Floor in atoms
 * @param payout - Payout in atoms
 * @returns Canonical JSON request body
 */
export function buildCheckRequest(reserve: bigint, floor: bigint, payout: bigint): string {
  return canonicalJson({
    kind: "time_reserve_netting",
    graph: {
      unit: "USDC_micro",
      reserve: Number(reserve),
      floor: Number(floor),
      scenarios: [[Number(payout)]],
    },
  });
}

const decodeHeaderJson = (value: string): Record<string, unknown> =>
  JSON.parse(Buffer.from(value, "base64").toString("utf8"));

/**
 * QedfyActionProvider gives an agent a pre-execution solvency check before it sends a USDC payout on Base:
 * a signed ALLOW/BLOCK verdict from the QEDFY node, paid per call over x402 (0.25 USDC) from the agent's own
 * wallet, with the 332-byte Ed25519 receipt verified offline before the result is returned.
 */
export class QedfyActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly apiUrl: string;
  private readonly maxPriceAtoms: bigint;

  /**
   * Constructor for the QedfyActionProvider.
   *
   * @param config - Optional configuration
   */
  constructor(config: QedfyConfig = {}) {
    super("qedfy", []);
    this.apiUrl = (config.apiUrl ?? QEDFY_API_URL).replace(/\/$/, "");
    const cap = config.maxPriceAtoms ?? QEDFY_MAX_PRICE_ATOMS;
    if (cap <= 0n || cap > QEDFY_MAX_PRICE_ATOMS) {
      throw new Error(`maxPriceAtoms must be between 1 and ${QEDFY_MAX_PRICE_ATOMS}`);
    }
    this.maxPriceAtoms = cap;
  }

  /**
   * Returns whether the QEDFY node is open, its price, and whether its stats are signed by the pinned key.
   *
   * @param _args - No arguments
   * @returns A JSON string with the node status
   */
  @CreateAction({
    name: "qedfy_status",
    description: `Free. Checks whether the QEDFY pre-execution check service on Base is open and what one check costs.
The node's stats are verified against the pinned QEDFY Ed25519 issuer key; if the signature does not verify, treat the service as unavailable.`,
    schema: QedfyStatusSchema,
  })
  async status(_args: z.infer<typeof QedfyStatusSchema>): Promise<string> {
    try {
      const res = await fetch(`${this.apiUrl}/v1/stats`);
      const doc = await res.json();
      const signatureVerified = await verifyQedfyStats(doc);
      const s = (doc?.stats ?? {}) as {
        halted?: boolean;
        p1_enabled?: boolean;
        price_atoms?: number;
      };
      return JSON.stringify({
        open: signatureVerified && !!s.p1_enabled && !s.halted,
        priceUsdc: typeof s.price_atoms === "number" ? atomsToUsdc(BigInt(s.price_atoms)) : null,
        network: QEDFY_NETWORK,
        signatureVerified,
      });
    } catch (error) {
      return `Error fetching QEDFY status: ${error instanceof Error ? error.message : error}`;
    }
  }

  /**
   * Computes the largest payout that keeps the treasury at or above its floor (local arithmetic, free).
   *
   * @param args - Reserve and floor in USDC
   * @returns A JSON string with the maximum safe payout
   */
  @CreateAction({
    name: "qedfy_max_safe_payout",
    description: `Free and local, no payment and no network call. Returns the largest single USDC payout that keeps the treasury reserve at or above its floor.
Inputs are decimal USDC strings (e.g. reserveUsdc "100000", floorUsdc "20000"). This is plain arithmetic, not a signed verdict; use qedfy_preflight_check for a signed ALLOW/BLOCK.`,
    schema: QedfyMaxSafePayoutSchema,
  })
  async maxSafePayout(args: z.infer<typeof QedfyMaxSafePayoutSchema>): Promise<string> {
    try {
      const reserve = usdcToAtoms(args.reserveUsdc);
      const floor = usdcToAtoms(args.floorUsdc);
      const max = reserve > floor ? reserve - floor : 0n;
      return JSON.stringify({ maxSafePayoutUsdc: atomsToUsdc(max), signed: false });
    } catch (error) {
      return `Error computing max safe payout: ${error instanceof Error ? error.message : error}`;
    }
  }

  /**
   * Gets a signed ALLOW/BLOCK verdict for a planned payout, paying 0.25 USDC over x402 from the agent's wallet.
   *
   * @param walletProvider - The agent's EVM wallet on Base mainnet
   * @param args - Reserve, floor and payout in USDC
   * @returns A JSON string with the verdict, whether it is safe to execute, and the verified receipt
   */
  @CreateAction({
    name: "qedfy_preflight_check",
    description: `Paid: 0.25 USDC on Base mainnet, sent over x402 from this wallet. Use it BEFORE sending a USDC payout from a treasury.
It returns a signed ALLOW/BLOCK verdict on whether the treasury stays at or above its floor after the payout, plus a 332-byte Ed25519 receipt that is verified offline.
Inputs are decimal USDC strings: reserveUsdc (current treasury balance), floorUsdc (minimum that must remain), payoutUsdc (planned payout).
Only send the payout if safeToExecute is true. BLOCK, an unverifiable receipt or any error means: do not send the payout.
Before paying, the offer is checked: network Base mainnet, asset USDC, recipient the QEDFY treasury, price at most 0.25 USDC; otherwise nothing is paid.`,
    schema: QedfyPreflightCheckSchema,
  })
  async preflightCheck(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof QedfyPreflightCheckSchema>,
  ): Promise<string> {
    let body: string;
    try {
      body = buildCheckRequest(
        usdcToAtoms(args.reserveUsdc),
        usdcToAtoms(args.floorUsdc),
        usdcToAtoms(args.payoutUsdc),
      );
    } catch (error) {
      return JSON.stringify({
        safeToExecute: false,
        error: `Invalid input: ${error instanceof Error ? error.message : error}`,
      });
    }
    const url = `${this.apiUrl}/v1/call`;
    // Paid requests never follow redirects: the payment is only ever sent to the configured gateway.
    const init: RequestInit = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body,
      redirect: "error",
    };

    // 1. Read and pin the 402 offer before anything is signed.
    let price: bigint;
    try {
      const offer = await fetch(url, init);
      if (offer.status !== 402) throw new Error(`expected HTTP 402 offer, got ${offer.status}`);
      const header = offer.headers.get("payment-required");
      if (!header) throw new Error("offer has no PAYMENT-REQUIRED header");
      const accepts = (decodeHeaderJson(header).accepts ?? []) as Array<Record<string, string>>;
      const a = accepts[0] ?? {};
      if (a.network !== QEDFY_NETWORK) throw new Error(`unexpected network ${a.network}`);
      if (String(a.asset).toLowerCase() !== QEDFY_USDC)
        throw new Error(`unexpected asset ${a.asset}`);
      if (String(a.payTo).toLowerCase() !== QEDFY_PAY_TO)
        throw new Error(`unexpected recipient ${a.payTo}`);
      price = BigInt(a.amount ?? "-1");
      if (price < 0n || price > this.maxPriceAtoms)
        throw new Error(`price ${a.amount} atoms above cap ${this.maxPriceAtoms}`);
    } catch (error) {
      return JSON.stringify({
        safeToExecute: false,
        paid: false,
        error: `Offer rejected, nothing paid: ${error instanceof Error ? error.message : error}`,
      });
    }

    // 2. Pay with the agent's own wallet; only the pinned offer can be signed.
    try {
      const client = new x402Client();
      client.registerPolicy((_version, reqs) =>
        reqs.filter(
          r =>
            r.network === QEDFY_NETWORK &&
            String(r.asset).toLowerCase() === QEDFY_USDC &&
            String(r.payTo).toLowerCase() === QEDFY_PAY_TO &&
            BigInt((r as { amount?: string }).amount ?? "-1") === price,
        ),
      );
      const account = walletProvider.toSigner();
      registerExactEvmScheme(client, {
        signer: {
          ...account,
          readContract: (a: {
            address: `0x${string}`;
            abi: readonly unknown[];
            functionName: string;
            args?: readonly unknown[];
          }) =>
            walletProvider.readContract({
              address: a.address,
              abi: a.abi as never,
              functionName: a.functionName as never,
              args: a.args as never,
            }),
        },
      });
      const res = await wrapFetchWithPayment(fetch, client)(url, init);
      const text = await res.text();
      if (res.status !== 200) {
        return JSON.stringify({
          safeToExecute: false,
          paymentState: "unknown",
          error: `QEDFY answered HTTP ${res.status}. Do not sign a new payment for this request; retry later. ${text.slice(0, 200)}`,
        });
      }
      const receiptHex = (JSON.parse(text) as { m4call01?: string }).m4call01;
      if (!receiptHex) {
        return JSON.stringify({
          safeToExecute: false,
          error: "No M4CALL01 receipt in the response",
        });
      }
      const check = await verifyQedfyReceipt(receiptHex, {
        request: body,
        payer: walletProvider.getAddress(),
        amountAtoms: Number(price),
      });
      return JSON.stringify({
        verdict: check.verdict,
        safeToExecute: check.valid && check.verdict === "ALLOW",
        receiptVerified: check.valid,
        receiptSha256: check.receiptSha256,
        receiptHex,
        paymentTx: check.fields?.tx ?? null,
        ...(check.valid ? {} : { reasons: check.reasons }),
      });
    } catch (error) {
      return JSON.stringify({
        safeToExecute: false,
        paymentState: "unknown",
        error: `Error after the payment step started; do not sign a new payment for this request: ${error instanceof Error ? error.message : error}`,
      });
    }
  }

  /**
   * QEDFY payments settle on Base mainnet only.
   *
   * @param network - The network to check
   * @returns True for Base mainnet EVM wallets
   */
  supportsNetwork = (network: Network) =>
    network.protocolFamily === "evm" && network.networkId === "base-mainnet";
}

export const qedfyActionProvider = (config?: QedfyConfig) => new QedfyActionProvider(config);
