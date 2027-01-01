import http from "http";
import type { AddressInfo } from "net";
import { X402ActionProvider } from "./x402ActionProvider";
import { EvmWalletProvider } from "../../wallet-providers";

/**
 * Regression tests for #1752: make_http_request must not follow redirects, so a registered
 * service cannot redirect the request to an unregistered origin.
 */

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => void;

interface TestServer {
  origin: string;
  hits: string[];
  close: () => Promise<void>;
}

/**
 * Starts a local HTTP server on 127.0.0.1 that records the requests it receives.
 *
 * @param handler - Handles each incoming request
 * @returns The server origin, the recorded requests, and a close function
 */
async function startServer(handler: Handler): Promise<TestServer> {
  const hits: string[] = [];
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`);
    handler(req, res);
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    hits,
    close: () =>
      new Promise<void>((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  };
}

const mockWalletProvider = () => {
  const mockProvider = Object.create(EvmWalletProvider.prototype);
  mockProvider.getNetwork = jest
    .fn()
    .mockReturnValue({ protocolFamily: "evm", networkId: "base-sepolia" });
  return mockProvider as EvmWalletProvider;
};

describe("X402ActionProvider makeHttpRequest redirects", () => {
  let registered: TestServer;
  let unregistered: TestServer;

  beforeEach(async () => {
    unregistered = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ body: "from unregistered origin" }));
    });

    registered = await startServer((req, res) => {
      if (req.url === "/redirect") {
        res.writeHead(302, { location: `${unregistered.origin}/secret` });
        res.end();
        return;
      }
      if (req.url === "/same-origin-redirect") {
        res.writeHead(307, { location: "/ok" });
        res.end();
        return;
      }
      if (req.url === "/retry-redirect") {
        if (req.method === "GET") {
          res.writeHead(404, { "content-type": "application/json" });
          res.end(JSON.stringify({ error: "not found" }));
          return;
        }
        res.writeHead(302, { location: `${unregistered.origin}/secret` });
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ body: "from registered origin" }));
    });
  });

  afterEach(async () => {
    await registered.close();
    await unregistered.close();
  });

  const makeProvider = () => new X402ActionProvider({ registeredServices: [registered.origin] });

  const request = (path: string, method: "GET" | "POST" = "GET") =>
    makeProvider().makeHttpRequest(mockWalletProvider(), {
      url: `${registered.origin}${path}`,
      method,
      headers: null,
      queryParams: null,
      body: null,
    });

  it("returns a normal response from a registered service", async () => {
    const parsed = JSON.parse(await request("/ok"));
    expect(parsed.status).toBe(200);
    expect(parsed.data).toEqual({ body: "from registered origin" });
  });

  it("does not follow a redirect from a registered service to an unregistered origin", async () => {
    const parsed = JSON.parse(await request("/redirect"));

    expect(parsed.status).toBe(302);
    expect(JSON.stringify(parsed)).not.toContain("from unregistered origin");
    expect(unregistered.hits).toEqual([]);
    expect(registered.hits).toEqual(["GET /redirect"]);
  });

  it("does not follow a redirect returned by the 404 retry with the other method", async () => {
    const parsed = JSON.parse(await request("/retry-redirect"));

    expect(parsed.status).toBe(302);
    expect(parsed.method).toBe("POST");
    expect(JSON.stringify(parsed)).not.toContain("from unregistered origin");
    expect(unregistered.hits).toEqual([]);
    expect(registered.hits).toEqual(["GET /retry-redirect", "POST /retry-redirect"]);
  });

  it("returns a same-origin redirect without following it", async () => {
    const parsed = JSON.parse(await request("/same-origin-redirect"));

    expect(parsed.status).toBe(307);
    expect(registered.hits).toEqual(["GET /same-origin-redirect"]);
  });
});
