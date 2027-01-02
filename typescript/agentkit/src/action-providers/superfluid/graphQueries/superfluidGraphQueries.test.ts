import { GraphQLClient } from "graphql-request";
import { EvmWalletProvider } from "../../../wallet-providers";
import { superfluidQueryActionProvider } from "../superfluidQueryActionProvider";
import { BASE_GRAPH_ENDPOINT, BASE_SEPOLIA_GRAPH_ENDPOINT } from "./endpoints";

jest.mock("graphql-request", () => ({ GraphQLClient: jest.fn() }));

describe("query_streams subgraph access", () => {
  const request = jest.fn();
  const actionProvider = superfluidQueryActionProvider();
  const walletOn = (networkId: string) =>
    ({
      getAddress: jest.fn().mockReturnValue("0xe6b2af36b3bb8d47206a129ff11d5a2de2a63c83"),
      getNetwork: jest.fn().mockReturnValue({ protocolFamily: "evm", networkId }),
    }) as unknown as EvmWalletProvider;

  beforeEach(() => {
    jest.clearAllMocks();
    (GraphQLClient as unknown as jest.Mock).mockImplementation(() => ({ request }));
    request.mockResolvedValue({ accounts: [] });
  });

  it.each([
    ["base-mainnet", BASE_GRAPH_ENDPOINT],
    ["base-sepolia", BASE_SEPOLIA_GRAPH_ENDPOINT],
  ])("queries the %s subgraph", async (networkId, endpoint) => {
    await actionProvider.queryStreams(walletOn(networkId));

    expect(GraphQLClient).toHaveBeenCalledWith(endpoint);
  });

  it("reports a failed request instead of an empty list", async () => {
    request.mockRejectedValue(new Error("Service unavailable"));

    const response = await actionProvider.queryStreams(walletOn("base-mainnet"));

    expect(response).toBe("Error querying Superfluid streams: Error: Service unavailable");
  });
});
