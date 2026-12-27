// LeadScout — DOM extractors injected into live pages (v1.1).
// These run inside bing.com / linkedin.com pages, so they must be FULLY
// self-contained: no module-scope references, no closures over imports.
// (v1.0 bug: an injected function referenced a module helper → ReferenceError
// inside the page → every failing extraction silently returned empty.)

export function extractBingResults() {
  const out = {
    results: [], captcha: false, consent: false, noResults: false,
    title: document.title || '', standardResultCount: 0, profileResultCount: 0
  };
  const t = String(document.title || '');
  if (/verify|unusual traffic|are you human|challenge/i.test(t)) out.captcha = true;
  const bodyTxt = String(document.body.innerText || '').slice(0, 20000);
  if (/unusual traffic|not a robot|verify you|confirm you are human/i.test(bodyTxt)) out.captcha = true;
  // First-run / region-consent interstitial: no result list at all
  if (!document.querySelector('#b_results') && !document.querySelector('form[action*="/search"]')) {
    out.consent = true;
  }
  if (/before you continue to bing|welcome to bing|accept.*cookies|consent/i.test(bodyTxt) &&
      !document.querySelector('#b_results')) {
    out.consent = true;
  }

  // This extractor is injected into a page and cannot call module helpers.
  // Bing uses redirect URLs in many cards, including profiles outside b_algo;
  // decode them before deciding whether an anchor is a LinkedIn profile.
  const decodeHref = (raw) => {
    const href = String(raw || '');
    if (!href) return '';
    try {
      const u = new URL(href, location.href);
      if (/bing\.com$/i.test(u.hostname) && /\/ck\/a$/i.test(u.pathname)) {
        const payload = u.searchParams.get('u') || '';
        if (/^a1[A-Za-z0-9_-]+$/.test(payload)) {
          let b64 = payload.slice(2).replace(/-/g, '+').replace(/_/g, '/');
          while (b64.length % 4) b64 += '=';
          const decoded = atob(b64);
          if (/^https?:\/\//i.test(decoded)) return decoded;
        }
      }
      return u.href;
    } catch (e) {
      return href;
    }
  };

  // The same profile-URL rule as lib/parse.js (linkedinUrlForExport): a person
  // is /in/<slug> or /pub/<slug>, never a directory, a group or a company page,
  // and a sub-page of a profile is that profile.
  const NOT_A_PERSON = /^(?:dir|directory|topic|groups?|pulse|company|school|jobs|search|today|mynetwork|feed|login)$/i;
  const profilePath = (u) => {
    if (!/(?:^|\.)linkedin\.com$/i.test(u.hostname)) return '';
    const m = u.pathname.match(/^\/(in|pub)\/([A-Za-z0-9][A-Za-z0-9._-]*)(\/[^#?]*)?$/i);
    if (!m || m[2].length < 2 || NOT_A_PERSON.test(m[2])) return '';
    // /pub/ in its single-path form only, as in linkedinUrlForExport.
    if (/^pub$/i.test(m[1]) && m[3] && m[3].replace(/\/+/g, '')) return '';
    return '/' + m[1].toLowerCase() + '/' + m[2].toLowerCase() + '/';
  };
  const isLinkedInProfileHref = (href) => {
    try {
      return !!profilePath(new URL(href, location.href));
    } catch (e) {
      return false;
    }
  };

  const seen = {};
  const push = (title, url, snippet) => {
    const decoded = decodeHref(url);
    if (!decoded) return;
    // One profile has one identity. Strip tracking query/hash and keep only
    // the profile path, so the same person cannot be counted twice.
    let normalizedUrl = decoded;
    try {
      const path = profilePath(new URL(decoded));
      if (path) normalizedUrl = 'https://www.linkedin.com' + path;
    } catch (e) { /* not a profile: keep the address as it was read */ }
    if (seen[normalizedUrl]) return;
    seen[normalizedUrl] = {
      title: String(title || '').trim(), url: normalizedUrl, snippet: String(snippet || '').trim()
    };
    out.results.push(seen[normalizedUrl]);
  };

  // Strategy 1 — standard Bing organic blocks (b_algo), multiple selectors
  const lis = document.querySelectorAll('#b_results li.b_algo');
  for (const li of lis) {
    const a = li.querySelector('h2 a') || li.querySelector('a[href]');
    if (!a || !a.href) continue;
    let snip = '';
    const snipEl = li.querySelector('.b_caption p') || li.querySelector('.b_caption') ||
      li.querySelector('.b_algoSlug') || li.querySelector('p');
    if (snipEl) snip = String(snipEl.innerText || '').trim();
    push(a.innerText, a.href, snip);
  }
  out.standardResultCount = out.results.length;

  // Strategy 2 — sweep ALL anchors, not only sparse SERPs. A Bing page can
  // contain many generic cards while keeping useful profile links in alternate
  // modules. Filtering the raw href misses Bing's /ck/a redirect form, so
  // decode first and then test the destination.
  const anchors = document.querySelectorAll('a[href]');
  for (const a of anchors) {
    const href = decodeHref(a.href);
    if (!isLinkedInProfileHref(href)) continue;
    const card = a.closest('li.b_algo, li, .b_algo, .b_ans, .b_entityTP') || a.parentElement;
    let title = String(a.innerText || '').trim();
    let snip = card ? String(card.innerText || '').slice(0, 700) : '';
    try {
      const heading = card && (card.querySelector('h2 a') || card.querySelector('h2'));
      if (heading && heading.innerText) title = String(heading.innerText).trim() || title;
    } catch (e) { /* card variation — anchor text is still useful */ }
    push(title, href, snip);
  }

  out.profileResultCount = out.results.filter(r => isLinkedInProfileHref(r.url)).length;

  if (!out.results.length && !out.captcha) {
    const html = String(document.body.innerHTML || '');
    out.noResults = /There are no results for/i.test(html) || /b_no/.test(html);
  }
  return out;
}

export function extractLinkedInCompany() {
  const out = { found: false, authwall: false, blocked: false, name: '', industry: '', size: '', hq: '', website: '', url: '' };
  // Where the page ended up after any redirect: the worker checks it against
  // the address it asked for before trusting a single fact from the page.
  try { out.url = String(location.href || ''); } catch (e) { out.url = ''; }
  const title = String(document.title || '');
  const txt = String(document.body.innerText || '');

  // Cloudflare / bot challenges are NOT a company page. Without this guard the
  // page title ("Just a moment...") became the company name and the run looked
  // like a successful empty result.
  const challenge = /just a moment|security verification|verify you are not a bot|checking your browser|access denied|403 forbidden|captcha/i;
  if (challenge.test(title) || challenge.test(txt.slice(0, 1200))) {
    out.authwall = true;
    out.blocked = true;
    return out;
  }
  // A guest/auth wall can still carry JSON-LD, so the later authwall check is
  // not enough. Never let "Join LinkedIn" become the company name.
  if (/^(?:join linkedin|sign in|log in|linkedin login)\b/i.test(title.trim()) ||
      /join linkedin to see who you know|sign in to see/i.test(txt.slice(0, 800))) {
    out.authwall = true;
    return out;
  }

  // ---- 1. Company name: h1 → og:title → JSON-LD Organization → page title ----
  let name = '';
  try {
    const h1 = document.querySelector('main h1') || document.querySelector('h1');
    if (h1 && h1.innerText) {
      const firstLine = String(h1.innerText).split('\n')[0].trim();
      if (firstLine && !/^sign|^log ?in/i.test(firstLine)) name = firstLine;
    }
  } catch (e) { /* ignore */ }
  let ldName = '';
  try {
    const scripts = document.querySelectorAll('script[type="application/ld+json"]');
    for (const s of scripts) {
      let j = null;
      try { j = JSON.parse(String(s.textContent || '')); } catch (e2) { j = null; }
      if (!j) continue;
      const nodes = Array.isArray(j) ? j : (j['@graph'] ? j['@graph'] : [j]);
      for (const n of nodes) {
        if (!n || typeof n !== 'object') continue;
        const types = Array.isArray(n['@type']) ? n['@type'] : [n['@type']];
        if (types && types.indexOf('Organization') !== -1 && n.name) ldName = String(n.name);
      }
    }
  } catch (e) { /* ignore */ }
  if (!name && ldName) name = ldName;
  if (!name) {
    const og = document.querySelector('meta[property="og:title"]');
    if (og && og.content) name = String(og.content).split('|')[0].trim();
  }
  if (!name) name = String(title.split('|')[0] || '').replace(/[:\s]*Jobs.*$/i, '').trim();

  // ---- 2. Labeled fields from rendered text (About panel / guest <dl>) ----
  const grab = (label) => {
    const lines = txt.split('\n');
    const lab = label.toLowerCase();
    for (let i = 0; i < lines.length; i++) {
      const line = String(lines[i] || '').trim();
      if (line.toLowerCase().indexOf(lab) === 0) {
        let v = line.slice(label.length).replace(/^[\s:]+/, '').trim();
        if (!v && i + 1 < lines.length) v = String(lines[i + 1] || '').trim();
        if (v) return v.slice(0, 180);
      }
    }
    return '';
  };
  out.industry = grab('Industry');
  out.size = grab('Company size');
  out.hq = grab('Headquarters');
  out.website = grab('Website');

  // ---- 3. Fallbacks: og:description + page text + website anchors ----
  let ogDesc = '';
  try {
    const m = document.querySelector('meta[property="og:description"]');
    if (m && m.content) ogDesc = String(m.content);
  } catch (e) { /* ignore */ }
  const hay = ogDesc + ' ' + txt.slice(0, 12000);

  if (!out.size) {
    // "5,001-10,000 employees" / "201 to 500 employees"
    const m = hay.match(/(\d[\d,]{0,9})\s*(?:[-\u2013\u2014]|to)\s*(\d[\d,]{0,9})\s*employees/i);
    if (m) out.size = m[1] + '-' + m[2] + ' employees';
  }
  if (!out.size) {
    const m2 = hay.match(/\b(\d[\d,]{0,9})\s*employees\b/i);
    if (m2) out.size = m2[1] + ' employees';
  }
  if (!out.website) {
    const w = (ogDesc + ' ' + txt.slice(0, 8000)).match(/website\s*[:\|\u2022]\s*((?:https?:\/\/|www\.)[^\s,;]{3,120})/i);
    if (w) out.website = w[1];
  }
  if (!out.website) {
    // The About-panel website link renders as a bare domain ("acme.com")
    const anchors = document.querySelectorAll('a[href^="http"]');
    for (const a of anchors) {
      const href = String(a.href || '');
      if (/linkedin\.com|microsoft\.com|licdn\.com/i.test(href)) continue;
      const text = String(a.innerText || '').trim().replace(/\/$/, '');
      if (/^[a-z0-9-]+(\.[a-z0-9-]+)+\.?$/i.test(text)) {
        out.website = href.split('?')[0];
        break;
      }
    }
  }
  if (!out.hq) {
    // og:description on company pages often ends with "City, Region, Country"
    const m = hay.match(/\b\d{1,3}[\d,]*\s+followers?[^.\n]{0,200}?[.|]\s*([A-Z][A-Za-z .,'-]+,\s*[A-Z][A-Za-z .,'-]+(?:,\s*[A-Z][A-Za-z .,'-]+)?)/);
    if (m) out.hq = m[1].trim();
  }

  out.authwall =
    (/authwall|log ?in|sign ?in|join linkedin/i.test(title) && !ldName && !out.industry && !out.size) ||
    (/^sign (in|up)/i.test(txt.slice(0, 160)) && !out.industry && !out.size && !out.hq && !ldName);
  out.found = !!name && !out.authwall;
  out.name = name;
  return out;
}

/**
 * What LinkedIn showed for a profile address, read before anything else on the
 * page is. Injected into the page. A sign-in wall or a security check is never
 * a profile, and nothing is read from one.
 */
export function readProfilePageState() {
  const out = { state: 'ok', url: '' };
  try { out.url = String(location.href || ''); } catch (e) { out.url = ''; }
  // Where LinkedIn itself sends a visitor it will not show the page to. A
  // profile address redirected to its sign-in wall lands on /authwall, so the
  // address bar recognises the wall whatever words the page shows.
  if (/linkedin\.com\/checkpoint\//i.test(out.url)) { out.state = 'captcha'; return out; }
  if (/linkedin\.com\/(?:authwall|uas\/login|login|signup)(?:[/?#]|$)/i.test(out.url)) { out.state = 'authwall'; return out; }
  const title = String(document.title || '');
  const txt = String((document.body && document.body.innerText) || '');
  const head = txt.slice(0, 1500);
  const challenge = /just a moment|security verification|verify you are not a bot|checking your browser|captcha|unusual activity|prove you are human/i;
  if (challenge.test(title) || challenge.test(head)) { out.state = 'captcha'; return out; }
  // The sign-in and sign-up pages' own titles: "Sign Up | LinkedIn" (the wall a
  // profile address is sent to), "LinkedIn Login, Sign in | LinkedIn". A profile's
  // title carries its headline, so only a title that opens with these words is a
  // wall; a sign-in prompt beside a public profile is not one.
  if (/^(?:linkedin\s+)?(?:log ?in|login|sign[ -]?in|sign[ -]?up|join linkedin|join now)\b/i.test(title.trim()) ||
      /join linkedin to see who you know|authwall/i.test(head)) {
    out.state = 'authwall';
    return out;
  }
  if (/page not found|profile not found|not available|url you requested is invalid|couldn't find/i.test(title) ||
      /page not found|profile not found|this profile is not available|url you requested is invalid/i.test(head)) {
    out.state = 'not-found';
    return out;
  }
  return out;
}

/**
 * Extract current leaders from a company-owned leadership/management page.
 * Self-contained (injected into the page). Returns candidates plus same-domain
 * leadership links so the caller can crawl a bounded number of pages.
 */
export function extractOfficialLeadership() {
  const out = { candidates: [], links: [], blocked: false, title: document.title || '', url: location.href, page: null };
  const title = String(document.title || '');
  const body = String(document.body && document.body.innerText || '');
  out.page = { title, description: '', text: body.slice(0, 20000), structured: null, linkedinUrl: '', canonical: '' };
  try {
    const meta = document.querySelector('meta[name="description"]') || document.querySelector('meta[property="og:description"]');
    if (meta && meta.content) out.page.description = String(meta.content);
    const canonical = document.querySelector('link[rel="canonical"]');
    if (canonical && canonical.href) out.page.canonical = String(canonical.href);
    for (const a of document.querySelectorAll('a[href*="linkedin.com/company/"]')) {
      const m = String(a.href || '').match(/linkedin\.com\/company\/([^/?#]+)/i);
      if (m) { out.page.linkedinUrl = 'https://www.linkedin.com/company/' + m[1].toLowerCase() + '/'; break; }
    }
  } catch (e) { /* optional metadata */ }
  if (/just a moment|security verification|verify you are not a bot|checking your browser|access denied|403 forbidden|captcha/i.test(title + ' ' + body.slice(0, 1500))) {
    out.blocked = true;
    return out;
  }

  const clean = (s) => String(s || '').replace(/\s+/g, ' ').trim();
  const roleRe = /\b(?:chief\s+(?:[a-z&]+\s+){0,3}officer|ceo|cto|cio|cdo|cpo|coo|cfo|ciso|caio|cmo|chair(?:man|person|woman)?|managing director|president|co-?founder|founder|vice president|svp|evp|vp|head of [a-z &]{2,40}|director(?: of [a-z &]{2,40})?)\b/i;
  const pastRe = /\b(?:former|ex-|previously)\b|\bwas\s+(?:the\s+)?(?:ceo|cto|cio|coo|cfo|cpo|chief|founder|president|director|head|vp|vice president)\b/i;
  const stop = new Set(['leadership', 'management', 'executive', 'team', 'company', 'board', 'group',
    'chief', 'officer', 'director', 'president', 'founder', 'vice', 'head', 'about', 'contact',
    'careers', 'news', 'meet', 'our', 'the', 'and', 'of', 'inc', 'llc', 'ltd', 'limited',
    'corp', 'corporation', 'plc', 'gmbh', 'pvt', 'holdings']);
  const particles = new Set(['van', 'von', 'der', 'de', 'da', 'di', 'du', 'la', 'le', 'bin', 'al', 'el', 'del', 'della', 'st']);

  const nameRoleWords = /\b(engineer|engineering|founder|co-?founder|ceo|cto|coo|cfo|cpo|cio|ciso|chief|president|director|head of|manager|partner|advisor|adviser|chair(?:man|person|woman)?)\b/i;
  const nameLike = (s) => {
    const t = clean(s);
    if (t.length < 3 || t.length > 80) return false;
    const words = t.split(' ').filter(Boolean);
    if (words.length < 2 || words.length > 5) return false;
    for (const w of words) {
      if (stop.has(w.replace(/[^A-Za-z]/g, '').toLowerCase())) return false;
      if (particles.has(w.toLowerCase())) continue;
      if (nameRoleWords.test(t)) return false;
      if (!/^[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ.'’-]*$/.test(w)) return false;
    }
    return true;
  };

  const roleOf = (s) => {
    const t = clean(s).split(/\n/)[0];
    if (!t || t.length > 140 || pastRe.test(t) || !roleRe.test(t)) return '';
    return t.replace(/[.;].*$/, '').replace(/^(?:the\s+)/i, '').slice(0, 120).trim();
  };

  // The company's own page often links each leader to their LinkedIn profile.
  // Return it only when the card holds exactly one such link, so a shared
  // footer link cannot be attached to every person on the page. The address is
  // returned as published (path kept); the caller validates it.
  const profileUrlIn = (scope) => {
    if (!scope || !scope.querySelectorAll) return '';
    let anchors;
    try { anchors = scope.querySelectorAll('a[href*="linkedin.com/in/"], a[href*="linkedin.com/pub/"]'); }
    catch (err) { return ''; }
    if (!anchors || anchors.length !== 1) return '';
    try {
      const u = new URL(anchors[0].href, location.href);
      if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) return '';
      if (!/^\/(?:in|pub)\/[^/?#]+/i.test(u.pathname)) return '';
      // A /pub/dir/ listing or a group names nobody in particular.
      if (/^\/(?:in|pub)\/(?:dir|topic|groups?|pulse)(?:\/|$)/i.test(u.pathname)) return '';
      return 'https://www.linkedin.com' + u.pathname.replace(/\/+$/, '') + '/';
    } catch (err) { return ''; }
  };
  const profileFromSameAs = (value) => {
    const list = Array.isArray(value) ? value : [value];
    for (const raw of list) {
      // Keep the address as published — /pub/ stays /pub/ — and only from
      // LinkedIn itself. A listing is not a profile.
      let item = String(raw || '').trim();
      if (/^\/\//.test(item)) item = 'https:' + item;
      else if (/^(?:[a-z]{2,3}\.)?linkedin\.com\//i.test(item)) item = 'https://' + item;
      try {
        const u = new URL(item);
        if (!/(^|\.)linkedin\.com$/i.test(u.hostname)) continue;
        const m = u.pathname.match(/^\/(in|pub)\/([^/?#]+)/i);
        if (!m || /^(?:dir|topic|groups?|pulse)$/i.test(m[2])) continue;
        return 'https://www.linkedin.com/' + m[1].toLowerCase() + '/' + m[2] + '/';
      } catch (err) { continue; }
    }
    return '';
  };

  // A role that names another organisation is a role somewhere else: investors
  // ("Co-Founder of Chubbies and Loop") and advisors ("Director of Whānau
  // Advisory") must never be exported as this company's decision-makers.
  const OTHER_ORG = /\b(?:advisory|advisors?|capital|ventures?|partners?|consulting|technologies|labs?|inc|ltd|llc|llp|gmbh|plc)\b/i;
  const roleElsewhere = (role) => {
    const m = String(role || '').match(/\bof\s+(.+)$/i);
    if (!m) return false;
    const tail = m[1];
    if (OTHER_ORG.test(tail)) return true;
    return /^(?:co-?founder|founder|ceo|cto|coo|cfo|president|chair)/i.test(role) && /^[A-Z]/.test(tail);
  };

  const seen = new Map();
  const push = (name, role, evidence, section, profileUrl) => {
    const n = clean(name).replace(/^(?:dr|mr|mrs|ms|prof)\.?\s+/i, '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    const r = roleOf(role);
    if (!nameLike(n) || !r) return;
    if (nameRoleWords.test(n) || roleElsewhere(r)) return;
    const key = n.toLowerCase();
    const earlier = seen.get(key);
    if (earlier) {
      // The same leader again, this time from a card that carries their link.
      if (!earlier.profileUrl && profileUrl) earlier.profileUrl = profileUrl;
      return;
    }
    const candidate = {
      name: n, role: r, evidence: clean(evidence).slice(0, 400),
      section: clean(section).slice(0, 120),
      profileUrl: profileUrl || ''
    };
    seen.set(key, candidate);
    out.candidates.push(candidate);
  };

  // 1. JSON-LD Person objects + Organization facts
  const org = {};
  for (const s of document.querySelectorAll('script[type="application/ld+json"]')) {
    let j = null;
    try { j = JSON.parse(String(s.textContent || '')); } catch (e) { continue; }
    if (!j) continue;
    const nodes = Array.isArray(j) ? j : (j['@graph'] ? j['@graph'] : [j]);
    for (const n of nodes) {
      if (!n || typeof n !== 'object') continue;
      const types = Array.isArray(n['@type']) ? n['@type'] : [n['@type']];
      if (types.includes('Organization')) {
        for (const key of ['name', 'industry', 'numberOfEmployees', 'address', 'sameAs']) {
          if (n[key] != null && org[key] == null) org[key] = n[key];
        }
      }
      if (!n.name || !types.includes('Person')) continue;
      push(n.name, n.jobTitle || '', title + ' ' + (n.description || ''), 'JSON-LD', profileFromSameAs(n.sameAs));
    }
  }
  out.page.structured = org;

  // 2. Heading pairs: h3 name → h4 role (Twilio, HubSpot), with section tracking
  const heads = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5'));
  let section = '';
  for (let i = 0; i < heads.length; i++) {
    const h = heads[i];
    const tag = String(h.tagName || '').toUpperCase();
    const text = clean(h.innerText);
    if (!text) continue;
    if (tag === 'H1' || tag === 'H2') {
      if (text.length <= 80) section = text;
      continue;
    }
    if (!nameLike(text)) continue;
    let role = '';
    const next = heads[i + 1];
    if (next && /^H[1-5]$/.test(String(next.tagName || '').toUpperCase()) && roleRe.test(clean(next.innerText))) {
      role = clean(next.innerText);
    }
    if (!role) {
      const sib = h.nextElementSibling;
      const st = sib ? clean(sib.innerText) : '';
      if (st && st.length <= 140 && roleRe.test(st)) role = st;
    }
    if (!role) {
      const parent = h.parentElement;
      const pt = parent ? clean(parent.innerText) : '';
      if (pt && pt.length <= 220 && roleRe.test(pt)) role = pt;
    }
    if (role) push(text, role, (h.parentElement ? clean(h.parentElement.innerText) : text), section, profileUrlIn(h.parentElement));
  }

  // 3. Card containers (management / leadership / executive / team / board / people)
  const cards = document.querySelectorAll('[class*="management" i],[class*="leadership" i],[class*="executive" i],[class*="team" i],[class*="board" i],[class*="people" i]');
  for (const card of Array.from(cards).slice(0, 120)) {
    const txt = clean(card.innerText);
    if (!txt || txt.length > 1500) continue;
    let cardSection = section;
    for (const h of card.querySelectorAll('h2,h3,h4,h5,strong,b')) {
      const nt = clean(h.innerText);
      if (/leadership|management|executive|board|team|people/i.test(nt) && nt.length <= 80) cardSection = nt;
      if (!nameLike(nt)) continue;
      let role = '';
      const sib = h.nextElementSibling;
      if (sib) {
        const st = clean(sib.innerText);
        if (st.length <= 140 && roleRe.test(st)) role = st;
      }
      if (!role) {
        const parent = h.parentElement;
        const pt = parent ? clean(parent.innerText) : '';
        if (pt && pt.length <= 220 && roleRe.test(pt)) role = pt;
      }
      if (role) push(nt, role, txt, cardSection, profileUrlIn(card));
    }
    // Line pairs: a name line followed by a role line.
    const lines = String(card.innerText || '').split(/\n+/).map(clean).filter(Boolean);
    for (let i = 0; i < lines.length - 1; i++) {
      if (nameLike(lines[i]) && roleRe.test(lines[i + 1]) &&
          !pastRe.test(lines[i + 1]) && lines[i + 1].length <= 140) {
        push(lines[i], lines[i + 1], txt, cardSection, profileUrlIn(card));
      }
    }
  }

  // 3b. Team grids built from plain elements (no <h*>, no "team" class on the
  // card). Two Boxes, Webflow and Framer sites look like this: a name element
  // whose next sibling is the role, inside a container that does say "team".
  {
    const scoped = [];
    for (const el of Array.from(document.querySelectorAll('p,span,div,strong,b,a'))) {
      if (el.children.length > 2) continue;
      const name = clean(el.innerText);
      if (!nameLike(name) || roleRe.test(name)) continue;
      const sib = el.nextElementSibling;
      if (!sib) continue;
      const role = roleOf(clean(sib.innerText));
      if (!role) continue;
      const scope = el.closest('[class*="team" i],[class*="people" i],[class*="member" i],[class*="staff" i],[class*="bio" i],[class*="leader" i],[id*="team" i],[id*="people" i]');
      if (!scope) continue;
      scoped.push({ name, role, scope, card: el.closest('li,article,figure,div') || el.parentElement });
    }
    // A page that yields several such pairs is a team list even when no wrapper
    // is class-tagged; one pair alone is too weak to trust.
    if (scoped.length < 2) {
      for (const el of Array.from(document.querySelectorAll('p,span,div,strong,b,a'))) {
        if (el.children.length > 2) continue;
        const name = clean(el.innerText);
        if (!nameLike(name) || roleRe.test(name)) continue;
        const sib = el.nextElementSibling;
        const role = sib ? roleOf(clean(sib.innerText)) : '';
        if (!role) continue;
        scoped.push({ name, role, scope: el.parentElement, card: el.parentElement });
      }
      const teamHeading = Array.from(document.querySelectorAll('h1,h2,h3'))
        .some(h => /team|people|leadership|about|who we are|company/i.test(clean(h.innerText)));
      if (scoped.length < 3 || !teamHeading) scoped.length = 0;
    }
    // A team grid and an investor wall look identical in markup. The section
    // heading tells them apart: investors/advisors/clients are not employees,
    // and exporting them as decision-makers would be wrong.
    // Framer/Webflow sites label sections with styled divs, not headings. Any
    // short element that appears before the name and reads like a section label
    // is a marker; the nearest one decides team vs investors.
    const markers = Array.from(document.querySelectorAll('div,span,p,h1,h2,h3,h4,strong,b'))
      .filter(n => n.children.length <= 1)
      .map(n => ({ n, t: clean(n.innerText) }))
      .filter(x => x.t && x.t.length <= 40 && /team|investor|advisor|leadership|people|about|management|board|founder/i.test(x.t));
    const sectionOf = (node) => {
      let best = '';
      for (const m of markers) {
        if (m.n.compareDocumentPosition(node) & 4) best = m.t;
      }
      return best;
    };
    const NOT_TEAM = /investor|advisor|advisory|partner|client|testimonial|customer|portfolio|board of advisors/i;
    const elsewhere = /(?:co-?founder|founder|ceo|cto|coo|cfo|president|chair(?:man|person)?)\s+of\s+[A-Z]/;
    for (const hit of scoped) {
      const sec = sectionOf(hit.scope) || section;
      if (NOT_TEAM.test(sec)) continue;
      // "Co-Founder of Chubbies and Loop" is a role somewhere else.
      if (elsewhere.test(hit.role)) continue;
      const cardText = hit.scope ? clean(hit.scope.innerText).slice(0, 500) : hit.role;
      push(hit.name, hit.role, cardText, sec || 'Team', profileUrlIn(hit.scope));
    }
  }

  // 4. Same-domain links the caller may crawl (bounded by the caller).
  const host = location.hostname.replace(/^www\./, '');
  const seenLinks = new Set();
  for (const a of document.querySelectorAll('a[href]')) {
    let u;
    try { u = new URL(a.href, location.href); } catch (e) { continue; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') continue;
    if (u.hostname.replace(/^www\./, '') !== host) continue;
    const text = clean(a.innerText || a.getAttribute('aria-label') || '');
    const path = u.pathname.toLowerCase();
    const hay = path + ' ' + text.toLowerCase();
    if (/(careers|jobs|login|signin|support|blog|news|press|privacy|terms)/.test(hay)) continue;
    let score = 0;
    if (/(leadership|leaders|executive|management|board|governance|our-people|people|team)/.test(hay)) score = 2;
    else if (/(contact|reach-us|get-in-touch)/.test(hay)) score = 2; // registered address lives here
    else if (/(about|company)/.test(hay)) score = 1;
    if (!score) continue;
    const key = u.origin + u.pathname.replace(/\/+$/, '');
    if (seenLinks.has(key)) continue;
    seenLinks.add(key);
    out.links.push({ url: u.href, text: text.slice(0, 100), score });
  }
  out.links.sort((a, b) => b.score - a.score);
  out.links = out.links.slice(0, 12);
  return out;
}
