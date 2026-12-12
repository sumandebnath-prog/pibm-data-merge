# PIBM Placement Data Merge handoff

Updated 12 December 2026, Asia/Kolkata. Start with the [Project Bible](PROJECT_BIBLE.md) and [agent instructions](../AGENTS.md), then use this file to pick up the current state and the next check. Keep the table and task log current when closing a project task.

## Current state

| Area | State |
| --- | --- |
| Release | GitHub Pages deployed `a68650e` from `main`. A signed-out Chrome smoke test on the live release verified recovery from 503 preflights for three previously blocked photos. [Deployment run](https://github.com/sumandebnath-prog/pibm-data-merge/actions/runs/48941505825) |
| Published app | GitHub Pages serves the browser-only studio. Node 24 builds it through the repository workflow. The configured Actions secret is `VITE_GOOGLE_DRIVE_API_KEY`. [Open Studio](https://sumandebnath-prog.github.io/pibm-data-merge/) |
| Branding | The Studio header and favicon use the PIBM wordmark from the approved A4 master. The tested build displays the full institute name and uses the blue and gold identity. The PDF export uses the original approved master. |
| Matching | The supplied demo contains 354 rows. All 330 prior portrait assignments were preserved and 18 formerly blocked rows became automatic matches, including 11 reordered complete names. The latest live read-only check showed 65 soft flags in total and 6 hard portrait flags, each with a specific suggested file. The test demo's 44 companies match a logo, including JFIF assets and known brand variations. |
| Review | Soft portrait matches and company logo aliases can be inspected in the browser. Green means auto-selected, red means manual action, and neutral covers choices awaiting a rebuild and exclusions. The manifest lists the students deliberately omitted from a build. |
| Real demo export | The corrected media endpoint returned valid PNG signatures for all 348 automatically matched portraits. The live release exported a three-page PDF and manifest using three real portraits that failed on the baseline. Validated the workbook hash, sheet and row provenance, rendered student names, and portrait and logo hashes. The six unresolved portrait choices and full real demo export remain open. |
| Legacy HTML | The parent workspace has the separate Adobe InDesign path-export tool. The inspected file initializes saved settings and includes a built-in roster loaded by an explicit button. The HTML contains student data and belongs in the local workspace. The documentation task inspected its code and export options. A fresh legacy browser or 12,000-row legacy export verification remains pending. |

The Windows workspace has a local-only fixture note in its parent directory. Agents using another checkout can use synthetic data or request approved representative inputs from the owner. Treat all supplied demo sources as read-only. Keep actual student names, Drive folder links, file inventories, and generated PDFs outside this public repository.

## Next verification or work

1. **Real full-PDF smoke test.** Resolve or explicitly exclude the six flagged rows for the test session, review any generated cutouts, and download the PDF and manifest. Compare the page count with the included rows and check the placement text and image selections for a sample. Record matching and full export separately.
2. **Representative capacity test.** Record input file sizes and peak browser memory on the designer workstation with real-size images. The 5,000-row benchmark established correctness for small synthetic inputs. Future throughput work can explore bounded rendering, resumable checkpoints, and perceptual duplicate review after measurement.

## Verification and limits

| Check | Observed result |
| --- | --- |
| Latest matched names and guardrails | Live browser test exported synthetic rows for name reordering, filename suffixes, punctuation, course tags, and close spelling or truncation differences. It checked original names, rendered page text, page count, and selected portrait hashes. A genuinely different numbered portrait pair stayed in manual review. |
| Demo inputs | Compared 354 workbook rows with the Drive inventory in read-only tests. The Drive listing had 568 entries, including 566 PNGs and two Photoshop files. Six unresolved portraits have targeted suggestions. The real logo inventory had zero unresolved company groups after the logo changes. |
| Drive failure and progress | A simulated failed media request produced a download-specific issue. The renderer refreshed progress during a delay before reaching 25 pages. In the read-only real audit, the old media route returned 53 HTML 403s without CORS among 348 matched files. The dedicated media route returned 348 valid 16-byte PNG signature responses. On the live release all three sampled media preflights returned 503 and each retry downloaded a full image with a 200 response. |
| Export controls | Browser tests exercised excluded and restored students, blocked export for an empty inclusion set, page renumbering, and preservation of excluded names in identity checks. New cutouts required approval. A transparent photo skipped cutout review. An approved rendered preview matched the exported design. |
| Earlier scale coverage | A 1,000-row browser regression produced and independently checked 1,000 pages, including 750 automatic variants. The earlier 5,000-row synthetic export used four batches and small unique transparent PNGs. It produced about 7.45 MB in about 118 seconds including browser I/O and verification. See [README](../README.md#prototype-verification) for baseline notes. |
| Current bounds | The app accepts up to 5,000 imported rows per run. Source image, decoded pixel, and prepared image limits are described in the [Project Bible](PROJECT_BIBLE.md#limits-and-test-runbook). Representative production throughput still needs measurement. Durable job checkpointing remains future implementation work. |

## Task log

Newest entries go first. Add the date and requested outcome, the applicable revision or files, the evidence, and any follow-up. Keep earlier context in Git history and the milestones below.

### 12 December 2026 · Brand Placement PDF Studio

Replaced the text-only PIBM label with the approved-template wordmark, the full institute name, and a matching favicon. Used a responsive masthead and institute colors in the interface. The Pages-prefix production build passed Chromium checks at 320, 375, 768, and 1,440 pixels, including the favicon, visible keyboard focus, and the A4 template link. Reviewed desktop and mobile captures. A one-row synthetic workbook produced a one-page PDF and manifest with the original template hash, workbook provenance, and source image hashes. Real sources were unnecessary for this interface change.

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
