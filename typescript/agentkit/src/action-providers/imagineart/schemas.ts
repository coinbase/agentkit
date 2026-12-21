import { z } from "zod";

/**
 * Input schema for the ImagineArt generate image action.
 */
export const ImagineArtGenerateImageSchema = z
  .object({
    prompt: z.string().min(1).max(2000).describe("What to create, up to 2,000 characters"),
    model: z
      .enum(["imagineart-2.0", "imagineart-1.5-pro", "imagineart-1.5", "z-image-turbo"])
      .nullable()
      .transform(val => val ?? "imagineart-2.0")
      .describe("Image model to use (defaults to imagineart-2.0)"),
    aspectRatio: z
      .enum(["1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"])
      .nullable()
      .transform(val => val ?? "1:1")
      .describe("Aspect ratio of the image (defaults to 1:1, square suits NFT art)"),
  })
  .strict();
