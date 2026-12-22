# Denigma Online

A small static website that converts Finale MUSX and legacy MUS files to MusicXML, MNX, or
EnigmaXML with Denigma WebAssembly. Conversion runs in a Web Worker and all
document data stays in the browser.

## What it does

- Reads one local MUSX, legacy MUS, or EnigmaXML file. Legacy MUS is recognized by content, even without an extension.
- Discovers the score and linked parts from that file.
- Exports any selection of score and linked parts as MusicXML.
- Preserves each document's pitch display by default, with MusicXML overrides for written or concert pitch.
- Exports MNX with Denigma's playback-tempo, instrument-splitting, cue-layer,
  and JSON-formatting options.
- Extracts EnigmaXML from MUSX; this output is unavailable for legacy MUS.
- Preserves Denigma diagnostics and builds a copyable GitHub issue report.
- Saves through the File System Access API where supported and falls back to a
  standard browser download.
- Runs conversion off the UI thread and supports repeated conversions without
  reloading the page.
- Lazily loads OpenSheetMusicDisplay when a generated MusicXML document is
  explicitly previewed, then renders the complete document using page dimensions
  effective spatium size, and page margins read directly from musxdom's resolved
  score or linked-part page format. The preview recalculates OSMD's scale when
  resized so the spatium remains proportional to the page. Because OSMD accepts
  only one global margin set, the preview uses the resolved first-page vertical
  margins and the average of its left and right margins throughout.
- Lazily loads the Viritura score viewer when a generated MNX document is
  previewed. Denigma writes the score and each linked part as an MNX `scores[]`
  entry, and the preview offers a selector for them. Each is laid out with the
  page size, spatium, and all four first-page margins of the matching score or
  linked part, and printing exports every page as SVG.

There is no backend, service worker, analytics, telemetry, CDN, or remote font.
Legacy MUS support data is downloaded from a separately configured HTTPS host. OSMD and the Viritura score viewer (with its
Bravura and Libertinus Serif fonts) are bundled locally and are not downloaded
unless a user opens a preview.

## Requirements

- CMake 3.24 or newer
- Emscripten (tested with 5.0.7), used whenever Denigma is built from source
- Node.js 20 or newer (build scripts and tests)
- Git and network access for the initial Denigma/dependency fetch and the
  pinned Viritura score viewer release
- Optional: a GitHub token (`gh auth login`, or `GITHUB_TOKEN`) to download the
  module Denigma's CI already built for the pinned revision instead of
  compiling it

### Development prerequisites

Run the cross-platform environment check after cloning:

```sh
npm run doctor
```

It verifies Node.js, CMake, Git, and Emscripten, and reports whether a GitHub
token is available for prebuilt modules. Emscripten can already be on
`PATH`, or the tooling can activate an emsdk checkout found through
`DENIGMA_EMSDK`, `EMSDK`, `../emsdk`, or `~/emsdk`.

For an official emsdk checkout on macOS or Linux:

```sh
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
./emsdk install 5.0.7
./emsdk activate 5.0.7
source ./emsdk_env.sh
```

For Windows PowerShell:

```powershell
git clone https://github.com/emscripten-core/emsdk.git
Set-Location emsdk
.\emsdk.bat install 5.0.7
.\emsdk.bat activate 5.0.7
.\emsdk_env.bat
```

Setting `DENIGMA_EMSDK` to the checkout directory lets this repository's
scripts activate it automatically without requiring VS Code to be launched from
that shell.

## Build

The WebAssembly module is Denigma's `denigma_wasm` target, built by Denigma's
own CMake project; this repository only chooses where the module comes from and
turns it into the static site. There are three sources:

1. **Prebuilt (default for the pin).** Denigma's CI uploads the module of every
   push to its `main` branch as the `denigma-wasm` workflow artifact and attaches
   `denigma.<tag>.wasm.zip` to every release. With the pin set to a commit, the
   configure step downloads that commit's artifact (a GitHub token is required:
   `gh auth login`, or `GITHUB_TOKEN`/`GH_TOKEN` in the environment) and checks
   that the module reports the pinned commit. A tag pin uses the release asset,
   which needs no token.
