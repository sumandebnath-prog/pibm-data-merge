# Working on Placement PDF Studio

For each project task, read the [Project Bible](docs/PROJECT_BIBLE.md) for architecture and workflow, and the [handoff](docs/HANDOFF.md) for the current release, verification, and blockers. Read the relevant code before treating any documentation as current. Use the [README](README.md) for setup, designer instructions, and publication checks.

## Project boundaries

- This directory is the public GitHub repository. The current app is published through GitHub Pages from `main`.
- The optional proofreading workspace uses its own Supabase Free project. Record the Pages revision and the hosted pilot API version separately. Use the [pilot setup and test instructions](README.md#local-setup-for-the-proofreading-pilot) for collaboration tests.
- The parent Windows workspace also contains the legacy InDesign data-prep HTML and a local fixture note. Keep the legacy file with its embedded roster, private fixture links, student workbooks, image paths, outputs, and credentials outside tracked files and the Pages build.
- Treat owner-provided workbooks, folders, and Drive files as read-only. Use synthetic fixtures for regression coverage and keep temporary inputs and outputs under `work/` or a local temporary directory.
- Keep worksheet provenance, within-batch identity checks, explicit exclusions, and generated-cutout approval checks intact when changing the workflow. Treat the worker as the authority for export eligibility.

## Update the handoff before closing each task

1. Update **Current state** and **Next verification or work** in [HANDOFF.md](docs/HANDOFF.md) with any changed scope, shipping state, unresolved issue, or decision. Clear resolved blockers there and preserve the evidence in the task log.
2. Add a short dated **Task log** entry, including for an investigation that produces no code changes. Record the requested outcome, what changed or was learned, what was actually verified, and any remaining blocker. Name the build, commands, fixture class, or deployed revision that supports the result. Use aggregate results for real data and keep private source links local.
3. Update the relevant [Project Bible](docs/PROJECT_BIBLE.md) section whenever behavior, architecture, inputs, guardrails, configuration, or the release workflow changes. Update [README](README.md) when setup or the operator-facing instructions change.
4. Review the documentation and implementation diff together. Include applicable documentation changes with the delivery. Record the pushed branch revision, the deployed app revision, and the tested export when they apply. Track student PDF publication status separately from the hosted export test. Keep exact student and page-level findings in the private workspace.

Use the existing tests and reproduce the affected path with small fixtures when the task changes behavior. Check the workbook, PDF, and manifest together when verifying an export. Record skipped checks and the reason in the handoff.
