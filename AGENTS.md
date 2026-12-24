# Nino Chavez Gallery
> Volleyball action photography: about 20,000 photos at https://ninochavez.co/photography

SvelteKit 2, Svelte 5, Tailwind CSS 4, Supabase, Cloudflare Pages, Workers, R2 and Cloudflare Images. **A push to `main` deploys the site.** [DEPLOY.md](./DEPLOY.md) covers hosting, the three Workers, environment variables and what to do when a merge is not live. [README.md](./README.md) has the folder map.

```bash
npm run check && npm run build   # Before every commit. The deploy runs only the build, so it does not catch type errors
npm run dev
npm test                         # Playwright end-to-end tests
```

Rules a check can decide belong in a check: `scripts/check-source-rules.mjs` runs in the build. Before adding a rule here, ask whether it could go there.

## Data rules: read before touching the data model, queries or AI ingest

- **Sport, event, team and date are known facts, set on the album. Never guess them per photo.** `albums.sport` is the authority, and a trigger copies it to `photo_metadata.sport_type`. Enums come from `src/lib/ai/taxonomy.ts`; edit that file, then run `npx tsx scripts/taxonomy-gen.ts`.
- **Never identify a person from a photo.** No face recognition and no names assigned by AI; many athletes are minors. Finding someone works by jersey number within an album.
- **No leftovers.** The committed system reads as if the current design was always there. When you find a deprecated path still live, remove it as [DEPRECATED.md](./.agent-os/specs/vision-extraction-identity-vnext/DEPRECATED.md) says; never revive it. [NORTH-STAR-REDESIGN.md](./.agent-os/specs/vision-extraction-identity-vnext/NORTH-STAR-REDESIGN.md) is the contract; its opening banner lists the parts that no longer apply.
- **Leave out unprocessed photos:** add `.not('sharpness', 'is', null)` to any query whose photos or counts a visitor sees.
- **Know which Supabase client you hold:**

| Client | Key | Use |
|---|---|---|
| `supabaseServer` (`$lib/supabase/server`) | anon; row-level security applies | Load functions and API routes |
| `matviewClient()` (`$lib/supabase/server`), `createSupabaseAdminClient()` (`$lib/supabase/server-ssr`) | service_role; **bypasses row-level security** | Materialized views and privileged writes only |

Anything read through a service_role client must apply `excludeUnlisted()` by hand. Three public endpoints once exposed 13 private client albums because they did not. Browser code does not query Supabase; use a server load function. Query patterns: [supabase-integration.md](./.agent-os/guides/supabase-integration.md). Vector search: [embeddings-similarity-search.md](./.agent-os/guides/embeddings-similarity-search.md).

## Ask first

Get explicit approval before changing `.env*` files (never commit one), `svelte.config.js` or `database/`.

`database/` is the older SQL archive. New migrations go in `supabase/migrations/`; there is one database and it is production. Read DEPLOY.md "Database" before applying one, and the migration safety rule at the top of DEPRECATED.md before dropping or renaming anything. After the push, run `npm run db:schema` and commit `supabase/schema.sql` in the same PR. A drop waits until the code that stopped using the column is live, so its schema file follows in a second PR.

## Interface changes need a review receipt

**Any edit under `src/routes` or `src/lib/components`, or to another file in the gallery interface's `sourceRoots` in [`reader-contract.json`](reader-contract.json), fails the production build until you record a new receipt.** `npm run check` does not catch this. A merge without one sits undeployed.

1. Read `reader-contract.json` before changing interface copy or an AI caption prompt. Gallery copy helps a visitor find and act on a photo without exposing how search works.
2. Walk the changed screens in the built app.
3. Record the receipt in the same PR: `node tools/lib/encounter-audit.mjs --root=. --record-manual="gallery interface" --reviewed-by=... --method=... --scope="a|b"`. In the method, say who reviewed and what the walk did not cover.
4. Run the full `npm run build`.

Search captions are factual: one short sentence about visible numbers, colors, action and scene. No aesthetic filler, guessed identity, or uncertain detection stated as fact. Check real model output, not only the prompt.

## Components

- **Server code:** call functions directly; never `fetch('/api/...')` from a server file.
- **State:** a class with runes, as in `src/lib/stores/preferences.svelte.ts`. Not `svelte/store`.
- **Events:** `onclick={handler}`, not `on:click`. Call `event.stopPropagation()` in a control nested inside another clickable element ([EVENT_HANDLING.md](./docs/EVENT_HANDLING.md)).
- **Animation:** CSS only, from the utilities in `src/app.css`. No animation library.
- **Look:** [DESIGN.md](./DESIGN.md) for color, type and motion; [CODING_STANDARDS.md](./docs/CODING_STANDARDS.md) and [COMPONENT_PATTERNS.md](./docs/COMPONENT_PATTERNS.md) for code.

## Albums

Read [ENRICHMENT_WORKFLOW.md](./ENRICHMENT_WORKFLOW.md) before processing an album. It covers ingest, publishing and when publishing is part of the request. Album names: [ALBUM_NORMALIZATION_README.md](./scripts/ALBUM_NORMALIZATION_README.md).

**Every ingest command reads all three tokens from 1Password, even when `.env.local` already has them;** cached copies go stale. Put these in the command itself with `op read`:

- `OPENROUTER_API_KEY`: `op://Developer Secrets/OpenRouter photography/credential`
- `CF_ACCOUNT_ID`: `op://Developer Secrets/Cloudflare photography/account_id`
- `CF_IMAGES_API_TOKEN`: `op://Developer Secrets/Cloudflare photography/images_api_token`

## Local tools

- **Serving a build:** `node scripts/wrangler-pages-dev.mjs <cwd> [pages dev args]`, not `wrangler pages dev`. It passes `.env.local` through a private file and removes it on exit. Never put a secret in a command as `--binding KEY=value`: any process listing shows it, and that has leaked this project's credentials twice.
- **Browser:** use the `browse-tool` CLI, not a browser MCP. Read `/Users/nino/Workspace/dev/tools/browse-tool/README.md` fresh. `npx playwright test` stays the test runner.
- **Reports, audits and logs:** write them to `.temp/`, which git ignores, never to `src/` or the project root.

## Brand artwork

Create and revise logos, watermarks, apparel and reusable brand graphics in the private `nino-chavez/brand-assets` repository (`tools/brand-assets` in the workspace), after reading its `AGENTS.md`. If it is not checked out, get it first. This repo holds deployed copies of selected exports; record the library's export path and version when you update one.
