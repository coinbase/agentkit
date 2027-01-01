import { z } from "zod";
import { sanitizeOnchainMetadata } from "../../utils";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { ImagineArtGenerateImageSchema } from "./schemas";

const DEFAULT_BASE_URL = "https://api.imagine.art/v1";
const DEFAULT_POLL_INTERVAL_MS = 3000;
const DEFAULT_MAX_POLL_ATTEMPTS = 40;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_ERROR_LENGTH = 500;
const MAX_GENERATION_ID_LENGTH = 200;

/**
 * Configuration for the ImagineArt action provider.
 */
export interface ImagineArtActionProviderConfig {
  /** ImagineArt API key. Falls back to the IMAGINE_API_KEY environment variable. */
  apiKey?: string;
  /** API base URL, must use https://. Defaults to https://api.imagine.art/v1 */
  baseUrl?: string;
  /** Delay between generation status polls, in milliseconds. */
  pollIntervalMs?: number;
  /** Maximum number of generation status polls before giving up. */
  maxPollAttempts?: number;
}

interface GenerationResponse {
  id?: string;
  status?: string;
  data?: {
    id?: string;
    status?: string;
    images?: Array<string | { url?: string }>;
    error?: string;
  };
  error?: string | { message?: string };
}

const errorMessage = (body: GenerationResponse, status: number): string => {
  const raw =
    typeof body.error === "string" ? body.error : (body.error?.message ?? body.data?.error);
  return typeof raw === "string" && raw
    ? sanitizeOnchainMetadata(raw, MAX_ERROR_LENGTH)
    : `HTTP error! status: ${status}`;
};

/**
 * Reads a response body as JSON, refusing bodies over the size cap so a
 * malformed or hostile upstream cannot flood the agent with output.
 * Returns an error string instead of throwing on oversized or non-JSON
 * bodies, so callers can still surface the HTTP status.
 */
const readGenerationResponse = async (
  response: Response,
): Promise<{ body?: GenerationResponse; error?: string }> => {
  const declaredLength = Number(response.headers?.get?.("content-length"));
  if (declaredLength > MAX_RESPONSE_BYTES) {
    return { error: `ImagineArt response too large (over ${MAX_RESPONSE_BYTES} bytes).` };
  }
  let text: string;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    text = "";
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        return { error: `ImagineArt response too large (over ${MAX_RESPONSE_BYTES} bytes).` };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
  } else {
    text = await response.text();
    if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) {
      return { error: `ImagineArt response too large (over ${MAX_RESPONSE_BYTES} bytes).` };
    }
  }
  try {
    return { body: JSON.parse(text) as GenerationResponse };
  } catch {
    return { error: "ImagineArt returned a non-JSON response." };
  }
};

type ApiResult = { body: GenerationResponse } | { error: string };

/**
 * ImagineArtActionProvider generates images from text prompts with the
 * ImagineArt API, so an agent can create artwork (for example for an NFT
 * collection) and hand the resulting image URL to a minting action.
 */
export class ImagineArtActionProvider extends ActionProvider {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly pollIntervalMs: number;
  private readonly maxPollAttempts: number;

  /**
   * Constructs a new ImagineArtActionProvider.
   *
   * @param config - Optional configuration; the API key falls back to IMAGINE_API_KEY.
   */
  constructor(config: ImagineArtActionProviderConfig = {}) {
    super("imagineart", []);
    this.apiKey = config.apiKey ?? process.env.IMAGINE_API_KEY;
    const baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    let parsedBaseUrl: URL;
    try {
      parsedBaseUrl = new URL(baseUrl);
    } catch {
      throw new Error(`ImagineArt baseUrl must be a valid https:// URL, got: ${baseUrl}`);
    }
    if (parsedBaseUrl.protocol !== "https:") {
      throw new Error(`ImagineArt baseUrl must use https://, got: ${baseUrl}`);
    }
    this.baseUrl = baseUrl;
    this.pollIntervalMs = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxPollAttempts = config.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
  }

