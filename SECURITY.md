# Security Policy

## What LeadScout handles

LeadScout is a browser extension with no server of its own.

- **API keys** (Groq, Gemini, OpenRouter, Hunter.io, Serper, Brave Search, a custom endpoint) are saved in `chrome.storage.local` of the browser profile you use, and are sent only to the provider they belong to — in a request header, never in a URL. They are not synced, not uploaded, and not otherwise transmitted.
- **Research results** (names, roles, emails, profile addresses read from public pages) are kept in the same local storage until you clear them.
- **The pages it reads** are public search results and public pages you can open yourself, plus the LinkedIn company pages of your signed-in session.

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Use GitHub's private vulnerability reporting on this repository: **Security → Report a vulnerability**. If it is not enabled for your account, contact the maintainer through the profile listed on the repository.

Include what you found, how to reproduce it, which version of LeadScout (`chrome://extensions` shows it) and which browser. You can expect a first reply within a few days.

## What counts

- A key reaching a party other than its provider.
- A page LeadScout reads being able to run script inside the extension or to read its storage.
- A profile address or an email being written that no source published (the project's first rule is: never invent data).
- Any way a crafted company page or search result changes what the CSV holds outside the ten columns.

## Out of scope

- Scraping public pages at human pace — that is the product; keep volumes reasonable and follow your local privacy law for outreach data.
- Keys stored unencrypted inside the browser profile (as every extension's storage is). Lock your screen; use the expiry date so a key is rotated.
