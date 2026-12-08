import { z } from "zod";
import { sha256, stringToBytes } from "viem";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { Network } from "../../network";
import { EvmWalletProvider } from "../../wallet-providers";
import {
  NotarizeBatchSchema,
  NotarizeHashSchema,
  QSTATE_HASH_ALGS,
  QstateHashAlg,
  QstateNotaryConfig,
  VerifyReceiptSchema,
} from "./schemas";

const DEFAULT_BASE_URL = "https://qstate.tensorust.com";
const DEFAULT_MAX_PAYMENT_USDC = 0.1;
const BASE_MAINNET_CAIP2 = "eip155:8453";

/**
 * QstateNotaryActionProvider notarizes digests with the qstate post-quantum notary.
 *
 * A receipt is signed with ML-DSA-87 (FIPS 204) and SLH-DSA-SHAKE-256f (FIPS 205) over the digest, a context
 * label, the notary's UTC time and a nonce, so it stays verifiable if ECDSA is broken. Notarizing is paid per
 * call in USDC on Base over x402 ($0.01 per digest, $0.10 per batch of up to 1,000); verifying is free.
 * The notary runs the open-source qstate crate (https://github.com/Mattbusel/qstate), whose signing is checked
 * against NIST ACVP test vectors and fuzzed in CI.
 */
export class QstateNotaryActionProvider extends ActionProvider<EvmWalletProvider> {
  private readonly baseUrl: string;
  private readonly maxPaymentUsdc: number;

  /**
   * Creates a new QstateNotaryActionProvider.
   *
   * @param config - Optional base URL and per-request payment cap
   */
  constructor(config: QstateNotaryConfig = {}) {
    super("qstate_notary", []);
    const baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    if (!baseUrl.startsWith("https://")) {
      throw new Error(`qstate notary baseUrl must use https: ${baseUrl}`);
    }
    const maxPaymentUsdc = config.maxPaymentUsdc ?? DEFAULT_MAX_PAYMENT_USDC;
    if (!Number.isFinite(maxPaymentUsdc) || maxPaymentUsdc < 0) {
      throw new Error(`Invalid maxPaymentUsdc "${maxPaymentUsdc}": must be a non-negative number`);
    }
    this.baseUrl = baseUrl;
    this.maxPaymentUsdc = maxPaymentUsdc;
  }

  /**
   * Notarizes one digest (or a text hashed locally with sha256).
   *
   * @param walletProvider - The EVM wallet that pays for the call
   * @param args - The digest or text, digest algorithm and optional context
   * @returns A JSON string with the receipt and the payment proof, or an error
   */
  @CreateAction({
    name: "notarize_hash",
    description: `
Notarizes one digest with the qstate post-quantum notary and returns a signed receipt.
The receipt is signed with ML-DSA-87 (FIPS 204) and SLH-DSA-SHAKE-256f (FIPS 205) over the digest, the optional context label, the notary's UTC time and a nonce.
Costs $0.01 in USDC on Base, paid automatically over x402 from the agent's wallet.
Give either 'hash' (a hex digest) or 'text' (hashed locally with sha256; only the digest is sent).
Keep the returned receipt: anyone can check it later with verify_receipt or offline with the notary's public key.
The notary runs the open-source qstate Rust crate: hybrid FIPS 204 ML-DSA + FIPS 205 SLH-DSA signing, checked against NIST ACVP test vectors and fuzzed in CI.
`,
    schema: NotarizeHashSchema,
  })
  async notarizeHash(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof NotarizeHashSchema>,
  ): Promise<string> {
    let hash: string;
    try {
      if ((args.hash === undefined) === (args.text === undefined)) {
        throw new Error("Give exactly one of hash or text.");
      }
      if (args.text !== undefined) {
        if (args.hashAlg !== "sha256") {
          throw new Error("text is hashed with sha256; omit hashAlg or set it to sha256.");
        }
        hash = sha256(stringToBytes(args.text)).slice(2);
      } else {
        hash = this.normalizeHash(args.hash as string, args.hashAlg);
      }
    } catch (error) {
      return this.errorResult(error);
    }

    return this.paidPost(walletProvider, "/api/notarize", {
      hash,
      hash_alg: args.hashAlg,
      ...(args.context !== undefined ? { context: args.context } : {}),
    });
  }

  /**
   * Notarizes up to 1,000 digests under one signature over their Merkle root.
   *
   * @param walletProvider - The EVM wallet that pays for the call
   * @param args - The digests, digest algorithm and optional context
   * @returns A JSON string with the batch receipt, the inclusion proofs and the payment proof, or an error
   */
  @CreateAction({
    name: "notarize_batch",
    description: `
Notarizes 1 to 1,000 digests with the qstate post-quantum notary under one signature.
Returns one receipt signed with ML-DSA-87 and SLH-DSA-SHAKE-256f over the RFC 9162 Merkle root of the digests, plus an inclusion proof (index, audit_path) per digest.
Costs $0.10 in USDC on Base for the whole batch, paid automatically over x402 from the agent's wallet.
Use it instead of notarize_hash when there are several digests to notarize.
`,
    schema: NotarizeBatchSchema,
  })
  async notarizeBatch(
    walletProvider: EvmWalletProvider,
    args: z.infer<typeof NotarizeBatchSchema>,
  ): Promise<string> {
    let hashes: string[];
    try {
      hashes = args.hashes.map(h => this.normalizeHash(h, args.hashAlg));
    } catch (error) {
      return this.errorResult(error);
    }

    return this.paidPost(walletProvider, "/api/notarize/batch", {
      hashes,
      hash_alg: args.hashAlg,
      ...(args.context !== undefined ? { context: args.context } : {}),
    });
  }

