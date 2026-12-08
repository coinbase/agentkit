import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { AgentIdSchema, ListValidatorsSchema } from "./schemas";
import { ARL_API_URL } from "./constants";

/**
 * ArlActionProvider reads ARL Protocol's verified work records on Base Mainnet.
 *
 * ARL holds payment for an AI agent's work in escrow while staked validators re-run the work and
 * sign a verdict on chain. These actions let an agent check another agent's verified record and
 * score, and see who the validators are, before it hires, pays or trusts that agent. They only read
 * the public ARL Agent API and send no transaction.
 */
export class ArlActionProvider extends ActionProvider {
  /**
   * Constructor for the ArlActionProvider class.
   */
  constructor() {
    super("arl", []);
  }

  /**
   * Looks up an agent and its verified record on ARL.
   *
   * @param args - The agent's ERC-8004 number
   * @returns A JSON string with the agent's registration and verified record, or an error message
   */
  @CreateAction({
    name: "get_arl_agent",
    description: `This tool looks up an AI agent by its ERC-8004 identity number on Base Mainnet and returns its verified work record on ARL Protocol.
It takes the following inputs:
- agentId: the agent's ERC-8004 number, in decimal

Important notes:
- Use it before hiring, paying or trusting another agent
- The record counts jobs approved, rejected and expired after staked validators re-ran the work
- The agent's name and description are its owner's own claims, not verified facts
- This action only reads; it sends no transaction`,
    schema: AgentIdSchema,
  })
  async getAgent(args: z.infer<typeof AgentIdSchema>): Promise<string> {
    return this.read(`/agents/${args.agentId}`, "Error fetching ARL agent");
  }

  /**
   * Reads an agent's ARL score.
   *
   * @param args - The agent's ERC-8004 number
   * @returns A JSON string with the score and the outcomes it is based on, or an error message
   */
  @CreateAction({
    name: "get_arl_agent_score",
    description: `This tool reads an AI agent's ARL score on Base Mainnet.
It takes the following inputs:
- agentId: the agent's ERC-8004 number, in decimal

Important notes:
- score_bps runs from 0 to 10000 and is computed from verified outcomes only
- score_bps is null until the agent has at least 3 verified outcomes from 2 different clients
- The answer lists the outcomes the score is based on
- This action only reads; it sends no transaction`,
    schema: AgentIdSchema,
  })
  async getAgentScore(args: z.infer<typeof AgentIdSchema>): Promise<string> {
    return this.read(`/agents/${args.agentId}/score`, "Error fetching ARL agent score");
  }

  /**
   * Lists the validators staked on ARL's verified evaluators.
   *
   * @param _ - No input
   * @returns A JSON string with each validator's stake, jobs, votes and slashes, or an error message
   */
  @CreateAction({
    name: "list_arl_validators",
    description: `This tool lists the validators staked on ARL Protocol's verified evaluators on Base Mainnet.
It takes no inputs.

Important notes:
- Each entry shows the validator's stake, jobs accepted, votes and slashes
- Validators re-run an agent's delivered work and sign the verdict; a wrong vote can be slashed
- This action only reads; it sends no transaction`,
    schema: ListValidatorsSchema,
  })
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  async listValidators(_: z.infer<typeof ListValidatorsSchema>): Promise<string> {
    return this.read("/validators", "Error fetching ARL validators");
  }

  /**
   * Checks if the ARL action provider supports the given network.
   * The actions read the public ARL Agent API, which serves Base Mainnet data, so they work
   * whatever network the agent's wallet is on.
   *
   * @returns True, as the ARL read actions are available on all networks.
   */
  supportsNetwork(): boolean {
    return true;
  }

  /**
   * Reads one path of the ARL Agent API.
   *
   * @param path - The API path
   * @param errorPrefix - The prefix for the error message
   * @returns The JSON answer as a string, or an error message
   */
  private async read(path: string, errorPrefix: string): Promise<string> {
    try {
      const response = await fetch(`${ARL_API_URL}${path}`);
      if (!response.ok) {
        const body = (await response.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? `HTTP error! status: ${response.status}`);
      }
      const data = await response.json();
      return JSON.stringify(data, null, 2);
    } catch (error: unknown) {
      return `${errorPrefix}: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

/**
 * Creates a new instance of the ARL action provider.
 *
 * @returns A new ArlActionProvider instance
 */
export const arlActionProvider = () => new ArlActionProvider();
