// LeadScout — background orchestrator (MV3 service worker, ES module).
//
// Pipeline per company (each company is researched in FULL isolation — this is
// what prevents the "bulk paste gives wrong details" problem):
//   1. resolve company slug (Bing)            [only for plain names]
//   2. read the LinkedIn company page         [deepScan, verified facts]
//   3. run scoped Bing queries for profiles   [site:linkedin.com/in "Company"]
//   4. optional AI enrichment (Groq/Gemini)   [corpus-restricted, no invention]
//   5. rank, dedupe, flag verification, estimate emails
//
// All browsing happens in real hidden tabs with the user's own session, with
// human-like pacing; captcha walls pause the queue for manual handling.

import { DEFAULT_SETTINGS, PROVIDERS } from './lib/parse.js';
import { normalizeKeyMeta } from './lib/keys.js';
import {
  slugFromUrl, titleCaseSlug, decodeBingUrl, parseProfileTitle, linkedinHandle,
  isLinkedInProfile, linkedinUrlForExport, exportablePeople,
  companyMatch, companyMatchPartial, emailFor, domainFromWebsite,
  extractSizeFromText, overlapTokens, kebabName, slugScore, looseResolveMatch,
  roleCurrency, matchHunterEmail, isEstimatedEmail, cell, nameEvidence, officialLeadershipCandidate, resolveTargets,
  inferWebsiteFromSerp, officialPageCandidate, classifyOutcome, domainMatchesCompany, websiteCandidates,
  companyFactsFromPage, countryFromSerp
} from './lib/parse.js';
import { classifyDesignation, seniorityBonus } from './lib/rank.js';
import { aiResearch, aiTestKey } from './lib/ai.js';
import { hunterDomainSearch } from './lib/hunter.js';
import { extractBingResults, extractLinkedInCompany, extractOfficialLeadership, readProfilePageState } from './lib/extract.js';
import { extractPageLeads } from './content.js';
import { normalizeRecord, linkedinSearchQueries, pickProfileResult, resultMentionsName, unprovenProfile } from './lib/records.js';
import { SEARCH_PROVIDERS, SEARCH_TEST_QUERY, activeSearchProvider, searchRequest, readSearchAnswer, searchTestOutcome } from './lib/search.js';

// ------------------------------------------------------------ app state ----

let SETTINGS = { ...DEFAULT_SETTINGS, keys: { ...DEFAULT_SETTINGS.keys } };
const S = {
  job: {
    running: false, paused: false, cursor: 0, queue: [], results: [],
    startedAt: null, finishedAt: null, attention: null, perCompanyMs: 0, doneCount: 0,
    finding: null
  },
  busy: false,
  runId: 0,
  findGen: 0,
  tabBing: null,
  tabLI: null,
  tabOfficial: null,
  lastActiveTab: null,
  heartbeat: null,
  profileWalls: 0,
  profileStop: false
};

function persist() {
  S.job.updatedAt = Date.now();
  return chrome.storage.local.set({ job: S.job });
}
async function loadAll() {
  const st = await chrome.storage.local.get(['settings', 'job']);
  if (st.settings) SETTINGS = {
    ...DEFAULT_SETTINGS, ...st.settings,
    keys: { ...DEFAULT_SETTINGS.keys, ...(st.settings.keys || {}) },
    keyMeta: normalizeKeyMeta(st.settings.keyMeta)
  };
  if (st.job) S.job = { ...S.job, ...st.job };
}
async function saveSettings() {
  await chrome.storage.local.set({ settings: SETTINGS });
}

function setBadge() {
  try {
    if (S.job.running) {
      const remaining = Math.max(0, S.job.queue.length - S.job.cursor);
      chrome.action.setBadgeText({ text: String(remaining) });
      chrome.action.setBadgeBackgroundColor({ color: '#6D28D9' });
    } else {
      chrome.action.setBadgeText({ text: '' });
    }
  } catch (e) { /* ignore */ }
}

function notify(id, title, message) {
  try {
    chrome.notifications.create(id, {
      type: 'basic', iconUrl: 'icons/icon48.png', title, message
    });
  } catch (e) { /* ignore */ }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
// Human-like pacing jitter (NOT cryptographic — timing only), still uses CSPRNG for cleanliness.
function jitter(base) {
  const arr = new Uint32Array(1);
  crypto.getRandomValues(arr);
  const factor = 0.75 + (arr[0] / 4294967296) * 0.6; // 0.75 – 1.35
  return Math.max(400, Math.round(base * factor));
}

// ------------------------------------------------------- worker-tab utils ----

async function ensureTab(which, url) {
  const key = which === 'bing' ? 'tabBing' : (which === 'official' ? 'tabOfficial' : 'tabLI');
  let tabId = S[key];
  const wants = url;
  try {
    const tab = await chrome.tabs.get(tabId);
    if (tab && !tab.id) throw new Error('no tab');
  } catch (e) {
    const created = await chrome.tabs.create({ url: 'about:blank', active: false });
    tabId = created.id;
    S[key] = tabId;
  }
  await navigateTab(tabId, wants);
  return tabId;
}

/**
 * Start a navigation and wait until the tab has actually moved off the old
 * document. chrome.tabs.update resolves before the new load begins, so a
 * caller that checks tab.status immediately can still see the PREVIOUS page as
 * "complete" and read its DOM — which silently returns the last search's
 * results. Waiting for loading (or a changed URL) closes that race.
 */
async function navigateTab(tabId, url) {
  let before = '';
  try { before = String((await chrome.tabs.get(tabId)).url || ''); } catch (e) { before = ''; }
  await chrome.tabs.update(tabId, { url });
  const t0 = Date.now();
  while (Date.now() - t0 < 5000) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch (e) { return; }
    if (tab.status !== 'complete' || (tab.url && tab.url !== before)) return;
    await sleep(120);
  }
}

async function waitForTabLoad(tabId, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    let tab;
    try { tab = await chrome.tabs.get(tabId); } catch (e) { throw new Error('Tab was closed'); }
    if (tab.status === 'complete') { await sleep(450); return; } // settle for late-rendered DOM
    await sleep(300);
  }
  // timeout — proceed anyway; the extractor will tell us what it sees
}

// ----------------------------------------------- injected page extractors ----
// Defined in lib/extract.js and imported above — the SAME functions are used
// by the popup for "Add current page", so behaviour is identical everywhere.

// ------------------------------------------------------------ search I/O ----

async function bingSearch(query) {
  const host = SETTINGS.searchHost || 'www.bing.com';
  const url = 'https://' + host + '/search?q=' + encodeURIComponent(query) + '&count=30';
  let tabId = await ensureTab('bing', url);
  await waitForTabLoad(tabId, 22000);
  const meta = {
    query: query, state: 'ok', attempts: 0, resultCount: 0,
    profileResultCount: 0, standardResultCount: 0
  };
  let res = null;
  let extractionErrors = 0;
  let lastError = '';
  for (let attempt = 0; attempt < 3; attempt++) {
    meta.attempts = attempt + 1;
    try {
      const frames = await chrome.scripting.executeScript({ target: { tabId }, func: extractBingResults });
      res = frames && frames[0] && frames[0].result;
    } catch (e) {
      extractionErrors++;
      lastError = String(e && e.message || e);
      // A reused search tab can end up on about:blank (crashed, closed by the
      // renderer, or replaced by a redirect). Recreate it once and carry on
      // instead of failing every remaining company.
      if (attempt === 1) {
        try { await chrome.tabs.remove(tabId); } catch (e2) { /* already gone */ }
        S.tabBing = null;
        tabId = await ensureTab('bing', url);
        await waitForTabLoad(tabId, 22000);
        await sleep(700);
      } else {
        await sleep(1200);
      }
      continue;
    }
    if (res && res.captcha) break;
    if (res && res.consent && attempt < 2) {
      await sleep(2600);   // first-run/region redirect — give it a beat, re-read
      continue;
    }
    if (res && res.results && res.results.length) break;
    await sleep(1400); // late render — try once more
  }
  if (!res) {
    const err = new Error('Bing result extraction failed after ' + extractionErrors + ' attempts' + (lastError ? ': ' + lastError : ''));
    err.code = 'bing-extractor-error';
    throw err;
  }
  if (res.captcha) {
    meta.state = 'captcha';
    S.job.paused = true;
    S.job.attention = 'Bing is asking for human verification. Open any Bing search tab, complete the check, then click Resume.';
    await persist();
    notify('ls-captcha', 'LeadScout paused', 'Bing needs human verification — complete it, then Resume in LeadScout.');
    const err = new Error('Bing captcha — queue paused');
    err.code = 'bing-captcha';
    throw err;
  }
  if (res.consent) {
    meta.state = 'consent';
    S.job.paused = true;
    S.job.attention = 'Bing needs consent before search results can load. Open the LeadScout Bing tab, complete the consent screen, then click Resume.';
    await persist();
    notify('ls-consent', 'LeadScout paused', 'Bing needs consent before LeadScout can search. Complete it in the Bing tab, then Resume.');
    const err = new Error('Bing consent required — queue paused');
    err.code = 'bing-consent';
    throw err;
  }
  const results = (res.results || []).map(r => ({ ...r, url: decodeBingUrl(r.url) }));
  meta.resultCount = results.length;
  meta.standardResultCount = Number(res.standardResultCount || 0);
  meta.profileResultCount = results.filter(r => isLinkedInProfile(r.url)).length;
  if (res.noResults) meta.state = 'no-results';
  else if (!results.length) meta.state = 'no-readable-results';
  // v1.4: skip the trailing pacing delay when the queue stopped (no wasted lag)
  if (S.job.running && !S.job.paused) {
    await sleep(jitter(SETTINGS.bingDelayMs || 2200));
  }
  return { results, meta };
}

async function readLinkedInCompany(slug) {
  // v1.1: the /about/ page carries ALL company facts (industry, size, HQ,
  // website) — the base page is heavily authwalled for guests and often omits
  // them. Try /about/ first, then the base page; re-extract to ride out
  // LinkedIn's late SPA rendering. Bail fast on hard authwalls.
  const urls = [
    'https://www.linkedin.com/company/' + slug + '/about/',
    'https://www.linkedin.com/company/' + slug + '/'
  ];
  let best = { found: false, authwall: false };
  for (const url of urls) {
    const tabId = await ensureTab('li', url);
    let last = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      await waitForTabLoad(tabId, 28000);
      await sleep(1400);
      let out = null;
      try {
        const frames = await chrome.scripting.executeScript({ target: { tabId }, func: extractLinkedInCompany });
        out = frames && frames[0] && frames[0].result;
      } catch (e) { out = null; }
      if (!out) { await sleep(1800); continue; }
      last = out;
      if (out.authwall) break;                                    // wall → try next URL form
      if (out.found && (out.industry || out.size || out.hq || out.website)) return out;
      if (out.found && attempt >= 1) break;                       // name at least; accept
      await sleep(1800);                                          // late render — re-extract
    }
    if (last && last.found) best = last;
    else if (last && last.authwall) best.authwall = true;   // a wall on every form of the page is reported as one
    if (best.found && (best.industry || best.size || best.hq || best.website)) return best;
    // name-only or walled → fall through and try the other URL form
  }
  return best;
}

// ------------------------------------------------------------ query plans ----

function stripQuotes(s) { return String(s || '').replace(/[""]/g, ' ').trim(); }

function buildQueries(item) {
  const name = stripQuotes(item.name || titleCaseSlug(item.slug));
  const q = [];
  // (v1.2: the resolve query moved to researchCompany step 1 — no duplicate here)
  const mode = SETTINGS.scanMode || 'standard';
  const execQ = 'site:linkedin.com/in "' + name + '" ("CEO" OR "CTO" OR "CIO" OR "COO" OR "Founder" OR "Co-Founder" OR "President" OR "Chief" OR "Owner" OR "Managing Director")';
  const leadQ = 'site:linkedin.com/in "' + name + '" ("Head of" OR "VP" OR "Vice President" OR "Director") ("Product" OR "Engineering" OR "Technology" OR "Software")';
  const aiQ = 'site:linkedin.com/in "' + name + '" ("AI" OR "Machine Learning" OR "Generative AI" OR "Automation" OR "Data Science")';
  const digQ = 'site:linkedin.com/in "' + name + '" ("Digital Transformation" OR "Innovation" OR "IT Director" OR "CISO" OR "Architect" OR "R&D")';
  if (mode === 'quick') q.push(execQ);
  else if (mode === 'standard') { q.push(execQ, leadQ); }
  else { q.push(execQ, leadQ, aiQ, digQ); }
  return q;
}

