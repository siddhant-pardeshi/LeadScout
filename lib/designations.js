// LeadScout — what a job title names, and which people the table shows.
//
// The table's search matched letters, so "CTO" never found "Chief Technology
// Officer", and a category chip says which domain a person owns rather than
// which job they hold. One rule here reads a designation as the roles it
// names — a title can name several: "Founder & CEO" is a founder and a CEO —
// so the popup, the results page and the workspace offer the same list of
// roles, taken from the people on screen, and the search finds everyone in a
// role however the title is spelled.
//
// Pure: no DOM and no chrome.* calls, so every rule is unit-tested with plain
// Node. Nothing here decides what is true about a person. A role is a reading
// of the title a source published, and it is always shown beside that title.

/** The groups of the list, in the order it shows them. */
export const ROLE_GROUPS = [
  { id: 'c', label: 'C-level' },
  { id: 'f', label: 'Founders & owners' },
  { id: 'l', label: 'Leadership' },
  { id: 'o', label: 'Other' }
];

/** Offered for everyone who names any C-level title. */
export const ANY_C_LEVEL = 'c-level';
/** The only entry for a title that names no role at all. */
export const OTHER_TITLES = 'other';

// A second-in-command is not at the top of a role: "Deputy CFO", "Assistant
// Vice President", "Associate Director". An acting or interim head is.
const TOP = String.raw`(?<!\b(?:deputy|assistant|associate) )`;
const top = (source) => new RegExp(TOP + '(?:' + source + ')');

// A role someone has left is not one they hold: "Former CEO", "Ex-CTO".
const NO_LONGER = /^\s*(?:former|ex|previous|prev|retired)\b[\s\-–—:]*/;

// Up to the word "officer", so "Chief Technology & Innovation Officer" reads
// as the technology chief too.
const CHIEF = String.raw`[^,;|]{0,40}?\bofficer\b`;

/**
 * Every role the list can offer, in order.
 *   re       matches the lower-cased designation
 *   not      when present, takes the title out of the role
 *   aliases  searches that mean exactly this role (optional)
 *   rest     offered only when nothing else in its group was named
 */
