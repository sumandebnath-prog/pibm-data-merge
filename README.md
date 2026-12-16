# PIBM Placement PDF Studio

## Project documentation

- [Project Bible](docs/PROJECT_BIBLE.md) covers both tools, the Studio architecture, data contracts, quality checks, and release workflow.
- [Current handoff](docs/HANDOFF.md) records the release, test evidence, known blockers, and recent tasks.
- [Proofreading implementation plan](docs/PROOFREADING_IMPLEMENTATION_PLAN.md) records pilot scope, architecture, and remaining acceptance checks.
- [Agent instructions](AGENTS.md) describe which documentation to update as work progresses.

## Run Studio

Use the [live Studio](https://sumandebnath-prog.github.io/pibm-data-merge/) or run it locally.

Open a terminal in this folder and run the following commands. The local workflow accepts ordinary local folders and Drive-synced folders without signing in to Google.

    npm.cmd ci
    npm.cmd run dev

Open the loopback URL printed by Vite in desktop Chrome or Edge. Run `npm.cmd run build` to create the static website in `dist/`.

1. In **PDF builder**, choose the workbook. Review the detected batches and the imported and skipped sheets. **Template preview** switches between a fictional example and the blank artwork. The example stays the same when you change your workbook.
2. Enter the results cutoff label, for example `1st December 2026`. It is a publishing label and does not filter the workbook.
3. Expand each **Image sources** row to choose one portrait folder per batch and one shared logo folder. Use either a local folder or a public Drive link for each source. If the app needs a manual logo choice, use **Company logos** once for all students with that company and workbook logo setting.
4. Select **Check and build PDF**. Under **Similar photo names to review**, each row shows its auto-selected photo. Use **Preview on template** to inspect it. If the full build has blocking issues, the same button shows a one-page draft with any unavailable logo or text left blank. If you choose a different file or resolve an ambiguous match, run the check again. For new cutouts, review each placement page, choose **Approve cutout**, then choose **Export reviewed PDF**.
5. Use **Exclude from PDF** on a flagged student to omit that student's page from this build. Use **Restore student** under **Excluded** to include them again, then rebuild. The manifest lists the deliberately excluded rows. **Return to setup** brings the workbook and source controls back into view.
6. Save the PDF and manifest together. Follow the [publication checks](#before-publishing-a-student-pdf) for the intended student release.

Studio embeds portrait colors as high-quality JPEG and keeps cutout transparency and logos lossless. If an export still reaches the 320 MiB prepared-image limit, build smaller selections.

### Local setup for the proofreading pilot

Choose **Proofreading** in the header or **Share for proofreading** after exporting a PDF. The registered owner signs in with the Studio owner account. Reviewers open their invitation links directly. For local development, add these settings to the Git-ignored `.env.local`. Use the Project URL and the browser publishable key from the Supabase project's Connect dialog or API Keys settings. Restart Vite after editing the file. [Live proofreading workspace](https://sumandebnath-prog.github.io/pibm-data-merge/?proofreading=1)

In the review workspace, **Fit page** shows the whole PDF and **Fit width** enlarges it for closer reading. Click to place a pin or choose a mark tool and drag on the page. Write in the comment box that opens beside the mark and select **Save issue**. Repeat for each issue. Reopen a saved comment from its number on the PDF or from **Comments**. Use **Workbook** to read the source or select **Download Excel** to save the complete original file, including hidden sheets. Both invitation types can download the original. Use **Corrections** for editing. The owner uses **Share task** to create links and finish the proof. Reviewers use **Send handoff** in the task bar when they are done.

```dotenv
VITE_SUPABASE_URL=
VITE_SUPABASE_PUBLISHABLE_KEY=
```

Keep the secret key, `service_role` key, database password, and any Supabase CLI access token out of `VITE_` variables. Pilot schema and server setup are tracked separately from these browser settings. [Supabase API keys](https://supabase.com/docs/guides/getting-started/api-keys) · [Proofreading implementation plan](docs/PROOFREADING_IMPLEMENTATION_PLAN.md)

On a new Supabase Free pilot, apply [the base migration](supabase/migrations/20261212000100_proofreading.sql), [the editing migration](supabase/migrations/20261212000200_proofreading_edits.sql), and [the revisions migration](supabase/migrations/20261212000300_proofreading_revisions.sql) in order. Then deploy [the proofreading Edge Function](supabase/functions/proofreading/index.ts) using [its configuration](supabase/config.toml). An existing API v2 project needs the revisions migration before the function update. The function validates owner JWTs and guest leases, including on every file part. It accepts the default localhost Vite origin. Include the live HTTPS frontend origin in the server-only `PROOFREADING_ORIGINS` allowlist so reviewers can use it from other computers. [Supabase deployment](https://supabase.com/docs/guides/functions/deploy)

Create or select the pilot owner's Supabase Auth user and have the project administrator add its verified user ID to `studio_proof.owners`. The browser's **Proofreading tasks** page accepts that user's email and password. **Share for proofreading** uses the current Studio export, or the owner can provide a matching PDF, original Excel, and manifest from the tasks page. Always start with synthetic inputs. A localhost invitation works on this computer. For other computers, generate invitations from the configured HTTPS frontend.

The editor prepares replacement images on the reviewer's computer and stores the prepared image in private task storage. A generated portrait cutout is previewed before it can be applied. Use page numbers or ranges for a text batch. The app checks each selected page before saving the batch.

With API v3, the owner can select **Publish corrected proof** after a handoff and a saved correction. Existing links open the new proof after all parts upload. Reviewers can switch to the original, and marks stay on the proof where they were made. A new proof requires a reviewer handoff from that version. The Free pilot supports two corrected releases per task, plus the original. The owner saves the marked or final PDF before confirming completion. The server then retains only the history entry.

Run the isolated synthetic Chrome test from this checkout on Windows. It exercises the Studio generator, both guest roles, the two-window gate, offline recovery, image replacement, framing, batch edits, republishing, and both completion paths. It uses local PostgreSQL and an in-memory storage adapter. Set `PROOF_TEST_PAGES=353` to generate a full-size fixture. The test saves synthetic artifacts under `work/`.

```powershell
npm.cmd install --prefix work/proofreading-test-tools @electric-sql/pglite@0.6.3 playwright-core@1.66.0
node tools/test-proofreading.mjs
```

Set `PROOF_TEST_BASE_URL` to the HTTPS Studio URL to exercise the deployed frontend with isolated synthetic data. This mode intercepts Supabase traffic and saves its outputs under the Windows temporary directory. Set `PROOF_TEST_HOSTED=1` only to run against the real Supabase project in `.env.local`. Keep that project free of active tasks. The hosted test opens a one-time local sign-in page for the registered owner, then creates and completes two synthetic tasks using that temporary session. It requires API v3 to test republishing on Supabase.

### Enable proofreading on GitHub Pages

1. Apply the Supabase migrations, deploy API v3, and verify both synthetic task flows against that project. Keep the registered account as owner if it is the account that will operate the workspace. Reviewers use their links without signing in.
2. Include the exact Pages origin in `PROOFREADING_ORIGINS`, such as `https://sumandebnath-prog.github.io`. Preserve the localhost origins if the owner still uses them for testing. An origin ends at the hostname and optional port.
3. Add the project's `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` as GitHub Actions secrets. Set the repository variable `STUDIO_PROOFREADING_ENABLED` to `true` and run the Pages workflow. It checks the API version, Pages origin, and rejection of an invalid invitation before building the site.
4. Verify owner sign-in and both guest links from the final HTTPS URL using synthetic files. Confirm completed tasks leave a history entry and remove their working files. Clear the repository variable and rerun Pages if you need to hide proofreading from that frontend.

## Before publishing a student PDF

1. Reconcile the PDF page count and order with the manifest and record the approved exclusions.
2. Check flagged portraits against the student records and confirm placeholder values with the data owner. Use verified photos and, where needed, a separate publication copy of the workbook or source assets. Keep the supplied demo workbook and folders read-only.
3. Re-export after any corrections. Reopen the PDF and verify the corrected pages and their manifest entries. Review any remaining text or logo differences against the intended layout.

The current hosted demo export has 353 verified pages and one approved exclusion from a 354-row workbook. Hold this student PDF for two portrait checks and one placeholder college value. The full-batch review and exact page list are in the private workspace. [Current handoff](docs/HANDOFF.md#current-state)

## Template and workbook

The [blank A4 master](output/pdf/placement-template.pdf) keeps the institutional branding, fixed labels, and original page artwork. The sample student, portrait, company logo, batch line, and cutoff were removed. Studio bundles five Geologica weights for variable text and TeX Gyre Adventor Bold for the package figure. These open fonts were selected by comparing glyph shapes and widths with the original Alfabet and ITC Avant Garde. The files are loaded automatically from Studio. [Font sources and licenses](public/fonts/placement/NOTICE.txt)

[placement-type.js](placement-type.js) defines the reference sizes, leading, colors, and baselines. Studio wraps values at word boundaries within the original frames, keeps the reference size when the value fits, and uses the same face at a smaller size when necessary. An unsupported character or a value that cannot fit at the readable minimum becomes a row-specific QC issue. The manifest records each field's font, rendered lines, point size, and horizontal scale, along with the bundled font hashes. The dynamic fit and open fonts can produce different wraps from the manually composed reference.

Use `Name`, `Company`, `Profile`, `Sector`, `Package`, `Course`, `Specialization`, `Native City`, and `Grad College`. `Roll No` and `Native State` are optional. Use a `Batch` or `Cohort` column, a batch-named tab such as `2025-27`, or an explicit default. Duplicate batch and roll number pairs block export when roll numbers are supplied. Keep roll numbers as text if they have leading zeros. Plain numeric packages are printed with `LPA`, consistent with the reference. Enter explicit units in Excel if there is any ambiguity.

Studio measures each sheet from its populated cells, including formulas. Trailing blank rows and formatting can stay in Excel. If a scan-range error lists cells far beyond your placement table, check those cells for values or formulas and move stray content to another sheet if needed.

Use PNG, JPEG (including `.jfif`), or WebP for image assets. The app preserves existing transparent cutouts and prepares new cutouts for opaque portraits. Portrait matching checks exact names first within each batch. Clear variations include reordered complete name parts, copy numbers, repeated extensions, course tags that agree with Excel, and some spelling or truncation differences with corroborating name parts. One unambiguous candidate scoring at least 86% can match automatically. The optional review list shows the Excel name, filename, confidence, reason, and page. The score measures name similarity. A lower score, conflicting candidates, or no match requires a manual selection or exclusion. Logo matching checks exact names first, then tolerates legal suffixes, punctuation, copy suffixes, known brand names and unambiguous abbreviations that share a brand prefix. Optional `Photo File` and `Logo File` columns can specify an exact filename or a relative path inside its source folder for existing workbooks. The page manifest records the chosen image files and how they matched.

## Feasibility and costs

Provider documentation checked on 11 December 2026.

**Recommended architecture.** Host a static interface and do the work in a browser worker on the designer's computer. Google sends publicly viewable Drive images directly to that browser. Local files, page manifests, and PDFs stay on the workstation. The prototype needs no upload server, image API billing service, database, or cloud PDF storage.

| Option | Assessment |
| --- | --- |
| Local browser or existing institute host | Best zero-new-fee starting point. An existing private host can serve the bundle with the institute's authentication. |
| GitHub Pages | Serves the public static interface. The included workflow builds and deploys it. PDF rendering and downloads happen on the operator's computer. |
| Vercel Hobby | Technically enough for the static interface. Its current terms describe eligible use as personal or non-commercial. Confirm eligibility for the institute's workflow before deploying. |
| Cloudflare Pages Free | Static hosting candidate subject to terms and institute approval. The Free plan lists 500 builds per month and a 25 MiB per-asset ceiling. The prototype bundle fits. Verify access-gate and domain costs separately. |
| A single serverless render request | Poor fit for 5,000 pages. Hobby lists up to 300 seconds with Fluid Compute, 2 GB memory, and finite CPU allowance. Vercel Functions' default request ceiling and ordinary response limit are 4.5 MB. Streaming removes the ordinary response body ceiling but leaves compute and job-lifetime constraints. |

Sources [Vercel Hobby](https://vercel.com/docs/plans/hobby), [Vercel fair use](https://vercel.com/docs/limits/fair-use-guidelines), [Vercel Functions limits](https://vercel.com/docs/functions/limitations), [Cloudflare Pages limits](https://developers.cloudflare.com/pages/platform/limits/), and [Cloudflare Access plans](https://www.cloudflare.com/plans/zero-trust-services/).

### Public Google Drive setup

1. In the [Google Cloud Console](https://console.cloud.google.com/), sign in with the account you will use to administer the key. Create a project and select **No organization** if the Console allows it.
2. In **APIs & Services → Library**, enable **Google Drive API**. In **APIs & Services → Credentials**, create a standard **API key**.
3. Edit the key. Under **Application restrictions**, choose **Websites** and allow the origins you will actually use. For example, add `http://127.0.0.1:5173/*` for local development and `https://YOUR-GITHUB-USERNAME.github.io/*` for the hosted site. Under **API restrictions**, choose **Restrict key → Google Drive API**.
4. Set the source folder's Drive access to **Anyone with the link → Viewer**, with downloads enabled. Check that the folder and representative images open and download in an incognito window. Use assets approved for public sharing.
5. For local development, paste the key after `VITE_GOOGLE_DRIVE_API_KEY=` in `.env.local` and restart Vite. This file is ignored by Git.

### Put the key into the hosted build

For **GitHub Pages**, publish this project folder as the repository root. Add `VITE_GOOGLE_DRIVE_API_KEY` under **Settings → Secrets and variables → Actions → New repository secret**. Choose **Settings → Pages → Source → GitHub Actions**. The included **Deploy Placement PDF Studio to Pages** workflow uses the repository secret during the build and handles its Pages URL prefix. Run it after adding or rotating the key.

For **Vercel**, add `VITE_GOOGLE_DRIVE_API_KEY` under **Project → Settings → Environment Variables**, select Production, and redeploy. Allow the production Vercel URL in the Google key's website restrictions.

The key is configured once per build, and the team uses the app by pasting folder links. A static build includes its `VITE_` values in the browser bundle. Use a standard Drive-only browser key with website restrictions. Keep private credentials, student workbooks, source portraits, and output PDFs outside the public repository.

The adapter paginates child listings, supplies shared-drive options and resource keys, and skips shortcuts. It downloads bytes through Google's dedicated media endpoint, verifies the listed SHA-256 when available, and checks the file version when a checksum is unavailable. An interrupted download is eligible for retry. If Studio can list a folder but reports a download failure, test a representative file from the Studio origin. An automated-query 403 without cross-origin headers can appear as a generic browser download error. For larger batches, estimate media downloads, folder listings, and fallback version checks against the project's Drive REST quotas.

Sources [API key restrictions](https://docs.cloud.google.com/api-keys/docs/add-restrictions-api-keys), [public folder listings](https://developers.google.com/workspace/drive/api/guides/search-files#list_files_in_a_public_folder), [downloads](https://developers.google.com/workspace/drive/api/guides/manage-downloads), [resource keys](https://developers.google.com/workspace/drive/api/guides/resource-keys), [Drive quotas](https://developers.google.com/workspace/drive/api/guides/quotas), [GitHub Actions secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets), and [Vite environment variables](https://vite.dev/guide/env-and-mode).

### Background removal

The app runs the pinned MediaPipe Selfie Segmenter square model on the operator's device in the browser worker. The model and its WebAssembly runtime are served with the app and load when the first opaque portrait needs processing. Existing alpha transparency stays in place. Model downloads use ordinary site bandwidth, and running the model has no per-image API charge.

Review each generated cutout on its actual placement page. The approval controls become available after the preview renders. Use **Needs replacement** for weak edges, lost hair or shoulders, or extra people, then supply a better source photo or an existing transparent cutout. Empty or substantially unseparated masks fail before review. Export requires every generated cutout to be approved. Changes to job inputs clear the review, and the page manifest records the generated cutout hash and approval.

Sources [MediaPipe Image Segmenter](https://developers.google.com/edge/mediapipe/solutions/vision/image_segmenter), [model card](https://storage.googleapis.com/mediapipe-assets/Model%20Card%20MediaPipe%20Selfie%20Segmentation.pdf), and [model attribution](public/models/NOTICE.txt).

## Quality checks and guardrails

| Risk | Prototype control |
| --- | --- |
| Similar, reordered, or identical names | A unique exact full name within the selected batch takes precedence. An unambiguous reordered full name or other clear variant gets a review flag without blocking the PDF. Several plausible portraits or students require a designer to choose. A shared file remains blocked. |
| Same photo used for two students | File identity, source SHA-256, and a hash of canonical decoded portrait pixels. Lossy recompression or significant cropping requires a production similarity review stage. |
| Wrong data | Required values from formatted workbook cells, conflicting-batch and duplicate-ID checks, and row/page provenance. A wrong value in the source workbook or a correctly labelled file containing the wrong person still requires human verification. |
| Long text and missing glyphs | Measure by embedded font, wrap into allowed lines, and reduce to the readable minimum. Block fields that cannot fit or use unsupported glyphs. |
| Image overflow | Trim alpha margins, preserve aspect ratio, and center the portrait at the original frame's 338.969 pt height. Clip side overflow at the frame edges. Company logos fit inside their own frame. Unusable masks block export, and new cutouts go through template review. |
| Partial output | A blocking issue on an included row prevents final download. The page count must equal the number of included rows. Any explicit exclusions are recorded alongside the workbook, template, and image hashes. |

## Production path to 5,000 real portraits

1. Confirm the name and filename conventions and approved logo catalog. Check real samples with permission. Approve the original design, fonts, cropping, and minimum type sizes with the design team.
2. Validate the public Drive key and approved test folders against the hosted origin. Exercise inaccessible folders, restricted downloads, quota throttling, and a file changing midway through a job. Add durable local checkpoints.
3. Calibrate the local mask review on an approved sample of real portraits and add perceptual duplicate candidates. Keep identification decisions attached to an exact row and asset ID, with approvals in the manifest.
4. Add a memory-bounded production renderer. Checkpoint page chunks on disk and assemble a single final PDF on the team workstation. Studio holds the PDF object graph in memory and caps prepared images at 320 MiB. Five thousand images averaging 100 KB already total roughly 500 MB before PDF overhead. Measure actual file sizes and workstation performance.
5. Reopen the final PDF independently. Verify count, page order, text and image placement against the manifest. Render representative pages for each batch and every minimum-size text case. Exercise 100, 1,000 and 5,000 records on real-sized inputs, plus cancellation, disk-full, source changes, and restart.

## Prototype verification

The hosted build at `7cbea58` exported an 88.2 MiB, 353-page demo with the reference portrait height and successful downloads for all 353 Drive portraits. A separate comparison against the original found differences in text sizes, wrapping, baselines, and logo placement. See the handoff for the publication review status and the findings from the real-size run. [Hosted deployment](https://github.com/sumandebnath-prog/pibm-data-merge/actions/runs/48973150373) · [Audit summary](docs/HANDOFF.md#verification-and-limits)

The production build passed a Chrome test using 5,000 synthetic workbook rows, four batch folders, and 5,000 distinct small PNG portraits. The browser generated one 5,000-page PDF of approximately 7.45 MB in about 118 seconds including browser I/O and verification. Every PDF page was checked for the intended student text and matched to its original portrait hash. This is a correctness and scale test with small fixtures. It does not estimate throughput for production photo files or live Drive downloads.

A four-page synthetic preview was visually inspected. Separate tests confirmed that duplicate portrait content and an unfit text value block the finished PDF. A Chrome test with a mock public Drive API verified the Pages URL prefix, folder pagination and nesting, anonymous image downloads, PDF output, and blocked-referrer feedback. Real-photo similarity review and disk-backed restart remain production work.
