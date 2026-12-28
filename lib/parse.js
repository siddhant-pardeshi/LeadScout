// LeadScout — pure logic shared by background, popup and results page.
// No chrome.* APIs in this module so it can be unit-tested with plain Node.

import { emptyKeyMeta } from './keys.js';

export const DEFAULT_SETTINGS = {
  provider: 'none',            // none needs no key; a provider is chosen in Advanced options once its key is saved
  keys: { groq: '', gemini: '', openrouter: '', custom: '', hunter: '', serper: '', brave: '' },
  // v2.6: the LinkedIn lookup asks a search API before Bing when a key is
  // saved. serper | brave | bing (Bing only, no key is used).
  searchProvider: 'serper',
  // v1.5: saved/rotation dates per key (never a fabricated provider expiry)
  keyMeta: emptyKeyMeta(),
  // v1.4: model ids rotate as providers deprecate them — these overrides let
  // the user pin a current model without touching code ("latest always")
  models: { groq: '', gemini: '', openrouter: '', custom: '' },
  customBase: '',
  customModel: '',
  scanMode: 'standard',        // quick | standard | deep
  deepScan: true,              // open LinkedIn company page to read verified facts
  resolveProfiles: false,      // opt-in: per-person search inside a run (slow, uses Bing quota)
  maxResolvePerCompany: 6,     // hard cap so a 100-company run stays bounded
  // Emails: an address a page published, or one Hunter.io found and lists for
  // that person, is always written. A pattern estimate — a guess from the name
  // and the company's domain — is written only when the user asks for it (off
  // by default).
  estimateEmails: false,
  fillMissing: false,          // write "Not Found" instead of an empty cell (opt-in)
  aiAssist: true,              // structure + enrich using the chosen provider
  bingDelayMs: 2200,           // base delay between Bing queries (±jitter)
  searchHost: 'www.bing.com',
  theme: 'dark'
};

export const PROVIDERS = {
  groq: {
    label: 'Groq (free tier — console.groq.com)',
    base: 'https://api.groq.com/openai/v1/chat/completions',
    model: 'llama-3.3-70b-versatile',
    kind: 'openai'
  },
  gemini: {
    label: 'Google Gemini (free tier — aistudio.google.com, web-grounded)',
    base: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent',
    model: 'gemini-2.0-flash',
    kind: 'gemini'
  },
  openrouter: {
    label: 'OpenRouter (free models — openrouter.ai)',
    base: 'https://openrouter.ai/api/v1/chat/completions',
    items: null,
    model: 'meta-llama/llama-3.3-70b-instruct:free',
    kind: 'openai'
  },
  custom: { label: 'Custom OpenAI-compatible endpoint', kind: 'openai' },
  none: { label: 'No AI — Bing extraction only', kind: null }
};

// ---------------------------------------------------------------- input ----

// LinkedIn's own address: linkedin.com or one country host (in., uk., www.).
// Anything else that contains "linkedin" is a look-alike.
const LINKEDIN_HOST_RE = /^(?:[a-z]{2,4}\.)?linkedin\.com$/i;
const SLUG_RE = /^[A-Za-z0-9][A-Za-z0-9_%\-\.]*$/;
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i;
// A token that is meant as a web address: a scheme, //, www., or linkedin.com/…
// v2.9.1: the same forms escaped the way Markdown tables and chat threads
// escape them (a backslash before the scheme colon, or before the dots of
// "www." / "linkedin.com") are addresses too, so a line like that is never
// mistaken for a company name. readCompanyUrl unwraps the recognized escapes
// below; a backslash that is not one of them makes the line a malformed
// address that is said under the box — never a silent company name.
const URLISH_RE = /^(?:[a-z][a-z0-9+.-]*\\?:|www\\?\.|\/\/|(?:[a-z]{2,4}\\?\.)?linkedin\\?\.com\/)/i;

// v2.9.1: the exact escapes that are unwrapped on a pasted address, and only
// those. A row copied out of a Markdown table or a chat message carries them:
// the scheme colon ("https\://"), the LinkedIn host's dots ("www\.linkedin\.com")
// and the line's own trailing escape ("…/in/jane-doe/\"). A backslash anywhere
// else keeps its meaning — a slug's characters are never touched, and a plain
// name is never rewritten.
const ESCAPED_SCHEME_COLON_RE = /^([a-z][a-z0-9+.-]{1,15})\\(?=:\/\/)/i;

