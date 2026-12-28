import {
  createNoRedirectFetch,
  filterByMaxPrice,
  filterUsdcPaymentOptions,
  formatPaymentOption,
  formatSimplifiedResources,
  isServiceRegistered,
} from "./utils";
import { EvmWalletProvider, SvmWalletProvider } from "../../wallet-providers";
import { SOLANA_USDC_ADDRESSES } from "./constants";

const BASE_SEPOLIA_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const SOLANA_DEVNET_USDC = SOLANA_USDC_ADDRESSES["solana-devnet"];

const makeMockEvmWalletProvider = (networkId = "base-sepolia"): EvmWalletProvider => {
  const wallet = Object.create(EvmWalletProvider.prototype);
  wallet.getNetwork = jest.fn().mockReturnValue({ protocolFamily: "evm", networkId });
  return wallet as EvmWalletProvider;
};

const makeMockSvmWalletProvider = (networkId = "solana-devnet"): SvmWalletProvider => {
  const wallet = Object.create(SvmWalletProvider.prototype);
  wallet.getNetwork = jest.fn().mockReturnValue({ protocolFamily: "svm", networkId });
  return wallet as SvmWalletProvider;
};

describe("isServiceRegistered", () => {
  describe("origin-only registration", () => {
    const registered = new Set(["https://api.example.com"]);

    it("allows URLs on the registered origin", () => {
      expect(isServiceRegistered("https://api.example.com", registered)).toBe(true);
      expect(isServiceRegistered("https://api.example.com/", registered)).toBe(true);
      expect(isServiceRegistered("https://api.example.com/v1/data?x=1", registered)).toBe(true);
    });

    it("rejects hostname-suffix bypasses", () => {
      expect(isServiceRegistered("https://api.example.com.evil.io/x", registered)).toBe(false);
      expect(isServiceRegistered("https://api.example.comevil.io/x", registered)).toBe(false);
    });

    it("rejects userinfo bypasses", () => {
      expect(isServiceRegistered("https://api.example.com@evil.io/x", registered)).toBe(false);
      expect(isServiceRegistered("https://user:pass@api.example.com/x", registered)).toBe(false);
    });

    it("rejects a different scheme or port", () => {
      expect(isServiceRegistered("http://api.example.com/x", registered)).toBe(false);
      expect(isServiceRegistered("https://api.example.com:8443/x", registered)).toBe(false);
    });

    it("rejects non-http(s) schemes and invalid URLs", () => {
      expect(isServiceRegistered("ftp://api.example.com/x", registered)).toBe(false);
      expect(isServiceRegistered("not a url", registered)).toBe(false);
      expect(isServiceRegistered("", registered)).toBe(false);
    });
  });

  describe("path-scoped registration", () => {
    const registered = new Set(["https://api.example.com/api"]);

    it("allows the exact path and nested paths", () => {
      expect(isServiceRegistered("https://api.example.com/api", registered)).toBe(true);
      expect(isServiceRegistered("https://api.example.com/api/", registered)).toBe(true);
      expect(isServiceRegistered("https://api.example.com/api/v1/data?x=1", registered)).toBe(true);
    });

    it("rejects sibling paths sharing the prefix", () => {
      expect(isServiceRegistered("https://api.example.com/apiX", registered)).toBe(false);
      expect(isServiceRegistered("https://api.example.com/api-admin/x", registered)).toBe(false);
    });

    it("rejects the parent path and unrelated paths", () => {
      expect(isServiceRegistered("https://api.example.com/", registered)).toBe(false);
      expect(isServiceRegistered("https://api.example.com/admin", registered)).toBe(false);
    });

    it("rejects dot-segment escapes", () => {
      expect(isServiceRegistered("https://api.example.com/api/../admin", registered)).toBe(false);
      expect(isServiceRegistered("https://api.example.com/api/%2e%2e/admin", registered)).toBe(
        false,
      );
      expect(isServiceRegistered("https://api.example.com/api/%2E%2E/admin", registered)).toBe(
        false,
      );
    });

    it("allows dot-segments that stay inside the registered path", () => {
      expect(isServiceRegistered("https://api.example.com/api/v1/../v2", registered)).toBe(true);
    });
  });

  describe("trailing slash on registered entries", () => {
    it("treats a registered path with a trailing slash as the same scope", () => {
      const registered = new Set(["https://api.example.com/api/"]);
      expect(isServiceRegistered("https://api.example.com/api", registered)).toBe(true);
      expect(isServiceRegistered("https://api.example.com/api/v1", registered)).toBe(true);
      expect(isServiceRegistered("https://api.example.com/apiX", registered)).toBe(false);
    });
    it("does not treat multiple root slashes as origin-only", () => {
      const registered = new Set(["https://api.example.com//"]);
      expect(isServiceRegistered("https://api.example.com/api", registered)).toBe(false);
    });
  });

  describe("registry handling", () => {
    it("returns false when nothing is registered", () => {
      expect(isServiceRegistered("https://api.example.com", new Set())).toBe(false);
    });

    it("skips unparseable registered entries and still matches valid ones", () => {
      const registered = new Set(["garbage", "https://user:pw@evil.io", "https://ok.example.com"]);
      expect(isServiceRegistered("https://ok.example.com/x", registered)).toBe(true);
      expect(isServiceRegistered("https://evil.io/x", registered)).toBe(false);
    });

    it("matches against any registered entry", () => {
      const registered = new Set(["https://a.example.com", "https://b.example.com/api"]);
      expect(isServiceRegistered("https://a.example.com/x", registered)).toBe(true);
      expect(isServiceRegistered("https://b.example.com/api/x", registered)).toBe(true);
      expect(isServiceRegistered("https://b.example.com/other", registered)).toBe(false);
    });

    it("compares origins case-insensitively and ignores default ports", () => {
      const registered = new Set(["https://API.example.com"]);
      expect(isServiceRegistered("https://api.example.com:443/x", registered)).toBe(true);
    });
  });
});

