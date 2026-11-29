# gta2web.pages.dev

- Private website repository: `rnxl/gta5web`.
- Public build and contributor repository: `rnxl/gta5web-build`.
- Cloudflare Pages project: `gta2web`.
- Production branch: `pre-release`; `release` stays at the accepted snapshot.
- Framework: None.
- Build command: `python3 build_pages.py --prepare`.
- Output directory: `pages-dist`.

Pages [limits individual assets to 25 MiB and Free sites to 20,000 files](https://developers.cloudflare.com/pages/platform/limits/).
The package contains larger WASM binaries and game archives, so it cannot be uploaded
unchanged. `build_pages.py` verifies the pinned source inventory, emits 2 MiB chunks
for large files and adds a service-worker transport. Small assets retain their URLs.
Large files retain their virtual URLs, MIME types and exact HTTP range behavior.
Full reads stream one chunk at a time. Pages currently returns complete static files
for Range requests, so the browser verifies bounded chunks and constructs exact partial
responses itself. A 40 MiB LRU cache and at most two concurrent transfers reuse nearby
reads without retaining entire archives. Hosts with native range support fetch only
the requested bytes. Small data files receive the same verified range adaptation.
Files larger than 1 MiB also have a verified 64 KiB prefix. Small archive-header reads
use those prefixes so mounting archives does not download a whole 20 MiB chunk.
The preceding 20 MiB chunks and small original files remain available for clients
that still hold the old manifest. New clients use 2 MiB chunks, cutting forced
whole-chunk transfers by 90%. Clean packaging needs at least 75 GiB of free disk
space for the source, current chunks and compatibility assets.
All runtime asset requests stay on the Pages origin. There is no asset proxy or R2 bill.

The deployed launcher defaults to muted audio. The ordinary local build and the 512 MiB
streaming floor are preserved. Packaging excludes local saves, recordings, browser
profiles, traversal probes and unreferenced generated WASM revisions.

For a clean build, `deployment/pinned/` supplies the exact page, data manifest and source
lock used by the tested build. The pinned inventory checks every original downloaded
file. Downloading approximately 24 GB requires sufficient build storage and bandwidth;
[Pages builds have a 20-minute timeout](https://developers.cloudflare.com/pages/platform/limits/).
If that limit prevents a clean remote build, prepare locally and deploy the completed
`pages-dist` folder with an authenticated Wrangler installation:

```powershell
python build_pages.py --output pages-dist
npx wrangler pages deploy pages-dist --project-name gta2web --branch pre-release
```

Never commit Cloudflare or GitHub credentials. GitHub source publication and a successful
Pages deployment are distinct checks; confirm the production URL, isolation headers,
byte ranges, WASM compilation and muted gameplay after deployment.

The public build repository also has a manual `Upload verified Pages assets` workflow
for transfers that exceed the managed build timeout or are slow on a local connection.
It uses a standard public GitHub runner, verifies the pinned package and uploads batches
of at most 2 GiB / 1,024 files. Each completed batch is registered independently so a retry
can reuse completed uploads. The generated game package is never stored as an Actions artifact.

The owner supplies a short-lived project asset upload JWT as the encrypted Actions secret
`CF_PAGES_UPLOAD_JWT`, obtained from Cloudflare's project `upload-token` endpoint. The
workflow uses that same narrow token for Wrangler's API-client authentication; it needs
no account API token or OAuth refresh credential. Delete the temporary secret afterward.
If it expires, replace it and dispatch the workflow again. Uploading assets alone does
not publish the website: finish with the authenticated local `pages deploy` command above.
