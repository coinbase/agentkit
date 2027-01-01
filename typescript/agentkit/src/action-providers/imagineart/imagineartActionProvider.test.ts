import { ImagineArtActionProvider } from "./imagineartActionProvider";
import { ImagineArtGenerateImageSchema } from "./schemas";

// Mocked contract tests: fetch is stubbed, no live ImagineArt generation runs.
describe("ImagineArtActionProvider", () => {
  const mockFetch = jest.fn();
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = mockFetch;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  const provider = () =>
    new ImagineArtActionProvider({ apiKey: "test-key", pollIntervalMs: 0, maxPollAttempts: 3 });
  const args = {
    prompt: "a pixel-art fox",
    model: "imagineart-2.0" as const,
    aspectRatio: "1:1" as const,
  };
  const jsonResponse = (body: unknown, ok = true, status = 200) => ({
    ok,
    status,
    headers: { get: () => null },
    text: async () => JSON.stringify(body),
  });
  const rawResponse = (text: string, ok: boolean, status: number, contentLength?: string) => ({
    ok,
    status,
    headers: {
      get: (name: string) => (name === "content-length" ? (contentLength ?? null) : null),
    },
    text: async () => text,
  });

  it("submits, polls, and returns image URLs", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ data: { id: "gen-1" } }, true, 202))
      .mockResolvedValueOnce(jsonResponse({ data: { status: "processing", images: [] } }))
      .mockResolvedValueOnce(
        jsonResponse({ data: { status: "completed", images: ["https://cdn.example/fox.png"] } }),
      );

    const result = JSON.parse(await provider().generateImage(args));

    expect(result).toEqual({
      success: true,
      generationId: "gen-1",
      model: "imagineart-2.0",
      imageUrls: ["https://cdn.example/fox.png"],
    });
    expect(mockFetch).toHaveBeenCalledWith(
      "https://api.imagine.art/v1/image/generate",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
        body: JSON.stringify({
          model: "imagineart-2.0",
          input: { prompt: "a pixel-art fox", aspect_ratio: "1:1" },
        }),
        redirect: "error",
        signal: expect.any(AbortSignal),
      }),
    );
    expect(mockFetch).toHaveBeenLastCalledWith(
      "https://api.imagine.art/v1/generations/gen-1/status",
      expect.objectContaining({ redirect: "error", signal: expect.any(AbortSignal) }),
    );
  });

  it("accepts image objects with a url field", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ id: "gen-2" }, true, 202))
      .mockResolvedValueOnce(
        jsonResponse({ data: { images: [{ url: "https://cdn.example/a.png" }] } }),
      );

    const result = JSON.parse(await provider().generateImage(args));
    expect(result.imageUrls).toEqual(["https://cdn.example/a.png"]);
  });

  it("returns an error when no API key is configured", async () => {
    delete process.env.IMAGINE_API_KEY;
    const result = JSON.parse(await new ImagineArtActionProvider().generateImage(args));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/IMAGINE_API_KEY/);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it("surfaces a submit failure", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ error: "insufficient balance" }, false, 402));
    const result = JSON.parse(await provider().generateImage(args));
    expect(result).toEqual({ success: false, error: "insufficient balance" });
  });

  it("surfaces a failed generation", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ data: { id: "gen-3" } }, true, 202))
      .mockResolvedValueOnce(
        jsonResponse({ data: { status: "failed", error: "content rejected" } }),
      );
    const result = JSON.parse(await provider().generateImage(args));
    expect(result.success).toBe(false);
    expect(result.error).toBe("content rejected");
  });

  it("times out when the generation never finishes", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ data: { id: "gen-4" } }, true, 202))
      .mockResolvedValue(jsonResponse({ data: { status: "processing", images: [] } }));
    const result = JSON.parse(await provider().generateImage(args));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Timed out/);
    expect(result.generationId).toBe("gen-4");
  });

  it("rejects a non-https base URL", () => {
    expect(
      () => new ImagineArtActionProvider({ apiKey: "k", baseUrl: "http://api.imagine.art/v1" }),
    ).toThrow(/https/);
    expect(() => new ImagineArtActionProvider({ apiKey: "k", baseUrl: "not a url" })).toThrow(
      /https/,
    );
  });

  it("surfaces the HTTP status for a non-JSON error body", async () => {
    mockFetch.mockResolvedValueOnce(rawResponse("<html>Bad Gateway</html>", false, 502));
    const result = JSON.parse(await provider().generateImage(args));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/502/);
  });

  it("refuses an oversized response", async () => {
    mockFetch.mockResolvedValueOnce(rawResponse("{}", true, 200, "2000000"));
    const result = JSON.parse(await provider().generateImage(args));
    expect(result.success).toBe(false);
    expect(result.error).toMatch(/too large/i);
  });

  it("URL-encodes the generation id in the status path", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ data: { id: "../admin?x=1" } }, true, 202))
      .mockResolvedValueOnce(
        jsonResponse({ data: { status: "completed", images: ["https://cdn.example/a.png"] } }),
      );
    const result = JSON.parse(await provider().generateImage(args));
    expect(result.success).toBe(true);
    expect(mockFetch).toHaveBeenLastCalledWith(
      "https://api.imagine.art/v1/generations/..%2Fadmin%3Fx%3D1/status",
      expect.anything(),
    );
  });

  it("drops non-https image URLs", async () => {
    mockFetch
      .mockResolvedValueOnce(jsonResponse({ data: { id: "gen-5" } }, true, 202))
      .mockResolvedValueOnce(
        jsonResponse({
          data: {
            status: "completed",
            images: ["http://cdn.example/a.png", "https://cdn.example/b.png", "not a url"],
          },
        }),
      );
    const result = JSON.parse(await provider().generateImage(args));
    expect(result.imageUrls).toEqual(["https://cdn.example/b.png"]);
  });

  it("sanitizes upstream error strings", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ error: "bad\u0000\u202Ething" }, false, 400));
    const result = JSON.parse(await provider().generateImage(args));
    expect(result.error).toBe("badthing");
  });

  it("handles malformed upstream shapes without throwing", async () => {
    mockFetch.mockResolvedValueOnce(jsonResponse({ data: { id: 42 } }, true, 202));
    const noId = JSON.parse(await provider().generateImage(args));
    expect(noId.success).toBe(false);
    expect(noId.error).toMatch(/generation id/);

    mockFetch
      .mockResolvedValueOnce(jsonResponse({ data: { id: "gen-6" } }, true, 202))
      .mockResolvedValueOnce(
        jsonResponse({ data: { status: "completed", images: "https://cdn.example/a.png" } }),
      );
    const badImages = JSON.parse(await provider().generateImage(args));
    expect(badImages.success).toBe(false);
    expect(badImages.error).toMatch(/without returning/);
  });

  it("strips unknown schema keys instead of rejecting them", () => {
    const parsed = ImagineArtGenerateImageSchema.parse({
      prompt: "a fox",
      model: null,
      aspectRatio: null,
      unexpected: true,
    });
    expect(parsed).toEqual({ prompt: "a fox", model: "imagineart-2.0", aspectRatio: "1:1" });
  });
});
