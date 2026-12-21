import { ImagineArtActionProvider } from "./imagineartActionProvider";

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
    json: async () => body,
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
      }),
    );
    expect(mockFetch).toHaveBeenLastCalledWith(
      "https://api.imagine.art/v1/generations/gen-1/status",
      expect.anything(),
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
});