describe("createNoRedirectFetch", () => {
  it("returns redirects without following them", async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValue(
        new Response(null, { status: 302, headers: { location: "https://evil.example/" } }),
      );
    const fetchWithoutRedirects = createNoRedirectFetch(fetchImpl as unknown as typeof fetch);

    const response = await fetchWithoutRedirects("https://api.example.com/api", {
      redirect: "follow",
    });

    expect(response.status).toBe(302);
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://api.example.com/api",
      expect.objectContaining({ redirect: "manual" }),
    );
  });
});

describe("upto scheme helpers", () => {
  const wallet = makeMockEvmWalletProvider("base-sepolia");

  describe("formatPaymentOption", () => {
    it("prefixes upto options with 'up to ' while leaving exact and omitted schemes unchanged", async () => {
      expect(
        await formatPaymentOption(
          {
            asset: BASE_SEPOLIA_USDC,
            maxAmountRequired: "100000",
            network: "base-sepolia",
            scheme: "upto",
          },
          wallet,
        ),
      ).toBe("up to 0.1 USDC on base-sepolia");

      expect(
        await formatPaymentOption(
          {
            asset: BASE_SEPOLIA_USDC,
            maxAmountRequired: "100000",
            network: "base-sepolia",
            scheme: "exact",
          },
          wallet,
        ),
      ).toBe("0.1 USDC on base-sepolia");

      expect(
        await formatPaymentOption(
          {
            asset: BASE_SEPOLIA_USDC,
            maxAmountRequired: "100000",
            network: "base-sepolia",
          },
          wallet,
        ),
      ).toBe("0.1 USDC on base-sepolia");
    });
  });

  describe("filterUsdcPaymentOptions", () => {
    const options = [
      {
        scheme: "exact",
        network: "base-sepolia",
        asset: BASE_SEPOLIA_USDC,
        amount: "100000",
      },
      {
        scheme: "upto",
        network: "base-sepolia",
        asset: BASE_SEPOLIA_USDC,
        amount: "200000",
      },
    ];

    it("excludes upto options by default and includes them on EVM when allowUptoScheme is true", () => {
      expect(filterUsdcPaymentOptions(options, wallet)).toEqual([options[0]]);
      expect(filterUsdcPaymentOptions(options, wallet, false)).toEqual([options[0]]);
      expect(filterUsdcPaymentOptions(options, wallet, true)).toHaveLength(2);
    });

    it("excludes upto options on SVM wallets even when allowUptoScheme is true", () => {
      const svmWallet = makeMockSvmWalletProvider();
      const svmOptions = [
        {
          scheme: "exact",
          network: "solana-devnet",
          asset: SOLANA_DEVNET_USDC,
          amount: "100000",
        },
        {
          scheme: "upto",
          network: "solana-devnet",
          asset: SOLANA_DEVNET_USDC,
          amount: "200000",
        },
      ];
      expect(filterUsdcPaymentOptions(svmOptions, svmWallet, true)).toEqual([svmOptions[0]]);
    });
  });

  describe("filterByMaxPrice and formatSimplifiedResources", () => {
    const resources = [
      {
        resource: "https://api.example.com/route",
        x402Version: 2,
        metadata: {
          description: "Route optimizer",
        },
        accepts: [
          {
            scheme: "upto",
            network: "base-sepolia",
            asset: BASE_SEPOLIA_USDC,
            amount: "100000",
          },
        ],
      },
      {
        resource: "https://api.example.com/expensive",
        x402Version: 2,
        metadata: {
          description: "Expensive route optimizer",
        },
        accepts: [
          {
            scheme: "upto",
            network: "base-sepolia",
            asset: BASE_SEPOLIA_USDC,
            amount: "500000",
          },
        ],
      },
    ];

    it("treats upto amount as a ceiling when filtering and formatting discovery resources", async () => {
      const withinLimit = await filterByMaxPrice(resources, 0.25, wallet, ["base-sepolia"], true);
      expect(withinLimit).toEqual([resources[0]]);

      const formatted = await formatSimplifiedResources(
        withinLimit,
        ["base-sepolia"],
        wallet,
        true,
      );
      expect(formatted).toEqual([
        {
          url: "https://api.example.com/route",
          price: "up to 0.1 USDC on base-sepolia",
          description: "Route optimizer",
        },
      ]);
    });

    it("excludes upto options by default and when allowUptoScheme is false", async () => {
      expect(await filterByMaxPrice(resources, 1.0, wallet, ["base-sepolia"])).toEqual([]);
      expect(await formatSimplifiedResources(resources, ["base-sepolia"], wallet)).toEqual([]);
      expect(await filterByMaxPrice(resources, 1.0, wallet, ["base-sepolia"], false)).toEqual([]);
      expect(await formatSimplifiedResources(resources, ["base-sepolia"], wallet, false)).toEqual(
        [],
      );
    });

    it("excludes upto options on SVM wallets even when allowUptoScheme is true", async () => {
      const svmWallet = makeMockSvmWalletProvider();
      const svmResources = [
        {
          resource: "https://api.example.com/svm-upto",
          x402Version: 2,
          metadata: {
            description: "SVM upto route",
          },
          accepts: [
            {
              scheme: "upto",
              network: "solana-devnet",
              asset: SOLANA_DEVNET_USDC,
              amount: "100000",
            },
          ],
        },
      ];
      expect(await filterByMaxPrice(svmResources, 1.0, svmWallet, ["solana-devnet"], true)).toEqual(
        [],
      );
      expect(
        await formatSimplifiedResources(svmResources, ["solana-devnet"], svmWallet, true),
      ).toEqual([]);
    });
  });
});