  private async request(path: string, init: RequestInit): Promise<ApiResult> {
    let response: Response;
    try {
      response = await fetch(`${this.baseUrl}${path}`, {
        ...init,
        // The bearer key goes on every request, so never follow a redirect
        // to another origin, and never hang indefinitely on one call.
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (error) {
      return {
        error: `Request failed: ${sanitizeOnchainMetadata(String(error), MAX_ERROR_LENGTH)}`,
      };
    }
    let body: GenerationResponse | undefined;
    let error: string | undefined;
    try {
      ({ body, error } = await readGenerationResponse(response));
    } catch (readError) {
      return {
        error: `Request failed: ${sanitizeOnchainMetadata(String(readError), MAX_ERROR_LENGTH)}`,
      };
    }
    if (!response.ok) {
      return {
        error: body
          ? errorMessage(body, response.status)
          : `HTTP error! status: ${response.status}`,
      };
    }
    if (!body) {
      return { error: error ?? "ImagineArt returned an empty response." };
    }
    return { body };
  }

  /**
   * Generates an image from a text prompt and waits for it to finish.
   *
   * @param args - The arguments for the action.
   * @returns Stringified JSON with the generated image URLs, or an error.
   */
  @CreateAction({
    name: "generate_image",
    description: `Generate an image from a text prompt with ImagineArt and return its URL.

Inputs:
- prompt: What to create (up to 2,000 characters)
- model: imagineart-2.0 (default), imagineart-1.5-pro, imagineart-1.5, or z-image-turbo
- aspectRatio: 1:1 (default), 16:9, 9:16, 4:3, 3:4, 3:2, or 2:3

The returned image URL can be used as NFT artwork metadata or passed to a minting action.
Generation is asynchronous on the ImagineArt side; this action polls until the image is ready.`,
    schema: ImagineArtGenerateImageSchema,
  })
  async generateImage(args: z.infer<typeof ImagineArtGenerateImageSchema>): Promise<string> {
    if (!this.apiKey) {
      return JSON.stringify({
        success: false,
        error: "ImagineArt API key not configured. Pass apiKey or set IMAGINE_API_KEY.",
      });
    }
    const headers = {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
    };

    const submitted = await this.request("/image/generate", {
      method: "POST",
      headers,
      body: JSON.stringify({
        model: args.model,
        input: { prompt: args.prompt, aspect_ratio: args.aspectRatio },
      }),
    });
    if ("error" in submitted) {
      return JSON.stringify({ success: false, error: submitted.error });
    }

    const rawGenerationId = submitted.body.data?.id ?? submitted.body.id;
    const generationId =
      typeof rawGenerationId === "string"
        ? sanitizeOnchainMetadata(rawGenerationId, MAX_GENERATION_ID_LENGTH)
        : "";
    if (!generationId) {
      return JSON.stringify({
        success: false,
        error: "ImagineArt did not return a generation id.",
      });
    }

    for (let attempt = 0; attempt < this.maxPollAttempts; attempt++) {
      if (attempt > 0 && this.pollIntervalMs > 0) {
        await new Promise(resolve => setTimeout(resolve, this.pollIntervalMs));
      }
      const statusResult = await this.request(
        `/generations/${encodeURIComponent(generationId)}/status`,
        { headers },
      );
      if ("error" in statusResult) {
        return JSON.stringify({ success: false, generationId, error: statusResult.error });
      }
      const statusBody = statusResult.body;

      const status = (statusBody.data?.status ?? statusBody.status ?? "").toLowerCase();
      const images = statusBody.data?.images;
      const imageUrls = (Array.isArray(images) ? images : [])
        .map(image => (typeof image === "string" ? image : image.url))
        .filter((url): url is string => {
          if (!url) return false;
          try {
            return new URL(url).protocol === "https:";
          } catch {
            return false;
          }
        });

      if (imageUrls.length > 0) {
        return JSON.stringify({ success: true, generationId, model: args.model, imageUrls });
      }
      if (["failed", "error", "cancelled", "canceled"].includes(status)) {
        const message = errorMessage(statusBody, 200);
        return JSON.stringify({
          success: false,
          generationId,
          error: message === "HTTP error! status: 200" ? `Generation ${status}.` : message,
        });
      }
      if (["completed", "complete", "succeeded", "success"].includes(status)) {
        return JSON.stringify({
          success: false,
          generationId,
          error: "Generation completed without returning any image URL.",
        });
      }
    }

    return JSON.stringify({
      success: false,
      generationId,
      error: `Timed out waiting for generation after ${this.maxPollAttempts} status checks.`,
    });
  }

  /**
   * Image generation is network-independent.
   *
   * @returns Always true.
   */
  supportsNetwork = () => true;
}

export const imagineartActionProvider = (config: ImagineArtActionProviderConfig = {}) =>
  new ImagineArtActionProvider(config);
