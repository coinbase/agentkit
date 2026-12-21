import { z } from "zod";
import { ActionProvider } from "../actionProvider";
import { CreateAction } from "../actionDecorator";
import { ImagineArtGenerateImageSchema } from "./schemas";

const DEFAULT_BASE_URL = "https://api.imagine.art/v1";
const DEFAULT_POLL_INTERVAL_MS = 3000;
const DEFAULT_MAX_POLL_ATTEMPTS = 40;

/**
 * Configuration for the ImagineArt action provider.
 */
export interface ImagineArtActionProviderConfig {
  /** ImagineArt API key. Falls back to the IMAGINE_API_KEY environment variable. */
  apiKey?: string;
  /** API base URL. Defaults to https://api.imagine.art/v1 */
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
  if (typeof body.error === "string") return body.error;
  if (body.error?.message) return body.error.message;
  if (body.data?.error) return body.data.error;
  return `HTTP error! status: ${status}`;
};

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
    this.baseUrl = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, "");
    this.pollIntervalMs = config.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.maxPollAttempts = config.maxPollAttempts ?? DEFAULT_MAX_POLL_ATTEMPTS;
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

    let submitted: GenerationResponse;
    try {
      const response = await fetch(`${this.baseUrl}/image/generate`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: args.model,
          input: { prompt: args.prompt, aspect_ratio: args.aspectRatio },
        }),
      });
      submitted = (await response.json()) as GenerationResponse;
      if (!response.ok) {
        return JSON.stringify({ success: false, error: errorMessage(submitted, response.status) });
      }
    } catch (error) {
      return JSON.stringify({ success: false, error: `Request failed: ${String(error)}` });
    }

    const generationId = submitted.data?.id ?? submitted.id;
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
      let statusBody: GenerationResponse;
      try {
        const response = await fetch(`${this.baseUrl}/generations/${generationId}/status`, {
          headers,
        });
        statusBody = (await response.json()) as GenerationResponse;
        if (!response.ok) {
          return JSON.stringify({
            success: false,
            generationId,
            error: errorMessage(statusBody, response.status),
          });
        }
      } catch (error) {
        return JSON.stringify({
          success: false,
          generationId,
          error: `Request failed: ${String(error)}`,
        });
      }

      const status = (statusBody.data?.status ?? statusBody.status ?? "").toLowerCase();
      const imageUrls = (statusBody.data?.images ?? [])
        .map(image => (typeof image === "string" ? image : image.url))
        .filter((url): url is string => Boolean(url));

      if (imageUrls.length > 0) {
        return JSON.stringify({ success: true, generationId, model: args.model, imageUrls });
      }
      if (["failed", "error", "cancelled", "canceled"].includes(status)) {
        return JSON.stringify({
          success: false,
          generationId,
          error:
            errorMessage(statusBody, 200) === "HTTP error! status: 200"
              ? `Generation ${status}.`
              : errorMessage(statusBody, 200),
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
