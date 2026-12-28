<div align="center">

<picture>
  <source media="(prefers-reduced-motion: reduce)" srcset="https://raw.githubusercontent.com/siddhant-pardeshi/LeadScout/main/assets/hero-static.svg">
  <img src="assets/hero.svg" width="100%" alt="LeadScout at work: three companies are typed into a list, researched through search, company pages and a profile lookup, and listed as people in a table. One LinkedIn cell stays empty because none was found. A designation filter then leaves the two CTOs, and the CSV follows.">
</picture>

# Paste a list of companies. Get their decision-makers back as one clean CSV.

Names, roles, emails, company facts and LinkedIn profiles — ten columns, nothing invented.
For the people who can say yes to AI, software, automation or digital-transformation work.
It runs in Chrome and Edge. No build, no dependencies, no account. **Install in two minutes.**

[![Release](https://img.shields.io/github/v/release/siddhant-pardeshi/LeadScout?label=release&color=34D399)](https://github.com/siddhant-pardeshi/LeadScout/releases) [![License](https://img.shields.io/badge/license-MIT-34D399)](LICENSE) [![Chrome](https://img.shields.io/badge/Chrome-MV3-4285F4?logo=googlechrome&logoColor=white)](https://developer.chrome.com/docs/extensions/) [![Edge](https://img.shields.io/badge/Edge-supported-0078D7?logo=microsoftedge&logoColor=white)](https://www.microsoft.com/edge) [![PRs welcome](https://img.shields.io/badge/PRs-welcome-34D399)](CONTRIBUTING.md)

[Install](#install) · [The CSV](#what-you-get) · [What you can paste](#what-you-can-paste) · [Designation filter](#filter-by-designation) · [Missing LinkedIn URLs](#when-linkedin_url-is-blank) · [Keys](#keys-all-optional) · [How it stays honest](#how-it-stays-honest) · [Troubleshoot](#troubleshoot) · [Changelog](#changelog)

<sub>Demo data: the companies, people and addresses above are fictional. Five of the ten columns are shown.</sub>

</div>

## At a glance

| | |
|:--|:--|
| **You&nbsp;give** | Companies — LinkedIn company URLs or plain names — to find their decision-makers, or LinkedIn **person-profile URLs** to enrich those people: plain lines or a Markdown table pasted as is, mixed as you like. 50–100 at a time is normal. Repeats count once. |
| **You&nbsp;get** | One CSV with exactly ten columns: who they are, what they do, how to reach them. Nothing else comes out. |
| **Cells** | Filled only when a source published that fact. Blank means *not found* — never guessed. |
| **It&nbsp;runs** | In your browser (Chrome or Edge, Manifest V3). No server, no analytics, no account. |
| **Keys** | None needed. Free, optional keys fill more: Hunter.io, Groq, Gemini, OpenRouter, Serper, Brave Search. |
| **Tests** | 257 logic checks and 148 checks in a real browser — one command runs each. |

> [!NOTE]
> **New in 2.9.4** — fixes the profile read on the current LinkedIn layout: the headline is taken from the page's own title when the card does not show it, the card and the Experience section are found by what they hold rather than their exact tags, and a keyword-list headline gives the first role it states when Experience names none — the full headline stays on hover either way.
> **New in 2.9.3** — a pasted profile now comes back with its current role in `DESIGNATION` (a keyword list or a former title is not a role), its employer's page read from the profile's own link, `COUNTRY` as the company's own country, and an `EMAIL_ID` only where the profile published it or Hunter.io lists it under that person's name.
> **New in 2.9.2** — a pasted profile is read once its page shows the person, so a profile that paints late no longer comes back as "named nobody"; the name comes from the profile's own header, and `COMPANY_NAME` is the confirmed employer or blank — never the pasted address.
> **New in 2.9.1** — a profile line pasted with Markdown's backslash escapes (`https\://www\.linkedin\.com/in/jane-doe/`) is read as the address it is, and an address that still has a stray backslash is said under the box instead of becoming a company name.
> **New in 2.9.0** — paste LinkedIn person-profile URLs (plain, or copied from a Markdown table) and each one comes back enriched as a row — next to company names and company pages, in one batch.
> **New in 2.8.0** — a simpler first screen; every refused line says why; a name that fits several LinkedIn pages is never guessed; a pasted company page is confirmed before its facts are used.
> **New in 2.7.0** — filter the table by designation (CTO, CEO, founder, any C-level…) and the CSV follows.

> **New in 2.6.0** — an optional free search key makes the LinkedIn lookup work where Bing limits automated searches.

## What you get

```csv
PROSPECT_FIRST_NAME,PROSPECT_LAST_NAME,DESIGNATION,EMAIL_ID,COMPANY_NAME,COMPANY_SIZE,COUNTRY,INDUSTRY_TYPE,WEBSITE_NAME,LINKEDIN_URL
```

What each column holds:

- **`PROSPECT_FIRST_NAME`** **`PROSPECT_LAST_NAME`** — the person's name, split into first and last for your CRM.
- **`DESIGNATION`** — the title as the source published it. "Former CEO at Acme" never comes back as a current role: someone flagged as possibly past is left out of the table and of the file. For a pasted profile it is the one role the page states now: a headline that is one role is taken as it is; one that lists keywords or marks the role as former gives way to the title of the current Experience entry, and when the page gives neither, the first role the headline's own segments state; when nothing states one role the cell is blank. Hovering the role shows the profile's full headline either way.
- **`EMAIL_ID`** — an address the person's page published, or one Hunter.io found at the company and lists under that person's name; hover the cell for which of the two it is, and whether Hunter.io's own check found it deliverable. Otherwise it stays blank. The one exception is yours to switch on: **Also fill emails with estimates** (Settings, off by default) adds a pattern guessed from the name and the company's domain; such a cell is underlined on screen, its status reads `estimated — unverified` when you hover it, and you are told how many estimates a file holds before it is exported.
- **`COMPANY_NAME`** — the company's name and nothing else.
- **`COMPANY_SIZE`**, **`INDUSTRY_TYPE`**, **`COUNTRY`** — what LinkedIn or the company's own pages state. The country also comes from search snippets when the same one appears in at least two results that name the company. For a pasted profile it is the company's own country, from its headquarters; where the profile says the person lives is shown when you hover the company cell and never enters `COUNTRY`.
- **`WEBSITE_NAME`** — the company's real domain, only when a source-backed site was found.
- **`LINKEDIN_URL`** — only ever a real person profile (`/in/`, `/pub/`) that LeadScout saw for that person: in a search result that names them at the company, or as the link published beside their name on the company's own site — or, for a profile you pasted, the address you gave. Never guessed. Never a company page. Tracking parameters removed.

**Download CSV** writes a file with exactly the ten columns, in this order; it opens straight in Excel, and names like José García read correctly. **Copy CSV** puts the same text on the clipboard, ready to paste into Excel or a CRM importer. There is no other format and no optional extra columns. **The table on screen is the file**: each cell shows the value the CSV holds, and an empty cell on screen is an empty cell in the file. Blank means blank — no filler rows. A value that contains a comma, a quote or a line break is quoted, so `Managing Director & CEO, Godrej Consumer Products` stays in **DESIGNATION** and never shifts the row.

The extension itself, with the same demo data:

| | |
|:--|:--|
| <img src="assets/screens/popup.jpg" width="390" alt="The LeadScout popup: three companies typed into the list, the Advanced options closed, and one Start research button"> | <img src="assets/screens/popup-results.jpg" width="390" alt="The results in the popup: category chips, the designation list, a search box and a table of people"> |
| The popup: paste companies, choose the depth, start. | The results in the popup: category chips, the designation list, the search. |

<img src="assets/screens/results.jpg" width="100%" alt="The full results page: six people from three companies in a ten-column table, with company facts and LinkedIn profile addresses">

The full results page: all ten columns, exactly as the CSV writes them.

## What you can paste

One item per line, in any of these forms — a mix is fine:

- a plain company name — `Acme Corp`, `3M`, `L'Oréal`, `Tata Consultancy Services`: punctuation, accents, ampersands and legal suffixes stay as typed;
- a LinkedIn company page in any of its forms — `https://www.linkedin.com/company/acme-corp/`, `in.linkedin.com/company/acme-corp/about`, with or without `www.`, `http` or `https`, a trailing slash or tracking parameters: all one company;
- a LinkedIn **person's profile** — `https://www.linkedin.com/in/jane-doe/`, in any of the same forms, one profile per line: that person is enriched, not researched as a company;
- a Markdown link or a table row carrying one of those — `| [Jane Doe](https://www.linkedin.com/in/jane-doe/ "LinkedIn") | Acme Corp |`: only the link's destination is an address; its label, its title and the table borders are not;
- the same addresses escaped the way a Markdown table or a chat thread writes them — `https\://www\.linkedin\.com/in/jane-doe/\` — the scheme's escaped colon, the LinkedIn host's escaped dots and one trailing backslash are unwrapped before the address is read; a backslash anywhere else is refused under the box, never read as a company name;
- `Name - URL`, when you want the company name kept as typed.

The box counts what it found — `3 companies · 2 profiles` — and names the one action for it: **Start research**, **Enrich**, or **Research & enrich**.

A repeated item — the same address in two forms, or the same name twice — is researched once, and table rows without a link (a header or a separator) are skipped. Every other line is left out and said under the box, line by line, before anything starts: a LinkedIn directory listing (`/pub/dir/…`), a LinkedIn search page, another kind of LinkedIn page (`/school/`, `/jobs/`), a look-alike host such as `linkedin.com.example.com`, a web address on another site, or a `javascript:` link. The valid lines still run.

**A name that fits several companies is not guessed.** When a plain name matches more than one LinkedIn page — `Acme Corp` and `Acme Corp India`, say — LeadScout does not pick one. It researches the name as typed (only people whose evidence names it in full), leaves the company facts blank, and says which pages matched above the table and in Troubleshoot. Paste the company's LinkedIn URL and research it again to pin it.

**A pasted company page is confirmed before it is used.** The page LinkedIn opens for an address is read for facts only when it is the company you asked for — the same address after any redirect, or its own name. A sign-in wall, a blocked page or a redirect to another company leaves those facts blank and is reported the same way; open the page in that browser while signed in and press **Refresh all**.

**Profiles you already have.** Each profile address becomes one row, and the address you supplied is that row's `LINKEDIN_URL` whatever happens next. LeadScout opens the profile in your browser — the page you could read yourself — and waits for it to show the person: the name comes from the profile's own heading (a single name-word and names in any alphabet are read as written) or, when that heading has not been painted yet, from the page's own title, its Open Graph title or public profile data that names that same profile — never from the address. The headline is read from the card the page renders, and when the card does not show it, from the page's own Open Graph title or public profile data for that same person. `DESIGNATION` is the one role the page states now: a headline that is a single role is taken as it is; one that lists keywords or marks the role as former gives way to the title of the topmost Experience entry while that role is current; when the page gives neither, the first role the headline's own segments state — the segment that names an employer says the role and the employer together, and a segment that marks its role as former is skipped; when nothing states one role the cell is blank. Hovering the role shows the profile's full headline either way. The employer is the one that same role names — never a former employer — and the company's own cells are filled only after a LinkedIn page for that company has been read: the one the profile itself links, when its own name fits the company (no search), the company page you put on the same line (`profile URL - https://www.linkedin.com/company/…`), or a single page a search finds to fit the name. A name that fits several pages leaves them blank and says so; when that lookup fails, the person's own cells are kept and the note above the table says which company could not be confirmed and why. `COUNTRY` is the company's own, from its headquarters; where the profile says the person is never fills it. If LinkedIn sends the address to its sign-in wall or a security check, if the profile does not exist, or if the page opens somewhere else or still shows no profile details after about twelve seconds, the row keeps the address and every other cell stays empty — never a guessed name — and the note above the table and Troubleshoot say which of these happened and what to do next (sign in, finish the check, open the address yourself, then **Refresh all**). After two walls in a row, the remaining profiles of that run are not opened; a missing or unreadable profile holds nobody back. **Stop** ends the read of the profile in hand at once, and its row says so.

## How it works

Each company is researched on its own — its own searches, its LinkedIn page, its own website — so Company A's CEO can never end up under Company B.

1. **Search.** Bing results for the company, read at a human pace. A plain name is first matched to its LinkedIn page; a name that fits several pages is left for you to pin (see [What you can paste](#what-you-can-paste)).
2. **Company pages.** Its LinkedIn page and its own site: about, leadership and team pages, for people, for facts, and for the profile links published beside their names.
3. **Profile lookup** *(optional)*. Each person without a profile is searched for by name, through a saved search key or through Bing. A result counts only when it names that person *at the company*.
4. **AI pass** *(optional)*. A free model structures thin results. It can only propose names that already appear in that company's own results.
5. **One CSV.** Exactly ten columns.

## Install

1. `chrome://extensions` → **Developer mode** → **Load unpacked** → this folder. (Edge: the same folder via `edge://extensions`.)
2. Pin LeadScout. Stay signed in to LinkedIn in that browser.
3. Paste companies → **Start research** (or Ctrl+Enter) → **Download CSV**. Scan depth and the other choices are under **Advanced options**; none is needed for a first run. For page-by-page work, open the workspace and press **Extract current page**.

Quick mode takes about 10 s per company, Standard 15–25 s and Deep 25–40 s. The queue runs in the background — close the popup and keep working. Pause, Resume, Stop, Retry and Refresh-all are all there, and if Bing asks for a human check the queue pauses itself and resumes when you are done.

## Filter by designation

The list beside the search box narrows the table to one job — **CTO**, **CEO**, **Founder**, **Vice President**, **Managing Director**, any C-level — so you can verify one group at a time. It is on the popup, the full results page and the workspace, and it is built from the people on screen: it offers only the roles somebody there holds, with how many hold each.

<img src="assets/screens/results-cto.jpg" width="100%" alt="The results page with CTO chosen in the designation list: only the two CTOs are left in the table">

- **The table and the CSV agree.** With a designation chosen, **Download CSV** and **Copy CSV** write exactly the people in view. Troubleshoot says so, and its **Show everything again** clears the designation with the rest.
- **A title can name several roles.** "Founder & CEO" is under *Any C-level*, *CEO* and *Founder*; "SVP, CTO" is under *Vice President* and *CTO*.
- **The title is read as written.** A deputy, assistant or associate is not at the top of the role — "Deputy CTO" and "Assistant Vice President" are under *Other titles* — and neither is an aide: "Executive Assistant to the CEO" is not a CEO. "Chief Engineer", "Chief of Staff" and "Chief General Manager" lead a craft or a function, not the company. "Former CEO" is not a CEO.
- **Search understands the role too.** Typing `CTO` or `vice president` finds "Chief Technology Officer" and "VP of Engineering", however the title is spelled.
- **A role is a reading of the title a source published**, not a claim about the person. The designation itself is always in **DESIGNATION** — read it before you reach out.

A filter that leaves nobody says so: the table names the filters that are on and how to widen them, instead of going blank. On **Needs review** it says how many companies need a review, since those are companies rather than people.

## Workspace (side panel)

Research a list of companies, or work the page you are already on. Both end in the same ten columns. Open the workspace with the button in the popup's header, or right-click any page and choose **Extract prospect to LeadScout**. It opens as a side panel, so it stays visible while you browse.

| Action | What it reads |
|---|---|
| **Extract current page** | A LinkedIn profile (`/in/`), a LinkedIn people-search or list page, or a company team/about page — including JSON-LD `Person`/`Organization` data, team cards, `mailto:` links and `linkedin.com/in/` anchors |
| **Right-click → Extract prospect** | Your text selection ("Asha Shah — CTO at Acme Corp", or name, role and company on separate lines), plus the page it came from |
| **＋ Row** | An empty row you type into |
| **Resolve missing** | Fills only blank `LINKEDIN_URL` cells, one paced lookup at a time |

The table itself:

- A sticky header with the exact ten columns, and every cell editable in place.
- A link icon on `WEBSITE_NAME` and `LINKEDIN_URL`; both open in a new tab.
- Dedupe by profile URL first, then by email and name. Re-extracting the same page fills blanks instead of adding duplicates.
- Rows persist in `chrome.storage.local`, so a browser restart does not lose your table.
- The designation list and the filter box narrow the rows on screen, and **CSV** downloads exactly those rows: the ten-column CSV with a UTF-8 BOM, the same file the popup gives you.

<img src="assets/screens/workspace.jpg" width="100%" alt="The LeadScout workspace, a side panel with a ten-column table of six people, a Verified Direct badge, an Auto-Resolved badge and a Verify link">

### How a missing LinkedIn URL is resolved

1. **Direct** — the extractor already found a `/in/` or `/pub/` anchor beside that person. Shown as **Verified Direct**.
2. **Search** — a paced lookup, `site:linkedin.com/in/ "First Last" "Company"` (the designation when the company is blank), asked of your [saved search key](#when-linkedin_url-is-blank) and of Bing when there is none. A result is accepted only when its own title or snippet contains every name token. Shown as **Auto-Resolved**.
3. **Nothing found** — the cell stays empty, a **Needs Review** / **Verify** badge opens a search you can check yourself, and you can paste the address by hand.

Lookups run one at a time, about 1.9 s apart. If Bing raises a captcha or a consent screen the resolver stops and tells you, instead of hammering the page. No profile address is ever constructed from a name.

## When `LINKEDIN_URL` is blank

Research writes a profile address only when it has seen one for that person. Many companies offer none — their leadership page publishes no profile links and their searches return none — so the column can come back empty while a public profile exists. The empty cell is deliberate: an address is never built from a name.

To look those people up without running the research again, press **Find missing LinkedIn URLs** under the table, on the popup or the full results page. It appears once research has finished and there is someone left to look up, and the line under it says how many people have no address and how many of those have not been searched for yet.

- One person at a time, about two seconds apart, at most **6 people per company per press**. A later press looks up people who have not been searched for yet before it repeats anyone, so a pass that Bing cut short never blocks the rest of the queue.
- A result is used only when its own headline is that person's name and the headline or snippet names the company. A same-name profile that names no company is left out, and the empty cell's tooltip gives you the search to check it by hand.
- The pass stops early and says so when Bing twice in a row answers with a page that has nothing to do with the names, a human check or a consent screen. Nobody is marked "no profile" on a page like that, and the next press carries on.
- Hover any empty cell for its reason: not looked up yet; searched and no profile of theirs at the company; a same-name profile without the company; no results from the search; a page the search could not answer properly; a human check that stopped the lookup.

**Why Bing alone is not enough.** When Bing limits automated searches from a network, it does not refuse. It answers a lookup for a person's name with results for some other question — under the title of the one that was asked — so there is nothing to read from the page and the column stays empty. No query shape gets around it: measured from one such network, Bing answered five different shapes of the same lookup with unrelated results, on its results page and on its RSS feed alike, in a headless and in a visible browser. LeadScout fills nothing from a page like that, and says that this is what happened.

**A search key makes the lookup reliable.** Save a free key from [serper.dev](https://serper.dev) — 2,500 queries, no card — under **Settings → API keys** (a Brave Search API key works the same way). Each person is then looked up through that service instead. It is asked directly, so it answers the same way from any network, and it is held to the same strict rule: one query per person, two at most. Bing is read only when there is no key or the key is not accepted — the line under the button says which one a press will ask, and **Test profile search** in Settings checks the key with one real query.

<img src="assets/screens/settings-search.jpg" width="100%" alt="Settings, LinkedIn profile search: Serper chosen, the explanation of what the key changes, and a Test profile search button">

The same lookup can also run while research is in progress — switch on **Fill missing LinkedIn URLs during research** in Settings. It is off by default because it adds up to six searches per company, and on Bing alone that can use up its patience before the research itself is done.

## Keys (all optional)

Works with zero keys — public Bing results only. To fill more fields:

| Key | Free at | Adds |
|---|---|---|
| Groq | [console.groq.com](https://console.groq.com) | faster result structuring |
| Gemini | [aistudio.google.com](https://aistudio.google.com) | web-grounded recovery for thin companies |
| OpenRouter | [openrouter.ai](https://openrouter.ai) | free Llama models |
| Hunter.io | [hunter.io](https://hunter.io) | addresses it has found for people at the company (~25 domain searches/mo free) |
| Serper | [serper.dev](https://serper.dev) | the LinkedIn profile lookup — 2,500 free queries, no card |
| Brave Search | [brave.com/search/api](https://brave.com/search/api) | the LinkedIn profile lookup — Brave's own index |
| Custom | your endpoint | any OpenAI-compatible API |

Settings → **API keys** saves each key into this browser only, with an optional expiry date so you remember to rotate it. There is a **Test key** button next to every field. A search key travels in a request header, never in a URL.

Settings → **LinkedIn profile search** chooses which one the lookup asks: Serper (the default), Brave Search, or **Bing only**, so that a saved key is left alone.

## How it stays honest

> [!IMPORTANT]
> **Nothing is invented.** A cell holds a value only when a source published it. A missing value stays empty — it is never guessed, generated or patched over.

These rules are enforced in code:

- A profile address is kept only if it came from a real search result for that company — or from the company's own leadership page, with the source linked in the UI.
- A search key is held to that same rule. It is a different route to the results, not a licence to guess: its answer is used only when a result's headline is the person's name and names the company, and an honest "nothing indexed" is kept as exactly that.
- The AI can only propose people whose names already appear in that company's own results; roles are re-read from the evidence, not taken from the model.
- If a company's own website lists its leadership, those rows are marked **Official** in the UI, with the page linked.
- Someone flagged as possibly no longer in that role is left out of the table and of the CSV. Troubleshoot says how many were left out.

## Troubleshoot

If a column looks empty, a button does nothing or a download does not arrive: press **Troubleshoot**. It is in the popup's top bar, under the results, on the full results page and in the workspace.

It checks the extension and the export itself, then says what is wrong and why:

- whether the background part of the extension is running, and whether it is the same version as the page
- whether every button on the page is connected
- whether the export would contain rows right now — it builds the CSV and reads it back to confirm ten columns
- how full each column is, and the real reason a column is sparse (for example: the LinkedIn lookup covers at most 6 people per company per run or press, no Hunter.io key is saved, or Bing stopped the lookup with a human check)
- whether a filter or a designation is narrowing what gets exported, and who was left out as a possibly-past role- whether a name fitted several LinkedIn pages and was therefore not resolved to one of them, and the way to pin it

- whether the LinkedIn lookup depends on Bing alone — and, when Bing is limiting the network, that a free search key is the way out — and whether a saved search key is being accepted

Where a fix is a single action, the finding has a button for it: reload the extension, show everything again, resume research, retry failed companies, refresh the data, run **Find missing LinkedIn URLs**, open Settings at the search key. **Copy report** puts the whole diagnosis on the clipboard, so you can paste it into an issue or a message.

When an export would produce no rows, LeadScout does not save an empty file. It opens Troubleshoot on the reason instead.

<details>
<summary>The Troubleshoot panel, on the demo run above</summary>

<img src="assets/screens/troubleshoot.jpg" width="100%" alt="The Troubleshoot panel over the results page: a warning that the profile lookup is switched off for research runs, the background worker running, the CSV export check passed, and notes on email, AI enrichment and the missing search key, each with its fix">

</details>

## Notes

- No server, no analytics, no account. Keys stay in this browser profile and are sent only to their own provider.
- LeadScout reads public search results and public pages at a human pace. Keep volumes reasonable and follow your local privacy law for outreach data.
- Some company sites block automated reads; those rows come back marked "source blocked" rather than guessed.

## Changelog

| Version | What changed |
|---|---|
| **2.9.4** | **The 18:01 regression: the profile read on the current LinkedIn layout.** The same ten pasted addresses that had come back with nine names and nothing else (the earlier file's titles and email were, in part, estimates and raw headline text) do so no longer. Three causes, all in the reader. The page's own Open Graph title carries "Name - Headline" even on a signed-in tab whose own title holds the name alone — it was read only while the heading had not painted, so once the card rendered without a headline line of its own the headline was lost, and with it every designation and every " at Employer". It is now read whether or not the heading has painted, but only when it names this same person; a title for somebody else never does. The card was "the heading's section": on the current layout no section wraps the card, or the one that does wraps the page's whole column — the card is now the largest block around the heading that holds none of the page's sections, so its headline, its place line and its Current-company panel are read whatever tags they are made of. And the Experience section was found only by a heading whose whole text is "Experience" and only as a first list item: the heading may carry a count, the section is also known by its own id, and its entries may be plain blocks — all read now. A headline set off in bars is no longer discarded as a whole: the current Experience title is asked for first, and when the page gives none the headline's own segments are read — the first that states one role, the segment that names an employer saying the role and the employer together, a segment that marks its role as former skipped like any other history; the full headline stays on the record and on hover, also when a role was picked out of it. A country is no longer taken from a single search result that repeats it — the rule was always two results that name the company and the country. Regression coverage now runs the owner's ten escaped addresses through the worker on fictional pages — a headline only the title carries, a list with no Experience, a former role beside a current one, a grouped entry, a card with no section, an ambiguous employer, a failed lookup, and a page that never shows a profile whose row holds nobody back — 257 logic checks, 148 in Edge. |
| **2.9.3** | **A pasted profile comes back with its role, its employer and the employer's facts.** A run of ten pasted profiles had returned four rows that named a person and nothing else, seven without a company, three titles cut in the middle of a word, no size, country or industry for any of the three companies it did name, and one email with nothing to say what it was. Each had its cause. The page's title names the person before anything is painted and was read first, so a page read before its card came back with a name alone: the name now comes from the rendered card, and the title, the Open Graph title and public profile data are a fallback used only while they name that same profile. Experience paints after the card and was missed: the reader keeps reading, within the same bound, until an Experience entry is on the page. `DESIGNATION` was the whole headline, however long: it is now the one role the page states now — a headline that is one role is taken as it is, one that lists keywords, runs long or marks the role as former gives way to the title of the current Experience entry — an entry that groups several roles under one employer gives the first of those roles, never the employer's own heading — and when neither states one role the cell is blank and the full headline is on hover. A headline that marks its role as former names neither the role nor the employer. Names and titles are cut at a word boundary, never inside one. The employer's LinkedIn page was searched for by name while the profile's own link to it was ignored: the linked page is now read directly and used when its own name fits the company the profile named, and searched for only when that settles nothing. The `COUNTRY` of a pasted profile was the person's own location: it is now the company's, from its headquarters, and where the person is stays on the record and on hover. An address the profile publishes is carried into the record — it never was, so every email in such a file was a pattern guess with nothing to say so. Emails are no longer estimated by default: a published address, or one Hunter.io found and lists under that person's name, is written; an estimate is made only with the setting on, is underlined on screen, reads `estimated — unverified` on hover, and is counted in a warning before such a file leaves the browser. Hunter.io's own account of an address is kept and the status says it — an office-wide address is nobody's, an address Hunter inferred is an estimate, and "verified" is said only where Hunter.io's own check says so — and a record listed under another person's name is never taken. A company or email lookup that fails no longer costs the profile: the person's cells are kept and the note above the table says which company could not be confirmed and why. **Stop** ends the read of the profile in hand at once. A filtered export no longer loses a profile's record, so a filter or a search can no longer put the pasted address in `COMPANY_NAME`. |
| **2.9.2** | **A pasted profile is read when its page shows the person.** The profile page used to be read once, 1.4 seconds after it loaded, and a page whose heading had not been painted yet came back as a row that named nobody — or, on the results table, with the pasted address standing in the `COMPANY_NAME` cell. The page is now waited on (up to about twelve seconds) until it is the profile that was asked for and it names a person. The name comes from the profile's own heading — a single name-word, accents, hyphens, apostrophes and names in any alphabet are read as written — or, while that heading is still unpainted, from the page's own title, its Open Graph title or public profile data that names that same profile; the address is never a source, and a page that declares another profile names nobody. The headline is the current title and the company it names is the employer; when it names none, the topmost Experience entry gives the company only while that role is current, and a past role is never the current one. A sign-in wall and a security check are known by the address LinkedIn sent the tab to, so a public profile with a sign-in prompt beside it is still read; a page that shows nothing, a missing profile and a redirect are each one address's own outcome and hold nobody back, and the note says which happened and what to do next. The table on the popup and on the results page now fills every cell from the same ten cells the CSV writes, so `COMPANY_NAME` is the confirmed employer or blank — never the pasted line — and a run of profiles is finished, counted and retried as profiles, not companies. |
| **2.9.1** | **Escaped pastes read as addresses.** A profile line copied out of a Markdown table or a chat thread carries backslash escapes — `https\://www\.linkedin\.com/in/jane-doe/\` — and such a line parsed as a company name, so a paste of profiles returned nothing. The recognized escapes (the scheme colon, the LinkedIn host's dots, one trailing backslash, surrounding Unicode whitespace) are now unwrapped and the address is validated structurally, exactly as before; an escaped line and its plain form are one person, an escaped company page is a company, and an escaped look-alike or listing is refused for what it is. A line that still has a stray backslash after those escapes is said under the box as a malformed address — never silently researched as a company name. Regression coverage holds the field report's exact three lines (trailing escapes and the nonbreaking space), the dedupe and the CSV contract, with the worker checked on both a readable-profile fixture and a sign-in wall. |
| **2.9.0** | **Paste LinkedIn profiles to enrich them.** A list of person-profile addresses — plain lines, or rows copied from a Markdown table with link titles — is a supported input next to company names and company pages, in one mixed batch. Each address is one row whose `LINKEDIN_URL` is the address you supplied, in canonical form; repeats across `www` and country hosts, trailing slashes, tracking parameters and sub-pages count once. Markdown link labels, titles and table borders are never read as addresses, header and separator rows are skipped, and a second address on a line is used only as the company-page hint of a profile. The profile is read through the signed-in browser page: name, current headline and company; company facts only from a LinkedIn page that fits the company name alone (or a company page on the same line), with the website, size and country from the same evidence and emails only through the existing estimated-or-verified workflow. A sign-in wall, a security check, a missing or redirected profile leaves the address in the row and every other cell blank — a pasted line never enters a CRM cell — with the reason above the table, in Troubleshoot and in the row's outcome; after two walls in a row the rest wait for one. The box counts companies and profiles separately and names the action for what it holds. |
| **2.8.0** | **A simpler first screen, and no silent guesses.** The popup opens on the box, its count and one action; scan depth, the AI provider and the other choices sit behind **Advanced options**, and a first run needs no key (AI enrichment stays off until a provider and its key are chosen). Every line that will not be researched is said under the box before anything starts — a LinkedIn person profile, another kind of LinkedIn page, a look-alike host, a web address on another site, a `javascript:` link, or a repeat — with its reason, while the valid lines still run; a name that starts with a digit (`3M`, `7-Eleven`) keeps its characters. A plain name that fits several LinkedIn pages is no longer resolved to the first one: it is researched as typed, the company facts stay blank, and the table, Troubleshoot and the result name the pages that matched and ask for the company's LinkedIn URL. A pasted company page is confirmed before its facts are used — the page reached must be the address asked for, or carry the company's name — so a redirect to another company, a sign-in wall or an unreadable page leaves those facts blank and is reported above the table instead of filling the row. The export button says whether the file follows the filters or holds everyone. |
| **2.7.0** | **Filter by designation.** A list beside the search box — on the popup, the full results page and the workspace — narrows the table to one job: CTO, CEO, founder, vice president, managing director, any C-level and more. It is built from the people on screen, so it offers only the roles somebody holds and how many hold each, and a title that names several roles ("Founder & CEO") appears under each. The title is read as written: a deputy or an assistant is not the role, an aide to the executive is not the executive, a chief of a craft is not a chief officer, and a former role is not held. The CSV follows the chosen designation, Troubleshoot names it, and **Show everything again** clears it. Search now finds a role however it is spelled (`CTO` finds "Chief Technology Officer"). A filter that leaves nobody is said in the table, with the way back — including the **Needs review** view, which used to go blank. |
| **2.6.0** | **The LinkedIn lookup no longer depends on Bing's mood.** When Bing limits automated searches from a network it does not refuse — it answers a person's name with results for some other question, under the title of the one that was asked, so the column stayed empty and nothing said why. LeadScout now recognises that answer, says plainly that Bing is limiting the network, and never fills a cell from a page like that. New, optional **profile search key**: save a free Serper key (2,500 queries, no card — a Brave Search API key works the same way) and each person is looked up through that service instead, held to the same strict rule, one query per person and two at most. Bing is read only when there is no key or the key is not accepted, and the line under the button says which one a press will ask. **Test profile search** in Settings checks a key with one real query. Troubleshoot offers **Open Settings** at the key when the lookup depends on Bing alone, and the popup opens there. |
| **2.5.7** | `LINKEDIN_URL` no longer stays empty when a profile was actually seen. Profiles at a `/pub/` address were dropped as they were found, an address with a sub-page (`/in/name/details/experience`) was kept on screen and blanked in the file, a leader named twice on a company page lost the link published beside them, and `/pub/` links in structured data were rewritten to `/in/`. One rule now decides what a person profile is — in discovery, the lookup, the table and the file. The lookup also finds a name with a middle initial and prefers the result whose own headline names the company. New **Find missing LinkedIn URLs** button under the table: it runs the per-person Bing lookup on finished results (6 people per company per press, about two seconds apart) instead of making you research everything again, and it stops with a reason when Bing answers with unrelated pages, a human check or a consent screen. A profile is still written only when a result names the person at the company. |

<details>
<summary>Earlier versions</summary>

| Version | What changed |
|---|---|
| **2.5.6** | Two fixes for "13 companies, 12 empty". The shared Bing tab could end up on a dead frame after one company, so every later company reported *search results could not be read* — the reader now recreates the tab and retries, and the real error is recorded. The table is also **data only**: a company with no prospect contributes no row at all, no NO PROSPECT explanations. |
| **2.5.5** | The crawler now follows the site's **own** links before guessing paths — it used to spend its whole page budget on `/leadership`, `/management`, … while the real `/about` page was never opened. Team grids built from plain elements (Framer/Webflow, no headings) are read too, and two accuracy nets run at the single point every candidate passes: a name containing role words is rejected, and a role that names another organisation ("Co-Founder of Chubbies and Loop", "Director of Whānau Advisory") never becomes an employee. Two Boxes went from 0 to 4 correct people with emails. |
| **2.5.4** | `COUNTRY` fills from the company's own search snippets when no page states an address — the same country must appear in at least two results that name the company, so a passing "expands to the US" cannot relabel it. Welspun now exports `India · Textiles · 50,000+ employees · welspun.com` with only `LINKEDIN_URL` blank. |
| **2.5.3** | **Regression fix.** Per-person profile lookup now defaults to **off**, like the earlier builds. It used to run up to six extra Bing searches inside every company, which consumed the queue's search budget, triggered Bing's consent wall and left runs with no rows. Research is back to: rows with every fact it can source, and a blank LINKEDIN_URL when nothing was found. Turn lookup on in Settings when you want it. |
| **2.5.2** | Optional **Fill empty cells with "Not Found"** (Settings, off by default) so a downloaded CSV shows every column populated; real values are never replaced and the default stays blank for clean CRM imports. Contact pages are now crawled for the registered address, and "Address:"/"Regd. office" phrases count as HQ evidence — that is where COUNTRY comes from. |
| **2.5.1** | A company with no accepted person is now a **notice row** across the full width ("NO PROSPECT — JioMart — reason"), instead of that reason being painted into DESIGNATION, where it read like a person with a 12-line job title and put text in a column the CSV keeps empty. Leadership discovery also tries eight more about/board paths. |
| **2.5.0** | The export is the ten-column CSV and nothing else: the 19-column "Full CSV" and every "Copy TSV" button are gone from the popup, the results page and the workspace. The workspace table is ten columns wide again (a row is deleted from inside its last cell). Column names are never shortened or clipped, the LinkedIn cell shows the address itself, and the table lists exactly the people the CSV writes. Row order now really follows priority (the comparison silently fell back to score before). New **Troubleshoot** panel explains an empty column, a dead button or a missing download and offers the fix. A real-browser test (`tools/e2e.ps1`) presses the actual buttons and reads the file. |
| **2.4.2** | An export that would contain zero rows is refused with the counts that explain it ("1 companies, 1 people, 0 exportable rows — past-role or under review") instead of silently saving a header-only file. The results page gains **Diagnostics**: one JSON with version, queue state and, per company, people vs exportable rows. |
| **2.4.1** | A blank screen can no longer happen silently: uncaught errors and rejected promises raise a readable banner, every button binds defensively (a missing element is skipped, not fatal), and an export with zero exportable rows is refused with a reason instead of saving a header-only file. |
| **2.4.0** | Export pass: a **Full CSV (19 columns)** carries email status, LinkedIn source, HQ, company LinkedIn URL, role currency, priority, verification, evidence URL and source; **Copy TSV** pastes into columns when Excel ignores the comma delimiter; the company-link field stopped being validated as a person URL (it was always blank); RFC-4180 round-trip, quoting and no-column-shift are now regression-tested. |
| **2.3.1** | Bug sweep: a page-wide email no longer attaches to every JSON-LD person; `in.linkedin.com` and `www.linkedin.com` are one identity (no duplicate rows, canonical CSV); the resolver circuit breaker clears on Resume; a consent/captcha during resolution now raises a visible notice instead of silently blanking; the panel works at 380px with an internal table scroll; empty rows no longer show a Verify link; “Asha at Acme” is rejected as a name. |
| **2.3.0** | Profile resolution actually returns URLs now. Two bugs fixed: the Bing query `site:linkedin.com/in/ "Name" "Company"` returns **zero** results (a second quoted phrase collapses the set) so the name-only query runs first with the company as a narrower retry; and `chrome.tabs.update` resolves before navigation starts, so the extractor was reading the previous page — navigation now waits for the tab to leave the old document. Research rows also get a bounded resolution pass (6 per company, stops if Bing asks for consent/captcha), and a blank cell now explains itself on hover. |
| **2.2.1** | Official leadership rows now keep the LinkedIn profile link published on the company page. That URL used to be discarded, which is why the CSV column came back empty. The link is never marked verified, and a company-page link is still rejected. |
| **2.2.0** | Side-panel workspace: extract the current LinkedIn profile, people list or company team page; capture a selection from the context menu; edit all ten columns in place; paced LinkedIn URL resolver with Verified Direct / Auto-Resolved / Needs Review; CSV and TSV from one row model. |
| **2.1.1** | Results tables mirror the CSV contract exactly; leaner README and artwork. |
| **2.1.0** | Single 10-column CSV export across popup and results. |

</details>

## Development

```bash
node tools/test.mjs        # 257 logic checks: parsing, ranking, the CSV contract,
                           # the troubleshoot logic, the designation filter,
                           # the search-key adapter, the background script on fixed pages
node tools/diag_linkcheck.mjs         # standalone module-link check
node tools/eval-evidence.mjs          # role classifier and evidence verifier, synthetic cases
node tools/live-eval-evidence.mjs --offline   # the same on stored public excerpts, no network
powershell -ExecutionPolicy Bypass -File tools\e2e.ps1   # real-browser test
```

The real-browser test starts a throwaway Microsoft Edge profile with this folder loaded as an extension, feeds it a known research result and a finished run of pasted profiles, presses the real **Download CSV** and **Copy CSV** buttons on every page, chooses a designation in the real list, and reads back what came out. It checks that the header is exactly the ten columns, that every row has ten fields, that the table on screen reads like the file, that a profile row never shows its own address as the company, that an estimated email is marked and warned about before it leaves the browser, and that Troubleshoot finds and fixes what it should — 148 checks, about a minute on the machine it was written on. Your own browser profile is never touched.

The pictures in this README are that test's work too. With `E2E_SHOTS` set, it also photographs the real pages with a fictional job, into `assets/screens/`:

```powershell
$env:E2E_SHOTS=1; powershell -ExecutionPolicy Bypass -File tools\e2e.ps1
node tools/hero-static.mjs       # the still of the hero, derived from assets/hero.svg
```

It needs Microsoft Edge or a Chromium build. Google Chrome no longer loads an unpacked extension from the command line.

```
manifest.json        MV3 config
background.js        queue engine, Bing/LinkedIn/company-page readers, pipeline
popup.html/.css/.js  main UI, key vault, progress, exports
sidepanel.html/.css/.js  wide workspace: capture, edit, resolve, export
content.js           on-page extractor (profile / list / team / selection)
results.html/.js     full-page results view
lib/                 parse · records · rank · ai · hunter · extract · keys · platform · verify-lead
                     search (the optional profile search key) · designations (what a job title names)
                     role-select (the designation list on a page) · diagnose (troubleshoot logic)
                     troubleshoot (its panel) · ui-guard
assets/              the README's hero and its still
assets/screens/      the README's pictures, generated by the real-browser test
tools/               logic tests, real-browser test, the hero's still, icon generator
```

Found a problem? [Open an issue](https://github.com/siddhant-pardeshi/LeadScout/issues/new/choose) — its template asks for the Troubleshoot report, which has most of the answer in it. Want to change something? [CONTRIBUTING.md](CONTRIBUTING.md) has the one rule and the checks. [SECURITY.md](SECURITY.md) says what counts as a vulnerability and how to report one privately.

<div align="center">

**Built by [siddhant-pardeshi](https://github.com/siddhant-pardeshi) · MIT — see [LICENSE](LICENSE)**

If LeadScout saved you an afternoon, a star helps others find it.

</div>