function buildOfficialLeadershipQueries(website) {
  const domain = domainFromWebsite(website);
  if (!domain) return [];
  const seniorRoles = '"Chief Executive Officer" OR CEO OR CTO OR CIO OR "Managing Director" OR President OR Founder OR "Head of Engineering" OR "Head of Product"';
  return [
    'site:' + domain + ' (' + seniorRoles + ')',
    'site:' + domain + ' (leadership OR "executive team" OR management OR "our people")'
  ];
}

// ------------------------------------------------------ people assembly -----

function peopleFromSerp(serp, companyName, allowPartial) {
  const out = [];
  const seen = new Set();
  const stats = {
    resultCount: (serp || []).length, profileResultCount: 0, parseableCount: 0,
    acceptedCount: 0,
    rejected: {
      not_profile: 0, bad_profile_url: 0, directory_or_nonperson: 0,
      duplicate: 0, unparseable_title: 0, wrong_company: 0, past_role: 0
    }
  };
  // Strict all-token match by default (anti-bleed). When a plain company name
  // could NOT be resolved to a LinkedIn page, the typed legal name won't appear
  // on profiles ("at Zoho" vs "Zoho Corporation") — fall back to partial
  // token matching, still scoped to this company's own search results.
  const match = allowPartial
    ? (hay) => companyMatch(hay, companyName) || companyMatchPartial(hay, companyName)
    : (hay) => companyMatch(hay, companyName);
  for (const r of serp) {
    // One rule for the address, applied here, once: what is stored is exactly
    // what the grid shows and the CSV writes. A sub-page of a profile, a /pub/
    // address and a country host all become the same canonical profile URL.
    const url = linkedinUrlForExport(r.url);
    if (!url) { stats.rejected.not_profile++; continue; }
    stats.profileResultCount++;
    const handle = linkedinHandle(url);
    if (!handle) { stats.rejected.bad_profile_url++; continue; }
    const parsed = parseProfileTitle(r.title);
    // v1.4 precision: LinkedIn directory/collection handles are not people
    if (/^dir(\/|-|$)/i.test(handle) || /^(topic|groups?|pulse)\b/i.test(handle)) {
      stats.rejected.directory_or_nonperson++;
      continue;
    }
    if (seen.has(handle)) { stats.rejected.duplicate++; continue; }
    if (!parsed || !parsed.name) { stats.rejected.unparseable_title++; continue; }
    stats.parseableCount++;
    const titleHay = r.title || '';
    const snippetHay = r.snippet || '';
    const inTitle = match(titleHay, companyName);
    const inSnippet = match(snippetHay, companyName);
    if (!inTitle && !inSnippet) { stats.rejected.wrong_company++; continue; }
    // v1.3 role currency: keep only CURRENT roles at this company.
    // Title mentions are the indexed headline (current); snippet-only mentions
    // that carry past-role markers BEFORE the company name are dropped.
    const role = roleCurrency(inTitle, inSnippet, titleHay, snippetHay, companyName);
    if (role === 'past') { stats.rejected.past_role++; continue; }
    seen.add(handle);
    const cls = classifyDesignation(parsed.designation);
    const confidence = role === 'current' ? 0.85 : (role === 'snippet' ? 0.55 : 0.45);
    out.push({
      name: parsed.name,
      designation: parsed.designation,
      url, handle,
      urlVerified: true,
      currentEmployer: role,
      source: 'bing',
      sourceType: 'linkedin',
      confidence: confidence,
      cat: cls.cat, pri: cls.pri, score: cls.sc
    });
    stats.acceptedCount++;
  }
  return { people: out, stats };
}

function peopleFromOfficialSources(serp, website, companyName) {
  const out = [];
  const seen = new Set();
  const stats = {
    resultCount: (serp || []).length, acceptedCount: 0,
    rejected: { no_explicit_current_leader: 0, duplicate: 0 }
  };
  for (const r of (serp || [])) {
    const candidate = officialLeadershipCandidate(r, website, companyName);
    if (!candidate) { stats.rejected.no_explicit_current_leader++; continue; }
    const key = candidate.name.toLowerCase();
    if (seen.has(key)) { stats.rejected.duplicate++; continue; }
    seen.add(key);
    const cls = classifyDesignation(candidate.designation);
    out.push({
      name: candidate.name,
      designation: candidate.designation,
      url: '', handle: null, urlVerified: false,
      evidenceUrl: candidate.evidenceUrl,
      evidenceText: candidate.evidenceText,
      sourceType: 'official', source: 'official',
      verification: 'Official company source',
      currentEmployer: 'official', confidence: 0.8,
      cat: cls.cat, pri: cls.pri, score: cls.sc
    });
    stats.acceptedCount++;
  }
  return { people: out, stats };
}

function mergeEvidencePeople(base, additional) {
  for (const p of (additional || [])) {
    const existing = base.find(b =>
      (p.handle && b.handle === p.handle) ||
      (b.name || '').toLowerCase() === (p.name || '').toLowerCase());
    if (existing) {
      // A LinkedIn profile remains the preferred link, but keep the official
      // evidence URL as a second proof point when it exists.
      if (!existing.evidenceUrl && p.evidenceUrl) existing.evidenceUrl = p.evidenceUrl;
      // A profile link the company published for this person fills an empty
      // address. An address already found in search is the stronger value and
      // is never replaced.
      const published = linkedinUrlForExport(p.profileUrl);
      if (published && !linkedinUrlForExport(existing.url)) {
        existing.url = published;
        existing.handle = linkedinHandle(published);
        existing.urlVerified = false;
        existing.linkedinSource = 'official-page';
      }
      continue;
    }
    base.push(p);
  }
  return base;
}

function makeDiscovery() {
  return {
    queryCount: 0, rawResultCount: 0, profileResultCount: 0,
    parseableCount: 0, acceptedCount: 0,
    queries: [],
    rejected: {
      bad_profile_url: 0, directory_or_nonperson: 0, duplicate: 0,
      unparseable_title: 0, wrong_company: 0, past_role: 0,
      no_explicit_current_leader: 0
    },
    official: { used: false, pages: 0, candidates: 0, accepted: 0, blocked: 0, errors: 0, visited: [] },
    sourceStates: {}, fallbackUsed: false, officialFallbackUsed: false
  };
}

function recordSearch(discovery, meta) {
  if (!meta) return;
  discovery.queryCount++;
  discovery.rawResultCount += Number(meta.resultCount || 0);
  discovery.profileResultCount += Number(meta.profileResultCount || 0);
  if (meta.query && discovery.queries.length < 8 && !discovery.queries.includes(meta.query)) {
    discovery.queries.push(String(meta.query).slice(0, 240));
  }
  const state = meta.state || 'ok';
  discovery.sourceStates[state] = (discovery.sourceStates[state] || 0) + 1;
}

function applyCandidateStats(discovery, stats) {
  if (!stats) return;
  discovery.parseableCount = Number(stats.parseableCount || 0);
  discovery.acceptedCount = Number(stats.acceptedCount || 0);
  for (const [reason, count] of Object.entries(stats.rejected || {})) {
    if (reason === 'not_profile') continue;
    discovery.rejected[reason] = Number(count || 0);
  }
}

function buildReviewOutcome(comp) {
  const outcome = classifyOutcome((comp.people || []).length, comp.discovery || makeDiscovery());
  comp.outcome = outcome.outcome;
  comp.reviewReason = outcome.reason;
  comp.reviewDetail = outcome.detail;
}

function mergeAiPeople(base, aiPeople, serp, companyName) {
  const serpProfiles = new Set((serp || []).map(r => linkedinUrlForExport(r.url)).filter(Boolean));
  let dropped = 0;
  for (const p of (aiPeople || [])) {
    if (!p || !p.name) continue;
    // v1.3: the AI is instructed to emit current:true only for people who
    // hold that designation at this company NOW. Anything marked false (a
    // past role) is dropped outright.
    if (p.current === false) continue;
    const name = cell(p.name).slice(0, 120);
    if (!name) continue;
    let desig = cell(p.designation).slice(0, 120);
    // The model may repeat an address that this company's own search results
    // contain, and nothing else. One it composed itself is discarded here.
    let url = linkedinUrlForExport(p.linkedin_url);
    const handle = url ? linkedinHandle(url) : null;
    if (url && !serpProfiles.has(url)) url = '';      // never keep an unverifiable URL
    const verified = !!(url && handle);

    // v1.4.1 anti-hallucination gate: the model's output is only a proposal.
    // A person is kept when this company's own corpus mentions them; the role
    // then comes from that result, never from the model's "current" claim.
    let evidence = null;
    if (verified) {
      const idx = (serp || []).findIndex(r => linkedinUrlForExport(r.url) === url);
      if (idx !== -1) {
        const r = serp[idx];
        const role = roleCurrency(companyMatch(r.title || '', companyName),
          companyMatch(r.snippet || '', companyName), r.title || '', r.snippet || '', companyName);
        if (role !== 'past') evidence = { index: idx, role };
      }
    } else {
      evidence = nameEvidence(name, serp, companyName);
    }
    if (!evidence) {
      dropped++;   // invented, out-of-company, or past-role person
      continue;
    }

    const existing = base.find(b =>
      (handle && b.handle === handle) ||
      b.name.toLowerCase() === name.toLowerCase());
    if (existing) {
      if (!existing.designation && desig) existing.designation = desig;
      existing.confidence = Math.min(1, Math.max(existing.confidence, Number(p.confidence) || 0.5));
      // A leader the company page named without a link gets the profile this
      // company's search results hold for the same name — and never loses one.
      if (verified && !linkedinUrlForExport(existing.url)) {
        existing.url = url;
        existing.handle = handle;
        existing.urlVerified = true;
        existing.linkedinSource = 'search';
        if (existing.sourceType !== 'linkedin') existing.sourceType = 'linkedin';
      }
      continue;
    }
    const cls = classifyDesignation(desig || '');
    base.push({
      name, designation: desig, url, handle: handle || null,
      urlVerified: verified,
      currentEmployer: evidence.role,
      source: verified ? 'bing+ai' : 'ai+corpus',
      sourceType: verified ? 'linkedin' : 'ai',
      confidence: Math.min(1, (Number(p.confidence) || 0.5) * (verified ? 1 : 0.85)),
      cat: cls.cat, pri: cls.pri, score: Math.round(cls.sc * (verified ? 1 : 0.85))
    });
  }
  return { people: base, dropped };
}

function finalizePeople(people, domain, estimateEmails, hunterData) {
  for (const p of people) {
    const cls = classifyDesignation(p.designation || '');
    p.cat = cls.cat; p.pri = cls.pri;
    p.score = cls.sc + seniorityBonus(p.designation || '') + (p.urlVerified ? 6 : 0) +
      Math.round((p.confidence || 0.5) * 8);
    // currency demotion: possibly-past roles sink below verified-current ones
    if (p.currentEmployer === 'review-past') p.score -= 14;
    else if (p.currentEmployer === 'snippet') p.score -= 5;
    p.priority = 'P' + (p.pri || 5);
    // An address a page published for this person is kept as it is. An address
    // Hunter.io has seen for the person is added when there is one. A pattern
    // estimate — from Hunter's domain pattern, or from the name and the domain —
    // is written only when the user asked for estimates, and is never called verified.
    if (p.email && !p.emailStatus) p.emailStatus = 'Published on the page';
    if (!p.email && domain && hunterData) {
      const em = matchHunterEmail(p.name, hunterData.emails, hunterData.patternTemplate, domain);
      if (em && !isEstimatedEmail(em.status)) { p.email = em.email; p.emailStatus = em.status; }
    }
    if (!p.email && estimateEmails && domain) {
      let em = hunterData ? matchHunterEmail(p.name, hunterData.emails, hunterData.patternTemplate, domain) : null;
      if (!em) em = emailFor(p.name, domain);
      if (em) { p.email = em.email; p.emailStatus = em.status; }
    }
  }
  people.sort((a, b) => (a.pri || 9) - (b.pri || 9) || (b.score || 0) - (a.score || 0));
  return people.slice(0, 12);
}

