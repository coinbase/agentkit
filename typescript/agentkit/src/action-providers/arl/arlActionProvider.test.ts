import { arlActionProvider } from "./arlActionProvider";
import { AgentIdSchema } from "./schemas";
import { ARL_API_URL } from "./constants";

describe("ArlActionProvider", () => {
  const fetchMock = jest.fn();
  global.fetch = fetchMock;

  const provider = arlActionProvider();

  beforeEach(() => {
    jest.resetAllMocks();
  });

  describe("schemas", () => {
    it("accepts a decimal agent number", () => {
      expect(AgentIdSchema.safeParse({ agentId: "1221687" }).success).toBe(true);
    });

    it("rejects anything else", () => {
      expect(AgentIdSchema.safeParse({ agentId: "0x12" }).success).toBe(false);
      expect(AgentIdSchema.safeParse({ agentId: "1/score" }).success).toBe(false);
      expect(AgentIdSchema.safeParse({}).success).toBe(false);
    });
  });

  describe("getAgent", () => {
    it("returns the agent record from the ARL Agent API", async () => {
      const record = { chainId: 8453, agentId: "1", registered: true, completed: 2 };
      fetchMock.mockResolvedValue({ ok: true, json: jest.fn().mockResolvedValue(record) });

      const result = await provider.getAgent({ agentId: "1" });

      expect(fetchMock).toHaveBeenCalledWith(`${ARL_API_URL}/agents/1`);
      expect(JSON.parse(result)).toEqual(record);
    });

    it("returns the API's reason when it refuses", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 404,
        json: jest.fn().mockResolvedValue({ error: "agent not registered" }),
      });

      const result = await provider.getAgent({ agentId: "99999999" });

      expect(result).toBe("Error fetching ARL agent: agent not registered");
    });

    it("handles network errors", async () => {
      fetchMock.mockRejectedValue(new Error("Network error"));

      const result = await provider.getAgent({ agentId: "1" });

      expect(result).toContain("Error fetching ARL agent");
      expect(result).toContain("Network error");
    });
  });

  describe("getAgentScore", () => {
    it("returns the score from the ARL Agent API", async () => {
      const score = { agentId: "1", version: "arl-reputation/1", score_bps: null, outcomes: [] };
      fetchMock.mockResolvedValue({ ok: true, json: jest.fn().mockResolvedValue(score) });

      const result = await provider.getAgentScore({ agentId: "1" });

      expect(fetchMock).toHaveBeenCalledWith(`${ARL_API_URL}/agents/1/score`);
      expect(JSON.parse(result)).toEqual(score);
    });

    it("falls back to the status when the error body is not JSON", async () => {
      fetchMock.mockResolvedValue({
        ok: false,
        status: 503,
        json: jest.fn().mockRejectedValue(new Error("not json")),
      });

      const result = await provider.getAgentScore({ agentId: "1" });

      expect(result).toBe("Error fetching ARL agent score: HTTP error! status: 503");
    });
  });

  describe("listValidators", () => {
    it("returns the validators from the ARL Agent API", async () => {
      const validators = { chainId: 8453, validators: [{ validator: "0xabc", slashes: 0 }] };
      fetchMock.mockResolvedValue({ ok: true, json: jest.fn().mockResolvedValue(validators) });

      const result = await provider.listValidators({});

      expect(fetchMock).toHaveBeenCalledWith(`${ARL_API_URL}/validators`);
      expect(JSON.parse(result)).toEqual(validators);
    });
  });

  describe("supportsNetwork", () => {
    it("is available on every network", () => {
      expect(provider.supportsNetwork()).toBe(true);
    });
  });
});
