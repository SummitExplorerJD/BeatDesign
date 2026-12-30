# OpenRouter in BeatDesign

This guide describes the source branch `feature/openrouter-provider`. Its automated checks use simulated provider responses. A model listed here is a coverage target, not a guarantee of availability, pricing, quality or account access. The current workspace catalog determines what can be selected.

## First use

1. Open **Connections → OpenRouter** in the workspace header. Paste a separate OpenRouter key into **Verify and save**. The server checks it using `GET /key` before replacing the stored value. A failed replacement preserves the working key. **Test connection** checks the saved key. The UI receives a configured flag. **Check credit balance** is an optional, read-only account query.
2. Refresh the image and video catalogs. Select a model under **Models**. Choose an image endpoint explicitly. A missing favorite or default requires a user choice. [Preferences](./GENERATION_PREFERENCES.md) explain default providers, hidden models and saved controls.
3. Set optional monthly, project or per-request limits in **Usage**. Read [how reservations work](./OPENROUTER_COSTS.md) before enabling caps. An unknown charge blocks a capped request. A balance read does not change the budget.
4. Import local Assets into the intended project. Choose **OpenRouter** from the Studio or Canvas header and close the picker. Select **Images** or **Videos** below, check **Settings and references**, then press the orange arrow to **Review request**. The final confirmation may incur a charge. Changing the request requires another review.
5. Find the result in project history and Assets. Use the resulting Asset in Canvas or the Editor. Existing Timeline clips keep their selected Asset. A new generation does not replace an existing take.

BeatAPI remains the initial provider. Its native tools, analysis and AI redo retain their existing behavior. Local editing, import and export need no provider key. Selecting OpenRouter does not redirect a BeatAPI job. Neither service automatically falls back to the other.

Use the chevron at the top right of the composer to minimize it without losing your draft. Expand it again from the compact bar. In Canvas, the bar sits above the zoom controls.

### Canvas nodes

Open **+** to choose a task. Both the sidebar and the floating Image / Video menu use the active provider for new drafts. Creating a node is local. Check the endpoint and inputs before reviewing a request.

![Canvas node menu with OpenRouter selected](images/canvas-node-menu.png)

| Action | What to select |
| --- | --- |
| Generate image or video | Start with an empty selection or select compatible local assets. |
| Edit image | Choose an image, then an image endpoint with reference support. |
| Edit or upscale video | Use OpenRouter and one compatible project MP4. |
| Analyze video | Use BeatAPI with a video reference. |
| Continue from last frame | Select one video. Canvas saves its last frame as a local image and connects it to a new video draft. |
| Import | Choose local images, videos or audio. Music, speech and effects share the audio asset type. |
| Results and versions | Reinsert existing project assets. Generation outputs come from actual jobs. |
| Add to timeline | Select video or audio to add clips to the project timeline and create or update its Canvas node. |

Drag the output port of an asset onto the left half of a generation node, or release it on empty space and choose Image or Video. A generation used as input needs a concrete output. Selecting a saved OpenRouter draft restores its model, prompt and linked references. Check the provider-specific settings before submitting. The graph does not execute automatically.

| Studio with a simulated endpoint | Canvas with the composer minimized |
| --- | --- |
| ![OpenRouter image controls in Studio](images/openrouter-studio.jpg) | ![Canvas with the zoom controls visible](images/openrouter-canvas.jpg) |

## Request and storage boundaries