export const ROLES = [
  { id: 'ceo', group: 'c', label: 'CEO', aliases: ['ceo', 'chief executive', 'chief executive officer'],
    re: top(String.raw`\bceo\b|chief executive\b`) },
  { id: 'cto', group: 'c', label: 'CTO', aliases: ['cto', 'chief technology officer', 'chief technical officer'],
    re: top(String.raw`\bcto\b|chief (?:technology|technical)\b${CHIEF}|chief technologist\b`) },
  { id: 'cfo', group: 'c', label: 'CFO', aliases: ['cfo', 'chief financial officer'],
    re: top(String.raw`\bcfo\b|chief financial\b${CHIEF}|chief finance officer\b`) },
  { id: 'coo', group: 'c', label: 'COO', aliases: ['coo', 'chief operating officer'],
    re: top(String.raw`\bcoo\b|chief (?:operating|operations)\b${CHIEF}`) },
  { id: 'cio', group: 'c', label: 'CIO', aliases: ['cio', 'chief information officer'],
    // Banks spell their CIO "Chief Investment Officer".
    re: top(String.raw`\bcio\b|chief (?:information|investment)\b${CHIEF}`),
    not: /chief information security officer\b/ },
  { id: 'ciso', group: 'c', label: 'CISO', aliases: ['ciso', 'chief information security officer'],
    re: top(String.raw`\bciso\b|chief (?:information security|security|infosec|cybersecurity|cyber security)\b${CHIEF}|chief information (?:&|and) security officer\b`) },
  { id: 'cmo', group: 'c', label: 'Chief Marketing Officer', aliases: ['cmo', 'chief marketing officer'],
    re: top(String.raw`\bcmo\b|chief marketing\b${CHIEF}`) },
  { id: 'cpo', group: 'c', label: 'Chief Product Officer', aliases: ['chief product officer'],
    // "CPO" alone is left to "Any other C-level" below: it is as often
    // procurement or people as it is product.
    re: top(String.raw`chief product\b${CHIEF}`) },
  { id: 'chro', group: 'c', label: 'Chief People Officer', aliases: ['chro', 'chief people officer'],
    re: top(String.raw`\bchro\b|chief (?:people|human resources|hr|talent)\b${CHIEF}`) },
  { id: 'cdo', group: 'c', label: 'Chief Data / Digital / AI', aliases: ['cdo', 'caio', 'cdao',
    'chief data officer', 'chief digital officer', 'chief ai officer'],
    re: top(String.raw`\bcdao\b|\bcaio\b|\bcdo\b|chief (?:data|analytics|artificial intelligence|ai|digital)\b${CHIEF}`) },
  { id: 'other-c', group: 'c', label: 'Any other C-level', rest: true,
    // A chief heads the company when the title says "Chief … Officer", or is
    // one of the shorter forms. A chief of staff, a chief engineer and a chief
    // general manager lead a craft or a function instead, so they are not.
    re: /\bchief\b[^,;|]{0,60}?\bofficer\b|\b(?:cao|cbo|cco|cgo|cko|clo|cpo|cro|cso|cuo|cxo)\b/,
    not: /\b(?:deputy|assistant|associate) (?:chief|[a-z]{2}o)\b/ },

  { id: 'founder', group: 'f', label: 'Founder / Co-founder', aliases: ['founder', 'co-founder', 'co founder', 'cofounder'],
    re: /\bco-?founder\b|\bfounder\b|\bfounding partner\b/,
    not: /founder'?s office\b/ },
  { id: 'owner', group: 'f', label: 'Owner / Partner', aliases: ['owner', 'partner', 'proprietor'],
    // "Product Owner" and "Partner Development Manager" hold neither job.
    re: /\bowner\b|\bproprietor\b|\b(?:co|general|managing|executive|founding|senior|operating|name)?[- ]?partner\b(?!\s+(?:development|marketing|sales|programs?|alliances?|managers?|directors?|success|engineer|account|relations|solutions|services|enablement|ops|operations|ecosystem|channel|network)\b)/,
    not: /\b(?:product|project|business|process|service|application|platform|scrum|data|systems?|technical|digital)\s*[-/]?\s*owner\b/ },

  { id: 'md', group: 'l', label: 'Managing Director', aliases: ['md', 'managing director'],
    re: /\bmanaging director\b|\b(?:jmd|cmd)\b|^\s*md\b\s*(?:$|[-–—|,=&]|\band\b)/ },
  { id: 'president', group: 'l', label: 'President / Chairman', aliases: ['president', 'chairman', 'chairperson', 'chair'],
    // A vice president is not a president and a vice chairman not the chairman.
    // "Chair" alone is the chairman when it stands alone or names the board;
    // "Chair, Audit Committee" is a member chairing a committee.
    re: /(?<!\bvice[-\s\u2010-\u2015]+)(?:president\b|chair(?:man|woman|person)\b)|(?<!\bvice[-\s\u2010-\u2015]+)\bchair\b(?=\s*(?:$|[/|;&]|and\b|of (?:the )?board\b))/ },
  { id: 'vp', group: 'l', label: 'Vice President', aliases: ['vp', 'svp', 'evp', 'vice president', 'vice-president'],
    re: top(String.raw`\b(?:[sec]vp|vp)\b|\bvice[-\s\u2010-\u2015]+president\b`) },
  { id: 'director', group: 'l', label: 'Director', aliases: ['director'],
    // A managing director is read above; a non-executive seat is read below.
    re: top(String.raw`\bdirectors?\b`),
    not: /\b(?:managing|non[-\s]?executive|independent|nominee|alternate|adjunct|guest|woman) director\b/ },
  { id: 'head', group: 'l', label: 'Head of a function', aliases: ['head', 'head of'],
    re: /\bheads?\b/ },
  { id: 'gm', group: 'l', label: 'General Manager', aliases: ['gm', 'general manager'],
    // "CGM" is a chief general manager: a general manager, not a chief officer.
    re: top(String.raw`\bgeneral manager\b|\b(?:gm|cgm)\b`) },
  { id: 'manager', group: 'l', label: 'Manager / Lead', aliases: ['manager', 'lead'],
    // The lead independent director chairs the board's independent members.
    re: /(?<!general )\bmanagers?\b|\bleads?\b(?!\s+(?:independent|non[-\s]?executive) director\b)/ },

  { id: 'board', group: 'o', label: 'Board member (non-executive)', aliases: ['board member', 'independent director',
    'non-executive director', 'non executive director'],
    re: /\b(?:non[-\s]?executive|independent|nominee|alternate|adjunct|guest|woman) director\b|\bboard member\b|\bmember of (?:the )?board\b/ }
];

// A title that supports an executive holds none of their jobs, however many of
// their words it contains: "Executive Assistant to the CEO" is not the CEO.
// The job it does name is kept — "Strategy Lead, Office of the CEO" is a lead.
const SUPPORTS_AN_EXECUTIVE = /(?:executive|personal|special|administrative|admin|exec|office) assistant\b|assistant to\b|chief of staff\b|office of (?:the )?(?:ceo|chairman|founder|md)\b|(?:ceo|founder)'?s office\b/;
const A_JOB_A_SUPPORT_HOLDS = new Set(['head', 'manager']);

// What a search calls "Any C-level", which is not one role's own name.
const EXTRA_ALIASES = { 'c-level': 'c-level', clevel: 'c-level', 'c level': 'c-level', 'c-suite': 'c-level', 'c suite': 'c-level', cxo: 'c-level', chief: 'c-level' };

// The list a page offers: the two standing entries around the catalogue roles.
const LISTED = [
  { id: ANY_C_LEVEL, group: 'c', label: 'Any C-level' },
  ...ROLES,
  { id: OTHER_TITLES, group: 'o', label: 'Other titles' }
];

const BY_ID = new Map(LISTED.map(r => [r.id, r]));
const ALIASES = new Map(Object.entries(EXTRA_ALIASES));
for (const role of ROLES) {
  for (const name of role.aliases || []) ALIASES.set(name, role.id);
}

/** The label the list shows for a role, or '' for a role it does not know. */
export function roleLabel(id) {
  return (BY_ID.get(id) || {}).label || '';
}

/**
 * Every role a designation names, in the order of the list. "Founder & CEO"
 * gives the C-level entry, the founder and the CEO; "Head of Sales" gives the
 * head; a title that names no role gives the one entry `other`.
 *
 * @returns {string[]} role ids
 */
export function designationRoles(designation) {
  const d = String(designation || '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (NO_LONGER.test(d)) return [OTHER_TITLES];
  const support = SUPPORTS_AN_EXECUTIVE.test(d);
  const named = [];
  for (const role of ROLES) {
    if (support && !A_JOB_A_SUPPORT_HOLDS.has(role.id)) continue;
    if (role.rest && named.some(id => BY_ID.get(id).group === role.group)) continue;
    if (role.re.test(d) && !(role.not && role.not.test(d))) named.push(role.id);
  }
  if (!named.length) return [OTHER_TITLES];
  return named.some(id => BY_ID.get(id).group === 'c') ? [ANY_C_LEVEL, ...named] : named;
}

/**
 * The list a page offers for these people: only the roles that are present,
 * each with how many people name it, in the order of the list. A title that
 * names several roles counts in each, so the counts can add up to more than
 * there are people.
 *
 * @param {Array<{designation:string}>} people
 * @returns {{total:number, groups:Array<{id:string,label:string,roles:Array<{id:string,label:string,count:number}>}>}}
 */
export function roleOptions(people) {
  const counts = new Map();
  let total = 0;
  for (const person of (people || [])) {
    if (!person) continue;
    total += 1;
    for (const id of designationRoles(person.designation)) counts.set(id, (counts.get(id) || 0) + 1);
  }
  const groups = ROLE_GROUPS
    .map(group => ({
      id: group.id,
      label: group.label,
      roles: LISTED
        .filter(role => role.group === group.id && counts.has(role.id))
        .map(role => ({ id: role.id, label: role.label, count: counts.get(role.id) }))
    }))
    .filter(group => group.roles.length);
  return { total, groups };
}

/** The role a search names, when it is exactly a role's name or short form. */
export function roleForSearch(search) {
  const q = String(search || '').trim().toLowerCase().replace(/\s+/g, ' ');
  return ALIASES.get(q) || '';
}

/**
 * Whether a person names a role. `role` '' asks for everyone.
 */
export function hasRole(person, role) {
  if (!role) return true;
  return !!person && designationRoles(person.designation).includes(role);
}

/**
 * The one rule for which rows the table shows and the CSV writes: the
 * category chip, the designation, and the search box — all three must hold.
 * A row with no person (a company with nothing to export) is never drawn and
 * never written, and a designation leaves it out altogether.
 *
 * @param {{kind:string, p:object|null, comp:object}} r
 * @param {string} filter   the active chip: 'all' | a category | 'unverified' | 'review'
 * @param {string} search   the text in the search box
 * @param {string} role     the chosen designation, or '' for every designation
 */
export function rowMatches(r, filter, search, role) {
  const cat = r.p ? r.p.cat : 'review';
  if (filter === 'unverified') {
    if (r.kind !== 'person') return false;
    if (r.p.urlVerified || r.p.sourceType === 'official') return false;
  } else if (filter === 'review') {
    if (r.kind !== 'review') return false;
  } else if (filter !== 'all') {
    if (r.kind !== 'person' || cat !== filter) return false;
  }
  if (role && r.kind !== 'person') return false;
  if (r.kind === 'person' && !hasRole(r.p, role)) return false;
  if (search) {
    const hay = ((r.p ? r.p.name + ' ' + r.p.designation : '') +
      ' ' + r.comp.name + ' ' + r.comp.industry).toLowerCase();
    if (hay.indexOf(search.toLowerCase()) === -1) {
      // A search that is exactly a role — "CTO", "Chief Technology Officer",
      // "VP" — finds everyone in that role, however the title is spelled.
      // Any other search is only letters, and has matched nothing here.
      const named = roleForSearch(search);
      if (!named || r.kind !== 'person' || !hasRole(r.p, named)) return false;
    }
  }
  return true;
}

// The two chips whose name is not their id; a category is named as it reads.
const CHIP_NAMES = { unverified: 'Unverified', review: 'Needs review' };

/** A chip as a sentence names it: "Needs review", "Unverified", "Product"… */
export function filterName(filter) {
  return CHIP_NAMES[filter] || filter;
}

/**
 * "a", "a and b", "a, b and c" — for naming several filters in one sentence.
 * `joiner` is the last word: "and" for what is on, "or" for the ways back.
 */
export function andList(parts, joiner = 'and') {
  if (parts.length < 2) return parts.join('');
  return parts.slice(0, -1).join(', ') + ' ' + joiner + ' ' + parts[parts.length - 1];
}

/**
 * What the table says when the filters leave nobody to show: which of them are
 * on, and the way back. A company that needs a review is never a row here, so
 * when only those are in view the note says how many there are and where each
 * one's reason is listed.
 *
 * @param {string} filter      the active chip
 * @param {string} search      the text in the search box
 * @param {string} role        the chosen designation, or ''
 * @param {number} reviewRows  how many of the rows in view are review rows
 */
export function noMatchNote(filter, search, role, reviewRows = 0) {
  // Under the "Needs review" chip the companies in view are the whole story;
  // on the full view they are, when no other filter is on.
  if (reviewRows && (filter === 'review' || (!search && !role))) {
    return reviewRows + ' compan' + (reviewRows === 1 ? 'y needs' : 'ies need') +
      ' a review before anyone can be exported — Troubleshoot lists each one with its reason.';
  }
  const on = [];
  if (filter && filter !== 'all') on.push('"' + filterName(filter) + '"');
  if (search) on.push('the search "' + search + '"');
  if (role) on.push('the designation "' + roleLabel(role) + '"');
  if (!on.length) return 'Nobody to show yet.';
  const back = [];
  if (filter && filter !== 'all') back.push('choose "All"');
  if (search) back.push('clear the search box');
  if (role) back.push('choose "All designations"');
  return 'Nobody matches ' + andList(on) + '. To see more, ' + andList(back, 'or') + '.';
}