function unescapeRecognizedAddress(text) {
  let t = String(text);
  const scheme = t.match(ESCAPED_SCHEME_COLON_RE);
  if (scheme) t = scheme[1] + ':' + t.slice(scheme[1].length + 2);
  // The host runs to the first "/" of the path (a leading "//" is the
  // scheme-less host form, not an empty path). Escaped dots are unwrapped only
  // there, and only on a host that spells "linkedin" — so a look-alike is
  // unescaped to be refused as what it is, and other sites keep their escapes
  // and are reported as unreadable rather than guessed at.
  let hostStart = 0;
  const m = t.match(/^[a-z][a-z0-9+.-]*:/i);
  if (m) hostStart = m[0].length + (/^\/\//.test(t.slice(m[0].length)) ? 2 : 0);
  else if (/^\/\//.test(t)) hostStart = 2;
  const pathAt = t.indexOf('/', hostStart);
  const host = pathAt === -1 ? t.slice(hostStart) : t.slice(hostStart, pathAt);
  if (/linkedin/i.test(host)) {
    t = t.slice(0, hostStart) + host.replace(/\\(?=\.)/g, '') + (pathAt === -1 ? '' : t.slice(pathAt));
  }
  // One trailing escape backslash — the Markdown line continuation.
  if (/\/\\$/.test(t)) t = t.slice(0, -1);
  return t;
}
// A list marker is a number or a bullet FOLLOWED BY A SPACE ("1. ", "2) ", "- ", "* ").
// "3M", "7-Eleven" and "20th Century Fox" have no such marker and keep every character.
const LIST_MARKER_RE = /^(?:\d{1,3}[.)]|[-*•·])\s+/;

/**
 * Read one web address structurally — hostname and path, not a pattern match —
 * and say what it is. Nothing is extracted from the text around an address, so
 * an address hidden inside another site's query string is not a company page.
 *
 *   { kind: 'company', slug, url }   a LinkedIn company page, in canonical form
 *   { kind: 'person', path, url }    a person's profile, in canonical form (/in/<slug>, single-path /pub/<slug>)
 *   { kind: 'not-profile', page }    a LinkedIn listing under /in/ or /pub/ that is not one profile (/pub/dir/…)
 *   { kind: 'other-page', page }     a LinkedIn page of another kind (/school/, /jobs/…)
 *   { kind: 'not-linkedin', host }   a web address on another site
 *   { kind: 'lookalike', host }      contains "linkedin" but is not linkedin.com
 *   { kind: 'scheme', scheme }       javascript:, data:, ftp: …
 *   { kind: 'malformed' }            meant as an address, could not be parsed (a stray backslash is reported, never deleted)
 *   null                             plain text: a company name, not an address
 */
export function readCompanyUrl(value) {
  let text = String(value || '').trim()
    .replace(/^[\s|<"'\[(]+/, '').replace(/[\s|>"'\]).,;:!?]+$/, '');
  if (!text) return null;
  text = unescapeRecognizedAddress(text);
  if (!URLISH_RE.test(text)) return null;
  // A backslash that survived the recognized escapes cannot be read
  // structurally — and the URL parser would silently delete it, quietly
  // changing the address. It is said as a malformed line instead.
  if (/\\/.test(text)) return { kind: 'malformed', detail: 'escape' };
  const scheme = (text.match(SCHEME_RE) || [])[0];
  if (scheme && !/^https?:$/i.test(scheme)) {
    return { kind: 'scheme', scheme: scheme.replace(/:$/, '').toLowerCase() };
  }
  if (/^\/\//.test(text)) text = 'https:' + text;
  else if (!/^https?:\/\//i.test(text)) text = 'https://' + text;
  let parsed;
  try { parsed = new URL(text); } catch (e) { return { kind: 'malformed' }; }
  const host = parsed.hostname.toLowerCase();
  if (!LINKEDIN_HOST_RE.test(host)) {
    return /linkedin/i.test(host) ? { kind: 'lookalike', host } : { kind: 'not-linkedin', host };
  }
  const m = parsed.pathname.match(/^\/([a-z]+)\/([^/]*)/i);
  const section = m ? m[1].toLowerCase() : '';
  if (section === 'company') {
    const slug = (m[2] || '').replace(/\.html?$/i, '');
    if (!slug || !SLUG_RE.test(slug)) return { kind: 'other-page', page: 'company' };
    return { kind: 'company', slug, url: 'https://www.linkedin.com/company/' + slug + '/' };
  }
  if (section === 'in' || section === 'pub') {
    // Only an address the one profile rule accepts (linkedinUrlForExport) is a
    // person: /in/<slug>, its sub-pages, and the single-path /pub/ form. A
    // /pub/dir/ listing or a numbered /pub/ address is not.
    const url = linkedinUrlForExport(text);
    if (url) return { kind: 'person', path: url.slice('https://www.linkedin.com/'.length).replace(/\/$/, ''), url };
    return { kind: 'not-profile', page: section + '/' + (m[2] || '') };
  }
  return { kind: 'other-page', page: section };
}

/** One plain sentence for an address that cannot be researched. */
export function inputIssueText(read) {
  switch (read && read.kind) {
    case 'person':
      return 'a LinkedIn person profile — put one profile address per line to enrich it (it is not a company page)';
    case 'not-profile':
      return 'a LinkedIn listing or sub-page, not a person\'s profile (/' + String(read.page).replace(/\/+$/, '') + '/) — paste the profile\'s own address (linkedin.com/in/…)';
    case 'other-page':
      return 'a LinkedIn page that is not a company page' + (read.page ? ' (/' + read.page + '/)' : '') +
        ' — use the company page or the company name';
    case 'not-linkedin':
      return 'a web address on another site (' + read.host + ') — only LinkedIn company addresses are used; enter the company name instead';
    case 'lookalike':
      return 'not linkedin.com — a look-alike address (' + read.host + '); check it and paste the company page again';
    case 'scheme':
      return 'a "' + read.scheme + ':" link cannot be opened — paste the page\'s https:// address';
    case 'malformed':
      return String(read.detail) === 'escape'
        ? 'an address that still has backslashes where they cannot be read — the recognized escapes (https\\://, the host\'s dots, one trailing \\) were unwrapped; paste the address as plain text'
        : 'a web address that could not be read — paste the full https://www.linkedin.com/company/… address';
    default:
      return 'a web address that could not be read — paste the full https://www.linkedin.com/company/… address';
  }
}

export function slugFromUrl(u) {
  const read = readCompanyUrl(u);
  return read && read.kind === 'company' ? read.slug : null;
}

export function titleCaseSlug(slug) {
  const spaced = (slug || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[-_]+/g, ' ')
    .replace(/%20/g, ' ')
    .trim();
  return spaced.replace(/\S+/g, w => w.charAt(0).toUpperCase() + w.slice(1));
}

/** A company name as typed: one Unicode form, single spaces, bounded length. */
export function normalizeName(name) {
  return String(name || '').normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 120);
}

// Markdown link: [label](destination "title"), [label](<destination>) or ![alt](destination).
// The label and the title are text; only the destination is an address.
const MD_LINK_RE = /!?\[[^\]\[]*\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;
// A table row starts with a pipe, or separates cells with " | "; a separator
// row is dashes and colons between pipes.
const TABLE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const tableRowLike = (text) => /^\s*\|/.test(text) || TABLE_SEP_RE.test(text) || /\S\s+\|\s+\S/.test(text);

/**
 * Split raw textarea input into research items, line by line. A line may be:
 * a LinkedIn company URL, "Name - URL", a LinkedIn person-profile URL (one per
 * line), a Markdown link or table row carrying one of those, or a company name.
 *
 * Nothing valid is dropped because another line is not: `items` holds every
 * company or profile that will be researched, `invalid` each line that will
 * not be (with the reason, in plain words), `duplicates` each line that repeats
 * one already in the list (with the line that was kept) and `skipped` the
 * table rows and extra addresses that carry nothing to research. The same
 * address in any of its forms — http or https, www or a country host, a
 * trailing slash, query parameters, a sub-page — is one item.
 *
 * A profile item is { type: 'profile', path, url, companyUrl, input }: `url` is
 * the canonical profile address the user supplied, `companyUrl` a company page
 * given on the same line (a hint for the company facts, nothing more).
 */
export function parseCompanyInput(raw) {
  const items = [];
  const invalid = [];
  const duplicates = [];
  const skipped = [];
  const seen = new Set();
  const kept = new Map();        // dedupe key → the line that was kept
  const lines = String(raw || '').split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const number = n + 1;
    const raw = String(lines[n]).replace(/\u00a0/g, ' ').trim();
    if (!raw) continue;
    let text = raw;
    for (let guard = 0; guard < 4; guard++) {
      const stripped = text.replace(LIST_MARKER_RE, '');
      if (stripped === text) break;
      text = stripped.trim();
    }
    if (!text) continue;
    text = text.replace(/[",]+$/, '').trim();   // a quote or comma a spreadsheet paste leaves behind
    if (!text) continue;

    // Markdown links collapse to their destination, so a pasted link or table
    // row reads as the address it carries and nothing else.
    const flat = text.replace(MD_LINK_RE, (m, dest) => dest.replace(/^<|>$/g, ''));
    const tokens = flat.split(/\s+/);
    const found = [];
    for (let i = 0; i < tokens.length; i++) {
      const read = readCompanyUrl(tokens[i]);
      if (read) found.push({ index: i, read });
    }
    if (!found.length) {
      // Table structure is not a company: a header or separator row says so
      // and is skipped, never researched under a made-up name.
      if (tableRowLike(text)) {
        skipped.push({ line: number, raw, reason: 'row' });
        continue;
      }
      const name = normalizeName(text);
      if (!name) continue;
      const key = 'n:' + name.toLowerCase();
      if (seen.has(key)) {
        duplicates.push({ line: number, raw, kept: kept.get(key) || '' });
        continue;
      }
      seen.add(key);
      kept.set(key, raw);
      items.push({ type: 'name', slug: null, name, input: name });
      continue;
    }

    const first = found[0];
    const extra = found.slice(1);
    // A second address is used only as the company hint of a profile line.
    // Anything else it carries is said, not dropped in silence.
    const hint = first.read.kind === 'person' ? extra.find(e => e.read.kind === 'company') : null;
    for (const e of extra) {
      if (e === hint) continue;
      skipped.push({
        line: number, raw,
        reason: e.read.kind === 'person' ? 'extra-profile' : 'extra-address',
        detail: e.read.kind === 'person' ? '' : inputIssueText(e.read)
      });
    }
    if (first.read.kind !== 'company' && first.read.kind !== 'person') {
      invalid.push({ line: number, raw, reason: inputIssueText(first.read) });
      continue;
    }
    if (first.read.kind === 'company') {
      const read = first.read;
      const key = 'u:' + read.slug.toLowerCase();
      if (seen.has(key)) {
        duplicates.push({ line: number, raw, kept: kept.get(key) || '' });
        continue;
      }
      seen.add(key);
      kept.set(key, raw);
      // Support "Company Name - https://..." / "Company Name | https://..." lines
      const beforeUrl = tokens.slice(0, first.index).join(' ').replace(/^[\s|]+/, '').replace(/[-–—|:\s]+$/, '').trim();
      items.push({
        type: 'url', slug: read.slug, name: beforeUrl ? (normalizeName(beforeUrl) || null) : null, input: read.url
      });
      continue;
    }
    // A person's profile: one per line, one item per canonical address.
    const key = 'p:' + first.read.url;
    if (seen.has(key)) {
      duplicates.push({ line: number, raw, kept: kept.get(key) || '' });
      continue;
    }
    seen.add(key);
    kept.set(key, raw);
    items.push({
      type: 'profile', path: first.read.path, url: first.read.url,
      companyUrl: hint ? hint.read.url : null, input: raw
    });
  }
  return { items, invalid, duplicates, skipped };
}

/** The research items in a pasted list — the companies that will be researched. */
export function parseInputs(raw) {
  return parseCompanyInput(raw).items;
}

/**
 * What to show under the input box about the lines that will not be
 * researched, each as one sentence. Empty when every line is in order.
 */
export function describeInputIssues(parsed) {
  const out = [];
  for (const issue of (parsed && parsed.invalid) || []) {
    const shown = String(issue.raw || '').length > 60 ? String(issue.raw).slice(0, 57) + '…' : String(issue.raw || '');
    out.push('Line ' + issue.line + ' is ' + issue.reason + ': “' + shown + '”.');
  }
  const dups = (parsed && parsed.duplicates) || [];
  if (dups.length) {
    const lines = dups.map(d => d.line).join(', ');
    out.push(dups.length === 1
      ? 'Line ' + lines + ' repeats an item already in the list — it is researched once.'
      : 'Lines ' + lines + ' repeat items already in the list — each is researched once.');
  }
  const skipped = (parsed && parsed.skipped) || [];
  const rows = skipped.filter(s => s.reason === 'row').map(s => s.line);
  if (rows.length) {
    out.push((rows.length === 1 ? 'Line ' + rows[0] + ' is' : 'Lines ' + rows.join(', ') + ' are') +
      ' table rows without a link — skipped.');
  }
  for (const s of skipped) {
    if (s.reason === 'extra-profile') {
      out.push('Line ' + s.line + ' carries more than one profile address — one profile per line; only the first was used.');
    } else if (s.reason === 'extra-address') {
      out.push('Line ' + s.line + ' carries a second address that was not used (' + s.detail + ').');
    }
  }
  return out;
}

/** How many companies and how many person profiles a parsed list holds. */
export function inputSummary(parsed) {
  const items = (parsed && parsed.items) || [];
  const profiles = items.filter(i => i.type === 'profile').length;
  return { companies: items.length - profiles, profiles };
}

/**
 * What a run's items are called in a sentence — companies, profiles, or items
 * when both kinds are present — so progress, banners and toasts never call a
 * supplied profile address a company.
 */
export function batchLabel(items) {
  const profiles = (items || []).filter(i => i && i.type === 'profile').length;
  const companies = (items || []).length - profiles;
  if (profiles && companies) return 'items';
  return profiles ? 'profiles' : 'companies';
}

// What kept a supplied profile from being read, in plain words.
const PROFILE_STATE_TEXT = {
  authwall: 'LinkedIn asked you to sign in before showing this profile',
  captcha: 'LinkedIn asked for a security check before showing this profile',
  'not-found': 'LinkedIn has no profile at this address',
  mismatch: 'LinkedIn opened a different page at this address',
  unreadable: 'The profile page opened but showed no profile details',
  stopped: 'Research was stopped before this profile was read',
  blocked: 'LinkedIn had already asked for a sign-in or a check, so this profile was not opened'
};
// What to do about it. A wall is cleared by signing in and finishing any
// check; a page that showed nothing may be the same wall in another form, so
// that address is worth opening yourself.
const PROFILE_NEXT_STEP = {
  wall: ' Open the profile in this browser while signed in, finish any check, then Refresh all.',
  unreadable: ' Open the address yourself: if LinkedIn asks you to sign in, do that, then Refresh all.',
  stopped: ' Refresh all reads it again.'
};

// What a company's cells hold when its LinkedIn page would not open: a company
// looked up on its own always has its search behind it; a supplied profile has
// one only when a search ran for it.
const fromSearch = (comp, isProfile) =>
  isProfile && comp.factSource !== 'search' && comp.websiteSource !== 'search'
    ? 'its facts were left blank.'
    : 'company facts came from search only.';

/**
 * What the results need to say about a company's identity, its LinkedIn page,
 * or a supplied profile that could not be read, in plain words, so nothing is
 * a silent gap. One sentence per item that needs one; empty otherwise.
 */
export function companyNotices(results) {
  const out = [];
  for (const comp of (results || [])) {
    if (!comp || comp.status !== 'done') continue;
    const isProfile = comp.type === 'profile';
    const url = comp.url || '';
    // A profile record's typed line is a pasted address, not a company's name.
    const name = comp.name || (isProfile ? '' : comp.input) || '';
    if (isProfile && PROFILE_STATE_TEXT[comp.profileState]) {
      const again = /^(?:authwall|captcha|blocked)$/.test(comp.profileState)
        ? PROFILE_NEXT_STEP.wall
        : (PROFILE_NEXT_STEP[comp.profileState] || '');
      out.push(PROFILE_STATE_TEXT[comp.profileState] + ' (' + url + ') — the row keeps the address you supplied; ' +
        'its other cells are not verified.' + again);
      continue;
    }
    if (isProfile && comp.profileState === 'read' && !name) {
      out.push('The profile at ' + url + ' names no current company LeadScout could confirm, so the company cells are left blank.');
      continue;
    }
    if (Array.isArray(comp.companyAmbiguous) && comp.companyAmbiguous.length) {
      out.push('The company named on the profile at ' + url + ' (' + name + ') fits several LinkedIn pages (' +
        comp.companyAmbiguous.slice(0, 3).join(', ') + '), so its facts were left blank. Put the company page on the ' +
        'line — ' + url + ' - https://www.linkedin.com/company/… — to fill them.');
      continue;
    }
    // For a supplied profile, what stands unconfirmed here is only the company it
    // named: the note says which company, and that the person's own cells are kept.
    const whom = isProfile ? '“' + name + '”, the company named on ' + url + ',' : '“' + name + '”';
    // After a quoted name a clause takes a comma; the profile's subject carries its own.
    const rest = (text) => (isProfile || !/^so\b/.test(text) ? ' ' : ', ') + text;
    const kept = isProfile ? ' The person\'s own cells are kept.' : '';    if (comp.ambiguous && comp.ambiguous.length) {
      out.push('Several LinkedIn pages match “' + name + '” (' + comp.ambiguous.slice(0, 3).join(', ') +
        ') — none was chosen for you. Paste the company\'s LinkedIn URL and research it again to pin it.');
    } else if (comp.linkedinState === 'mismatch') {
      out.push('LinkedIn opened a different page for ' + whom + rest('so its facts were not used.') + kept +
        (isProfile
          ? ' Put the company\'s own page on the line — ' + url + ' - https://www.linkedin.com/company/… — then Refresh all.'
          : ' Check the address, paste the company\'s own LinkedIn URL and research it again.'));
    } else if (comp.linkedinState === 'authwall') {
      out.push('LinkedIn asked you to sign in before showing ' + whom + rest('so ' + fromSearch(comp, isProfile)) + kept +
        ' Open the company page in this browser while signed in, then Refresh all.');
    } else if (comp.linkedinState === 'not-found') {
      out.push('The LinkedIn page for ' + whom + rest('could not be read, so ' + fromSearch(comp, isProfile)) + kept +
        ' Open the company page in this browser, then Refresh all.');
    } else if (comp.linkedinState === 'error') {
      const why = isProfile && comp.companyError ? ' (' + comp.companyError + ')' : '';
      out.push('The company page for ' + whom + rest('could not be opened' + why + ', so its facts were left blank.') + kept +
        ' Refresh all tries it again.');
    }
  }
  return out;
}


// ------------------------------------------------------- Bing SERP utils ----

/**
 * Bing wraps organic links in /ck/a redirect URLs like:
 *   https://www.bing.com/ck/a?...&u=a1aHR0cHM6Ly9saW5rZWRpbi5jb20vaW4v...
 * Decode the `u` parameter (strip leading "a1", base64url decode).
 */
export function decodeBingUrl(href) {
  if (!href) return '';
  try {
    if (/bing\.com\/ck\/a/i.test(href)) {
      const m = String(href).match(/[?&]u=a1([A-Za-z0-9\-_]+)/);
      if (m) {
        let b64 = m[1].replace(/-/g, '+').replace(/_/g, '/');
        while (b64.length % 4) b64 += '=';
        const dec = atob(b64);
        if (/^https?:\/\//i.test(dec)) return dec;
      }
    }
  } catch (e) { /* fall through */ }
  return href;
}

const JUNK_TITLE_RE = /(on linkedin[:\s]|#?\d[\d,]*\s+followers?|[\d,]+\s+connections?|linkedin: (log in|sign up)|explore|jobs on linkedin)/i;

// Title keywords that identify the DESIGNATION segment (v1.1: a segment
// without any keyword is treated as company/affiliation — NOT as designation).
const DESIG_KW_RE = /(ceo|cto|cio|cdo|coo|cfo|ciso|cpo|chief|founder|co-?founder|president|owner|managing director|vp|vice president|director|head of|general manager|partner|principal|country manager|zonal|regional|innovation|transformation|architect|engineering|developer|scientist|research|technology|product|data)/i;

// Strict leading-title pattern for single-segment titles: "Jane Doe CEO at Acme"
const LEADING_TITLE_RE = /^(.+?)\s+((?:co-?founder|founder|ceo|cto|cio|cdo|coo|cfo|ciso|cpo|president|owner|chief|managing director|vp|vice president|director|head of|general manager)\b.*)$/i;

/**
 * Parse a Bing result title like:
 *   "Jane Doe - Chief Technology Officer - Acme Corp | LinkedIn"
 *   "John Smith - Founder & CEO at Acme | LinkedIn"
 *   "Jane Doe CEO at Acme | LinkedIn"  (single segment)
 * into { name, designation } — designation may be '' when the SERP title
 * shows only an affiliation. Returns null for junk rows.
 */
export function parseProfileTitle(rawTitle) {
  if (!rawTitle) return null;
  let t = rawTitle.replace(/\s*\|\s*LinkedIn.*$/i, '').trim();
  t = t.replace(/\s*[-–—|]\s*(LinkedIn\s*(India|UK|US)?)\s*$/i, '').trim();
  if (JUNK_TITLE_RE.test(t)) return null;
  // Split on common separators, keep 2-4 segments
  let parts = t.split(/\s+[-–—]\s+|\s*\|\s*|\s+[•·]\s+/).map(s => s.trim()).filter(Boolean);
  // Single-segment fallback: "Jane Doe CEO at Acme"
  if (parts.length === 1 && LEADING_TITLE_RE.test(parts[0])) {
    const m = parts[0].match(LEADING_TITLE_RE);
    if (m) parts = [m[1], m[2]];
  }
  if (parts.length < 2) return null;
  // Name = first short, name-like segment
  const nameCandidate = parts[0].replace(/\(.*?\)/g, '').replace(/[\d,]+.*$/, '').trim();
  if (!nameCandidate || nameCandidate.length < 3 || nameCandidate.split(/\s+/).length > 6) return null;
  if (!/[A-Za-z]/.test(nameCandidate)) return null;
  // Designation = the segment with a title keyword (longest such segment).
  // v1.0 bug: fell back to parts[1] — putting the COMPANY NAME into the
  // designation column. Now a keyword-less segment yields designation ''.
  let designation = '';
  for (let i = 1; i < parts.length; i++) {
    if (DESIG_KW_RE.test(parts[i])) {
      if (parts[i].length > designation.length) designation = parts[i];
    }
  }
  designation = designation
    .replace(/\s+at\s+.*$/i, '')           // strip " at Company"
    .replace(/\s*@\s*.*$/, '')             // strip " @Company"
    .replace(/\s*\|.*$/, '')
    .replace(/^[,\-–—\s]+|[,\-–—\s]+$/g, '')
    .trim();
  return { name: nameCandidate, designation: designation.slice(0, 120) };
}

/**
 * Pull a company-size phrase out of SERP titles/snippets:
 *   "5,001-10,000 employees" / "201 to 500 employees" / "over 200 employees"
 * Returns null when absent. (RC5: LinkedIn pages are frequently authwalled —
 * Bing snippets of company pages carry the size, so we recover it there.)
 */
export function extractSizeFromText(text) {
  if (!text) return null;
  const s = String(text);
  let m = s.match(/(\d[\d,]{0,9})\s*(?:[-\u2013\u2014]|to)\s*(\d[\d,]{0,9})\s*employees/i);
  if (m) return m[1] + '-' + m[2] + ' employees';
  m = s.match(/\b(\d[\d,]{0,9})\s*employees\b/i);
  if (m) return m[1] + ' employees';
  return null;
}

/**
 * One identity per profile address: the slug for /in/<slug>, "pub:<slug>" for
 * /pub/<slug>. Null for anything that is not a person's profile.
 */
export function linkedinHandle(url) {
  const profile = linkedinUrlForExport(url);
  if (!profile) return null;
  const [kind, slug] = profile.replace('https://www.linkedin.com/', '').split('/');
  return (kind === 'pub' ? 'pub:' : '') + slug;
}

/** True only for an observed public person profile; see linkedinUrlForExport. */
export function isLinkedInProfile(url) {
  return !!linkedinUrlForExport(url);
}

/**
 * Does `text` plausibly refer to `companyName`?
 * Token-based: every significant token of the company name appears in the text
 * (ignore case, common legal/geo filler words). Single-word companies must match fully.
 */
const FILLER = new Set(['inc', 'llc', 'ltd', 'limited', 'gmbh', 'pte', 'co', 'corp', 'corporation',
  'company', 'group', 'holdings', 'the', 'and', 'of', 'india', 'usa', 'us', 'uk', 'bv', 'ag', 'sa',
  // common legal/brand suffixes (esp. Indian corporate names) that LinkedIn
  // titles usually drop: "Nuclearis Technologies" → page "Nuclearis"
  'pvt', 'private', 'technologies', 'technology', 'solutions', 'systems', 'labs',
  'ventures', 'enterprises', 'industries', 'consulting', 'telecom', 'software',
  'international', 'global', 'worldwide', 'trading', 'associates', 'projects']);

export function companyMatch(text, companyName) {
  if (!text || !companyName) return false;
  const hay = ' ' + text.toLowerCase().replace(/[^a-z0-9\s&]/g, ' ').replace(/\s+/g, ' ') + ' ';
  const tokens = companyName.toLowerCase().replace(/[^a-z0-9\s&]/g, ' ').split(/\s+/)
    .map(t => t.replace(/&/g, '')).filter(t => t.length >= 2 && !FILLER.has(t));
  if (!tokens.length) return false;
  return tokens.every(t => hay.includes(' ' + t + ' '));
}

/**
 * Recall-friendly variant used ONLY as a fallback: when a plain company name
 * could not be resolved to a LinkedIn page, the typed legal name ("Zoho
 * Corporation") won't appear on profiles that just say "at Zoho" — strict
 * all-token matching rejects everyone. Partial match needs ONE significant
 * token (≥3 chars) and is applied only to company-scoped search results.
 */
export function companyMatchPartial(text, companyName) {
  if (!text || !companyName) return false;
  const hay = ' ' + text.toLowerCase().replace(/[^a-z0-9\s&]/g, ' ').replace(/\s+/g, ' ') + ' ';
  const tokens = companyName.toLowerCase().replace(/[^a-z0-9\s&]/g, ' ').split(/\s+/)
    .map(t => t.replace(/&/g, '')).filter(t => t.length >= 3 && !FILLER.has(t));
  if (!tokens.length) return false;
  return tokens.some(t => hay.includes(' ' + t + ' '));
}

// ------------------------------------------------- name-mode resolution ----

/** How many tokens of textA appear in textB as whole words (≥2 chars). */
export function overlapTokens(textA, textB) {
  const ta = String(textA || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter(t => t.length >= 2);
  const tb = ' ' + String(textB || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ') + ' ';
  let n = 0;
  for (const t of ta) {
    if (tb.indexOf(' ' + t + ' ') !== -1) n++;
  }
  return n;
}

/** "Tata Consultancy Services" → "tata-consultancy-services" (LinkedIn slug shape). */
export function kebabName(name) {
  return String(name || '').toLowerCase().replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
}

/** Precision helper: token overlap between a LinkedIn slug and the typed name. */
export function slugScore(slug, name) {
  const sTokens = String(slug || '').toLowerCase().split(/[-_]+/).filter(t => t.length >= 2);
  const nTokens = String(name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter(t => t.length >= 2);
  let score = 0;
  for (const st of sTokens) {
    if (nTokens.indexOf(st) !== -1) score += 3;
  }
  return score;
}

/**
 * Tier-2 resolver gate: recall-friendly matching for Bing company-page results.
 * Returns a confidence tier (2 strong / 1 weak / 0 reject). The strict
 * all-token gate rejected correct pages whose LinkedIn title is shorter than
 * the typed legal name ("Zoho" for "Zoho Corporation").
 */
export function looseResolveMatch(title, snippet, slug, name) {
  const low = (String(title || '') + ' ' + String(snippet || '')).toLowerCase();
  const nTokens = String(name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter(t => t.length >= 2);
  if (!nTokens.length) return 0;
  // strong: the full typed name appears in the result text
  if (low.indexOf(String(name).toLowerCase()) !== -1) return 2;
  // strong: every significant token present in title/snippet
  if (nTokens.every(t => low.indexOf(t) !== -1)) return 2;
  // medium: the slug alone covers every significant query token
  const sTokens = String(slug || '').toLowerCase().split(/[-_]+/).filter(t => t.length >= 2);
  const slugJoined = ' ' + sTokens.join(' ') + ' ';
  if (nTokens.every(t => slugJoined.indexOf(' ' + t + ' ') !== -1)) return 2;
  // weak: token overlap on both slug and text (scoring picks the best candidate)
  const slugHit = nTokens.some(t => slugJoined.indexOf(' ' + t + ' ') !== -1);
  const textHit = nTokens.some(t => low.indexOf(t) !== -1);
  if (slugHit && textHit) return 1;
  return 0;
}

// ---------------------------------------------------- role currency (v1.3) ----
// The user wants the CURRENT designation at THIS company — not a past one.
// Bing titles carry the profile's indexed headline (usually the current role);
// snippets can mention old roles. So:
//   company in TITLE           → current role, title-verified
//   company only in SNIPPET    → weaker; if the snippet also carries a
//                                past-role marker ("former", "ex-", "previously",
//                                "was CEO") the person is DROPPED
//   company in BOTH + marker   → contradictory evidence → flagged for review
// Exported for unit tests; used by background.peopleFromSerp.

export const ROLE_PAST_RE = /\b(?:former|past|previously)\b|\bex\s?[-\s]?\s?(?:ceo|cto|cio|coo|cfo|ciso|cpo|chief|founder|co-?founder|director|head|vp|vice|president|owner|partner|manager|employee)\b|\bwas\s+(?:a|an|the)?\s*(?:ceo|cto|cio|coo|cfo|ciso|cpo|chief|founder|co-?founder|director|head|vp|vice president|president|owner|partner|manager)\b/i;

// Index of the first significant company token inside a NORMALIZED snippet.
function firstCompanyTokenIndex(normSnippet, companyName) {
  const tokens = String(companyName || '').toLowerCase().replace(/[^a-z0-9\s&]/g, ' ')
    .split(/\s+/).map(t => t.replace(/&/g, '')).filter(t => t.length >= 3 && !FILLER.has(t));
  let best = -1;
  for (const t of tokens) {
    const idx = normSnippet.indexOf(' ' + t + ' ');
    if (idx !== -1 && (best === -1 || idx < best)) best = idx;
  }
  return best;
}

/**
 * Snippet-only currency: a past-role marker is only fatal when it appears
 * BEFORE the company mention ("Former CEO at Acme", "was CTO of Acme").
 * "Acme Corp engineer, previously at Google" names the company first — the
 * marker refers to an older job elsewhere → the role is current here.
 */
function snippetCurrency(snippetHay, companyName) {
  // padded — company tokens are matched with leading/trailing spaces
  const norm = ' ' + String(snippetHay || '').toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ') + ' ';
  if (!ROLE_PAST_RE.test(norm)) return 'snippet';
  const m = norm.match(ROLE_PAST_RE);
  const markerIdx = m ? m.index : norm.length;
  const companyIdx = firstCompanyTokenIndex(norm, companyName);
  if (companyIdx !== -1 && companyIdx < markerIdx) return 'snippet';
  // "Previously at Google, now CTO at Acme" — a now/current transition before
  // the company mention means the role that follows is the current one.
  const nowMatch = norm.match(/ (?:now|currently|presently|joined) /);
  const nowIdx = nowMatch ? nowMatch.index : -1;
  if (companyIdx !== -1 && nowIdx !== -1 && companyIdx > nowIdx) return 'snippet';
  return 'past';
}

export function roleCurrency(inTitle, inSnippet, titleHay, snippetHay, companyName) {
  if (inTitle) {
    if (inSnippet && ROLE_PAST_RE.test(snippetHay || '')) return 'review-past';
    return 'current';
  }
  if (inSnippet) {
    return snippetCurrency(snippetHay, companyName);
  }
  return 'past';
}

/**
 * Corpus grounding for AI-proposed people (v1.4.1 anti-hallucination gate).
 * A person is only evidence-backed when their full name appears in a
 * company-scoped search result AND that result ties them to this company with
 * a non-past role. Returns {index, role} for the strongest match, else null.
 * The model's own "current" claim is never used as evidence.
 */
export function nameEvidence(name, serp, companyName) {
  const raw = String(name || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter(Boolean);
  const significant = raw.filter(t => t.length >= 2);
  // One-token names cannot be grounded safely ("Smith" matches any Smith).
  if (significant.length < 2) return null;
  const phrase = ' ' + raw.join(' ') + ' ';
  const rank = { current: 3, snippet: 2, 'review-past': 1 };
  let best = null;
  const list = Array.isArray(serp) ? serp : [];
  for (let i = 0; i < list.length; i++) {
    const r = list[i] || {};
    const title = String(r.title || '');
    const snippet = String(r.snippet || '');
    const hay = ' ' + (title + ' ' + snippet).toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ').trim() + ' ';
    if (hay.indexOf(phrase) === -1) continue;
    const role = roleCurrency(companyMatch(title, companyName), companyMatch(snippet, companyName),
      title, snippet, companyName);
    if (role === 'past') continue;
    const score = rank[role] || 0;
    if (!best || score > best.score) best = { index: i, role, score };
  }
  return best ? { index: best.index, role: best.role } : null;
}

export const ROLE_LABELS = {
  'current': 'Current',
  'snippet': 'Current (snippet)',
  'official': 'Current (official company source)',
  'review-past': 'Review — possibly past'
};

// ------------------------------------------------- Hunter.io email matching ----

function cleanNamePart(s) {
  return String(s || '').trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z]/g, '');
}

/**
 * Match a person against emails found by Hunter.io for the company domain.
 * @param {string} fullName
 * @param {Array} hunterEmails  [{value, first_name, last_name, position}]
 * @param {string|null} patternTemplate  Hunter's verified domain pattern, e.g. "{first}.{last}"
 * @param {string|null} domain           corporate domain for the pattern fallback
 * @returns {{email:string, status:string}|null}
 */
export function matchHunterEmail(fullName, hunterEmails, patternTemplate, domain) {
  const parts = String(fullName || '').trim().split(/\s+/).filter(p => /[A-Za-z]/.test(p));
  if (!parts.length) return null;
  const first = cleanNamePart(parts[0]);
  const last = cleanNamePart(parts[parts.length - 1]);
  // The surname as every word after the first ("Kumar Rao"), as Hunter may give it.
  const lastWords = parts.slice(1).map(cleanNamePart).join('');
  const PATTERN = 'pattern from Hunter.io — unverified for this person';
  for (const e of (hunterEmails || [])) {
    if (!e || !e.value || e.generic) continue;   // an office-wide address is nobody's own
    const hf = cleanNamePart(e.first_name);
    const hl = cleanNamePart(e.last_name);
    // A record that names somebody else is never this person's address, however
    // its local part reads. Each name part it gives has to fit, an initial allowed.
    if (hf && !(hf === first || (hf.length === 1 && hf === first.charAt(0)))) continue;
    if (hl && !(hl === last || hl === lastWords || (hl.length === 1 && hl === last.charAt(0)))) continue;
    const local = String(e.value).split('@')[0].toLowerCase();
    const fits = first && last && (
      local === first + '.' + last || local === first[0] + last ||
      local === first + last || local === first + '.' + last.charAt(0));
    const named = !!(hf && hl && hf === first && (hl === last || hl === lastWords));
    if (!named && !fits) continue;
    // An address Hunter inferred from the domain's pattern is a guess, whoever it fits.
    if (e.inferred) return { email: e.value, status: PATTERN };
    if (named) {
      return { email: e.value, status: e.verified
        ? 'Hunter.io lists this address under this name, and verified it as deliverable'
        : 'Hunter.io lists this address under this name; its deliverability is unconfirmed' };
    }
    // A found address at the company whose local part is this person's name.
    return { email: e.value, status: 'Hunter.io has this address at the company; its local part is this person\u2019s name' };
  }
  if (patternTemplate && domain) {
    const local = String(patternTemplate)
      .replace(/\{first_initial\}/gi, first ? first.charAt(0) : '')
      .replace(/\{last_initial\}/gi, last ? last.charAt(0) : '')
      .replace(/\{f\}/gi, first ? first.charAt(0) : '')
      .replace(/\{l\}/gi, last ? last.charAt(0) : '')
      .replace(/\{first\}/gi, first)
      .replace(/\{last\}/gi, last)
      .replace(/[^a-z0-9._\-]/gi, '');
    // The local part is built from the domain's pattern; nobody has seen this
    // person's address, so it is an estimate and is called one.
    if (local && /[a-z]/i.test(local)) {
      return { email: local + '@' + domain, status: PATTERN };
    }
  }
  return null;
}

/** Whether an email status describes an estimate: a guess from a pattern, never a confirmed address. */
export function isEstimatedEmail(status) {
  return /^(?:estimated|pattern)\b/i.test(String(status || ''));
}

/**
 * What to say before a file leaves with addresses nobody has confirmed: how
 * many of the addresses in it are estimates. '' when there are none.
 */
export function unverifiedEmailNote(companies) {
  const addressed = (companies || []).flatMap(c => exportablePeople(c)).filter(p => p.email);
  const guessed = addressed.filter(p => isEstimatedEmail(p.emailStatus)).length;
  if (!guessed) return '';
  const total = addressed.length;
  const one = guessed === 1;
  return guessed + ' of the ' + total + ' email ' + (total === 1 ? 'address' : 'addresses') + ' in this file ' +
    (one ? 'is' : 'are') + ' an unverified estimate, made from the name and the company\'s domain. ' +
    'Nobody has confirmed ' + (one ? 'it' : 'them') + '. Export ' + (one ? 'it' : 'them') + ' anyway?';
}

// ---------------------------------------------------------------- emails ----

export function domainFromWebsite(website) {
  if (!website) return null;
  const m = String(website).trim().match(/^(?:https?:\/\/)?(?:[^@\/\s]+@)?([a-z0-9\-\.]+\.[a-z]{2,})/i);
  if (!m) return null;
  let host = m[1].toLowerCase().replace(/^www\./, '');
  if (/^(gmail|yahoo|hotmail|outlook|icloud|proton|rediffmail)\./.test(host)) return null; // not a corporate domain
  return host;
}

// Directory/social/search hosts are not the company's own website.
const NON_COMPANY_HOSTS = [
  'bing.com', 'linkedin.com', 'wikipedia.org', 'glassdoor.com', 'glassdoor.co.in',
  'crunchbase.com', 'facebook.com', 'twitter.com', 'x.com', 'youtube.com',
  'instagram.com', 'indeed.com', 'g2.com', 'trustpilot.com', 'bloomberg.com',
  'reuters.com', 'forbes.com', 'techcrunch.com', 'medium.com', 'reddit.com',
  'quora.com', 'pitchbook.com', 'zoominfo.com', 'apollo.io', 'signalhire.com',
  'lusha.com', 'rocketreach.co', 'similarweb.com', 'owler.com'
];
const BAD_SUBDOMAINS = new Set(['login', 'signin', 'support', 'help', 'jobs', 'careers',
  'ir', 'investor', 'investors', 'blog', 'news', 'press', 'store', 'shop', 'docs',
  'developer', 'developers', 'api', 'status', 'trust', 'security', 'accounts', 'auth']);

/**
 * Infer a company's own website from its company-name search results. This is
 * a candidate only: official-source rows still have to pass a domain check and
 * a current-role/company-scope check. It exists because LinkedIn company pages
 * are often walled while the company homepage is still public.
 */
export function inferWebsiteFromSerp(serp, companyName) {
  const rawTokens = String(companyName || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter(t => t.length >= 2);
  const nameTokens = rawTokens.filter(t => !FILLER.has(t));
  if (!nameTokens.length) return null;
  let best = null;
  const list = Array.isArray(serp) ? serp : [];
  for (let i = 0; i < list.length; i++) {
    const r = list[i] || {};
    let u;
    try { u = new URL(String(r.url || '')); } catch (e) { continue; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (!host) continue;
    if (NON_COMPANY_HOSTS.some(suffix => host === suffix || host.endsWith('.' + suffix))) continue;
    if (BAD_SUBDOMAINS.has(host.split('.')[0])) continue;
    const title = String(r.title || '');
    const snippet = String(r.snippet || '');
    const hay = ' ' + (title + ' ' + snippet).toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ') + ' ';
    const hostParts = host.split('.')[0].split(/[^a-z0-9]+/).filter(Boolean);
    const hostCompact = host.split('.')[0].replace(/[^a-z0-9]/g, '');
    const titleMatch = nameTokens.every(t => hay.includes(' ' + t + ' '));
    const matched = rawTokens.filter(t => hostCompact.includes(t)).length;
    const singleHost = matched === 1 && rawTokens[0] &&
      (hostCompact === rawTokens[0] ||
        (hostCompact.startsWith(rawTokens[0]) &&
          ['group', 'world', 'global', 'india', 'corp'].includes(hostCompact.slice(rawTokens[0].length))));
    const hostMatch = rawTokens.length === 1 ? singleHost : matched >= Math.min(2, rawTokens.length);
    if (!hostMatch) {
      const extra = hostParts.filter(part => !rawTokens.includes(part) && !FILLER.has(part));
      if (!titleMatch || extra.length) continue;
    }
    const score = matched * 3 + (titleMatch ? 2 : 0) + (hostMatch ? 2 : 0) + (i === 0 ? 1 : 0);
    if (!best || score > best.score) best = { url: 'https://' + host + '/', host, score, title };
  }
  return best;
}

const SITE_SUFFIX = new Set(['limited', 'ltd', 'inc', 'corp', 'corporation', 'pvt', 'private',
  'group', 'groups', 'world', 'global', 'holdings', 'holding', 'plc', 'llp', 'company', 'co']);

/** Does a website domain plausibly belong to this company? */
export function domainMatchesCompany(domain, companyName) {
  const compact = String(domain || '').toLowerCase().replace(/^www\./, '').split('.')[0].replace(/[^a-z0-9]/g, '');
  const raw = String(companyName || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter(t => t.length >= 2);
  const core = raw.filter(t => !SITE_SUFFIX.has(t));
  const tokens = core.length ? core : raw;
  if (!compact || !tokens.length) return false;
  const hits = tokens.filter(t => compact.includes(t)).length;
  if (tokens.length === 1) {
    if (compact === tokens[0]) return true;
    if (!compact.startsWith(tokens[0])) return false;
    return ['group', 'world', 'global', 'india', 'corp'].includes(compact.slice(tokens[0].length));
  }
  return hits >= 2;
}

/** Deterministic candidate homepages for companies whose website was not found. */
export function websiteCandidates(companyName) {
  const raw = String(companyName || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter(t => t.length >= 2);
  if (!raw.length) return [];
  const values = [];
  const add = (parts) => { const v = parts.join(''); if (v.length >= 3) values.push(v); };
  add(raw);
  for (let i = raw.length - 1; i >= 1; i--) add(raw.slice(0, i));
  const core = raw.filter(t => !SITE_SUFFIX.has(t));
  if (core.length && core.length !== raw.length) add(core);
  const base = (core.length ? core : raw).join('');
  for (const suffix of ['group', 'world', 'global', 'india']) add([base, suffix]);
  return [...new Set(values)].slice(0, 10).map(v => 'https://' + v + '.com/');
}

const COUNTRY_NAMES = {
  IN: 'India', US: 'United States', USA: 'United States', GB: 'United Kingdom', UK: 'United Kingdom',
  AE: 'United Arab Emirates', SG: 'Singapore', DE: 'Germany', FR: 'France', JP: 'Japan',
  CN: 'China', CA: 'Canada', AU: 'Australia', BR: 'Brazil', MX: 'Mexico', NL: 'Netherlands',
  CH: 'Switzerland', IL: 'Israel', IE: 'Ireland', PL: 'Poland'
};
const COUNTRY_IN_TEXT = /\b(India|United States|USA|United Kingdom|UAE|United Arab Emirates|Singapore|Germany|France|Japan|China|Canada|Australia|Brazil|Mexico|Netherlands|Switzerland|Israel|Ireland|Poland)\b/i;
// Trailing fragments that mean the address was cut off mid-line ("… Inspire, Off").
const ADDRESS_TAIL = /^(?:off|near|opp|opposite|behind|above|below|plot|floor|road|rd|street|st|lane|phase|unit|block|sector|village|taluka|district)$/i;
function trimAddressTail(hq) {
  const parts = String(hq || '').split(',').map(s => s.trim()).filter(Boolean);
  while (parts.length > 1) {
    const last = parts[parts.length - 1];
    if (last.length >= 3 && !ADDRESS_TAIL.test(last)) break;
    parts.pop();
  }
  return parts.join(', ');
}
const INDUSTRY_HINTS = [
  [/pharma|pharmaceutical|drug/, 'Pharmaceuticals'],
  [/information technology|it services|technology solution|digital transformation/, 'IT Services'],
  [/oil|gas|petroleum|refin|fuel/, 'Oil & Gas'],
  [/renewable|solar|wind power/, 'Renewable Energy'],
  [/home textile|textile|fabric|yarn/, 'Textiles'],
  [/chemical/, 'Chemicals'],
  [/holding company|conglomerate/, 'Holding Companies'],
  [/software|saas|cloud platform/, 'Software'],
  [/bank|financial services|insurance/, 'Financial Services'],
  [/automotive|auto component/, 'Automotive'],
  [/consumer goods|fmcg/, 'Consumer Goods'],
  [/real estate|properties/, 'Real Estate'],
  [/telecom/, 'Telecommunications']
];

/**
 * Extract company facts from a company-owned page payload. Pure so the
 * "official site" fallback is testable without a browser.
 */
export function companyFactsFromPage(page) {
  const out = { employees: '', industry: '', hq: '', country: '', linkedinUrl: '' };
  const p = page || {};
  const title = cell(p.title || '');
  const description = cell(p.description || '');
  const text = cell(p.text || '').slice(0, 20000);
  const org = p.structured && typeof p.structured === 'object' ? p.structured : {};
  const shortHay = (title + ' ' + description).toLowerCase();
  const hay = (shortHay + ' ' + text).toLowerCase();
  const fmtNum = (value) => {
    const n = Number(String(value || '').replace(/,/g, ''));
    return Number.isFinite(n) && n > 0 ? n.toLocaleString('en-US') : String(value || '');
  };

  const liMatch = String(p.linkedinUrl || '').match(/linkedin\.com\/company\/([^/?#]+)/i);
  if (liMatch) out.linkedinUrl = 'https://www.linkedin.com/company/' + liMatch[1].toLowerCase() + '/';
  if (!out.linkedinUrl && Array.isArray(org.sameAs)) {
    for (const item of org.sameAs) {
      const m = String(item || '').match(/linkedin\.com\/company\/([^/?#]+)/i);
      if (m) { out.linkedinUrl = 'https://www.linkedin.com/company/' + m[1].toLowerCase() + '/'; break; }
    }
  }

  const emp = org.numberOfEmployees;
  if (typeof emp === 'number' && emp > 0) {
    out.employees = Math.round(emp).toLocaleString('en-US') + ' employees';
  } else if (emp && typeof emp === 'object') {
    const min = Number(emp.value != null ? emp.value : emp.minValue);
    const max = Number(emp.maxValue);
    if (min > 0 && max > min) out.employees = min.toLocaleString('en-US') + '–' + max.toLocaleString('en-US') + ' employees';
    else if (min > 0) out.employees = min.toLocaleString('en-US') + '+ employees';
  }
  if (!out.employees && text) {
    let m = text.match(/(\d[\d,]{1,})\s*(?:-|–|to)\s*(\d[\d,]{1,})\s*(?:employees|people|workforce|team members)/i);
    if (m) out.employees = fmtNum(m[1]) + '–' + fmtNum(m[2]) + ' employees';
    else {
      // Reproduce the strength the source printed: "over 5,000" and "5,000+"
      // both mean 5,000+, but "about 500" / "500" must stay plain.
      m = text.match(/(?:(over|more than|about|approximately)\s+)?(\d[\d,]{1,})\s*(\+?)\s*(?:employees|people|workforce|team members)/i);
      if (m) {
        const stronger = m[3] || /^over$|^more than$/i.test(m[1] || '');
        out.employees = fmtNum(m[2]) + (stronger ? '+ employees' : ' employees');
      }
    }
  }

  const orgIndustry = cell(org.industry || '');
  if (orgIndustry) out.industry = orgIndustry.slice(0, 80);
  else {
    const hint = INDUSTRY_HINTS.find(([re]) => re.test(shortHay)) || INDUSTRY_HINTS.find(([re]) => re.test(hay));
    if (hint) out.industry = hint[1];
  }

  const addr = org.address;
  if (addr && typeof addr === 'object') {
    const countryName = COUNTRY_NAMES[String(addr.addressCountry || '').toUpperCase()] || cell(addr.addressCountry);
    const parts = [addr.addressLocality, addr.addressRegion, countryName].map(cell).filter(Boolean);
    if (parts.length) out.hq = [...new Set(parts)].join(', ');
    out.country = countryName;
  } else if (typeof addr === 'string') {
    out.hq = cell(addr);
  }
  if (!out.hq) {
    const m = text.match(/(?:headquartered in|head office(?: is)?(?: in| at|:)?|registered office(?: is)?(?: in| at|:)?|corporate office(?: is)?(?: in| at|:)?|address(?: is|:)?|regd\.? office(?: is|:)?)\s+([^.;]{3,160})/i);
    if (m) {
      let hq = m[1].replace(/\b(?:19|20)\d{2}\b.*$/, '').trim();
      // Prose addresses run on into the next sentence, a timeline, or a street
      // fragment. Cut at the country it names when there is one.
      const cm = hq.match(COUNTRY_IN_TEXT);
      if (cm) hq = hq.slice(0, cm.index + cm[0].length);
      if (/acquisition|journey|read more|established|the company/i.test(hq)) hq = '';
      else if (!cm && hq.length > 70) hq = '';
      hq = trimAddressTail(hq);
      // "Registered office: Acme Industries Ltd" is a legal name, not an address.
      if (!cm && !/,/.test(hq) && /\b(?:ltd|limited|inc|plc|llp|corp|corporation|gmbh|pte)\b\.?$/i.test(hq)) hq = '';
      out.hq = hq.replace(/[,:;\s]+$/, '');
    }
  }
  if (!out.country) {
    const m = out.hq.match(COUNTRY_IN_TEXT);
    if (m) out.country = COUNTRY_NAMES[m[1].toUpperCase()] || m[1];
  }
  return out;
}
// ------------------------------------------------ official-source recovery ----
// Bing does not consistently index LinkedIn profile pages. When a company
// website is known, an official leadership / newsroom result is a useful,
// evidence-backed fallback. These helpers deliberately require that source
// domain and never manufacture a LinkedIn URL.

const LEADERSHIP_WORD_RE = /\b(?:chief\s+(?:[a-z&]+\s+){0,3}officer|ceo|cto|cio|cdo|cpo|coo|cfo|ciso|caio|cmo|chair(?:man|person)?|managing director|president|co-?founder|founder|vice president|vp|head of|director)\b/i;
const NAME_STOP_WORDS = new Set([
  'leadership', 'management', 'executive', 'team', 'company', 'board', 'group',
  'chief', 'officer', 'director', 'president', 'founder', 'vice', 'head', 'about',
  'news', 'contact', 'careers', 'investors', 'investor', 'relations', 'linkedin',
  'inc', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'plc', 'gmbh', 'pvt', 'holdings'
]);

function officialSourceDomainMatches(url, domain) {
  if (!url || !domain) return false;
  try {
    const parsed = new URL(String(url));
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const base = String(domain).toLowerCase().replace(/^www\./, '');
    return host === base || host.endsWith('.' + base);
  } catch (e) {
    return false;
  }
}

function hasOfficialCompanyScope(evidence, companyName) {
  const hay = ' ' + String(evidence || '').toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim() + ' ';
  const scopeFiller = new Set(['inc', 'llc', 'ltd', 'limited', 'pvt', 'private', 'co', 'corp', 'corporation', 'company', 'the', 'and', 'of', 'group', 'groups', 'holding', 'holdings', 'technology', 'technologies', 'solutions']);
  const tokens = String(companyName || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/).filter(token => token.length >= 2 && !scopeFiller.has(token));
  return !!tokens.length && tokens.every(token => hay.includes(' ' + token + ' '));
}

function isDurableLeadershipSource(url, evidence) {
  let path = '';
  try { path = new URL(String(url)).pathname.toLowerCase(); } catch (e) { return false; }
  const text = String(evidence || '').toLowerCase();
  // Current leadership / governance pages are durable evidence. A same-domain
  // newsroom article or old appointment is not enough to claim a role today.
  const durablePath = /(?:^|\/)(?:leadership|leaders|management|executive(?:-team)?|team|people|governance|board|about|our-people)(?:\/|$)/.test(path);
  const durableText = /\b(?:leadership|leaders|our leadership|who leads|leadership team|executive team|management team|board of directors|our people|company leadership)\b/.test(text);
  if (!durablePath && !durableText) return false;
  if (/(?:^|\/)(?:news(?:room)?|press(?:-releases?)?|media(?:-center)?|blog|archive|article|articles|events)(?:\/|$)/.test(path)) return false;
  if (/\b(?:appointed|announced|joins?|named|effective from)\b/.test(text) && /\b(?:19|20)\d{2}\b/.test(text)) return false;
  return true;
}

function cleanLeaderName(raw) {
  const name = cell(raw)
    .replace(/^(?:dr\.?|mr\.?|mrs\.?|ms\.?)\s+/i, '')
    .replace(/\s*\([^)]*\)\s*$/, '')
    .trim();
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 6 || name.length > 100) return '';
  if (words.some(word => NAME_STOP_WORDS.has(word.replace(/[^A-Za-z]/g, '').toLowerCase()))) return '';
  // Require name-like tokens while allowing initials, accents, apostrophes,
  // hyphens and lowercase name particles ("van", "de", "bin").
  const particles = new Set(['van', 'von', 'der', 'de', 'da', 'di', 'du', 'la', 'le', 'bin', 'al', 'el', 'del', 'della', 'st']);
  if (words.some(word => !particles.has(word.toLowerCase()) &&
      !/^[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ.'’-]*$/u.test(word))) return '';
  return name;
}

function cleanLeadershipRole(raw) {
  let role = cell(raw)
    .split(/\s+(?:at|@)\s+/i)[0]
    .split(/\s+[-–—|]\s+/)[0]
    .replace(/^(?:the\s+)/i, '')
    .trim();
  if (!LEADERSHIP_WORD_RE.test(role)) return '';
  // Avoid accepting an arbitrary sentence after the title from a search snippet.
  role = role.replace(/[.;].*$/, '').trim();
  return role.slice(0, 120);
}

function leadershipPairFromText(raw) {
  const text = cell(raw).slice(0, 500);
  if (!text || !LEADERSHIP_WORD_RE.test(text)) return null;

  // Common SERP title: "Asha Shah - Chief Technology Officer - Example".
  let m = text.match(/^(.{3,110}?)\s+[-–—|]\s+(.{3,180})$/);
  if (m) {
    const name = cleanLeaderName(m[1]);
    const designation = cleanLeadershipRole(m[2]);
    if (name && designation) return { name, designation };
  }
  // Common article snippet: "Asha Shah, Chief Technology Officer, ...".
  m = text.match(/^(.{3,110}?),\s+(?:the\s+)?(.{3,180})$/);
  if (m) {
    const name = cleanLeaderName(m[1]);
    const designation = cleanLeadershipRole(m[2]);
    if (name && designation) return { name, designation };
  }
  // Statement form: "Asha Shah is the Chief Technology Officer ...".
  m = text.match(/^(.{3,110}?)\s+(?:is|serves as|has been appointed as)\s+(?:the\s+)?(.{3,180})$/i);
  if (m) {
    const name = cleanLeaderName(m[1]);
    const designation = cleanLeadershipRole(m[2]);
    if (name && designation) return { name, designation };
  }
  // Inverted headline: "Chief Technology Officer: Asha Shah".
  m = text.match(/^(.{3,180}?)\s*[:–—-]\s*(.{3,110})$/);
  if (m) {
    const designation = cleanLeadershipRole(m[1]);
    const name = cleanLeaderName(m[2]);
    if (name && designation) return { name, designation };
  }
  return null;
}

/**
 * Convert a company-owned search result into a current leadership candidate.
 * A candidate is accepted only when the URL is on the known corporate domain,
 * the result itself contains a name + senior role, and it carries no past-role
 * wording. The returned record intentionally has no LinkedIn URL.
 */
export function officialLeadershipCandidate(result, website, companyName) {
  const domain = domainFromWebsite(website);
  const url = String(result && result.url || '');
  if (!domain || !officialSourceDomainMatches(url, domain)) return null;
  const title = cell(result && result.title || '');
  const snippet = cell(result && result.snippet || '');
  const evidence = (title + ' ' + snippet).trim();
  if (!evidence || ROLE_PAST_RE.test(evidence)) return null;
  if (!hasOfficialCompanyScope(evidence, companyName)) return null;
  if (!isDurableLeadershipSource(url, evidence)) return null;
  const pair = leadershipPairFromText(title) || leadershipPairFromText(snippet);
  if (!pair) return null;
  // Board pages often list external members with their role at another
  // company. Keep those only when the stated role is at this company.
  if (/board of directors|governance/i.test(evidence) &&
      !hasOfficialCompanyScope(pair.designation, companyName)) return null;
  return {
    ...pair,
    evidenceUrl: url,
    evidenceText: evidence.slice(0, 500),
    sourceType: 'official'
  };
}

/**
 * Validate a person extracted directly from a company-owned leadership page.
 * The domain must match the known company website; board members whose listed
 * role belongs to another company are rejected; no LinkedIn URL is created.
 */
export function officialPageCandidate(candidate, website, companyName) {
  const domain = domainFromWebsite(website);
  if (!domain) return null;
  const url = String(candidate && candidate.url || '');
  if (!officialSourceDomainMatches(url, domain)) return null;
  const name = cleanLeaderName(candidate && candidate.name);
  const designation = cleanLeadershipRole(candidate && candidate.role);
  if (!name || !designation) return null;
  if (ROLE_PAST_RE.test(designation)) return null;
  const pageTitle = cell(candidate && candidate.pageTitle || '');
  const section = cell(candidate && candidate.section || '');
  const context = cell(candidate && candidate.evidence || '').slice(0, 500);
  const roleHasCompany = hasOfficialCompanyScope(designation + ' ' + context, companyName);
  const pageScope = hasOfficialCompanyScope(pageTitle + ' ' + designation, companyName);
  const domainTrust = domainMatchesCompany(domain, companyName);
  const leadershipContext = /(?:leadership|leaders|management|executive|board|governance|who leads|our people)/i
    .test(pageTitle + ' ' + section + ' ' + designation + ' ' + context);
  // Board cards often list an external person's role at another company. Keep
  // them only when the stated role itself is at the target company.
  const boardSection = /board|governance|directors?/i.test(section);
  const boardRole = /\b(?:chair(?:man|person|woman)?|managing director|executive director|non-executive director|independent director|director|board member)\b/i.test(designation);
  if (boardSection && !hasOfficialCompanyScope(designation, companyName) && !boardRole) return null;
  // A verified company domain plus a leadership page is enough when the page
  // title uses a legal variant (e.g. "Sun Pharmaceutical" for "SUN PHARMA").
  if (!pageScope && !roleHasCompany && !(domainTrust && leadershipContext)) return null;
  if (!isDurableLeadershipSource(url, pageTitle + ' ' + section + ' ' + designation + ' ' + context)) return null;
  // A profile link found on the company's own page is real evidence, but it is
  // not a verified profile: keep the URL, never the "verified" claim.
  const profileUrl = linkedinUrlForExport(candidate && candidate.profileUrl);
  return {
    name, designation,
    evidenceUrl: url,
    evidenceText: (name + ' — ' + designation + ' — ' + (pageTitle || section)).slice(0, 500),
    profileUrl,
    sourceType: 'official'
  };
}

/**
 * Country from the company's own search results, used only when no page states
 * an address. Requires the same country in at least two snippets that name the
 * company, so a passing "expands to the US" mention cannot relabel a company.
 */
export function countryFromSerp(serp, companyName) {
  const list = Array.isArray(serp) ? serp : [];
  if (!list.length) return '';
  const tokens = String(companyName || '').toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(t => t.length > 2);
  const counts = new Map();
  for (const r of list) {
    const hay = String((r.title || '') + ' ' + (r.snippet || ''));
    if (!hay) continue;
    const named = !tokens.length || tokens.some(t => hay.toLowerCase().includes(t));
    if (!named) continue;
    // One result says a country once, however many times it repeats it: the
    // rule is two results that name the company and the country, not one loud one.
    const seen = new Set();
    for (const m of hay.matchAll(/\b(India|United States|USA|United Kingdom|UAE|United Arab Emirates|Singapore|Germany|France|Japan|China|Canada|Australia|Brazil|Mexico|Netherlands|Switzerland|Ireland)[a-z]*\b/gi)) {
      const key = m[1].replace(/^usa$/i, 'United States').replace(/^uae$/i, 'United Arab Emirates');
      const canon = key[0].toUpperCase() + key.slice(1);
      seen.add(canon);
    }
    for (const c of seen) counts.set(c, (counts.get(c) || 0) + 1);
  }
  let best = '';
  let bestCount = 0;
  for (const [name, n] of counts) {
    if (n > bestCount) { best = name; bestCount = n; }
  }
  return bestCount >= 2 ? best : '';
}

// A finished miss is final for one result: the same search would return the
// same nothing, so a later pass moves on to the people not tried yet. A page
// that had nothing to do with the name ("unrelated") is not a finished miss —
// Bing may simply have been having a bad moment — so that one is tried again.
const LOOKUP_FINISHED = new Set(['no_match', 'no_name', 'empty']);

/**
 * Whether a person still needs a profile lookup: no usable address, and no
 * finished search that came back empty. A stored value that is not a person's
 * profile (a company page, a listing) counts as missing.
 */
export function needsProfile(person) {
  if (!person || linkedinUrlForExport(person.url)) return false;
  return !LOOKUP_FINISHED.has(String(person.resolveState || ''));
}

/**
 * Which people still need a profile lookup.  Capped, and never names a person
 * twice. People who have had no lookup yet go first: a pass that Bing cut
 * short leaves its last people marked as retryable, and they must not crowd
 * out the ones a press has never reached.
 */
export function resolveTargets(people, max = 6) {
  const cap = Math.max(0, Math.min(10, Number(max) || 0));
  const wanted = [];
  const seen = new Set();
  for (const person of (people || [])) {
    if (!needsProfile(person)) continue;
    const name = cell(person.name) || cell([person.firstName, person.lastName].filter(Boolean).join(' '));
    if (!name) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    wanted.push(person);
  }
  const untried = wanted.filter(p => !p.resolveState);
  const again = wanted.filter(p => p.resolveState);
  return untried.concat(again).slice(0, cap);
}

/**
 * The tooltip for a profile address the lookup found: where it came from.
 * Text only; the cell's link is the address itself.
 */
export function foundByLabel(person) {
  const by = person && person.foundBy;
  if (by === 'serper') return 'Found by a profile search through Serper';
  if (by === 'brave') return 'Found by a profile search through Brave Search';
  if (by === 'bing') return 'Found by a profile search on Bing';
  return 'Found by a profile search';
}

// A search key is a different index from Bing's; `searchedBy` names the one that answered.
const LOOKED_THROUGH = { serper: 'Serper', brave: 'Brave Search' };

/**
 * Why LINKEDIN_URL is empty for a person, in one plain sentence. Text only, so
 * it can be shown next to the cell without ever becoming a link.
 */
export function blankProfileReason(person) {
  const state = (person && person.resolveState) || '';
  if (state === 'captcha' || state === 'consent') {
    return 'The lookup stopped: Bing asked for a human check or its consent screen. ' +
      'Finish it in the Bing tab, then press Find missing LinkedIn URLs.';
  }
  if (state === 'no_match') {
    // A key answers for a different index than Bing: the cell must say which one was asked.
    const through = LOOKED_THROUGH[person.searchedBy] || '';
    const where = through ? ' through ' + through : '';
    if (person.resolveDetail === 'unproven') {
      // A same-name profile is out there; it just does not tie itself to this company.
      return 'A LinkedIn profile with this name was found' + where + ', but it does not mention this company, ' +
        'so it was not used. To check it yourself, search for: site:linkedin.com/in "' + cell(person.name) + '".';
    }
    return through
      ? 'Searched for this name' + where + ': no profile turned up that names this person at this company. ' +
        'Left empty rather than guessed.'
      : 'Searched for this name: Bing returned no profile naming this person at this company. ' +
        'Left empty rather than guessed.';
  }
  if (state === 'empty') {
    const asked = LOOKED_THROUGH[person.searchedBy] || '';
    return 'Searched for this name' + (asked ? ' through ' + asked : ' on Bing') + ': ' + (asked || 'Bing') +
      ' has no results for it at all. Left empty rather than guessed.';
  }
  if (state === 'unrelated') {
    return 'Bing answered with results that do not mention this person at all, which is how Bing answers while ' +
      'it limits automated searches from a network; it is not a sign that there is no profile. Press Find ' +
      'missing LinkedIn URLs to try again later, or add a profile search key in Settings.';
  }
  if (state === 'no_name') return 'The name is too incomplete to search for.';
  if (state === 'error') {
    return 'Bing\u2019s results could not be read for this person. Press Find missing LinkedIn URLs to try again.';
  }
  return 'Not looked up yet. Press Find missing LinkedIn URLs to search for this name.';
}

/**
 * What the "Find missing LinkedIn URLs" control shows for the results on
 * screen. Pure, so the popup and the full results page always agree.
 * `search` is the search key a press will ask ('serper' | 'brave'), or '' when
 * it will read Bing's results page — the line under the button says which.
 */
export function findMissingView(job, max, search = '') {
  const comps = ((job && job.results) || []).filter(c => c.status === 'done');
  const cap = Math.max(0, Math.min(10, Number(max == null ? 6 : max) || 0));
  let without = 0;
  let toTry = 0;
  for (const comp of comps) {
    const people = exportablePeople(comp);
    without += people.filter(p => !linkedinUrlForExport(p.url)).length;
    toTry += resolveTargets(people, cap).length;
  }
  const running = !!(job && (job.running || job.paused));
  const finding = (job && job.finding) || null;
  return {
    cap, without, toTry, running, finding,
    search: LOOKED_THROUGH[search] ? search : '',
    // Offered only while a press would actually look someone up.
    showButton: !running && !finding && toTry > 0
  };
}

/** The sentence under the button: how many are missing, what a press does, and what stopped it. */
export function findMissingNote(view, job) {
  const count = view.without + (view.without === 1 ? ' person has' : ' people have');
  if (view.finding) {
    return 'Looking up LinkedIn profiles — ' + (view.finding.done || 0) + ' of ' + (view.finding.total || 0) + '…';
  }
  if (!view.without) return '';
  if (job && job.attention) return job.attention;   // the last pass was stopped by Bing
  if (view.running) return '';
  if (!view.cap) return count + ' no LinkedIn URL.';
  const lead = count + ' no LinkedIn URL';
  if (!view.toTry) {
    // Everyone without an address has had their lookup, or cannot be searched
    // for by name; each cell's own tooltip says which it was.
    const one = view.without === 1;
    return lead + ': no profile turned up that ties ' + (one ? 'this person to this company' : 'any of them to their company') +
      ', so the cell stays empty rather than guessed. Hover a cell for the reason.';
  }
  // The sentence names the source a press will really ask.
  const how = 'Looks ' + (view.toTry === 1 ? 'this person' : 'these people') + ' up ' +
    (view.search ? 'through ' + LOOKED_THROUGH[view.search] : 'on Bing') + ' — up to ' +
    view.cap + ' per company per press, about 2 seconds apart' +
    (view.search ? '.' : '; stops if Bing asks for a human check.');
  if (view.toTry === view.without) return lead + ' yet. ' + how;
  // Some were searched for already: say exactly how many a press would look up.
  return lead + '; ' + view.toTry + (view.toTry === 1 ? ' of them has' : ' of them have') +
    ' not been searched for yet. ' + how;
}

/** Why a lookup pass stopped, as one honest phrase (empty when it did not). */
function lookupStopText(rs) {
  if (rs.state !== 'blocked') return '';
  if (rs.reason === 'error') return ' — Bing could not be read: try Find missing LinkedIn URLs again';
  if (rs.reason === 'unrelated') return ' — Bing answered with unrelated results: try Find missing LinkedIn URLs later';
  return ' — stopped by a Bing check: finish it, then press Find missing LinkedIn URLs';
}

/** The tooltip line for one company's lookup record ("profile lookup: 2/5 found"). */
export function lookupTitleText(comp) {
  const rs = comp && comp.discovery && comp.discovery.resolve;
  if (!rs || (!rs.attempts && rs.state !== 'blocked')) return '';
  return 'profile lookup: ' + (rs.resolved || 0) + '/' + (rs.attempts || 0) + lookupStopText(rs);
}

/** The summary suffix for all companies (" · profile lookup: 3/7 found"). */
export function lookupSummaryText(results) {
  let attempts = 0;
  let resolved = 0;
  let stopped = null;
  for (const comp of (results || [])) {
    const rs = comp && comp.discovery && comp.discovery.resolve;
    if (!rs) continue;
    attempts += Number(rs.attempts) || 0;
    resolved += Number(rs.resolved) || 0;
    if (rs.state === 'blocked' && !stopped) stopped = rs;
  }
  if (!attempts && !resolved) return '';
  return ' · profile lookup: ' + resolved + '/' + attempts + ' found' + (stopped ? lookupStopText(stopped) : '');
}

/** What to tell the user after a press, built from the worker's answer. */
export function findMissingOutcome(res) {
  if (!res || res.ok === false) {
    return 'The lookup did not start: ' + String((res && res.error) || 'no answer from the extension') + '.';
  }
  // The saved search key did not work, so this pass read Bing's page instead.
  const keyNote = res.keyError ? res.keyError + ' Bing was used instead. ' : '';
  if (res.state === 'blocked') {
    if (res.reason === 'error') return keyNote + 'Bing could not be read, so the lookup stopped. Check the Bing tab, then press again.';
    if (res.reason === 'unrelated') {
      return keyNote + 'Bing answered with results unrelated to the names — which is how Bing answers while it limits ' +
        'automated searches from a network — so the lookup stopped early. Nothing is guessed from a page like that. ' +
        'Try again later, or add a free profile search key in Settings so the lookup does not depend on Bing.';
    }
    return keyNote + 'Bing asked for a human check, so the lookup stopped. Finish it in the Bing tab, then press again.';
  }
  if (res.state === 'stopped') return keyNote + 'The lookup stopped because research was started.';
  if (res.state === 'none') {
    return keyNote + (res.stillMissing
      ? res.stillMissing + (res.stillMissing === 1 ? ' person has' : ' people have') +
        ' no LinkedIn URL, and there is no one left to look up. Hover a cell for the reason.'
      : 'Everyone in the results already has a LinkedIn URL.');
  }
  let text = keyNote + 'Looked up ' + res.attempts + (res.attempts === 1 ? ' person' : ' people') + ': found ' +
    res.resolved + (res.resolved === 1 ? ' profile' : ' profiles') + '.';
  if (res.leftToTry) text += ' Press again to continue with the ones not tried yet.';
  const unfound = Math.max(0, Number(res.stillMissing || 0) - Number(res.leftToTry || 0));
  if (unfound) {
    text += ' ' + unfound + (unfound === 1 ? ' has' : ' have') + ' no profile that search returns — left empty, never guessed.';
  }
  return text;
}

/**
 * Turn collected diagnostics into one honest outcome. Kept pure so every
 * branch (blocked, parse error, no profiles, rejected, source blocked) is
 * covered by deterministic tests.
 */
export function classifyOutcome(peopleCount, discovery) {
  const d = discovery || {};
  const states = d.sourceStates || {};
  const official = d.official || {};
  const rejected = Object.values(d.rejected || {}).reduce((sum, n) => sum + Number(n || 0), 0);
  const parts = [
    Number(d.queryCount || 0) + ' queries',
    Number(d.rawResultCount || 0) + ' readable results',
    Number(d.profileResultCount || 0) + ' profile results',
    rejected + ' rejected'
  ];
  if (official.used) {
    parts.push(Number(official.pages || 0) + ' company pages');
    parts.push(Number(official.candidates || 0) + ' official candidates');
    if (official.errors) parts.push(Number(official.errors) + ' company-page errors');
  }
  const query = (d.queries || []).slice(-1)[0];
  const detail = parts.join(' · ') + (query ? ' · last query: ' + String(query).slice(0, 160) : '');

  if (peopleCount > 0) return { outcome: 'people_found', reason: '', detail };
  if (states.captcha || states['bing-captcha'] || states.consent || states['bing-consent']) {
    return {
      outcome: 'search_blocked',
      reason: (states.captcha || states['bing-captcha'])
        ? 'Search blocked by Bing verification' : 'Bing consent is required',
      detail
    };
  }
  if (states['extractor-error'] || states['bing-extractor-error']) {
    return { outcome: 'search_error', reason: 'Search results could not be read', detail };
  }  // A plain name that fits more than one LinkedIn page: the company was not
  // chosen for the user, so the result asks for its LinkedIn URL.
  if (Array.isArray(d.ambiguous) && d.ambiguous.length) {
    return {
      outcome: 'ambiguous',
      reason: 'Several LinkedIn pages match this name (' + d.ambiguous.slice(0, 3).join(', ') +
        ') — paste the company\'s LinkedIn URL to pin it',
      detail
    };
  }

  if (official.blocked) {
    return {
      outcome: 'source_blocked',
      reason: 'Company website blocked automated access',
      detail
    };
  }
  if (official.errors && !official.accepted) {
    return {
      outcome: 'source_error',
      reason: 'Company website pages could not be read',
      detail
    };
  }
  if (!d.profileResultCount) {
    return {
      outcome: 'no_profile_results',
      reason: official.used
        ? 'No matching LinkedIn profiles or explicit company leadership evidence was found'
        : 'No matching LinkedIn profiles were returned by Bing',
      detail
    };
  }
  if (!d.acceptedCount && rejected) {
    return {
      outcome: 'candidates_rejected',
      reason: 'Profile candidates did not pass company/current-role checks',
      detail
    };
  }
  return { outcome: 'no_public_match', reason: 'No evidence-backed decision-maker was found', detail };
}

function cleanEmailPart(s) {
  return (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9]/g, '').toLowerCase();
}

/**
 * Pattern-estimate the corporate email. ALWAYS flagged "estimated — unverified".
 * Returns { email, status, alternates } or null when no domain.
 */
export function emailFor(fullName, domain) {
  if (!domain || !fullName) return null;
  const parts = fullName.trim().split(/\s+/).filter(p => /[A-Za-z]/.test(p));
  if (parts.length < 1) return null;
  const first = cleanEmailPart(parts[0]);
  const last = cleanEmailPart(parts[parts.length - 1]);
  if (!first || !last) return null;
  const f = first.charAt(0);
  const candidates = [`${first}.${last}`, `${f}${last}`, `${first}${last}`, `${first}`, `${first}_${last}`, `${f}.${last}`];
  return {
    email: `${candidates[0]}@${domain}`,
    status: 'estimated — unverified',
    alternates: candidates.slice(1).map(c => `${c}@${domain}`)
  };
}

// ------------------------------------------------------------- exports ----

export function cell(v) {
  let s = v === null || v === undefined ? '' : String(v);
  return s.replace(/\t/g, ' ').replace(/\r?\n/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** Normalize an exported spreadsheet cell without changing runtime source data. */
export function exportCell(v) {
  let s = cell(v);
  // Spreadsheet apps treat leading formula characters as executable input.
  // Prefix an apostrophe so a source/title pasted into an export stays text.
  if (/^[=+\-@]/.test(s)) s = "'" + s;
  return s;
}

/**
 * The default export is deliberately a small, stable CRM contract.  Keep the
 * labels uppercase: downstream import mappings often match them literally.
 */
export const CRM_EXPORT_HEADERS = [
  'PROSPECT_FIRST_NAME',
  'PROSPECT_LAST_NAME',
  'DESIGNATION',
  'EMAIL_ID',
  'COMPANY_NAME',
  'COMPANY_SIZE',
  'COUNTRY',
  'INDUSTRY_TYPE',
  'WEBSITE_NAME',
  'LINKEDIN_URL'
];

/**
 * Split a display name without inventing information.  A CRM has no middle
 * name field, so every token after the first is retained in the last-name
 * cell; this preserves particles such as "de la", "van", and "von" rather
 * than dropping them.  Comma-ordered names are intentionally left blank
 * because their order is ambiguous without a source-specific parser.
 */
export function splitProspectName(name) {
  let value = cell(name);
  if (!value) return { firstName: '', lastName: '' };
  value = value
    .replace(/^(?:(?:dr|mr|mrs|ms|mx|prof)\.?\s+)+/i, '')
    .replace(/(?:,?\s+(?:jr|sr|ii|iii|iv|phd|md))\.?$/i, '')
    .trim();
  if (!value || /[,;|]/.test(value) || /\d/.test(value)) return { firstName: '', lastName: '' };
  const parts = value.split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: '', lastName: '' };
  return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
}

// Path segments LinkedIn uses for its own pages; none of them is a person's slug.
const NOT_A_PERSON = new Set([
  'dir', 'directory', 'topic', 'group', 'groups', 'pulse', 'company', 'school', 'jobs',
  'search', 'today', 'mynetwork', 'feed', 'login'
]);

/**
 * The one rule for a person's LinkedIn address. Discovery, the lookup, the
 * grid and the CSV all go through here, so they can never disagree.
 *
 * Only an observed public profile passes:
 *   https://<linkedin.com or a country host>/in/<slug>   (a sub-page of a profile is that profile)
 *   https://<linkedin.com or a country host>/pub/<slug>
 * Anything else returns '': company and school pages, /pub/dir/ listings,
 * look-alike hosts, bare paths, malformed text. Nothing is built here — every
 * character of the path was read from a page or a search result.
 */
export function linkedinUrlForExport(value) {
  let url = cell(value);
  if (!url) return '';
  // Structured data on company sites often lists the address without its scheme.
  if (/^\/\//.test(url)) url = 'https:' + url;
  else if (/^(?:[a-z]{2,3}\.)?linkedin\.com\/(?:in|pub)\//i.test(url)) url = 'https://' + url;
  let parsed;
  try { parsed = new URL(url); } catch (e) { return ''; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return '';
  if (!/(?:^|\.)linkedin\.com$/.test(parsed.hostname)) return '';
  const m = parsed.pathname.match(/^\/(in|pub)\/([A-Za-z0-9][A-Za-z0-9._-]*)(\/[^#?]*)?$/i);
  if (!m || m[2].length < 2) return '';
  if (NOT_A_PERSON.has(m[2].toLowerCase())) return '';
  // /pub/ is supported in its single-path form only; the older numbered
  // addresses (/pub/name/12/3ab/456) cannot be confirmed and are left out
  // rather than rewritten.
  if (/^pub$/i.test(m[1]) && m[3] && m[3].replace(/\/+/g, '')) return '';
  // Drop tracking parameters (?trk=…) and fold the country hosts into one
  // identity: in.linkedin.com/in/Name/ and www.linkedin.com/in/Name/ are the
  // same person, and treating them as different created duplicate rows.
  return 'https://www.linkedin.com/' + m[1].toLowerCase() + '/' + m[2].toLowerCase() + '/';
}

/** The public company domain is a portable CRM value; never infer one here. */
export function websiteNameForExport(website) {
  return domainFromWebsite(website) || '';
}

function priorityRank(person) {
  // `pri` is the number (1 = C-suite … 5 = managers). `priority` is only its
  // label, "P1", so it is used just as a fallback when the number is missing.
  return Number(person.pri) ||
    Number(String(person.priority || '').replace(/\D/g, '')) || 9;
}

/**
 * Order for one company's people, shared by the on-screen grid and the CSV so
 * the two can never disagree: most relevant first (priority, then score), with
 * the name as a final tie-break so the order is stable.
 */
export function sortPeople(comp) {
  return [...(comp.people || [])].sort((a, b) =>
    priorityRank(a) - priorityRank(b) ||
    (Number(b.score) || 0) - (Number(a.score) || 0) ||
    String(a.name || '').localeCompare(String(b.name || '')));
}

/**
 * The one rule for who is exported: a company's people in display order,
 * without anyone flagged as a possibly-past role. The on-screen grid and the
 * CSV both read from here, so a person is either in both or in neither.
 */
export function exportablePeople(comp) {
  return sortPeople(comp).filter(p => p.currentEmployer !== 'review-past');
}

/**
 * The records a filtered export writes: only the people in view, each record
 * regrouped around them. The record is the original one with its people
 * narrowed and every other field kept, so a filtered export shows and writes
 * exactly what the unfiltered one does for the same people.
 */
export function regroupForExport(rows) {
  const map = new Map();
  for (const r of (rows || [])) {
    const existing = map.get(r.comp.id);
    if (existing) {
      if (r.kind === 'person') existing.people.push(r.p);
      else existing.hasReview = true;
      continue;
    }
    map.set(r.comp.id, { ...r.comp, people: r.kind === 'person' ? [r.p] : [], hasReview: r.kind !== 'person' });
  }
  return [...map.values()].filter(c => c.people.length || c.hasReview);
}

export const NOT_FOUND = 'Not Found';

/**
 * The ten cells of one person's row, exactly as the CSV writes them. The table
 * on screen is filled from here too, so a cell can never read one way on
 * screen and another way in the file.
 */
export function crmRowCells(p, comp) {
  const name = splitProspectName(p.name);
  return [
    name.firstName,
    name.lastName,
    p.designation || '',
    p.email || '',
    // A company record may fall back to its typed line for the name; a profile
    // record's input is a pasted address or table row and never enters a cell.
    comp.type === 'profile' ? (comp.name || '') : (comp.name || comp.input || ''),
    comp.size || '',
    comp.country || '',
    comp.industry || '',
    websiteNameForExport(comp.website),
    linkedinUrlForExport(p.url)
  ];
}

function crmPersonRow(p, comp, fillMissing = false) {
  const row = crmRowCells(p, comp);
  // Opt-in placeholder only: a label, never data. The default stays blank so a
  // CRM import cannot mistake "Not Found" for a real value.
  return fillMissing ? row.map(v => (v === '' ? NOT_FOUND : v)) : row;
}

/**
 * One row model for the export, so a tab or newline inside a scraped value
 * can never shift a column.
 */
function exportRows(companies, { fillMissing = false } = {}) {
  const rows = [];
  const sorted = [...companies].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  for (const comp of sorted) {
    // Review diagnostics stay in the UI. Putting one in a CRM
    // prospect field would manufacture a lead that does not exist.
    for (const p of exportablePeople(comp)) rows.push(crmPersonRow(p, comp, fillMissing));
  }
  return rows;
}

/** How many prospect rows a given selection would actually export. */
export function exportRowCount(companies) {
  return exportRows(companies).length;
}

/** RFC-4180 quoting. Caller prepends the UTF-8 BOM on download. */
function csvCell(v) {
  // RFC 4180: quote when the value holds a delimiter, a quote or a line break.
  const s = exportCell(v).replace(/[\r\n\t]+/g, ' ');
  return /[",]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/**
 * The only export format: the 10-column CRM contract as CSV, one row per
 * accepted current person. Exactly these columns, in this order, nothing else.
 * Unknown options are ignored, so no caller can widen the output.
 */
export function buildCSV(companies, { fillMissing = false } = {}) {
  return [CRM_EXPORT_HEADERS, ...exportRows(companies, { fillMissing })]
    .map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
// --------------------------------------------------------------- misc -----

export function fmtEta(seconds) {
  if (!isFinite(seconds) || seconds <= 0) return '—';
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  if (m < 60) return `${m}m ${s}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}