// Common single-token countries seen as the whole HQ line ("Headquarters\nIndia")
const KNOWN_COUNTRIES = new Set(['india', 'usa', 'united states', 'united kingdom', 'uk',
  'canada', 'australia', 'germany', 'france', 'netherlands', 'spain', 'italy',
  'singapore', 'japan', 'china', 'south korea', 'brazil', 'mexico', 'uae',
  'united arab emirates', 'saudi arabia', 'israel', 'sweden', 'switzerland',
  'ireland', 'poland', 'new zealand', 'south africa', 'nigeria', 'kenya',
  'indonesia', 'malaysia', 'philippines', 'thailand', 'vietnam', 'pakistan',
  'bangladesh', 'sri lanka']);

// The same countries as LinkedIn's structured data writes them, in two letters.
const COUNTRY_CODES = {
  in: 'India', us: 'United States', gb: 'United Kingdom', ae: 'United Arab Emirates',
  sg: 'Singapore', ca: 'Canada', au: 'Australia', de: 'Germany', fr: 'France',
  nl: 'Netherlands', ch: 'Switzerland', ie: 'Ireland', br: 'Brazil', mx: 'Mexico',
  jp: 'Japan', cn: 'China'
};

function countryFromHq(hq) {
  if (!hq) return '';
  const parts = String(hq).split(',').map(s => s.trim()).filter(Boolean);
  if (!parts.length) return '';
  const last = parts[parts.length - 1];
  // Only a recognised country may leave this function. A truncated address tail
  // ("… Kalpataru Inspire, Off") is not a country, and guessing one would break
  // the no-invented-facts rule.
  const low = last.toLowerCase();
  return KNOWN_COUNTRIES.has(low) ? last : (COUNTRY_CODES[low] || '');
}

// Precision/recall helpers for company resolution (slugScore, overlapTokens,
// kebabName, looseResolveMatch) live in lib/parse.js — unit-tested there.

/**
 * Tier-1 resolver: load linkedin.com/company/<kebab-name>/about/ and verify.
 * The guessed URL is only ACCEPTED when the loaded page's real name shares at
 * least one token with the query — otherwise it is discarded (never fabricated).
 * On success this also captured the company facts in the same page load.
 */
async function guessCompanyByName(name) {
  const slug = kebabName(name);
  if (!slug) return null;
  const url = 'https://www.linkedin.com/company/' + slug + '/about/';
  const tabId = await ensureTab('li', url);
  await waitForTabLoad(tabId, 28000);
  await sleep(1400);
  let out = null;
  try {
    const frames = await chrome.scripting.executeScript({ target: { tabId }, func: extractLinkedInCompany });
    out = frames && frames[0] && frames[0].result;
  } catch (e) { out = null; }
  if (!out || !out.found || !out.name) return null;
  if (overlapTokens(out.name, name) === 0) return null; // a different company lives at that slug
  return { slug: slug, data: out };
}

// ------------------------------------------------------- main per-company ----

// Hunter.io lookup with a per-domain cache (quota-friendly: one request per
// domain across all runs). Returns {emails, patternTemplate} or null.
async function hunterLookup(domain, apiKey) {
  if (!domain || !apiKey) return null;
  const cacheKey = 'hunter:' + domain;
  try {
    const st = await chrome.storage.local.get([cacheKey]);
    if (st[cacheKey]) return st[cacheKey];
  } catch (e) { /* cache miss is fine */ }
  const data = await hunterDomainSearch(domain, apiKey);
  if (data) {
    try { await chrome.storage.local.set({ [cacheKey]: data }); } catch (e) { /* ignore */ }
  }
  return data;
}

const OFFICIAL_PATHS = [
  '/leadership', '/company/leadership', '/about-us/leadership', '/know-us/leadership',
  '/about-us/board-of-directors', '/board-of-directors', '/management', '/company/management',
  '/en-us/company/leadership', '/en/company/leadership', '/our-leadership', '/who-we-are',
  '/leadership-team', '/about/leadership', '/about/management', '/executive-team',
  '/about/executive-team', '/people', '/about/people', '/our-team', '/team',
  '/governance', '/leadership-and-governance',
  // About-section variants that public company sites use just as often.
  '/about-us/who-we-are', '/about/who-we-are', '/about/board', '/board',
  '/directors', '/board-of-directors/our-board', '/our-people', '/about/our-people'
];

function isOfficialCandidateUrl(url) {
  try {
    const path = new URL(String(url)).pathname.toLowerCase();
    return !/(?:^|\/)(?:careers|jobs|login|signin|support|blog|news|press|privacy|terms|contact)(?:\/|$)/.test(path);
  } catch (e) {
    return false;
  }
}

/**
 * Bounded crawl of the company's own leadership pages. LinkedIn company pages
 * are frequently walled by Cloudflare; the company site usually is not. Only
 * explicit name + current leadership role pairs from the verified domain are
 * returned, and no LinkedIn URL is ever created here.
 */
