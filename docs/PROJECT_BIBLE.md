# PIBM Placement Data Merge Project Bible

This guide follows a placement workbook from intake to designer review and final output. Use the [current handoff](HANDOFF.md) to check the deployed revision, test results, and open work. Update this guide alongside changes to the workflow or architecture. Follow the [agent instructions](../AGENTS.md) at the end of each task.

## Purpose and supported workflows

The design team receives placement workbooks with student and company names, portraits stored by batch, and a shared logo library. The project reduces manual file matching and builds placement materials with a traceable connection between each page and the original workbook row. The owner wants a low-cost internal workflow that operates without designer sign-in, supports folders synced to the workstation as well as public Drive sources, and handles monthly volumes that may total 5,000–10,000 pages across runs.

| Workflow | Entry point | Intended output |
| --- | --- | --- |
| Legacy InDesign data prep | `PIBM Placement Data Merge - Batch 25-27 v2.html` in the parent Windows workspace | Placement rows with photo and logo paths for Adobe InDesign Data Merge. The HTML exports CSV, XLSX, or UTF-16 tab-delimited text. InDesign lays out the pages. |
| Placement PDF Studio | `Placement PDF Studio/` in the Windows workspace, or the published GitHub Pages app | One A4 placement page per included student, a JSON page manifest, and a downloadable QC report when checks find issues. |
| Proofreading and corrections | Studio configured with the private Supabase Free pilot | One shared PDF and source workbook, reviewer marks and handoffs, targeted corrections, and a verified marked or final download. |

The legacy HTML has its own matching logic and state. It imports XLSX, XLS, or CSV, detects batches from a workbook column or worksheet names, and accepts separate local portrait folders per batch plus one logo folder. Photos and logos can be reviewed or corrected in the browser. Export options include InDesign `@` image headers, Windows or relative paths, filename-only paths, and selected or complete rows. Excel handling loads SheetJS from a CDN. CSV input and CSV export use the local HTML code.

The legacy source contains a student roster embedded in `defaultCsvData`. **Load built-in data** imports it. The initialization inspected during handoff restores settings, including saved folder paths and export preferences from `localStorage`. Browser file selections still require user access. Keep this HTML within the approved local workspace because its embedded roster travels with the file.

