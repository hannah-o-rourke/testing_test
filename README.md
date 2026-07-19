# Local Issues Strategy Tool

A web application for segment-based strategic analysis of community social data.
It takes a CSV/XLSX of scraped local community posts, runs each row through an
LLM classification pipeline built on a configurable voter-segmentation framework
(v1: HOPE not hate's five Reform UK segments, Oct 2025), and produces:

1. **Per-row strategic classification** — issue summary, attribution, target
   segments, salience asymmetry, values tension, backfire risk, strategic tier,
   confidence.
2. **Aggregate matrix view** — the issue-cluster × segment matrix rolled up
   automatically, with disagreement surfaced rather than hidden.
3. **Gated campaign creative** — for Tier 1/2 rows (Tier 3 behind an explicit
   caution toggle): message variants, digital content ideas, a community-group
   post draft, and leaflet copy — all watermarked as drafts with
   `[BRACKETED]` factual placeholders.

Built as a **fully static app** so it deploys on GitHub Pages: no backend, no
build step. All data stays in the user's browser (IndexedDB); LLM calls go
directly from the browser to the Anthropic API using the user's own API key.

## Deploy on GitHub Pages

1. Push this repository to GitHub.
2. Repo → **Settings → Pages** → Source: **Deploy from a branch** → select
   your default branch, folder `/ (root)` → Save.
3. Open `https://<your-username>.github.io/<repo-name>/` after a minute or two.

No configuration files or workflows are required — `index.html` at the repo
root is the whole app.

## Using the tool

1. **Settings (⚙, top right)** — paste an Anthropic API key
   (console.anthropic.com → API keys). By default the key lives only for the
   tab session; tick "remember" to keep it in this browser.
2. **Create a project** (name, constituency, framework).
3. **Upload** one or more weekly CSV/XLSX files. The known 9-column schema is
   auto-detected; any column names can be mapped manually. A `Week starting`
   value is parsed from filenames containing `YYYY-MM-DD`. Re-uploading a week
   dedupes on post link.
4. **Validate** — empty rows, duplicate links, weekly volume anomalies,
   truncation flags, PII scrub counts.
5. **Run Stage 1** — one call per row (`claude-haiku-4-5` by default,
   `claude-sonnet-4-6` selectable). Resumable and idempotent: results are keyed
   on a row hash, so re-running only processes new/changed/failed rows.
   Estimated cost and a configurable spend cap are shown before every run.
6. **Results** — sortable/filterable table, matrix view, review queue
   (needs-review + low-confidence + filter-flagged rows), dashboard.
7. **Creative (Stage 2)** — gated in code to Tier 1/2 (Tier 3 behind a caution
   toggle; `do_not_use`/`ignore` and hard-rule rows are excluded in code). A
   post-generation regex filter holds any output mentioning immigration,
   asylum, or named ethnic/religious groups for human review — it is never
   auto-displayed or exported. Edit-and-save on any generated text: human
   edits become canonical, the model draft is retained for audit.
8. **Export** — row-level CSV/XLSX, the three-sheet matrix XLSX
   (matrix · segment reference · method notes), and a Markdown playbook. Every
   export embeds framework version, model versions, run date, row counts and
   review-queue completion status.

## Data protection & ethics

- **PII scrub at ingestion**: personal names, phone numbers, emails, postcodes
  and house-level addresses are stripped *before* anything is stored or sent
  to the model. The scrub is irreversible — originals are never persisted.
- **Analysis is of issues, not individuals**: no author identifiers are stored.
- **Hard rules enforced in code**, before and after every model call:
  immigration/asylum/identity content is always `do_not_use` and can never
  receive creative generation. This gate survives framework edits.
- **Persuasion-only**: no demobilisation/suppression features exist.
- **Delete project really deletes** (IndexedDB record removal).
- Because this is a static app, the browser talks to the Anthropic API
  directly (using Anthropic's CORS opt-in header). Your API key is stored
  only in your own browser and sent only to `api.anthropic.com`. Treat the
  key like a password: use a low-limit key, and prefer the per-session
  (non-remembered) option on shared machines.
- The standing caveats are shown on every dashboard and embedded in every
  export: posting salience ≠ population salience; segment prevalence is
  inferred, not measured locally; attribution requires verification.

## Framework configuration

The framework (segments, four strategic tests, hard rules, attribution
taxonomy, prompt templates) is a versioned JSON object copied into each
project. Edit it via the "Framework config" panel in a project — saving bumps
the version, and every result row records the framework + prompt version that
produced it. To run a different party's coalition analysis, swap the context
paragraph and segment block in the classification prompt and the `segments`
list; the four tests, hard rules, schema and code stay identical.

## Architecture notes (vs the original brief)

The brief sketches a FastAPI + Postgres + worker-queue service. This build is
the **static adaptation** for GitHub Pages hosting:

| Brief | This build |
|---|---|
| Server-side API keys | User's own key, browser-only |
| Anthropic Message Batches API | Synchronous calls, small parallel pool, backoff, resumable checkpoints |
| Postgres tables | IndexedDB per browser |
| Auth (magic link/SSO), roles | None — single-user, local data |
| Object storage for originals | Originals never stored (irreversible scrub at ingestion) |

If you later need multi-user projects, shared review queues, server-held keys
or the Batches API's 50% cost saving, the pipeline logic in `js/pipeline.js`
(prompts, hard rules, output filter, aggregation) ports directly to the
FastAPI backend described in the brief.

## Development

No build step. Open `index.html` via any static server
(`python3 -m http.server`) — opening the file directly also works, though
XLSX support needs the CDN. Files:

```
index.html          app shell + settings modal
css/styles.css      styles + validated viz palette (light/dark)
js/framework.js     framework config v1 (prompts, segments, hard rules, pricing)
js/csv.js           dependency-free CSV parse/serialize/download
js/pii.js           PII scrub pass
js/store.js         IndexedDB persistence + settings + row hashing
js/api.js           Anthropic Messages API client (browser CORS mode, backoff, pool)
js/pipeline.js      Stage 1/2 pipeline, hard rules, output filter, estimates
js/matrix.js        matrix roll-up + dashboard aggregates
js/export.js        CSV/XLSX/playbook exports with embedded method notes
js/app.js           UI
```