| Stage | Code and responsibility |
| --- | --- |
| Registration | [Provider configuration](../src/config/generation-providers.ts) registers [OpenRouter](../src/core/generation-providers/openrouter-provider.ts) alongside BeatAPI. Server-only functions own credentials and adapter creation. |
| Discovery | [Catalog service](../src/core/generation-providers/openrouter/catalog.ts) reads the public image and video catalogs. [Capabilities](../src/core/generation-providers/openrouter/capabilities.ts) normalize metadata, compatibility decisions and prices. |
| Preparation | [Shared preflight](../src/core/generation-providers/submit.ts) validates the active project, logical ID, prompt, settings and references. [Image](../src/core/generation-providers/openrouter/prepare-image.ts) and [video](../src/core/generation-providers/openrouter/prepare-video.ts) preparation read the selected local files. |
| Confirmation | A one-use UI intent binds request data, file hashes, rates and applicable endpoint or storage settings. [Admission](../src/core/effects/submit-generation.ts) checks the intent. [Recording](../src/core/effects/record-generation.ts) checks caps and writes the pending reservation in a SQLite transaction before provider submission. |
| Delivery | The [adapter](../src/core/adapters/openrouter-adapter.ts) uses the fixed [HTTP client](../src/core/generation-providers/openrouter/client.ts). Image output is decoded locally. [Video jobs](../src/core/generation-providers/openrouter/video-jobs.ts) validate the remote ID and poll and download paths. |
| Results | The existing generation history stores model identity, operation, status, estimates, reported usage and available remote IDs. [Output storage](../src/core/effects/output-storage.ts) links durable local Assets. The logical ID and provider metadata identify the model. A negative numeric effect ID only accommodates the legacy table. |
| MCP | [Review tools](../src/mcp/generation-review.ts) discover, validate and estimate. Paste the returned `draft` JSON in the matching project and operation. The UI performs a fresh review. Agents cannot confirm a paid OpenRouter request. See [the MCP procedure](./MCP.md#openrouter-review-from-mcp). |

The fixed API base is `https://openrouter.ai/api/v1`. Public reads use `GET /images/models`, `GET /videos/models` and lazy `GET /images/models/{author}/{slug}/endpoints`. Credential checks and balance reads use `/key` and `/credits`. The adapter sends one `POST /images` or `POST /videos`. A video job uses `GET /videos/{id}` and `GET /videos/{id}/content`. The generic chat catalog and alternate generation endpoints are unnecessary for this path.

The workspace stores `OPENROUTER_API_KEY` in encrypted SQLite configuration alongside the separate BeatAPI and storage secrets. The installation key normally resides at `data/.workspace-key`. Protect the data directory and its backups. Never put keys in prompts, model parameters, MCP drafts, logs or source files. Restart separately running MCP processes after changing credentials or catalog policy to clear their process-local configuration caches.

## Dynamic catalog

The default lifetime is 24 hours, configurable from 1 to 168 hours. Automatic refresh happens on catalog access. Manual refresh is available with automatic refresh disabled. Validated snapshots live under `<data root>/cache/openrouter/v1`. The data root defaults to `data/` or follows `BEATDESIGN_DATA_DIR`. Reads share in-flight work per cache path. A failed refresh retains the previous valid snapshot. Expired data can be inspected but cannot authorize new work. A malformed or incomplete catalog may require another refresh.

The stable forms are `openrouter:image:author/slug` and `openrouter:video:author/slug`. Existing BeatAPI identifiers remain unchanged. A model missing from a successful refresh retains its metadata and a missing timestamp. A transient request error does not mark the model as removed. Existing jobs use their recorded identity. The local defaults file seeds preferences and identifies the two special video contracts. It does not enumerate every available model.

## Capability matrix

| Target or operation | Supported path under the matching contract | Limits or unknowns |
| --- | --- | --- |
| `black-forest-labs/flux.2-klein-4b` | Initial image choice. Text and image references where advertised | Per-image and megapixel components can require exact dimensions |
| `google/gemini-nano-banana-3` | Raster image endpoint and supported controls | Output tokens may be unknown until completion |
| `openai/gpt-image-2.6-sunburst` | Raster generation and instruction edits on compatible endpoints | Input and output token counts can prevent an estimate |
| `black-forest-labs/flux-3-1-image` | Endpoint-specific quality and resolution | A variant must match unambiguously |
| `alibaba/wan-3.0` | Initial video choice. Text, frames or general references as advertised | Extra input-video charges can leave the total unknown |
| `bytedance/seedance-2.0-mini`, `bytedance/seedance-2.6-flash`, `bytedance/seedance-2.6` | Video generation when duration and resolution contracts match | Reference modes and audio vary. Token tariffs alone do not determine a total |
| `runway/aleph-2` | Initial edit choice. One source MP4, instructions and optional supported guide frames | Dedicated input contract, minimum charge and duration checks |
| `black-forest-labs/flux-video-upscale` | Initial upscale choice. One MP4, scale factor and creativity | Dedicated source limits. No prompt. Output pixel count is estimated |
| Other discovered entries | Automatically eligible when the implemented contract matches | Missing required modalities, unsupported formats or unfamiliar tasks remain disabled or pending |

These examples describe fixture coverage and previously inspected public metadata. Actual model support requires a current compatible catalog and, for images, a usable provider tag. The integration tests use representative schemas. They do not certify every listed option for every model.

- **Images.** The allowed controls are aspect ratio, resolution, quality, background, PNG/JPEG/WebP format, compression, seed, number of results and negative prompt when advertised. A request pins one provider tag and disables endpoint fallback. References are submitted as images. Styling and background changes can be requested through instructions. There is no separate style-weight, mask, dedicated background-removal or vector/SVG workflow. A vector-only endpoint is incompatible. Local limits include 25 MiB per file, 48 MiB per batch and at most 10 results. Endpoint limits can be lower.
- **Video.** The generator supports advertised duration, resolution, aspect ratio, seed, audio flag, reference images, first/last frames and supported source media. It does not forward arbitrary passthrough fields or video negative prompts. General references and guide frames use distinct modes. Edits and upscaling use explicit mappings. See [input limits, storage and recovery](./OPENROUTER_VIDEO.md).
- **Storage.** Images use inline data after confirmation. MP4 and MP3 references require a configured public HTTPS R2/S3-compatible destination. Uploaded copies may remain publicly reachable after failure. Manage retention in the bucket. Text-only generation and local project work do not require a bucket. Results return to local project storage before reuse.
- **Costs.** [Quote calculation](../src/core/generation-providers/openrouter/pricing.ts) and [admission](../src/core/generation-providers/openrouter/budget.ts) use integer trillionths of USD. Explicit cent rates are converted before calculation. Unknown units, unsupported precision and ambiguous combinations do not imply a free request. Costs from other clients are outside this ledger. [Spending controls](./OPENROUTER_COSTS.md) document the UTC month, project totals and pending reservations.

## Failures and recovery

| Symptom | Action |
| --- | --- |
| 400 or 404 | Check the logical ID, input constraints and endpoint. Refresh the catalog. An unavailable job or file may require checking provider activity. |
| 401 or 403 | Test the key and check its permissions. A refused credit lookup does not invalidate a working generation key. |
| 402 or local budget rejection | Check the provider balance or the applicable local cap and outstanding work. No automatic provider substitution occurs. |
| 429, network error or 5xx | Safe reads have bounded retry and backoff. Video polling respects delayed retries. Paid submissions are never replayed automatically. |
| Ambiguous submission | Check provider activity before submitting again. A crash before saving a remote ID can leave a local reservation without a recoverable job. There is no automatic reconciliation of this case. |
| Paused or interrupted video | Resume local tracking. The server resumes eligible saved jobs on its first request after restart. Local pause does not cancel provider billing. Expired content, redirects and unsupported download URLs may prevent recovery. |

## Extending the integration

For a newly discovered model, inspect the normalized modalities, required inputs, output parameters, variants and endpoint prices. If the contract already matches, refresh and test without editing the seed list. For a new contract, add representative fixtures first. Update capability classification, parameter validation, request mapping and the price calculation together. Keep unsupported fields disabled. Test missing and retired models, unknown prices and no automatic substitution. Edit [initial preferences](../src/config/openrouter-defaults.ts) only when intentionally changing the initial selection.

For a new provider, implement the [provider contract](../src/core/generation-providers/contracts.ts) and register it through [the source extension point](../src/config/generation-providers.ts). Keep the credential service, upstream mappings, readiness checks and job transport server-side. Use provider-specific ID namespaces, review and spending policy. The current OpenRouter UI, budget rules, MCP filters and polling recovery are provider-specific. Registration alone does not enable another provider on those surfaces. Reuse the project and Asset services and add isolation and regression tests for existing providers.

See [validation, upstream updates and rollback](./OPENROUTER_MAINTENANCE.md).
