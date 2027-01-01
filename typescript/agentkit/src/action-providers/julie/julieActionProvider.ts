import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { auditContract, checkHoneypot, quarantineStatus, type JulieClientConfig } from "./client";
import { AuditContractSchema, CheckHoneypotSchema, QuarantineStatusSchema } from "./schemas";

/**
 * JulieActionProvider gives an agent a pre-trade safety gate backed by
 * Julie Security Network (https://juliesecuritynetwork.com): honeypot and
 * quarantine checks for token contracts across 35 EVM chains plus Solana.
 *
 * The provider is read-only and network-agnostic. It takes no wallet, holds
 * no keys, and never pays automatically: Julie allows 10 free checks per UTC
 * day per caller, then returns HTTP 402 with x402 terms ($0.01, Base USDC),
 * which these actions surface as a payment-required result (fail-closed)
 * instead of a verdict. Agents that want to pay can do so through a separate
 * x402-capable action and then retry.
 *
 * Disclosure: this provider was contributed by the Julie Security Network
 * team (founder Demetrius James) and calls Julie's public API.
 */
export class JulieActionProvider extends ActionProvider {
  private readonly config: JulieClientConfig;

  /**
   * Julie provider helper.
   *
   * @param config - Input value.
   * @returns Result value.
   */
  constructor(config: JulieClientConfig = {}) {
    super("julie", []);
    this.config = config;
  }

  /**
   * Julie provider helper.
   *
   * @param args - Input value.
   * @returns Result value.
   */
  @CreateAction({
    name: "audit_contract",
    description: `
This tool audits a token contract with Julie Security Network (juliesecuritynetwork.com) and returns the full audit report as JSON, including honeypot / quarantine risk signals.

Use it before buying, swapping into, or otherwise interacting with an unfamiliar token contract. It takes the contract address and the chain it lives on (e.g. "base", "ethereum", "bsc", "solana"; defaults to "base"). Julie covers 35 EVM chains plus Solana.

Pricing: 10 free checks per UTC day per caller, then $0.01 per check via x402 (Base USDC). This action never pays automatically: if the free quota is used up it returns a payment_required result with the x402 terms and NO verdict. Do not treat a payment_required or error result as a passed check.

A quarantine flag means the contract is uncertified / flagged for review, not proof of a scam. If you are unsure of the contract address or chain, ask the user before proceeding.
`,
    schema: AuditContractSchema,
  })
  async auditContract(args: z.infer<typeof AuditContractSchema>): Promise<string> {
    return auditContract(this.config, args);
  }

  /**
   * Julie provider helper.
   *
   * @param args - Input value.
   * @returns Result value.
   */
  @CreateAction({
    name: "check_honeypot",
    description: `
This tool performs a focused honeypot check on a token contract with Julie Security Network (juliesecuritynetwork.com) and returns the honeypot / verdict fields as JSON.

Use it as a quick gate immediately before a buy or swap into a token: if the verdict flags a honeypot or quarantine risk, do not proceed without warning the user. It takes the contract address and the chain it lives on (e.g. "base", "ethereum", "bsc", "solana"; defaults to "base"). For the full audit report, use audit_contract instead.

Pricing: 10 free checks per UTC day per caller, then $0.01 per check via x402 (Base USDC). This action never pays automatically: if the free quota is used up it returns a payment_required result with the x402 terms and NO verdict. Do not treat a payment_required or error result as a passed check.
`,
    schema: CheckHoneypotSchema,
  })
  async checkHoneypot(args: z.infer<typeof CheckHoneypotSchema>): Promise<string> {
    return checkHoneypot(this.config, args);
  }

  /**
   * Julie provider helper.
   *
   * @param _args - Input value.
   * @returns Result value.
   */
  @CreateAction({
    name: "quarantine_status",
    description: `
This tool returns Julie Security Network's (juliesecuritynetwork.com) current quarantine count as JSON: how many token contracts Julie currently has quarantined (uncertified / flagged for review) across its 35 EVM chains plus Solana.

It takes no inputs and is free. Use it to report the size of Julie's quarantine registry, not to judge a specific contract — use audit_contract or check_honeypot for a specific contract.
`,
    schema: QuarantineStatusSchema,
  })
  async quarantineStatus(_args: z.infer<typeof QuarantineStatusSchema>): Promise<string> {
    return quarantineStatus(this.config);
  }

  // Network-agnostic: the chain being checked is an action input, not the
  // agent wallet's network, so this provider works on any network.
  supportsNetwork = () => true;
}

export const julieActionProvider = (config: JulieClientConfig = {}) =>
  new JulieActionProvider(config);
