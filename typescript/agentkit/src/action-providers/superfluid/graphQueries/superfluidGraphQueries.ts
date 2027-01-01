import { getAccountOutflowQuery } from "./queries";
import { BASE_GRAPH_ENDPOINT, BASE_SEPOLIA_GRAPH_ENDPOINT } from "./endpoints";
import { SuperfluidAccountResponse } from "./types";
import { GraphQLClient } from "graphql-request";

/**
 * Gets the current account outflows for the user
 *
 * @param userId - The user id of the account
 * @param networkId - The network whose subgraph to query
 * @returns The data on the current streams from the agent
 */
export async function getAccountOutflow(
  userId: string,
  networkId?: string,
): Promise<SuperfluidAccountResponse> {
  const client = new GraphQLClient(
    networkId === "base-sepolia" ? BASE_SEPOLIA_GRAPH_ENDPOINT : BASE_GRAPH_ENDPOINT,
  );

  const variables = { id: userId.toLowerCase() };
  return client.request<SuperfluidAccountResponse>(getAccountOutflowQuery, variables);
}
