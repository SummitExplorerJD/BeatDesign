# OpenRouter spending controls

Open **API configuration → Usage**. Monthly and per-request limits apply to OpenRouter across the workspace. Select a project to set its lifetime limit. Use decimal USD with up to 12 fractional digits. An empty field disables that limit. Zero is a real cap. Save changes explicitly. Reload discards unsaved edits and refreshes history. Concurrent changes require reloading the saved limits.

Each request still requires the normal generation review. The extra confirmation setting also requires an explicit acknowledgement of the possible charge. Review uses the local catalog snapshot. Refresh an expired catalog before reviewing again.

## How estimates work

- The server reads the selected [image endpoint](https://openrouter.ai/docs/guides/overview/multimodal/image-generation) and its USD rates. It matches the quality and resolution variant, counts outputs and input references, and uses megapixels when dimensions are known. Per-result estimates divide the total, including shared charges, by the requested number of results.
- [Video prices](https://openrouter.ai/docs/guides/overview/multimodal/video-generation) use the selected model's rate keys. Explicit cent rates are divided by 100. Supported rates include duration, resolution, explicit audio variants, reference images, editing minimums and megapixel-seconds for upscaling.
- Token and video-token prices alone cannot predict the number of billable tokens. Missing dimensions, ambiguous combinations, unrecognized units and unsupported input charges can also leave the total unknown. A request with an unknown estimate requires all applicable caps to be disabled.
- The estimate is a local admission check. The provider can report a different final charge. Requests from other applications are outside this history.

## Reservations and history

The server checks the current settings and inserts the pending generation in a single SQLite transaction before uploading references or submitting work. No second ledger or schema migration is required. Pausing local video tracking does not release the reservation. Pending work from earlier months also counts while outstanding. An uncertain submission retains its reservation. A definite rejection without a reported charge releases it.

A reported charge takes precedence once settled. A successful task with no reported amount counts at its estimate. Unknown settled costs block applicable aggregate limits when neither value exists. The monthly window uses the UTC submission date. The project limit spans all months. Deleting a project can detach its existing history under the workspace foreign key rules.

Filter the history by project, provider, model, operation or UTC day. Expand a row for task identifiers and reported usage. Reported and reserved subtotals are separate and can overlap while a job is pending. Budget admission counts the larger of the pending estimate and the interim cost once. BeatAPI entries do not consume OpenRouter limits. The view excludes prompts, reference URLs and credentials.

Validation uses simulated provider responses and isolated local databases. No comparison with a paid invoice has been performed.
