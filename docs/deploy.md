# Deploy the playground

The playground is a static site. You build it once and serve the files. There is no
server, no database, no secret and no key.

## Prerequisites

- Bun 1.2 or newer (the repo uses Bun for install and scripts).
- Node 20.19 or newer, which Vite 7 requires for the build.
- Any static host that can serve files and rewrite unknown paths to `index.html`.

## Build

```bash
bun install
bun run build
```

The root build makes the SDK `dist` first, then the playground. The site to upload is:

```
apps/playground/dist
```

That folder is self-contained: `index.html`, hashed JS and CSS assets, and an inline
favicon. Nothing else is needed at runtime.

## Host settings

- **Root:** upload the contents of `apps/playground/dist`, not the folder itself.
- **SPA fallback:** rewrite unknown paths to `/index.html` with status 200. The app has
  no client-side router today, so only `/` is requested; the fallback is the safe default
  if the host or a future route asks for another path.
- **HTTPS:** the microphone needs a secure context. On `http://` the page still loads and
  every typed path works, but voice input is blocked by the browser. Use HTTPS in
  production; `localhost` counts as secure during development.
- **Caching:** hashed files under `/assets/` can be cached for a year. Serve `index.html`
  with `no-cache` so a deploy is picked up.

## Subpath hosting

If the site is served from `https://example.com/lyra/` and not from the domain root,
build with a base path:

```bash
VITE_BASE=/lyra/ bun run build
```

`VITE_BASE` accepts `lyra`, `/lyra` or `/lyra/`; the build normalizes it. The default is
`/`, which is right for a root domain or a subdomain. If the base does not match the
public URL, the page loads with broken asset paths — check the network tab first.

On Windows Git Bash, a value that starts with `/` is rewritten into a Windows path before
the build sees it. Use the slash-free form there:

```bash
VITE_BASE=lyra bun run build
```

A CI host or a `.env` file can set the usual `/lyra/` form.

## Runtime downloads

The demo downloads its on-device models when they are first needed:

- Whisper base, about 90 MB, on the first microphone use (Whisper tiny is about 40 MB).
- The SmolLM2 360M assistant, about 275 MB, on the first question or open-ended build.

Both are fetched by the browser from a public model host. Allow those requests in any
content policy, and expect the first use to be slow on a thin connection. The typed
paths and the built-in recipes work while the models download. No model is bundled in
`dist`.

## Verify before you upload

```bash
bun run --cwd apps/playground build
bun run --cwd apps/playground smoke
```

`smoke` starts `vite preview` on `127.0.0.1:4179`, fetches the page and every script and
stylesheet it references, and prints one `PASS` line. It exits non-zero on a broken
build or a base-path mismatch.

To look at the site yourself:

```bash
bun run --cwd apps/playground preview
```

Then open the URL it prints. The command uses the same base path as the build.

## Freebuff Sites

The live demo is `https://lyra-aj0b28.freebuff.site`. Freebuff Sites serves
`apps/playground/dist` through the small Worker in `apps/playground/sites.worker.js`.
The manifest in `apps/playground/sites.manifest.json` sets `spa: true`; deploy that
manifest from Freebuff Sites after a build. The Worker has no bindings and no secrets.
It returns 404 for a missing script or stylesheet, and caches each hashed file under
`/assets/` for a year.

## After deploy

1. Open the site over HTTPS and confirm the editor and workflow strip render.
2. Press `Ctrl`/`⌘`+`K` and run one command, for example “what changed”.
3. Type a request in the workflow field and confirm a draft opens for review.
4. Grant the microphone once and confirm the orb reacts; deny it and confirm the typed
   path still works.
