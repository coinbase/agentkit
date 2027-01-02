import { agentshieldActionProvider, AGENTSHIELD_BASE_URL } from "./agentshieldActionProvider";
import { EvmWalletProvider } from "../../wallet-providers";
import { x402Client, wrapFetchWithPayment } from "@x402/fetch";
import { registerExactEvmScheme } from "@x402/evm/exact/client";

jest.mock("@x402/fetch");
jest.mock("@x402/evm/exact/client");

const mockFetchWithPayment = jest.fn();
const mockX402Client = {
  setSpendControls: jest.fn(),
  registerPolicy: jest.fn(),
};

jest
  .mocked(x402Client)
  .mockImplementation(() => mockX402Client as unknown as InstanceType<typeof x402Client>);
jest.mocked(wrapFetchWithPayment).mockReturnValue(mockFetchWithPayment);

/**
 * Builds a minimal Response-like object.
 *
 * @param status - HTTP status
 * @param body - JSON body
 * @param headers - Response headers
 * @returns A Response
 */
function jsonResponse(status: number, body: unknown, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

describe("AgentshieldActionProvider", () => {
  const provider = agentshieldActionProvider();

  const mockWallet = {
    getNetwork: jest.fn().mockReturnValue({
      protocolFamily: "evm",
      networkId: "base-mainnet",
      chainId: "8453",
    }),
    toSigner: jest.fn().mockReturnValue({
      address: "0x1234567890abcdef1234567890abcdef12345678",
      signMessage: jest.fn(),
      signTypedData: jest.fn(),
    }),
    readContract: jest.fn(),
  } as unknown as EvmWalletProvider;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.mocked(wrapFetchWithPayment).mockReturnValue(mockFetchWithPayment);
  });

  describe("supportsNetwork", () => {
    it("supports Base mainnet", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-mainnet" })).toBe(
        true,
      );
    });

    it("does not support other networks", () => {
      expect(provider.supportsNetwork({ protocolFamily: "evm", networkId: "base-sepolia" })).toBe(
        false,
      );
      expect(provider.supportsNetwork({ protocolFamily: "svm", networkId: "solana-mainnet" })).toBe(
        false,
      );
    });
  });

  describe("payeeCheck", () => {
    const args = {
      country: "GB",
      number: "00445790",
      vatid: null,
      lei: null,
      name: "Tesco PLC",
      iban: null,
    };

    it("posts the provided fields with the x-agent-ref header", async () => {
      mockFetchWithPayment.mockResolvedValueOnce(
        jsonResponse(200, { decision: "proceed", failed: [], legal_name: "TESCO PLC" }),
      );

      const result = JSON.parse(await provider.payeeCheck(mockWallet, args));

      expect(result.success).toBe(true);
      expect(result.data.decision).toBe("proceed");
      const [url, init] = mockFetchWithPayment.mock.calls[0];
      expect(url).toBe(`${AGENTSHIELD_BASE_URL}/payee`);
      expect(init.method).toBe("POST");
      expect(init.headers["x-agent-ref"]).toBe("agentkit");
      expect(JSON.parse(init.body)).toEqual({
        country: "GB",
        number: "00445790",
        name: "Tesco PLC",
      });
    });

    it("rejects input without an identifier and does not call the service", async () => {
      const result = JSON.parse(
        await provider.payeeCheck(mockWallet, { ...args, country: null, number: null }),
      );

      expect(result.success).toBe(false);
      expect(mockFetchWithPayment).not.toHaveBeenCalled();
    });

    it("reports an unpaid 404 as not charged and not retryable", async () => {
      mockFetchWithPayment.mockResolvedValueOnce(
        jsonResponse(
          404,
          { known: false, code: "AS_404_UNKNOWN" },
          { "x-agentshield-retryable": "false" },
        ),
      );

      const result = JSON.parse(await provider.payeeCheck(mockWallet, args));

      expect(result.success).toBe(false);
      expect(result.charged).toBe(false);
      expect(result.retryable).toBe(false);
      expect(result.error).toBe("not_found");
    });
  });

  describe("transferCheck", () => {
    it("returns the failed fields", async () => {
      mockFetchWithPayment.mockResolvedValueOnce(
        jsonResponse(200, { ok: false, failed: ["iban"] }),
      );

      const result = JSON.parse(
        await provider.transferCheck(mockWallet, {
          iban: "DE00370400440532013000",
          bic: null,
          amount: "12.50",
          currency: "EUR",
          reference: null,
          name: null,
        }),
      );

      expect(result.success).toBe(true);
      expect(result.data.failed).toEqual(["iban"]);
      const [url, init] = mockFetchWithPayment.mock.calls[0];
      expect(url).toBe(`${AGENTSHIELD_BASE_URL}/transfer`);
      expect(JSON.parse(init.body)).toEqual({
        iban: "DE00370400440532013000",
        amount: "12.50",
        currency: "EUR",
      });
    });
  });

  describe("invoiceCheck", () => {
    it("calls /invoice", async () => {
      mockFetchWithPayment.mockResolvedValueOnce(jsonResponse(200, { ok: true, failed: [] }));

      const result = JSON.parse(
        await provider.invoiceCheck(mockWallet, {
          net: "100.00",
          vat: "19.00",
          gross: "119.00",
          rate: null,
          country: "DE",
        }),
      );

      expect(result.success).toBe(true);
      expect(mockFetchWithPayment.mock.calls[0][0]).toBe(`${AGENTSHIELD_BASE_URL}/invoice`);
    });

    it("returns an error result when the request fails", async () => {
      mockFetchWithPayment.mockRejectedValueOnce(new Error("payment exceeds spend controls"));

      const result = JSON.parse(
        await provider.invoiceCheck(mockWallet, {
          net: "100.00",
          vat: null,
          gross: "119.00",
          rate: null,
          country: null,
        }),
      );

      expect(result.success).toBe(false);
      expect(result.error).toContain("payment exceeds spend controls");
    });
  });

  describe("x402 client", () => {
    it("caps each payment and registers the EVM exact scheme", async () => {
      mockFetchWithPayment.mockResolvedValueOnce(jsonResponse(200, { ok: true, failed: [] }));

      await agentshieldActionProvider({ maxPaymentUsdc: 0.03, agentRef: "custom" }).invoiceCheck(
        mockWallet,
        { net: "1.00", vat: null, gross: "1.00", rate: null, country: null },
      );

      expect(mockX402Client.setSpendControls).toHaveBeenCalledWith({ maxAmountPerPayment: 0.03 });
      expect(registerExactEvmScheme).toHaveBeenCalled();
      expect(mockFetchWithPayment.mock.calls[0][1].headers["x-agent-ref"]).toBe("custom");

      const policy = mockX402Client.registerPolicy.mock.calls[0][0];
      expect(
        policy(2, [
          { network: "eip155:8453", amount: "30000" },
          { network: "eip155:84532", amount: "30000" },
        ]),
      ).toEqual([{ network: "eip155:8453", amount: "30000" }]);
    });
  });
});
