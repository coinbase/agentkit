# ImagineArt Action Provider

Generates images from text prompts with the [ImagineArt API](https://docs.imagine.art/api/introduction), so an agent can create artwork (for example for an NFT collection) and pass the resulting image URL to a minting action. This covers the "Generate image, deploy NFT collection E2E" item in the repo WISHLIST: this provider handles the generate step, and the existing ERC-721 actions handle minting.

## Actions

- `generate_image`: Generate an image from a prompt and return its URL. Models: `imagineart-2.0` (default), `imagineart-1.5-pro`, `imagineart-1.5`, `z-image-turbo`. Aspect ratios: `1:1` (default), `16:9`, `9:16`, `4:3`, `3:4`, `3:2`, `2:3`.

## Usage

Get an API key from [platform.imagine.art](https://platform.imagine.art), then:

```typescript
import { imagineartActionProvider } from "@coinbase/agentkit";

// Reads IMAGINE_API_KEY from the environment, or pass { apiKey: "..." }
const provider = imagineartActionProvider();
```

Generation is asynchronous on the ImagineArt side (submit, then poll the status endpoint); the action polls until the image is ready and returns stringified JSON with `imageUrls`, or `success: false` with an error.
