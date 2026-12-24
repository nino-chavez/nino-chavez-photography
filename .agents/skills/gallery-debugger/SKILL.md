---
name: gallery-debugger
description: Debug and performance test the Nino Chavez Gallery in a browser. Use when asked to debug pages, check performance, verify image loading, test navigation, audit accessibility, or capture screenshots of the gallery.
---

# Gallery Debugger

Use the `browse-tool` CLI. Read `/Users/nino/Workspace/dev/tools/browse-tool/README.md` for the commands before starting; this file holds only what is specific to the gallery. If no browser is running, start one with `browse-start --headless`. Finish with `browse-tabs close-owned`, never `browse-stop`: other sessions share the browser.

| Environment | URL |
|---|---|
| Production | https://ninochavez.co/photography |
| Local dev | http://localhost:5173 |
| Local production build | `node scripts/wrangler-pages-dev.mjs <cwd> [pages dev args]` |

Cloudflare Pages preview builds are off, so a branch has no hosted preview. Save captures and logs in `.temp/`.

## What to check

| Area | Check |
|---|---|
| Photo grid (`/explore`) | Images still loading or broken: `browse-eval 'return [...document.images].filter(i => !i.complete \|\| !i.naturalWidth).map(i => i.src)'`. Images below the fold load lazily, so scroll first. |
| Lightbox | Click a photo: it opens, the image loads, the arrow keys move, Escape closes it. |
| Filters | Choosing a sport changes the URL and the results. Reloading that URL gives the same results. |
| Phones | Repeat at 390px wide. |
| Console and network | `browse-events` shows no errors and no failed requests. |
| Speed | README.md "Performance targets". Measure a production build, not the dev server. |

After a deploy, first confirm that the `Cloudflare Pages` check passed on the commit (DEPLOY.md, "When a merge is not live yet"). Then check the production page.

`npx playwright test` runs the end-to-end suite. This skill is for looking at a page by hand.
