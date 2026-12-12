# PIBM Placement Data Merge handoff

Updated 12 December 2026, Asia/Kolkata. Start with the [Project Bible](PROJECT_BIBLE.md) and [agent instructions](../AGENTS.md), then use this file to pick up the current state and the next check. Keep the table and task log current when closing a project task.

## Current state

| Area | State |
| --- | --- |
| Application release | GitHub Pages deployed `7cbea58` from `main`. A fresh Chrome session exported the real 353-page demo with reference-sized portraits, bundled fonts, and Drive checksum verification. [Hosted deployment](https://github.com/sumandebnath-prog/pibm-data-merge/actions/runs/48973150373) |
| Published app | GitHub Pages serves the browser-only studio. Node 24 builds it through the repository workflow. The configured Actions secret is `VITE_GOOGLE_DRIVE_API_KEY`. [Open Studio](https://sumandebnath-prog.github.io/pibm-data-merge/) |
| Branding | The Studio header and favicon use the PIBM wordmark from the approved A4 master. The tested build displays the full institute name and uses the blue and gold identity. The PDF export uses the original approved master. |
| PDF typography | Studio bundles five Geologica weights and TeX Gyre Adventor Bold. The open faces match the reference's typographic roles, and the renderer keeps the original frames, default sizes, and the cutoff superscript. The 354-row demo passed the typography check using these fonts. |
| Portrait placement | The hosted renderer fills the 338.969 pt reference frame height and clips side overflow. All 353 corrected demo frames were checked. The previous export had a median portrait height of 249.5 pt. |
| Matching | The supplied demo contains 354 rows. All 330 prior portrait assignments were preserved and 18 formerly blocked rows became automatic matches, including 11 reordered complete names. The initial live check showed 65 optional name flags and six rows requiring a choice. The demo matched all 44 company logos, including JFIF assets and known brand variations. |
| Review | Soft portrait matches and company logo aliases can be inspected in the browser. Green means auto-selected, red means manual action, and neutral covers choices awaiting a rebuild and exclusions. The manifest lists the students deliberately omitted from a build. |
| Real demo export | Verified 353 PDF pages and 353 manifest entries from the 354-row workbook. The owner approved five portrait selections and one exclusion for a duplicate assignment. All 353 media requests returned HTTP 200. The PDF was 88.2 MiB. The workbook and both source folders were kept read-only. |
| Reference comparison | The full-batch audit flagged 270 paired pages for page-specific differences. The most visible layout exceptions include undersized company logos. Review layout differences against the intended reference fidelity. |
| Student PDF publication | Hold the current export until two differing portraits and one placeholder college value are verified against the authoritative records and checked in a fresh export. The private report contains the exact PDF pages, worksheet rows, and comparison images. |
| Legacy HTML | The parent workspace has the separate Adobe InDesign path-export tool. The inspected file initializes saved settings and includes a built-in roster loaded by an explicit button. The HTML contains student data and belongs in the local workspace. The documentation task inspected its code and export options. A fresh legacy browser or 12,000-row legacy export verification remains pending. |

The Windows workspace has a local-only fixture note in its parent directory. Agents using another checkout can use synthetic data or request approved representative inputs from the owner. Treat all supplied demo sources as read-only. Keep actual student names, Drive folder links, file inventories, and generated PDFs outside this public repository.

## Next verification or work

1. **Publication hold.** Confirm the two portraits and the placeholder college value against authoritative records. Re-export and verify the affected pages and their manifest entries. Preserve the approved exclusion unless its distinct portrait is supplied and the owner approves inclusion.
2. **Reference layout exceptions.** If close visual parity is required, review the largest logo sizing differences first, then review text wrapping and baseline differences. The reference PDF includes manual layout choices that differ from the dynamic fitter.
3. **Representative capacity test.** The 353-page demo establishes one real-size run. Record peak memory for larger batches on the designer workstation. The existing 5,000-row benchmark used small synthetic inputs.

## Verification and limits

| Check | Observed result |
| --- | --- |
| Latest matched names and guardrails | Live browser test exported synthetic rows for name reordering, filename suffixes, punctuation, course tags, and close spelling or truncation differences. It checked original names, rendered page text, page count, and selected portrait hashes. A genuinely different numbered portrait pair stayed in manual review. |
| Demo inputs | Compared 354 workbook rows with the Drive inventory in read-only tests. The listing had 568 entries, including 566 PNGs and two Photoshop files. Initial review identified six rows requiring action. The owner approved five selections and one exclusion. The real logo inventory had zero unresolved company groups. |
| Open-font composition | Measured the reference text against six open families. Geologica matched Alfabet most closely on average across the tested weights. TeX Gyre Adventor Bold came closest to the package glyph shapes among the tested package candidates. On the reproduced reference page, the role and package lines were within 2% of the original widths. The read-only demo fitted all 354 rows, and a 256-page synthetic export verified workbook order, source hashes, embedded fonts, and long and accented text. |
| Drive failure and progress | A simulated failed media request produced a download-specific issue. The renderer refreshed progress during a delay before reaching 25 pages. In the read-only real audit, the old media route returned 53 HTML 403s without CORS among 348 matched files. The dedicated media route returned 348 valid 16-byte PNG signature responses. On the live release all three sampled media preflights returned 503 and each retry downloaded a full image with a 200 response. |
| Hosted full demo | The updated worker downloaded and checksum-verified all 353 approved portraits in one Chrome run. All 353 pages were A4 and used the expected bundled fonts. Verification reconciled worksheet order, the approved selections and exclusion, rendered text and line breaks, 353 portrait and 44 logo hashes, and the original alpha masks. All portrait frames matched the reference clip, height, and anchors. Twelve pages and a direct before-and-after comparison were inspected visually. |
| Export controls | Browser tests exercised excluded and restored students, blocked export for an empty inclusion set, page renumbering, and preservation of excluded names in identity checks. New cutouts required approval. A transparent photo skipped cutout review. An approved rendered preview matched the exported design. |
| Earlier scale coverage | A 1,000-row browser regression produced and independently checked 1,000 pages, including 750 automatic variants. The earlier 5,000-row synthetic export used four batches and small unique transparent PNGs. It produced about 7.45 MB in about 118 seconds including browser I/O and verification. See [README](../README.md#prototype-verification) for baseline notes. |
| Current bounds | The app accepts up to 5,000 imported rows per run. Source image, decoded pixel, and prepared image limits are described in the [Project Bible](PROJECT_BIBLE.md#limits-and-test-runbook). Representative production throughput still needs measurement. Durable job checkpointing remains future implementation work. |

## Task log

Newest entries go first. Add the date and requested outcome, the applicable revision or files, the evidence, and any follow-up. Keep earlier context in Git history and the milestones below.

### 12 December 2026 · Synchronize project documentation and publication status

Updated the README, Project Bible, handoff, both instruction files, and private fixture note to reflect the verified hosted export and the publication hold. Corrected the Drive checksum and portrait sizing descriptions. The private fixture note now identifies the full-batch reference and links to the detailed review. This was a documentation update. GitHub Pages continues to serve `7cbea58`, and the existing export remains pending the three manual checks.

### 12 December 2026 · Compare the live portrait release with the full reference

Compared all 353 corrected pages with their original counterparts, using the 354-page reference, the approved worksheet row mapping, PDF text and object geometry, and full-page raster screening. At the recorded thresholds, 17 pages had local font-size differences, 118 wrapped identical wording differently, 180 had a vertical baseline shift, 62 had wording, case, or punctuation differences, and 17 had a visible logo size or position change. The package figures retain 50 pt throughout. Reviewed all 44 logo comparisons and the strongest portrait outliers visually. Two pages show a different portrait and one college field contains a placeholder. The report flags those pages separately for manual review.

Confirmed GitHub Pages run `48973150373` completed successfully for `7cbea58`. The live index and worker returned HTTP 200, and the worker name matched the corrected browser export. The audit changed only this handoff. Student files and the detailed report are private workspace artifacts. [Verified deployment](https://github.com/sumandebnath-prog/pibm-data-merge/actions/runs/48973150373)

### 12 December 2026 · Restore the original portrait scale

Measured the placement rectangles in the owner's 354-page design PDF and the previous 353-page Studio export. The original portraits generally fill a 338.969 pt high frame. The old width-first fit left a median height of 249.5 pt. The renderer now scales the trimmed portrait to the reference height, centers it horizontally, and clips side overflow to the original rectangle. An alpha-mask check on the previous 353 supplied cutouts confirmed the new clip keeps the visible upper 45% of each cutout within the frame. The Pages-prefix build and two Chrome exports covering wide and narrow synthetic portraits passed. Verified exact alpha samples, frame dimensions, aspect ratio, logo encoding, and manifest hashes.

The hosted `7cbea58` build exported 353 pages with all 353 Drive downloads returning HTTP 200. Measured every portrait's frame clip, height, baseline, center, and aspect ratio against the supplied reference. Compared twelve rendered sample pages and the first student's original, previous, and updated layouts. The corrected manifest is byte-identical to the previous manifest. The Excel workbook and both source folders were kept read-only and verified unchanged. [Verified deployment](https://github.com/sumandebnath-prog/pibm-data-merge/actions/runs/48973150373)

### 12 December 2026 · Fix prepared-image size and retry the live demo

The owner approved 353 pages after two rows claimed the same portrait and the exact match took precedence. An earlier build reached HTTP 200 on 350 media requests but reported 162 Drive errors. The adapter now verifies the listed SHA-256 checksum when available and keeps the version check for other files. Studio embeds portrait colors as JPEG with a lossless alpha mask and keeps logos as PNG. The existing 320 MiB guard applies to the smaller prepared assets. The Pages-prefix build and five focused Drive checks passed. A synthetic Chrome export preserved the portrait's prepared dimensions and every alpha sample. The logo stayed lossless, and the PDF text and manifest source hashes matched.

The hosted `fcb77e7` run eliminated the per-image metadata calls but still hit persistent body-read errors after about 2 GiB of source portraits. The export runner was stopped after repeated failures. The `0a7c8ae` follow-up reads image bodies into array buffers and uses direct WebCodecs decoding where supported. Local Chrome checks passed for synthetic Drive and local input, including exact alpha samples. The hosted export finished with 353 HTTP 200 media responses, 14 HTTP 200 metadata responses, and no failed requests. The PDF and manifest had 353 verified entries with one deliberate exclusion. The PDF was 88.2 MiB including 87.6 MiB of embedded image streams. Twelve sampled pages covered manual choices and long fields. The workbook SHA-256, local logo inventory, and all 568 Drive inventory entries matched their pre-run values. [First image-budget deployment](https://github.com/sumandebnath-prog/pibm-data-merge/actions/runs/48969841574) · [Verified follow-up deployment](https://github.com/sumandebnath-prog/pibm-data-merge/actions/runs/48971115119)

### 12 December 2026 · Publish the open-font release handoff

Recorded the deployed revision and hosted verification in the handoff, and checked the font and fitting descriptions against the renderer. This documentation update keeps the existing Pages release in service. The full export with the real demo remains the next check.

### 12 December 2026 · Use the closest open fonts in Studio

The owner approved open substitutes. Bundled Geologica and TeX Gyre Adventor Bold with their licenses and removed the prototype font-picker requirement. Retained the reference artwork, default point sizes, leading, and image frames. The text fitter checked the 354-row workbook read-only with no overflow or missing-glyph issues. It also fitted 5,000 rows using repeated representative values. The Pages-prefix build exported a local reference sample and 256 synthetic pages. Verified workbook, template, font, and image hashes, line breaks, point sizes, and valid embedded outlines. Checked the rendered reference and long-text pages. GitHub Pages deployed `b173a76` and the hosted three-page synthetic export passed. The real workbook, Drive portrait folder, and local logo folder were read-only. The full real PDF export remains unverified.

### 12 December 2026 · Compare font options without buying standalone files

Reviewed the Adobe catalogs for both reference families and Adobe's desktop PDF embedding guidance. The original InDesign document can be merged on an existing licensed workstation if its exact font styles resolve. The initial candidates for browser export were Montserrat in the five corresponding weights and TeX Gyre Adventor Bold for the package. The strict-font prototype stayed local while the owner chose a workflow. [Adobe Fonts licensing](https://helpx.adobe.com/fonts/web/font-licensing/font-licensing.html) · [InDesign Data Merge](https://helpx.adobe.com/indesign/desktop/automation-and-scripting/merge-data/merge-records.html) · [Montserrat license](https://github.com/google/fonts/blob/main/ofl/montserrat/OFL.txt) · [TeX Gyre Adventor](https://ctan.org/pkg/tex-gyre-adventor)

### 12 December 2026 · Restore the original placement PDF typography

Measured the supplied design's fonts, point sizes, optical spacing, leading, superscript, and image frames. Updated `placement-type.js` and the renderer to fit each field with its reference face and keep the original size when space permits. The font picker accepts the six matching source faces and the worker validates glyph coverage and print font embedding. Files in the owner's `assets/` directory were read-only and excluded from the worktree diff and Pages build. The reference PDF and checked-in static artwork stayed byte-identical.

The local Pages-prefix production build passed. Temporary local test fonts wrapped the original PDF's own limited glyph subsets in OTF containers to verify that the rendered page uses those outlines. The reference row matched the size, line breaks, and measured glyph origins to within 0.3 pt. A 256-page synthetic browser export verified wrapping, same-face size reduction, page order, embedded outline streams, and the workbook, font, and image hashes in the manifest. A separate check fit typography for 5,000 rows with the same limited glyph fixtures. Overflow and missing glyphs blocked export with row-level QC messages. The full fonts were unavailable, so the strict-font prototype stayed local.

### 12 December 2026 · Brand Placement PDF Studio

Replaced the text-only PIBM label with the approved-template wordmark, the full institute name, and a matching favicon. Used a responsive masthead and institute colors in the interface. Both the local Pages-prefix production build and the live `8d866ba` release passed Chromium checks at 320, 375, 768, and 1,440 pixels, including the favicon, visible keyboard focus, and the A4 template link. Reviewed desktop and mobile captures. A one-row synthetic workbook produced a one-page PDF and manifest with the original template hash, workbook provenance, and source image hashes. Real sources were unnecessary for this interface change.

### 12 December 2026 · Fix Drive photo download 403 responses

The old `/drive/v3/` route returned an automated-query HTML 403 with no CORS header for some portrait media requests, even though folder metadata loaded. Switched `drive.js` to the dedicated `/download/drive/v3/` route for media. After deploying `14f8652`, Chrome's trace showed status 503 for the media `OPTIONS` preflight while replaying the same `GET` returned 200. The `a68650e` follow-up retries public media without custom headers after this kind of network failure. On the live release the trace showed the expected sequence of 503 preflight and 200 GET for each of three real photos. Chrome exported only those three rows and the corresponding PDF and manifest checks passed. The original workbook, portrait folder, and logo folder were read-only throughout. Seven focused `node --test` cases passed, as did the Vite build with the Pages base path. The full 354-row export remains unverified.

### 12 December 2026 · Project documentation and agent handoff

Created the Project Bible, handoff, repository instructions, and Windows workspace entry point. Added a local-only fixture note outside the public repository. Inspected the legacy HTML initialization and exports, Studio entry points, A4 template artifacts, dependency configuration, and the release workflow. Queried GitHub to verify the latest functional deployment and the name of its Drive secret. Validated 52 local document links and anchors and scanned the public docs for private fixture paths and credential values. Use the verification table for the app's existing test results.

### 12 December 2026 · Audit portrait filename variants

The owner asked to identify and implement obvious matching improvements using the actual demo. Added support for unambiguous reordered names, filename artifacts, matching course tags, and constrained spelling or truncation variants in `a41894b`. Verified 18 new automatic assignments and all 330 prior chosen files. Diagnosed an independent media-delivery failure during the deep demo test and shipped clearer error and progress reporting in `c241072`. The synthetic export and hosted checks passed. Six portrait choices and real media delivery remain open for the full demo PDF.

### 12 December 2026 · Company logos

`6650281` introduced normalized company matching, curated alias and abbreviation handling, JFIF support, and grouped logo review. The owner reported obvious variants such as Federal Bank, EY GDS, and KMK Ventures. The live read-only demo matched all 44 companies across 354 rows. The synthetic export verified actual embedded logos and their manifest hashes. A designer can resolve a logo choice once for the affected group.

### 11–12 December 2026 · Review and exclusions

`4fa5b9f` added on-demand placement previews. `58e207b` made auto-selection clear and allowed draft previews during a blocked build. `b905044` added reversible exclusions and an audit list in the manifest. `08c7f27` applied green auto-selection and red manual-intervention styles. Browser checks exercised workflow transitions and exports.

### 11 December 2026 · Portrait matching, cutouts, and hosting

`2785f53` first published Studio to GitHub Pages. `b4e19c5` fixed asset URLs under the Pages prefix. `4c92db7` added exact full-name matching within a batch, then `7e6f446` added common filename variants and confidence review. `b90d2fa` added local MediaPipe cutouts and mandatory approval for generated masks. The older InDesign HTML continued as a separate local workflow.
