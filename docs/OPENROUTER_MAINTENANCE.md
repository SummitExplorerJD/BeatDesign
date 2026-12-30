# OpenRouter validation and maintenance

Read the [integration guide](./OPENROUTER.md) and [provider boundary](./PROVIDERS.md) before updating the adapter. The branch adds no SQLite columns or tables. It reuses configuration, upload intents, generation history, project references and Assets. It also uses a disposable catalog cache. The baseline for this work was `796d89f`. Work on this branch does not imply an upstream merge, release or deployment.

## Reproduce the simulated checks

Use a disposable checkout containing the complete source under review, including new files. Install with the repository's pinned pnpm and Node versions. Keep it separate from the working installation, with no local keys, database, environment files or user media. Some database path tests rely on the checkout's default `data/` directory. Merely changing an environment variable in a live checkout is insufficient for those tests.

1. Verify the temporary checkout path. Start with an empty `data/` under that checkout. Check that `BEATDESIGN_DATA_DIR` is unset in this disposable shell and that no database override points at a shared workspace.
2. Run the following in the disposable checkout only. Inspect any schema prompt. Stop if it mentions existing data or destructive changes.

```sh
pnpm install --frozen-lockfile
pnpm db:setup
pnpm db:push
pnpm build
pnpm typecheck
pnpm i18n:check
pnpm test
pnpm test:e2e
git diff --check
```

The build prepares generated routes and translations. Do not hand-edit generated files. There is no dedicated lint script in this checkout. The whitespace check covers tracked diffs. Review new files separately.

The standard browser suite uses Playwright Chromium. On Windows with Edge installed, use this command in PowerShell in the same disposable checkout after building.

```powershell
$env:BEATDESIGN_E2E_CHANNEL = 'msedge'
pnpm test:e2e
```

The E2E launcher prepares its own empty temporary data root and runs the production UI and authenticated local MCP service on loopback ports 3042 and 3043. Leave both ports free. The launcher invokes the installed Drizzle CLI with Node so it does not depend on Windows command-shim execution. Do not reuse a live development server. The test token belongs only to these local fixtures.

### Focused regression cases

| Coverage | Evidence in this checkout |
| --- | --- |
| BeatAPI remains active, key isolation, verification before storage, balance and policy | [Configuration tests](../src/core/generation-providers/openrouter/config.integration.test.ts) and existing provider tests |
| Safe reads, rejected credentials, concurrency, redirects, HTTP 400/401/402/403/404/429/5xx, no paid replay | [HTTP fixtures](../src/core/generation-providers/openrouter/client.test.ts) |
| Added and missing models, metadata constraints, endpoint identity, last valid snapshot and normalized tariffs | [Catalog tests](../src/core/generation-providers/openrouter/catalog.test.ts) |
| Decimal amounts, unknown pricing, variant mismatches, monthly and project caps | [Budget tests](../src/core/generation-providers/openrouter/budget.test.ts) |
| Local image decoding, edited results, project ownership, stale/duplicate intents, pending reservations, MCP preparation and history | [Image integration](../src/core/generation-providers/openrouter/images.integration.test.ts) |
| Video status, backoff, restart in a separate process, guide images, upload fixtures, editing, upscaling and result retrieval | [Video integration](../src/core/generation-providers/openrouter/videos.integration.test.ts) |
| Favorites, visibility, settings and browser review | [Preferences](../src/core/generation-providers/preferences.integration.test.ts) and [Studio/Canvas browser cases](../tests/e2e/openrouter.spec.ts) |
| MCP startup and shared state | [stdio probe](../src/mcp/stdio-probe.test.ts), [foreign working directory](../src/mcp/cwd-independence.test.ts) and [browser integration](../tests/e2e/workspace.spec.ts) |

For a focused startup check run `node --import tsx --test --test-concurrency=1 src/mcp/stdio-probe.test.ts src/mcp/cwd-independence.test.ts` from the disposable repository root. The stdio probe reports the method on timeout. Keep Windows at the default single test worker when diagnosing slow cold starts. Record whether build and browser tests were competing for resources. Retrying a single test is distinct from passing the full suite.

