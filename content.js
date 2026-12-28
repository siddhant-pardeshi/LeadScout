// LeadScout — on-page extractor.
//
// This function is serialized by chrome.scripting.executeScript({ func }), so it
// must not reference imports or outer scope.  Everything it needs is nested.
// It only reads what is already rendered on the page the user is looking at.

export function extractPageLeads(options = {}) {
  const opts = options || {};
  const LIMIT = 150;

  const clean = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const textOf = (el) => (el ? clean(el.innerText || el.textContent || '') : '');
  const linesOf = (el) => String((el && (el.innerText || el.textContent)) || '')
    .split(/\n+/).map(clean).filter(Boolean);
  const abs = (href) => {
    try { return new URL(href, location.href).href; } catch (e) { return ''; }
  };

  const COUNTRIES = [
    'United States', 'United Kingdom', 'United Arab Emirates', 'Saudi Arabia',
    'South Africa', 'New Zealand', 'South Korea', 'Sri Lanka', 'Netherlands',
    'Switzerland', 'Singapore', 'Australia', 'Bangladesh', 'Indonesia',
    'Malaysia', 'Philippines', 'Thailand', 'Vietnam', 'Pakistan', 'Germany',
    'France', 'Canada', 'Brazil', 'Mexico', 'India', 'Ireland', 'Israel',
    'Poland', 'Sweden', 'Spain', 'Italy', 'Japan', 'China', 'Nigeria',
    'Kenya', 'UAE', 'USA', 'UK'
  ];
  const countryIn = (text) => {
    const hay = ' ' + clean(text) + ' ';
    let best = '';
    for (const c of COUNTRIES) {
      if (new RegExp('\\b' + c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(hay) && c.length > best.length) best = c;
    }
    return best;
  };

  const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
  const emailIn = (text) => {
    const m = String(text || '').match(EMAIL_RE);
    return m ? m[0].toLowerCase() : '';
  };

  const LINKEDIN_RE = /^https?:\/\/(?:[a-z]{2,3}\.)?linkedin\.com\/(?:in|pub)\/[^/?#]+/i;
  const profileFrom = (href) => {
    const full = abs(href);
    const m = full.match(LINKEDIN_RE);
    if (!m) return '';
    try {
      const u = new URL(m[0]);
      return 'https://www.linkedin.com' + u.pathname.replace(/\/+$/, '') + '/';
    } catch (e) { return ''; }
  };

  const NAME_STOP = /^(home|about|contact|login|sign in|join now|search|people|jobs|notifications|me|my network|view profile|connect|message)$/i;
  const SECTION_HEAD = /^(our|the|meet|about|leadership|management|team|people|contact|careers?|board|advisors?)\b/i;
  const looksLikeName = (value) => {
    const v = clean(value);
    if (!v || v.length < 3 || v.length > 60) return false;
    if (NAME_STOP.test(v) || SECTION_HEAD.test(v)) return false;
    if (/[@|•·]/.test(v)) return false;
    if (/\s(?:at|@)\s/i.test(v)) return false;
    if (/\d/.test(v)) return false;
    const words = v.split(/\s+/);
    if (words.length < 2 || words.length > 5) return false;
    return words.every(w => /^[A-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ'’.-]*$/.test(w));
  };

  const splitName = (name) => {
    const parts = clean(name).replace(/^(?:(?:dr|mr|mrs|ms|mx|prof)\.?\s+)+/i, '').split(/\s+/).filter(Boolean);
    if (parts.length < 2) return { firstName: parts[0] || '', lastName: '' };
    return { firstName: parts[0], lastName: parts.slice(1).join(' ') };
  };

  const ROLE_HINT = /\b(ceo|cto|cio|coo|cfo|ciso|cpo|chief|founder|co-?founder|president|owner|partner|director|head|vp|vice president|manager|lead|leader|advisor|principal|engineer|architect|scientist|analyst|consultant|officer|specialist)\b/i;
  const roleIn = (text) => {
    const lines = String(text || '').split(/\n+/).map(clean).filter(Boolean);
    return lines.find(l => ROLE_HINT.test(l) && l.length <= 160) || '';
  };
  const companyIn = (text) => {
    const m = clean(text).match(/\s+(?:at|@)\s+([^|•·\n]{2,80})/i);
    return m ? clean(m[1]) : '';
  };

  const websiteHost = () => {
    const h = location.hostname.replace(/^www\./i, '');
    return /linkedin\.com$/i.test(h) ? '' : h;
  };

  // ---------------------------------------------------------------- JSON-LD --
  const structured = [];
  for (const node of document.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const parsed = JSON.parse(node.textContent || 'null');
      const walk = (value) => {
        if (!value) return;
        if (Array.isArray(value)) { value.forEach(walk); return; }
        if (typeof value !== 'object') return;
        if (Array.isArray(value['@graph'])) value['@graph'].forEach(walk);
        structured.push(value);
      };
      walk(parsed);
    } catch (e) { /* malformed JSON-LD is ignored, never guessed */ }
  }
  const typed = (t) => structured.filter(n => {
    const type = n['@type'];
    return Array.isArray(type) ? type.includes(t) : type === t;
  });
  const orgNode = typed('Organization')[0] || typed('Corporation')[0] || typed('LocalBusiness')[0] || null;
  const orgName = orgNode ? clean(orgNode.name || '') : '';
  const orgCountry = orgNode && orgNode.address && typeof orgNode.address === 'object'
    ? clean(orgNode.address.addressCountry || '') : '';
  const countryName = (code) => ({
    IN: 'India', US: 'United States', GB: 'United Kingdom', AE: 'United Arab Emirates',
    SG: 'Singapore', DE: 'Germany', FR: 'France', JP: 'Japan', CN: 'China',
    CA: 'Canada', AU: 'Australia', BR: 'Brazil', MX: 'Mexico', NL: 'Netherlands',
    CH: 'Switzerland', IL: 'Israel', IE: 'Ireland', PL: 'Poland'
  }[String(code || '').toUpperCase()] || clean(code));

  if (opts.selectionOnly) {
    const sel = String(window.getSelection ? window.getSelection().toString() : '');
    return { context: 'selection', pageUrl: location.href, title: clean(document.title), rows: [], selection: String(sel || '').replace(/\r/g, '').trim() };
  }

  const rows = [];
  const seen = new Set();
  const add = (row) => {
    const key = (row.linkedinUrl || '') + '|' + clean(row.firstName + ' ' + row.lastName).toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    if (rows.length < LIMIT) rows.push(row);
  };

  const pageH1 = textOf(document.querySelector('h1'));
  /**
   * The nearest element that actually looks like one person's card.  Climbing
   * a fixed number of ancestors used to swallow the page <h1> and turn
   * "Our team" into a prospect.
   */
  const cardFor = (el) => el.closest('li, article, figure, [class*="card"], [class*="member"], [class*="person"], [class*="profile"], [class*="team"], [class*="bio"]')
    || (el.parentElement && el.parentElement.parentElement) || el;

  const nameFor = (card, anchor) => {
    const candidates = [];
    const aria = clean(anchor && (anchor.getAttribute('aria-label') || anchor.getAttribute('title') || ''));
    if (aria) candidates.push(aria);
    for (const h of card.querySelectorAll('h1, h2, h3, h4, h5, strong, b')) candidates.push(textOf(h));
    candidates.push(...linesOf(card).slice(0, 6));
    return candidates.find(v => looksLikeName(v) && v !== pageH1) || '';
  };

  const isLinkedIn = /(^|\.)linkedin\.com$/i.test(location.hostname);
  const path = location.pathname;

  // ------------------------------------------------------- A. LI profile ----
  if (isLinkedIn && /^\/in\//i.test(path)) {
    // The profile's own address: its root, whatever sub-page of it is open. The
    // slug is only ever compared with another address — never read as a name.
    const profileUrl = ('https://www.linkedin.com' + (path.match(/^\/in\/[^/?#]+/i) || [''])[0]).toLowerCase() + '/';
    // Whether a structured-data field is the address of this very profile. Only
    // a whole address counts: a missing or bare value resolved against the
    // page would always land on this profile and so prove nothing.
    const isThisProfile = (value) => {
      if (typeof value !== 'string' || !value) return false;
      let u;
      try { u = new URL(value); } catch (e) { return false; }
      return (profileFrom(u.href) || '').toLowerCase() === profileUrl;
    };
    // A name as a profile presents it: one word or several, in any language's
    // letters, with accents, hyphens and apostrophes. A headline ("Chief
    // Technology Officer at Acme"), a link, a button or a page title is not.
    const GENERIC_TITLE = /^(?:linkedin|sign ?up|sign ?in|log ?in|login|join linkedin|join now|access denied|not found|error|unauthorized|security verification|just a moment|feed|home|mynetwork|my network|jobs|notifications|messaging|search|people also viewed|privacy|terms|cookie|community guidelines|help center|directory|something went wrong)\b/i;
    const pronounRe = /\s*\((?:she|he|they|any|his|her|their|hers|him)[^()]{0,12}\)\s*$/i;
    const asName = (value) => {
      const s = clean(value).replace(pronounRe, '');
      if (!s || s.length < 2 || s.length > 80) return '';
      if (GENERIC_TITLE.test(s) || NAME_STOP.test(s) || SECTION_HEAD.test(s)) return '';
      if (/https?:\/\/|linkedin|[,;:!?()>|•·]|\s(?:at|@)\s|\d/i.test(s)) return '';
      const words = s.split(/\s+/);
      if (words.length > 8) return '';
      return words.every(w => /^[\p{L}\p{M}][\p{L}\p{M}'’.-]*$/u.test(w)) ? s : '';
    };
    const meta = (sel) => {
      const e = document.querySelector(sel);
      return e ? String(e.content || e.getAttribute('content') || e.href || e.getAttribute('href') || '') : '';
    };
    // Whether the page declares another profile as its own (by its canonical
    // address). Its title and its structured data are read only when it does not:
    // a title for somebody else never names this one.
    const elsewhere = [meta('meta[property="og:url"]'), meta('link[rel="canonical"]')].some(v => {
      if (!v) return false;
      try {
        const u = new URL(v, location.href);
        return /(^|\.)linkedin\.com$/i.test(u.hostname) && /^\/(?:in|pub)\//i.test(u.pathname) && !isThisProfile(u.href);
      } catch (e) { return false; }
    });
    // "Name - Headline | LinkedIn": the profile's own title, as its Open Graph
    // tag and its public page carry it. A signed-in tab's own title holds the
    // name alone, so the name is taken from whichever source gives one and the
    // headline from whichever carries it.
    const titleParts = (raw) => {
      const t = clean(raw).replace(/^\(\d+\)\s*/, '').replace(/\s*\|\s*linkedin\b.*$/i, '');
      const m = t.match(/^(.*?)\s+-\s+(.+)$/);
      return m ? { name: clean(m[1]), rest: clean(m[2]) } : { name: t, rest: '' };
    };
    const titled = (elsewhere ? [] : [meta('meta[property="og:title"]'), document.title || ''])
      .filter(Boolean).map(titleParts);

    // The person, from the rendered heading first: it is what the visitor sees.
    // The page's title is read only while that heading has not been painted.
    const h1 = document.querySelector('main h1') || document.querySelector('h1');
    // This profile's own Person block, when the page carries one.
    const mine = elsewhere ? null : typed('Person').find(n => [n.url, n['@id'], n.mainEntityOfPage]
      .concat(Array.isArray(n.sameAs) ? n.sameAs : (n.sameAs ? [n.sameAs] : []))
      .some(u => isThisProfile(typeof u === 'object' && u ? u['@id'] : u)));
    let name = asName(linesOf(h1)[0] || '');
    const fromHeader = !!name;
    if (!name && !elsewhere) {
      name = titled.map(p => asName(p.name)).find(Boolean) || '';
      if (!name && mine) name = asName(mine.name);
    }
    // The headline the page's own title carries ("Name - Headline", as the Open
    // Graph title writes it) is read whether or not the heading has painted: the
    // card does not always show the headline itself, and a signed-in tab's own
    // title holds the name alone. Only a title that names this same person is
    // used — one for somebody else never does. A Person block for this profile
    // is the same kind of source.
    let metaHeadline = '';
    if (!elsewhere) {
      const own = titled.find(p => p.rest && asName(p.name) &&
        (!name || asName(p.name).toLowerCase() === name.toLowerCase()));
      if (own) metaHeadline = clean(own.rest);
      else if (mine && typeof mine.jobTitle === 'string') metaHeadline = clean(mine.jobTitle);
    }
    // Nobody named means the page has nothing to offer yet: the caller waits,
    // or reports the page unreadable. A row without a person is never written.
    if (!name) return { context: 'profile', pageUrl: location.href, title: clean(document.title), rows: [], header: false };

    const startsWithName = (t) => {
      const low = t.toLowerCase();
      return [name.toLowerCase() + ' ', name.toLowerCase() + '·', name.toLowerCase() + '|', name.toLowerCase() + '•']
        .some(start => low.startsWith(start));
    };
    // A place, as a profile states where someone is: "Bengaluru, Karnataka,
    // India", "Austin, Texas Metropolitan Area". Every part of it is a place
    // name — a headline that names a country among others ("Sales Director,
    // Singapore & India") is not.
    const placeLike = (t) => {
      if (!/,/.test(t) || /\s(?:at|@)\s|[|•·]/.test(t)) return false;
      if (!t.split(',').every(p => /^[\p{L}\p{M} .'-]+$/u.test(p.trim()))) return false;
      return !!countryIn(t) || /\b(?:area|region|valley|coast)\b/i.test(t);
    };
    // The card's own words around the headline: its buttons, its location and
    // connection count, and the panel beside it that names the company and school.
    const CARD_TEXT = /^(?:contact info|current company|education|school|full-?time|part-?time|followers?|connections?|message|connect|pending|follow(?:ing)?|more|report|block|save|remove|share|print|send|invite|recommend|endorse|add profile section|open to|featured|analytics|tools|resources|translate|see translation|\d+(?:st|nd|rd|th))\b/i;
    const headlineOk = (t) =>
      !!t && t.length >= 3 && t.length <= 220 && /\p{L}/u.test(t) && t !== name && !startsWithName(t) &&
      !CARD_TEXT.test(t) && !placeLike(t) && !pronounRe.test(clean(t).trim()) &&
      !/\b\d+\+?\s*(?:connections|followers)\b|\bContact info\b|\bMetropolitan Area\b/i.test(t);
    // The profile's own card, at the top of the page. Nothing below it is read
    // for the headline: the rail beside it holds other people and their roles.
    // The card is the heading's section when that section is the card; some
    // layouts put no section around the heading, or one that wraps the page's
    // whole column, so the card is found by what it holds — the largest block
    // around the heading that carries none of the page's sections, whatever
    // tag it is made of.
    const holdsSections = (n) => [...n.querySelectorAll('h2, h3')]
      .some(h => /^(?:experience|about|education|licenses|volunteer|skills)\b/i.test(textOf(h)));
    const cardOf = (head) => {
      const inCard = (n) => n && n !== document.body && textOf(n).length <= 1600 && !holdsSections(n);
      const own = head.closest('section');
      if (inCard(own)) return own;
      let card = null;
      for (let n = head.parentElement; n && n !== document.body; n = n.parentElement) {
        if (!inCard(n)) break;
        card = n;
      }
      return card || head.parentElement;
    };
    const card = h1 ? cardOf(h1) : null;
    const cardLines = card ? linesOf(card).slice(0, 12) : [];
    let headline = '';
    if (card) {
      // LinkedIn marks the headline with its own class, or sets it as the card's
      // second-level heading; otherwise it is the card's first line that reads as one.
      const marked = [...card.querySelectorAll('[class*="headline"]')].map(textOf);
      const heading = [...card.querySelectorAll('h2')].map(textOf);
      headline = marked.find(headlineOk) || heading.find(headlineOk) || cardLines.find(headlineOk) || '';
    }
    // The headline the page's own title carries is the person's too.
    if (!headline && headlineOk(metaHeadline)) headline = metaHeadline;
    // Where the profile says the person is, from the card's place line ("City,
    // State, Country · 500+ connections"). It is the person's own statement and
    // is kept apart from the company's facts.
    const PLACE_CODE = { in: 'India', us: 'United States', gb: 'United Kingdom', uk: 'United Kingdom', ae: 'United Arab Emirates', sg: 'Singapore', ca: 'Canada', au: 'Australia', de: 'Germany', fr: 'France', nl: 'Netherlands', ch: 'Switzerland', ie: 'Ireland', br: 'Brazil', mx: 'Mexico', jp: 'Japan', cn: 'China' };
    let located = '';
    for (const line of cardLines) {
      const spot = line.split(/\s+[·•|]\s+/)[0].trim();
      if (!/,/.test(spot) || /\s(?:at|@)\s/.test(spot)) continue;
      const low = spot.split(',').pop().trim().toLowerCase();
      if (COUNTRIES.some(c => c.toLowerCase() === low) || PLACE_CODE[low]) { located = spot; break; }
    }

    // ---- the current Experience entry ------------------------------------------
    // LinkedIn marks each value with a hidden label ("Company nameAcme Corp") that
    // the rendered text glues to it: the label tells a value from every other line.
    const LABEL = /^(?:company name|company short name|employment duration|dates(?: employed)?|start date|end date|title|position|employment type|company location|location|description)\s*/i;
    const TAIL_LABEL = /\s+(?:company name|employment duration|dates employed|title|location)$/i;
    const labelled = (node) => linesOf(node).map(l => {
      const m = clean(l).match(LABEL);
      return { label: m ? m[0].trim().toLowerCase() : '', text: clean(l.replace(LABEL, '').replace(TAIL_LABEL, '')) };
    }).filter(p => p.text);
    const EMPLOYMENT_KIND = /^(?:full-?time|part-?time|self-?employed|freelance|contract|internship|apprenticeship|seasonal)\b/i;
    const DATED = /\b(?:19|20)\d{2}\b/;
    const employerIn = (link) => {
      if (!link) return '';
      const img = link.querySelector('img[alt]');
      return labelled(link).map(p => p.text).find(t => t.length > 1) ||
        (img ? clean(img.getAttribute('alt')) : '') || clean(link.getAttribute('aria-label') || '');
    };
    // The employer the headline names, and the headline's own words before it
    // ("Head, Digital at Coca Cola"). A headline that marks its role as over
    // ("Former CEO at Acme", "Ex-CTO, Globex") is history, not a current role:
    // it names neither the role nor the employer, and Experience is asked instead.
    const FORMER_ROLE = /\b(?:former|previously|retired|past)\b|\bex[-\s]?(?:ceo|cto|cio|coo|cfo|ciso|cpo|chief|founder|co-?founder|director|head|vp|vice president|president|partner|owner|manager|employee|intern)\b/i;
    const former = FORMER_ROLE.test(headline);
    let company = former ? '' : companyIn(headline);
    const headlineRole = company ? clean(headline.replace(/\s+(?:at|@)\s+.*$/i, '')) : headline;
    let companyUrl = '';
    let role = '';   // the title of the current Experience entry, when the page gives one
    // The Experience section: its heading is "Experience" (some layouts carry a
    // count after it), and the section is known by that heading or by its own
    // id. Its entries are the list's items — or, without a list, the first
    // block inside it that is an entry and not the section's own header.
    const idOf = (n) => (n ? String(n.id || n.getAttribute('id') || '') : '');
    const exp = [...document.querySelectorAll('section')].find(s =>
      /^experience\b/i.test(textOf(s.querySelector('h2, h3'))) ||
      /^experience\b/i.test(idOf(s.querySelector('[id^="experience"]'))));
    const entryFrom = (anchor) => {
      const items = anchor.querySelectorAll('li');
      if (items.length) return items[0];
      for (const n of [...anchor.children]) {
        if (/^experience\b/i.test(textOf(n.querySelector('h2, h3')))) continue;   // the section's own header
        if (n.querySelector('a[href*="/company/"]') || labelled(n).length) return n;
      }
      return null;
    };
    // The topmost entry only, and only while its dates have no end.
    let entry = null;
    if (exp) {
      const anchor = exp.querySelector('ul') || exp.querySelector('[id^="experience"]') || exp;
      entry = entryFrom(anchor);
    }
    const parts = entry ? labelled(entry) : [];
    const dates = parts.filter(p => /date|duration/.test(p.label) || DATED.test(p.text));
    if (entry && (!parts.some(p => DATED.test(p.text)) || dates.some(p => /\bpresent\b/i.test(p.text)))) {
      const links = [...entry.querySelectorAll('a[href*="/company/"]')];
      const link = links.find(a => labelled(a).length) || links[0] || null;
      const named = parts.find(p => p.label === 'company name');
      // The public page names the employer without a link, on one line with its
      // kind of employment: "Acme Corp · Full-time". What follows the dot is
      // the kind of job, never part of the name.
      const kind = parts.map(p => p.text.split(/\s+[·•|]\s+/))
        .find(p => p.length >= 2 && p[0].length > 1 && EMPLOYMENT_KIND.test(p[1]));
      if (!company) company = (named && named.text) || employerIn(link) || (kind ? kind[0] : '');
      if (link) companyUrl = abs(String(link.getAttribute('href') || ''));
      const titledRole = parts.find(p => p.label === 'title' || p.label === 'position');
      // On the signed-in page an entry may group several roles under one employer,
      // and the employer's own name is a heading there: a heading is the role only
      // when it neither links a company page nor reads as the employer's name.
      const bare = (t) => clean(t).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
      const employers = [company, named && named.text, employerIn(link), kind ? kind[0] : '']
        .map(bare).filter(Boolean);
      const headingText = [...entry.querySelectorAll('h3, h4')]
        .map(h => ({ text: textOf(h), employer: !!h.querySelector('a[href*="/company/"]') || employers.includes(bare(textOf(h))) }))
        .find(h => !h.employer && headlineOk(h.text));
      role = (titledRole && titledRole.text) || (headingText ? headingText.text : '') ||
        parts.map(p => p.text).find(t => t !== company && !DATED.test(t) && !EMPLOYMENT_KIND.test(t) && ROLE_HINT.test(t) && headlineOk(t)) || '';
    }
    // The card may link the current company itself.
    const cardLink = card ? card.querySelector('a[href*="/company/"]') : null;
    if (cardLink) {
      companyUrl = companyUrl || abs(String(cardLink.getAttribute('href') || ''));
      if (!company) {
        const said = clean(cardLink.innerText || '').replace(/^current company:?\s*/i, '');
        if (said && !startsWithName(said)) company = said;
      }
    }

    // ---- the current role -------------------------------------------------------
    // The headline is the role when it is one phrase ("Chief Information Officer",
    // "Head, Digital at Coca Cola"). A headline set off in bars lists several:
    // the title of the current Experience entry is asked for first, and when the
    // page gives none the headline's own segments are read — the first that
    // states one role, with its employer when the segment names one. A segment
    // that marks its role as over is history, like the headline that does, and
    // when nothing states one role the cell is blank and the full headline is
    // kept on the record for review.
    const LISTED = /\||•|·|\b[A-Z]{2,6}\s+I\s+[A-Z]{2,6}\b/;
    const oneRole = headline && !LISTED.test(headline) && !former ? headlineRole : '';
    let segmentRole = '';
    let segmentCompany = '';
    if (headline && !oneRole && !role) {
      const segments = clean(headline)
        .replace(/\b([A-Z]{2,6})\s+I\s+(?=[A-Z]{2,6}\b)/g, '$1\u0001')
        .split(/\s*[|•·\u0001]\s*/)
        .map(s => clean(s)).filter(Boolean);
      // A segment that names its employer says the role and the employer
      // together; one is preferred over a bare role listed beside it.
      let bareRole = '';
      for (const seg of segments) {
        if (seg.length > 80 || FORMER_ROLE.test(seg) || !headlineOk(seg)) continue;
        const at = seg.match(/\s(?:at|@)\s+([^|•·\n]{2,80})/i);
        const own = at ? clean(seg.replace(/\s+(?:at|@)\s+.*$/i, '')) : seg;
        if (!own || !ROLE_HINT.test(own)) continue;
        if (at) {
          segmentRole = own;
          segmentCompany = clean(at[1]);
          break;
        }
        if (!bareRole) bareRole = own;
      }
      if (!segmentRole && bareRole) segmentRole = bareRole;
    }
    if (!company && segmentCompany) company = segmentCompany;
    const designation = (oneRole.length <= 80 ? oneRole : '') || role || segmentRole || '';
    const topText = textOf((document.querySelector('main') || document.body)).slice(0, 1200);
    add({
      firstName: splitName(name).firstName,
      lastName: splitName(name).lastName,
      designation,
      headline,            // the profile's headline in full, kept with the record
      email: emailIn(topText),
      company,
      companyUrl,
      companySize: '',
      location: located,
      industry: '',
      website: '',
      linkedinUrl: profileUrl,
      status: 'direct',
      source: 'linkedin-profile'
    });
    // `header` says whether the person was read from the rendered card: the
    // caller waits for it, and keeps what the title gave only if it never paints.
    // `experience` says whether an Experience entry is on the page yet.
    return { context: 'profile', pageUrl: location.href, title: clean(document.title), rows, header: fromHeader, sections: !!exp, experience: !!entry };
  }

  // ---------------------------------------- B. LI search / people lists -----
  if (isLinkedIn) {
    const anchors = [...document.querySelectorAll('a[href*="/in/"], a[href*="/pub/"]')];
    for (const a of anchors) {
      const url = profileFrom(a.getAttribute('href') || '');
      if (!url) continue;
      let card = a.closest('li');
      if (!card) {
        card = a;
        for (let i = 0; i < 5 && card.parentElement; i++) {
          card = card.parentElement;
          if (card.querySelectorAll('a[href*="/in/"]').length > 1) break;
        }
      }
      const cardText = textOf(card);
      let name = linesOf(a)[0] || '';
      if (!looksLikeName(name)) {
        const first = linesOf(card).find(looksLikeName);
        name = first || '';
      }
      if (!looksLikeName(name)) continue;
      const lines = linesOf(card);
      const roleLine = lines.find(l => l !== name && (ROLE_HINT.test(l) || /\s(?:at|@)\s/.test(l))) || '';
      add({
        firstName: splitName(name).firstName,
        lastName: splitName(name).lastName,
        designation: companyIn(roleLine) ? clean(roleLine.replace(/\s+(?:at|@)\s+.*$/i, '')) : roleLine,
        email: emailIn(cardText),
        company: companyIn(roleLine),
        companySize: '',
        country: countryIn(cardText),
        industry: '',
        website: '',
        linkedinUrl: url,
        status: 'direct',
        source: 'linkedin-list'
      });
    }
    if (rows.length) return { context: 'list', pageUrl: location.href, title: clean(document.title), rows };
  }

  // ------------------------------- C. company / team / directory pages -----
  const site = websiteHost();
  const ogSite = document.querySelector('meta[property="og:site_name"]');
  const siteCompany = orgName || clean(ogSite && ogSite.content ? ogSite.content : '');
  const pageCountry = countryName(orgCountry) || countryIn(textOf(document.body).slice(0, 4000));
  const siteIndustry = '';

  // C1 — JSON-LD Person entries are the most reliable.
  for (const person of typed('Person')) {
    const name = clean(person.name || [person.givenName, person.familyName].filter(Boolean).join(' '));
    if (!looksLikeName(name)) continue;
    const works = person.worksFor;
    const worksName = Array.isArray(works) ? clean(works[0] && works[0].name) : clean(works && works.name);
    const addr = person.address && typeof person.address === 'object' ? person.address : {};
    add({
      firstName: splitName(name).firstName,
      lastName: splitName(name).lastName,
      designation: clean(person.jobTitle || ''),
      // Only this person's own declared email. A page-wide address would be
      // attached to everyone in the JSON-LD block, which is misattribution.
      email: clean(person.email || '').replace(/^mailto:/i, '').toLowerCase(),
      company: worksName || siteCompany,
      companySize: '',
      country: countryName(addr.addressCountry) || countryIn([addr.addressLocality, addr.addressRegion].filter(Boolean).join(', ')) || pageCountry,
      industry: siteIndustry,
      website: site,
      linkedinUrl: profileFrom(person.sameAs && (Array.isArray(person.sameAs) ? person.sameAs.find(u => /linkedin\.com\/(?:in|pub)\//i.test(u)) : person.sameAs)),
      status: 'direct',
      source: 'json-ld'
    });
  }

  // C2 — LinkedIn anchors on team cards.
  for (const a of document.querySelectorAll('a[href*="linkedin.com/in/"], a[href*="/in/"]')) {
    const url = profileFrom(a.getAttribute('href') || '');
    if (!url) continue;
    const card = cardFor(a);
    const cardText = textOf(card);
    const name = nameFor(card, a);
    if (!name) continue;
    const roleLine = roleIn(linesOf(card).join('\n').replace(name, ''));
    add({
      firstName: splitName(name).firstName,
      lastName: splitName(name).lastName,
      designation: roleLine,
      email: emailIn(cardText),
      company: siteCompany,
      companySize: '',
      country: pageCountry,
      industry: siteIndustry,
      website: site,
      linkedinUrl: url,
      status: 'direct',
      source: 'team-anchor'
    });
  }

  // C3 — mailto anchors with a nearby name.
  for (const a of document.querySelectorAll('a[href^="mailto:"]')) {
    const email = clean(a.getAttribute('href').replace(/^mailto:/i, '').split('?')[0]).toLowerCase();
    if (!EMAIL_RE.test(email)) continue;
    const card = cardFor(a);
    const cardText = textOf(card);
    const name = nameFor(card, a);
    if (!name) continue;
    add({
      firstName: splitName(name).firstName,
      lastName: splitName(name).lastName,
      designation: roleIn(linesOf(card).join('\n').replace(name, '')),
      email,
      company: siteCompany,
      companySize: '',
      country: pageCountry,
      industry: siteIndustry,
      website: site,
      linkedinUrl: '',
      status: '',
      source: 'mailto'
    });
  }

  // C4 — heading + paragraph team cards (no links at all).
  if (!rows.length) {
    for (const h of document.querySelectorAll('h2, h3, h4')) {
      const name = textOf(h).replace(/\s*[|—-]\s*.*$/, '');
      if (!looksLikeName(name)) continue;
      const card = h.closest('li, article, div') || h.parentElement;
      const cardText = textOf(card);
      const roleLine = roleIn(linesOf(card).join('\n').replace(name, ''));
      if (!roleLine) continue;
      add({
        firstName: splitName(name).firstName,
        lastName: splitName(name).lastName,
        designation: roleLine,
        email: emailIn(cardText),
        company: siteCompany,
        companySize: '',
        country: pageCountry,
        industry: siteIndustry,
        website: site,
        linkedinUrl: '',
        status: '',
        source: 'team-card'
      });
    }
  }

  // The same person often appears twice: a LinkedIn anchor row and a mailto
  // row. Merge on name so one human is one row.
  const consolidated = [];
  for (const row of rows) {
    const hit = consolidated.find(o =>
      o.firstName && row.firstName &&
      o.firstName.toLowerCase() === row.firstName.toLowerCase() &&
      o.lastName.toLowerCase() === row.lastName.toLowerCase());
    if (!hit) { consolidated.push({ ...row }); continue; }
    for (const k of Object.keys(row)) if (!hit[k] && row[k]) hit[k] = row[k];
  }

  return {
    context: rows.length ? (isLinkedIn ? 'list' : 'team') : 'generic',
    pageUrl: location.href,
    title: clean(document.title),
    site,
    rows: consolidated
  };
}