  /**
   * Verifies a notary receipt with the notary's free verify endpoint.
   *
   * @param _ - The wallet provider (unused: verification is free)
   * @param args - The receipt and, for a batch receipt, the inclusion proof of one hash
   * @returns A JSON string with the verification result, or an error
   */
  @CreateAction({
    name: "verify_receipt",
    description: `
Verifies a qstate notary receipt (free, no payment).
Pass the receipt object returned by notarize_hash or notarize_batch.
For a batch receipt, also pass 'item' with the hash, index and audit_path of the one digest to check.
The receipt is valid only if both the ML-DSA-87 and the SLH-DSA-SHAKE-256f signatures verify.
`,
    schema: VerifyReceiptSchema,
  })
  async verifyReceipt(
    _: EvmWalletProvider,
    args: z.infer<typeof VerifyReceiptSchema>,
  ): Promise<string> {
    try {
      const response = await fetch(`${this.baseUrl}/api/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          args.item ? { receipt: args.receipt, item: args.item } : { receipt: args.receipt },
        ),
        redirect: "manual",
      });
      const data = await this.parseBody(response);
      return JSON.stringify(
        { success: response.status === 200, status: response.status, data },
        null,
        2,
      );
    } catch (error) {
      return this.errorResult(error);
    }
  }

  /**
   * Checks if the action provider supports the given network.
   * Payments are accepted in USDC on Base mainnet only.
   *
   * @param network - The network to check
   * @returns True on Base mainnet, false otherwise
   */
  supportsNetwork = (network: Network) => network.networkId === "base-mainnet";

  /**
   * Sends a paid POST request, paying the notary's x402 terms with the agent's wallet.
   *
   * @param walletProvider - The EVM wallet that pays
   * @param path - The notary endpoint path
   * @param body - The JSON body
   * @returns A JSON string with the response data and the payment proof
   */
  private async paidPost(
    walletProvider: EvmWalletProvider,
    path: string,
    body: Record<string, unknown>,
  ): Promise<string> {
    const url = `${this.baseUrl}${path}`;
    try {
      const client = new x402Client();
      // Enforced by x402 against the requirements the notary returns.
      client.setSpendControls({ maxAmountPerPayment: this.maxPaymentUsdc });
      client.registerPolicy((_version, requirements) =>
        requirements.filter(requirement => requirement.network === BASE_MAINNET_CAIP2),
      );
      const account = walletProvider.toSigner();
      registerExactEvmScheme(client, {
        signer: {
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
        },
      });

      // Paid requests never follow redirects.
      const noRedirectFetch: typeof fetch = (input, init) =>
        fetch(input, { ...init, redirect: "manual" });
      const fetchWithPayment = wrapFetchWithPayment(noRedirectFetch, client);
      const response = await fetchWithPayment(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await this.parseBody(response);

      if (response.status !== 200) {
        return JSON.stringify(
          {
            success: false,
            message: `Notary returned status ${response.status}. Payment was not settled.`,
            url,
            status: response.status,
            data,
          },
          null,
          2,
        );
      }

      const paymentHeader =
        response.headers.get("payment-response") ?? response.headers.get("x-payment-response");
      let paymentProof: unknown = null;
      if (paymentHeader) {
        try {
          paymentProof = JSON.parse(atob(paymentHeader));
        } catch {
          paymentProof = { raw: paymentHeader };
        }
      }

      return JSON.stringify(
        {
          success: true,
          url,
          data,
          paymentProof,
          verify: `${this.baseUrl}/api/verify`,
          publicKey: `${this.baseUrl}/api/key`,
        },
        null,
        2,
      );
    } catch (error) {
      return this.errorResult(error, url);
    }
  }

  /**
   * Lowercases a hex digest, strips 0x and checks its length for the algorithm.
   *
   * @param hash - The hex digest
   * @param hashAlg - The digest algorithm
   * @returns The normalized digest
   */
  private normalizeHash(hash: string, hashAlg: QstateHashAlg): string {
    const hex = hash.replace(/^0x/, "").toLowerCase();
    const expected = QSTATE_HASH_ALGS[hashAlg];
    if (!/^[0-9a-f]+$/.test(hex) || hex.length !== expected) {
      throw new Error(`A ${hashAlg} digest is ${expected} hex characters; got ${hex.length}.`);
    }
    return hex;
  }

  /**
   * Parses a response body as JSON when possible, else as text.
   *
   * @param response - The fetch response
   * @returns The parsed body
   */
  private async parseBody(response: Response): Promise<unknown> {
    const text = await response.text();
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  /**
   * Formats an error as the action's JSON result.
   *
   * @param error - The error
   * @param url - The URL that was being called, if any
   * @returns A JSON string describing the error
   */
  private errorResult(error: unknown, url?: string): string {
    return JSON.stringify(
      {
        error: true,
        message: error instanceof Error ? error.message : String(error),
        ...(url ? { url } : {}),
      },
      null,
      2,
    );
  }
}

/**
 * Creates a QstateNotaryActionProvider.
 *
 * @param config - Optional base URL and per-request payment cap
 * @returns A new QstateNotaryActionProvider
 */
export const qstateNotaryActionProvider = (config?: QstateNotaryConfig) =>
  new QstateNotaryActionProvider(config);
