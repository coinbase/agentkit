/* eslint-disable @typescript-eslint/no-explicit-any */
import { TimotheiaActionProvider, timotheiaActionProvider } from "./timotheiaActionProvider";

const PAYEE = "0x" + "a".repeat(40);
const wallet = (chainId: number) =>
  ({
    getNetwork: () => ({
      protocolFamily: "evm",
      chainId: String(chainId),
      networkId: "base-mainnet",
    }),
    getAddress: () => "0x" + "c".repeat(40),
  }) as any;

describe("TimotheiaActionProvider", () => {
  it("supports the four EVM chains Timotheia settles on", () => {
    const p = timotheiaActionProvider();
    for (const id of ["4663", "8453", "5042", "99901"])
      expect(p.supportsNetwork({ protocolFamily: "evm", chainId: id } as any)).toBe(true);
    expect(p.supportsNetwork({ protocolFamily: "evm", chainId: "1" } as any)).toBe(false);
    expect(p.supportsNetwork({ protocolFamily: "svm" } as any)).toBe(false);
  });

  it("previews a deal without sending anything and returns a token", async () => {
    const out = JSON.parse(
      await new TimotheiaActionProvider().previewDeal(wallet(8453), {
        payee: PAYEE,
        amount: "5",
      } as any),
    );
    expect(out.summary).toContain("Protocol fee: 0%");
    expect(out.token).toHaveLength(16);
  });

  it("refuses to settle without the preview token", async () => {
    const out = await new TimotheiaActionProvider().settle(wallet(8453), {
      payee: PAYEE,
      amount: "5",
      token: "0000000000000000",
    } as any);
    expect(out).toContain("Call timotheia_preview_deal first");
  });

  it("refuses a deal above the per-deal limit", async () => {
    const out = await new TimotheiaActionProvider().previewDeal(wallet(8453), {
      payee: PAYEE,
      amount: "101",
    } as any);
    expect(out).toContain("per-deal limit");
  });
});
