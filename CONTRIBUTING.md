# Contributing to LeadScout

Thank you for helping. LeadScout is small on purpose — a Manifest V3 extension with no build step and no dependencies — so it is easy to change, and the rules below keep it honest.

## The one rule

**Never invent data.** A name, a role, an email or a profile address is written only when a source published it. If a cell cannot be filled, it stays empty and says why. Every change is judged against this before anything else.

## Getting set up

1. Fork and clone the repository.
2. `chrome://extensions` → **Developer mode** → **Load unpacked** → the folder. (Edge: `edge://extensions`, same folder.)
3. Make your change, then press **↻** on the LeadScout card to reload it.

## Before you open a pull request

Run the checks from the repository folder. They need only Node 22 or newer.

```bash
node tools/test.mjs              # logic: parsing, ranking, the CSV contract, troubleshoot, and the background worker
node tools/diag_linkcheck.mjs    # every import resolves
node tools/eval-evidence.mjs     # the role classifier and the evidence verifier
powershell -ExecutionPolicy Bypass -File tools/e2e.ps1   # the real browser: real buttons, real files
```

All of them must pass. If your change adds behaviour, add a check for it — `tools/test.mjs` is one file and every check is a few lines; the ones named `worker:` run the real `background.js` against fixed pages, so a new lookup path can be proven without a network.

If you change anything a page shows (text, a button, a tooltip), press it in the real browser at least once. The test harness can start it for you: `tools\e2e.ps1`.

## How changes are written

- **One behaviour per pull request**, with a title that says what a user will notice.
- **Commit messages** follow `type(version): what changed` — for example `fix(2.5.7): keep the LinkedIn URL that was found` — because the version is the first thing a user reports.
- **The changelog is part of the change.** Add a row to the table in `README.md`, and bump `version` in `manifest.json`. Say what was wrong, what is different now, and what you could not verify.
- **Match the code around yours.** Comments explain *why*, in plain sentences; functions stay small and pure where they can be, so they can be tested without a browser.
- **The CSV contract is frozen**: exactly these ten columns, in this order — `PROSPECT_FIRST_NAME, PROSPECT_LAST_NAME, DESIGNATION, EMAIL_ID, COMPANY_NAME, COMPANY_SIZE, COUNTRY, INDUSTRY_TYPE, WEBSITE_NAME, LINKEDIN_URL`. A new column is a deliberate decision, not an accident in a pull request.

## Filing an issue

Say which version you are on, which browser, and what you pressed. Then press **🩺 Troubleshoot** and paste the report it offers to copy — it already holds what would otherwise take ten questions to collect.

## Terms

By contributing you agree that your contributions are licensed under the MIT License, like the project.