async function readOfficialLeadership(website, companyName) {
  const domain = domainFromWebsite(website);
  const stats = {
    used: true, pages: 0, candidates: 0, accepted: 0, blocked: 0, errors: 0, states: {},
    rejected: { no_explicit_current_leader: 0 }, visited: [], website: '',
    facts: { employees: '', industry: '', hq: '', country: '', linkedinUrl: '' }
  };
  const people = [];
  const mergePageFacts = (out) => {
    const pageFacts = companyFactsFromPage(out.page || { title: out.title || '', description: '', text: '' });
    for (const key of ['employees', 'industry', 'hq', 'country', 'linkedinUrl']) {
      if (!stats.facts[key] && pageFacts[key]) stats.facts[key] = pageFacts[key];
    }
  };
  if (!domain) return { people, stats };
  const proto = /^http:\/\//i.test(String(website)) ? 'http:' : 'https:';
  const base = proto + '//' + domain;
  let officialWebsite = website;
  const seen = new Set();
  const queue = [base + '/'];
  let pathsAdded = false;

  while (queue.length && stats.pages < 12 && people.length < 3) {
    if (!S.job.running || S.job.paused) throw new Error('paused');
    const url = queue.shift();
    const norm = String(url).replace(/#.*$/, '').replace(/\/+$/, '');
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    let out = null;
    try {
      const tabId = await ensureTab('official', url);
      await waitForTabLoad(tabId, 22000);
      await sleep(900);
      stats.pages++;
      const frames = await chrome.scripting.executeScript({ target: { tabId }, func: extractOfficialLeadership });
      out = frames && frames[0] && frames[0].result;
    } catch (e) {
      stats.errors = (stats.errors || 0) + 1;
      stats.states['official-error'] = (stats.states['official-error'] || 0) + 1;
      if (!queue.length && !pathsAdded && !people.length) {
        pathsAdded = true;
        for (const p of OFFICIAL_PATHS) queue.push(base + p);
      }
      continue;
    }
    if (!out) {
      stats.errors = (stats.errors || 0) + 1;
      stats.states['official-unreadable'] = (stats.states['official-unreadable'] || 0) + 1;
      if (!queue.length && !pathsAdded) {
        pathsAdded = true;
        for (const p of OFFICIAL_PATHS) queue.push(base + p);
      }
      continue;
    }
    if (out.blocked) {
      stats.blocked++;
      stats.states['official-blocked'] = (stats.states['official-blocked'] || 0) + 1;
    } else {
      const finalUrl = out.url || url;
      try {
        const originalHost = new URL(officialWebsite).hostname.replace(/^www\./, '');
        const finalHost = new URL(finalUrl).hostname.replace(/^www\./, '');
        // A verified company site may redirect to its canonical domain (e.g.
        // redington.group → redingtongroup.com). Follow that domain for the rest
        // of the crawl only when the page still names the company.
        if (finalHost && finalHost !== originalHost &&
            (domainMatchesCompany(finalHost, companyName) || companyMatch(out.title || '', companyName))) {
          officialWebsite = finalUrl;
          stats.website = finalUrl;
        }
      } catch (e) { /* keep the original website */ }
      mergePageFacts(out);
      const pageCandidates = Array.isArray(out.candidates) ? out.candidates : [];
      stats.candidates += pageCandidates.length;
      let pageAccepted = 0;
      for (const candidate of pageCandidates) {
        const validated = officialPageCandidate({
          ...candidate,
          url: out.url || url,
          pageTitle: out.title || ''
        }, officialWebsite, companyName);
        if (!validated) { stats.rejected.no_explicit_current_leader++; continue; }
        const same = people.find(p => p.name.toLowerCase() === validated.name.toLowerCase());
        if (same) {
          // The page names this leader a second time, now with a profile link.
          const published = linkedinUrlForExport(validated.profileUrl);
          if (published && !linkedinUrlForExport(same.url)) {
            same.url = published;
            same.linkedinSource = 'official-page';
          }
          continue;
        }
        people.push({
          ...validated,
          // The company page may link this person's real profile. Keep it, but
          // leave urlVerified false: we read a link, we did not load the profile.
          url: validated.profileUrl || '',
          handle: null,
          urlVerified: false,
          linkedinSource: validated.profileUrl ? 'official-page' : '',
          currentEmployer: 'official', source: 'official',
          verification: 'Official company source',
          confidence: 0.8
        });
        stats.accepted++;
        pageAccepted++;
      }
      if (stats.visited.length < 12) {
        stats.visited.push({
          url: out.url || url, title: String(out.title || '').slice(0, 120),
          candidates: pageCandidates.length, accepted: pageAccepted
        });
      }
      if (people.length < 3) {
        // Real navigation beats guessing: a site that links /about must be read
        // before the crawler spends its page budget on made-up paths.
        const discovered = [];
        for (const link of (out.links || []).slice(0, 6)) {
          if (!link || !link.url || !isOfficialCandidateUrl(link.url)) continue;
          const n = String(link.url).replace(/#.*$/, '').replace(/\/+$/, '');
          if (n && !seen.has(n)) discovered.push(link.url);
        }
        if (discovered.length) queue.unshift(...discovered.reverse());
      }
    }
    // Guessed paths are the fallback, not the opening move: they queue behind
    // any link the homepage actually published.
    if (!pathsAdded && stats.pages >= 1 && !people.length) {
      pathsAdded = true;
      const extraPaths = OFFICIAL_PATHS
        .map(p => base + p)
        .filter(u => !seen.has(u.replace(/#.*$/, '').replace(/\/+$/, '')));
      queue.push(...extraPaths);
    }
  }
  // If the leadership page did not state company size/headquarters, make a
  // bounded pass over the company's own about/company pages. This also runs
  // when no leadership page was readable, but not when the site refused us
  // entirely. Facts are merged only when missing and never overwrite
  // LinkedIn-verified values.
  if ((!stats.facts.employees || !stats.facts.hq) && stats.pages >= stats.blocked) {
    let factBase = base;
    try { factBase = new URL(officialWebsite).origin; } catch (e) { /* keep base */ }
    const factPaths = stats.facts.hq
      ? ['/about-us', '/investors', '/about', '/company', '/who-we-are', '/investor-relations']
      // A contact page states the registered/corporate address far more often
      // than a marketing "about" page does, so try it first when HQ is missing.
      : ['/contact-us', '/contact', '/about-us', '/about', '/investors'];
    let attempts = 0;
    for (const p of factPaths) {
      if (attempts >= 4 || stats.pages >= 16) break;
      if (stats.facts.employees && stats.facts.hq) break;
      if (!S.job.running || S.job.paused) throw new Error('paused');
      const url = factBase + p;
      const norm = String(url).replace(/#.*$/, '').replace(/\/+$/, '');
      if (seen.has(norm)) continue;
      seen.add(norm);
      attempts++;
      try {
        const tabId = await ensureTab('official', url);
        await waitForTabLoad(tabId, 18000);
        await sleep(700);
        stats.pages++;
        const frames = await chrome.scripting.executeScript({ target: { tabId }, func: extractOfficialLeadership });
        const out = frames && frames[0] && frames[0].result;
        if (out && !out.blocked) mergePageFacts(out);
      } catch (e) { /* best-effort facts */ }
    }
  }
  return { people, stats };
}

/** Probe deterministic company-name domains when search did not yield a website. */
async function probeWebsiteCandidates(companyName) {
  const candidates = websiteCandidates(companyName).slice(0, 5);
  for (const url of candidates) {
    if (!S.job.running || S.job.paused) throw new Error('paused');
    try {
      const tabId = await ensureTab('official', url);
      await waitForTabLoad(tabId, 18000);
      await sleep(700);
      const frames = await chrome.scripting.executeScript({ target: { tabId }, func: extractOfficialLeadership });
      const out = frames && frames[0] && frames[0].result;
      if (!out || out.blocked) continue;
      const finalUrl = out.url || url;
      let finalHost = '';
      try { finalHost = new URL(finalUrl).hostname; } catch (e) { finalHost = new URL(url).hostname; }
      if (!domainMatchesCompany(finalHost, companyName) && !companyMatch(out.title || '', companyName)) continue;
      return { url: finalUrl, host: finalHost.replace(/^www\./, '') };
    } catch (e) { /* try the next candidate */ }
  }
  return null;
}

async function researchCompany(item, idx) {
  // v1.1: on retry, update the existing results entry instead of adding a
  // duplicate row (v1.0 bug: "Retry failed" created a second entry).
  let comp = null;
  const existingIdx = S.job.results.findIndex(c =>
    (item.slug && c.slug === item.slug) || c.input === item.input);
  if (existingIdx !== -1) {
    comp = S.job.results[existingIdx];
    comp.status = 'working';
    comp.error = '';
    comp.people = [];
  } else {
    comp = {
      id: item.id,
      input: item.input,
      type: item.type,
      slug: item.slug || null,
      url: item.slug ? ('https://www.linkedin.com/company/' + item.slug + '/') : '',
      name: item.name || titleCaseSlug(item.slug) || '',
      industry: '', size: '', hq: '', website: '', websiteSource: '', country: '',
      factSource: 'none',
      aiDropped: 0,
      people: [], status: 'working', error: '', finishedAt: null,
      discovery: makeDiscovery(), outcome: '', reviewReason: '', reviewDetail: ''
    };
    S.job.results.push(comp);
  }
  comp.discovery = makeDiscovery();
  comp.ambiguous = null;
  comp.linkedinState = 'none';
  comp.outcome = '';
  comp.reviewReason = '';
  comp.reviewDetail = '';
  comp.websiteSource = comp.websiteSource || '';
  await persist();

  const companyName = () => comp.name || item.name || titleCaseSlug(item.slug) || '';
  const search = async (query) => {
    try {
      const out = await bingSearch(query);
      recordSearch(comp.discovery, out.meta);
      return out.results;
    } catch (e) {
      const code = String(e && e.code || 'bing-extractor-error');
      comp.discovery.sourceStates[code] = (comp.discovery.sourceStates[code] || 0) + 1;
      comp.error = String(e && e.message || e).slice(0, 200);
      comp.status = 'failed';
      buildReviewOutcome(comp);
      await persist();
      throw e;
    }
  };

  // ---- 1. resolve slug for plain names (3-tier, recall-first) ---------------
  let preScan = null;
  if (item.type === 'name') {
    if (SETTINGS.deepScan) {
      // Tier 1 — direct slug guess + on-page verification (also captures facts)
      preScan = await guessCompanyByName(comp.name);
      if (preScan) {
        comp.slug = preScan.slug;
        comp.url = 'https://www.linkedin.com/company/' + comp.slug + '/';
      }
    }
    if (!comp.slug) {
      // Tier 2 — Bing resolve with recall-friendly matching + scoring
      const candidates = [];
      const collect = (list) => {
        for (const r of list) {
          const slug = slugFromUrl(r.url);
          if (!slug) continue;
          if (slug.toLowerCase() === 'company' || slug.toLowerCase().startsWith('page')) continue;
          const loose = looseResolveMatch(r.title || '', r.snippet || '', slug, comp.name);
          if (loose <= 0) continue;
          candidates.push({ slug: slug, loose: loose, score: loose * 10 + slugScore(slug, comp.name) });
        }
      };
      const addResolve = async (query) => {
        const list = await search(query);
        collect(list);
        if (!comp.website) {
          const web = inferWebsiteFromSerp(list, comp.name);
          if (web) { comp.website = web.url; comp.websiteSource = 'search'; }
        }
        return list;
      };
      await addResolve('"' + stripQuotes(comp.name) + '" site:linkedin.com/company');
      if (!candidates.length) await addResolve(stripQuotes(comp.name) + ' site:linkedin.com/company');
      if (!candidates.length) await addResolve(comp.name + ' linkedin company page');
      if (candidates.length) {
        candidates.sort((a, b) => b.score - a.score); // stable — ties keep SERP order
        // Two different pages whose own title or snippet carries the typed
        // name are two plausible companies. Picking one silently could
        // research the wrong organisation, so the name is left unresolved and
        // the result asks for the company's LinkedIn URL.
        const strong = [];
        for (const c of candidates) {
          if (c.loose === 2 && !strong.some(s => s.slug.toLowerCase() === c.slug.toLowerCase())) strong.push(c);
        }
        if (strong.length >= 2) {
          comp.ambiguous = strong.slice(0, 3).map(c => c.slug);
        } else {
          comp.slug = candidates[0].slug;
          comp.url = 'https://www.linkedin.com/company/' + candidates[0].slug + '/';
        }
      }
      comp.discovery.ambiguous = comp.ambiguous || null;
    }
  }

  // ---- 2. deep scan the LinkedIn company page ------------------------------
  // The page reached must be the company asked for: its address after any
  // redirect, or its own name, has to agree with the request. Otherwise
  // nothing from that page is kept, and the result says so (linkedinState).
  let liData = null;
  const requestedSlug = comp.slug;
  const requestedName = comp.name;
  comp.linkedinState = requestedSlug ? (SETTINGS.deepScan ? 'not-found' : 'skipped') : 'none';
  if (SETTINGS.deepScan && requestedSlug) {
    liData = (preScan && preScan.slug === requestedSlug && preScan.data && preScan.data.found)
      ? preScan.data // facts were already captured while resolving
      : await readLinkedInCompany(requestedSlug);
    if (liData && !liData.authwall && liData.found) {
      const finalSlug = liData.url ? slugFromUrl(liData.url) : null;
      const samePage = !finalSlug || finalSlug.toLowerCase() === String(requestedSlug).toLowerCase();
      const sameName = !!(liData.name && liData.name.length > 1 && overlapTokens(liData.name, requestedName) > 0);
      if (samePage || sameName) {
        comp.linkedinState = 'ok';
        if (sameName) comp.name = liData.name;
        if (liData.industry) comp.industry = liData.industry;
        if (liData.size) comp.size = liData.size;
        if (liData.hq) comp.hq = liData.hq;
        if (liData.website) { comp.website = liData.website; comp.websiteSource = 'linkedin'; }
        comp.factSource = 'linkedin';
      } else {
        comp.linkedinState = 'mismatch';
      }
    } else if (liData && liData.authwall) {
      comp.linkedinState = 'authwall';
      comp.factSource = 'none'; // fall back to AI/SERP facts
    }
  }

  // ---- 3. scoped Bing queries for decision-makers --------------------------
  // A walled LinkedIn page may leave the website unknown. One bounded
  // company-name query is enough to find the company's own homepage, which is
  // a candidate for the source-aware fallback (still domain-validated later).
  if (!comp.website && SETTINGS.deepScan) {
    const webSerp = await search(stripQuotes(companyName()) + ' official website');
    const web = inferWebsiteFromSerp(webSerp, companyName());
    if (web) { comp.website = web.url; comp.websiteSource = 'search'; }
    if (!comp.website) {
      const probed = await probeWebsiteCandidates(companyName());
      if (probed) { comp.website = probed.url; comp.websiteSource = 'search'; }
    }
  }

  let serp = [];
  // A name that fits several LinkedIn pages is matched strictly — the typed
  // name is the only identity it has, so evidence must name it in full. A name
  // that resolved to nothing keeps the recall-friendly partial match.
  const allowPartial = (item.type === 'name' && !comp.slug && !comp.ambiguous);
  const queries = buildQueries({ type: item.type, name: companyName(), slug: item.slug });
  for (const q of queries) {
    const res = await search(q);
    serp = serp.concat(res);
    if (S.job.paused) throw new Error('paused');
  }

  // Measure usable candidates before deciding whether recovery is needed. Raw
  // result/profile counts are not enough: a page full of wrong-company or past
  // profiles used to suppress this fallback and yield an unexplained empty row.
  let profilePass = peopleFromSerp(serp, companyName(), allowPartial);
  applyCandidateStats(comp.discovery, profilePass.stats);
  if (profilePass.people.length < 2 && (SETTINGS.scanMode || 'standard') !== 'deep') {
    comp.discovery.fallbackUsed = true;
    const extra = await search('site:linkedin.com/in "' + stripQuotes(companyName()) +
      '" ("AI" OR "Machine Learning" OR "Digital" OR "Innovation" OR "Engineering")');
    serp = serp.concat(extra);
    profilePass = peopleFromSerp(serp, companyName(), allowPartial);
    applyCandidateStats(comp.discovery, profilePass.stats);
  }

  // LinkedIn profiles are not consistently indexed by Bing. If the company
  // page supplied a website, make a bounded pass over that company's own
  // durable leadership/governance pages. Only explicit current name + role statements
  // from the corporate domain are accepted, and no profile URL is invented.
  let officialPass = { people: [], stats: null };
  const websiteUsable = !!(comp.website &&
    (comp.websiteSource === 'linkedin' || comp.websiteSource === 'search'));
  if (profilePass.people.length < 2 && websiteUsable) {
    comp.discovery.officialFallbackUsed = true;
    comp.discovery.official.used = true;
    const scan = await readOfficialLeadership(comp.website, companyName());
    if (scan.stats.website) { comp.website = scan.stats.website; comp.websiteSource = 'search'; }
    const facts = scan.stats.facts || {};
    let officialFact = false;
    if (!comp.size && facts.employees) { comp.size = facts.employees; officialFact = true; }
    if (!comp.industry && facts.industry) { comp.industry = facts.industry; officialFact = true; }
    if (!comp.hq && facts.hq) { comp.hq = facts.hq; officialFact = true; }
    if (!comp.country && facts.country) { comp.country = facts.country; officialFact = true; }
    if (!comp.url && facts.linkedinUrl) { comp.url = facts.linkedinUrl; comp.linkedinSource = 'official-site'; }
    if (officialFact && comp.factSource === 'none') comp.factSource = 'official';
    comp.discovery.official.pages = scan.stats.pages;
    comp.discovery.official.candidates = scan.stats.candidates;
    comp.discovery.official.accepted = scan.stats.accepted;
    comp.discovery.official.blocked = scan.stats.blocked;
    comp.discovery.official.errors = scan.stats.errors || 0;
    comp.discovery.official.visited = scan.stats.visited || [];
    for (const [state, count] of Object.entries(scan.stats.states || {})) {
      comp.discovery.sourceStates[state] = (comp.discovery.sourceStates[state] || 0) + Number(count || 0);
    }
    comp.discovery.rejected.no_explicit_current_leader =
      Number(scan.stats.rejected && scan.stats.rejected.no_explicit_current_leader || 0);
    officialPass = {
      people: scan.people,
      stats: { acceptedCount: scan.stats.accepted, rejected: scan.stats.rejected }
    };
    // Keep one bounded Bing search as a second chance for sites whose own
    // pages are JS-only or blocked. It is never used when the direct crawl
    // already produced evidence.
    if (!officialPass.people.length) {
      const officialQueries = buildOfficialLeadershipQueries(comp.website);
      if (officialQueries.length) {
        const officialSerp = await search(officialQueries[0]);
        const bingPass = peopleFromOfficialSources(officialSerp, comp.website, companyName());
        if (bingPass.people.length) {
          officialPass = bingPass;
          comp.discovery.official.accepted = Number(bingPass.stats.acceptedCount || 0);
        }
      }
    }
  }
  const basePeople = mergeEvidencePeople(profilePass.people, officialPass.people);
  comp.discovery.acceptedCount = profilePass.stats.acceptedCount +
    Number(officialPass.stats && officialPass.stats.acceptedCount || 0);

  // ---- 4. AI enrichment ----------------------------------------------------
  let aiNote = '';
  const prov = SETTINGS.provider || 'none';
  const hasKey = prov === 'custom'
    ? !!(SETTINGS.keys && SETTINGS.keys.custom && SETTINGS.customBase)
    : !!(SETTINGS.keys && SETTINGS.keys[prov]);
  // Grounded research helps twice: when people are scarce AND when the
  // LinkedIn page was walled and company facts are still missing (RC7).
  const groundedCandidate = prov === 'gemini' && hasKey &&
    (basePeople.length < 2 || comp.factSource === 'none');
  if (SETTINGS.aiAssist !== false && prov !== 'none' && hasKey) {
    try {
      const out = await aiResearch({
        provider: prov, settings: SETTINGS,
        companyName: companyName(),
        companyUrl: comp.url,
        serp,
        grounded: groundedCandidate
      });
      // grounded citations are real URLs — add them to the corpus before merging
      const extraSerp = (out.cites || []).map(c => ({ title: c.title, url: c.url, snippet: 'AI grounding citation' }));
      serp = serp.concat(extraSerp);
      const merged = mergeAiPeople(basePeople, out.people, serp, companyName());
      comp.people = merged.people;
      comp.aiDropped = merged.dropped;
      // facts: never overwrite LinkedIn-verified facts; fill gaps only
      const c = out.company || {};
      if (!comp.industry && c.industry) comp.industry = cell(c.industry);
      if (!comp.size && c.size) comp.size = cell(c.size);
      if (!comp.hq && c.hq) comp.hq = cell(c.hq);
      if (!comp.website && c.website) { comp.website = cell(c.website); comp.websiteSource = 'ai'; }
      if (!comp.country && c.country) comp.country = cell(c.country);
      if (comp.factSource === 'none' && (comp.industry || comp.size || comp.hq)) comp.factSource = 'ai';
      aiNote = (out.note || 'ai') +
        (merged.dropped ? ' · ' + merged.dropped + ' AI name(s) dropped — no corpus evidence' : '');
    } catch (e) {
      aiNote = 'ai-failed: ' + String(e.message || e).slice(0, 120);
      comp.people = basePeople;
    }
  } else {
    comp.people = basePeople;
  }

  // ---- 5. finalize ---------------------------------------------------------
  if (!comp.website) comp.website = '';
  // RC5: recover company size from Bing snippets when LinkedIn was walled
  if (!comp.size) {
    for (const r of serp) {
      const s = extractSizeFromText((r.title || '') + ' ' + (r.snippet || ''));
      if (s) {
        comp.size = s;
        if (comp.factSource === 'none') comp.factSource = 'search';
        break;
      }
    }
  }
  const domain = domainFromWebsite(comp.website);
  if (!comp.country && comp.hq) comp.country = countryFromHq(comp.hq);
  // Last honest source: the company's own search snippets. The same country must
  // appear twice, so a passing "expands to the US" cannot relabel a company.
  if (!comp.country) {
    const fromSerp = countryFromSerp(serp, companyName());
    if (fromSerp) {
      comp.country = fromSerp;
      if (comp.factSource === 'none') comp.factSource = 'search';
    }
  }
  // Emails: an optional Hunter.io key gives addresses seen at the company's
  // domain. A pattern estimate is written only when the user asked for it.
  let hunterData = null;
  // An optional lookup that fails costs its own field and nothing else.
  try {
    if (domain && SETTINGS.keys && SETTINGS.keys.hunter) hunterData = await hunterLookup(domain, SETTINGS.keys.hunter);
  } catch (e) { hunterData = null; }
  comp.people = finalizePeople(comp.people, domain, SETTINGS.estimateEmails === true, hunterData);
  comp.discovery.resolve = await resolveCompanyProfiles(comp);
  comp.aiNote = aiNote;
  buildReviewOutcome(comp);
  comp.status = 'done';
  comp.finishedAt = Date.now();
  S.job.doneCount += 1;
  S.job.perCompanyMs = S.job.startedAt ?
    Math.round((Date.now() - S.job.startedAt) / Math.max(1, S.job.doneCount)) : 0;
  await persist();
}

// ------------------------------------------------- person profiles ----
// A pasted person-profile address is the one value the user supplied, so it is
// kept exactly (in canonical form) whatever LinkedIn does. The page is read only
// through the browser the user is signed into; a sign-in wall, a security check
// or a missing page leaves every other cell blank and says so. After two walls
// in a row the remaining profiles of the run are not opened: LinkedIn is not
// answering, and more requests would only risk a limit.

/** Profiles in a row that may hit a LinkedIn wall before the rest wait for one. */
const PROFILE_WALL_LIMIT = 2;

// A profile page paints in stages: its title exists before anything is rendered,
// the profile's card follows, and the sections under it (Experience, which names
// the employer when the headline does not) a moment later. Reading once after a
// fixed beat caught whichever stage was up. The reader now waits, within a hard
// bound, for the profile's own card to name the person, keeps reading a few
// rounds more while the employer is still missing and Experience has not yet
// shown its entries, and settles for what the title gave only if the card never
// paints. A sign-in wall, a security check, a missing page or another page it
// landed on is reported as soon as it is seen.
const PROFILE_READ_ROUNDS = 16;    // about 12 s in all, with the 800 ms beat
const PROFILE_READ_POLL_MS = 800;
const PROFILE_MISMATCH_ROUNDS = 4; // about 2.5 s elsewhere before it is final
const PROFILE_SETTLE_ROUNDS = 6;   // about 4.8 s more after the card paints

async function readProfilePage(url) {
  const tabId = await ensureTab('li', url);
  await waitForTabLoad(tabId, 28000);
  const probe = async (func) => {
    try {
      const frames = await chrome.scripting.executeScript({ target: { tabId }, func });
      return frames && frames[0] && frames[0].result;
    } catch (e) { return null; }
  };
  const run = S.runId;
  const filled = (read) => ['designation', 'company'].filter(k => read.row[k]).length;
  let away = 0;     // consecutive reads from a page that is not this profile's
  let best = null;  // the fullest read of this profile so far
  let painted = 0;  // rounds in which the profile's own card named the person
  for (let round = 0; round < PROFILE_READ_ROUNDS; round++) {
    // Stopped, or started again from elsewhere: this read is given up at once.
    if (!S.job.running || S.runId !== run) return { state: 'stopped' };
    if (round) await sleep(PROFILE_READ_POLL_MS);
    const state = await probe(readProfilePageState);
    if (!state) return { state: 'unreadable' };
    if (state.state !== 'ok') return { state: state.state };   // authwall | captcha | not-found
    // Only this profile's own page is read. A reused tab can still be on its
    // last page for a moment; an address that settles elsewhere is not this person.
    const here = linkedinUrlForExport(state.url || '');
    if (here !== url) {
      away += 1;
      if (away >= PROFILE_MISMATCH_ROUNDS) return { state: 'mismatch' };
      continue;
    }
    away = 0;
    const page = await probe(extractPageLeads);
    const row = page && Array.isArray(page.rows) &&
      page.rows.find(r => (r && (r.firstName || r.lastName)) ? r : null);
    if (!row) continue;
    // The card's own account outranks what the title gave, and a fuller read a thinner one.
    const read = { state: 'ok', row, header: page.header !== false, experience: !!page.experience };
    if (!best || (read.header && !best.header) ||
        (read.header === best.header && (read.experience && !best.experience || filled(read) > filled(best)))) best = read;
    if (!read.header) continue;   // only the title so far: the card may still paint
    painted += 1;
    // Everything the page has to give, or Experience on the page and read once
    // more: what is still missing then is not on the profile. Otherwise, a few
    // rounds more, in case Experience is slower to paint than the card.
    if (filled(read) === 2 || (read.experience && painted >= 2) || painted >= PROFILE_SETTLE_ROUNDS) return best;
  }
  return best || { state: 'unreadable' };
}

/** A value cut to its limit at a word boundary, never in the middle of a word. */
function clipWords(text, max) {
  const s = String(text || '');
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const space = cut.lastIndexOf(' ');
  return (space > max * 0.6 ? cut.slice(0, space) : cut).trim();
}

function profileWallMessage(state) {
  const what = state === 'captcha' ? 'asked for a security check' : 'asked you to sign in';
  return 'LinkedIn ' + what + ' before showing profiles, so the remaining profile rows keep their addresses and ' +
    'nothing else. Open any LinkedIn profile in this browser while signed in, finish any check, then Refresh all ' +
    'to read them.';
}

/**
 * Enrich one supplied profile address: one record, one row, the address as
 * given. The person's name, title and company come from the profile page; the
 * company's facts only from a LinkedIn page that fits the company name alone
 * (or a company page supplied on the same line), never from a guess.
 */
async function researchProfile(item) {
  // On retry the existing record is updated in place; a profile never gets a second row.
  let comp = S.job.results.find(c => c.type === 'profile' && c.url === item.url);
  if (!comp) {
    comp = {
      id: item.id, input: item.input, type: 'profile', slug: item.path || null, url: item.url,
      name: '', industry: '', size: '', hq: '', website: '', websiteSource: '', country: '',
      factSource: 'none', aiDropped: 0, people: [], status: 'working', error: '', finishedAt: null,
      discovery: makeDiscovery(), outcome: '', reviewReason: '', reviewDetail: '',
      profileState: '', companyAmbiguous: null, linkedinState: 'none'
    };
    S.job.results.push(comp);
  }
  comp.status = 'working';
  comp.error = '';
  comp.discovery = makeDiscovery();
  comp.companyAmbiguous = null;
  comp.linkedinState = 'none';
  comp.companyError = '';
  const person = {
    name: '', designation: '', url: item.url, handle: linkedinHandle(item.url),
    urlVerified: false, linkedinSource: 'supplied',
    currentEmployer: 'profile', source: 'linkedin-profile', sourceType: 'profile',
    confidence: 0, cat: 'Other', pri: 5, score: 0, profileState: '',
    email: '', emailStatus: '', headline: '', location: ''
  };
  comp.people = [person];
  await persist();

  // One bounded company lookup through the shared search tab; a Bing check
  // pauses the whole queue as it does for companies, and the pump then
  // re-queues this profile — the record above is updated in place, never doubled.
  const search = async (query) => {
    try {
      const out = await bingSearch(query);
      recordSearch(comp.discovery, out.meta);
      return out.results;
    } catch (e) {
      const code = String(e && e.code || 'bing-extractor-error');
      comp.discovery.sourceStates[code] = (comp.discovery.sourceStates[code] || 0) + 1;
      comp.error = String(e && e.message || e).slice(0, 200);
      await persist();
      throw e;
    }
  };

  // ---- 1. the profile page --------------------------------------------------
  let profileCompanyPage = '';   // the employer's LinkedIn page, as the profile itself links it
  if (S.profileStop) {
    person.profileState = 'blocked';
  } else {
    const read = await readProfilePage(item.url);
    if (read.state === 'stopped') {
      person.profileState = 'stopped';
    } else if (read.state === 'ok') {
      S.profileWalls = 0;
      const name = clipWords(cell([read.row.firstName, read.row.lastName].filter(Boolean).join(' ')), 120);
      if (name) {
        person.name = name;
        person.designation = clipWords(cell(read.row.designation), 220);
        // The profile's own headline in full, and where it says the person is:
        // kept with the record, written to no cell.
        person.headline = clipWords(cell(read.row.headline), 220);
        person.location = clipWords(cell(read.row.location), 120);
        person.confidence = 0.8;
        // An address the profile itself publishes for this person.
        if (cell(read.row.email)) {
          person.email = cell(read.row.email).toLowerCase();
          person.emailStatus = 'Published on the LinkedIn profile';
        }
        // The company the profile itself names for the current role.
        comp.name = clipWords(cell(read.row.company), 120);
        profileCompanyPage = cell(read.row.companyUrl);
        person.profileState = 'read';
      } else {
        person.profileState = 'unreadable';
      }
    } else if (read.state === 'authwall' || read.state === 'captcha') {
      // LinkedIn is not showing profiles to this browser session. Two in a row
      // and the rest wait for the sign-in instead of meeting the same wall.
      person.profileState = read.state;
      S.profileWalls = (S.profileWalls || 0) + 1;
      if (S.profileWalls >= PROFILE_WALL_LIMIT && !S.profileStop) {
        S.profileStop = true;
        S.job.attention = profileWallMessage(read.state);
        notify('ls-profile', 'LinkedIn profiles paused', S.job.attention);
      }
    } else {
      // unreadable | mismatch | not-found: this address's own outcome, which
      // says nothing about the next one, so it never holds the others back.
      person.profileState = read.state;
    }
  }
  comp.profileState = person.profileState;
  await persist();

  // ---- 2. the current company's facts, with evidence only --------------------
  let serp = [];
  // The page's facts are used only when the page reached is the one asked for,
  // and the user named it, the profile itself linked it, or it carries the
  // company's name.
  const readCompanyPage = async (slug, named) => {
    const liData = await readLinkedInCompany(slug);
    if (liData && !liData.authwall && liData.found) {
      const finalSlug = liData.url ? slugFromUrl(liData.url) : null;
      const samePage = !finalSlug || finalSlug.toLowerCase() === String(slug).toLowerCase();
      const sameName = !!(liData.name && liData.name.length > 1 && overlapTokens(liData.name, comp.name) > 0);
      if (samePage && (named || sameName)) {
        comp.linkedinState = 'ok';
        if (liData.name && liData.name.length > 1) comp.name = liData.name;
        if (liData.industry) comp.industry = liData.industry;
        if (liData.size) comp.size = liData.size;
        if (liData.hq) comp.hq = liData.hq;
        if (liData.website) { comp.website = liData.website; comp.websiteSource = 'linkedin'; }
        comp.factSource = 'linkedin';
      } else {
        comp.linkedinState = 'mismatch';
      }
    } else if (liData && liData.authwall) {
      comp.linkedinState = 'authwall';
    } else {
      comp.linkedinState = 'not-found';
    }
  };
  // One bounded search. The page is read only when exactly one strong
  // candidate fits the company name; several plausible pages leave the
  // facts blank and the result asks for the company page.
  const findCompanyPage = async () => {
    serp = await search('"' + stripQuotes(comp.name) + '" site:linkedin.com/company');
    const strong = [];
    for (const r of serp) {
      const s = slugFromUrl(r.url);
      if (!s || s.toLowerCase() === 'company' || s.toLowerCase().startsWith('page')) continue;
      if (looseResolveMatch(r.title || '', r.snippet || '', s, comp.name) === 2 &&
          !strong.some(c => c.toLowerCase() === s.toLowerCase())) strong.push(s);
    }
    if (strong.length >= 2) comp.companyAmbiguous = strong.slice(0, 3);
    if (!comp.website) {
      const web = inferWebsiteFromSerp(serp, comp.name);
      if (web) { comp.website = web.url; comp.websiteSource = 'search'; }
    }
    return strong.length === 1 ? strong[0] : null;
  };
  if (person.profileState === 'read' && comp.name) {
    try {
      const given = item.companyUrl ? slugFromUrl(item.companyUrl) : null;
      // The profile's own link to its current employer says which page that is.
      // Its facts are used only when the page's own name fits the company the
      // profile named, as a page found by search must: a link to some other
      // company — a headline and a Experience entry that disagree — is not evidence.
      const linked = !given && profileCompanyPage ? slugFromUrl(profileCompanyPage) : null;
      if (given) {
        await readCompanyPage(given, true);
      } else if (linked) {
        await readCompanyPage(linked, false);
        // That page would not open, or is not the company as the page names it: look for it once.
        if (comp.linkedinState !== 'ok') {
          const found = await findCompanyPage();
          if (found) await readCompanyPage(found, false);
        }
      } else {
        const found = await findCompanyPage();
        if (found) await readCompanyPage(found, false);
      }
    } catch (e) {
      // A check or a consent page on Bing pauses the whole queue, as it does for
      // companies. Anything else is this company's own failure: the profile
      // keeps everything it gave, and the company's cells stay blank and say why.
      if (e && (e.code === 'bing-captcha' || e.code === 'bing-consent')) throw e;
      comp.linkedinState = 'error';
      comp.companyError = String((e && e.message) || e).slice(0, 160);
      comp.error = '';   // the record itself is not in error
    }
  }

  // ---- 3. finish: the row is the address plus whatever was evidenced ----------
  if (!comp.size) {
    for (const r of serp) {
      const s = extractSizeFromText((r.title || '') + ' ' + (r.snippet || ''));
      if (s) { comp.size = s; if (comp.factSource === 'none') comp.factSource = 'search'; break; }
    }
  }
  // The country is the company's own, from its headquarters; where the profile
  // says the person is stays on the record and out of this cell.
  if (!comp.country && comp.hq) comp.country = countryFromHq(comp.hq);
  if (!comp.country && serp.length) {
    const fromSerp = countryFromSerp(serp, comp.name);
    if (fromSerp) { comp.country = fromSerp; if (comp.factSource === 'none') comp.factSource = 'search'; }
  }
  const domain = domainFromWebsite(comp.website);
  let hunterData = null;
  // An optional lookup that fails costs its own field and nothing else.
  try {
    if (domain && SETTINGS.keys && SETTINGS.keys.hunter) hunterData = await hunterLookup(domain, SETTINGS.keys.hunter);
  } catch (e) { hunterData = null; }
  comp.people = finalizePeople(comp.people, domain, SETTINGS.estimateEmails === true, hunterData);
  const state = person.profileState;
  comp.outcome = state === 'read' ? (comp.name ? 'profile_read' : 'profile_no_company') : 'profile_' + state;
  comp.reviewReason = PROFILE_OUTCOME_TEXT[comp.outcome] || 'The profile could not be read';
  // A profile that named an employer whose page could not be confirmed says
  // which of these kept the company's cells blank.
  if (comp.outcome === 'profile_read' && comp.linkedinState !== 'ok') {
    comp.reviewReason = 'Profile read; ' + (COMPANY_PAGE_TEXT[comp.linkedinState] || COMPANY_PAGE_TEXT.none);
  }
  comp.reviewDetail = comp.outcome === 'profile_read' || comp.outcome === 'profile_no_company'
    ? '' : 'The row keeps the LinkedIn address you supplied; every other cell is left blank rather than guessed.';
  comp.status = 'done';
  comp.finishedAt = Date.now();
  S.job.doneCount += 1;
  S.job.perCompanyMs = S.job.startedAt ?
    Math.round((Date.now() - S.job.startedAt) / Math.max(1, S.job.doneCount)) : 0;
  await persist();
}

// Why the company's cells of a profile are blank although the profile named an employer.
const COMPANY_PAGE_TEXT = {
  none: 'no single LinkedIn page fits the company it names, so size, country and industry are blank',
  authwall: 'LinkedIn asked you to sign in before showing the company page, so size, country and industry are blank',
  'not-found': 'the company page was not found, so size, country and industry are blank',
  mismatch: 'LinkedIn opened a different page for that company, so its facts were not used',
  error: 'the company page could not be read, so size, country and industry are blank'
};

const PROFILE_OUTCOME_TEXT = {
  profile_read: 'Profile read; company facts from its LinkedIn page',
  profile_no_company: 'Profile read; no company page could be confirmed for its company, so those cells are blank',
  profile_authwall: 'LinkedIn asked you to sign in before showing this profile',
  profile_captcha: 'LinkedIn asked for a security check before showing this profile',
  'profile_not-found': 'LinkedIn has no profile at this address',
  profile_mismatch: 'LinkedIn opened a different page at this address',
  profile_unreadable: 'The profile page opened but showed no profile details. Open the address yourself: if LinkedIn asks you to sign in, do that, then Refresh all',
  profile_stopped: 'Research was stopped before this profile was read. Refresh all reads it again',
  profile_blocked: 'LinkedIn had already asked for a sign-in or a check, so this profile was not opened'
};

// ------------------------------------------------------------- the pump ----

async function pump() {
  if (S.busy || !S.job.running || S.job.paused) return;
  const myRun = S.runId; // a newer Start invalidates this loop generation
  S.busy = true;
  try {
    while (S.job.running && !S.job.paused && S.runId === myRun &&
           S.job.cursor < S.job.queue.length) {
      const item = S.job.queue[S.job.cursor];
      if (!item) { S.job.cursor++; continue; }
      if (item.status === 'queued') {
        item.status = 'working';
        item.startedAt = Date.now();
        await persist();
        try {
          if (item.type === 'profile') await researchProfile(item);
          else await researchCompany(item, S.job.cursor);
          if (S.runId !== myRun) break; // superseded mid-research — leave state to the new run
          item.status = 'done';
        } catch (e) {
          if (S.runId !== myRun) break;
          item.status = 'failed';
          item.error = String(e.message || e).slice(0, 200);
          const comp = S.job.results.find(c =>
            (item.slug && c.slug === item.slug) || c.input === item.input);
          if (comp) {
            const alreadyRecorded = comp.status === 'failed' && comp.error === item.error;
            comp.status = 'failed';
            comp.error = item.error;
            if (!comp.discovery) comp.discovery = makeDiscovery();
            if (!alreadyRecorded) {
              const code = String(e && e.code || (S.job.paused ? 'paused' : 'research-error'));
              comp.discovery.sourceStates[code] = (comp.discovery.sourceStates[code] || 0) + 1;
            }
            buildReviewOutcome(comp);
          }
        }
        S.job.cursor++;
        await persist();
        setBadge();
        await sleep(jitter(600));
      } else {
        S.job.cursor++; // skip already-done/failed items on resume
      }
    }
    if (S.runId === myRun && S.job.running && !S.job.paused && S.job.cursor >= S.job.queue.length) {
      S.job.running = false;
      S.job.finishedAt = Date.now();
      const done = S.job.queue.filter(q => q.status === 'done').length;
      // Profile records are not companies; the completion line names what ran.
      const profiles = S.job.queue.filter(q => q.type === 'profile').length;
      notify('ls-done', 'LeadScout finished',
        done + ' of ' + S.job.queue.length + (profiles ? ' items' : ' companies') + ' researched. Open LeadScout to download the CSV.');
      stopHeartbeat();
      await closeWorkerTabs();
      await persist();
      setBadge();
    }
  } finally {
    S.busy = false;
    // a newer Start was requested while this loop was finishing — kick it now
    if (S.job.running && !S.job.paused && S.runId !== myRun) pump();
  }
}

function startHeartbeat() {
  stopHeartbeat();
  S.heartbeat = setInterval(() => {
    try { chrome.runtime.getPlatformInfo(() => {}); } catch (e) { /* ignore */ }
  }, 20000);
}
function stopHeartbeat() {
  if (S.heartbeat) { clearInterval(S.heartbeat); S.heartbeat = null; }
}

// v1.4: close the hidden worker tabs when the queue stops — frees memory
async function closeWorkerTabs() {
  for (const key of ['tabBing', 'tabLI', 'tabOfficial']) {
    const id = S[key];
    if (id) {
      try { await chrome.tabs.remove(id); } catch (e) { /* already closed */ }
      S[key] = null;
    }
  }
}

// ---------------------------------------------------------- message router ----

// ------------------------------------------------- workspace / capture ----

const CAPTURE_MENU_ID = 'leadscout-capture';
const RESOLVE_GAP_MS = 1900;
let lastResolveAt = 0;
let resolveChain = Promise.resolve();

/** Serialize resolver lookups and keep them at least ~1.9s apart. */
function paceResolve(task) {
  const run = resolveChain.then(async () => {
    const wait = Math.max(0, RESOLVE_GAP_MS - (Date.now() - lastResolveAt));
    if (wait) await sleep(wait);
    try { return await task(); } finally { lastResolveAt = Date.now(); }
  });
  resolveChain = run.catch(() => {});
  return run;
}

/** One Bing pass that never pauses the research queue. */
async function searchProfilesOnce(query) {
  const host = SETTINGS.searchHost || 'www.bing.com';
  const url = 'https://' + host + '/search?q=' + encodeURIComponent(query) + '&count=20';
  const tabId = await ensureTab('bing', url);
  await waitForTabLoad(tabId, 22000);
  // Bing paints its result list after load; reading immediately returns an
  // empty shell, which used to look like "no match" for a profile that exists.
  await sleep(900);
  let res = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const frames = await chrome.scripting.executeScript({ target: { tabId }, func: extractBingResults });
      res = frames && frames[0] && frames[0].result;
    } catch (e) { res = null; }
    if (res && (res.captcha || (res.results || []).length)) break;
    // A consent page usually clears once the main queue's cookie is present —
    // give it a longer beat instead of counting it as a hard strike at once.
    if (res && res.consent) await sleep(2800);
    else await sleep(1700);
  }
  if (!res) return { state: 'error', results: [] };
  if (res.captcha) return { state: 'captcha', results: [] };
  if (res.consent) return { state: 'consent', results: [] };
  const results = (res.results || []).map(r => ({ ...r, url: decodeBingUrl(r.url) }));
  return { state: results.length ? 'ok' : 'empty', results };
}

/**
 * One query put to the saved search key. Never throws: the caller always gets
 * an answer it can act on. A key that is not accepted, an allowance that is
 * used up or a service that cannot be read comes back as that state, and the
 * lookup then reads Bing's page as it did before a key existed.
 */
async function searchWithKey(provider, key, query) {
  let request;
  try { request = searchRequest(provider, key, query); } catch (e) {
    return { state: 'error', results: [], message: String((e && e.message) || e) };
  }
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 20000);
  try {
    const res = await fetch(request.url, { ...request.init, signal: ctl.signal });
    let json = null;
    try { json = await res.json(); } catch (e) { json = null; }
    return readSearchAnswer(provider, res.status, json);
  } catch (e) {
    const label = (SEARCH_PROVIDERS[provider] || {}).label || 'The search service';
    return { state: 'error', results: [], message: label + ' could not be reached. Check the connection.' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Tier 2: search for the exact person and accept only a /in/ or /pub/ result
 * whose own headline is that name at this company.  Anything weaker is
 * returned as "needs review" — a profile URL is never constructed.
 *
 * Each query goes to the saved search key first, when there is one: a search
 * API answers the same way from any network. Bing's own results page is read
 * only without a key, or when the key did not work. Whichever answered is
 * reported as `source`, so a cell can say where its address came from.
 * `aborted` is checked between the two queries so a pass that has been
 * superseded (research was started) stops touching the shared search tab.
 */
async function resolveLinkedInRecord(record, aborted) {
  const rec = normalizeRecord(record);
  if (rec.linkedinUrl) return { status: 'direct', url: rec.linkedinUrl, state: 'already' };
  const queries = linkedinSearchQueries(rec);
  if (!queries.length) return { status: 'review', url: '', state: 'no_name' };
  return paceResolve(async () => {
    // Two queries at most: the plain name query yields the profile, the
    // next one (the name without a middle initial, or the company) is a
    // narrower retry when the first is ambiguous.
    let last = { query: queries[0] };
    let mentioned = false;     // some result names this person
    let anyResults = false;    // a results page answered at all
    let unproven = false;      // a same-name profile that names no company
    let keyError = '';         // the saved search key did not work
    let source = 'bing';       // where the last answer came from
    const provider = activeSearchProvider(SETTINGS);
    for (const query of queries.slice(0, 2)) {
      if (aborted && aborted()) return { status: 'review', url: '', state: 'stopped' };
      let out = null;
      if (provider) {
        const answer = await searchWithKey(provider, SETTINGS.keys[provider], query);
        if (answer.state === 'ok') {
          out = { state: answer.results.length ? 'ok' : 'empty', results: answer.results, source: provider };
        } else {
          keyError = keyError || answer.message;
        }
      }
      if (!out) out = { ...(await searchProfilesOnce(query)), source: 'bing' };
      if (out.state !== 'ok' && out.state !== 'empty') {
        return { status: 'review', url: '', state: out.state, query, source: out.source, keyError };
      }
      const url = pickProfileResult(out.results, rec);
      if (url) return { status: 'auto', url, state: 'ok', query, source: out.source };
      source = out.source;
      anyResults = anyResults || out.results.length > 0;
      mentioned = mentioned || out.results.some(r => resultMentionsName(r, rec));
      unproven = unproven || !!unprovenProfile(out.results, rec);
      last = {
        query,
        resultCount: out.results.length,
        firstTitle: String((out.results[0] && out.results[0].title) || '').slice(0, 90)
      };
    }
    // Three different "nothing to use", kept apart because they mean
    // different things to the user: the person was searched for and no
    // profile of theirs came up; the page had nothing to do with the name;
    // or there were no results at all.
    return {
      status: 'review', url: '', query: last.query, source, keyError,
      state: mentioned ? 'no_match' : (anyResults ? 'unrelated' : 'empty'),
      resultCount: last.resultCount, firstTitle: last.firstTitle,
      unproven
    };
  });
}

/**
 * One paced lookup for one person. A found address is written to the record
 * exactly as the CSV will hold it, and never over an address already there.
 * The reason a person still has none is kept in `resolveState` for the grid,
 * and where a found address came from in `foundBy`.
 */
async function lookupPersonProfile(comp, person, aborted) {
  let res;
  try {
    res = await resolveLinkedInRecord({ name: person.name, company: comp.name || comp.input, linkedinUrl: person.url }, aborted);
  } catch (e) {
    res = { status: 'review', url: '', state: 'error' };
  }
  if (res.state === 'stopped') return res;
  // Which index answered, for the cell's tooltip when an address was not found.
  person.searchedBy = res.source || 'bing';
  if (res.status === 'auto' && res.url) {
    const found = linkedinUrlForExport(res.url);
    if (found && !linkedinUrlForExport(person.url)) {
      person.url = found;
      person.urlVerified = false;        // a search hit, not a loaded profile
      person.linkedinSource = 'search';
      person.foundBy = res.source || 'bing';
    }
    person.resolveState = 'auto';
    person.resolveDetail = '';
    return res;
  }
  person.resolveState = res.state || 'review';
  // Kept for the grid: "a same-name profile exists but names no company".
  person.resolveDetail = res.unproven ? 'unproven' : '';
  return res;
}

// Lookup outcomes that mean "Bing is not giving a usable answer right now".
// Two of these in a row stop the pass for everyone.
const NOT_ANSWERING = new Set(['captcha', 'consent', 'error', 'unrelated']);

/**
 * Look up each person in turn. Two refusals in a row — a human check, a
 * consent screen, an unreadable page, a page unrelated to the name — stop the
 * pass for everyone: Bing is not giving usable answers, and the cells stay
 * empty instead of being filled with guesses or labelled for good.
 * `mustStop` is checked before every lookup; `onOne` runs after.
 */
async function lookupPeople(comp, targets, out, mustStop, onOne) {
  let strikes = 0;
  out.reason = '';
  out.keyError = '';           // the saved search key did not work, and why
  for (const person of targets) {
    if (mustStop()) { out.state = 'stopped'; return out; }
    out.attempts += 1;
    const res = await lookupPersonProfile(comp, person, mustStop);
    if (onOne) await onOne();
    if (res.state === 'stopped') { out.attempts -= 1; out.state = 'stopped'; return out; }
    if (res.keyError) out.keyError = out.keyError || res.keyError;
    if (res.status === 'auto' && res.url) {
      out.resolved += 1;
      strikes = 0;
      continue;
    }
    if (NOT_ANSWERING.has(res.state)) {
      strikes += 1;
      if (strikes >= 2) { out.state = 'blocked'; out.reason = res.state; return out; }
    } else {
      strikes = 0;
    }
  }
  return out;
}

/** How many people one company may have looked up per pass. Bounded by design. */
function resolveCap() {
  return Math.max(0, Math.min(10, Number(SETTINGS.maxResolvePerCompany ?? 6) || 0));
}

/**
 * The notification text for a lookup that was stopped by Bing. Inside a run
 * the button only appears once the research is over, so the advice differs.
 */
function lookupStoppedNote(reason, inRun) {
  const when = inRun ? ' after the research has finished' : ' later';
  if (reason === 'error') {
    return 'Bing could not be read, so the LinkedIn lookup stopped. Check that Bing opens in a tab, ' +
      'then press Find missing LinkedIn URLs' + when + '.';
  }
  if (reason === 'unrelated') {
    return 'Bing answered with results unrelated to the names — which is how Bing answers while it limits ' +
      'automated searches — so the LinkedIn lookup stopped. Add a profile search key in Settings, or press ' +
      'Find missing LinkedIn URLs' + when + '.';
  }
  return 'Bing needs a human check, so the LinkedIn lookup stopped. Complete it in the Bing tab, ' +
    'then press Find missing LinkedIn URLs' + when + '.';
}

function bingCheckMessage(reason) {
  if (reason === 'error') {
    return 'Bing\u2019s results could not be read, so the LinkedIn lookup stopped. Check that Bing opens in a tab, then press Find missing LinkedIn URLs.';
  }
  if (reason === 'unrelated') {
    return 'Bing is answering with results that have nothing to do with the names being searched — which is how ' +
      'Bing answers while it limits automated searches from a network — so the LinkedIn lookup stopped. Nothing ' +
      'is filled from a page like that. Add a profile search key in Settings so the lookup does not depend on ' +
      'Bing, or try again later with Find missing LinkedIn URLs.';
  }
  return 'Bing needs a human check before LinkedIn profiles can be looked up. Complete it in the Bing tab, then press Find missing LinkedIn URLs.';
}

/**
 * Fill blank profile URLs inside a run, with the same strict, paced lookup the
 * workspace uses. Official leadership pages frequently name people without
 * linking them, so without this the CSV's LINKEDIN_URL column stays empty.
 * Bounded per company, and aborted for the rest of the run if Bing refuses.
 */
async function resolveCompanyProfiles(comp) {
  const out = { attempts: 0, resolved: 0, state: 'off' };
  if (SETTINGS.resolveProfiles === false) return out;
  const targets = resolveTargets(exportablePeople(comp), resolveCap());
  if (!targets.length) { out.state = 'none'; return out; }
  out.state = 'ok';
  await lookupPeople(comp, targets, out,
    () => S.resolveStop || !S.job.running || S.job.paused);
  // Stopped because Bing already refused earlier in this run, or because the
  // queue was paused — two different things for the grid and for Troubleshoot.
  if (out.state === 'stopped') out.state = S.resolveStop ? 'blocked' : 'paused';
  // Kept for Troubleshoot: the lookup read Bing's page because the key did not work.
  if (out.keyError) S.job.searchKeyError = out.keyError;
  if (out.state === 'blocked' && !S.resolveStop) {
    S.resolveStop = true;
    // Tell the user why URLs stopped appearing instead of failing silently.
    S.job.attention = bingCheckMessage(out.reason);
    notify('ls-resolve', 'Profile lookup stopped', lookupStoppedNote(out.reason, true));
    await persist();
  }
  return out;
}

/**
 * "Find missing LinkedIn URLs": the same strict, paced lookup for the people
 * already on screen who have no address. Research is not run again.
 *
 *  - bounded by the same per-company cap, so one press is predictable;
 *  - every person is searched once per result — a finished miss is final, so
 *    a second press continues with the people not tried yet;
 *  - stopped for everyone as soon as Bing refuses twice, and the user is told.
 */
async function findMissingProfiles() {
  if (S.job.paused) return { ok: false, error: 'Research is paused — resume it or stop it before looking up profiles.' };
  if (S.job.running) {
    return { ok: false, error: 'Research is still running — the lookup starts once it has finished.' };
  }
  if (S.job.finding) return { ok: false, error: 'A lookup is already running.' };
  const comps = (S.job.results || []).filter(c => c.status === 'done');
  const cap = resolveCap();
  const plan = [];
  for (const comp of comps) {
    const targets = resolveTargets(exportablePeople(comp), cap);
    if (targets.length) plan.push({ comp, targets });
  }
  const withoutAddress = () => comps.reduce((n, c) => n + exportablePeople(c).filter(p => !linkedinUrlForExport(p.url)).length, 0);
  const untried = () => comps.reduce((n, c) => n + resolveTargets(exportablePeople(c), cap).length, 0);
  const out = { ok: true, state: 'none', attempts: 0, resolved: 0, stillMissing: 0, leftToTry: 0, keyError: '' };
  if (!plan.length) { out.stillMissing = withoutAddress(); return out; }
  const myGen = ++S.findGen;
  const total = plan.reduce((n, p) => n + p.targets.length, 0);
  S.job.finding = { total, done: 0 };
  S.job.attention = null;
  // What this pass found out about the saved search key, if there is one.
  S.job.searchKeyError = null;
  out.state = 'ok';
  startHeartbeat();
  await persist();
  try {
    for (const { comp, targets } of plan) {
      const superseded = () => myGen !== S.findGen || S.job.running;
      if (!comp.discovery) comp.discovery = makeDiscovery();
      const seen = comp.discovery.resolve || {};
      const part = await lookupPeople(comp, targets, { attempts: 0, resolved: 0, state: 'ok' }, superseded, async () => {
        S.job.finding = { total, done: (S.job.finding && S.job.finding.done || 0) + 1 };
        await persist();
      });
      out.keyError = out.keyError || part.keyError;
      // Keep the per-company record the grid and Troubleshoot already read.
      comp.discovery.resolve = {
        attempts: Number(seen.attempts || 0) + part.attempts,
        resolved: Number(seen.resolved || 0) + part.resolved,
        state: part.state === 'stopped' ? (seen.state === 'off' ? 'none' : seen.state) : part.state,
        reason: part.state === 'blocked' ? part.reason : ''
      };
      out.attempts += part.attempts;
      out.resolved += part.resolved;
      if (part.state === 'blocked' || part.state === 'stopped') { out.state = part.state; out.reason = part.reason; break; }
    }
  } finally {
    if (myGen === S.findGen) {
      S.job.finding = null;
      S.job.searchKeyError = out.keyError || null;
      if (out.state === 'blocked') {
        S.job.attention = bingCheckMessage(out.reason);
        notify('ls-resolve', 'Profile lookup stopped', lookupStoppedNote(out.reason, false));
      } else if (out.keyError) {
        // The pass ran on Bing's page although a key is saved: say so, or the
        // key looks like it is working.
        S.job.attention = out.keyError + ' Bing was used instead.';
      }
      // Research may have been started meanwhile; then its own tabs and
      // heartbeat are in use and must be left alone.
      if (!S.job.running) {
        stopHeartbeat();
        await closeWorkerTabs();
      }
      await persist();
    }
  }
  out.stillMissing = withoutAddress();
  out.leftToTry = untried();
  return out;
}

function setupWorkspaceMenu() {
  if (!chrome.contextMenus) return;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CAPTURE_MENU_ID,
      title: 'Extract prospect to LeadScout',
      contexts: ['selection', 'page']
    }, () => { void chrome.runtime.lastError; });
  });
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg.type === 'ping') {
        // liveness probe from the popup — also confirms module state loaded
        sendResponse({ ok: true, version: chrome.runtime.getManifest().version });
      } else if (msg.type === 'workspace:extract') {
        let tab = null;
        if (msg.tabId) { try { tab = await chrome.tabs.get(msg.tabId); } catch (e) { tab = null; } }
        if (!tab) {
          const list = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          tab = (list && list[0]) || null;
        }
        if (!tab || tab.id == null) { sendResponse({ ok: false, error: 'No active tab to read.' }); return; }
        if (!/^https?:/i.test(tab.url || '')) { sendResponse({ ok: false, error: 'Open a normal website tab — browser and extension pages cannot be read.' }); return; }
        let frames = null;
        try {
          frames = await chrome.scripting.executeScript({
            target: { tabId: tab.id, allFrames: false },
            func: extractPageLeads,
            args: [{ selectionOnly: !!msg.selectionOnly }]
          });
        } catch (e) {
          sendResponse({ ok: false, error: 'This page blocks extension scripts. Try another tab.' });
          return;
        }
        const pageResult = frames && frames[0] && frames[0].result;
        if (!pageResult) { sendResponse({ ok: false, error: 'Nothing readable on this page.' }); return; }
        sendResponse({ ok: true, ...pageResult });
      } else if (msg.type === 'workspace:resolve') {
        const resolved = await resolveLinkedInRecord(msg.record || {});
        sendResponse({ ok: true, ...resolved });
      } else if (msg.type === 'findMissing') {
        // An explicit press: the bounded lookup runs on the results that are
        // already there, and nothing is researched again.
        await loadAll();
        sendResponse(await findMissingProfiles());
      } else if (msg.type === 'start') {
        await loadAll();
        // A lookup in flight gives up its search tab to the new run.
        S.findGen += 1;
        S.job.finding = null;
        const items = (msg.items || []).map((it, i) => ({
          id: 'c' + Date.now() + '_' + i,
          type: it.type, slug: it.slug || null, name: it.name || null,
          url: it.url || null, companyUrl: it.companyUrl || null,
          input: it.input, status: 'queued', error: ''
        }));
        // merge with any leftover queued items, keep existing results
        const leftovers = S.job.queue.filter(q => q.status === 'queued');
        S.job.queue = leftovers.concat(items);
        S.job.cursor = 0;
        S.runId++; // invalidate any in-flight run generation
        S.job.running = true;
        S.job.paused = false;
        S.resolveStop = false;
        S.profileStop = false;
        S.profileWalls = 0;
        S.job.attention = null;
        S.job.searchKeyError = null;
        S.job.startedAt = Date.now();
        S.job.finishedAt = null;
        S.job.doneCount = 0;
        S.job.perCompanyMs = 0;
        await persist();
        setBadge();
        startHeartbeat();
        pump();
        sendResponse({ ok: true, count: S.job.queue.length });
      } else if (msg.type === 'pause') {
        S.job.paused = true;
        await persist();
        sendResponse({ ok: true });
      } else if (msg.type === 'resume') {
        S.job.paused = false;
        S.job.attention = null;
        S.resolveStop = false;
        S.profileStop = false;
        S.profileWalls = 0;
        // companies that were mid-flight (or aborted) when paused go back to queued
        const cur = S.job.queue[S.job.cursor];
        if (cur && cur.status === 'working') cur.status = 'queued';
        for (const q of S.job.queue) {
          if (q.status === 'failed' && /paused/i.test(q.error || '')) {
            q.status = 'queued';
            q.error = '';
          }
        }
        // A paused company is marked failed and the pump has already advanced
        // its cursor. Rewind to the first queued item so Resume cannot skip
        // that company and finish with a permanently stale review row.
        const firstQueued = S.job.queue.findIndex(q => q.status === 'queued');
        if (firstQueued !== -1) S.job.cursor = firstQueued;
        await persist();
        startHeartbeat();
        pump();
        sendResponse({ ok: true });
      } else if (msg.type === 'stop') {
        S.job.running = false;
        S.job.paused = false;
        S.job.finishedAt = Date.now();
        S.findGen += 1;
        S.job.finding = null;
        stopHeartbeat();
        await closeWorkerTabs();
        await persist();
        setBadge();
        sendResponse({ ok: true });
      } else if (msg.type === 'clearResults') {
        S.findGen += 1;
        S.job.finding = null;
        S.job.queue = [];
        S.job.results = [];
        S.job.cursor = 0;
        S.job.running = false;
        S.job.paused = false;
        S.job.attention = null;
        await persist();
        setBadge();
        sendResponse({ ok: true });
      } else if (msg.type === 'getSettings') {
        await loadAll();
        sendResponse({ ok: true, settings: SETTINGS });
      } else if (msg.type === 'setSettings') {
        const incomingMeta = msg.settings.keyMeta !== undefined
          ? normalizeKeyMeta(msg.settings.keyMeta)
          : normalizeKeyMeta(SETTINGS.keyMeta);
        SETTINGS = {
          ...DEFAULT_SETTINGS, ...msg.settings,
          keys: { ...DEFAULT_SETTINGS.keys, ...(msg.settings.keys || {}) },
          keyMeta: incomingMeta
        };
        await saveSettings();
        sendResponse({ ok: true });
      } else if (msg.type === 'addCurrentPage') {
        const tabId = S.lastActiveTab;
        if (!tabId) {
          sendResponse({ ok: false, error: 'No active tab seen yet — visit a LinkedIn company page, then click again.' });
        } else {
          let tab = null;
          try { tab = await chrome.tabs.get(tabId); } catch (e) { tab = null; }
          const url = tab && tab.url ? tab.url : '';
          if (!tab || !/linkedin\.com\/company\//i.test(url)) {
            sendResponse({ ok: false, error: 'Open a LinkedIn company page first' });
          } else {
            let line = url;
            try {
              const frames = await chrome.scripting.executeScript({
                target: { tabId: tabId },
                func: extractLinkedInCompany
              });
              const r = frames && frames[0] && frames[0].result;
              if (r && r.name) line = r.name + ' - ' + url;
            } catch (e) {
              // fall back to URL-only line; the pipeline title-cases the slug
            }
            sendResponse({ ok: true, line: line });
          }
        }
      } else if (msg.type === 'testAI') {
        await loadAll();
        const out = await aiTestKey(msg.provider, SETTINGS);
        sendResponse({ ok: true, message: out });
      } else if (msg.type === 'testSearch') {
        // "Test profile search": one real query through the saved key.
        await loadAll();
        const provider = SEARCH_PROVIDERS[msg.provider] ? msg.provider : activeSearchProvider(SETTINGS);
        const key = provider ? (SETTINGS.keys || {})[provider] : '';
        if (!provider) sendResponse({ ok: false, error: 'Pick a profile search provider and save its key first.' });
        else if (!key) sendResponse({ ok: false, error: 'No ' + SEARCH_PROVIDERS[provider].label + ' key saved.' });
        else sendResponse(searchTestOutcome(provider, await searchWithKey(provider, key, SEARCH_TEST_QUERY)));
      }
    } catch (e) {
      sendResponse({ ok: false, error: String(e.message || e) });
    }
  })();
  return true; // async sendResponse
});

