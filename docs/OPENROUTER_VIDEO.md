# OpenRouter video generation

## Using Studio and Canvas

Connect OpenRouter in API settings and refresh the catalog. Import references into the current project's Assets. Open **OpenRouter videos** in Studio or Canvas and choose an operation. For generation, select a model, duration and resolution. Optional controls follow the cached catalog. Wan 3.0 is the initial choice when present. BeatAPI remains the workspace default.

For generation, select first and/or last frames or use general references. The two modes are mutually exclusive because OpenRouter gives frames precedence. For frames, the selected order corresponds to the first and last positions. For general references the adapter sends images first, then audio and video in selection order. The local request limit is 20 references. Individual endpoints may impose stricter limits.

| Input | Transfer after paid confirmation | Local guard |
| --- | --- | --- |
| Text | JSON prompt | Shared prompt validation |
| PNG, JPEG, WebP | Inline image data URL | 25 MiB each, 48 MiB total |
| MP4, MP3 | Public HTTPS via the selected custom R2/S3 storage | 100 MiB combined |
| Result | First unsigned OpenRouter content URL with server-side authorization | One MP4, 100 MiB |

An MP4 or MP3 reference requires the user's own public R2/S3 bucket. Uploaded copies can remain public even if the provider rejects the request. Remove them from the bucket once the provider has finished using them. No upload occurs during selection or precheck. BeatAPI Files is never substituted. Local header checks do not guarantee codec, duration or endpoint acceptance.

Review the settings before confirming. A matching per-second rate yields an estimate when no extra charges need to be inferred. Token pricing, input video for general generation and ambiguous rates display an unknown total. [Local spending limits](./OPENROUTER_COSTS.md) include pending tasks and block unknown estimates when a cap applies.

## Editing and upscaling

Both operations require exactly one local project MP4 as the source. Precheck inspects the selected file with Mediabunny, validates the model's current catalog entry and computes a provisional USD estimate. Confirmation repeats validation and binds the source bytes, parameters, storage destination and rate snapshot to a single intent. Each operation keeps its own draft. The result becomes a separate Asset. Existing Canvas nodes and Timeline clips keep their original references.

| Operation | Inputs and limits | Request mapping |
| --- | --- | --- |
| Edit video · `runway/aleph-2` | Instructions, 2–30 seconds, up to 30 fps, optional advertised aspect ratio, seed and first/last guide frames | One video in `input_references`, text in `prompt`, optional images in `frame_images` |
| Upscale video · `black-forest-labs/flux-video-upscale` | Up to 60 seconds, 30 fps and 3,686,400 input pixels per frame. Choose Precise (1–3×) or Creative (1–5×) | One video in `input_references`, numeric `upscale_factor` and `creativity` (0 or 1). No prompt |

The two dedicated models advertise no task selector. The adapter omits `task`, duration, resolution and audio options for these models. It disables the corresponding operation if the expected catalog contract disappears. Additional models with other edit contracts need their own mapping. Arbitrary provider options and timestamped keyframes are outside the current controls.

For Aleph the estimated output length equals source length, subject to the published minimum charge. For FLUX the estimate multiplies output megapixels (source pixel count times the squared factor, capped at 13.75 MP) by source seconds and the selected mode's published rate. The server converts cents to USD and calculates with integer trillionths of USD. Frame rounding and actual output dimensions can affect settlement. The provider may reserve a higher amount. Missing or unfamiliar pricing yields an unknown estimate. The local fps check uses the average video packet rate.

See the [Runway input requirements](https://docs.dev.runwayml.com/assets/inputs/), [Aleph 2 model](https://openrouter.ai/runway/aleph-2), [FLUX Video Upscale model](https://openrouter.ai/black-forest-labs/flux-video-upscale) and [Black Forest Labs V2 limits](https://docs.bfl.ai/api-reference/models/upscale-a-video-with-flux-3-v2).

## Task lifecycle

A one-use intent binds the request, reference hashes, destination and published rates. Only an admitted UI request can run the upload closure and send a single paid POST. The adapter never replays an ambiguous submission. Check OpenRouter activity before trying again, including after a crash between remote acceptance and saving the job ID.

The existing generation history stores the logical model, provider, remote ID, validated polling URL and normalized state. The server resumes eligible jobs on its first request after restart. Polling uses a 30-second interval with a database claim and backoff for temporary errors. Local pause stops future checks. A request already in flight can finish. Pausing does not cancel remote work or billing. Results may expire while paused.

Only the configured OpenRouter origin and matching job paths are accepted. Redirects and signed download URLs are excluded. Completed media is saved to project storage and linked as an output Asset before success is reported. Remote cancellation, failure, expiration and local retrieval errors have separate messages. The latest jobs appear in the project history window. A retired model can finish an existing job without catalog lookup.

## Verification

Run `node --import tsx --test src/core/generation-providers/openrouter/videos.integration.test.ts` from the repository root. The tests initialize a temporary SQLite database, simulate paid requests, intercept uploads and recover a job in another process. Browser scenarios live in `tests/e2e/openrouter.spec.ts`. Live generation, public bucket delivery, codec compatibility and billing require separate validation with explicit authorization.

The implementation uses the [video guide](https://openrouter.ai/docs/guides/overview/multimodal/video-generation), [reference URL rules](https://openrouter.ai/docs/api_reference/videos) and [public model catalog](https://openrouter.ai/api/v1/videos/models). Editing and upscaling tests use simulated submissions and output bytes. They verify request shapes, ownership and task handling. They cannot establish visual quality, provider acceptance of a particular guide combination or actual billing.