### What simulation establishes

Simulated responses exercise validation, request shapes, intent admission, local persistence, polling, budget decisions, model selection and recovery. Browser scenarios use actual local UI and MCP processes with controlled fixtures. They do not certify the terms of an account, endpoint availability, generated content, remote codec acceptance or the accuracy of a real invoice.

No real generation or upload is part of this procedure. A separate authorized live check would need a dedicated test credential, explicit cost and input approval, non-sensitive test media and a controlled bucket for MP4 or MP3 inputs. Compare the exact endpoint and recorded remote ID against provider activity. Check content retrieval, result playback, actual charges and deletion of temporary public objects. Do not retry a paid request whose outcome is uncertain.

## Final regression run for this branch

On 2026-12-29 the working tree based on `796d89f` was tested on Windows with Node 22.16.0 and pnpm 10.32.1. Dependencies were already installed. The suite ran in a disposable source copy with its own SQLite database and the default Windows test concurrency. Browser tests used a production build, Edge and separate temporary data roots.

| Check | Observed result |
| --- | --- |
| `pnpm test` | 456 passed, no failures or skips. The stdio probe finished in 7.87 seconds and foreign-directory startup in 8.80 seconds. Neither timeout was increased. |
| `pnpm test:e2e` with Edge | 24 passed including 10 OpenRouter cases. The same 24 cases also passed with a temporary Playwright configuration. |
| `pnpm typecheck`, `pnpm build`, `git diff --check` | Passed |
| `pnpm i18n:check` | 828 keys each for English, Chinese and Japanese |

The earlier parallel run exposed startup timing sensitivity under contention. This run establishes the result with the Windows default. The release checklist, fresh installation, live provider calls, upstream integration and deployment are separate activities.

## Integrating an upstream update

1. Record the current branch, base revision and working tree with `git status --short --branch` and `git rev-parse HEAD`. Preserve all uncommitted and untracked feature files in an approved private backup. A tracked diff alone misses newly added files.
2. Stop UI and MCP writers before making a consistent backup of the entire data root, including the installation key, database and project-owned media. Store the backup securely outside Git. Verify restore in an isolated directory.
3. When an upstream update is authorized, fetch its history without pushing or modifying the upstream repository. Compare the chosen upstream revision with the recorded base. Use a separate review branch or isolated checkout. Keep the feature branch and main working tree intact until the integration has been accepted.
4. Review provider registration, the canonical BeatAPI registry, model and Asset contracts, precheck/intent binding, transaction boundaries, storage helpers, local API trust checks, polling, MCP tools and translations. Integrate upstream schema changes separately against disposable data. Do not run an unreviewed schema push against the usual installation.
5. Rebuild generated resources, repeat the tests above and inspect the diff for credentials, environment files, SQLite data, generated media and changes to dependency locks. Confirm that BeatAPI jobs retain their original provider and that existing project Assets remain accessible. Commit, publish or deploy only under separate authorization.

## Rollback without deleting project data

- For an immediate operational rollback, select BeatAPI as the default and stop submitting OpenRouter work. Inspect pending and uncertain jobs in Usage and at the provider. Pausing local tracking does not cancel billing. Finish downloads before returning to a version without OpenRouter polling.
- For a code rollback, stop the UI and MCP services, preserve a current full backup and the feature source, then build the previously recorded revision in a separate checkout. Test it on a **copy** of the data root. No reverse schema migration is needed for this adapter. Never point two application versions at the same live SQLite file.
- Existing local Assets should remain accessible through the original project services. Older versions may not understand namespaced history, pricing metadata or pending jobs. Reopen a current feature checkout to inspect them. Keep the original data and installation key together. Do not reset the database or use a cleanup command to remove workspace files.
- Choosing BeatAPI or switching code does not revoke the OpenRouter credential or erase encrypted settings. If retiring the integration, revoke the key at its issuer and review public bucket retention separately. Restore the pre-update backup only with explicit approval after accounting for newer edits and generations.
