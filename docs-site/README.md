# PocketLedger documentation site

Starlight (Astro) site for PocketLedger user and setup documentation, deployed
to GitHub Pages at **https://aadhii-yz.github.io/PocketLedger/**.

The docs describe the hosted Cloudflare Worker app at
`https://mygarments.yzlabs.dev`; the old Go/PocketBase hosting instructions are
archived in the repository's `old-go-backend` branch.

## Commands

```bash
npm ci
npm run dev     # http://localhost:4321/PocketLedger
npm run build   # static output in dist/
npm run preview
```

Deployment is handled by `.github/workflows/docs.yml` on pushes to `master`
that touch `docs-site/`.

## Structure

```
src/
├─ assets/
└─ content/
   └─ docs/
      ├─ getting-started.md
      ├─ installation/
      ├─ user-guide/
      ├─ printers/
      └─ troubleshooting/
astro.config.mjs
```

Content is Markdown or MDX using Starlight components (`<Aside>`, `<Steps>`).
Each page needs frontmatter with `title` and `description`.

The sidebar and site metadata are configured in `astro.config.mjs`. The AI
assistant footer and `llms.txt` / `llms-full.txt` generation are customizations
in that config; do not remove them.