2. **Pinned source.** If there is no usable artifact (never built, expired after
   GitHub's retention period, no token, or verification failed), the configure
   step says why and Denigma is cloned at the pin and built from source. This can
   also be forced with `-DDENIGMA_WASM_PREBUILT=OFF` (`npm run configure:source`).
3. **Local checkout.** With `-DDENIGMA_SOURCE_DIR=<path>` (`npm run configure:local`
   for `../denigma`) the working tree of that checkout is always built from
   source, uncommitted changes included, and the artifact is never consulted.

In all cases the module is staged as `build-wasm/wasm/denigma.js` and
`build-wasm/wasm/denigma.wasm`, and the configure output names the source in use.

The default build uses the Denigma revision pinned by `DENIGMA_GIT_TAG_PIN` in
`CMakeLists.txt`. Changing that pin takes effect on the next configure of an
existing build directory. To build a different revision without editing the
pin, configure with `-DDENIGMA_GIT_TAG_OVERRIDE=<commit>` (and clear it with
`-DDENIGMA_GIT_TAG_OVERRIDE=` to return to the pin).

```sh
npm ci
emcmake cmake -S . -B build-wasm
cmake --build build-wasm --target web_dist -j2
npm test
npm run test:wasm
```

The deployable site is generated in `dist/`. The build hashes the WASM, module,
worker, application, preview, renderer, utility module, and CSS filenames and
writes their names to `dist/asset-manifest.json`. It also generates
maximum-compression `.wasm.gz` and OSMD `.js.gz` sidecars for servers with
static gzip support.

For development against a local Denigma checkout:

```sh
emcmake cmake -S . -B build-wasm -DDENIGMA_SOURCE_DIR=../denigma
cmake --build build-wasm --target web_dist -j2
```

Denigma is then configured and built in that checkout's own ignored
`build-wasm/` directory with the same arguments its README documents
(`-DCMAKE_BUILD_TYPE=Release -DDENIGMA_CXX_STANDARD=20`, target
`denigma_wasm`), so building the site and running those commands by hand are
interchangeable and share one incremental build. Every site build re-enters
that build, which is a no-op when nothing changed. The module reports a
`-dirty` commit while the checkout has uncommitted changes, and the diagnostic
report shows it. `DENIGMA_BUILD_JOBS` (default 2) sets the parallelism of
Denigma's build.

Denigma's own local dependency overrides can also be passed to CMake. See its
build documentation for `MUSX_LOCAL_PATH`, `MX_LOCAL_PATH`,
`MNXDOM_LOCAL_PATH`, and `SMUFL_MAPPING_LOCAL_PATH`.

### MNX preview renderer

The MNX preview uses Viritura's standalone score engine and viewer, pinned by
`VIRITURA_REVISION_PIN` in `CMakeLists.txt`. It is never built here, because
that needs Viritura's Rust, wasm-pack, and pnpm toolchain. The configure step
downloads it into `build-wasm/viritura/` from one of two sources:

- **A release tag** (`score-engine-v<version>`, the default). The release zip is
  checked against its `.sha256` asset. No token is needed.
- **A commit on Viritura's `main`**, served by that push's
  `score-engine-<version>-<sha12>` workflow artifact. This needs a GitHub token,
  and the artifact expires after 90 days, so use it only to try an unreleased
  fix.

Either way, every file is checked against the SHA-256 hashes in the
distribution's `manifest.json`, and a stamp keeps later configures from
downloading it again. `-DVIRITURA_REVISION_OVERRIDE=<tag|commit>` builds another
revision without editing the pin. `-DVIRITURA_DIST_DIR=<path>` uses a local
distribution instead, for example one built with `pnpm build:score-engine-dist`
in a Viritura checkout (`npm run configure:local-viritura` for
`../../Viritura/dist/score-engine`).

## Legacy MUS support resources

The resource inventory and checksums are pinned in `config/mus-resources.json`.
Proprietary bytes are never bundled into `dist/`, the repository, or Actions
artifacts. The default inventory contains Finale 27's symbol font list, four
percussion-map XML files, the percussion conversion table, three soundmaps,
and an XML instrument catalog exported from the legacy converter's database.
These files improve playback, percussion, and text import; missing third-party
instrument libraries may still limit fidelity.

Prepare the set from an installed macOS Finale 27 after configuring the updated
WASM module. Choose a new, empty directory **outside the repository**:

```sh
python3 scripts/prepare-mus-resources.py \
  --application /Applications/Finale.app \
  --shared "/Library/Application Support/MakeMusic/Finale 27" \
  --output /tmp/denigma-finale-resources \
  --version finale27-v1 \
  --module build-wasm/wasm/denigma.js \
  --wasm build-wasm/wasm/denigma.wasm
```

The tool validates all ten resources through WASM before reporting success.
It exports the legacy converter's instrument SQLite database to the portable XML
catalog expected by the reader; no SQLite runtime is needed in the browser.
Only the generated `manifest.json` belongs in `config/mus-resources.json`.
The generated resources and notice remain outside the repository. ZIP the output
directory contents so `finale27-v1/` is at the archive root. Preserve existing
versioned archives when adding a resource set.

The default resource base URL is
`https://robertgpatterson.com/-fininfo/-downloads/`. The site downloads
`denigma-online-finale27-support-v1.zip` from that directory and extracts the
required files in the conversion worker. Leave the uploaded archive compressed.
Configure the ZIP response with:

```text
Access-Control-Allow-Origin: *
Cache-Control: public, max-age=31536000, immutable
```

Serve the archive as `application/zip` and allow anonymous GET requests. The downloaded files contain support data only;
score bytes, custom font lists, and output are never sent to this server.
The generated `NOTICE.txt` records that the resource data is outside the MIT
license; it does not establish redistribution permission.

To override the default base directory URL when building:

```sh
DENIGMA_MUS_RESOURCE_BASE_URL=https://resources.example.org/denigma/ npm run build
```

For GitHub Pages, set the repository Actions variable
`DENIGMA_MUS_RESOURCE_BASE_URL` to override the default directory, or
`DENIGMA_MUS_RESOURCE_ARCHIVE_URL` to specify a complete ZIP URL. The build adds the resource origins
to the HTML CSP, generated `.htaccess`, and generated `nginx.conf.example`.
Use the generated server configuration when deploying elsewhere. Leaving the URL
unset uses the default host; unavailable resources offer reader defaults.
Publishing these files is a separate step; the build never uploads them.

Resource fetching is **cache first**. Verified bytes persist in the site's
Cache Storage, keyed by SHA-256, with no network revalidation on a cache hit.
When every required file is cached, the archive is not requested at all.
If any required file is missing or corrupt, one archive download supplies the
missing entries. New resource-set versions reuse unchanged cached files. HTTP caching provides another layer when Cache Storage is
unavailable. Browser storage can be cleared or evicted, and opening the site
itself still requires its application assets; this is not full offline support.
JSZip is bundled locally and loads only when extraction is needed; its license
is included as `LICENSE-JSZip.txt`. No service worker is installed. Failed loads offer retry or explicit conversion
with reader defaults, with a fidelity warning recorded in diagnostics.

A custom MacSymbolFonts.txt completely replaces the hosted default. The browser
remembers its bytes and name in a separate localStorage setting on this origin;
**Restore default** removes it. Line endings are normalized and a UTF-8 BOM is
removed without re-encoding font-name bytes. Binary, empty, and files larger than
1 MiB are rejected. Storage failures leave a session-only override with a visible
notice. Font-list contents are never included in issue reports or network requests.

## Visual Studio Code

Repository-local recommendations are tracked in `.vscode_template/`. Create the
local configuration with a platform-neutral command; `.vscode/` remains ignored
and can be customized locally:

```sh
npm run setup:vscode
```

If `.vscode/` already exists and you intentionally want to refresh its shared
files from the template, run `npm run setup:vscode:force`. Files unique to your
local directory are preserved.

The template provides tasks for pinned (prebuilt or source) and local-Denigma
configuration, the full WASM/site build, web-only rebuilds, both test suites, and the local development
server. It also provides Chrome and Edge launch configurations. See
`.vscode_template/README.md` for the first-run sequence.

To run the prerequisite check in VS Code, select **Terminal → Run Task…**, then
select **Environment: Check prerequisites**. You can instead open the Command
Palette with **Cmd+Shift+P** on macOS or **Ctrl+Shift+P** on Windows/Linux,
select **Tasks: Run Task**, and then select **Environment: Check
prerequisites**. If the task is not listed after creating `.vscode`, run
**Developer: Reload Window** from the Command Palette. Running `npm run doctor`
in a terminal performs the same check.

A new contributor's shortest path is:

```sh
npm run setup:vscode
npm run doctor
npm run configure
npm run build
```

Use `npm run configure:local` instead when Denigma is checked out at
`../denigma`. After that, press F5 with the Chrome or Edge launch configuration;
it rebuilds the site and starts the local server automatically.

`setup:vscode` also generates an ignored local `CMakeUserPresets.json` for the
active Emscripten installation. CMake Tools' **Build** button uses that preset
to build `web_dist`, so no compiler kit is needed. The ignored,
machine-local preset records the `PATH` from the shell that runs
`setup:vscode`; no machine-specific paths are committed. Rerun
`npm run setup:vscode:force` from a shell where `npm run doctor` succeeds after
changing tool installations. Saving a CMake file automatically reconfigures
`build-wasm` with the preset; merely opening the workspace does not.

## Tests

```sh
npm test
npm run test:wasm
```

The Node unit suite covers filenames, resource caching/integrity, font-list settings, duplicate part names, diagnostic reports,
privacy/accessibility markup, and the worker boundary. Run
`test:wasm` after `web_dist`; it inspects a checked-in linked-parts MUSX fixture,
exports the score, one part, score plus part, MNX, and EnigmaXML, and verifies
that invalid MUSX bytes fail with diagnostics. It also exercises legacy recognition,
MusicXML/MNX export and linked parts, and the built browser worker using real
WASM with synthetic support resources; CI needs no proprietary files.

## Deploy

Copy the contents of `dist/` to any static HTTP server. WebAssembly modules and
module workers require HTTP(S); opening `index.html` directly with a `file:` URL
is not supported. The build includes `dist/.htaccess` with the recommended
Apache/cPanel caching, precompressed WASM, MIME type, and security-header rules.
Make sure hidden files are included when copying or uploading `dist/`.

Recommended response headers:

```text
# index.html (and preferably 404/error HTML)
Cache-Control: no-cache

# /assets/* (all filenames, or for the Viritura viewer its directory, are content-hashed)
Cache-Control: public, max-age=31536000, immutable

# *.wasm
Content-Type: application/wasm

# optional, recommended for the generated *.wasm.gz, *.js.gz, and *.otf.gz sidecars
Serve them as the corresponding uncompressed URL when Accept-Encoding includes gzip

# all responses
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Permissions-Policy: camera=(), microphone=(), geolocation=()
Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; worker-src 'self'; connect-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'none'
```

The tracked Apache source is `deploy/apache.htaccess`. An nginx example is
included at `deploy/nginx.conf.example`; it enables `gzip_static` for the
generated WASM sidecar. The HTML also has a matching CSP meta tag, but an HTTP
header is preferable in production. The policy retains the narrow
`wasm-unsafe-eval` token and also allows `unsafe-eval` because Safari versions
without support for the narrower token otherwise block WebAssembly startup.

Do not enable request-body upload handlers for this location. The application
only performs normal `GET` requests for static assets and the configured legacy resource host.

## Privacy

The selected Finale score bytes are transferred from the page to a same-origin Web
Worker and copied into WebAssembly memory. Generated files return to the page as
local `Blob` objects. Previewed MusicXML remains in the page and is passed
directly to the locally bundled OSMD renderer; previewed MNX is passed to the
locally bundled Viritura score viewer, which lays it out in a same-origin
worker. No source or output bytes are sent over the network.

The diagnostic report contains the Denigma version and commit, the Denigma
Online commit and build hash, output format, settings, and Denigma messages.
Verbose and info messages are always included in the report but kept out of the
on-screen diagnostic list, which shows only warnings and errors. The report
never embeds source file contents.
Users can review the copied text before putting it in an issue.

## Browser support

The baseline workflow uses standard file inputs, `ArrayBuffer`, Web Workers,
WebAssembly, `Blob`, object URLs, and download links. It is intended for current
desktop Firefox, Chrome, Edge, and Safari. The Denigma module uses WebAssembly
exception handling, which needs at least Chrome 95, Firefox 100, or Safari 15.2.

Chromium browsers can show a native-style save picker. Firefox and Safari use
the download fallback. Multiple MusicXML results are listed separately and can
be saved individually; “Save all files” uses one directory picker when
available and otherwise starts a standard download for each result.

Browsers control the last open/download folder for standard dialogs. Chromium's
save picker receives a stable picker ID so it can remember its last location.
No directory handles are persisted by the application.

OSMD and the Viritura score viewer are fetched as separate, immutable,
content-hashed assets only after a Preview button is used for a document of
their format. Their license links are likewise shown only inside the opened
preview panel. The Viritura score viewer is published as one content-hashed
directory, because its modules find `wasm/`, `fonts/`, and their layout worker
relative to themselves.

## Updating the Viritura score viewer

1. Choose a `score-engine-v<version>` release of Viritura and read the score
   engine and score viewer changelogs for breaking changes.
2. Change `VIRITURA_REVISION_PIN` in `CMakeLists.txt` to the release tag.
3. Configure `build-wasm` and build `web_dist`. The configure step downloads
   the new release.
4. Run `npm test`, then preview MNX output from a MUSX with linked parts:
   switch between the score and the parts, resize the window, and print.

## Updating Denigma

1. Choose and review a Denigma commit on `main` whose `Build and Test Denigma`
   workflow has finished, so that its `denigma-wasm` artifact exists.
2. Change `DENIGMA_GIT_TAG_PIN` in `CMakeLists.txt` to the full commit hash.
3. Configure `build-wasm` and build `web_dist`. The configure step downloads the
   new commit's module (or, without one, re-fetches and builds Denigma), so a
   clean build directory is not required.
4. Run `npm test` and test all three formats with a MUSX containing linked
   parts, warnings, and playback tempo changes.
5. Deploy the complete new `dist/` directory. Old hashed assets may be removed
   after the old HTML cache has expired.

The module's C ABI (`src/wasm/denigma_wasm.cpp` and the exported function list
in `src/wasm/CMakeLists.txt` in the Denigma repository) is the contract with
`src/web/worker.js`. Review the worker whenever that interface changes.

## Architecture

See [docs/architecture.md](docs/architecture.md) for the inspection findings,
API mapping, output-selection mechanism, and future batch-processing seam.

## License

Application code: MIT License. Copyright Robert G. Patterson. See [LICENSE](LICENSE).
Separately hosted Finale support data is not covered by this license.