// ------------------------------------------------------------- lifecycle ----

// Track the last active tab so the popup's "Add current page" works without
// needing the tabs-query API (and without asking for extra permissions).
chrome.tabs.onActivated.addListener((info) => {
  try { S.lastActiveTab = info.tabId; } catch (e) { /* ignore */ }
});

// Chrome 116–119 require alarm periods of at least one minute. Keep the
// documented Chrome 116+ support truthful; active queues are also driven by
// the in-memory pump, so this only affects restart recovery cadence.
chrome.alarms.create('ls-pump', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'ls-pump' && S.job.running && !S.job.paused) pump();
});

chrome.runtime.onInstalled.addListener(async () => {
  await loadAll();
  await saveSettings();
  setupWorkspaceMenu();
  // Keep the toolbar click opening the popup; the workspace opens from inside
  // it, from the page context menu, or from its own panel button.
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    try { await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false }); } catch (e) { /* older browser */ }
  }
});

// Capture from the page: store the payload, then open the workspace panel.
if (chrome.contextMenus) {
  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (!info || info.menuItemId !== CAPTURE_MENU_ID || !tab || tab.id == null) return;
    try {
      const frames = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: extractPageLeads,
        args: [{ selectionOnly: !!info.selectionText }]
      });
      const captured = (frames && frames[0] && frames[0].result) || null;
      await chrome.storage.local.set({
        workspacePending: {
          at: Date.now(),
          pageUrl: tab.url || '',
          title: tab.title || '',
          selectionText: info.selectionText || '',
          ...(captured || {})
        }
      });
      if (chrome.sidePanel && chrome.sidePanel.open && tab.windowId != null) {
        await chrome.sidePanel.open({ windowId: tab.windowId });
      }
    } catch (e) { /* restricted page: the panel still works from its button */ }
  });
}

// Service-worker restart recovery: resume an interrupted job automatically.
(async () => {
  await loadAll();
  if (S.job.finding) {
    // The worker was restarted in the middle of a lookup. What it found is
    // saved; the rest waits for the button, so no search runs unasked.
    S.job.finding = null;
    await persist();
  }
  if (S.job.running) {
    // anything stuck in 'working' when the worker died goes back to queued
    for (const q of S.job.queue) if (q.status === 'working') q.status = 'queued';
    await persist();
    setBadge();
    startHeartbeat();
    pump();
  }
})();
