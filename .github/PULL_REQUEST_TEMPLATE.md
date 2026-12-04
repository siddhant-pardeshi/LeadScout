<!-- Thank you. CONTRIBUTING.md has the details; this is the short version. -->

**What a user will notice**

One or two sentences, in the words of the pull request title.

**What was wrong, and why**

The cause, as far as you could establish it — and how you checked. If a source page, a search answer or a service behaved in a way that led here, say what it really returned.

**Checks**

- [ ] `node tools/test.mjs` passes, and a check was added for the new behaviour
- [ ] `node tools/diag_linkcheck.mjs` passes
- [ ] `powershell -ExecutionPolicy Bypass -File tools\e2e.ps1` passes
- [ ] The change was pressed in the real browser, not only unit-tested
- [ ] `version` in `manifest.json` is bumped and the changelog in `README.md` has a row for it

**Not verified**

Anything you could not check from where you are — for example a provider's live answer without a key — said plainly, so the next person knows what is still unproven.