Studio is the active Git and deployment target. It imports the placement workbook directly, prepares and verifies the images, and generates the PDF in the browser. A CSV from the older tool is optional when its columns meet the workbook contract below. GitHub Pages serves the Studio bundle. Ordinary PDF generation runs entirely in the browser. The optional proofreading workflow uses a separately configured Supabase project for access, private files, and shared state. [Hosted Studio](https://sumandebnath-prog.github.io/pibm-data-merge/) · [GitHub repository](https://github.com/sumandebnath-prog/pibm-data-merge)

The Studio masthead pairs the PIBM wordmark with the institute and tool names. The local [wordmark](../public/brand/pibm-wordmark.png) and [tab icon](../public/brand/pibm-icon.png) use only the wordmark artwork from the approved A4 master. The PDF renderer continues to use the complete placement template for exports.

## Designer workflow

The **PDF builder** header links to the configured proofreading workspace and the A4 master. The setup area pairs the source controls with a **Sample** and **Blank** template viewer. Both images are static UI assets. The sample uses a fictional graduate and never reflects the current workbook. To verify a student, use the actual on-demand match preview, cutout review or generated PDF. Review sections appear as tabs when they contain records. **Return to setup** shows the existing source controls again.

1. Open Studio in a desktop browser. Upload the workbook and check the imported sheets, skipped sheets, row count, and detected batches.
2. Set **Results cutoff**. The app prints this label in every page footer. Use the workbook itself to choose the records for a release.
3. Choose one portrait source for each included batch and one shared company logo source. Each source accepts a local folder or a publicly viewable Google Drive folder link. A Drive-synced directory counts as a local folder.
4. Select **Check and build PDF**. The app indexes assets, matches portraits and logos, and reports blockers. Green rows say **Auto-selected** and indicate optional review. Red **Action required** rows require a designer's decision or a QC correction. A manual choice awaiting a rebuild appears in a neutral state.
5. In **Similar photo names to review**, use **Preview on template** to check the selected portrait in context. For a blocked job, the preview is a one-page draft with unavailable logo or text omitted. For a successful job, the app reads the required portion of the PDF already in the browser. Preview requests start on demand.
6. Resolve ambiguous portraits in **Issues to resolve**. Resolve a missing or ambiguous company logo once in **Company logo review** for the affected group. Use **Exclude from PDF** if a flagged student should be omitted from this job. **Restore student** returns the student to the next check. Rebuild after choosing a different asset or altering exclusions.
7. For automatically cut out photos, use **Review new cutouts**. Wait for each page preview, examine the edges and composition, and select **Approve cutout** or **Needs replacement**. The worker enables final export after all newly produced cutouts are approved. Existing transparent cutouts skip this approval step.
8. Download the PDF and page manifest. Check the page count and a representative sample. Download the QC report while a blocked job is under review. Record purposeful exclusions, then follow the publication review for the intended batch.

Studio keeps review choices and results in the browser session. Changes to inputs or selections invalidate the prepared results and require a rebuild. A new workbook starts a new review. Keep the source files and a copy of the delivered manifest if a job needs to be reproduced later.

### Publication review

The hosted release, a successful PDF export, and approval to publish that PDF are tracked separately. The worker checks required fields, match eligibility, source identity, and cutout approvals. Filename matching identifies the selected file. A source hash verifies its bytes. The operator checks that flagged portraits show the intended students and that workbook values come from the authoritative records.

Use the manifest's original worksheet and row to reconcile each PDF page and approved exclusion. When comparing with a reference PDF, account for approved exclusions before pairing pages. Check actual point sizes, line breaks, visible logo scale and placement, and portrait composition. The approved substitute fonts and the dynamic text fit can change wraps or vertical positions. Record the observed deviations in the private review.

Confirm any flagged portrait or placeholder value before publishing. If the approved correction requires editing data, use a separate publication workbook or verified asset copy and leave the supplied test inputs read-only. Re-export, then check the corrected pages against the new manifest. Owners can find exact page and worksheet references in the private fixture note and report. [Designer checklist](../README.md#before-publishing-a-student-pdf) · [Current handoff](HANDOFF.md#current-state)

## Workbook and sources

### Worksheet contract

The file input accepts `.xlsx`, `.xls`, and `.csv`. [workbook.js](../workbook.js) recognizes header aliases after lowercasing and removing separators. The following are the recommended labels.

| Purpose | Columns and rules |
| --- | --- |
| Student display name | `Name`. Preserve the workbook's full spelling. The template renders it in uppercase. |
| Placement | `Company`, `Profile`, `Sector`, and `Package`. A plain numeric package gets `LPA` in the PDF. A value with an explicit unit is printed as supplied. |
| Program and background | `Course`, `Specialization`, `Native City`, and `Grad College` are required. `Native State` is optional and is appended to the city when supplied. |
| Batch | `Batch` or `Cohort`. A batch-named sheet such as `2025-27` can supply the batch. The optional default is used for otherwise unlabeled rows. A conflicting worksheet and row batch raises a validation error. |
| Student ID | `Roll No` is optional. Keep leading zeros as text. Duplicate roll numbers within the same batch are a validation error. |
| Explicit image choice | `Photo File` and `Logo File` are optional overrides. Use an exact filename or a path relative to its selected source folder. Standard portrait matching works with student names and batch folders. |

The parser takes formatted worksheet values and preserves sheet and row order. It measures worksheet bounds from cells with values or formulas and ignores trailing formatting, whitespace, and cached dimension metadata. It scans the first 30 rows of that area for usable headers, supports up to 128 columns from the first populated column, and reports the actual populated range if it exceeds the scan limits. Sheets without recognized headers are reported as skipped. Blanks are skipped. The source workbook is capped at 5,000 populated student rows per run, before exclusions. A sheet name plus its original row number identifies a record through matching, review, and export. The proofreading viewer uses the same cell bounds and keeps the original workbook bytes.

### Portrait matching

- [image-assets.js](../image-assets.js) indexes PNG, JPEG including `.jfif`, and WebP by filename, filename stem, and relative path. A local review choice identifies the file with its relative path, size, and last-modified time. A Drive choice uses its file ID and listed version.
- [portrait-matching.js](../portrait-matching.js) looks inside the assigned batch. The workbook's explicit photo value and the designer's in-session override are resolved against that source. A unique exact full name takes precedence in automatic matching. Comparisons use case-insensitive names and allow formatting such as repeated spaces and underscores.
- [portrait-names.js](../portrait-names.js) covers normalized punctuation and accents, copy counters, doubled extensions, matching MBA or PGDM tags, reordered complete name parts, and supported middle-name or initial variations. It also recognizes tightly constrained spelling and truncation differences when other full name parts corroborate the candidate. Short partial matches can appear as suggestions for a manual decision.
- The confidence cutoff is 86%. Scores measure name similarity. An unambiguous complete reorder can score 94%, including a rotation such as `Aria June Quinn` and `June Quinn Aria`. A clear candidate at 86–89% can also be auto-selected. Several plausible files, several plausible students, and a selected file claimed by multiple rows require resolution. Students excluded from export still participate in the ambiguity check.
- File identity and raw and normalized portrait hashes catch repeated assignments and identical copies across rows. These checks have specific coverage for identical data and canonical decoded pixels. Re-lighting, significant cropping, or lossy recompression call for visual review or a future perceptual check. A confidently named file can still depict the wrong person. Use the template preview to verify high-risk examples.

### Company logos and exclusions

- [logo-matching.js](../logo-matching.js) checks explicit paths and exact names, then tries normalized legal suffixes, punctuation, copy suffixes, curated brand names, and anchored abbreviations. For example, `Federal Bank Ltd`, `EY Global Delivery Services`, and `KMK Ventures` can match typical filenames with copy numbers, abbreviations, or legal endings.
- Logo choices are grouped by company and any explicit workbook logo setting so a single choice can cover many students. If distinct companies claim the same logo or several files remain plausible, the group needs a choice. The list of affected students preserves the ability to omit an individual flagged student. The final manifest records the chosen logo and matching method for each page.
- The worker validates each excluded ID against the imported workbook and builds pages only for included rows. An empty selection blocks export. A fully excluded batch can skip its source lookup. Excluded names remain in the portrait identity checks, and the manifest records the original row and sheet for every exclusion.

## Rendering and review

The checked-in [blank A4 template](../output/pdf/placement-template.pdf) is a single page, roughly 595.28 × 841.89 points. It preserves institutional artwork from the approved InDesign reference and removes the sample-specific fields and images. The [four-page prototype preview](../output/pdf/synthetic-placement-preview.pdf) is a historical reference artifact. For a clean replacement template from the same reference revision, use [the extractor](../tools/extract_template.py) with separate source and destination paths. It requires Python, PyMuPDF, and pypdf and checks the expected reference object counts before removing sample content. An artwork revision needs deliberate field and frame review in `placement-type.js` and `render.js`.

1. [placement-type.js](../placement-type.js) loads the open fonts from the Studio origin. Geologica Black sets the name at 25 pt, Bold sets course at 22 pt, Regular sets specialization at 20 pt and the right-column fields at 15 pt, SemiBold sets role and sector at 16 pt and the cutoff at 13 pt, and ExtraBold sets the batch at 19.2334 pt. TeX Gyre Adventor Bold sets the package at 50 pt with 106.4% horizontal scaling. The tested package line came within 2% of the reference width. Plain numeric packages receive the `LPA` suffix. The fitter measures shaped glyphs, wraps at word boundaries, and keeps the reference baselines and leading where the text fits. The cutoff's ordinal uses the reference's superscript size and rise. Longer values use the available frame and reduce in size within the same face when necessary. Unsupported glyphs and values that still do not fit become QC issues. Previews and exports use the same fonts. [Font sources and licenses](../public/fonts/placement/NOTICE.txt)
2. The renderer decodes image bytes and preserves their aspect ratio. After trimming transparent margins, it centers portraits at the reference frame's full 338.969 pt height and clips any side overflow at the original frame edges. Company logos fit within their own frame. The app sends opaque portraits to [cutout.js](../cutout.js), which lazily loads the pinned MediaPipe Selfie Segmenter model and WASM runtime from the published app. Existing alpha images use their supplied transparency. Insufficient visible content or a mask with too little removed background is a QC blocker. The device handles inference in the browser worker.
3. The renderer embeds portrait colors as quality-92 JPEG at the prepared resolution, with a lossless grayscale soft mask for the original or generated alpha. Logos stay lossless and are cached. Duplicate checks use the raw and canonical pixel hashes before JPEG encoding. A generated cutout's manifest hash still identifies the prepared PNG. The worker holds the prepared document when new cutouts require approval.
4. [cutout-preview.js](../cutout-preview.js) uses PDF.js to render a selected placement page. Pending cutout review and draft previews use a single-page PDF where available. Completed PDF previews reuse the download blob and read ranges on demand. The browser releases the preview when the user closes it.
5. The final PDF opens for download only after blocking QC issues are resolved and newly generated cutouts are approved. The worker checks approval state before saving. The renderer verifies the page count against the included rows.

### Output contract

| Artifact | Scope |
| --- | --- |
| `PIBM-Placement-Results.pdf` | One A4 page per included student, in imported order. Browser blob download. |
| `PIBM-Page-Manifest.json` | Workbook, template, and bundled font SHA-256, the workbook student count, deliberate exclusions, each page's original sheet and row, student ID or null, name, batch, company, image paths and hashes, matching method, the font, lines, point size and horizontal scale of rendered fields, and generated cutout evidence where applicable. |
| `PIBM-QC-Issues.json` | Validation and generation blockers for student rows, matching choices, and grouped company-logo issues where applicable. |

The manifest is evidence for a specific build. It can identify the student row and selected bytes. Keep it with the PDF for reconciliation and treat it as student data.

## Code map and state boundaries

| File | Responsibility |
| --- | --- |
| [index.html](../index.html), [bootstrap.js](../bootstrap.js), [main.js](../main.js) | Selects the Studio or proofreading entry point and manages source inputs, matching review, previews, and export downloads. |
| [studio-ui.js](../studio-ui.js), [style.css](../style.css), [icons.css](../icons.css) | Presents the template example, source rows, build steps and review sections. The UI uses local Inter and Manrope fonts and Lucide icons. The renderer has its own fonts and A4 master. |
| [worker.js](../worker.js) | Workbook import and validation, batch inventory, match planning, build orchestration, print-ready PDF eligibility and review state. |
| [workbook.js](../workbook.js), [image-assets.js](../image-assets.js) | Worksheet schema and row identity, image types, indexed paths, file identity, and labels for choosing files. |
| [portrait-names.js](../portrait-names.js), [portrait-matching.js](../portrait-matching.js), [logo-matching.js](../logo-matching.js) | Name scoring, candidate ranking, ambiguity checks, asset assignment, and review grouping. |
| [drive.js](../drive.js) | Validated folder-link parsing, pagination, nested folders, resource keys, retryable requests, download diagnostics, and byte or version verification. |
| [placement-type.js](../placement-type.js), [render.js](../render.js), [cutout.js](../cutout.js), [cutout-preview.js](../cutout-preview.js) | Reference fonts and text fitting, template layout, image preparation, cutout inference, page and manifest creation, PDF serialization, and browser page previews. |
| [review/](../review/), [supabase/](../supabase/) | Proofreading workspace, local edit journal, proof rendering worker, private storage access, and shared-task database operations. |
| [vite.config.js](../vite.config.js), [package.json](../package.json), [Pages workflow](../.github/workflows/deploy-pages.yml) | Vite build, pinned dependencies and lockfile, ES module worker settings, and static deployment. |

`main.js` sends `import` and `generate` to a dedicated worker. The worker sends back workbook status, progress, `photoMatching`, `logoMatching`, blocking issues, `reviewCutouts`, or `finished`. Preview and approval messages carry the applicable review ID, request ID, and page number so stale responses can be discarded. Exports return PDF bytes and the manifest. Cancel terminates the active worker and reinitializes the workbook workflow. Preserve the worker-side approval check when modifying any export control.

## Local setup and release

Run these commands inside `Placement PDF Studio/` on the Windows workstation. GitHub Actions uses Node 24. Local verification during this handoff used Node 24.12.0.

```powershell
npm.cmd ci
npm.cmd run dev
npm.cmd run build
npm.cmd run preview
```

Open the loopback URL printed by Vite. The normal build writes `dist/`. To exercise the Pages asset prefix locally, build with `npm.cmd run build -- --base /pibm-data-merge/ --outDir work/pibm-data-merge` and serve `work/` over loopback HTTP. Open the app at `/pibm-data-merge/` under that server. This exercises paths for the A4 template, fonts, worker chunks, and WASM/model assets.

The public site uses GitHub Pages and the **Deploy Placement PDF Studio to Pages** GitHub Actions workflow. It runs on ordinary pushes to `main` or a manual dispatch, installs dependencies with `npm ci`, supplies the Pages base path and Drive key to Vite, uploads `dist/`, and deploys the Pages artifact. GitHub Pages Source is set to GitHub Actions. After an app push, verify the deployment completed for the intended revision and smoke-test the hosted URL. Documentation-only commits can use `[skip ci]` to retain the deployed app. Record hosted export evidence and the student PDF publication decision separately in the handoff. [Pages workflow runs](https://github.com/sumandebnath-prog/pibm-data-merge/actions/workflows/deploy-pages.yml)

Use the checkout's existing authorized GitHub credentials. Verify the remote, branch, and staged paths before committing. If Windows reports dubious ownership, use `git -c safe.directory=<absolute-checkout-path>` for that checkout. Keep global Git settings and repository credentials under the operator's management. In managed sessions, privileged Git and network commands can require tool approval.

### Drive configuration and download diagnostics

Studio uses a standard Drive API browser key named `VITE_GOOGLE_DRIVE_API_KEY`. Local setup uses the ignored `.env.local`. GitHub Pages injects the repository secret with the same name during its build. The bundled key is visible to the browser. Restrict it to Drive API and the intended website origins in the owner's Google Cloud project. Rebuild after rotating it. Use the workstation origin configured for local tests and the GitHub Pages origin for hosted tests. See the [README setup instructions](../README.md#public-google-drive-setup) for configuration steps.

Public Drive access uses viewer links that allow anonymous downloads. The adapter lists metadata recursively and skips shortcuts. It uses Google's dedicated `/download/drive/v3/` route for file bytes. For media without a resource key, it sends the bundled browser key in Google's `key` query parameter, so the browser can send a simple GET. Resource-key requests retain the required header. The adapter reads each response directly into an array buffer and verifies its SHA-256 checksum against the listing when available. It asks Drive for a fresh version when the listing lacks a checksum. Temporary HTTP failures and interrupted body reads are retried with backoff. In browsers with WebCodecs support, the renderer decodes common Drive image formats directly from the verified buffer and closes the decoded frame after drawing it. Local images continue to use the browser's file decoder. [Google API media routing](https://developers.google.com/discovery/v1/using#media-download) · [Google API system parameters](https://docs.cloud.google.com/apis/docs/system-parameters) · [Drive checksum field](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)

A successful folder listing proves metadata access. Test an individual media download from the target origin to verify delivery. The standard API route returned an automated-query 403 for some files when it was used for media. The HTML response lacked the cross-origin header, so Chrome reported a generic fetch failure. For future failures, check the effective website restriction, file download permission, resource key, and actual media or preflight response. A Drive-synced local directory provides a local-input route for the same files.

GitHub Pages serves the interface, model assets, and browser code. Designers handle inputs and output on their workstation. Keep actual workbooks, portraits, fixture links, manifests, QC reports, and generated student PDFs in approved private locations. The checked-in template and synthetic preview are the approved examples. Keep `.env.local`, `work/`, and `dist/` out of commits. The README's hosting and quota comparisons are dated research. Recheck current provider terms and limits before using them for new planning.

### Proofreading pilot configuration

The proofreading frontend uses `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` from the ignored `.env.local` or its build environment. GitHub Pages supplies the Drive browser key and includes the Supabase browser configuration when `STUDIO_PROOFREADING_ENABLED` is `true`. The workflow checks the API version, effective Pages origin, and guest boundary before deploying static assets. Supabase migrations, Edge Function updates, and server credentials are configured in Supabase. The database enforces private file parts, two active windows per invitation, and task completion that requires a verified PDF save and separate owner confirmation. The initial project has one registered owner. The browser journals review and edit operations in IndexedDB before upload, then retries on reconnect. Candidate generation redraws affected pages against the original template and assembles a clean PDF and manifest. [Local setup](../README.md#local-setup-for-the-proofreading-pilot) · [Pages setup](../README.md#enable-proofreading-on-github-pages) · [Architecture and tests](PROOFREADING_IMPLEMENTATION_PLAN.md)

API v3 adds published revisions to an active review. The owner publishes a PDF and matching manifest after a reviewer handoff. The database promotes one complete staged revision against the same review version in a single transaction. Both invitation types keep their URLs and can load the new version. Annotation coordinates stay tied to their published version, and an earlier issue stays visible in the timeline and marked-PDF issue summary. An interrupted upload can resume or be replaced, while the last published proof stays available. The original and up to two corrected releases share the same task storage prefix for confirmed cleanup. [Revisions migration](../supabase/migrations/20261212000300_proofreading_revisions.sql)

If a collaborator saves first, the pending correction stays in IndexedDB. The workspace shows the most recent saved value alongside the pending one. The reviewer can explicitly apply it against that version or discard it. If another change arrives before submission, the server keeps requiring a new comparison.

The proof viewer fits the available space by default and offers a width-fit mode for closer reading. The drawing overlay and numbered comment markers share the PDF's normalized coordinates in both modes. Each mark opens its own anchored comment editor. Saved comments reopen from the PDF or the page's comment list. Comments are marked pending until the journal syncs. The inspector keeps comments, workbook, corrections, and owner actions accessible while the PDF stays in place on desktop. Both invitation types can download the exact original workbook from the Workbook panel. Downloads reuse the workbook blob already loaded through private Storage and retain its bytes, including hidden sheets.

## Limits and test runbook

| Limit | Consequence |
| --- | --- |
| 5,000 imported student rows | Workbook validation blocks a bigger single run. This is a per-run limit for Studio. |
| 30 MiB per source image and 60 megapixels decoded | A source over the limit triggers an image issue. |
| Prepared portrait and logo maximum side of 1,100 and 640 pixels | The renderer scales down before embedding and preserves the frame fit. |
| 320 MiB prepared image budget per document | Counts portrait JPEGs and their compressed soft masks, plus prepared logo PNGs. Large jobs can reach the budget before the row cap because the browser keeps the PDF object graph in memory. |
| In-browser review session | Choices and cutout approval require rebuilding after a reset. Large durable jobs would need checkpointing and memory-bounded PDF assembly. |

The repository has build scripts and documented smoke tests. Perform regression checks using disposable workbooks and assets. Playwright and a local PDF reader such as PyMuPDF can automate browser and PDF inspection when installed. Use the following checks for the affected feature.

| Scenario | Evidence to capture |
| --- | --- |
| Workbook intake and batch isolation | Use repeated names across different batches, distinct filenames or hashes, an optional roll number, a skipped sheet, and an invalid duplicate ID. Confirm one folder picker per batch and preserve source sheet and row. |
| Photo variations and ambiguity | Cover exact selection, full-name reorder, copy suffix, double extension, matching course tag, small spelling differences, and a competing candidate. Check the green and red states and verify chosen portraits against the manifest. |
| Company logo grouping | Use a legal suffix, a known abbreviation, `.jfif`, and an ambiguous logo shared by multiple rows. Confirm one manual choice covers the intended group. |
| Exclusions and cutouts | Verify exclude, restore, and contiguous PDF page numbering. Use an approved opaque test photo and a transparent PNG. Confirm an unapproved cutout blocks final export and an existing transparent file follows the direct path. |
| Previews and hosted assets | Open a flagged page, compare layout to the final PDF, close it, and select another. Smoke-test the Pages base path and PDF.js/MediaPipe loading when those features change. |
| Drive success and failure | Use a mock for repeatable nested-folder, access, and download failures. When the owner authorizes real fixtures, exercise the actual hosted origin read-only. Record matching results independently from media delivery and PDF export. |
| Reference comparison | Pair original and generated pages by worksheet provenance and approved exclusions. Compare rendered text, point sizes, wraps, portrait composition, and visible logo placement. Record identity or source data issues for manual verification before publication. |
| Scale | Use unique portrait content for each student. Check PDF page count and order, workbook sheet/row provenance, manifest image hashes, and output text. Label the fixture size and whether image bytes were representative. |

Use the [handoff](HANDOFF.md#verification-and-limits) for measured coverage. The archived 5,000-row synthetic export used small assets. Validate real-size performance and Drive delivery separately before making operational throughput commitments.
