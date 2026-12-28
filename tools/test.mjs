// LeadScout logic tests — run with: node tools/test.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  DEFAULT_SETTINGS, parseInputs, parseCompanyInput, describeInputIssues, readCompanyUrl, companyNotices, inputSummary, slugFromUrl, titleCaseSlug, decodeBingUrl, parseProfileTitle,
  linkedinHandle, companyMatch, companyMatchPartial, domainFromWebsite, emailFor,
  buildCSV, exportRowCount, splitProspectName, CRM_EXPORT_HEADERS, sortPeople, extractSizeFromText, overlapTokens, kebabName, slugScore,
  looseResolveMatch, roleCurrency, matchHunterEmail, cell, exportCell, nameEvidence,
  officialLeadershipCandidate, inferWebsiteFromSerp, officialPageCandidate, classifyOutcome,
  domainMatchesCompany, websiteCandidates, companyFactsFromPage, resolveTargets, countryFromSerp,
  linkedinUrlForExport, isLinkedInProfile, findMissingView, findMissingNote, findMissingOutcome,
  blankProfileReason, foundByLabel, lookupSummaryText, lookupTitleText, crmRowCells, exportablePeople, batchLabel,
  regroupForExport, isEstimatedEmail, unverifiedEmailNote
} from '../lib/parse.js';
import {
  RECORD_FIELDS, RESOLVE_STATUS, emptyRecord, normalizeRecord, recordKey, mergeRecords,
  recordRow, recordsToCSV, linkedinSearchQuery, verifySearchUrl,
  needsResolution, parseSelectionText, isBlankRecord,
  linkedinSearchQueries, pickProfileResult, companyToken, resultMentionsName, unprovenProfile
} from '../lib/records.js';
import { diagnose, reportText, readCsv, headline } from '../lib/diagnose.js';
import { classifyDesignation, seniorityBonus } from '../lib/rank.js';
import { extractJson, assertSafeUrl } from '../lib/ai.js';
import { extractBingResults, extractOfficialLeadership, extractLinkedInCompany, readProfilePageState } from '../lib/extract.js';
import { extractPageLeads } from '../content.js';
import {
  KEY_PROVIDERS, emptyKeyMeta, normalizeKeyMeta, isDateStr, localDateStr,
  daysLeft, keyStatus, fmtDate, maskKey
} from '../lib/keys.js';
import {
  SEARCH_PROVIDERS, SEARCH_TEST_QUERY, activeSearchProvider, searchRequest,
  readSearchAnswer, searchTestOutcome
} from '../lib/search.js';
import {
  designationRoles, roleOptions, roleLabel, roleForSearch, hasRole, rowMatches,
  filterName, noMatchNote
} from '../lib/designations.js';
import { fillRoleSelect } from '../lib/role-select.js';

let passed = 0, failed = 0;
function T(name, fn) {
  try { fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name + '  → ' + e.message); }
}
async function TA(name, fn) {
  try { await fn(); passed++; console.log('  ok  ' + name); }
  catch (e) { failed++; console.log('FAIL  ' + name + '  → ' + (e && e.message)); }
}

const CRM_EXPORT_CONTRACT = [
  'PROSPECT_FIRST_NAME', 'PROSPECT_LAST_NAME', 'DESIGNATION', 'EMAIL_ID',
  'COMPANY_NAME', 'COMPANY_SIZE', 'COUNTRY', 'INDUSTRY_TYPE', 'WEBSITE_NAME',
  'LINKEDIN_URL'
];

T('manifest: optional host permissions are not redundant with required hosts', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const required = new Set(manifest.host_permissions || []);
  const optional = manifest.optional_host_permissions || [];
  assert.deepEqual(optional.filter(pattern => required.has(pattern)), []);
  assert.ok(optional.includes('http://*/*'));
});

// ---------------- input parsing ----------------
T('parseInputs: url / name / mixed lines dedupe', () => {
  const items = parseInputs(
    'https://www.linkedin.com/company/zoho/\n' +
    'https://www.linkedin.com/company/zoho/\n' +
    'Freshworks\n' +
    'Postman - https://www.linkedin.com/company/postman-platform/\n' +
    '* - Bullet Co\n' +
    '');
  assert.equal(items.length, 4);
  assert.equal(items[0].type, 'url');
  assert.equal(items[0].slug, 'zoho');
  assert.equal(items[1].type, 'name');
  assert.equal(items[1].name, 'Freshworks');
  assert.equal(items[2].type, 'url');
  assert.equal(items[2].name, 'Postman');   // name kept from "Name - URL" line
  assert.equal(items[3].type, 'name');
  assert.equal(items[3].name, 'Bullet Co'); // bullet markers stripped
});

T('slugFromUrl variants', () => {
  assert.equal(slugFromUrl('https://www.linkedin.com/company/acme-corp/'), 'acme-corp');
  assert.equal(slugFromUrl('https://in.linkedin.com/company/acme/about'), 'acme');
  assert.equal(slugFromUrl('https://example.com/x'), null);
  assert.equal(slugFromUrl(''), null);
});

// ---- v2.8 input: a name keeps its characters, and every refused line says why ----
T('parseInputs: a name that starts with a digit or a hyphen keeps every character', () => {
  const items = parseInputs('3M\n7-Eleven\n20th Century Fox\n1Password\n- Acme Corp\n* - Bullet Co\n2) Globex\n12. Initech');
  assert.deepEqual(items.map(i => i.name),
    ['3M', '7-Eleven', '20th Century Fox', '1Password', 'Acme Corp', 'Bullet Co', 'Globex', 'Initech']);
});

T('parseCompanyInput: another LinkedIn page, a look-alike host, another site and a script link are refused with their reasons; a person profile is a profile item', () => {
  const parsed = parseCompanyInput([
    'https://www.linkedin.com/in/satya-nadella/',
    'https://www.linkedin.com/school/stanford-university/',
    'https://www.linkedin.com.evil.com/company/acme/',
    'https://acme.com/about',
    'javascript:alert(1)',
    'https://www.linkedin.com/company/acme-corp/',
    'Acme Industries'
  ].join('\n'));
  assert.equal(parsed.items.length, 3, JSON.stringify(parsed.items));
  assert.deepEqual(parsed.items.map(i => i.type), ['profile', 'url', 'name']);
  assert.equal(parsed.items[0].url, 'https://www.linkedin.com/in/satya-nadella/');
  assert.deepEqual(parsed.invalid.map(i => i.line), [2, 3, 4, 5]);
  assert.match(parsed.invalid[0].reason, /not a company page \(\/school\/\)/);
  assert.match(parsed.invalid[1].reason, /look-alike address \(www\.linkedin\.com\.evil\.com\)/);
  assert.match(parsed.invalid[2].reason, /another site \(acme\.com\)/);
  assert.match(parsed.invalid[3].reason, /"javascript:" link/);
  const notes = describeInputIssues(parsed);
  assert.equal(notes.length, 4);
  assert.match(notes[0], /^Line 2 is a LinkedIn page that is not a company page .*: “https:\/\/www\.linkedin\.com\/school\/stanford-university\/”\.$/);
});

T('parseCompanyInput: every form of one company address is one item, and each repeat says which line was kept', () => {
  const parsed = parseCompanyInput([
    'http://in.linkedin.com/company/acme/about/?trk=public_profile#x',
    'www.linkedin.com/company/acme/',
    'Acme Corp - https://linkedin.com/company/acme',
    'linkedin.com/company/acme/',
    'https://www.linkedin.com/company/other/'
  ].join('\n'));
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].slug, 'acme');
  assert.equal(parsed.items[0].input, 'https://www.linkedin.com/company/acme/');
  assert.equal(parsed.items[1].slug, 'other');
  assert.deepEqual(parsed.duplicates.map(d => d.line), [2, 3, 4]);
  assert.equal(parsed.duplicates[0].kept, 'http://in.linkedin.com/company/acme/about/?trk=public_profile#x');
  assert.deepEqual(describeInputIssues(parsed), ['Lines 2, 3, 4 repeat items already in the list — each is researched once.']);
});

T('parseCompanyInput: a bare domain is a company name; one name in two Unicode forms is one company', () => {
  const parsed = parseCompanyInput('northwindlabs.io\nCafé Ltd\nCafe\u0301  Ltd\nCafe Ltd');
  assert.deepEqual(parsed.items.map(i => i.name), ['northwindlabs.io', 'Café Ltd', 'Cafe Ltd']);
  assert.equal(parsed.duplicates.length, 1);
  assert.equal(parsed.invalid.length, 0);
});

T('readCompanyUrl / slugFromUrl: an address inside another site, or on a look-alike host, is not a company page', () => {
  assert.equal(slugFromUrl('https://evil.com/r?u=https://www.linkedin.com/company/acme/'), null);
  assert.equal(slugFromUrl('https://linkedin.com.evil.com/company/acme/'), null);
  assert.equal(slugFromUrl('https://www.linkedin.com/company/acme-corp/'), 'acme-corp');
  assert.equal(readCompanyUrl('https://www.linkedin.com/in/jane-doe/').kind, 'person');
  assert.equal(readCompanyUrl('https://www.linkedin.com/company/acme?trk=x').slug, 'acme');
  assert.equal(readCompanyUrl('Acme Corp'), null);
  assert.equal(readCompanyUrl('www.acme.com').kind, 'not-linkedin');
});

T('classifyOutcome: a name that fits several pages is its own outcome — after a blocked search, before the rest', () => {
  const d = { ambiguous: ['acme-corp', 'acme-corp-india'], queryCount: 1, rawResultCount: 3, profileResultCount: 0 };
  assert.equal(classifyOutcome(0, d).outcome, 'ambiguous');
  assert.match(classifyOutcome(0, d).reason, /Several LinkedIn pages match this name \(acme-corp, acme-corp-india\)/);
  assert.equal(classifyOutcome(2, d).outcome, 'people_found');
  assert.equal(classifyOutcome(0, { ...d, sourceStates: { captcha: 1 } }).outcome, 'search_blocked');
  assert.equal(classifyOutcome(0, { ...d, ambiguous: null }).outcome, 'no_profile_results');
});

T('companyNotices: an unresolved name, a redirected page and a sign-in wall are each said in plain words', () => {
  const notes = companyNotices([
    { status: 'done', name: 'Acme', ambiguous: ['acme-corp', 'acme-india'] },
    { status: 'done', name: 'Globex', linkedinState: 'mismatch' },
    { status: 'done', name: 'Initech', linkedinState: 'authwall' },
    { status: 'done', name: 'Umbrella', linkedinState: 'not-found' },
    { status: 'done', name: 'Stark', linkedinState: 'ok' },
    { status: 'working', name: 'Wayne', linkedinState: 'authwall' }
  ]);
  assert.equal(notes.length, 4);
  assert.match(notes[0], /^Several LinkedIn pages match “Acme” \(acme-corp, acme-india\)/);
  assert.match(notes[1], /^LinkedIn opened a different page for “Globex”, so its facts were not used/);
  assert.match(notes[2], /^LinkedIn asked you to sign in before showing “Initech”/);
  assert.match(notes[3], /^The LinkedIn page for “Umbrella” could not be read/);
  assert.deepEqual(companyNotices([]), []);
  // For a supplied profile the same states are said of the company it named, and a search is claimed only when one ran.
  const profile = (state, extra = {}) => ({ type: 'profile', status: 'done', profileState: 'read', url: 'https://www.linkedin.com/in/jane-doe/',
    name: 'Acme', linkedinState: state, ...extra });
  const at = 'https://www.linkedin.com/in/jane-doe/';
  assert.equal(companyNotices([profile('authwall')])[0],
    'LinkedIn asked you to sign in before showing “Acme”, the company named on ' + at + ', so its facts were left blank. ' +
    'The person\'s own cells are kept. Open the company page in this browser while signed in, then Refresh all.');
  assert.equal(companyNotices([profile('not-found', { factSource: 'search' })])[0],
    'The LinkedIn page for “Acme”, the company named on ' + at + ', could not be read, so company facts came from search only. ' +
    'The person\'s own cells are kept. Open the company page in this browser, then Refresh all.');
});
// ---- v2.9: a batch of LinkedIn person-profile addresses, plain or in a Markdown table ----
const PROFILE_FIXTURES = [
  'https://www.linkedin.com/in/sanjay-joshi-parle-products/',
  'https://www.linkedin.com/in/ronakdesai/',
  'https://www.linkedin.com/in/navnitpandita/',
  'https://www.linkedin.com/in/sangalrahul/',
  'https://www.linkedin.com/in/yoginder/',
  'https://www.linkedin.com/in/shivinder-pratap-singh-593155a/',
  'https://www.linkedin.com/in/manas-mehra/',
  'https://www.linkedin.com/in/swastika-johorey-2251228/',
  'https://www.linkedin.com/in/siddharth-shanker-v-46bbb92b/',
  'https://www.linkedin.com/in/rahulpuri1/'
];
const PROFILE_TABLE = ['| Name | LinkedIn |', '|---|---|',
  ...PROFILE_FIXTURES.map(u => '| [' + u + '](' + u + ' "' + u + '") |')].join('\n');

T('profile batch: the brief\'s ten addresses, as plain lines, are ten person inputs with canonical addresses', () => {
  const parsed = parseCompanyInput(PROFILE_FIXTURES.join('\n'));
  assert.equal(parsed.items.length, 10);
  assert.ok(parsed.items.every(i => i.type === 'profile'), JSON.stringify(parsed.items.map(i => i.type)));
  assert.deepEqual(parsed.items.map(i => i.url), PROFILE_FIXTURES);
  assert.equal(parsed.invalid.length + parsed.duplicates.length + parsed.skipped.length, 0);
  assert.deepEqual(inputSummary(parsed), { companies: 0, profiles: 10 });
  assert.deepEqual(describeInputIssues(parsed), []);
});

T('profile batch: the same addresses pasted as a Markdown table with link titles are the same ten inputs; the table rows are skipped', () => {
  const parsed = parseCompanyInput(PROFILE_TABLE);
  assert.deepEqual(parsed.items.map(i => i.url), PROFILE_FIXTURES);
  assert.ok(parsed.items.every(i => i.type === 'profile' && i.companyUrl === null));
  assert.deepEqual(parsed.skipped.map(s => s.line), [1, 2]);
  assert.equal(parsed.invalid.length, 0);
  assert.deepEqual(describeInputIssues(parsed), ['Lines 1, 2 are table rows without a link — skipped.']);
});

T('profile batch: variants of one address are one person; listings, search pages and look-alikes are refused; a company page stays a company', () => {
  const parsed = parseCompanyInput([
    'https://in.linkedin.com/in/ronakdesai?trk=public_profile_browsemap',
    'https://www.linkedin.com/in/ronakdesai/',
    'www.linkedin.com/in/ronakdesai/details/experience/',
    'https://www.linkedin.com/pub/dir/Jane/Doe',
    'https://www.linkedin.com/search/results/people/?keywords=ronak',
    'https://www.linkedin.com.evil.com/in/ronakdesai/',
    'https://www.linkedin.com/company/parle-products/'
  ].join('\n'));
  assert.equal(parsed.items.length, 2);
  assert.equal(parsed.items[0].type, 'profile');
  assert.equal(parsed.items[0].url, 'https://www.linkedin.com/in/ronakdesai/');
  assert.equal(parsed.items[0].path, 'in/ronakdesai');
  assert.equal(parsed.items[1].type, 'url');
  assert.equal(parsed.items[1].slug, 'parle-products');
  assert.deepEqual(parsed.duplicates.map(d => d.line), [2, 3]);
  assert.deepEqual(parsed.invalid.map(i => i.line), [4, 5, 6]);
  assert.match(parsed.invalid[0].reason, /not a person's profile \(\/pub\/dir\/\)/);
  assert.match(parsed.invalid[1].reason, /not a company page \(\/search\/\)/);
  assert.match(parsed.invalid[2].reason, /look-alike/);
  assert.deepEqual(inputSummary(parsed), { companies: 1, profiles: 1 });
});

T('profile batch: a Markdown row with a person link and a company link keeps the company page as a hint only', () => {
  const parsed = parseCompanyInput('| [Jane Doe](https://www.linkedin.com/in/jane-doe/ "Jane") | [Acme](https://www.linkedin.com/company/acme-corp/) |');
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].type, 'profile');
  assert.equal(parsed.items[0].companyUrl, 'https://www.linkedin.com/company/acme-corp/');
  assert.equal(parsed.items[0].input.slice(0, 1), '|', 'the original line is kept for display');
  assert.deepEqual(describeInputIssues(parsed), []);
  const angled = parseCompanyInput('[Jane](<https://www.linkedin.com/in/jane-doe/>)');
  assert.equal(angled.items[0].url, 'https://www.linkedin.com/in/jane-doe/');
});

T('profile batch: a row with two profile addresses yields the first and says so', () => {
  const parsed = parseCompanyInput('| [a](https://www.linkedin.com/in/jane-doe/) | [b](https://www.linkedin.com/in/john-roe/) |');
  assert.deepEqual(parsed.items.map(i => i.url), ['https://www.linkedin.com/in/jane-doe/']);
  assert.deepEqual(parsed.skipped.map(s => s.reason), ['extra-profile']);
  assert.match(describeInputIssues(parsed)[0], /more than one profile address/);
});

T('profile batch: an unread profile exports one ten-cell row — the address, and blank cells that hold no Markdown or status text', () => {
  const comp = {
    id: 'p1', type: 'profile', status: 'done', name: '', url: PROFILE_FIXTURES[0], profileState: 'authwall',
    people: [{ name: '', designation: '', url: PROFILE_FIXTURES[0], currentEmployer: 'profile', sourceType: 'profile' }],
    reviewReason: 'LinkedIn asked you to sign in'
  };
  const table = readCsv(buildCSV([comp]));
  assert.equal(table[0].join(','), CRM_EXPORT_HEADERS.join(','));
  assert.equal(table.length, 2);
  assert.equal(table[1].length, 10);
  assert.deepEqual(table[1].slice(0, 9), ['', '', '', '', '', '', '', '', '']);
  assert.equal(table[1][9], PROFILE_FIXTURES[0]);
  assert.equal(exportRowCount([comp]), 1);
});

T('companyNotices: an unread profile is reported with its address and what to do; a read one is not', () => {
  const notes = companyNotices([
    { status: 'done', type: 'profile', url: PROFILE_FIXTURES[1], profileState: 'captcha', name: '' },
    { status: 'done', type: 'profile', url: PROFILE_FIXTURES[2], profileState: 'read', name: 'Parle Products', people: [{ name: 'X' }] },
    { status: 'working', type: 'profile', url: PROFILE_FIXTURES[3], profileState: 'authwall', name: '' }
  ]);
  assert.equal(notes.length, 1);
  assert.match(notes[0], /^LinkedIn asked for a security check before showing this profile \(https:\/\/www\.linkedin\.com\/in\/ronakdesai\/\)/);
  assert.match(notes[0], /Refresh all/);
});



// ---- v2.9.1: an address line pasted with Markdown's backslash escapes ----
// The field report's exact three lines: the scheme colon and the host's dots
// escaped, a trailing line-escape backslash on the first two, and a trailing
// nonbreaking space on the last. Nothing here touches the network.
const ESCAPED_REPORT_LINES = [
  'https\\://www\\.linkedin\\.com/in/sanjay-joshi-parle-products/\\',
  'https\\://www\\.linkedin\\.com/in/ronakdesai/\\',
  'https\\://www\\.linkedin\\.com/in/navnitpandita/\u00a0'
].join('\n');
const REPORT_CANONICAL = [
  'https://www.linkedin.com/in/sanjay-joshi-parle-products/',
  'https://www.linkedin.com/in/ronakdesai/',
  'https://www.linkedin.com/in/navnitpandita/'
];

T("escaped input: the report's three lines are three profile items with canonical addresses — no company names, nothing refused", () => {
  const parsed = parseCompanyInput(ESCAPED_REPORT_LINES);
  assert.deepEqual(parsed.items.map(i => i.type), ['profile', 'profile', 'profile']);
  assert.deepEqual(parsed.items.map(i => i.url), REPORT_CANONICAL);
  assert.equal(parsed.items.filter(i => i.type === 'name').length, 0, 'no line fell through to a company name');
  assert.equal(parsed.invalid.length + parsed.duplicates.length + parsed.skipped.length, 0);
  assert.deepEqual(inputSummary(parsed), { companies: 0, profiles: 3 });
  assert.deepEqual(describeInputIssues(parsed), []);
});

T('escaped input: a trailing nonbreaking space is trimmed, and the escaped and plain forms of one address are one person', () => {
  const parsed = parseCompanyInput([
    'https://www.linkedin.com/in/navnitpandita/\u00a0',
    'https\\://www\\.linkedin\\.com/in/navnitpandita/\\',
    'www\\.linkedin\\.com/in/navnitpandita/'
  ].join('\n'));
  assert.deepEqual(parsed.items.map(i => i.url), ['https://www.linkedin.com/in/navnitpandita/']);
  assert.deepEqual(parsed.duplicates.map(d => d.line), [2, 3]);
  assert.deepEqual(inputSummary(parsed), { companies: 0, profiles: 1 });
});

T('escaped input: an escaped company page is a company; an escaped look-alike and an escaped listing are refused for what they are', () => {
  const parsed = parseCompanyInput([
    'https\\://www\\.linkedin\\.com/company/parle-products/\\',
    'www\\.linkedin\\.com/company/parle-agro/',
    'https\\://www\\.linkedin\\.com\\.evil\\.com/in/jane-doe/',
    'https\\://www\\.linkedin\\.com/pub/dir/Jane/Doe'
  ].join('\n'));
  assert.deepEqual(parsed.items.map(i => i.type + ':' + (i.slug || i.url)), ['url:parle-products', 'url:parle-agro']);
  assert.deepEqual(parsed.invalid.map(i => i.line), [3, 4]);
  assert.match(parsed.invalid[0].reason, /look-alike address \(www\.linkedin\.com\.evil\.com\)/);
  assert.match(parsed.invalid[1].reason, /not a person's profile \(\/pub\/dir\/\)/);
});

T('escaped input: a Markdown link whose destination is escaped, and a country host without a scheme, are read as the person they name', () => {
  const parsed = parseCompanyInput([
    '| [Jane Doe](https\\://www\\.linkedin\\.com/in/jane-doe/\\) |',
    'in\\.linkedin\\.com/in/jane-doe/',
    'https\\://uk\\.linkedin\\.com/in/jane-doe/'
  ].join('\n'));
  assert.deepEqual(parsed.items.map(i => i.url), ['https://www.linkedin.com/in/jane-doe/']);
  assert.deepEqual(parsed.duplicates.map(d => d.line), [2, 3]);
  assert.deepEqual(inputSummary(parsed), { companies: 0, profiles: 1 });
});

T('escaped input: a backslash that is not a recognized escape is a per-line error, never a silent company name; a name keeps its backslashes', () => {
  const parsed = parseCompanyInput([
    'https\\://www\\.linkedin\\.com/in/ja\\ne-doe/',
    'https\\:/x',
    'Acme\\Corp Industries'
  ].join('\n'));
  assert.equal(parsed.items.length, 1);
  assert.equal(parsed.items[0].type, 'name');
  assert.equal(parsed.items[0].name, 'Acme\\Corp Industries', 'a backslash in a name is never stripped');
  assert.deepEqual(parsed.invalid.map(i => i.line), [1, 2]);
  assert.match(parsed.invalid[0].reason, /still has backslashes/);
  assert.match(describeInputIssues(parsed)[0], /Line 1 is an address that still has backslashes/);
  assert.equal(readCompanyUrl('https\\://www\\.linkedin\\.com/in/ja\\ne-doe/').kind, 'malformed');
  assert.equal(readCompanyUrl('Acme\\Corp Industries'), null);
});

T('titleCaseSlug', () => {
  assert.equal(titleCaseSlug('postman-platform'), 'Postman Platform');
  assert.equal(titleCaseSlug('freshworks'), 'Freshworks');
});

// ---------------- Bing title parsing ----------------
T('parseProfileTitle: classic SERP title', () => {
  const r = parseProfileTitle('Jane Doe - Chief Technology Officer - Acme Corp | LinkedIn');
  assert.equal(r.name, 'Jane Doe');
  assert.equal(r.designation, 'Chief Technology Officer');
});

T('parseProfileTitle: "Founder & CEO at Acme"', () => {
  const r = parseProfileTitle('John Smith - Founder & CEO at Acme | LinkedIn');
  assert.equal(r.name, 'John Smith');
  assert.equal(r.designation, 'Founder & CEO');
});

T('parseProfileTitle: junk rows rejected', () => {
  assert.equal(parseProfileTitle('1,234 followers - LinkedIn'), null);
  assert.equal(parseProfileTitle('Jane on LinkedIn: Big news!!'), null);
  assert.equal(parseProfileTitle('Sign Up | LinkedIn'), null);
});

T('parseProfileTitle RC4: affiliation-only title → designation empty, not the company', () => {
  const r = parseProfileTitle('John Smith - Acme Corp | LinkedIn');
  assert.ok(r, 'should keep the person');
  assert.equal(r.name, 'John Smith');
  assert.equal(r.designation, '');      // v1.0 put "Acme Corp" here — wrong
});

T('parseProfileTitle RC4: single-segment "Jane Doe CEO at Acme"', () => {
  const r = parseProfileTitle('Jane Doe CEO at Acme | LinkedIn');
  assert.ok(r, 'should parse');
  assert.equal(r.name, 'Jane Doe');
  assert.equal(r.designation, 'CEO');
});

T('parseProfileTitle: title keyword inside 3-part row', () => {
  const r = parseProfileTitle('Sarah Chen - Head of Machine Learning - InMobi | LinkedIn');
  assert.equal(r.name, 'Sarah Chen');
  assert.equal(r.designation, 'Head of Machine Learning');
});

T('extractSizeFromText RC5: snippet size recovery', () => {
  assert.equal(extractSizeFromText('Acme Corp | 5,001-10,000 employees | LinkedIn'), '5,001-10,000 employees');
  assert.equal(extractSizeFromText('...201 to 500 employees worldwide...'), '201-500 employees');
  assert.equal(extractSizeFromText('over 200 employees across offices'), '200 employees');
  assert.equal(extractSizeFromText('no size here'), null);
  assert.equal(extractSizeFromText(''), null);
});

T('linkedinHandle', () => {
  assert.equal(linkedinHandle('https://www.linkedin.com/in/jane-doe-1234/'), 'jane-doe-1234');
  assert.equal(linkedinHandle('https://www.linkedin.com/company/acme/'), null);
});

T('decodeBingUrl: ck/a redirect + passthrough', () => {
  const real = 'https://linkedin.com/in/jane-doe-1234/';
  const b64 = Buffer.from('a1' + Buffer.from(real).toString('base64url').slice(0)).toString('base64url');
  // emulate: strip leading 'a1' after decode — construct like Bing does
  const payload = 'a1' + Buffer.from(real).toString('base64url');
  const url = 'https://www.bing.com/ck/a?!&&p=xx&u=' + payload;
  const dec = decodeBingUrl(url);
  assert.equal(dec, real);
  assert.equal(decodeBingUrl('https://www.linkedin.com/in/direct/'), 'https://www.linkedin.com/in/direct/');
});

T('extractBingResults: profile anchors survive generic-result-heavy Bing markup', () => {
  const profileUrl = 'https://www.linkedin.com/in/asha-shah-123/';
  const wrappedProfileUrl = 'https://www.bing.com/ck/a?u=a1' + Buffer.from(profileUrl).toString('base64url');
  const genericCard = (n) => ({
    querySelector(selector) {
      if (selector === 'h2 a' || selector === 'a[href]') {
        return { innerText: 'Generic result ' + n, href: 'https://example.com/' + n };
      }
      if (selector.indexOf('b_caption') !== -1 || selector === 'p') return { innerText: 'Generic result text' };
      return null;
    }
  });
  let profileCard;
  const profileAnchor = {
    href: wrappedProfileUrl,
    innerText: 'Asha Shah - Chief Technology Officer - Acme Corp | LinkedIn',
    closest() { return profileCard; },
    parentElement: null
  };
  profileCard = {
    innerText: 'Asha Shah - Chief Technology Officer - Acme Corp | LinkedIn',
    querySelector(selector) {
      if (selector === 'h2 a' || selector === 'h2') return profileAnchor;
      return null;
    }
  };
  const fakeDocument = {
    title: 'Bing results',
    body: { innerText: 'Search results', innerHTML: '' },
    querySelector(selector) { return selector === '#b_results' ? {} : null; },
    querySelectorAll(selector) {
      if (selector === '#b_results li.b_algo') return [genericCard(1), genericCard(2), genericCard(3)];
      if (selector === 'a[href]') return [profileAnchor];
      return [];
    }
  };
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const oldDocument = globalThis.document;
  const hadLocation = Object.prototype.hasOwnProperty.call(globalThis, 'location');
  const oldLocation = globalThis.location;
  globalThis.document = fakeDocument;
  globalThis.location = { href: 'https://www.bing.com/search?q=acme' };
  try {
    const out = extractBingResults();
    assert.equal(out.standardResultCount, 3);
    assert.equal(out.profileResultCount, 1);
    assert.ok(out.results.some(result => result.url === profileUrl));
  } finally {
    if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
    if (hadLocation) globalThis.location = oldLocation; else delete globalThis.location;
  }
});

// ---------------- company matching (anti-bleed) ----------------
T('companyMatch: matches tokens, ignores filler', () => {
  assert.equal(companyMatch('CTO at Acme Corp Ltd | LinkedIn', 'Acme Corp'), true);
  assert.equal(companyMatch('CTO at Beta Corp | LinkedIn', 'Acme Corp'), false);
  assert.equal(companyMatch('Jane Doe - CEO - Zoho | LinkedIn', 'Zoho'), true);
  assert.equal(companyMatch('engineer at Zoho Corporation', 'Zoho'), true);
  assert.equal(companyMatch('random text', 'Zoho'), false);
});

// ---- name-mode resolution fixes (v1.2) ----
T('looseResolveMatch: legal name vs short LinkedIn title (the v1.1 killer case)', () => {
  // "Zoho Corporation" typed; LinkedIn page titled "Zoho | LinkedIn"
  assert.equal(looseResolveMatch('Zoho | LinkedIn', 'Zoho - software company', 'zoho', 'Zoho Corporation'), 1);
  assert.ok(looseResolveMatch('Zoho | LinkedIn', '', 'zoho', 'Zoho Corporation') >= 1);
});

T('looseResolveMatch: strong and reject tiers', () => {
  assert.equal(looseResolveMatch('Freshworks | LinkedIn', 'SaaS company', 'freshworks', 'Freshworks'), 2);
  assert.equal(looseResolveMatch('Tata Consultancy Services | LinkedIn', '', 'tata-consultancy-services', 'Tata Consultancy Services'), 2);
  assert.equal(looseResolveMatch('Unrelated Page', 'nothing here', 'unrelated', 'Zoho Corporation'), 0);
});

T('kebabName + overlapTokens + slugScore', () => {
  assert.equal(kebabName('Tata Consultancy Services'), 'tata-consultancy-services');
  assert.equal(kebabName('R&D & Innovation Co.'), 'r-and-d-and-innovation-co');
  assert.equal(overlapTokens('Zoho', 'zoho corporation pvt ltd'), 1);
  assert.equal(overlapTokens('Unrelated Corp', 'Zoho Corporation'), 0);
  assert.equal(slugScore('freshworks', 'Freshworks'), 3);
  assert.equal(slugScore('tata-consultancy-services', 'Tata Consultancy Services'), 9);
});

T('companyMatchPartial: recall fallback for unresolved names', () => {
  // profile says "at Zoho", typed name was "Zoho Corporation"
  assert.equal(companyMatchPartial('CEO at Zoho | LinkedIn', 'Zoho Corporation'), true);
  assert.equal(companyMatchPartial('CTO at Freshworks Inc', 'Freshworks'), true);
  assert.equal(companyMatchPartial('random engineer', 'Zoho Corporation'), false);
  // legal suffixes are FILLER — "Zoho" and "Zoho Corporation" are the same company
  assert.equal(companyMatch('CEO at Zoho | LinkedIn', 'Zoho Corporation'), true);
  // strict matcher still rejects a DIFFERENT company
  assert.equal(companyMatch('CTO at Zylker | LinkedIn', 'Zoho Corporation'), false);
  // the real-world v1.1 killer: typed "X Technologies", page titled "X"
  assert.equal(companyMatch('Nuclearis | LinkedIn', 'Nuclearis Technologies'), true);
  assert.equal(companyMatch('Sr Dev at Paytm Pvt Ltd', 'Paytm'), true);
});

// ---------------- designation engine ----------------
T('classifyDesignation priorities', () => {
  const ceo = classifyDesignation('Founder & CEO');
  assert.equal(ceo.cat, 'C-Suite');
  assert.equal(ceo.pri, 1);
  const cto = classifyDesignation('Chief Technology Officer');
  assert.equal(cto.pri, 1);
  const vpEng = classifyDesignation('VP of Engineering');
  assert.equal(vpEng.cat, 'Engineering');
  assert.equal(vpEng.pri, 2);
  const ai = classifyDesignation('Head of Artificial Intelligence');
  assert.equal(ai.cat, 'AI & Automation');
  const pm = classifyDesignation('Product Manager');
  assert.equal(pm.pri, 4);
  assert.ok(classifyDesignation('Coffee taste tester').sc >= 0);
});

T('seniorityBonus', () => {
  assert.ok(seniorityBonus('Chief Technology Officer') > seniorityBonus('Engineer'));
});

// ---------------- emails ----------------
T('domainFromWebsite', () => {
  assert.equal(domainFromWebsite('https://www.acme.io/products'), 'acme.io');
  assert.equal(domainFromWebsite('acme.io'), 'acme.io');
  assert.equal(domainFromWebsite('https://gmail.com'), null);
  assert.equal(domainFromWebsite('not a url'), null);
});

T('emailFor patterns + flag', () => {
  const e = emailFor('José García', 'acme.io');
  assert.equal(e.email, 'jose.garcia@acme.io');
  assert.match(e.status, /estimated/);
  assert.ok(e.alternates.includes('jgarcia@acme.io'));
  assert.equal(emailFor('Jane', null), null);
});

T('official leadership source: accepts explicit current role only on company domain', () => {
  const lead = officialLeadershipCandidate({
    title: 'Asha Shah - Chief Technology Officer - Acme Corp leadership team',
    snippet: 'Meet the Acme leadership team.',
    url: 'https://www.acme.example/leadership'
  }, 'https://acme.example', 'Acme Corp');
  assert.ok(lead);
  assert.equal(lead.name, 'Asha Shah');
  assert.equal(lead.designation, 'Chief Technology Officer');
  assert.equal(lead.evidenceUrl, 'https://www.acme.example/leadership');
  assert.equal(officialLeadershipCandidate({
    title: 'Asha Shah - Former Chief Technology Officer - Acme Corp',
    snippet: '', url: 'https://acme.example/news'
  }, 'https://acme.example', 'Acme Corp'), null);
  assert.equal(officialLeadershipCandidate({
    title: 'Asha Shah - Chief Technology Officer - Acme Corp',
    snippet: 'Acme Corp leadership team', url: 'https://lookalike.example/leadership'
  }, 'https://acme.example', 'Acme Corp'), null);
  assert.equal(officialLeadershipCandidate({
    title: 'Asha Shah - Chief Technology Officer - Acme Corp',
    snippet: 'Acme Corp announced this appointment in 2018.',
    url: 'https://acme.example/news/asha-shah-appointment'
  }, 'https://acme.example', 'Acme Corp'), null);
  assert.equal(officialLeadershipCandidate({
    title: 'Asha Shah - Chief Technology Officer - Acme Corp leadership team',
    snippet: 'Acme Corp leadership team',
    url: 'https://acme.example/press-releases/2018/asha-shah'
  }, 'https://acme.example', 'Acme Corp'), null);
  assert.equal(officialLeadershipCandidate({
    title: 'Bina Lee - Chief Technology Officer - Beta Division leadership team',
    snippet: 'Beta Division leadership team', url: 'https://acme.example/leadership'
  }, 'https://acme.example', 'Acme Corp'), null);
  assert.equal(officialLeadershipCandidate({
    title: 'Asha Shah - Chief Technology Officer - Acme Corp leadership team',
    snippet: '', url: 'ftp://acme.example/leadership'
  }, 'https://acme.example', 'Acme Corp'), null);
  assert.equal(officialLeadershipCandidate({
    title: 'Charlie Bell - Vice President, Engineer - Microsoft - Acme Board of Directors',
    snippet: 'Acme Board of Directors', url: 'https://acme.example/board-of-directors'
  }, 'https://acme.example', 'Acme'), null);
  const legalVariant = officialLeadershipCandidate({
    title: 'Asha Shah - Chief Technology Officer - Godrej Industries leadership team',
    snippet: 'Godrej Industries leadership team', url: 'https://godrej.example/leadership'
  }, 'https://godrej.example', 'Godrej Industries Group');
  assert.equal(legalVariant.name, 'Asha Shah');
});

T('inferWebsiteFromSerp: company homepage, not directories or lookalikes', () => {
  const serp = [
    { title: 'Twilio - Wikipedia', url: 'https://en.wikipedia.org/wiki/Twilio' },
    { title: 'Conversational AI and APIs | Twilio', url: 'https://www.twilio.com/en-us' },
    { title: 'Twilio login', url: 'https://login.twilio.com/' }
  ];
  const site = inferWebsiteFromSerp(serp, 'Twilio');
  assert.equal(site.url, 'https://twilio.com/');
  assert.equal(site.host, 'twilio.com');
  assert.equal(inferWebsiteFromSerp([{ title: 'Twilio', url: 'https://www.linkedin.com/company/twilio/' }], 'Twilio'), null);
  assert.equal(inferWebsiteFromSerp([{ title: 'Twilio', url: 'https://twilio-login.example/phish' }], 'Twilio'), null);
  assert.equal(inferWebsiteFromSerp([{ title: 'Acme Corp', url: 'https://www.acme.com/' }], 'Acme Corp').host, 'acme.com');
});

T('inferWebsiteFromSerp: prefers the specific company domain', () => {
  const site = inferWebsiteFromSerp([
    { title: 'Godrej', url: 'https://godrej.com/' },
    { title: 'Godrej Industries', url: 'https://godrejindustries.com/' }
  ], 'Godrej Industries Group');
  assert.equal(site.host, 'godrejindustries.com');
});

T('websiteCandidates/domainMatchesCompany: Indian company domains', () => {
  assert.deepEqual(websiteCandidates('Jio-bp').slice(0, 2), ['https://jiobp.com/', 'https://jio.com/']);
  assert.ok(websiteCandidates('SUN PHARMA').includes('https://sunpharma.com/'));
  assert.ok(websiteCandidates('Godrej Industries Group').includes('https://godrejindustries.com/'));
  assert.equal(domainMatchesCompany('sunpharma.com', 'SUN PHARMA'), true);
  assert.equal(domainMatchesCompany('jiobp.com', 'Jio-bp'), true);
  assert.equal(domainMatchesCompany('godrej.com', 'Godrej Industries Group'), false);
  assert.equal(domainMatchesCompany('godrejindustries.com', 'Godrej Industries Group'), true);
  assert.equal(domainMatchesCompany('redingtongroup.com', 'Redington'), true);
});

T('officialPageCandidate: legal-name domain trust and homepage leadership cards', () => {
  const sun = officialPageCandidate({
    name: 'DILIP SHANGHVI', role: 'Executive Chairman', section: 'Board of Directors',
    pageTitle: 'Board of Directors | Sun Pharmaceutical Industries Limited',
    url: 'https://sunpharma.com/board-of-directors', evidence: 'DILIP SHANGHVI Executive Chairman'
  }, 'https://sunpharma.com/', 'SUN PHARMA');
  assert.ok(sun);
  assert.equal(sun.designation, 'Executive Chairman');
  const welspun = officialPageCandidate({
    name: 'BALKRISHAN GOENKA', role: 'Chairman, Welspun World', section: 'Awards & Recognitions',
    pageTitle: 'Globally recognized leaders in Home Textiles and Line Pipes',
    url: 'https://www.welspun.com/',
    evidence: 'OUR LEADERSHIP Who Leads The Way Towards Excellence BALKRISHAN GOENKA Chairman, Welspun World'
  }, 'https://www.welspun.com/', 'Welspun World');
  assert.ok(welspun);
  assert.equal(officialPageCandidate({
    name: 'Charlie Bell', role: 'Executive Vice President, Engineer, Microsoft',
    section: 'Board of Directors', pageTitle: 'Twilio Leadership Team | Twilio',
    url: 'https://www.twilio.com/en-us/company/leadership', evidence: ''
  }, 'https://www.twilio.com/', 'Twilio'), null);
});

T('officialPageCandidate: keeps a profile link found on the company page, never claims it verified', () => {
  const sun = officialPageCandidate({
    name: 'DILIP SHANGHVI', role: 'Executive Chairman', section: 'Board of Directors',
    pageTitle: 'Board of Directors | Sun Pharmaceutical Industries Limited',
    url: 'https://sunpharma.com/board-of-directors', evidence: 'DILIP SHANGHVI Executive Chairman',
    profileUrl: 'https://www.linkedin.com/in/dilip-shanghvi/?trk=footer'
  }, 'https://sunpharma.com/', 'SUN PHARMA');
  assert.ok(sun);
  assert.equal(sun.profileUrl, 'https://www.linkedin.com/in/dilip-shanghvi/');
  assert.equal(sun.sourceType, 'official', 'role evidence stays official');

  const companyPage = officialPageCandidate({
    name: 'DILIP SHANGHVI', role: 'Executive Chairman', section: 'Board of Directors',
    pageTitle: 'Board of Directors | Sun Pharmaceutical Industries Limited',
    url: 'https://sunpharma.com/board-of-directors', evidence: 'DILIP SHANGHVI Executive Chairman',
    profileUrl: 'https://www.linkedin.com/company/sun-pharma/'
  }, 'https://sunpharma.com/', 'SUN PHARMA');
  assert.equal(companyPage.profileUrl, '', 'a company page is never a person profile');

  const none = officialPageCandidate({
    name: 'DILIP SHANGHVI', role: 'Executive Chairman', section: 'Board of Directors',
    pageTitle: 'Board of Directors | Sun Pharmaceutical Industries Limited',
    url: 'https://sunpharma.com/board-of-directors', evidence: 'DILIP SHANGHVI Executive Chairman'
  }, 'https://sunpharma.com/', 'SUN PHARMA');
  assert.equal(none.profileUrl, '');
});

T('a company-page profile link reaches the CSV LINKEDIN_URL cell', () => {
  const v = officialPageCandidate({
    name: 'Asha Shah', role: 'Chief Technology Officer', section: 'Leadership',
    pageTitle: 'Leadership | Acme Corp', url: 'https://example.com/leadership',
    evidence: 'Asha Shah Chief Technology Officer',
    profileUrl: 'https://www.linkedin.com/in/asha-shah/'
  }, 'https://example.com/', 'Acme Corp');
  assert.ok(v && v.profileUrl);
  const csv = buildCSV([{
    name: 'Acme Corp', website: 'https://example.com',
    people: [{ ...v, url: v.profileUrl, urlVerified: false, currentEmployer: 'official' }]
  }]);
  const cells = csv.trim().split('\r\n')[1].split(',');
  assert.equal(cells[cells.length - 1], 'https://www.linkedin.com/in/asha-shah/');
  assert.equal(cells[0], 'Asha');
});

T('resolveTargets: only people with no URL, capped and de-duplicated', () => {
  const people = [
    { name: 'Asha Shah', url: 'https://www.linkedin.com/in/asha-shah/' },
    { name: 'Ravi Menon', url: '' },
    { name: 'ravi menon', url: '' },
    { name: 'Priya Kumar' },
    { name: '', url: '' },
    { name: 'Sam Lee', url: '' },
    { name: 'Nina Rao', url: '' }
  ];
  const out = resolveTargets(people, 3);
  assert.equal(out.length, 3);
  assert.deepEqual(out.map(p => p.name), ['Ravi Menon', 'Priya Kumar', 'Sam Lee']);
  assert.equal(resolveTargets(people, 0).length, 0);
  assert.equal(resolveTargets(people, 99).length, 4, 'capped at ten, and one duplicate name');
});

T('companyFactsFromPage: size, industry, HQ, country and LinkedIn URL', () => {
  const red = companyFactsFromPage({
    title: 'Redington Board of Directors | Leadership & Governance',
    description: 'Redington Group is a global IT services and technology solution provider.',
    text: 'Redington Group has over 5,000 employees. Registered office: Chennai, India.',
    linkedinUrl: 'https://www.linkedin.com/company/redington/?trk=footer'
  });
  assert.equal(red.employees, '5,000+ employees');
  assert.equal(red.industry, 'IT Services');
  assert.equal(red.hq, 'Chennai, India');
  assert.equal(red.country, 'India');
  assert.equal(red.linkedinUrl, 'https://www.linkedin.com/company/redington/');
  const lup = companyFactsFromPage({
    title: 'Our Leadership Team | Lupin Global Pharmaceuticals',
    text: 'Lupin has over 20,000 employees worldwide.',
    structured: {
      numberOfEmployees: { value: 20000, maxValue: 50000 },
      industry: 'Pharmaceuticals',
      address: { addressLocality: 'Mumbai', addressRegion: 'Maharashtra', addressCountry: 'IN' },
      sameAs: ['https://www.linkedin.com/company/lupin/']
    }
  });
  assert.equal(lup.employees, '20,000–50,000 employees');
  assert.equal(lup.industry, 'Pharmaceuticals');
  assert.equal(lup.hq, 'Mumbai, Maharashtra, India');
  assert.equal(lup.linkedinUrl, 'https://www.linkedin.com/company/lupin/');
  assert.equal(companyFactsFromPage({ text: 'Welspun has 40000+ employees.' }).employees, '40,000+ employees');
  // Never invent a "+" the source did not print.
  assert.equal(companyFactsFromPage({ text: 'The company employs 500 employees.' }).employees, '500 employees');
  assert.equal(companyFactsFromPage({ text: 'About 1,200 people work here.' }).employees, '1,200 employees');
  assert.equal(companyFactsFromPage({ text: 'A renewable energy company.' }).industry, 'Renewable Energy');
  const timeline = companyFactsFromPage({ text: 'Registered office: Chennai 2021 The acquisition of Brightstar in Turkey' });
  assert.ok(!/acquisition/i.test(timeline.hq));
  // A prose address is cut at the country it names, never left as a street fragment.
  const prose = companyFactsFromPage({ text: 'Registered office: Lupin Limited, 3rd Floor, Kalpataru Inspire, Off Western Express Highway, Mumbai 400055, India.' });
  assert.ok(/India$/.test(prose.hq), 'hq should end with the named country: ' + prose.hq);
  assert.equal(prose.country, 'India');
  // A cut-off address loses its dangling preposition instead of reporting "Off".
  const cut = companyFactsFromPage({ text: 'Registered office: Lupin Limited, 3rd Floor, Kalpataru Inspire, Off' });
  assert.equal(cut.hq, 'Lupin Limited, 3rd Floor, Kalpataru Inspire');
  // A legal name after "Registered office:" is not an address.
  assert.equal(companyFactsFromPage({ text: 'Registered office: Sun Pharmaceutical Industries Ltd' }).hq, '');
});

T('officialPageCandidate: leadership yes, external board role and lookalike no', () => {
  const site = 'https://acme.example';
  const lead = officialPageCandidate({
    name: 'Asha Shah', role: 'Chief Technology Officer',
    section: 'Acme Leadership team', pageTitle: 'Acme Leadership Team | Acme',
    url: 'https://acme.example/leadership', evidence: 'Asha Shah Chief Technology Officer'
  }, site, 'Acme');
  assert.ok(lead);
  assert.equal(lead.evidenceUrl, 'https://acme.example/leadership');
  assert.equal(lead.sourceType, 'official');
  assert.equal(officialPageCandidate({
    name: 'Charlie Bell', role: 'Executive Vice President, Engineer, Microsoft',
    section: 'Acme Board of Directors', pageTitle: 'Acme Leadership Team | Acme',
    url: 'https://acme.example/leadership', evidence: ''
  }, site, 'Acme'), null);
  assert.equal(officialPageCandidate({
    name: 'Asha Shah', role: 'Former Chief Technology Officer',
    section: 'Acme Leadership team', pageTitle: 'Acme Leadership',
    url: 'https://acme.example/leadership', evidence: ''
  }, site, 'Acme'), null);
  assert.equal(officialPageCandidate({
    name: 'Asha Shah', role: 'Chief Technology Officer',
    section: 'Acme Leadership team', pageTitle: 'Acme Leadership',
    url: 'https://acme.example.evil.com/leadership', evidence: ''
  }, site, 'Acme'), null);
  assert.equal(officialPageCandidate({
    name: 'Acme Corp', role: 'Chief Executive Officer',
    section: 'Acme Leadership team', pageTitle: 'Acme Leadership',
    url: 'https://acme.example/leadership', evidence: ''
  }, site, 'Acme'), null);
});

T('classifyOutcome: blocked, error, no profiles, rejected and found are distinct', () => {
  const base = {
    queryCount: 2, rawResultCount: 10, profileResultCount: 3, acceptedCount: 0,
    rejected: { wrong_company: 3 }, sourceStates: {}, queries: ['q1']
  };
  assert.equal(classifyOutcome(1, base).outcome, 'people_found');
  assert.equal(classifyOutcome(0, { ...base, sourceStates: { 'bing-captcha': 1 } }).outcome, 'search_blocked');
  assert.equal(classifyOutcome(0, { ...base, sourceStates: { 'bing-extractor-error': 1 } }).outcome, 'search_error');
  assert.equal(classifyOutcome(0, { ...base, profileResultCount: 0, official: { used: true, blocked: 1 } }).outcome, 'source_blocked');
  assert.equal(classifyOutcome(0, { ...base, profileResultCount: 0, official: { used: true, pages: 2, errors: 2 } }).outcome, 'source_error');
  assert.equal(classifyOutcome(0, { ...base, profileResultCount: 0, official: { used: true, pages: 3, candidates: 2 } }).outcome, 'no_profile_results');
  assert.equal(classifyOutcome(0, { ...base, acceptedCount: 0 }).outcome, 'candidates_rejected');
  assert.equal(classifyOutcome(0, { ...base, acceptedCount: 1 }).outcome, 'no_public_match');
  assert.match(classifyOutcome(0, base).detail, /last query: q1/);
});

T('extractOfficialLeadership: heading pairs and section boundaries', () => {
  const el = (tagName, innerText, extra) => Object.assign({ tagName, innerText, nextElementSibling: null, parentElement: null }, extra || {});
  const ceoName = el('H3', 'Khozema Shipchandler');
  const ceoRole = el('H4', 'Chief Executive Officer');
  const extName = el('H3', 'Charlie Bell');
  const extRole = el('H4', 'Executive Vice President, Engineer, Microsoft');
  ceoName.parentElement = { innerText: 'Khozema Shipchandler Chief Executive Officer' };
  extName.parentElement = { innerText: 'Charlie Bell Executive Vice President, Engineer, Microsoft' };
  const heads = [
    el('H1', 'Meet our team'), el('H2', 'Acme Leadership team'), ceoName, ceoRole,
    el('H2', 'Acme Board of Directors'), extName, extRole
  ];
  const fakeDocument = {
    title: 'Acme Leadership Team & Board of Directors | Acme',
    body: { innerText: 'Acme leadership team' },
    querySelectorAll(selector) {
      if (selector === 'h1,h2,h3,h4,h5') return heads;
      if (selector === 'script[type="application/ld+json"]') return [];
      if (selector === 'a[href]') return [{
        href: 'https://acme.example/leadership', innerText: 'Leadership', getAttribute() { return ''; }
      }];
      return [];
    }
  };
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const oldDocument = globalThis.document;
  const hadLocation = Object.prototype.hasOwnProperty.call(globalThis, 'location');
  const oldLocation = globalThis.location;
  globalThis.document = fakeDocument;
  globalThis.location = { href: 'https://acme.example/leadership', hostname: 'acme.example' };
  try {
    const out = extractOfficialLeadership();
    assert.equal(out.blocked, false);
    assert.equal(out.candidates.length, 2);
    assert.equal(out.candidates[0].name, 'Khozema Shipchandler');
    assert.equal(out.candidates[0].section, 'Acme Leadership team');
    assert.equal(out.candidates[1].section, 'Acme Board of Directors');
    assert.ok(out.links.some(link => /leadership/.test(link.url)));
  } finally {
    if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
    if (hadLocation) globalThis.location = oldLocation; else delete globalThis.location;
  }
});

T('extractLinkedInCompany: Cloudflare challenge is not a company', () => {
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const oldDocument = globalThis.document;
  globalThis.document = {
    title: 'Just a moment...',
    body: { innerText: 'Performing security verification' },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
  try {
    const out = extractLinkedInCompany();
    assert.equal(out.found, false);
    assert.equal(out.authwall, true);
    assert.equal(out.blocked, true);
    assert.equal(out.name, '');
  } finally {
    if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
  }
});

T('extractLinkedInCompany: Join LinkedIn authwall is not a company', () => {
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const oldDocument = globalThis.document;
  globalThis.document = {
    title: 'Join LinkedIn',
    body: { innerText: 'Join LinkedIn to see who you know' },
    querySelector() { return null; },
    querySelectorAll() { return []; }
  };
  try {
    const out = extractLinkedInCompany();
    assert.equal(out.found, false);
    assert.equal(out.authwall, true);
    assert.equal(out.name, '');
  } finally {
    if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
  }
});

T('extractBingResults: redirect/direct duplicates and non-person paths', () => {
  const profile = 'https://www.linkedin.com/in/asha/';
  const anchors = [
    { href: profile + '?trk=public_profile', innerText: 'Asha Shah - CTO - Acme | LinkedIn', closest() { return null; }, parentElement: null },
    { href: profile, innerText: 'Asha Shah - CTO - Acme | LinkedIn', closest() { return null; }, parentElement: null },
    { href: 'https://www.linkedin.com/in/dir/people/', innerText: 'Directory', closest() { return null; }, parentElement: null },
    { href: 'https://www.linkedin.com/in/groups/x/', innerText: 'Group', closest() { return null; }, parentElement: null },
    { href: 'https://www.linkedin.com/in/topic/x/', innerText: 'Topic', closest() { return null; }, parentElement: null }
  ];
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const oldDocument = globalThis.document;
  const hadLocation = Object.prototype.hasOwnProperty.call(globalThis, 'location');
  const oldLocation = globalThis.location;
  globalThis.document = {
    title: 'Bing results',
    body: { innerText: 'Search results', innerHTML: '' },
    querySelector(selector) { return selector === '#b_results' ? {} : null; },
    querySelectorAll(selector) {
      if (selector === '#b_results li.b_algo') return [];
      if (selector === 'a[href]') return anchors;
      return [];
    }
  };
  globalThis.location = { href: 'https://www.bing.com/search?q=acme' };
  try {
    const out = extractBingResults();
    assert.equal(out.profileResultCount, 1);
    assert.equal(out.results.length, 1);
    assert.equal(out.results[0].url, profile);
  } finally {
    if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
    if (hadLocation) globalThis.location = oldLocation; else delete globalThis.location;
  }
});

T('extractBingResults: consent, captcha and no-results are distinct', () => {
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const oldDocument = globalThis.document;
  const hadLocation = Object.prototype.hasOwnProperty.call(globalThis, 'location');
  const oldLocation = globalThis.location;
  const fake = (title, bodyText, html, hasResults) => ({
    title,
    body: { innerText: bodyText, innerHTML: html || '' },
    querySelector(selector) {
      if (selector === '#b_results') return hasResults ? {} : null;
      if (selector === 'form[action*="/search"]') return null;
      return null;
    },
    querySelectorAll() { return []; }
  });
  globalThis.location = { href: 'https://www.bing.com/search?q=x' };
  try {
    globalThis.document = fake('Before you continue to Bing', 'Before you continue to Bing', '', false);
    assert.equal(extractBingResults().consent, true);
    globalThis.document = fake('Verify you are human', 'Please verify you are human', '', false);
    assert.equal(extractBingResults().captcha, true);
    globalThis.document = fake('Search', 'No results', '<div class="b_no">There are no results for x</div>', true);
    assert.equal(extractBingResults().noResults, true);
  } finally {
    if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
    if (hadLocation) globalThis.location = oldLocation; else delete globalThis.location;
  }
});

// ---------------- AI JSON plumbing ----------------
T('extractJson from noisy reply', () => {
  const txt = 'Here you go:\n```json\n{"company":{"industry":"IT"},"people":[{"name":"A"}]}\n```';
  const j = JSON.parse(extractJson(txt));
  assert.equal(j.company.industry, 'IT');
  assert.equal(j.people.length, 1);
});

T('assertSafeUrl rejects private/localhost, allows https', () => {
  assert.throws(() => assertSafeUrl('http://localhost:8080/v1'));
  assert.throws(() => assertSafeUrl('http://127.0.0.1:11434/v1'));
  assert.throws(() => assertSafeUrl('http://192.168.1.10/v1'));
  assert.throws(() => assertSafeUrl('http://169.254.169.254/v1'));
  assert.throws(() => assertSafeUrl('file:///etc/passwd'));
  assert.equal(assertSafeUrl('https://api.groq.com/openai/v1/chat/completions').startsWith('https://'), true);
  assert.equal(assertSafeUrl('http://api.example.com/v1').startsWith('http://'), true);
});

// ---------------- exports ----------------
T('cell strips tabs/newlines', () => {
  assert.equal(cell('A\tB\nC'), 'A B C');
});

T('cell prevents spreadsheet formula injection', () => {
  assert.equal(cell('=HYPERLINK("https://bad.example")'), '=HYPERLINK("https://bad.example")');
  assert.equal(exportCell('=HYPERLINK("https://bad.example")'), "'=HYPERLINK(\"https://bad.example\")");
  assert.equal(exportCell('+SUM(1,1)'), "'+SUM(1,1)");
  assert.equal(exportCell('Plain text'), 'Plain text');
});

T('splitProspectName: keeps global name tokens without guessing', () => {
  assert.deepEqual(splitProspectName('Jane Doe'), { firstName: 'Jane', lastName: 'Doe' });
  assert.deepEqual(splitProspectName('Ana María de la Cruz'), { firstName: 'Ana', lastName: 'María de la Cruz' });
  assert.deepEqual(splitProspectName('Dr. Jean-Claude Van Damme'), { firstName: 'Jean-Claude', lastName: 'Van Damme' });
  assert.deepEqual(splitProspectName('Dr. Jane Doe, PhD'), { firstName: 'Jane', lastName: 'Doe' });
  assert.deepEqual(splitProspectName('Cher'), { firstName: 'Cher', lastName: '' });
  assert.deepEqual(splitProspectName('Doe, Jane'), { firstName: '', lastName: '' });
  assert.deepEqual(splitProspectName(null), { firstName: '', lastName: '' });
});

T('buildCSV: default is the exact 10-column CRM contract, and nothing else', () => {
  const comps = [{
    name: 'Acme Corp', country: 'India', size: '201-500 employees',
    industry: 'Software Development', website: 'https://www.acme.example/about',
    url: 'https://www.linkedin.com/company/acme/',
    people: [
      { name: 'Jane Doe', designation: 'Chief Technology Officer', url: 'https://www.linkedin.com/in/jane/', urlVerified: true, currentEmployer: 'current', pri: 1, score: 110, priority: 'P1', email: 'jane.doe@acme.io', emailStatus: 'estimated — unverified' },
      { name: 'Bob Lee', designation: 'Head of Product', url: '', urlVerified: false, pri: 2, score: 90, priority: 'P2' }
    ]
  }, {
    name: 'Empty Co', people: [], url: ''
  }];
  const csv = buildCSV(comps);
  const lines = csv.replace(/\r\n$/, '').split('\r\n');
  assert.deepEqual(CRM_EXPORT_HEADERS, CRM_EXPORT_CONTRACT);
  assert.deepEqual(lines[0].split(','), CRM_EXPORT_CONTRACT);
  assert.equal(lines.length, 3); // header + accepted people; no fake review prospect
  const jane = lines[1].split(',');
  assert.deepEqual(jane, [
    'Jane', 'Doe', 'Chief Technology Officer', 'jane.doe@acme.io', 'Acme Corp',
    '201-500 employees', 'India', 'Software Development', 'acme.example',
    'https://www.linkedin.com/in/jane/'
  ]);
  const bob = lines[2].split(',');
  assert.equal(bob[0], 'Bob');
  assert.equal(bob[1], 'Lee');
  assert.equal(bob[3], '');
  assert.equal(bob[9], '');
});

T('CSV format: RFC 4180 round-trip, no column shift', () => {
  // Minimal RFC 4180 reader — the point is to prove Excel would parse the same
  // fields we intended, including commas, quotes and Unicode inside a value.
  const parse = (text) => {
    const rows = []; let row = []; let cell = ''; let quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === ',') { row.push(cell); cell = ''; }
      else if (ch === '\r') { /* ignore */ }
      else if (ch === '\n') { row.push(cell); rows.push(row); row = []; cell = ''; }
      else cell += ch;
    }
    if (cell || row.length) { row.push(cell); rows.push(row); }
    return rows;
  };

  const comps = [{
    name: 'Godrej, Industries "Group"', website: 'https://www.godrejindustries.com',
    size: '10,001+ employees', country: 'India', industry: 'Holding Companies',
    hq: 'Mumbai, Maharashtra, India', url: 'https://www.linkedin.com/company/godrej-industries/',
    people: [
      { name: 'Aasif Malbari', designation: 'Managing Director & CEO, Godrej Consumer Products', email: 'aasif@x.com', emailStatus: 'estimated — unverified', url: 'https://in.linkedin.com/in/Aasif-Malbari/?trk=x', currentEmployer: 'current', priority: 'P1', verification: 'Verified LinkedIn profile', evidenceUrl: 'https://godrejindustries.com/leadership', sourceType: 'linkedin', linkedinSource: 'search' },
      { name: 'José García', designation: 'Head of AI, Europe', email: '', currentEmployer: 'official', priority: 'P2', sourceType: 'official', evidenceUrl: 'https://x.com/team' }
    ]
  }];

  const rows = parse(buildCSV(comps));
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0], CRM_EXPORT_HEADERS);
  for (const r of rows.slice(1)) assert.equal(r.length, 10, 'every row has exactly ten cells');
  assert.equal(rows[1][2], 'Managing Director & CEO, Godrej Consumer Products', 'comma stays inside DESIGNATION');
  assert.equal(rows[1][4], 'Godrej, Industries "Group"', 'quotes survive');
  assert.equal(rows[1][5], '10,001+ employees');
  assert.equal(rows[1][9], 'https://www.linkedin.com/in/aasif-malbari/', 'canonical profile, tracking removed');
  assert.equal(rows[2][0], 'José');
  assert.equal(rows[2][3], '', 'blank email stays blank');
});

T('countryFromSerp: needs the same country twice, in results that name the company', () => {
  const two = [
    { title: 'Welspun World | Mumbai', snippet: 'Welspun World, Mumbai, India. Textiles.' },
    { title: 'Welspun — About', snippet: 'Headquartered in Mumbai, India' }
  ];
  assert.equal(countryFromSerp(two, 'Welspun World'), 'India');
  assert.equal(countryFromSerp([{ title: 'Acme', snippet: 'India' }], 'Acme'), '', 'one mention is not enough');
  assert.equal(countryFromSerp([
    { title: 'Acme', snippet: 'expands to the US' },
    { title: 'Acme', snippet: 'opens an office in India' }
  ], 'Acme'), '', 'a split vote stays blank');
  assert.equal(countryFromSerp([
    { title: 'Other Co', snippet: 'India, India' },
    { title: 'Other Co', snippet: 'India' }
  ], 'Acme'), '', 'ignores results that do not name the company');
});

T('profile lookup is opt-in so a run never spends Bing quota by default', () => {
  assert.equal(DEFAULT_SETTINGS.resolveProfiles, false);
  assert.equal(DEFAULT_SETTINGS.maxResolvePerCompany, 6, 'still bounded when enabled');
});

T('fillMissing: "Not Found" only when the toggle is on', () => {
  const comps = [{ name: 'Acme', website: 'https://acme.com', country: 'India',
    people: [{ name: 'Asha Shah', designation: 'CTO', currentEmployer: 'current' }] }];
  const plain = buildCSV(comps).split('\r\n')[1].split(',');
  assert.equal(plain[3], '', 'email stays blank by default');
  assert.equal(plain[9], '', 'LinkedIn stays blank by default');
  const filled = buildCSV(comps, { fillMissing: true }).split('\r\n')[1].split(',');
  assert.equal(filled[3], 'Not Found');
  assert.equal(filled[5], 'Not Found');
  assert.equal(filled[9], 'Not Found');
  assert.equal(filled[2], 'CTO', 'a real value is never replaced');
  assert.equal(filled[6], 'India');
  assert.equal(filled[8], 'acme.com');
});

T('exportRowCount: past-role rows are not counted, so an empty export is refused', () => {
  const comps = [{ name: 'Acme', people: [
    { name: 'Asha Shah', designation: 'CTO', currentEmployer: 'current' },
    { name: 'Bob Ray', designation: 'Former CEO', currentEmployer: 'review-past' }
  ] }];
  assert.equal(exportRowCount(comps), 1);
  assert.equal(exportRowCount([{ name: 'X', people: [{ name: 'A B', designation: 'CEO', currentEmployer: 'review-past' }] }]), 0);
  assert.equal(exportRowCount([]), 0);
});

T('the export has one format only: no full-field or TSV writer exists any more', () => {
  const parse = fs.readFileSync(new URL('../lib/parse.js', import.meta.url), 'utf8');
  const records = fs.readFileSync(new URL('../lib/records.js', import.meta.url), 'utf8');
  for (const page of ['popup.html', 'popup.js', 'results.html', 'results.js', 'sidepanel.html', 'sidepanel.js']) {
    const src = fs.readFileSync(new URL('../' + page, import.meta.url), 'utf8');
    assert.equal(/buildTSV|recordsToTSV|FULL_EXPORT_HEADERS|full:\s*true/i.test(src), false,
      page + ' still offers a second export format');
    assert.equal(/data-f="[^"]*">[^<]*\bTSV\b/i.test(src), false, page + ' still mentions TSV');
  }
  assert.equal(/export function buildTSV/.test(parse), false);
  assert.equal(/export const FULL_EXPORT_HEADERS/.test(parse), false);
  assert.equal(/export function recordsToTSV/.test(records), false);
  // Even a caller that asks for the old option gets the 10-column contract.
  assert.equal(buildCSV([{ name: 'Acme', people: [{ name: 'A B' }] }], { full: true })
    .split('\r\n')[0], CRM_EXPORT_HEADERS.join(','));
});

T('sortPeople ranks by priority, then score — and never by NaN', () => {
  const people = [
    { name: 'Low Score Exec', pri: 1, score: 60, priority: 'P1' },
    { name: 'High Score Head', pri: 2, score: 120, priority: 'P2' },
    { name: 'Other Head', pri: 2, score: 120, priority: 'P2' },
    { name: 'No Rank', priority: 'P3' },
    { name: 'Manager', pri: 5, score: 200, priority: 'P5' }
  ];
  // P1 first; equal priority goes to the higher score; an equal pair is ordered by name.
  assert.deepEqual(sortPeople({ people }).map(p => p.name),
    ['Low Score Exec', 'High Score Head', 'Other Head', 'No Rank', 'Manager']);
  // the label alone ("P2") is still honoured when the number is missing
  assert.equal(sortPeople({ people: [{ name: 'A', priority: 'P2' }, { name: 'B', priority: 'P1' }] })[0].name, 'B');
});

T('buildCSV: no manufactured row for a review-only company', () => {
  const csv = buildCSV([{ name: 'Empty Co', people: [], reviewReason: 'Needs manual review' }]);
  assert.deepEqual(csv.replace(/\r\n$/, '').split('\r\n'), [CRM_EXPORT_CONTRACT.join(',')]);
});

T('buildCSV: quotes commas properly', () => {
  const comps = [{
    name: 'Acme, Inc.', country: '', size: '', industry: '', url: '',
    people: [{ name: 'A B', designation: 'CTO', url: '', urlVerified: false, pri: 1, score: 1, priority: 'P1' }]
  }];
  const csv = buildCSV(comps);
  assert.deepEqual(csv.replace(/\r\n$/, '').split('\r\n')[0].split(','), CRM_EXPORT_CONTRACT);
  assert.ok(csv.includes('"Acme, Inc."'));
});

T('buildCSV applies spreadsheet formula protection at export time', () => {
  const csv = buildCSV([{
    name: '=Danger Co', people: [{
      name: '+Formula Person', designation: 'CTO', url: '', urlVerified: false,
      pri: 1, score: 1, priority: 'P1'
    }]
  }]);
  const row = csv.replace(/\r\n$/, '').split('\r\n')[1].split(',');
  assert.equal(row[0], "'+Formula");
  assert.equal(row[1], 'Person');
  assert.equal(row[4], "'=Danger Co");
});

T('buildCSV: official-source row keeps evidence out of the LinkedIn cell', () => {
  const comps = [{
    name: 'Acme Corp', website: 'https://acme.example', url: 'https://www.linkedin.com/company/acme/', people: [{
      name: 'Asha Shah', designation: 'Chief Technology Officer', url: '',
      evidenceUrl: 'https://acme.example/leadership', sourceType: 'official',
      verification: 'Official company source', currentEmployer: 'official',
      pri: 1, score: 100, priority: 'P1'
    }]
  }];
  const csv = buildCSV(comps);
  const row = csv.replace(/\r\n$/, '').split('\r\n')[1].split(',');
  assert.equal(row[8], 'acme.example');
  assert.equal(row[9], '');
  assert.equal(csv.includes('https://acme.example/leadership'), false);
});

T('buildCSV: LinkedIn field rejects a company page', () => {
  const csv = buildCSV([{
    name: 'Acme Corp', people: [{
      name: 'Jane Doe', designation: 'CTO',
      url: 'https://www.linkedin.com/company/acme/'
    }]
  }]);
  assert.equal(csv.replace(/\r\n$/, '').split('\r\n')[1].split(',')[9], '');
});

T('buildCSV: a possibly-past role never becomes an exported row', () => {
  const comp = {
    name: 'Acme Corp',
    people: [
      { name: 'Jane Doe', designation: 'CEO', url: '', currentEmployer: 'current' },
      { name: 'Old Hand', designation: 'CEO', url: '', currentEmployer: 'review-past' }
    ]
  };
  const lines = buildCSV([comp]).replace(/\r\n$/, '').split('\r\n');
  assert.equal(lines.length, 2, 'only the accepted current person is exported');
  assert.equal(lines[1].split(',')[0], 'Jane');
});

T('buildCSV: strips tracking params and rejects a bare /in/', () => {
  const rows = buildCSV([{
    name: 'Acme Corp',
    people: [
      { name: 'Jane Doe', designation: 'CTO', url: 'https://www.linkedin.com/in/jane-doe/?trk=profile' },
      { name: 'Bare Link', designation: 'CIO', url: 'https://www.linkedin.com/in/' }
    ]
  }]).replace(/\r\n$/, '').split('\r\n').slice(1);
  // Rows are looked up by name so the check does not depend on their order.
  const linkedinOf = (first) => rows.find(r => r.startsWith(first + ',')).split(',')[9];
  assert.equal(linkedinOf('Jane'), 'https://www.linkedin.com/in/jane-doe/');
  assert.equal(linkedinOf('Bare'), '');
});

T('buildCSV: one row model, so tabs and newlines cannot shift columns', () => {
  const comps = [{
    name: 'Tab Co',
    website: '',
    people: [{ name: 'A B', designation: 'Head\tof\nSales', currentEmployer: 'current' }]
  }];
  const csv = buildCSV(comps);
  assert.ok(csv.includes('Head of Sales'));
  const csvRows = csv.replace(/\r\n$/, '').split('\r\n');
  assert.equal(csvRows.length, 2);
  assert.equal(csvRows[1].split(',').length, CRM_EXPORT_HEADERS.length);
});

T('buildCSV: Unicode, quoting and formula safety', () => {
  const csv = buildCSV([{
    name: 'Acme, Inc.', people: [{
      name: 'José García', designation: 'CTO', url: '', urlVerified: false,
      pri: 1, score: 1, priority: 'P1', email: '=SUM(1,1)', emailStatus: 'estimated — unverified'
    }]
  }]);
  assert.ok(csv.includes('"Acme, Inc."'));
  assert.ok(csv.includes('José,García'));
  assert.ok(csv.includes("'=SUM(1,1)"));
  assert.equal(csv.includes('estimated — unverified'), false);
});

T('filtered UI exports retain WEBSITE_NAME — and every other field — in popup and full results', () => {
  // Both pages regroup the rows in view through one function, so nothing is left out by hand.
  for (const page of ['popup.js', 'results.js']) {
    const source = fs.readFileSync(new URL('../' + page, import.meta.url), 'utf8');
    assert.match(source, /return regroupForExport\(/, page);
  }
  // The record comes back whole: its type, its website, its facts and its notes.
  const comp = { id: 'p1', type: 'profile', input: 'https://www.linkedin.com/in/jane-doe/', url: 'https://www.linkedin.com/in/jane-doe/',
    name: 'New Co', website: 'https://www.newco.example/', size: '51-200 employees', country: 'India', industry: 'Software',
    hq: 'Pune, Maharashtra, India', outcome: 'profile_read', reviewReason: '', linkedinState: 'ok', discovery: { a: 1 },
    people: [{ name: 'Jane Doe', designation: 'CTO', url: 'https://www.linkedin.com/in/jane-doe/' },
      { name: 'Second Person', designation: 'CFO', url: 'https://www.linkedin.com/in/second/' }] };
  const one = regroupForExport([{ comp, p: comp.people[1], kind: 'person' }]);
  assert.equal(one.length, 1);
  assert.equal(one[0].type, 'profile', 'a profile stays a profile on its way to the file');
  assert.equal(one[0].website, 'https://www.newco.example/');
  assert.equal(one[0].linkedinState, 'ok');
  assert.deepEqual(one[0].discovery, { a: 1 });
  assert.deepEqual(one[0].people.map(p => p.name), ['Second Person']);
  assert.deepEqual(readCsv(buildCSV(one))[1].slice(4, 5), ['New Co']);
  assert.notEqual(one[0], comp, 'the record on screen is not narrowed');
  assert.equal(comp.people.length, 2);
  // A review row keeps its record in view for the export count and writes no row of its own.
  const review = { ...comp, people: [] };
  const kept = regroupForExport([{ comp: review, p: null, kind: 'review' }]);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].hasReview, true);
  assert.equal(buildCSV(kept), buildCSV([]));
});

// ---- v1.3 role currency (latest designation, not past) ----
T('roleCurrency: title-verified current role', () => {
  assert.equal(roleCurrency(true, false, 'John Smith - CEO at Acme | LinkedIn', '', 'Acme Corp'), 'current');
  assert.equal(roleCurrency(true, true, 'John Smith - CEO at Acme | LinkedIn',
    'Acme Corp is a software company', 'Acme Corp'), 'current');
});

T('roleCurrency: past-role markers drop snippet-only matches', () => {
  assert.equal(roleCurrency(false, true, 'Jane Doe | LinkedIn',
    'Jane Doe. Former CEO at Acme Corp', 'Acme Corp'), 'past');
  assert.equal(roleCurrency(false, true, 'Jane Doe | LinkedIn',
    'Jane was CTO of Acme Corp', 'Acme Corp'), 'past');
  assert.equal(roleCurrency(false, true, 'Jane Doe | LinkedIn',
    'Ex-Founder of Acme Corp', 'Acme Corp'), 'past');
  assert.equal(roleCurrency(false, true, 'Jane Doe | LinkedIn',
    'She previously worked at Acme Corp', 'Acme Corp'), 'past');
});

T('roleCurrency: company named BEFORE marker = current; after marker = past', () => {
  assert.equal(roleCurrency(false, true, 'Jane Doe | LinkedIn',
    'Acme Corp engineer, previously at Google', 'Acme Corp'), 'snippet');
  assert.equal(roleCurrency(false, true, 'Jane Doe | LinkedIn',
    'Previously at Google, now CTO at Acme Corp', 'Acme Corp'), 'snippet');
});

T('roleCurrency: current-role titles survive past mentions elsewhere in snippet', () => {
  // headline is about Acme now; "previously" refers to an older job elsewhere
  assert.equal(roleCurrency(true, true, 'John Smith - CTO at Acme | LinkedIn',
    'Previously at Google. Acme Corp CTO', 'Acme Corp'), 'review-past');
});

T('roleCurrency: current titles are NOT marked past by "Founder"', () => {
  assert.equal(roleCurrency(true, false, 'John Smith - Founder & CEO at Acme | LinkedIn', '', 'Acme Corp'), 'current');
});

// ---- v1.4.1 AI corpus-grounding gate ----
T('nameEvidence: grounded current role in the company corpus', () => {
  const serp = [
    { title: 'Jane Doe - CTO - Acme Corp | LinkedIn', snippet: 'Jane Doe is the CTO of Acme Corp.' },
    { title: 'Bob Lee - VP Engineering - Acme Corp | LinkedIn', snippet: '' }
  ];
  const e = nameEvidence('Jane Doe', serp, 'Acme Corp');
  assert.equal(e.index, 0);
  assert.equal(e.role, 'current');
});

T('nameEvidence: model-invented or single-token names never pass', () => {
  const serp = [{ title: 'Jane Doe - CTO - Acme Corp | LinkedIn', snippet: '' }];
  assert.equal(nameEvidence('Mallory Ghost', serp, 'Acme Corp'), null);
  assert.equal(nameEvidence('Jane', serp, 'Acme Corp'), null);
});

T('nameEvidence: name from another company is rejected', () => {
  const serp = [{ title: 'Jane Doe - CTO - Globex | LinkedIn', snippet: '' }];
  assert.equal(nameEvidence('Jane Doe', serp, 'Acme Corp'), null);
});

T('nameEvidence: past role before the company is rejected', () => {
  const serp = [{ title: 'Jane Doe | LinkedIn', snippet: 'Former CTO at Acme Corp.' }];
  assert.equal(nameEvidence('Jane Doe', serp, 'Acme Corp'), null);
});

T('nameEvidence: prefers the current mention over a past one', () => {
  const serp = [
    { title: 'Jane Doe | LinkedIn', snippet: 'Former CTO at Acme Corp.' },
    { title: 'Jane Doe - CTO - Acme Corp | LinkedIn', snippet: '' }
  ];
  const e = nameEvidence('Jane Doe', serp, 'Acme Corp');
  assert.equal(e.index, 1);
  assert.equal(e.role, 'current');
});

T('nameEvidence: punctuation and name particles are tolerated', () => {
  const serp = [{ title: "Anne-Marie O'Neil - Head of AI - Acme | LinkedIn", snippet: '' }];
  const e = nameEvidence("Anne-Marie O'Neil", serp, 'Acme');
  assert.equal(e.role, 'current');
});

// ---- v1.5 API key vault ----
T('keys: default schema covers every provider', () => {
  const meta = emptyKeyMeta();
  assert.deepEqual(Object.keys(meta).sort(), [...KEY_PROVIDERS].sort());
  assert.equal(meta.groq.expiresAt, '');
  assert.equal(meta.hunter.lastCheckOk, null);
});

T('keys: normalize drops junk and fills missing fields', () => {
  const n = normalizeKeyMeta({
    groq: { savedAt: '2026-11-24', expiresAt: 'nope', lastCheckOk: true },
    hunter: { expiresAt: '2026-12-31' }
  });
  assert.equal(n.groq.savedAt, '2026-11-24');
  assert.equal(n.groq.expiresAt, '');
  assert.equal(n.groq.lastCheckOk, true);
  assert.equal(n.hunter.expiresAt, '2026-12-31');
  assert.equal(n.gemini.savedAt, '');
});

T('keys: calendar-day math across today/tomorrow/yesterday', () => {
  const now = new Date(2026, 10, 24, 10, 0, 0).getTime();
  assert.equal(daysLeft('2026-11-24', now), 0);
  assert.equal(daysLeft('2026-11-25', now), 1);
  assert.equal(daysLeft('2026-11-23', now), -1);
  assert.equal(daysLeft('not-a-date', now), null);
});

T('keys: status labels for none/active/soon/expired', () => {
  const now = new Date(2026, 10, 24, 10, 0, 0).getTime();
  assert.equal(keyStatus({}, now).state, 'none');
  assert.equal(keyStatus({ expiresAt: '2027-01-10' }, now).state, 'active');
  assert.equal(keyStatus({ expiresAt: '2026-12-10' }, now).state, 'soon');
  assert.equal(keyStatus({ expiresAt: '2026-11-20' }, now).state, 'expired');
  assert.match(keyStatus({ expiresAt: '2026-11-20' }, now).label, /4 days ago/);
  assert.equal(keyStatus({ expiresAt: '2026-11-24' }, now).label, 'Expires today');
});

T('keys: date validation rejects impossible dates', () => {
  assert.equal(isDateStr('2026-11-24'), true);
  assert.equal(isDateStr('2026-02-29'), false);
  assert.equal(isDateStr('24-11-2026'), false);
});

T('keys: local dates and display dates use the local calendar', () => {
  const d = new Date(2026, 0, 5, 23, 30, 0);
  assert.equal(localDateStr(d.getTime()), '2026-01-05');
  assert.equal(fmtDate('2026-11-24'), '24 Nov 2026');
  assert.equal(fmtDate('bad'), '');
});

T('keys: mask never exposes a full key', () => {
  const k = 'gsk_1234567890abcdef';
  const m = maskKey(k);
  assert.ok(!m.includes(k));
  assert.equal(m, 'gsk_…cdef');
  assert.equal(maskKey('short'), '••••');
  assert.equal(maskKey(''), '');
});

// ---- v1.3 Hunter.io email matching ----
T('matchHunterEmail: exact name match', () => {
  const r = matchHunterEmail('Jane Doe', [
    { value: 'jane.doe@acme.io', first_name: 'Jane', last_name: 'Doe', position: 'CTO' }
  ], null, 'acme.io');
  assert.equal(r.email, 'jane.doe@acme.io');
  assert.match(r.status, /lists this address under this name/);
  assert.doesNotMatch(r.status, /deliverable$/, 'nothing said the address was verified');
});

T('matchHunterEmail: local-part fallback match', () => {
  const r = matchHunterEmail('José García', [
    { value: 'jgarcia@acme.io', first_name: '', last_name: '', position: '' }
  ], null, 'acme.io');
  assert.equal(r.email, 'jgarcia@acme.io');
  assert.equal(isEstimatedEmail(r.status), false, 'an address Hunter found is not a pattern estimate');
});

T('matchHunterEmail: domain-verified pattern fallback', () => {
  const r = matchHunterEmail('Jane Doe', [], '{first}.{last}', 'acme.io');
  assert.equal(r.email, 'jane.doe@acme.io');
  assert.match(r.status, /^pattern from Hunter\.io — unverified/);
});

T('matchHunterEmail: no match → null (pattern estimation takes over)', () => {
  assert.equal(matchHunterEmail('Jane Doe', [], null, null), null);
});

T('matchHunterEmail: the status says what Hunter itself said, and a record for somebody else is never taken', () => {
  const LISTED = 'Hunter.io lists this address under this name';
  // Verified by Hunter only when its own check says so.
  const checked = matchHunterEmail('Jane Doe', [
    { value: 'jane.doe@acme.io', first_name: 'Jane', last_name: 'Doe', verified: true },
    { value: 'jane.doe@other.example', first_name: 'Jane', last_name: 'Doe', verified: false }
  ], null, 'acme.io');
  assert.equal(checked.status, LISTED + ', and verified it as deliverable');
  assert.equal(matchHunterEmail('Jane Doe', [
    { value: 'jane.doe@other.example', first_name: 'Jane', last_name: 'Doe', verified: false }
  ], null, 'other.example').status, LISTED + '; its deliverability is unconfirmed');
  // An address Hunter inferred from the domain's pattern is a guess, whoever it fits.
  const inferred = matchHunterEmail('Jane Doe', [
    { value: 'jane.doe@acme.io', first_name: 'Jane', last_name: 'Doe', inferred: true, verified: true }
  ], null, 'acme.io');
  assert.match(inferred.status, /^pattern from Hunter\.io — unverified/);
  assert.equal(isEstimatedEmail(inferred.status), true, 'so it is left out unless estimates are on');
  // A record under another person's name is skipped even when its local part reads like this person.
  const janet = matchHunterEmail('Jane Doe', [
    { value: 'jane.doe@acme.io', first_name: 'Janet', last_name: 'Doe' },
    { value: 'jane.doe@acme.org', first_name: 'Jane', last_name: 'Smith' }
  ], null, null);
  assert.equal(janet, null, 'neither record is Jane Doe');
  // An initial is allowed to stand for a name, and an office-wide address is nobody's.
  const initial = matchHunterEmail('Jane Doe', [
    { value: 'info@acme.io', first_name: 'Jane', last_name: 'Doe', generic: true },
    { value: 'jane.doe@acme.io', first_name: 'J.', last_name: 'Doe' }
  ], null, 'acme.io');
  assert.equal(initial.email, 'jane.doe@acme.io');
  assert.match(initial.status, /its local part is this person’s name/);
  // A surname of two words, as Hunter gives it.
  const two = matchHunterEmail('Ravi Kumar Rao', [
    { value: 'ravi.kumarrao@acme.io', first_name: 'Ravi', last_name: 'Kumar Rao' }
  ], null, 'acme.io');
  assert.equal(two.email, 'ravi.kumarrao@acme.io');
  assert.equal(two.status, LISTED + '; its deliverability is unconfirmed');
});

// ---- MV3 background smoke -------------------------------------------------
// Runs the real module against a deliberately tiny Chrome API double. This
// catches service-worker boot errors that pure-module imports cannot reach.
await (async function backgroundSmoke() {
  const name = 'MV3 background smoke: boot, alarm compatibility, ping';
  const hadChrome = Object.prototype.hasOwnProperty.call(globalThis, 'chrome');
  const oldChrome = globalThis.chrome;
  let messageHandler = null;
  let alarm = null;
  globalThis.chrome = {
    storage: { local: { get: async () => ({}), set: async () => {} } },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    notifications: { create: async () => {} },
    tabs: {
      onActivated: { addListener: () => {} },
      get: async () => { throw new Error('not used by smoke'); },
      create: async () => ({ id: 1 }), update: async () => {}, remove: async () => {}
    },
    scripting: { executeScript: async () => [] },
    alarms: {
      create: (name, info) => { alarm = { name, ...info }; },
      onAlarm: { addListener: () => {} }
    },
    runtime: {
      onMessage: { addListener: (fn) => { messageHandler = fn; } },
      onInstalled: { addListener: () => {} },
      getManifest: () => ({ version: '1.8.0' }),
      getPlatformInfo: () => {}
    }
  };
  try {
    const url = new URL('../background.js?smoke=' + Date.now(), import.meta.url).href;
    await import(url);
    await new Promise(resolve => setTimeout(resolve, 0));
    assert.equal(alarm && alarm.periodInMinutes, 1);
    assert.equal(typeof messageHandler, 'function');
    const response = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ping did not respond')), 1000);
      const keepAlive = messageHandler({ type: 'ping' }, {}, (value) => {
        clearTimeout(timer);
        resolve(value);
      });
      assert.equal(keepAlive, true);
    });
    assert.deepEqual(response, { ok: true, version: '1.8.0' });
    passed++;
    console.log('  ok  ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL  ' + name + '  → ' + e.message);
  } finally {
    if (hadChrome) globalThis.chrome = oldChrome; else delete globalThis.chrome;
  }
})();


// ---- v2.2 workspace records (side panel + capture) ----

T('records: normalize keeps unknown fields blank and cleans URLs', () => {
  const r = normalizeRecord({
    name: 'Dr. Asha Shah', email: ' ASHA@Acme.IO ',
    website: 'https://www.acme.com/about?x=1',
    linkedinUrl: 'https://www.linkedin.com/in/asha-shah/?trk=abc'
  });
  assert.equal(r.firstName, 'Asha');
  assert.equal(r.lastName, 'Shah');
  assert.equal(r.email, 'asha@acme.io');
  assert.equal(r.website, 'acme.com');
  assert.equal(r.linkedinUrl, 'https://www.linkedin.com/in/asha-shah/');
  assert.equal(r.company, '', 'no company is invented');
  assert.deepEqual(recordRow(r).length, 10);
  assert.deepEqual(Object.keys(emptyRecord()).slice(0, 10), RECORD_FIELDS);
});

T('records: dedupe by profile URL fills blanks but never overwrites', () => {
  const out = mergeRecords(
    [{ firstName: 'Asha', lastName: 'Shah', company: 'Acme Corp', linkedinUrl: 'https://www.linkedin.com/in/asha-shah/' }],
    [{ firstName: 'Asha', lastName: 'Shah', company: 'Wrong Co', country: 'India', linkedinUrl: 'https://www.linkedin.com/in/asha-shah/?trk=x' }]
  );
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].company, 'Acme Corp');
  assert.equal(out.rows[0].country, 'India');
  assert.equal(out.updated, 1);
  assert.equal(out.added, 0);
});

T('records: dedupe by email+name, blank rows ignored', () => {
  const out = mergeRecords(
    [{ firstName: 'Luca', lastName: 'de Vries', email: 'luca@orbit.io' }],
    [
      { firstName: 'Luca', lastName: 'de Vries', email: 'luca@orbit.io', company: 'Orbit Labs' },
      emptyRecord(),
      { firstName: '', lastName: '', company: 'Ghost Co' }
    ]
  );
  assert.equal(out.rows.length, 1);
  assert.equal(out.rows[0].company, 'Orbit Labs');
  assert.equal(recordKey(emptyRecord()), '', 'a blank row has no identity');
});

T('records: CSV is exactly ten values with quoting, Unicode and formula safety', () => {
  const csv = recordsToCSV([
    { firstName: 'José', lastName: 'García', company: 'Acme, Inc.', email: '=SUM(1,1)', designation: 'CTO' },
    { firstName: 'A', lastName: 'B', website: 'acme.com', linkedinUrl: 'https://www.linkedin.com/in/ab/' }
  ]);
  const lines = csv.replace(/\r\n$/, '').split('\r\n');
  assert.equal(lines[0], CRM_EXPORT_HEADERS.join(','));
  assert.equal(lines.length, 3);
  assert.ok(lines[1].includes('"Acme, Inc."'));
  assert.ok(lines[1].includes('José,García'));
  assert.ok(lines[1].includes("'=sum(1,1)"), 'formula-looking values stay text (email is lowercased)');
});

T('records: the workspace export is the same 10-column CSV', () => {
  const csv = recordsToCSV([{ firstName: 'A', lastName: 'B', designation: 'Head\tof\nSales, EMEA', company: 'Acme' }]);
  const lines = csv.replace(/\r\n$/, '').split('\r\n');
  assert.equal(lines[0], CRM_EXPORT_HEADERS.join(','));
  assert.equal(lines[1], 'A,B,"Head of Sales, EMEA",,Acme,,,,,');
  assert.equal(readCsv(lines[1])[0].length, 10, 'the quoted comma stays inside its cell');
});

T('LinkedIn URLs are canonical: one profile has one identity', () => {
  const variants = [
    'https://in.linkedin.com/in/Asha-Shah/?trk=x',
    'https://www.linkedin.com/in/asha-shah',
    'https://linkedin.com/in/asha-shah/'
  ];
  for (const v of variants) {
    assert.equal(linkedinUrlForExport(v), 'https://www.linkedin.com/in/asha-shah/');
  }
  assert.equal(linkedinUrlForExport('https://www.linkedin.com/company/acme/'), '');
  const a = mergeRecords([{ firstName: 'Asha', lastName: 'Shah', linkedinUrl: variants[0] }], []);
  const b = mergeRecords(a.rows, [{ firstName: 'Asha', lastName: 'Shah', linkedinUrl: variants[1], company: 'Acme Corp' }]);
  assert.equal(b.rows.length, 1, 'in./www. variants are the same person');
  assert.equal(b.rows[0].company, 'Acme Corp');
});

T('records: resolver query and verification link are honest', () => {
  const rec = { firstName: 'Asha', lastName: 'Shah', company: 'Acme Corp' };
  // Measured on Bing: a second quoted phrase returns zero results, so the
  // name-only query must come first.
  assert.equal(linkedinSearchQuery(rec), 'site:linkedin.com/in "Asha Shah"');
  assert.deepEqual(linkedinSearchQueries(rec), [
    'site:linkedin.com/in "Asha Shah"',
    'site:linkedin.com/in "Asha Shah" Acme Corp'
  ]);
  assert.equal(linkedinSearchQuery({ firstName: 'Asha', lastName: 'Shah', designation: 'CTO' }),
    'site:linkedin.com/in "Asha Shah"');
  assert.equal(linkedinSearchQuery({ firstName: '', lastName: '' }), '');
  assert.match(verifySearchUrl(rec), /^https:\/\/www\.google\.com\/search\?q=/);
  // A profile is accepted only when the result names the person and the company.
  const good = [{ url: 'https://in.linkedin.com/in/asha-shah/', title: 'Asha Shah - CTO - Acme Corp | LinkedIn' }];
  assert.equal(pickProfileResult(good, rec), 'https://www.linkedin.com/in/asha-shah/');
  const sameName = [{ url: 'https://www.linkedin.com/in/asha-shah-2/', title: 'Asha Shah - Designer | LinkedIn' }];
  assert.equal(pickProfileResult(sameName, rec), '', 'a same-name stranger is not a match');
  const companyPage = [{ url: 'https://www.linkedin.com/company/acme/', title: 'Acme Corp | LinkedIn' }];
  assert.equal(pickProfileResult(companyPage, rec), '');
  assert.equal(companyToken('Godrej Industries Group'), 'godrej');
  assert.equal(needsResolution(rec), true);
  assert.equal(needsResolution({ linkedinUrl: 'https://www.linkedin.com/in/xavier-doe/' }), false);
});

T('records: selection parsing handles separators and drops noise', () => {
  const rows = parseSelectionText([
    'Asha Shah — CTO at Acme Corp',
    'Luca de Vries | VP Product | Orbit Labs',
    'Priya Kumar, Head of AI, Nova Systems',
    'Read more about our team',
    'Contact us'
  ].join('\n'));
  assert.equal(rows.length, 3);
  assert.equal(rows[0].firstName, 'Asha');
  assert.equal(rows[0].designation, 'CTO');
  assert.equal(rows[0].company, 'Acme Corp');
  assert.equal(rows[1].lastName, 'de Vries');
  assert.equal(rows[2].company, 'Nova Systems');
});

T('workspace: side panel headers match the CRM contract in order', () => {
  const html = fs.readFileSync(new URL('../sidepanel.html', import.meta.url), 'utf8');
  const ths = [...html.matchAll(/<th scope="col">([\s\S]*?)<\/th>/g)]
    .map(m => m[1].replace(/<[^>]+>/g, '').trim())
    .filter(v => /^[A-Z_]+$/.test(v) && v.length > 3);
  assert.deepEqual(ths, CRM_EXPORT_HEADERS);
  assert.equal(ths.length, 10);
});

T('workspace: manifest declares the side panel, capture menu and permissions', () => {
  const m = JSON.parse(fs.readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  assert.equal(m.manifest_version, 3);
  assert.equal(m.side_panel.default_path, 'sidepanel.html');
  for (const p of ['sidePanel', 'contextMenus', 'activeTab', 'storage', 'scripting']) {
    assert.ok(m.permissions.includes(p), 'missing permission ' + p);
  }
  assert.ok(!m.permissions.includes('tabs') === false);
  assert.equal(m.optional_host_permissions.length, 1);
});

// ---- troubleshoot: diagnose() ----------------------------------------------
// Every branch of the diagnosis, so the panel cannot point at the wrong cause.
const person = (name, extra = {}) => ({
  name, designation: 'CTO', url: '', currentEmployer: 'current', pri: 1, score: 10, ...extra
});
const company = (name, people, extra = {}) => ({ id: name, name, status: 'done', people, ...extra });
const facts = (over = {}) => ({
  version: '9.9.9', contextOk: true, worker: { ok: true, version: '9.9.9' }, guardError: '',
  missingBindings: [], job: { running: false, paused: false, queue: [], results: [], finishedAt: 0 },
  ui: { filter: 'all', search: '' }, comps: [], allResults: [],
  settings: { resolveProfiles: true, provider: 'none', hasKey: false, hunterKey: false },
  clipboardOk: true, now: 100, ...over
});
const findingOf = (result, id) => result.findings.find(f => f.id === id) || null;
const acme = () => company('Acme Corp', [person('Jane Doe', { url: 'https://www.linkedin.com/in/jane-doe/' })]);
const withResults = (results, over = {}) => facts({
  job: { running: false, paused: false, queue: results.map(() => ({ status: 'done' })), results, finishedAt: 90 },
  comps: results, allResults: results, ...over
});

T('diagnose: a healthy run reports no problem and passes the export check', () => {
  const r = diagnose(withResults([acme()]));
  assert.equal(r.level, 'ok');
  assert.match(headline(r), /Everything checks out/);
  const exportFinding = findingOf(r, 'export');
  assert.equal(exportFinding.level, 'ok');
  assert.match(exportFinding.detail, /1 row × exactly 10 columns/);
  assert.equal(findingOf(r, 'worker').level, 'ok');
  assert.equal(r.findings[0].level, 'ok');
});

T('diagnose: findings are ordered most severe first', () => {
  const r = diagnose(withResults([acme()], { worker: { ok: false, error: 'no response' }, clipboardOk: false }));
  const levels = r.findings.map(f => f.level);
  const rank = { fail: 0, warn: 1, ok: 2, info: 3 };
  for (let i = 1; i < levels.length; i++) assert.ok(rank[levels[i - 1]] <= rank[levels[i]], levels.join(','));
});

T('diagnose: a dead background worker is the first problem, with the reload fix', () => {
  const r = diagnose(withResults([acme()], { worker: { ok: false, error: 'no response' } }));
  assert.equal(r.level, 'fail');
  assert.equal(findingOf(r, 'worker').fix, 'reload-extension');
  assert.match(findingOf(r, 'worker').detail, /no response/);
  assert.match(headline(r), /problem stops LeadScout from working/);
});

T('diagnose: a missing worker answer is treated as a dead worker', () => {
  assert.equal(diagnose(withResults([acme()], { worker: null })).level, 'fail');
});

T('diagnose: two builds running at once (page and worker versions differ)', () => {
  const f = findingOf(diagnose(withResults([acme()], { worker: { ok: true, version: '1.0.0' } })), 'worker');
  assert.equal(f.level, 'fail');
  assert.match(f.title, /Two builds/);
  assert.equal(f.fix, 'reload-extension');
});

T('diagnose: a window that outlived the extension asks for a page reload, not an extension reload', () => {
  const r = diagnose(withResults([acme()], { contextOk: false }));
  assert.equal(findingOf(r, 'context').fix, 'reload-page');
  assert.equal(findingOf(r, 'worker'), null);
});

T('diagnose: a caught script error and buttons without handlers are reported', () => {
  const r = diagnose(withResults([acme()], { guardError: 'popup error: x is not defined', missingBindings: ['btnDlCsv', 'btnStart'] }));
  assert.equal(findingOf(r, 'page-error').level, 'fail');
  const wiring = findingOf(r, 'wiring');
  assert.equal(wiring.level, 'fail');
  assert.match(wiring.detail, /#btnDlCsv, #btnStart/);
  assert.equal(wiring.fix, 'reload-extension');
});

T('diagnose: no results yet points at starting a research run', () => {
  const f = findingOf(diagnose(facts()), 'results');
  assert.equal(f.level, 'info');
  assert.equal(f.fix, 'start-research');
});

T('diagnose: a running job is informational; a paused one is a warning with Resume', () => {
  const running = withResults([acme()]);
  running.job.running = true;
  assert.equal(findingOf(diagnose(running), 'state').fix, null);
  assert.equal(diagnose(running).level, 'ok');
  const paused = withResults([acme()]);
  paused.job.paused = true;
  paused.job.attention = 'Bing needs a human check.';
  const f = findingOf(diagnose(paused), 'state');
  assert.equal(f.level, 'warn');
  assert.equal(f.fix, 'resume');
  assert.match(f.detail, /Bing needs a human check/);
});

T('diagnose: failed companies are listed with a retry fix', () => {
  const f = withResults([acme()]);
  f.job.queue = [{ status: 'done' }, { status: 'failed', name: 'Godrej Industries' }];
  const failed = findingOf(diagnose(f), 'failed');
  assert.equal(failed.level, 'warn');
  assert.equal(failed.fix, 'retry-failed');
  assert.match(failed.detail, /Godrej Industries/);
});

T('diagnose: an active filter explains a smaller CSV and offers to clear it', () => {
  const other = company('Lupin limited', [person('Nilesh Gupta')]);
  const f = withResults([acme(), other], { ui: { filter: 'Product', search: '' } });
  // only the filtered rows are "in view"
  f.comps = [other];
  const filter = findingOf(diagnose(f), 'filter');
  assert.equal(filter.level, 'warn');
  assert.equal(filter.fix, 'reset-filters');
  assert.match(filter.detail, /"Product"/);
  assert.match(filter.detail, /contain 1 of 2 people/);
  assert.equal(diagnose(f).level, 'warn');
});

T('diagnose: a designation filter is named in the explanation of a smaller CSV', () => {
  const other = company('Lupin limited', [person('Nilesh Gupta', { designation: 'Managing Director' })]);
  const f = withResults([acme(), other], { ui: { filter: 'all', search: '', role: 'CTO' } });
  f.comps = [acme()]; // only Jane Doe, the CTO, is in view
  const filter = findingOf(diagnose(f), 'filter');
  assert.equal(filter.level, 'warn');
  assert.equal(filter.fix, 'reset-filters');
  assert.match(filter.detail, /Only the designation "CTO" is in view/);
  assert.match(filter.detail, /contain 1 of 2 people/);
  // With a chip and a search on as well, all three are named.
  const three = withResults([acme(), other], { ui: { filter: 'C-Suite', search: 'acme', role: 'CTO' } });
  assert.match(findingOf(diagnose(three), 'filter').detail, /"C-Suite", the search "acme" and the designation "CTO"/);
  // The old wording is unchanged when only the search box is on.
  const two = withResults([acme(), other], { ui: { filter: 'all', search: 'acme' } });
  assert.match(findingOf(diagnose(two), 'filter').detail, /Only the search "acme" is in view/);
});

T('diagnose: people left out as possibly-past roles are named as a count', () => {
  const c = company('Acme Corp', [person('Jane Doe'), person('Old Hand', { currentEmployer: 'review-past' })]);
  const many = company('Zeta', [person('A B'), person('X Y', { currentEmployer: 'review-past' }), person('Q R', { currentEmployer: 'review-past' })]);
  let f = findingOf(diagnose(withResults([c])), 'past-roles');
  assert.equal(f.level, 'info');
  assert.equal(f.fix, null);
  assert.match(f.title, /1 person is left out as a possibly-past role/);
  assert.match(f.detail, /not shown in the grid and not written to the CSV/);
  assert.match(findingOf(diagnose(withResults([many])), 'past-roles').title, /2 people are left out/);
  // nobody left out, no note
  assert.equal(findingOf(diagnose(withResults([acme()])), 'past-roles'), null);
});

T('diagnose: a name that fits several LinkedIn pages is listed with the way to pin it', () => {
  const f = withResults([
    acme(),
    company('Acme', [], { outcome: 'ambiguous', ambiguous: ['acme-corp', 'acme-india'], reviewReason: 'Several LinkedIn pages match this name' })
  ]);
  const amb = findingOf(diagnose(f), 'ambiguous');
  assert.equal(amb.level, 'warn');
  assert.match(amb.title, /1 name fits several LinkedIn pages/);
  assert.match(amb.detail, /Acme \(acme-corp, acme-india\)/);
  assert.match(amb.detail, /Paste the company's LinkedIn URL/);
  assert.equal(amb.fix, 'start-research');
  // Nothing to report once every name resolved to one page.
  assert.equal(findingOf(diagnose(withResults([acme()])), 'ambiguous'), null);
});

T('diagnose: profiles LinkedIn would not show are listed as address-only rows, with the way to read them', () => {
  const f = withResults([company('https://www.linkedin.com/in/a/', [], {
    type: 'profile', url: 'https://www.linkedin.com/in/a/', profileState: 'authwall',
    reviewReason: 'LinkedIn asked you to sign in before showing this profile'
  })]);
  const p = findingOf(diagnose(f), 'profiles');
  assert.equal(p.level, 'warn');
  assert.match(p.title, /1 profile keeps only the address you supplied/);
  assert.match(p.detail, /https:\/\/www\.linkedin\.com\/in\/a\/ — LinkedIn asked you to sign in/);
  assert.equal(p.fix, 'refresh-all');
  assert.equal(findingOf(diagnose(withResults([acme()])), 'profiles'), null);
});

T('diagnose: everyone in view flagged as a past role is a failure, never a silent empty file', () => {
  const c = company('Acme Corp', [person('Old Hand', { currentEmployer: 'review-past' })]);
  const f = withResults([c]);
  const e = findingOf(diagnose(f), 'export');
  assert.equal(e.level, 'fail');
  assert.match(e.title, /possibly-past role/);
  assert.equal(e.fix, null);
  assert.equal(diagnose(f).level, 'fail');
});

T('diagnose: nothing found explains why per company', () => {
  const c = company('Empty Co', [], { reviewReason: 'Company website blocked automated access' });
  const e = findingOf(diagnose(withResults([c])), 'export');
  assert.equal(e.level, 'warn');
  assert.match(e.detail, /1 × Company website blocked automated access/);
  assert.equal(e.fix, 'refresh-all');
});

T('diagnose: the export is read back and a broken contract is caught', () => {
  const r = diagnose(withResults([acme()], { csv: 'A,B,C\r\nx,y,z\r\n', exportable: 1 }));
  const e = findingOf(r, 'export');
  assert.equal(e.level, 'fail');
  assert.match(e.title, /does not match the 10-column contract/);
  assert.match(e.detail, /Header matches: no/);
  assert.equal(findingOf(r, 'export').fix, 'reload-extension');
});

T('diagnose: a page may supply its own export text (the workspace rows)', () => {
  const csv = CRM_EXPORT_HEADERS.join(',') + '\r\nAsha,Shah,CTO,,,Acme,,,,\r\n';
  const r = diagnose(withResults([acme()], { csv, exportable: 1 }));
  assert.equal(findingOf(r, 'export').level, 'ok');
  assert.match(findingOf(r, 'export').detail, /1 row × exactly 10 columns/);
});

T('diagnose: a sparse LinkedIn column names the real cause', () => {
  const blocked = company('Acme Corp', [person('A B')], { discovery: { resolve: { attempts: 6, resolved: 1, state: 'blocked' } } });
  let f = findingOf(diagnose(withResults([blocked])), 'col-linkedin');
  assert.equal(f.level, 'warn');
  // the results are on screen: the missing addresses are looked up, nothing is researched again
  assert.equal(f.fix, 'find-missing');
  assert.match(f.detail, /stopped after 6 attempts \(1 profile\)/);
  const running = withResults([blocked]);
  running.job.paused = true;
  assert.equal(findingOf(diagnose(running), 'col-linkedin').fix, 'resume');
  // A stop has a reason, and the finding says which one it was.
  const stoppedBy = (reason) => withResults([company('Acme Corp', [person('A B')],
    { discovery: { resolve: { attempts: 2, resolved: 0, state: 'blocked', reason } } })]);
  f = findingOf(diagnose(stoppedBy('unrelated')), 'col-linkedin');
  assert.match(f.title, /Bing is limiting searches from this network/);
  assert.match(f.detail, /nothing to do with the names being searched[\s\S]*stopped after 2 attempts \(0 profiles\)/);
  // Without a search key a second press cannot get past a network Bing is
  // limiting, so the fix leads to the key instead.
  assert.equal(f.fix, 'open-settings');
  assert.match(f.detail, /A free profile search key makes the lookup independent of Bing/);
  // With a key saved, the lookup is not stopped by Bing: the pass is simply run again.
  assert.equal(findingOf(diagnose({ ...stoppedBy('unrelated'), settings: { ...facts().settings, searchKey: true } }), 'col-linkedin').fix,
    'find-missing');
  f = findingOf(diagnose(stoppedBy('error')), 'col-linkedin');
  assert.match(f.title, /Bing could not be read/);
  assert.match(f.detail, /Check that Bing opens in a tab/);
  f = findingOf(diagnose(stoppedBy('consent')), 'col-linkedin');
  assert.match(f.detail, /human check/, 'a consent screen reads like a check to the user');

  const searched = company('Acme Corp', [person('A B')], { discovery: { resolve: { attempts: 4, resolved: 0, state: 'ok' } } });
  f = findingOf(diagnose(withResults([searched])), 'col-linkedin');
  assert.equal(f.level, 'info');
  assert.equal(f.fix, null);
  assert.match(f.detail, /looked up 4 people and found an indexed profile for 0/);
  // the per-company limit is stated, since it is one real reason a cell is empty
  assert.match(f.detail, /at most 6 people per company/);

  f = findingOf(diagnose(withResults([company('Acme Corp', [person('A B')])])), 'col-linkedin');
  assert.match(f.title, /No profile lookup has run yet/);
  assert.equal(f.fix, 'find-missing');
  assert.match(f.detail, /Find missing LinkedIn URLs/);
  assert.match(f.detail, /up to 6 people per company per press/);
  assert.match(f.detail, /about 2 seconds apart/);
  assert.match(f.detail, /human check/);
});

T('diagnose: a sparse email column says what would fill it — Hunter.io, or estimates switched on', () => {
  const s = { ...facts().settings };
  const says = (settings) => findingOf(diagnose(withResults([acme()], { settings: { ...s, ...settings } })), 'col-email');
  const neither = says({ hunterKey: false, estimateEmails: false });
  assert.match(neither.detail, /No Hunter\.io key is saved and estimates are off, so an address is written only where a page published it/);
  assert.match(neither.detail, /Also fill emails with estimates/);
  assert.match(says({ hunterKey: false, estimateEmails: true }).detail, /the addresses there are estimates built from the name/);
  assert.match(says({ hunterKey: true, estimateEmails: false }).detail, /Hunter\.io is connected, so an address is written where a page published it or Hunter\.io lists it under that person's name/);
  const both = says({ hunterKey: true, estimateEmails: true });
  assert.match(both.detail, /neither published by a page, found by Hunter\.io nor guessable/);
  assert.doesNotMatch(both.detail, /switch on/, 'nothing left to switch on');
  assert.doesNotMatch(neither.detail + both.detail, /verified addresses/, 'a Hunter.io key alone verifies nothing');
});

T('diagnose: old results, a switched-off lookup and a blocked clipboard are flagged', () => {
  const old = withResults([acme()]);
  old.job.finishedAt = 100 - 30 * 86400000;
  const stale = findingOf(diagnose(old), 'stale');
  assert.equal(stale.fix, 'refresh-all');
  assert.match(stale.title, /30 days old/);

  // The lookup setting is off (the default). It is a warning only while an
  // empty cell could still be filled; once everyone has been searched for it
  // is a plain note, so a healthy run still reads "Everything checks out".
  const settings = { ...facts().settings, resolveProfiles: false };
  const off = findingOf(diagnose(withResults([acme()], { settings })), 'setting-resolve');
  assert.equal(off.level, 'info');
  assert.equal(off.fix, 'enable-resolve');
  const open = withResults([company('Acme Corp', [person('Jane Doe'), person('A B', { resolveState: 'no_match' })])], { settings });
  const untried = findingOf(diagnose(open), 'setting-resolve');
  assert.equal(untried.level, 'warn');
  assert.match(untried.detail, /1 person has no LinkedIn address and has not been searched for yet/);
  assert.equal(findingOf(diagnose(withResults([acme()], { settings })), 'col-linkedin'), null,
    'a full LINKEDIN_URL column has no note of its own');

  const clip = findingOf(diagnose(withResults([acme()], { clipboardOk: false })), 'clipboard');
  assert.equal(clip.level, 'warn');
  assert.match(clip.detail, /Download CSV instead/);
});

T('diagnose: settings note reflects the AI provider and its key', () => {
  const s = facts().settings;
  assert.match(findingOf(diagnose(withResults([acme()], { settings: s })), 'setting-ai').title, /AI enrichment: off/);
  assert.match(findingOf(diagnose(withResults([acme()], { settings: { ...s, provider: 'groq', hasKey: false } })), 'setting-ai').title, /groq \(no key saved/);
  assert.match(findingOf(diagnose(withResults([acme()], { settings: { ...s, provider: 'groq', hasKey: true } })), 'setting-ai').detail, /cannot add a person the sources do not name/);
});

T('diagnose: headline counts problems and checks', () => {
  assert.match(headline(diagnose(withResults([acme()], { worker: { ok: false } }))), /One problem stops LeadScout/);
  assert.match(headline(diagnose(withResults([acme()], { worker: { ok: false }, clipboardOk: false, guardError: 'x' }))), /2 problems need fixing · 1 more to check/);
  assert.match(headline(diagnose(withResults([acme()], { clipboardOk: false }))), /one thing to check/);
});

T('diagnose: the report is plain text a person can paste', () => {
  const f = withResults([acme()], { worker: { ok: false, error: 'no response' }, version: '9.9.9' });
  const text = reportText(diagnose(f), f);
  assert.match(text, /LeadScout troubleshooting report/);
  assert.match(text, /Version 9\.9\.9/);
  assert.match(text, /One problem stops LeadScout/);
  assert.match(text, /\[PROBLEM\] The background worker is not answering/);
  assert.match(text, /Fix: Reload the extension/);
  assert.match(text, /PROSPECT_FIRST_NAME, PROSPECT_LAST_NAME/);
});

T('readCsv: quoted commas, escaped quotes and the byte-order mark', () => {
  const table = readCsv('\uFEFFa,b,c\r\n"x, y","he said ""hi""",\r\nplain,2,3\n');
  assert.deepEqual(table, [['a', 'b', 'c'], ['x, y', 'he said "hi"', ''], ['plain', '2', '3']]);
});

// ---- LINKEDIN_URL: what the last cell may contain ----------------------------
// The URL and result shapes below are the ones Bing, LinkedIn and company sites
// really return (country hosts, numeric slug suffixes, same-name strangers,
// /pub/dir/ listings, Bing's /ck/a redirect wrapper). Names and companies are
// made up, so no real person's address is stored in this repository.

const PROFILE = 'https://www.linkedin.com/in/rhea-malhotra-59446516/';

T('LinkedIn URL rule: the grid, the CSV and the lookup share one strict rule', () => {
  // Every observed form of one profile becomes the same value.
  for (const v of [
    PROFILE,
    'https://in.linkedin.com/in/Rhea-Malhotra-59446516?trk=public_profile_browsemap',
    'https://in.linkedin.com/in/rhea-malhotra-59446516/details/experience/',
    'https://in.linkedin.com/in/rhea-malhotra-59446516/recent-activity/all/',
    'https://linkedin.com/in/rhea-malhotra-59446516'
  ]) {
    assert.equal(linkedinUrlForExport(v), PROFILE, 'canonical: ' + v);
    assert.equal(isLinkedInProfile(v), true, 'a profile: ' + v);
    assert.equal(linkedinHandle(v), 'rhea-malhotra-59446516', 'one handle: ' + v);
  }
  // /pub/ is a person profile too, handled the same way as /in/.
  const pub = 'https://www.linkedin.com/pub/devika-rao/';
  assert.equal(linkedinUrlForExport('https://uk.linkedin.com/pub/Devika-Rao/?trk=x'), pub);
  assert.equal(isLinkedInProfile(pub), true);
  assert.equal(linkedinHandle(pub), 'pub:devika-rao');

  // Everything else is not a person's profile and stays out of the cell.
  const rejected = [
    '', '   ', '/in/rhea-malhotra-59446516', 'rhea-malhotra-59446516', 'not a url',
    'https://www.linkedin.com/', 'https://www.linkedin.com/in/', 'https://www.linkedin.com/in/x/',
    'https://www.linkedin.com/company/meridian-industries-group/',
    'https://www.linkedin.com/pub/dir/Rhea/Malhotra', 'https://www.linkedin.com/pub/dir/',
    'https://www.linkedin.com/in/dir/rhea-malhotra', 'https://www.linkedin.com/pub/dir',
    'https://www.linkedin.com/search/results/people/?keywords=rhea',
    'https://www.linkedin.com/mynetwork/', 'https://www.linkedin.com/jobs/',
    'https://www.linkedin.com/groups/', 'https://www.linkedin.com/school/meridian/',
    'https://www.linkedin.com/pulse/why-we-build-meridian',
    // the old numbered /pub/ address is not something LeadScout can confirm
    'https://www.linkedin.com/pub/devika-rao/12/3ab/456',
    // look-alike hosts
    'https://notlinkedin.com/in/rhea-malhotra-59446516/',
    'https://linkedin.com.meridian.example/in/rhea-malhotra-59446516/',
    'https://meridian.example/linkedin.com/in/rhea-malhotra-59446516/',
    // not a web address
    'javascript:alert(1)', 'file:///in/rhea-malhotra-59446516/', 'ftp://linkedin.com/in/rhea-malhotra-59446516/'
  ];
  for (const bad of rejected) {
    assert.equal(linkedinUrlForExport(bad), '', 'rejected by the export: ' + bad);
    assert.equal(isLinkedInProfile(bad), false, 'rejected by discovery: ' + bad);
    assert.equal(linkedinHandle(bad), null, 'no handle: ' + bad);
  }
});

T('LinkedIn URL rule: a link is never built from a name, an email or a company address', () => {
  const person = { name: 'Rhea Malhotra', email: 'rhea.malhotra@meridian.example' };
  const company = { name: 'Meridian Industries', website: 'https://www.meridian.example', url: 'https://www.linkedin.com/company/meridian-industries-group/' };
  const csv = buildCSV([{ ...company, people: [person] }]);
  const row = readCsv(csv)[1];
  assert.equal(row[9], '');
  // nothing in the pipeline turns a person or a company into a profile address
  for (const v of [
    person.email.replace('@', '-'), 'www.meridian.example/in/rhea-malhotra',
    company.website.replace('https://www.', '') + '/in/rhea-malhotra',
    'meridian.example', 'rhea.malhotra', person.name.toLowerCase().replace(' ', '-')
  ]) assert.equal(linkedinUrlForExport(v), '', 'not a profile: ' + v);
});

T('resolveTargets: looks up who still needs it, untried people first, and does not repeat a finished miss', () => {
  const p = (name, extra) => ({ name, ...extra });
  const people = [
    p('Has Profile', { url: PROFILE }),                                                        // already has one
    p('Company Link', { url: 'https://www.linkedin.com/company/meridian-industries-group/' }), // not a person profile
    p('Searched, Missed', { resolveState: 'no_match' }),
    p('No Results', { resolveState: 'empty' }),
    p('No Name', { resolveState: 'no_name' }),
    p('Stopped By Bing', { resolveState: 'captcha' }),
    p('Unreadable', { resolveState: 'error' }),
    p('Bing Off Day', { resolveState: 'unrelated' }),      // not a finished miss: worth another try
    p('Not Looked Up', {}),
    p('', {}),
    null,
    p('Not Looked Up', {})
  ];
  // Never looked up goes first; a retry follows in the table's own order.
  assert.deepEqual(resolveTargets(people, 6).map(x => x.name),
    ['Company Link', 'Not Looked Up', 'Stopped By Bing', 'Unreadable', 'Bing Off Day']);
  assert.deepEqual(resolveTargets(people, 2).map(x => x.name), ['Company Link', 'Not Looked Up']);
  assert.deepEqual(resolveTargets(people, 0), []);
  // A pass Bing cut short leaves its two people retryable; the next press must
  // reach the ones it never got to, not ask Bing the same two names again.
  const eight = [p('Cut Short 1', { resolveState: 'unrelated' }), p('Cut Short 2', { resolveState: 'unrelated' }),
    p('Untried 1'), p('Untried 2'), p('Untried 3'), p('Untried 4'), p('Untried 5'), p('Untried 6')];
  assert.deepEqual(resolveTargets(eight, 6).map(x => x.name),
    ['Untried 1', 'Untried 2', 'Untried 3', 'Untried 4', 'Untried 5', 'Untried 6']);
  const later = eight.map(x => x.name.startsWith('Untried') ? { ...x, resolveState: 'no_match' } : x);
  assert.deepEqual(resolveTargets(later, 6).map(x => x.name), ['Cut Short 1', 'Cut Short 2'], 'and they are retried once the others had their turn');
  // the cap is clamped: a large setting never becomes "everyone"
  const twelve = Array.from({ length: 12 }, (_, i) => p('Person ' + i, {}));
  assert.equal(resolveTargets(twelve, 99).length, 10);
});

T('profile lookup: the query is for the person; a middle initial is retried without it', () => {
  assert.deepEqual(linkedinSearchQueries({ firstName: 'Nilesh', lastName: 'D Gupta', company: 'Lupin Limited' }), [
    'site:linkedin.com/in "Nilesh D Gupta"',
    'site:linkedin.com/in "Nilesh Gupta"',
    'site:linkedin.com/in "Nilesh D Gupta" Lupin Limited'
  ]);
  // no middle initial: unchanged
  assert.deepEqual(linkedinSearchQueries({ firstName: 'Asha', lastName: 'Shah', company: 'Acme Corp' }), [
    'site:linkedin.com/in "Asha Shah"',
    'site:linkedin.com/in "Asha Shah" Acme Corp'
  ]);
});

T('profile lookup: accepts the profile that names this person at this company, never a stranger', () => {
  const at = (firstName, lastName, company) => ({ firstName, lastName, company });
  const company = 'Meridian Industries';
  const real = {
    url: 'https://in.linkedin.com/in/rhea-malhotra-59446516',
    title: 'Rhea Malhotra - Meridian Consumer Products Limited | LinkedIn',
    snippet: 'With an investment of IDR 500 billion, this future-ready facility reflects our long-term commitment to …'
  };
  const stranger = {
    url: 'https://in.linkedin.com/in/rhea-malhotra',
    title: 'Rhea Malhotra - Executive Accountant at Harry Fashion LLP | LinkedIn',
    snippet: 'Executive Accountant at Harry Fashion LLP · Aspiring Product Manager with 2+ years of experience …'
  };
  const listing = {
    url: 'https://www.linkedin.com/pub/dir/Rhea/Malhotra',
    title: '2 "Rhea Malhotra" profiles | LinkedIn',
    snippet: 'View the profiles of professionals named "Rhea Malhotra" on LinkedIn.'
  };
  assert.equal(pickProfileResult([real, stranger, listing], at('Rhea', 'Malhotra', company)), PROFILE);
  assert.equal(pickProfileResult([stranger, listing, real], at('Rhea', 'Malhotra', company)), PROFILE, 'order does not matter');
  assert.equal(pickProfileResult([stranger, listing], at('Rhea', 'Malhotra', company)), '', 'same name, another employer');
  assert.equal(pickProfileResult([listing], at('Rhea', 'Malhotra', company)), '', 'a directory is not a profile');
  assert.equal(pickProfileResult([real], at('Rhea', 'Malhotra', 'Other Co')), '', 'right name, wrong company');
  // A headline that names no employer does not tie the name to this company.
  const unknown = { url: 'https://in.linkedin.com/in/rhea-malhotra-5591241', title: 'Rhea Malhotra - Mumbai, Maharashtra, India - LinkedIn', snippet: 'Location: Mumbai · 500+ connections on LinkedIn.' };
  assert.equal(pickProfileResult([unknown], at('Rhea', 'Malhotra', company)), '', 'same name, unknown employer');

  // When two results name the company, the one whose own headline does is stronger.
  const inTitle = { url: 'https://www.linkedin.com/in/rhea-malhotra-7', title: 'Rhea Malhotra - Chief Financial Officer, Meridian Consumer Products | LinkedIn', snippet: '' };
  const inSnippet = { url: 'https://www.linkedin.com/in/rhea-malhotra-9', title: 'Rhea Malhotra - Managing Director & Chief Executive Officer | LinkedIn', snippet: 'Feb 24, 2015 · Meridian Properties Limited has been ranked #1 globally …' };
  assert.equal(pickProfileResult([inSnippet, inTitle], at('Rhea', 'Malhotra', company)), 'https://www.linkedin.com/in/rhea-malhotra-7/');
  assert.equal(pickProfileResult([inSnippet], at('Rhea', 'Malhotra', company)), 'https://www.linkedin.com/in/rhea-malhotra-9/', 'the snippet still counts');

  // A middle initial may be dropped by the index; a different middle name is another person.
  const initial = at('Nilesh', 'D Gupta', 'Lupin Limited');
  assert.equal(pickProfileResult([{ url: 'https://www.linkedin.com/in/nilesh-gupta-1a2b3c', title: 'Nilesh Gupta - President, Lupin | LinkedIn' }], initial),
    'https://www.linkedin.com/in/nilesh-gupta-1a2b3c/');
  assert.equal(pickProfileResult([{ url: 'https://www.linkedin.com/in/nilesh-gupta-1a2b3c', title: 'Nilesh Das Gupta - President, Lupin | LinkedIn' }], initial),
    'https://www.linkedin.com/in/nilesh-gupta-1a2b3c/');
  assert.equal(pickProfileResult([{ url: 'https://www.linkedin.com/in/nilesh-gupta-1a2b3c', title: 'Nilesh Kumar Gupta - President, Lupin | LinkedIn' }], initial), '');
  assert.equal(pickProfileResult([{ url: 'https://www.linkedin.com/in/nilesh-gupta-1a2b3c', title: 'Nilesh Gupta - Vice President, Biocon | LinkedIn' }], initial), '');

  // The same two names in the other order belong to someone else.
  assert.equal(pickProfileResult([{ url: 'https://in.linkedin.com/in/rao-rhea-devika-328b093bb', title: 'Rao Rhea Devika - Chennai, Tamil Nadu, India - LinkedIn India', snippet: 'Honoured to be a part of … Meridian …' }],
    at('Devika', 'Rao', company)), '');
  assert.equal(pickProfileResult([{ url: 'https://in.linkedin.com/in/rao-rhea-devika-328b093bb', title: 'Priya Rao heads Meridian Research - LinkedIn' }],
    at('Devika', 'Rao', company)), '', 'a name inside other words is not the name');

  // A same-name profile with no company is reported for a hand check, never used.
  const noCompany = { url: 'https://in.linkedin.com/in/rhea-malhotra-9', title: 'Rhea Malhotra - Managing Director & Chief Executive Officer | LinkedIn', snippet: '' };
  assert.equal(pickProfileResult([noCompany], at('Rhea', 'Malhotra', company)), '');
  assert.equal(unprovenProfile([noCompany], at('Rhea', 'Malhotra', company)), 'https://www.linkedin.com/in/rhea-malhotra-9/');
  assert.equal(unprovenProfile([real], at('Rhea', 'Malhotra', company)), '', 'nothing to check once it is proven');
  assert.equal(unprovenProfile([noCompany], at('Rhea', 'Malhotra', '')), '', 'with no company known, the name alone is the evidence');
  assert.equal(unprovenProfile([{ url: 'https://en.wikipedia.org/wiki/Rhea', title: 'Rhea Malhotra - Wikipedia' }], at('Rhea', 'Malhotra', company)), '', 'not a profile');

  // Whether a page has anything to do with the person: first name and surname as whole words.
  assert.equal(resultMentionsName({ title: 'Arun Nair joins Meridian Industries as Chief Operating Officer' }, at('Arun', 'Nair', company)), true);
  assert.equal(resultMentionsName({ title: 'Nilesh - Wikipedia', snippet: 'Nilesh is a given name. Gupta is a surname.' }, at('Nilesh', 'D Gupta', company)), true);
  assert.equal(resultMentionsName({ title: 'Manually Sync Offline Files in Windows', snippet: 'Work Folders and Offline Files support' }, at('Arun', 'Nair', company)), false);
  assert.equal(resultMentionsName({ title: 'Rhea', snippet: '' }, at('Rhea', 'Malhotra', company)), false, 'a first name alone is not the person');
  assert.equal(resultMentionsName({ title: 'Rhea Malhotra', snippet: '' }, at('Rhea', 'Malhotra', company)), true, 'the name alone is enough for a page to be about the person');
});

T('blank LinkedIn cell: each state says why it is empty', () => {
  const why = (person) => blankProfileReason(person);
  assert.match(why({}), /not looked up yet/i);
  assert.match(why({ resolveState: 'no_match' }), /no profile naming this person/i);
  assert.match(why({ resolveState: 'empty' }), /Bing has no results for it at all/i);
  assert.match(why({ resolveState: 'unrelated' }), /do not mention this person at all[\s\S]*try again later/i);
  // A same-name profile that names no company: worth a hand check, never auto-filled.
  assert.match(why({ name: 'Gaurav Pandey', resolveState: 'no_match', resolveDetail: 'unproven' }),
    /does not mention this company, so it was not used\. To check it yourself, search for: site:linkedin\.com\/in "Gaurav Pandey"/);
  assert.match(why({ resolveState: 'no_name' }), /name is too incomplete/i);
  assert.match(why({ resolveState: 'captcha' }), /human check/i);
  assert.match(why({ resolveState: 'consent' }), /human check|consent/i);
  assert.match(why({ resolveState: 'error' }), /could not be read/i);
  for (const state of ['', 'no_match', 'no_name', 'captcha', 'consent', 'error', 'empty', 'unrelated']) {
    assert.doesNotMatch(why({ name: 'A B', resolveState: state }), /https?:\/\//i, 'a reason is text, never an address');
  }
});

T('lookup summaries: the counts and the real reason a lookup stopped', () => {
  const comp = (resolve) => ({ discovery: { resolve } });
  assert.equal(lookupSummaryText([]), '');
  assert.equal(lookupSummaryText([comp({ attempts: 0, resolved: 0, state: 'off' })]), '');
  assert.equal(lookupSummaryText([comp({ attempts: 4, resolved: 1, state: 'ok' }), comp({ attempts: 2, resolved: 2, state: 'ok' })]),
    ' · profile lookup: 3/6 found');
  assert.match(lookupSummaryText([comp({ attempts: 2, resolved: 0, state: 'blocked' })]),
    / · profile lookup: 0\/2 found — stopped by a Bing check: finish it, then press Find missing LinkedIn URLs$/);
  assert.match(lookupSummaryText([comp({ attempts: 2, resolved: 0, state: 'blocked', reason: 'unrelated' })]),
    /Bing answered with unrelated results: try Find missing LinkedIn URLs later$/);
  assert.match(lookupSummaryText([comp({ attempts: 2, resolved: 0, state: 'blocked', reason: 'error' })]),
    /Bing could not be read: try Find missing LinkedIn URLs again$/);
  assert.equal(lookupTitleText({}), '');
  assert.equal(lookupTitleText(comp({ attempts: 5, resolved: 2, state: 'ok' })), 'profile lookup: 2/5');
});

T('"Find missing" control: shown only when a press would look someone up, and it says what it does', () => {
  const person = (name, extra) => ({ name, ...extra });
  const done = (people) => ({ status: 'done', name: 'Meridian Industries', people });
  const view = (job, max) => findMissingView(job, max);
  // nothing to look up: everyone has an address, or was already searched for
  const complete = { results: [done([person('A B', { url: PROFILE }), person('C D', { url: PROFILE })])] };
  assert.equal(view(complete).showButton, false);
  assert.equal(findMissingNote(view(complete), complete), '', 'no note when nothing is missing');
  const searched = { results: [done([person('A B', { url: PROFILE }), person('C D', { resolveState: 'no_match' })])] };
  assert.equal(view(searched).showButton, false);
  assert.match(findMissingNote(view(searched), searched), /1 person has no LinkedIn URL: no profile turned up that ties this person to this company, so the cell stays empty rather than guessed\. Hover a cell for the reason\./);
  // The same sentence has to hold for every other finished state, not only a plain miss.
  for (const extra of [{ resolveState: 'empty' }, { resolveState: 'no_name' }, { resolveState: 'no_match', resolveDetail: 'unproven' }]) {
    const finished = { results: [done([person('C D', extra)])] };
    assert.equal(view(finished).showButton, false, JSON.stringify(extra));
    assert.match(findMissingNote(view(finished), finished), /no profile turned up that ties this person to this company/);
  }

  const open = { results: [done([person('A B', { url: PROFILE }), person('C D', {}), person('E F', { resolveState: 'captcha' })])] };
  assert.deepEqual([view(open).showButton, view(open).without, view(open).toTry, view(open).cap], [true, 2, 2, 6]);
  const note = findMissingNote(view(open), open);
  assert.match(note, /2 people have no LinkedIn URL yet/);
  assert.match(note, /up to 6 per company per press/, 'the cap is stated');
  assert.match(note, /about 2 seconds apart/, 'the pacing is stated');
  assert.match(note, /stops if Bing asks for a human check/, 'the Bing outcome is stated');

  // research running, paused, or a lookup already in flight: never a second press
  assert.equal(view({ ...open, running: true }).showButton, false);
  assert.equal(view({ ...open, paused: true }).showButton, false);
  assert.equal(view({ ...open, finding: { total: 2, done: 1 } }).showButton, false);
  assert.match(findMissingNote(view({ ...open, finding: { total: 2, done: 1 } }), { ...open, finding: { total: 2, done: 1 } }), /Looking up LinkedIn profiles — 1 of 2/);
  // a company still being researched is not part of the count
  assert.equal(view({ results: [{ status: 'working', people: [person('A B', {})] }] }).without, 0);
  // a possibly-past role is not exported, so it is not looked up either
  assert.equal(view({ results: [done([person('Old Hand', { currentEmployer: 'review-past' })])] }).without, 0);
  // what Bing said when it stopped is shown as long as people are still missing
  const stopped = { ...open, attention: 'Bing needs a human check before LinkedIn profiles can be looked up.' };
  assert.match(findMissingNote(view(stopped), stopped), /Bing needs a human check/);
  // Partly searched: the note says how many a press would really look up
  const partly = { results: [done([person('A B', { url: PROFILE }), person('C D', { resolveState: 'no_match' }), person('E F', {})])] };
  assert.match(findMissingNote(view(partly), partly),
    /^2 people have no LinkedIn URL; 1 of them has not been searched for yet\. Looks this person up on Bing — up to 6 per company per press/);
  const rest = { results: [done([person('A B', { url: PROFILE }), person('C D', { resolveState: 'no_match' }), person('E F', {}), person('G H', {})])] };
  assert.match(findMissingNote(view(rest), rest), /^3 people have no LinkedIn URL; 2 of them have not been searched for yet\. Looks these people up/);
});

T('"Find missing" control: the message after a press reports the real outcome', () => {
  assert.match(findMissingOutcome({ ok: true, state: 'ok', attempts: 4, resolved: 2, stillMissing: 2, leftToTry: 0 }),
    /Looked up 4 people: found 2 profiles\. 2 have no profile that search returns — left empty, never guessed\./);
  assert.match(findMissingOutcome({ ok: true, state: 'ok', attempts: 6, resolved: 3, stillMissing: 9, leftToTry: 6 }),
    /found 3 profiles\. Press again to continue/);
  assert.match(findMissingOutcome({ ok: true, state: 'ok', attempts: 1, resolved: 1, stillMissing: 0, leftToTry: 0 }),
    /Looked up 1 person: found 1 profile\.$/);
  assert.match(findMissingOutcome({ ok: true, state: 'blocked', reason: 'captcha' }), /human check.*press again/);
  assert.match(findMissingOutcome({ ok: true, state: 'blocked', reason: 'error' }), /could not be read.*press again/);
  assert.match(findMissingOutcome({ ok: true, state: 'blocked', reason: 'unrelated' }), /unrelated to the names.*Try again later/);
  assert.match(findMissingOutcome({ ok: true, state: 'none', stillMissing: 2 }), /2 people have no LinkedIn URL, and there is no one left to look up/);
  assert.match(findMissingOutcome({ ok: true, state: 'none', stillMissing: 0 }), /already has a LinkedIn URL/);
  assert.match(findMissingOutcome({ ok: false, error: 'Research is still running — the lookup starts once it has finished.' }),
    /did not start: Research is still running/);
  assert.match(findMissingOutcome(undefined), /did not start: no answer/);
});

T('stale results: a stored value that is not a person profile never reaches the CSV', () => {
  const comp = {
    name: 'Meridian Industries', status: 'done',
    people: [
      { name: 'Old Listing', url: 'https://www.linkedin.com/pub/dir/' },
      { name: 'Company Link', url: 'https://www.linkedin.com/company/meridian-industries-group/' },
      { name: 'Look Alike', url: 'https://notlinkedin.com/in/look-alike/' },
      { name: 'Sub Page', url: 'https://in.linkedin.com/in/sub-page-123/details/experience/?trk=x' }
    ]
  };
  const rows = readCsv(buildCSV([comp])).slice(1);
  assert.equal(rows[0][9], '');
  assert.equal(rows[1][9], '');
  assert.equal(rows[2][9], '');
  assert.equal(rows[3][9], 'https://www.linkedin.com/in/sub-page-123/', 'the profile a sub-page belongs to');
});

const anchor = (href, innerText) => ({ href, innerText, closest() { return null; }, parentElement: null });

T('extractBingResults: /pub/ profiles and profile sub-pages are read as that person', () => {
  const pubWrapped = 'https://www.bing.com/ck/a?!&p=1&u=a1' +
    Buffer.from('https://www.linkedin.com/pub/devika-rao/').toString('base64url') + '&ntb=1';
  const anchors = [
    anchor(pubWrapped, 'Devika Rao - Company Secretary, Meridian Industries | LinkedIn'),
    anchor('https://in.linkedin.com/in/rhea-malhotra-59446516/details/experience/?trk=x', 'Rhea Malhotra - Meridian Consumer Products Limited | LinkedIn'),
    anchor('https://www.linkedin.com/pub/dir/Rhea/Malhotra', '2 "Rhea Malhotra" profiles | LinkedIn'),
    anchor('https://www.linkedin.com/company/meridian-industries-group/', 'Meridian Industries | LinkedIn')
  ];
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const oldDocument = globalThis.document;
  const hadLocation = Object.prototype.hasOwnProperty.call(globalThis, 'location');
  const oldLocation = globalThis.location;
  globalThis.document = {
    title: 'Bing results',
    body: { innerText: 'Search results' },
    querySelector(selector) { return selector === '#b_results' ? {} : null; },
    querySelectorAll(selector) {
      if (selector === '#b_results li.b_algo') return [];
      if (selector === 'a[href]') return anchors;
      return [];
    }
  };
  globalThis.location = { href: 'https://www.bing.com/search?q=acme' };
  try {
    const out = extractBingResults();
    assert.equal(out.profileResultCount, 2);
    assert.deepEqual(out.results.map(r => r.url).sort(), [
      'https://www.linkedin.com/in/rhea-malhotra-59446516/',
      'https://www.linkedin.com/pub/devika-rao/'
    ]);
  } finally {
    if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
    if (hadLocation) globalThis.location = oldLocation; else delete globalThis.location;
  }
});

/** A company page as extractOfficialLeadership reads it: JSON-LD blocks and headings. */
function companyPage({ ld = [], heads = [], links = {} } = {}) {
  // links[name] are the LinkedIn links inside the element around the heading "name".
  heads.forEach(h => {
    h.parentElement = {
      innerText: h.innerText,
      querySelectorAll(selector) { return selector.indexOf('linkedin.com') !== -1 ? (links[h.innerText] || []) : []; }
    };
  });
  return {
    document: {
      title: 'Leadership | Meridian Industries',
      body: { innerText: 'Leadership' },
      querySelector() { return null; },
      querySelectorAll(selector) {
        if (selector === 'script[type="application/ld+json"]') return ld.map(text => ({ textContent: JSON.stringify(text) }));
        if (selector === 'h1,h2,h3,h4,h5') return heads;
        return [];
      }
    },
    location: { href: 'https://www.meridian.example/leadership', hostname: 'www.meridian.example' }
  };
}

function readCompanyPage(setup) {
  const page = companyPage(setup);
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const oldDocument = globalThis.document;
  const hadLocation = Object.prototype.hasOwnProperty.call(globalThis, 'location');
  const oldLocation = globalThis.location;
  globalThis.document = page.document;
  globalThis.location = page.location;
  try {
    return extractOfficialLeadership();
  } finally {
    if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
    if (hadLocation) globalThis.location = oldLocation; else delete globalThis.location;
  }
}

const leader = (tagName, text) => ({ tagName, innerText: text, nextElementSibling: null, parentElement: null });

T('company page: the one profile link in a leader card is that leader\'s address, as published', () => {
  const heads = [leader('H2', 'Leadership'), leader('H3', 'Rhea Malhotra'), leader('H4', 'Chief Financial Officer')];
  const out = readCompanyPage({ heads, links: { 'Rhea Malhotra': [{ href: 'https://in.linkedin.com/in/rhea-malhotra-59446516?trk=org-employees' }] } });
  assert.equal(out.candidates.length, 1, JSON.stringify(out.candidates));
  assert.equal(out.candidates[0].profileUrl, PROFILE, JSON.stringify(out.candidates));
  // It is a link the company published, not a search hit: the record says so.
  const accepted = officialPageCandidate(
    { ...out.candidates[0], url: 'https://www.meridian.example/leadership', pageTitle: 'Leadership | Meridian Industries' },
    'https://www.meridian.example', 'Meridian Industries');
  assert.equal(accepted.profileUrl, PROFILE);
  assert.equal(accepted.sourceType, 'official');
  assert.equal(accepted.urlVerified, undefined, 'reading a link is not a verified profile');
});

T('company page: an ambiguous or non-person link is nobody\'s address', () => {
  const heads = [leader('H2', 'Leadership'), leader('H3', 'Rhea Malhotra'), leader('H4', 'Chief Financial Officer')];
  const card = (links) => readCompanyPage({ heads, links: { 'Rhea Malhotra': links } }).candidates[0].profileUrl;
  assert.equal(card([
    { href: 'https://www.linkedin.com/in/rhea-malhotra-59446516/' }, { href: 'https://www.linkedin.com/in/other-person/' }
  ]), '', 'two links in one card');
  assert.equal(card([{ href: 'https://www.linkedin.com/pub/dir/Rhea/Malhotra' }]), '', 'a directory listing');
  assert.equal(card([{ href: 'https://www.linkedin.com/company/meridian-industries-group/' }]), '', 'the company page link');
  assert.equal(card([{ href: 'https://meridian.example/linkedin.com/in/rhea-malhotra/' }]), '', 'a look-alike host');
});

T('company page: structured data keeps the address it was given', () => {
  const heads = [leader('H2', 'Leadership'), leader('H3', 'Devika Rao'), leader('H4', 'Executive Director')];
  const person = (sameAs) => ({ '@type': 'Person', name: 'Devika Rao', jobTitle: 'Executive Director', sameAs });
  const pub = readCompanyPage({
    ld: [person(['https://www.linkedin.com/pub/devika-rao/'])],
    heads
  });
  assert.equal(pub.candidates[0].profileUrl, 'https://www.linkedin.com/pub/devika-rao/', '/pub/ is not rewritten into /in/');
  const lookAlike = readCompanyPage({
    ld: [person(['https://linkedin.com.meridian.example/in/devika-rao/'])],
    heads
  });
  assert.equal(lookAlike.candidates[0].profileUrl, '');
  const listing = readCompanyPage({
    ld: [person(['https://www.linkedin.com/pub/dir/Devika/Rao'])],
    heads
  });
  assert.equal(listing.candidates[0].profileUrl, '');
});

T('company page: a leader named twice keeps the card that carries the link', () => {
  // The structured block names her without a link; her visible card has exactly one.
  const heads = [leader('H2', 'Leadership'), leader('H3', 'Rhea Malhotra'), leader('H4', 'Chief Financial Officer')];
  const out = readCompanyPage({
    ld: [{ '@type': 'Person', name: 'Rhea Malhotra', jobTitle: 'Chief Financial Officer' }],
    heads, links: { 'Rhea Malhotra': [{ href: 'https://www.linkedin.com/in/rhea-malhotra-59446516/' }] }
  });
  assert.equal(out.candidates.length, 1);
  assert.equal(out.candidates[0].role, 'Chief Financial Officer', 'the first role statement is kept');
  assert.equal(out.candidates[0].profileUrl, PROFILE);
});

// ---- profile search key: what the lookup asks before Bing ----------------------
// Answers below are in the two providers' documented shapes: Serper's `organic`
// list and Brave's `web.results`. Only the network is stood in for.

const withKeys = (keys, extra = {}) =>
  ({ ...DEFAULT_SETTINGS, keys: { ...DEFAULT_SETTINGS.keys, ...keys }, ...extra });
const serperAnswer = (organic) => ({ searchParameters: { q: 'x', type: 'search' }, organic });
const braveAnswer = (results) => ({ query: { original: 'x' }, web: { results, type: 'SearchResults' } });

T('search key: with no key saved the lookup reads Bing alone', () => {
  assert.equal(activeSearchProvider(withKeys({})), '');
  assert.equal(activeSearchProvider(DEFAULT_SETTINGS), '');
  assert.equal(activeSearchProvider(null), '');
});

T('search key: a saved key is used, whichever row it was saved in', () => {
  assert.equal(activeSearchProvider(withKeys({ serper: 'k' })), 'serper');
  assert.equal(activeSearchProvider(withKeys({ brave: 'k' })), 'brave', 'saved in the other row');
  assert.equal(activeSearchProvider(withKeys({ serper: 'k', brave: 'k' })), 'serper', 'the chosen one');
  assert.equal(activeSearchProvider(withKeys({ serper: 'k', brave: 'k' }, { searchProvider: 'brave' })), 'brave');
  // "Bing only" is honoured, even with a key saved.
  assert.equal(activeSearchProvider(withKeys({ serper: 'k' }, { searchProvider: 'bing' })), '');
});

T('search key: the key travels in a header, never in the address', () => {
  const serper = searchRequest('serper', 's3cr3t-key', 'site:linkedin.com/in "A B"');
  assert.equal(serper.url, SEARCH_PROVIDERS.serper.endpoint);
  assert.equal(serper.init.method, 'POST');
  assert.equal(serper.init.headers['X-API-KEY'], 's3cr3t-key');
  assert.deepEqual(JSON.parse(serper.init.body), { q: 'site:linkedin.com/in "A B"', num: 10 });

  const brave = searchRequest('brave', 'tok-en', 'site:linkedin.com/in "A B"', { count: 7 });
  assert.equal(brave.init.method, 'GET');
  assert.equal(brave.init.headers['X-Subscription-Token'], 'tok-en');
  const url = new URL(brave.url);
  assert.equal(url.origin + url.pathname, SEARCH_PROVIDERS.brave.endpoint);
  assert.equal(url.searchParams.get('q'), 'site:linkedin.com/in "A B"');
  assert.equal(url.searchParams.get('count'), '7');
  for (const r of [serper, brave]) {
    assert.ok(!String(r.url).includes('s3cr3t') && !String(r.url).includes('tok-en'), r.url);
  }
});

T('search key: a request that cannot be made is refused before any network call', () => {
  assert.throws(() => searchRequest('serper', '', 'q'), /No Serper key saved/);
  assert.throws(() => searchRequest('serper', 'k', '  '), /No search query/);
  assert.throws(() => searchRequest('unknown', 'k', 'q'), /Unknown search provider/);
  // The two documented public endpoints; no setting can redirect them.
  assert.deepEqual(Object.values(SEARCH_PROVIDERS).map(p => p.endpoint), [
    'https://google.serper.dev/search', 'https://api.search.brave.com/res/v1/web/search'
  ]);
});

T('search key: each provider\'s answer is read into the one shape the lookup uses', () => {
  const serper = readSearchAnswer('serper', 200, serperAnswer([
    { title: 'A B - Chief <b>Financial</b> Officer - Acme | LinkedIn', link: 'https://www.linkedin.com/in/a-b/',
      snippet: 'Chief Financial Officer at <b>Acme</b>.', position: 1 },
    { title: 'A B - Wikipedia', link: 'https://en.wikipedia.org/wiki/A_B', snippet: '', position: 2 },
    { title: '', link: 'https://www.linkedin.com/in/a-b/' }        // the same address again: one result
  ]));
  assert.equal(serper.state, 'ok');
  assert.deepEqual(serper.results, [
    { title: 'A B - Chief Financial Officer - Acme | LinkedIn', url: 'https://www.linkedin.com/in/a-b/', snippet: 'Chief Financial Officer at Acme.' },
    { title: 'A B - Wikipedia', url: 'https://en.wikipedia.org/wiki/A_B', snippet: '' }
  ]);
  const brave = readSearchAnswer('brave', 200, braveAnswer([
    { title: 'A B - Acme | LinkedIn', url: 'https://in.linkedin.com/in/a-b', description: 'Chief Financial Officer.' }
  ]));
  assert.deepEqual(brave.results,
    [{ title: 'A B - Acme | LinkedIn', url: 'https://in.linkedin.com/in/a-b', snippet: 'Chief Financial Officer.' }]);
  // It is the shape the strict matcher reads, so the rule is the same as for Bing.
  assert.equal(pickProfileResult(serper.results, { firstName: 'A', lastName: 'B', company: 'Acme' }), 'https://www.linkedin.com/in/a-b/');
  assert.equal(pickProfileResult(serper.results, { firstName: 'A', lastName: 'B', company: 'Other Co' }), '',
    'a profile at another company is not this person');
});

T('search key: no results is an answer, and a failure is named for what it is', () => {
  assert.deepEqual(readSearchAnswer('serper', 200, serperAnswer([])), { state: 'ok', results: [], message: '' });
  assert.deepEqual(readSearchAnswer('serper', 200, {}), { state: 'ok', results: [], message: '' });
  assert.equal(readSearchAnswer('serper', 200, null).state, 'error', 'a 200 that is not the JSON it should be');
  assert.equal(readSearchAnswer('serper', 200, 'not json').state, 'error');
  for (const status of [401, 403, 422]) {
    const a = readSearchAnswer('serper', status, { message: 'Unauthorized' });
    assert.equal(a.state, 'no-key');
    assert.match(a.message, /Serper did not accept the key/);
  }
  for (const status of [402, 429]) assert.equal(readSearchAnswer('brave', status, null).state, 'quota');
  assert.match(readSearchAnswer('brave', 429, null).message, /Brave Search has no free queries left/);
  const down = readSearchAnswer('brave', 503, null);
  assert.equal(down.state, 'error');
  assert.match(down.message, /could not be read \(HTTP 503\)/);
  // A failure never carries results that could be used.
  for (const a of [down, readSearchAnswer('serper', 403, null)]) assert.deepEqual(a.results, []);
});

T('search key: the Test button says whether a lookup will work', () => {
  assert.match(SEARCH_TEST_QUERY, /^site:linkedin\.com\/in "[^"]+"$/);
  const good = searchTestOutcome('serper', readSearchAnswer('serper', 200, serperAnswer([
    { title: 'Satya Nadella - Microsoft | LinkedIn', link: 'https://www.linkedin.com/in/satyanadella/' }
  ])));
  assert.deepEqual([good.ok, good.message], [true, 'OK — Serper returned 1 LinkedIn profile for ' + SEARCH_TEST_QUERY]);
  const rejected = searchTestOutcome('serper', readSearchAnswer('serper', 403, null));
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /did not accept the key/);
  const none = searchTestOutcome('brave', readSearchAnswer('brave', 200, braveAnswer([
    { title: 'Satya Nadella - Wikipedia', url: 'https://en.wikipedia.org/wiki/Satya_Nadella' }
  ])));
  assert.equal(none.ok, false);
  assert.match(none.error, /key was accepted, but the answer held no LinkedIn profile/);
});

T('search key: the two providers are rows of the key vault, with status and expiry', () => {
  assert.ok(KEY_PROVIDERS.includes('serper') && KEY_PROVIDERS.includes('brave'));
  assert.ok(emptyKeyMeta().serper && emptyKeyMeta().brave);
  assert.equal(DEFAULT_SETTINGS.keys.serper, '');
  assert.equal(DEFAULT_SETTINGS.keys.brave, '');
  assert.equal(DEFAULT_SETTINGS.searchProvider, 'serper', 'a key, once saved, is used without another setting');
});

T('search key: a cell says where a found address came from', () => {
  assert.equal(foundByLabel({ foundBy: 'serper' }), 'Found by a profile search through Serper');
  assert.equal(foundByLabel({ foundBy: 'brave' }), 'Found by a profile search through Brave Search');
  assert.equal(foundByLabel({ foundBy: 'bing' }), 'Found by a profile search on Bing');
  assert.equal(foundByLabel({}), 'Found by a profile search', 'an address found before the source was kept');
});

T('search key: the message after a pass that could not use the key says so first', () => {
  const res = { ok: true, state: 'ok', attempts: 4, resolved: 1, stillMissing: 3, leftToTry: 0,
    keyError: 'Serper did not accept the key. Check it in Settings.' };
  assert.match(findMissingOutcome(res),
    /^Serper did not accept the key\. Check it in Settings\. Bing was used instead\. Looked up 4 people: found 1 profile\./);
  assert.ok(findMissingOutcome({ ...res, keyError: '' }).startsWith('Looked up 4 people'));
});

T('search key: the line under the button names the source a press will really ask', () => {
  const job = () => ({ results: [company('Acme Corp', [person('A B')])] });
  const note = (search) => findMissingNote(findMissingView(job(), 6, search), job());
  assert.match(note(''), /Looks this person up on Bing — up to 6 per company per press, about 2 seconds apart; stops if Bing asks for a human check\.$/);
  assert.match(note('serper'), /Looks this person up through Serper — up to 6 per company per press, about 2 seconds apart\.$/);
  assert.match(note('brave'), /Looks this person up through Brave Search — up to 6 per company per press, about 2 seconds apart\.$/);
  assert.equal(findMissingView(job(), 6, 'unknown').search, '', 'an unknown source is none');
});

T('search key: Bing\'s unrelated page is explained as a limit, with the way out', () => {
  assert.match(blankProfileReason({ resolveState: 'unrelated' }),
    /how Bing answers while it limits automated searches from a network[\s\S]*not a sign that there is no profile[\s\S]*add a profile search key in Settings/);
  assert.match(findMissingOutcome({ ok: true, state: 'blocked', reason: 'unrelated' }),
    /unrelated to the names[\s\S]*limits automated searches from a network[\s\S]*Nothing is guessed[\s\S]*add a free profile search key in Settings/);
});

T('search key: Troubleshoot points at the key only when there is none to use', () => {
  const missing = company('Acme Corp', [person('A B')]);
  let f = findingOf(diagnose(withResults([missing])), 'setting-search');
  assert.equal(f.level, 'info');
  assert.equal(f.fix, 'open-settings');
  assert.match(f.title, /No profile search key is saved/);
  assert.match(f.detail, /1 person has no LinkedIn URL[\s\S]*free Serper key/);
  // Everyone has an address: nothing to look up, so nothing to suggest.
  assert.equal(findingOf(diagnose(withResults([acme()])), 'setting-search'), null);
  // A working key is a note, not a problem.
  f = findingOf(diagnose(withResults([missing], { settings: { ...facts().settings, searchKey: true } })), 'setting-search');
  assert.equal(f.level, 'info');
  assert.equal(f.fix, null);
  assert.match(f.title, /Profile search: Serper \(key saved\)/);
  // "Bing only" was chosen on purpose: respected, not second-guessed.
  assert.equal(findingOf(diagnose(withResults([missing], {
    settings: { ...facts().settings, searchProvider: 'bing' } })), 'setting-search'), null);
  // The key is saved but was not accepted: that is worth a warning.
  const rejected = withResults([missing], { settings: { ...facts().settings, searchKey: true } });
  rejected.job.searchKeyError = 'Serper did not accept the key. Check it in Settings.';
  f = findingOf(diagnose(rejected), 'setting-search');
  assert.equal(f.level, 'warn');
  assert.equal(f.fix, 'open-settings');
  assert.match(f.detail, /Serper did not accept the key[\s\S]*read Bing’s results page instead/);
});

// ---- the real worker, end to end ------------------------------------------------
// background.js runs unmodified against a small Chrome stand-in. Every page it
// opens is a fixed result page in the shape Bing, LinkedIn and a company site
// really return, so each run below repeats exactly and nothing touches the network.

const realSetTimeout = globalThis.setTimeout;
const SITE = 'https://www.meridian.example';
const COMPANY_PAGE = 'https://www.linkedin.com/company/meridian-industries-group/';
const bingWrapped = (url) => 'https://www.bing.com/ck/a?!&p=1&u=a1' +
  Buffer.from(url).toString('base64url') + '&ntb=1';
const queryOf = (url) => { try { return new URL(url).searchParams.get('q') || ''; } catch (e) { return ''; } };

// The worker paces its real page loads in seconds; here every wait is 1 ms.
function fastTimers(on) {
  globalThis.setTimeout = on
    ? (fn, ms, ...rest) => realSetTimeout(fn, 1, ...rest)
    : realSetTimeout;
}

/** A Bing page as the injected extractor reads it: one result card per row. */
function bingPage(results, mood) {
  if (mood === 'captcha') {
    return { doc: { title: 'Verify you are human', body: { innerText: 'Verify you are human' }, querySelector() { return null; }, querySelectorAll() { return []; } } };
  }
  if (mood === 'consent') {
    return { doc: { title: 'Bing', body: { innerText: 'Before you continue to Bing' }, querySelector() { return null; }, querySelectorAll() { return []; } } };
  }
  const cards = results.map(r => {
    const card = { innerText: r.title + ' ' + (r.snippet || '') };
    const anchor = { href: r.href || r.url, innerText: r.title, closest() { return card; }, parentElement: card };
    card.querySelector = s => s === 'h2 a' ? anchor
      : (s === '.b_caption p' ? { innerText: r.snippet || '' } : null);
    return card;
  });
  return {
    doc: {
      title: 'Bing', body: { innerText: 'Search' },
      querySelector(s) { return s === '#b_results' ? {} : null; },
      querySelectorAll(s) { return s === '#b_results li.b_algo' ? cards : []; }
    }
  };
}

const LI_COMPANY = {
  found: true, authwall: false, blocked: false, name: 'Meridian Industries', industry: 'Chemicals',
  size: '10,001+ employees', hq: 'Mumbai, Maharashtra, India', website: SITE + '/'
};
const LEADERS = [
  { name: 'Rhea Malhotra', role: 'Chief Financial Officer' },
  { name: 'Devika Rao', role: 'Executive Director' },
  { name: 'Arun Nair', role: 'Chief Operating Officer' },
  { name: 'Kiran Shah', role: 'President' }
];
const leadershipPage = (candidates, extra) => Object.assign({
  blocked: false, title: 'Leadership | Meridian Industries', url: SITE + '/leadership', candidates, links: [],
  page: { title: 'Leadership | Meridian Industries', description: '', text: 'Our leadership', structured: null, linkedinUrl: '' }
}, extra || {});
const homePage = () => leadershipPage([], {
  url: SITE + '/', title: 'Meridian Industries',
  links: [{ url: SITE + '/leadership', text: 'Leadership', score: 2 }],
  page: { title: 'Meridian Industries', description: '', text: 'Welcome', structured: null, linkedinUrl: '' }
});
const WITHOUT_PROFILES = [
  { url: 'https://en.wikipedia.org/wiki/Meridian', title: 'Meridian - Wikipedia', snippet: 'Meridian may refer to:' },
  { url: SITE + '/news', title: 'News | Meridian Industries', snippet: 'Press releases.' }
];
/** Pages that name the person but are not LinkedIn: a real "no profile", as Bing answers it. */
const namedResults = (name) => {
  const [first, last] = name.split(' ');
  return [
    { url: SITE + '/news/' + name.toLowerCase().replace(/\s+/g, '-'), title: name + ' speaks at an industry event', snippet: 'Read the keynote summary.' },
    { url: 'https://en.wikipedia.org/wiki/' + first + '_(given_name)', title: first + ' (given name) - Wikipedia', snippet: first + ' is a given name.' },
    { url: 'https://en.wikipedia.org/wiki/' + last, title: last + ' - Wikipedia', snippet: last + ' is a surname.' }
  ];
};
const namedButNotLinkedIn = (name) => bingPage(namedResults(name));
// What Bing really returned for people's names: the profile next to a
// same-name stranger and a /pub/dir/ listing, wrapped in Bing's redirect.
const NAME_PAGES = {
  'Rhea Malhotra': () => bingPage([
    {
      href: bingWrapped('https://in.linkedin.com/in/rhea-malhotra-59446516?trk=public_profile_browsemap'),
      title: 'Rhea Malhotra - Meridian Consumer Products Limited | LinkedIn',
      snippet: 'With an investment of IDR 500 billion, this future-ready facility reflects our long-term commitment to …'
    },
    {
      href: bingWrapped('https://in.linkedin.com/in/rhea-malhotra'),
      title: 'Rhea Malhotra - Executive Accountant at Harry Fashion LLP | LinkedIn',
      snippet: 'Executive Accountant at Harry Fashion LLP · Aspiring Product Manager with 2+ years of experience …'
    },
    {
      url: 'https://www.linkedin.com/pub/dir/Rhea/Malhotra',
      title: '2 "Rhea Malhotra" profiles | LinkedIn',
      snippet: 'View the profiles of professionals named "Rhea Malhotra" on LinkedIn.'
    }
  ]),
  'Devika Rao': () => bingPage([
    { url: 'https://www.linkedin.com/pub/devika-rao/', title: 'Devika Rao - Executive Director, Meridian Industries | LinkedIn' }
  ]),
  'Kiran Shah': () => bingPage([
    { url: 'https://in.linkedin.com/in/kiran-shah-9302671', title: 'Kiran Shah - Deloitte Consulting | LinkedIn' },
    ...namedResults('Kiran Shah')
  ]),
  // Nothing about this person is on LinkedIn; Bing answers with pages that do name them.
  'Arun Nair': () => namedButNotLinkedIn('Arun Nair')
};
// A person query is `site:linkedin.com/in "<Name>"`, with or without the company
// after it. The company's own queries start the same way, so the name decides.
const personNameIn = (q) => Object.keys(NAME_PAGES).find(n => q === 'site:linkedin.com/in "' + n + '"' ||
  q.startsWith('site:linkedin.com/in "' + n + '" '));
const isPersonQuery = (q) => !!personNameIn(q);
const personPageFor = (q) => NAME_PAGES[personNameIn(q)]();

/** The "normal" site: the company is on LinkedIn, its leadership page names people without links, and no company query returns a profile. */
function companySite(url, leaders) {
  if (/bing\.com\/search\?/.test(url)) {
    const q = queryOf(url);
    return isPersonQuery(q) ? personPageFor(q) : bingPage(WITHOUT_PROFILES);
  }
  if (/linkedin\.com\/company\//.test(url)) return { data: LI_COMPANY };
  // the crawler opens the site with and without the "www." prefix
  if (/^https:\/\/(?:www\.)?meridian\.example\/leadership\/?$/.test(url)) return { data: leadershipPage(leaders || LEADERS) };
  if (/^https:\/\/(?:www\.)?meridian\.example\//.test(url)) return { data: homePage() };
  return null;
}
const COMPANY_QUERY = /Meridian Industries" \("CEO"/;

/**
 * Boots a fresh copy of background.js on a stand-in for the Chrome APIs.
 * `respond(url)` returns the page the worker finds at that address:
 *   { doc }  a Bing page, read by the real extractor
 *   { data } what a LinkedIn/company page extractor returns
 *   { slow } ms to wait first   { fail } the tab cannot be read
 * `fetch` stands in for the network: the search APIs answer from there.
 */
async function startWorker({ respond, settings, job, fetch: fakeFetch }) {
  const store = {};
  if (settings) store.settings = settings;
  if (job) store.job = job;
  const tabs = new Map();
  let nextId = 10;
  let handler = null;
  const notes = [];
  const opened = [];
  const clone = (v) => v === undefined ? undefined : JSON.parse(JSON.stringify(v));
  globalThis.chrome = {
    storage: { local: {
      get: async (keys) => {
        const out = {};
        for (const k of (Array.isArray(keys) ? keys : [keys])) if (k in store) out[k] = clone(store[k]);
        return out;
      },
      set: async (obj) => { for (const [k, v] of Object.entries(obj)) store[k] = clone(v); },
      clear: async () => { for (const k of Object.keys(store)) delete store[k]; }
    } },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    notifications: { create: async (id) => { notes.push(id); } },
    tabs: {
      onActivated: { addListener: () => {} },
      create: async () => { const id = ++nextId; tabs.set(id, { id, url: 'about:blank', status: 'complete' }); return { ...tabs.get(id) }; },
      get: async (id) => { const t = tabs.get(id); if (!t) throw new Error('No tab with id: ' + id + '.'); return { ...t }; },
      update: async (id, props) => {
        const t = tabs.get(id);
        if (!t) throw new Error('No tab with id: ' + id + '.');
        if (props.url) { t.url = props.url; t.status = 'complete'; }
        return { ...t };
      },
      remove: async (id) => { tabs.delete(id); }
    },
    scripting: { executeScript: async ({ target, func }) => {
      const url = (tabs.get(target.tabId) || {}).url || '';
      const reply = respond(url);
      opened.push(url);
      if (reply && reply.slow) await new Promise(r => realSetTimeout(r, reply.slow));
      if (reply && reply.fail) throw new Error('The tab was closed.');
      if (!reply || !reply.doc) return [{ result: reply ? reply.data : null }];
      // A Bing page: the worker's own extractor reads it, as it would in the browser.
      const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
      const oldDocument = globalThis.document;
      const hadLocation = Object.prototype.hasOwnProperty.call(globalThis, 'location');
      const oldLocation = globalThis.location;
      globalThis.document = reply.doc;
      // Where the page "is": the real extractors read hostname and pathname too.
      const here = new URL(reply.finalUrl || url);
      globalThis.location = { href: here.href, hostname: here.hostname, pathname: here.pathname };
      try { return [{ result: func() }]; } finally {
        if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
        if (hadLocation) globalThis.location = oldLocation; else delete globalThis.location;
      }
    } },
    alarms: { create: () => {}, onAlarm: { addListener: () => {} } },
    runtime: {
      onMessage: { addListener: (fn) => { handler = fn; } },
      onInstalled: { addListener: () => {} },
      getManifest: () => ({ version: 'test' }),
      getPlatformInfo: () => {}
    }
  };
  if (fakeFetch) globalThis.fetch = fakeFetch;
  await import(new URL('../background.js?flow=' + (++startWorker.count), import.meta.url).href);
  await new Promise(r => realSetTimeout(r, 5));
  const send = (msg, ms) => new Promise((resolve, reject) => {
    const timer = realSetTimeout(() => reject(new Error('no reply to "' + msg.type + '"')), ms || 15000);
    handler(msg, {}, (value) => { clearTimeout(timer); resolve(value); });
  });
  return { store, notes, opened, send };
}
startWorker.count = 0;

async function withWorker(options, run) {
  const hadChrome = Object.prototype.hasOwnProperty.call(globalThis, 'chrome');
  const oldChrome = globalThis.chrome;
  const hadFetch = Object.prototype.hasOwnProperty.call(globalThis, 'fetch');
  const oldFetch = globalThis.fetch;
  let worker = null;
  fastTimers(true);
  try {
    worker = await startWorker(options);
    await run(worker);
  } finally {
    fastTimers(false);
    if (hadChrome) globalThis.chrome = oldChrome; else delete globalThis.chrome;
    if (options.fetch) {
      if (hadFetch) globalThis.fetch = oldFetch; else delete globalThis.fetch;
    }
  }
}

const waitUntil = async (test, ms) => {
  const t0 = Date.now();
  for (;;) {
    if (test()) return;
    if (Date.now() - t0 > (ms || 15000)) throw new Error('timed out waiting for the worker');
    await new Promise(r => realSetTimeout(r, 2));
  }
};
const researchMeridian = async (w) => {
  await w.send({ type: 'start', items: [{ type: 'name', name: 'Meridian Industries', input: 'Meridian Industries' }] });
  await waitUntil(() => w.store.job && !w.store.job.running);
  return w.store.job.results[0];
};
/** The CSV as the Download button would write it, keyed by full name. */
const csvByName = (store) => {
  const table = readCsv(buildCSV(store.job.results.filter(c => c.status === 'done')));
  const head = table[0];
  return Object.fromEntries(table.slice(1).map(r => {
    const row = Object.fromEntries(head.map((h, i) => [h, r[i]]));
    return [row.PROSPECT_FIRST_NAME + ' ' + row.PROSPECT_LAST_NAME, row];
  }));
};
const personQueries = (opened) => opened.map(queryOf).filter(isPersonQuery);

await TA('worker: the reported run, reproduced — people found, LINKEDIN_URL empty, nobody looked up', async () => {
  await withWorker({ respond: companySite }, async (w) => {
    const comp = await researchMeridian(w);
    assert.equal(comp.status, 'done', comp.error);
    assert.equal(comp.people.length, 4, JSON.stringify({ outcome: comp.outcome, website: comp.website, discovery: comp.discovery, opened: w.opened }));
    assert.ok(comp.people.every(p => p.sourceType === 'official' && p.url === ''), 'leadership-page people carry no link');
    const rows = csvByName(w.store);
    assert.equal(Object.keys(rows).length, 4);
    assert.ok(Object.values(rows).every(r => r.LINKEDIN_URL === ''), 'the last column is empty');
    assert.deepEqual(comp.discovery.resolve, { attempts: 0, resolved: 0, state: 'off' }, 'the lookup is off by default');
    assert.equal(personQueries(w.opened).length, 0, 'nobody was searched for by name');
  });
});

await TA('worker: "Find missing" fills a finished run, and the CSV holds exactly the stored address', async () => {
  await withWorker({ respond: companySite }, async (w) => {
    await researchMeridian(w);
    const before = w.opened.length;
    const res = await w.send({ type: 'findMissing' });
    assert.equal(res.ok, true, res.error);
    assert.equal(res.state, 'ok');
    assert.equal(res.attempts, 4);
    assert.equal(res.resolved, 2);
    const rows = csvByName(w.store);
    assert.equal(rows['Rhea Malhotra'].LINKEDIN_URL, PROFILE, 'the real profile, not the same-name stranger');
    assert.equal(rows['Devika Rao'].LINKEDIN_URL, 'https://www.linkedin.com/pub/devika-rao/');
    assert.equal(rows['Kiran Shah'].LINKEDIN_URL, '', 'same name at another employer is not this person');
    assert.equal(rows['Arun Nair'].LINKEDIN_URL, '', 'nothing indexed: left empty');
    for (const p of w.store.job.results[0].people) {
      assert.equal(csvByName(w.store)[p.name].LINKEDIN_URL, linkedinUrlForExport(p.url), p.name);
    }
    const rhea = w.store.job.results[0].people.find(p => p.name === 'Rhea Malhotra');
    assert.equal(rhea.url, PROFILE);
    assert.equal(rhea.urlVerified, false, 'a search hit is not a loaded profile');
    assert.equal(rhea.linkedinSource, 'search');
    assert.equal(rhea.resolveState, 'auto');
    // Only person lookups were added; research did not run again.
    const added = w.opened.slice(before);
    assert.equal(added.length, 6, 'four people, two of them retried with the company: ' + added.length);
    assert.ok(added.every(u => isPersonQuery(queryOf(u))));
    assert.equal(w.store.job.finding, null, 'the pass is closed');
    // A second pass has nothing to do: a finished miss is not searched again.
    const again = await w.send({ type: 'findMissing' });
    assert.deepEqual([again.ok, again.state, again.attempts, again.resolved, again.stillMissing, again.leftToTry],
      [true, 'none', 0, 0, 2, 0]);
    assert.equal(w.opened.length, before + 6, 'no page was opened');
  });
});

await TA('worker: "Find missing" is capped per company and continues where it stopped', async () => {
  await withWorker({ respond: companySite, settings: { ...DEFAULT_SETTINGS, maxResolvePerCompany: 2 } }, async (w) => {
    await researchMeridian(w);
    const first = await w.send({ type: 'findMissing' });
    assert.deepEqual([first.state, first.attempts, first.leftToTry], ['ok', 2, 2]);
    const tried = () => w.store.job.results[0].people.filter(p => p.resolveState).map(p => p.name).sort();
    const firstNames = tried();
    assert.equal(firstNames.length, 2);
    const second = await w.send({ type: 'findMissing' });
    assert.deepEqual([second.state, second.attempts, second.leftToTry], ['ok', 2, 0]);
    assert.equal(tried().length, 4);
    for (const name of firstNames) assert.ok(tried().includes(name));
    const third = await w.send({ type: 'findMissing' });
    assert.equal(third.state, 'none');
  });
});

await TA('worker: when Bing asks for a human check the lookup stops, says so, and writes no address', async () => {
  let blocked = true;
  const site = (url) => {
    const reply = companySite(url);
    if (blocked && reply && reply.doc && isPersonQuery(queryOf(url))) return bingPage([], 'captcha');
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    await researchMeridian(w);
    const res = await w.send({ type: 'findMissing' });
    assert.equal(res.state, 'blocked');
    assert.equal(res.resolved, 0);
    assert.ok(Object.values(csvByName(w.store)).every(r => r.LINKEDIN_URL === ''));
    assert.match(String(w.store.job.attention), /human check/i);
    assert.ok(w.notes.includes('ls-resolve'), 'the user is told');
    const stopped = w.store.job.results[0].people.filter(p => p.resolveState === 'captcha');
    assert.equal(stopped.length, 2, 'it takes two refusals to stop');
    assert.equal(w.store.job.finding, null);
    // Once the check is done, the same button finishes the job.
    blocked = false;
    const after = await w.send({ type: 'findMissing' });
    assert.deepEqual([after.state, after.attempts, after.resolved], ['ok', 4, 2]);
    assert.equal(csvByName(w.store)['Rhea Malhotra'].LINKEDIN_URL, PROFILE);
    assert.equal(w.store.job.attention, null);
  });
});

await TA('worker: "Find missing" waits for a running research and never shares its search tab', async () => {
  const site = (url) => {
    const reply = companySite(url);
    if (reply && reply.doc && COMPANY_QUERY.test(queryOf(url))) return { ...reply, slow: 400 };
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    await w.send({ type: 'start', items: [{ type: 'name', name: 'Meridian Industries', input: 'Meridian Industries' }] });
    const res = await w.send({ type: 'findMissing' });
    assert.equal(res.ok, false);
    assert.match(String(res.error), /running/i);
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.equal(personQueries(w.opened).length, 0);
  });
});

await TA('worker: a lookup switched on for the run fills the address during research', async () => {
  await withWorker({ respond: companySite, settings: { ...DEFAULT_SETTINGS, resolveProfiles: true } }, async (w) => {
    const comp = await researchMeridian(w);
    const rows = csvByName(w.store);
    assert.equal(rows['Rhea Malhotra'].LINKEDIN_URL, PROFILE);
    assert.equal(rows['Devika Rao'].LINKEDIN_URL, 'https://www.linkedin.com/pub/devika-rao/');
    assert.equal(rows['Kiran Shah'].LINKEDIN_URL, '');
    assert.deepEqual([comp.discovery.resolve.attempts, comp.discovery.resolve.resolved, comp.discovery.resolve.state], [4, 2, 'ok']);
    const rhea = comp.people.find(p => p.name === 'Rhea Malhotra');
    assert.deepEqual([rhea.urlVerified, rhea.linkedinSource], [false, 'search']);
  });
});

await TA('worker: a profile found while researching keeps its address all the way to the CSV', async () => {
  const site = (url) => {
    const reply = companySite(url);
    if (reply && reply.doc && COMPANY_QUERY.test(queryOf(url))) {
      return bingPage([
        {
          href: bingWrapped('https://in.linkedin.com/in/rhea-malhotra-59446516?trk=organization-update_front-thread_actor'),
          title: 'Rhea Malhotra - Chief Financial Officer - Meridian Industries | LinkedIn',
          snippet: 'Chief Financial Officer at Meridian Industries.'
        },
        {
          url: 'https://in.linkedin.com/in/arun-nair-88/details/experience/',
          title: 'Arun Nair - Chief Operating Officer - Meridian Industries | LinkedIn',
          snippet: 'Chief Operating Officer at Meridian Industries.'
        },
        {
          url: 'https://www.linkedin.com/pub/devika-rao/',
          title: 'Devika Rao - Executive Director - Meridian Industries | LinkedIn',
          snippet: 'Executive Director at Meridian Industries.'
        },
        { url: COMPANY_PAGE, title: 'Meridian Industries - Company | LinkedIn', snippet: '10,001+ employees' },
        { url: 'https://in.linkedin.com/in/kiran-shah-9302671', title: 'Kiran Shah - President - Deloitte | LinkedIn', snippet: 'President at Deloitte.' },
        { url: 'https://www.linkedin.com/pub/dir/Rhea/Malhotra', title: '2 "Rhea Malhotra" profiles | LinkedIn', snippet: 'View the profiles…' },
        ...WITHOUT_PROFILES
      ]);
    }
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    const comp = await researchMeridian(w);
    const rows = csvByName(w.store);
    assert.deepEqual(Object.keys(rows).sort(), ['Arun Nair', 'Devika Rao', 'Rhea Malhotra']);
    assert.equal(rows['Rhea Malhotra'].LINKEDIN_URL, PROFILE, 'tracking removed, country host canonicalised');
    assert.equal(rows['Arun Nair'].LINKEDIN_URL, 'https://www.linkedin.com/in/arun-nair-88/', 'a profile sub-page is that profile');
    assert.equal(rows['Devika Rao'].LINKEDIN_URL, 'https://www.linkedin.com/pub/devika-rao/', '/pub/ is handled like /in/');
    for (const p of comp.people) {
      assert.equal(p.url, rows[p.name].LINKEDIN_URL, p.name + ': stored value = CSV value');
      assert.equal(p.urlVerified, true, p.name + ': the result itself is the evidence');
    }
    assert.ok(!JSON.stringify(rows).includes('/company/'), 'a company page is never a person');
    assert.equal(personQueries(w.opened).length, 0, 'no lookup needed');
  });
});

await TA('worker: a link the company publishes for a leader is that leader\'s address, labelled as such', async () => {
  const leaders = [
    { name: 'Rhea Malhotra', role: 'Chief Financial Officer', profileUrl: PROFILE },
    { name: 'Devika Rao', role: 'Executive Director' },
    { name: 'Kiran Shah', role: 'President', profileUrl: 'https://www.linkedin.com/pub/dir/Kiran/Shah' }
  ];
  await withWorker({ respond: (url) => companySite(url, leaders) }, async (w) => {
    const comp = await researchMeridian(w);
    const rows = csvByName(w.store);
    assert.equal(rows['Rhea Malhotra'].LINKEDIN_URL, PROFILE);
    assert.equal(rows['Devika Rao'].LINKEDIN_URL, '');
    assert.equal(rows['Kiran Shah'].LINKEDIN_URL, '', 'a directory listing is not a profile');
    const rhea = comp.people.find(p => p.name === 'Rhea Malhotra');
    assert.deepEqual([rhea.urlVerified, rhea.linkedinSource], [false, 'official-page'], 'not mislabelled as search-verified');
  });
});

await TA('worker: a good address found in search is never replaced by a weaker one', async () => {
  const leaders = [
    { name: 'Rhea Malhotra', role: 'Chief Financial Officer', profileUrl: 'https://www.linkedin.com/in/rhea-malhotra-old/' },
    { name: 'Devika Rao', role: 'Executive Director' }
  ];
  const site = (url) => {
    const reply = companySite(url, leaders);
    if (reply && reply.doc && COMPANY_QUERY.test(queryOf(url))) {
      return bingPage([
        { href: bingWrapped('https://in.linkedin.com/in/rhea-malhotra-59446516?trk=x'), title: 'Rhea Malhotra - Chief Financial Officer - Meridian Industries | LinkedIn', snippet: 'Chief Financial Officer at Meridian Industries.' },
        ...WITHOUT_PROFILES
      ]);
    }
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    const comp = await researchMeridian(w);
    const rhea = comp.people.find(p => p.name === 'Rhea Malhotra');
    assert.equal(rhea.url, PROFILE);
    assert.deepEqual([rhea.urlVerified, rhea.linkedinSource], [true, undefined]);
    assert.equal(csvByName(w.store)['Rhea Malhotra'].LINKEDIN_URL, PROFILE);
    assert.equal(csvByName(w.store)['Devika Rao'].LINKEDIN_URL, '');
  });
});

await TA('worker: a search page that cannot be read leaves the cell empty and explains it', async () => {
  const site = (url) => {
    const reply = companySite(url);
    if (isPersonQuery(queryOf(url))) return { fail: true };
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    await researchMeridian(w);
    const res = await w.send({ type: 'findMissing' });
    assert.equal(res.state, 'blocked');
    assert.equal(res.resolved, 0);
    assert.ok(Object.values(csvByName(w.store)).every(r => r.LINKEDIN_URL === ''));
    assert.equal(w.store.job.results[0].people.filter(p => p.resolveState === 'error').length, 2);
  });
});

await TA('worker: consent and "no results" are reported as what they are', async () => {
  let mood = 'consent';
  const site = (url) => {
    const reply = companySite(url);
    if (mood && isPersonQuery(queryOf(url))) return bingPage([], mood);
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    await researchMeridian(w);
    const res = await w.send({ type: 'findMissing' });
    assert.equal(res.state, 'blocked');
    assert.equal(w.store.job.results[0].people.filter(p => p.resolveState === 'consent').length, 2);
    mood = '';
    const after = await w.send({ type: 'findMissing' });
    assert.equal(after.resolved, 2);
  });
});

await TA('worker: a blank LINKEDIN_URL stays blank for a person with no profile at all', async () => {
  const site = (url) => {
    const reply = companySite(url);
    if (reply && reply.doc && isPersonQuery(queryOf(url))) return namedButNotLinkedIn(personNameIn(queryOf(url)));
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    await researchMeridian(w);
    const res = await w.send({ type: 'findMissing' });
    assert.deepEqual([res.state, res.attempts, res.resolved, res.stillMissing, res.leftToTry], ['ok', 4, 0, 4, 0]);
    assert.ok(Object.values(csvByName(w.store)).every(r => r.LINKEDIN_URL === ''));
    assert.ok(w.store.job.results[0].people.every(p => p.resolveState === 'no_match'));
    assert.equal(w.store.job.attention, null, 'an honest miss is not an emergency');
  });
});

await TA('worker: when Bing answers with pages unrelated to the names, the pass stops early and writes nobody off', async () => {
  let offDay = true;
  const site = (url) => {
    const reply = companySite(url);
    if (offDay && reply && reply.doc && isPersonQuery(queryOf(url))) return bingPage(WITHOUT_PROFILES);
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    await researchMeridian(w);
    const res = await w.send({ type: 'findMissing' });
    assert.deepEqual([res.state, res.reason, res.attempts, res.resolved, res.leftToTry], ['blocked', 'unrelated', 2, 0, 4]);
    assert.match(String(w.store.job.attention), /nothing to do with the names being searched/);
    assert.match(lookupSummaryText(w.store.job.results), /Bing answered with unrelated results/);
    const people = w.store.job.results[0].people;
    assert.equal(people.filter(p => p.resolveState === 'unrelated').length, 2);
    assert.ok(people.every(p => p.resolveState !== 'no_match'), '"no profile" is never claimed on a page like that');
    assert.ok(Object.values(csvByName(w.store)).every(r => r.LINKEDIN_URL === ''));
    // A second press while Bing is still off reaches the two people the first
    // one never got to, instead of asking the same two names again.
    const second = await w.send({ type: 'findMissing' });
    assert.deepEqual([second.state, second.attempts, second.resolved, second.leftToTry], ['blocked', 2, 0, 4]);
    assert.deepEqual(w.store.job.results[0].people.filter(p => p.resolveState === 'unrelated').map(p => p.name).sort(),
      ['Arun Nair', 'Devika Rao', 'Kiran Shah', 'Rhea Malhotra']);
    // Later, when Bing answers properly, the same press does the whole job.
    offDay = false;
    const after = await w.send({ type: 'findMissing' });
    assert.deepEqual([after.state, after.attempts, after.resolved], ['ok', 4, 2]);
    assert.equal(csvByName(w.store)['Rhea Malhotra'].LINKEDIN_URL, PROFILE);
    assert.equal(w.store.job.attention, null);
  });
});

await TA('worker: a same-name profile that names no company stays out of the CSV, and the cell points to a hand check', async () => {
  const site = (url) => {
    const reply = companySite(url);
    if (reply && reply.doc && personNameIn(queryOf(url)) === 'Rhea Malhotra') {
      return bingPage([
        { url: 'https://in.linkedin.com/in/rhea-malhotra-9', title: 'Rhea Malhotra - Managing Director & Chief Executive Officer | LinkedIn', snippet: 'Feb 24, 2015 · For the second consecutive year the company has been ranked #1 globally …' },
        ...namedResults('Rhea Malhotra')
      ]);
    }
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    await researchMeridian(w);
    await w.send({ type: 'findMissing' });
    const rhea = w.store.job.results[0].people.find(p => p.name === 'Rhea Malhotra');
    assert.equal(rhea.url, '');
    assert.deepEqual([rhea.resolveState, rhea.resolveDetail], ['no_match', 'unproven']);
    assert.match(blankProfileReason(rhea), /A LinkedIn profile with this name was found, but it does not mention this company/);
    assert.equal(csvByName(w.store)['Rhea Malhotra'].LINKEDIN_URL, '');
    assert.equal(csvByName(w.store)['Devika Rao'].LINKEDIN_URL, 'https://www.linkedin.com/pub/devika-rao/', 'the others are unaffected');
  });
});

await TA('worker: an empty Bing page is reported as that, and is not searched again', async () => {
  const site = (url) => {
    const reply = companySite(url);
    if (reply && reply.doc && personNameIn(queryOf(url)) === 'Arun Nair') return bingPage([]);
    return reply;
  };
  await withWorker({ respond: site }, async (w) => {
    await researchMeridian(w);
    const res = await w.send({ type: 'findMissing' });
    assert.equal(res.state, 'ok');
    const arun = w.store.job.results[0].people.find(p => p.name === 'Arun Nair');
  assert.deepEqual([arun.resolveState, arun.url], ['empty', '']);
  assert.match(blankProfileReason(arun), /Bing has no results for it at all/);
});

// ---- the lookup through a saved search key --------------------------------------
// The network is stood in for: `searchApi(...)` answers as Serper or Brave do
// and records what was asked. `companySite` still serves Bing, so a test can
// see whether the worker went there.

/** A stand-in for one search API. `organicFor(query)` gives the result rows. */
function searchApi(organicFor, { status = 200, brave = false } = {}) {
  const fn = async (url, init = {}) => {
    const q = brave ? (new URL(url).searchParams.get('q') || '') : (JSON.parse(init.body || '{}').q || '');
    fn.calls.push({ url, method: init.method, headers: init.headers, q });
    const rows = organicFor(q);
    const body = brave
      ? { query: { original: q }, web: { type: 'SearchResults', results: rows.map(r => ({ title: r.title, url: r.link, description: r.snippet })) } }
      : { searchParameters: { q, type: 'search' }, organic: rows };
    return new Response(JSON.stringify(fn.status === 200 ? body : { message: 'not allowed' }), { status: fn.status });
  };
  fn.calls = [];
  fn.status = status;
  return fn;
}
const API_PAGES = {
  'Rhea Malhotra': () => [
    { title: 'Rhea Malhotra - Chief Financial Officer - Meridian Industries | LinkedIn', link: 'https://in.linkedin.com/in/rhea-malhotra-59446516', snippet: 'Chief Financial Officer at Meridian Industries.' },
    { title: 'Rhea Malhotra - Executive Accountant at Harry Fashion LLP | LinkedIn', link: 'https://www.linkedin.com/in/rhea-malhotra', snippet: 'Executive Accountant at Harry Fashion LLP.' }
  ],
  'Devika Rao': () => [
    { title: 'Devika Rao - Executive Director, Meridian Industries | LinkedIn', link: 'https://www.linkedin.com/pub/devika-rao/', snippet: '' }
  ],
  // A same name at another employer: the strict rule applies to this source too.
  'Kiran Shah': () => [{ title: 'Kiran Shah - Deloitte Consulting | LinkedIn', link: 'https://in.linkedin.com/in/kiran-shah-9302671', snippet: '' }],
  // The index holds nothing for this name: an honest empty answer.
  'Arun Nair': () => []
};
const apiNameIn = (q) => Object.keys(API_PAGES).find(n => q === 'site:linkedin.com/in "' + n + '"' ||
  q.startsWith('site:linkedin.com/in "' + n + '" '));
const apiFor = (q) => { const n = apiNameIn(q); return n ? API_PAGES[n]() : []; };
/** Bing in one of its bad moods for every name: results that have nothing to do with them. */
const limitedSite = (url) => {
  const reply = companySite(url);
  return reply && reply.doc && isPersonQuery(queryOf(url)) ? bingPage(WITHOUT_PROFILES) : reply;
};

await TA('worker: with a search key saved, "Find missing" is answered while Bing is limiting the network', async () => {
  const api = searchApi(apiFor);
  await withWorker({ respond: limitedSite, fetch: api, settings: withKeys({ serper: 'key-1' }) }, async (w) => {
    await researchMeridian(w);
    const opened = w.opened.length;
    const res = await w.send({ type: 'findMissing' });
    assert.deepEqual([res.ok, res.state, res.attempts, res.resolved, res.keyError], [true, 'ok', 4, 2, '']);
    assert.equal(w.opened.length, opened, 'no page was opened: Bing was not asked');
    assert.ok(api.calls.length >= 4 && api.calls.length <= 8, 'one or two queries per person: ' + api.calls.length);
    for (const c of api.calls) {
      assert.equal(c.url, 'https://google.serper.dev/search');
      assert.equal(c.method, 'POST');
      assert.equal(c.headers['X-API-KEY'], 'key-1');
    }
    const rows = csvByName(w.store);
    assert.equal(rows['Rhea Malhotra'].LINKEDIN_URL, PROFILE, 'the one at this company, not the same-name stranger');
    assert.equal(rows['Devika Rao'].LINKEDIN_URL, 'https://www.linkedin.com/pub/devika-rao/');
    assert.equal(rows['Kiran Shah'].LINKEDIN_URL, '', 'the strict rule applies to this source too');
    assert.equal(rows['Arun Nair'].LINKEDIN_URL, '', 'nothing indexed');
    const people = w.store.job.results[0].people;
    for (const p of people) assert.equal(csvByName(w.store)[p.name].LINKEDIN_URL, linkedinUrlForExport(p.url), p.name);
    assert.equal(people.find(p => p.name === 'Rhea Malhotra').foundBy, 'serper');
    assert.equal(people.find(p => p.name === 'Arun Nair').resolveState, 'empty');
    assert.equal(people.find(p => p.name === 'Kiran Shah').resolveState, 'no_match');
    // An empty cell says which index was asked — it was not Bing.
    assert.match(blankProfileReason(people.find(p => p.name === 'Arun Nair')), /Searched for this name through Serper: Serper has no results for it at all/);
    // Kiran Shah: a same-name profile at another employer, so the cell points to a hand check.
    assert.match(blankProfileReason(people.find(p => p.name === 'Kiran Shah')),
      /A LinkedIn profile with this name was found through Serper, but it does not mention this company/);
    assert.equal(foundByLabel(people.find(p => p.name === 'Rhea Malhotra')), 'Found by a profile search through Serper');
    assert.match(blankProfileReason({ name: 'A B', resolveState: 'no_match', resolveDetail: 'unproven', searchedBy: 'brave' }),
      /A LinkedIn profile with this name was found through Brave Search, but it does not mention this company/);
    assert.equal(w.store.job.attention, null, 'a key that works is not a problem');
    assert.equal(w.store.job.searchKeyError, null);
    assert.equal(w.store.job.finding, null, 'the pass is closed');
  });
});

await TA('worker: a search key that is not accepted is reported, and Bing is used as before', async () => {
  const api = searchApi(() => [], { status: 403 });
  await withWorker({ respond: companySite, fetch: api, settings: withKeys({ serper: 'bad-key' }) }, async (w) => {
    await researchMeridian(w);
    const res = await w.send({ type: 'findMissing' });
    assert.deepEqual([res.state, res.attempts, res.resolved], ['ok', 4, 2], 'Bing answered as it always did');
    assert.match(String(res.keyError), /Serper did not accept the key/);
    assert.equal(csvByName(w.store)['Rhea Malhotra'].LINKEDIN_URL, PROFILE);
    assert.equal(w.store.job.results[0].people.find(p => p.name === 'Rhea Malhotra').foundBy, 'bing');
    assert.ok(personQueries(w.opened).length > 0, 'Bing was asked');
    // Said where the user will see it: under the button, and in the toast.
    assert.match(String(w.store.job.attention), /^Serper did not accept the key[\s\S]*Bing was used instead\.$/);
    assert.match(String(w.store.job.searchKeyError), /did not accept the key/);
    assert.match(findMissingOutcome(res), /^Serper did not accept the key[\s\S]*Bing was used instead\. Looked up 4 people/);
    assert.match(findMissingNote(findMissingView(w.store.job, 6), w.store.job), /Bing was used instead/);
  });
});

await TA('worker: an honest "nothing indexed" from the key is final — Bing is not asked as well', async () => {
  // Bing happens to know these profiles; the key's answer still stands.
  const api = searchApi(() => []);
  await withWorker({ respond: companySite, fetch: api, settings: withKeys({ serper: 'key-1' }) }, async (w) => {
    await researchMeridian(w);
    const opened = w.opened.length;
    const res = await w.send({ type: 'findMissing' });
    assert.deepEqual([res.state, res.attempts, res.resolved, res.keyError], ['ok', 4, 0, '']);
    assert.equal(w.opened.length, opened, 'no Bing page was opened');
    assert.ok(w.store.job.results[0].people.every(p => p.resolveState === 'empty'), 'and nobody is written off as "no profile"');
    assert.equal(w.store.job.attention, null);
  });
});

await TA('worker: the Brave Search key answers in its own shape, under the same rule', async () => {
  const api = searchApi(apiFor, { brave: true });
  await withWorker({ respond: companySite, fetch: api, settings: withKeys({ brave: 'token-1' }, { searchProvider: 'brave' }) }, async (w) => {
    await researchMeridian(w);
    const opened = w.opened.length;
    const res = await w.send({ type: 'findMissing' });
    assert.deepEqual([res.state, res.resolved, res.keyError], ['ok', 2, '']);
    assert.equal(w.opened.length, opened);
    const call = api.calls[0];
    assert.equal(new URL(call.url).origin, 'https://api.search.brave.com');
    assert.equal(call.method, 'GET');
    assert.equal(call.headers['X-Subscription-Token'], 'token-1');
    assert.equal(csvByName(w.store)['Rhea Malhotra'].LINKEDIN_URL, PROFILE);
    assert.equal(w.store.job.results[0].people.find(p => p.name === 'Rhea Malhotra').foundBy, 'brave');
  });
});

await TA('worker: "Bing only" ignores a saved key, and a key fills the lookup inside a run too', async () => {
  const api = searchApi(apiFor);
  await withWorker({ respond: companySite, fetch: api, settings: withKeys({ serper: 'key-1' }, { searchProvider: 'bing' }) }, async (w) => {
    await researchMeridian(w);
    await w.send({ type: 'findMissing' });
    assert.equal(api.calls.length, 0, 'the key is not used');
    assert.equal(csvByName(w.store)['Rhea Malhotra'].LINKEDIN_URL, PROFILE, 'Bing found it');
  });
  await withWorker({ respond: limitedSite, fetch: api, settings: withKeys({ serper: 'key-1' }, { resolveProfiles: true }) }, async (w) => {
    const comp = await researchMeridian(w);
    assert.ok(api.calls.length > 0, 'the lookup ran through the key');
    assert.equal(csvByName(w.store)['Rhea Malhotra'].LINKEDIN_URL, PROFILE, 'although Bing was limiting the network');
    assert.deepEqual([comp.discovery.resolve.attempts, comp.discovery.resolve.resolved, comp.discovery.resolve.state], [4, 2, 'ok']);
  });
});

await TA('worker: a search service that cannot be reached is an error, never "no profile"', async () => {
  const api = async () => { throw new TypeError('Failed to fetch'); };
  await withWorker({ respond: companySite, fetch: api, settings: withKeys({ serper: 'key-1' }) }, async (w) => {
    await researchMeridian(w);
    const res = await w.send({ type: 'findMissing' });
    assert.deepEqual([res.state, res.resolved], ['ok', 2], 'Bing answered as before');
    assert.match(String(res.keyError), /Serper could not be reached/);
    assert.equal(csvByName(w.store)['Rhea Malhotra'].LINKEDIN_URL, PROFILE);
    // The verdicts that follow are Bing's own: it was asked for everyone.
    assert.equal(personQueries(w.opened).length, 6, 'four people, two of them retried with the company');
    assert.equal(w.store.job.results[0].people.find(p => p.name === 'Arun Nair').resolveState, 'no_match');
  });
});

await TA('worker: "Test profile search" asks one real query and reports the answer', async () => {
  const api = searchApi((q) => q === SEARCH_TEST_QUERY
    ? [{ title: 'Satya Nadella - Microsoft | LinkedIn', link: 'https://www.linkedin.com/in/satyanadella/' }] : []);
  await withWorker({ respond: companySite, fetch: api, settings: withKeys({ serper: 'key-1' }) }, async (w) => {
    const good = await w.send({ type: 'testSearch', provider: 'serper' });
    assert.deepEqual([good.ok, good.message], [true, 'OK — Serper returned 1 LinkedIn profile for ' + SEARCH_TEST_QUERY]);
    assert.equal(api.calls.length, 1, 'one query: one free credit');
    assert.equal(api.calls[0].q, SEARCH_TEST_QUERY);
    api.status = 429;
    const limited = await w.send({ type: 'testSearch', provider: 'serper' });
    assert.deepEqual([limited.ok, limited.error], [false, 'Serper has no free queries left right now.']);
    // No key for the provider asked about: said plainly, and nothing is sent.
    api.calls.length = 0;
    const none = await w.send({ type: 'testSearch', provider: 'brave' });
    assert.equal(none.ok, false);
    assert.match(String(none.error), /No Brave Search key saved/);
    assert.equal(api.calls.length, 0);
  });
});
});


// ---- v2.8: a pasted company URL is confirmed before a single fact is used ----
// The page LinkedIn opens for an address is read only when it is the company
// asked for: the same address after any redirect, or its own name.
const LI_OTHER = {
  ...LI_COMPANY, name: 'Other Ventures', industry: 'Venture Capital', size: '51-200 employees',
  hq: 'Bengaluru, Karnataka, India', website: 'https://www.other.example/',
  url: 'https://www.linkedin.com/company/other-ventures/'
};
const urlSite = (li) => (url) => {
  if (/bing\.com\/search\?/.test(url)) return bingPage(WITHOUT_PROFILES);
  if (/linkedin\.com\/company\//.test(url)) return { data: li };
  return null;
};
const plainSettings = { deepScan: true, provider: 'none', aiAssist: false, estimateEmails: false };

await TA('worker: a pasted company URL whose LinkedIn page is another company keeps none of that page\'s facts', async () => {
  await withWorker({ respond: urlSite(LI_OTHER), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [{ type: 'url', slug: 'acme-corp', name: null, input: 'https://www.linkedin.com/company/acme-corp/' }] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', comp.error);
    assert.equal(comp.linkedinState, 'mismatch');
    assert.equal(comp.name, 'Acme Corp');
    assert.equal(comp.industry, '');
    assert.equal(comp.size, '');
    assert.equal(comp.website, '');
    assert.equal(comp.factSource, 'none');
  });
});

await TA('worker: a pasted company URL whose page is the requested company is read in full', async () => {
  await withWorker({ respond: urlSite({ ...LI_COMPANY, url: 'https://www.linkedin.com/company/meridian-industries-group/about/' }), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [{ type: 'url', slug: 'meridian-industries-group', name: null, input: 'https://www.linkedin.com/company/meridian-industries-group/' }] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', comp.error);
    assert.equal(comp.linkedinState, 'ok');
    assert.equal(comp.name, 'Meridian Industries');
    assert.equal(comp.industry, 'Chemicals');
    assert.equal(comp.size, '10,001+ employees');
    assert.equal(comp.factSource, 'linkedin');
  });
});

await TA('worker: a pasted company URL that opens a sign-in wall is reported as that, and research goes on without its facts', async () => {
  const wall = { found: false, authwall: true, blocked: true, name: '', industry: '', size: '', hq: '', website: '', url: 'https://www.linkedin.com/authwall' };
  await withWorker({ respond: urlSite(wall), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [{ type: 'url', slug: 'acme-corp', name: null, input: 'https://www.linkedin.com/company/acme-corp/' }] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', comp.error);
    assert.equal(comp.linkedinState, 'authwall');
    assert.equal(comp.name, 'Acme Corp');
    assert.equal(comp.industry, '');
    assert.equal(comp.factSource, 'none');
    assert.deepEqual(csvByName(w.store), {});
  });
});

// ---- v2.8: a name that fits several LinkedIn pages is not guessed --------------------
const TWO_PAGES = bingPage([
  { url: 'https://www.linkedin.com/company/acme-corp/', title: 'Acme Corp | LinkedIn', snippet: 'Acme Corp is a software company.' },
  { url: 'https://www.linkedin.com/company/acme-corp-india/', title: 'Acme Corp India | LinkedIn', snippet: 'Acme Corp India is the regional arm of Acme Corp.' }
]);
const ONE_PAGE = bingPage([
  { url: 'https://www.linkedin.com/company/acme-corp/', title: 'Acme Corp | LinkedIn', snippet: 'Acme Corp is a software company.' },
  { url: 'https://www.linkedin.com/company/unrelated-llc/', title: 'Unrelated LLC | LinkedIn', snippet: 'Something else entirely.' }
]);
const resolveSite = (pages) => (url) => {
  if (/bing\.com\/search\?/.test(url)) {
    const q = queryOf(url);
    if (isPersonQuery(q)) return personPageFor(q);
    return /"Acme Corp" site:linkedin\.com\/company$/.test(q) ? pages : bingPage(WITHOUT_PROFILES);
  }
  if (/linkedin\.com\/company\//.test(url)) return { data: { found: false, authwall: false, name: '', industry: '', size: '', hq: '', website: '', url } };
  return null;
};

await TA('worker: a name that fits two LinkedIn pages is left for the user to pin, and the result says so', async () => {
  await withWorker({ respond: resolveSite(TWO_PAGES), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [{ type: 'name', name: 'Acme Corp', input: 'Acme Corp' }] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', comp.error);
    assert.deepEqual(comp.ambiguous, ['acme-corp', 'acme-corp-india']);
    assert.equal(comp.slug, null);
    assert.equal(comp.url, '');
    assert.equal(comp.outcome, 'ambiguous');
    assert.match(comp.reviewReason, /paste the company's LinkedIn URL to pin it/);
    // Only the direct guess for the typed name was opened; no candidate page was read for facts.
    assert.deepEqual(w.opened.filter(u => /linkedin\.com\/company\//.test(u)), ['https://www.linkedin.com/company/acme-corp/about/']);
    assert.deepEqual(csvByName(w.store), {});
  });
});

await TA('worker: a name with one plausible page still resolves to it', async () => {
  await withWorker({ respond: resolveSite(ONE_PAGE), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [{ type: 'name', name: 'Acme Corp', input: 'Acme Corp' }] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', comp.error);
    assert.equal(comp.ambiguous, null);
    assert.equal(comp.slug, 'acme-corp');
    assert.equal(comp.url, 'https://www.linkedin.com/company/acme-corp/');
    assert.ok(w.opened.includes('https://www.linkedin.com/company/acme-corp/about/'));
  });
});


// ---- v2.9: a supplied profile address is enriched through its own pipeline ----
// The profile page below is what the injected extractor reads on LinkedIn: an
// h1 with the name, a headline with the role and "at Company", nothing else.
function profileDoc(opts = {}) {
  const name = opts.name || 'Jane Doe';
  const headline = opts.headline || 'Chief Technology Officer at Acme Corp';
  const scope = { querySelector: () => null, querySelectorAll: () => [{ innerText: headline }, { innerText: 'Bengaluru, Karnataka, India' }, { innerText: 'Contact info' }] };
  const h1 = { innerText: name, closest: () => scope };
  const body = opts.body || (name + '\n' + headline + '\nExperience\nAcme Corp\nIndia');
  return {
    title: opts.title || (name + ' - Acme Corp | LinkedIn'),
    body: { innerText: body },
    querySelector(s) {
      if (s === 'main h1' || s === 'h1') return opts.noName ? null : h1;
      if (s === 'main') return { innerText: body };
      return null;
    },
    querySelectorAll() { return []; }
  };
}
const WALL_DOC = profileDoc({ title: 'Sign Up | LinkedIn', name: 'Sign in', headline: 'Join LinkedIn', body: 'Join LinkedIn to see who you know\nSign in\nJoin now' });
const profileItem = (slug) => ({ type: 'profile', path: 'in/' + slug, url: 'https://www.linkedin.com/in/' + slug + '/', companyUrl: null, input: 'https://www.linkedin.com/in/' + slug + '/' });
/** A site where every profile address answers with `profile`, Bing with `bing`, company pages with `company`. */
const profileSite = (profile, extra = {}) => (url) => {
  if (/bing\.com\/search\?/.test(url)) return extra.bing || bingPage(WITHOUT_PROFILES);
  if (/linkedin\.com\/in\//.test(url)) return typeof profile === 'function' ? profile(url) : profile;
  if (/linkedin\.com\/company\//.test(url)) return extra.company ? extra.company(url) : null;
  return null;
};

await TA('worker: a supplied profile is read from its page, its company page is confirmed by name, and the row carries ten cells with the address as given', async () => {
  const company = { data: { ...LI_COMPANY, name: 'Acme Corp', industry: 'Software', size: '501-1,000 employees',
    hq: 'Bengaluru, Karnataka, India', website: 'https://www.acme.example/', url: 'https://www.linkedin.com/company/acme-corp/about/' } };
  const bing = bingPage([{ url: 'https://www.linkedin.com/company/acme-corp/', title: 'Acme Corp | LinkedIn', snippet: 'Acme Corp builds software.' }]);
  await withWorker({ respond: profileSite({ doc: profileDoc() }, { company: () => company, bing }),
    settings: { ...plainSettings, estimateEmails: true } }, async (w) => {
    await w.send({ type: 'start', items: [profileItem('jane-doe')] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', comp.error);
    assert.equal(comp.type, 'profile');
    assert.equal(comp.profileState, 'read');
    assert.equal(comp.people.length, 1);
    assert.equal(comp.people[0].name, 'Jane Doe');
    assert.equal(comp.people[0].designation, 'Chief Technology Officer');
    assert.equal(comp.people[0].url, 'https://www.linkedin.com/in/jane-doe/', 'the supplied address is the seed and is never replaced');
    assert.equal(comp.people[0].urlVerified, false);
    assert.equal(comp.name, 'Acme Corp');
    assert.equal(comp.size, '501-1,000 employees');
    assert.equal(comp.industry, 'Software');
    assert.equal(comp.website, 'https://www.acme.example/');
    assert.equal(comp.country, 'India');
    // The existing email workflow, with its honest status.
    assert.equal(comp.people[0].email, 'jane.doe@acme.example');
    assert.equal(comp.people[0].emailStatus, 'estimated — unverified');
    const row = csvByName(w.store)['Jane Doe'];
    assert.equal(Object.keys(row).length, 10);
    assert.equal(row.COMPANY_NAME, 'Acme Corp');
    assert.equal(row.LINKEDIN_URL, 'https://www.linkedin.com/in/jane-doe/');
    assert.equal(row.DESIGNATION, 'Chief Technology Officer');
    assert.equal(row.COUNTRY, 'India');
    assert.equal(row.WEBSITE_NAME, 'acme.example');
  });
});

await TA('worker: a sign-in wall keeps the supplied address with blank cells; after two walls the remaining profiles are not opened, and the run says why', async () => {
  let opened = 0;
  await withWorker({ respond: profileSite(() => { opened++; return { doc: WALL_DOC }; }), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem('anna-lee'), profileItem('brian-cox'), profileItem('carol-diaz')] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.equal(opened, 2, 'the third profile was not requested');
    assert.deepEqual(w.store.job.results.map(c => c.profileState), ['authwall', 'authwall', 'blocked']);
    assert.ok(w.store.job.results.every(c => c.status === 'done' && (c.outcome === 'profile_authwall' || c.outcome === 'profile_blocked')), JSON.stringify(w.store.job.results.map(c => c.outcome)));
    assert.match(String(w.store.job.attention), /LinkedIn asked you to sign in before showing profiles/);
    assert.ok(w.notes.includes('ls-profile'), 'a notification was raised');
    const table = readCsv(buildCSV(w.store.job.results));
    assert.equal(table.length, 4, 'one row per supplied address, plus the header');
    for (const r of table.slice(1)) {
      assert.equal(r.length, 10);
      assert.deepEqual(r.slice(0, 9), ['', '', '', '', '', '', '', '', ''], 'no cell holds a guess, a status or the pasted line');
      assert.ok(['https://www.linkedin.com/in/anna-lee/', 'https://www.linkedin.com/in/brian-cox/', 'https://www.linkedin.com/in/carol-diaz/'].includes(r[9]), r[9]);
    }
  });
});

await TA('worker: retrying a walled profile updates the same record — never a second row — and reads it once LinkedIn shows it', async () => {
  let walled = true;
  await withWorker({ respond: profileSite(() => (walled ? { doc: WALL_DOC } : { doc: profileDoc() })), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem('jane-doe')] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.equal(w.store.job.results.length, 1);
    assert.equal(w.store.job.results[0].profileState, 'authwall');
    walled = false;
    await w.send({ type: 'start', items: [profileItem('jane-doe')] });
    await waitUntil(() => w.store.job.results[0].profileState === 'read' && !w.store.job.running);
    assert.equal(w.store.job.results.length, 1, 'one record for one address');
    assert.equal(w.store.job.results[0].people[0].name, 'Jane Doe');
    assert.equal(Object.keys(csvByName(w.store)).length, 1);
    assert.equal(w.store.job.attention, null, 'a clean read clears the earlier attention');
  });
});

await TA('worker: a profile address that opens another profile, or none, keeps the address and says which', async () => {
  await withWorker({ respond: profileSite((url) => url.endsWith('/in/jane-doe/')
    ? { doc: profileDoc({ name: 'Someone Else' }), finalUrl: 'https://www.linkedin.com/in/someone-else/' }
    : { doc: { title: 'Page not found | LinkedIn', body: { innerText: 'Page not found' }, querySelector: () => null, querySelectorAll: () => [] } }), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem('jane-doe'), profileItem('gone')] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.deepEqual(w.store.job.results.map(c => c.profileState), ['mismatch', 'not-found']);
    assert.ok(w.store.job.results.every(c => c.people.length === 1 && c.people[0].name === '' && c.people[0].url === c.url));
    const table = readCsv(buildCSV(w.store.job.results));
    assert.equal(table.length, 3);
    assert.equal(table[1][9], 'https://www.linkedin.com/in/jane-doe/');
  });
});

await TA('worker: a mixed batch sends each line through its own pipeline — a company is researched, a profile is enriched, and neither borrows the other', async () => {
  await withWorker({ respond: (url) => (/linkedin\.com\/in\//.test(url) ? { doc: profileDoc() } : companySite(url)) }, async (w) => {
    await w.send({ type: 'start', items: [
      { type: 'name', name: 'Meridian Industries', input: 'Meridian Industries' },
      profileItem('jane-doe')
    ] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const byType = Object.fromEntries(w.store.job.results.map(c => [c.type, c]));
    assert.equal(byType.name.people.length, 4, 'the company line found its four leaders');
    assert.ok(byType.name.people.every(p => p.url === ''), 'the leaders carry no profile address');
    assert.equal(byType.profile.people.length, 1);
    assert.equal(byType.profile.people[0].name, 'Jane Doe');
    assert.equal(byType.profile.people[0].url, 'https://www.linkedin.com/in/jane-doe/');
    assert.ok(!w.opened.some(u => /linkedin\.com\/company\/jane-doe/.test(u)), 'the profile was never resolved as a company slug');
    assert.equal(readCsv(buildCSV(w.store.job.results)).length, 6, 'header + four leaders + one profile');
  });
});

// ---- v2.9.1: the report's three escaped lines, through the real worker ----
// The same paste as the field report, on the fixed stand-in pages: readable
// profiles on one run, a sign-in wall on the other. No live request is made.
const REPORT_PROFILE_DOCS = {
  'sanjay-joshi-parle-products': profileDoc({ name: 'Sanjay Joshi', headline: 'President at Parle Products' }),
  'ronakdesai': profileDoc({ name: 'Ronak Desai', headline: 'Chief Executive Officer at Parle Products' }),
  'navnitpandita': profileDoc({ name: 'Navnit Pandita', headline: 'Managing Director at Parle Products' })
};

await TA("worker: the report's three escaped lines reach the queue as profiles, are read, and come back as three ten-cell CSV rows with canonical addresses", async () => {
  const items = parseCompanyInput(ESCAPED_REPORT_LINES).items;
  assert.equal(items.length, 3);
  assert.ok(items.every(i => i.type === 'profile'));
  await withWorker({ respond: profileSite((url) => {
    const slug = (String(url).match(/linkedin\.com\/in\/([^/?#]+)/) || [])[1];
    return { doc: REPORT_PROFILE_DOCS[slug] || profileDoc() };
  }), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items });
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.ok(w.store.job.queue.every(i => i.type === 'profile'), 'no line became a company item');
    assert.deepEqual(w.store.job.results.map(c => c.type), ['profile', 'profile', 'profile']);
    assert.deepEqual(w.store.job.results.map(c => c.profileState), ['read', 'read', 'read']);
    assert.deepEqual(w.store.job.results.map(c => c.people[0].name), ['Sanjay Joshi', 'Ronak Desai', 'Navnit Pandita']);
    const table = readCsv(buildCSV(w.store.job.results));
    assert.equal(table.length, 4, 'the header and exactly three rows');
    assert.equal(table[0].join(','), CRM_EXPORT_HEADERS.join(','), 'the CSV contract is unchanged');
    for (const row of table.slice(1)) {
      assert.equal(row.length, 10);
      assert.ok(row[9].startsWith('https://www.linkedin.com/in/'), row[9]);
      assert.ok(!row[9].includes('\\'), 'the canonical address, not the pasted escapes');
    }
    assert.deepEqual(table.slice(1).map(r => r[9]).sort(), [...REPORT_CANONICAL].sort());
    assert.deepEqual(table.slice(1).map(r => (r[0] + ' ' + r[1]).trim()).sort(), ['Navnit Pandita', 'Ronak Desai', 'Sanjay Joshi']);
  });
});

await TA("worker: the report's three escaped lines behind a sign-in wall are still three rows — the address kept, every other cell blank — and one wall does not stop the others", async () => {
  const items = parseCompanyInput(ESCAPED_REPORT_LINES).items;
  await withWorker({ respond: profileSite(() => ({ doc: WALL_DOC })), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items });
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.deepEqual(w.store.job.results.map(c => c.profileState), ['authwall', 'authwall', 'blocked']);
    assert.ok(w.store.job.results.every(c => c.status === 'done'), 'a blocked profile still finishes as its own row');
    assert.match(String(w.store.job.attention), /LinkedIn asked you to sign in before showing profiles/);
    const table = readCsv(buildCSV(w.store.job.results));
    assert.equal(table.length, 4, 'one row per supplied address, plus the header');
    assert.equal(table[0].join(','), CRM_EXPORT_HEADERS.join(','));
    for (const row of table.slice(1)) {
      assert.equal(row.length, 10);
      assert.deepEqual(row.slice(0, 9), ['', '', '', '', '', '', '', '', ''], 'no cell holds a guess, a status or the pasted line');
      assert.ok(REPORT_CANONICAL.includes(row[9]), row[9]);
    }
    assert.deepEqual(table.slice(1).map(r => r[9]).sort(), [...REPORT_CANONICAL].sort());
  });
});

// ---- v2.9.2: a supplied profile, on a page laid out the way LinkedIn's is ----
// A small element tree, so a fixture can hold the header card, an Experience
// list and the page's own noise, and the injected functions read it with the
// selectors they use in the browser. Inline elements share a line, as the
// rendered text joins them there; every other element starts one.

/** One element: its tag, its attributes and its children. */
function el(tag, attrs, ...kids) {
  const onChain = (n, selector) => {
    const chain = selector.split(/\s+/);
    if (!el.partOk(n, chain[chain.length - 1])) return false;
    let up = n.parentElement;
    for (let i = chain.length - 2; i >= 0; i--) {
      while (up && !el.partOk(up, chain[i])) up = up.parentElement;
      if (!up) return false;
      up = up.parentElement;
    }
    return true;
  };
  const within = (n) => n.children.flatMap(c => (typeof c === 'string' ? [] : [c, ...within(c)]));
  const node = {
    tag: tag.toLowerCase(), attrs: attrs || {}, children: [], parentElement: null,
    get innerText() {
      return this.children.map(c => {
        if (typeof c === 'string') return c;
        const edge = el.inline.has(c.tag) ? '' : '\n';
        return edge + c.innerText + edge;
      }).join('');
    },
    get textContent() { return this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join(''); },
    get content() { return this.attrs.content || ''; },
    get href() { try { return this.attrs.href ? new URL(this.attrs.href, globalThis.location.href).href : ''; } catch (e) { return ''; } },
    getAttribute(name) { return Object.prototype.hasOwnProperty.call(this.attrs, name) ? String(this.attrs[name]) : null; },
    closest(selector) { for (let n = this; n; n = n.parentElement) if (selector.split(/\s*,\s*/).some(s => onChain(n, s))) return n; return null; },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    querySelectorAll(selector) { return within(this).filter(n => selector.split(/\s*,\s*/).some(s => onChain(n, s))); }
  };
  for (const kid of kids.flat(Infinity)) {
    if (typeof kid !== 'string') kid.parentElement = node;
    node.children.push(kid);
  }
  return node;
}
/** One compound selector: a tag, then any number of classes, ids and attribute tests. */
el.partOk = (n, part) => {
  const m = part.match(/^([a-z][\w-]*)?((?:[.#][\w-]+|\[[^\]]+\])*)$/i);
  if (!m) throw new Error('fixture selector not supported: ' + part);
  if (m[1] && n.tag !== m[1].toLowerCase()) return false;
  for (const p of m[2].match(/[.#][\w-]+|\[[^\]]+\]/g) || []) {
    if (p[0] === '.') { if (!String(n.attrs.class || '').split(/\s+/).includes(p.slice(1))) return false; }
    else if (p[0] === '#') { if (n.attrs.id !== p.slice(1)) return false; }
    else {
      const a = p.slice(1, -1).match(/^([\w-]+)(?:(\^=|\*=|=)"?([^"\]]*)"?)?$/);
      if (!a) throw new Error('fixture attribute selector not supported: ' + p);
      const has = Object.prototype.hasOwnProperty.call(n.attrs, a[1]);
      const value = has ? String(n.attrs[a[1]]) : null;
      if (!a[2] ? !has : value === null ||
        (a[2] === '*=' ? !value.includes(a[3]) : a[2] === '^=' ? !value.startsWith(a[3]) : value !== a[3])) return false;
    }
  }
  return true;
};
el.inline = new Set(['span', 'a', 'b', 'strong', 'i', 'em', 'img']);

function pageDoc({ title, head = [], body = [] }) {
  const doc = el('html', {}, el('head', {}, ...head), el('body', {}, ...body));
  doc.title = title;
  doc.body = doc.children[1];
  return doc;
}
/** Runs an injected function on one fixture page, the way the browser injects it. */
const onPage = (url, doc, fn) => {
  const here = new URL(url);
  const hadDocument = Object.prototype.hasOwnProperty.call(globalThis, 'document');
  const hadLocation = Object.prototype.hasOwnProperty.call(globalThis, 'location');
  const old = { document: globalThis.document, location: globalThis.location };
  globalThis.document = doc;
  globalThis.location = { href: here.href, hostname: here.hostname, pathname: here.pathname };
  try { return fn(); } finally {
    if (hadDocument) globalThis.document = old.document; else delete globalThis.document;
    if (hadLocation) globalThis.location = old.location; else delete globalThis.location;
  }
};
const atProfile = (slug) => 'https://www.linkedin.com/in/' + slug + '/';
const metaTag = (property, content) => el('meta', { property, content });
const siteNav = (signedOut) => el('header', {},
  el('a', { href: 'https://www.linkedin.com/feed/' }, 'LinkedIn'),
  el('nav', {}, el('ul', {},
    ...['Home', 'My Network', 'Jobs', 'Messaging', 'Notifications'].map(label => el('li', {}, el('a', { href: '#' }, label))),
    ...(signedOut ? [el('li', {}, el('a', { href: '/signup' }, 'Join now')), el('li', {}, el('a', { href: '/login' }, 'Sign in'))] : []))));
/** The right-hand rail of a profile page: other people, never this one. */
const alsoViewed = () => el('aside', {},
  el('h2', {}, 'People also viewed'),
  el('li', {}, el('a', { href: atProfile('someone-else') }, 'Someone Else'), el('div', {}, 'Chief Financial Officer at Other Co')),
  el('li', {}, el('a', { href: atProfile('another-one') }, 'Another One'), el('div', {}, 'Vice President of Sales at Third Co')));
const siteFooter = () => el('footer', {}, el('ul', {}, ...['About', 'Accessibility', 'User Agreement', 'Privacy Policy'].map(t => el('li', {}, t))));
/** The person's own card, the page's first section. */
const profileCard = (slug, name, headline, opts = {}) => el('section', { class: 'artdeco-card pv-top-card break-words mt2' },
  el('div', { class: 'pv-top-card__photo-wrapper' }, el('img', { class: 'pv-top-card__photo', alt: name })),
  el('div', { class: 'flex-1 min-width-0' },
    el('div', { class: 'pv-top-card__non-self-detail-wide' },
      el('h1', { class: 'text-heading-xlarge inline break-words' }, opts.heading || name),
      ...(opts.pronouns ? [el('span', { class: 'pv-top-card--pronouns' }, ' ' + opts.pronouns)] : [])),
    ...(headline ? [el('div', { class: 'text-body-medium break-words' }, headline)] : []),
    el('div', { class: 'text-body-small t-14 t-black--light mt1 break-words' },
      el('span', { class: 'text-body-small inline t-black--light break-words' }, opts.location || 'Bengaluru, Karnataka, India'),
      el('span', { 'aria-hidden': 'true' }, ' · '),
      el('span', { class: 'text-body-small' }, '500+ connections'),
      el('span', { 'aria-hidden': 'true' }, ' · '),
      el('a', { href: atProfile(slug) }, 'Contact info')),
    el('div', { class: 'pv-top-card__actions mt-display-block' },
      ...['Message', 'Connect', 'More'].map(label => el('button', {}, el('span', { class: 'artdeco-button__text' }, label))))),
  // The panel beside the card names the current company and links its page.
  ...(opts.companyHref ? [el('a', { class: 'pv-text-details__right-panel-item-container', href: opts.companyHref },
    el('span', { class: 'text-body-small t-14--normal t-black--light' }, 'Current company'),
    el('span', { class: 't-14--normal t-black t-bold' }, opts.companyName || ''))] : []));
/** One Experience entry. LinkedIn marks each value with a hidden label, which the rendered text joins to it. */
const experienceEntry = ([role, company, href, dates]) => {
  const glued = (label, value) => el('div', { class: 'display-flex align-items-center' },
    el('span', { class: 'visually-hidden' }, label), value);
  return el('li', { class: 'artdeco-list__item pv-profile-section__list-item' },
    el('a', { href, 'aria-label': company, class: 'pv-entity__logo company-page-logo' }, el('img', { alt: company })),
    el('div', { class: 'display-flex flex-column full-width align-self-center' },
      glued('Title', el('span', { class: 't-14 t-normal' }, role)),
      glued('Company name', el('a', { href, 'data-control-name': 'control.company' }, el('span', { class: 't-14 t-normal' }, company))),
      el('div', { class: 'display-flex align-items-center t-14 t-normal text-body-medium' },
        el('span', { class: 'visually-hidden' }, 'Employment duration'),
        el('span', { class: 't-14 t-normal t-black--light' }, dates)),
      el('button', {}, el('span', {}, 'Show details'))));
};
/**
 * An entry of the signed-in page that groups several roles under one employer: the
 * employer's own name is the entry's first heading and links its page, and each
 * role under it is a heading of its own with its dates. [employer, company page, dates], then [role, dates] each.
 */
const groupedEntry = ([company, href, dates], ...roles) => el('li', { class: 'artdeco-list__item pv-profile-section__list-item' },
  el('div', { class: 'artdeco-entity-lockup' },
    el('div', { class: 'artdeco-entity-lockup__content' },
      el('div', { class: 'artdeco-entity-lockup-title' },
        el('h3', { class: 't-16 t-black t-bold' }, el('a', { href, 'data-control-name': 'control.company' }, company)),
        el('span', { class: 'pv-entity__secondary-title t-bold' }, 'Full-time')),
      el('div', {}, el('span', { class: 'visually-hidden' }, 'Employment duration'), el('span', { class: 't-black--light' }, dates)),
      el('ul', { class: 'pv-entity__position-group' }, ...roles.map(([role, span]) =>
        el('li', { class: 'pv-entity__position-group-item' },
          el('h4', { class: 't-14 t-black t-bold' }, role),
          el('div', {}, el('span', { class: 'visually-hidden' }, 'Dates Employed'), el('span', { class: 't-black--light' }, span))))))));
/** The Experience section. Each entry is [role, company, company page, dates], newest first. */
const experience = (...entries) => el('section', { class: 'artdeco-card pv-profile-card break-words mt2' },
  el('div', { id: 'experience' },
    el('div', { class: 'pv-profile-card__section-header' },
      el('h2', { class: 'pv-profile-section__card-heading' }, 'Experience'),
      el('a', { href: '#', 'aria-label': 'Add experience' }, 'Add profile section')),
    el('ul', { class: 'experience__list' }, ...entries.map(experienceEntry))));
/**
 * The public profile page, as a signed-out visitor sees it: a simpler card whose
 * headline is a second-level heading, and entries that name the employer on a
 * line with the kind of job, without a company link. Each entry is [role, company, kind, dates].
 */
const publicCard = (name, headline) => el('section', { class: 'core-rail' },
  el('section', {}, el('div', { class: 'top-card-layout' }, el('div', { class: 'top-card-layout__card' },
    el('div', {},
      el('h1', { class: 'top-card-layout__title' }, name),
      el('h2', { class: 'top-card-layout__headline break-words mt1' }, headline),
      el('h3', { class: 'top-card-layout__location' }, 'Bengaluru, Karnataka, India'))))));
const publicExperience = (...entries) => el('section', { id: 'experience' },
  el('h2', { class: 'pv-profile-section__card-heading' }, 'Experience'),
  el('ul', {}, ...entries.map(([role, company, kind, dates]) => el('li', {},
    el('div', { class: 'display-flex justify-space-between' },
      el('div', {},
        el('h3', { class: 't-16 t-black t-bold' }, role),
        el('div', {}, el('span', { class: 't-14 t-black--light t-normal' }, company + (kind ? ' · ' + kind : ''))),
        el('span', {}, el('span', { class: 't-14 t-black--light t-normal' }, dates))))))));
const publicPage = (slug, name, headline, ...entries) => pageDoc({
  title: name + ' - ' + headline + ' | LinkedIn',
  head: [metaTag('og:title', name), metaTag('og:url', atProfile(slug)), el('link', { rel: 'canonical', href: atProfile(slug) })],
  body: [siteNav(true), el('main', { id: 'main-content' }, publicCard(name, headline), publicExperience(...entries)), alsoViewed(), siteFooter()]
});
/**
 * A profile page: the site's navigation, the person's card or the unpainted
 * shell in its place, the sections under it and the rail beside it.
 * `declared` is the profile the page's own metadata names, when it is not this one.
 */
const profilePage = (slug, { title, ogTitle, card = null, sections = [], declared, person, signedOut = false }) => pageDoc({
  title,
  head: [
    metaTag('og:title', ogTitle === undefined ? title : ogTitle),
    metaTag('og:url', declared || atProfile(slug)),
    el('link', { rel: 'canonical', href: declared || atProfile(slug) }),
    ...(person ? [el('script', { type: 'application/ld+json' }, JSON.stringify(person))] : [])
  ],
  body: [
    siteNav(signedOut),
    el('main', { id: 'main-content', class: 'scaffold-layout--main' },
      ...(card ? [card] : [el('div', { class: 'scaffold-layout__loader' }, 'Loading')]),
      ...sections),
    alsoViewed(),
    siteFooter()
  ]
});
/** What the extractor reads on a profile page, as [first name, last name, role, company]. */
const readAs = (slug, page) => {
  const rows = onPage(atProfile(slug), page, () => extractPageLeads()).rows;
  return [rows[0].firstName, rows[0].lastName, rows[0].designation, rows[0].company];
};
const painted = (slug, name, headline) => ({ title: name + ' - ' + headline + ' | LinkedIn', card: profileCard(slug, name, headline) });
const shell = (slug) => ({ title: 'LinkedIn', ogTitle: 'LinkedIn', signedOut: true });

T('profile page: a painted card gives the person, the headline as the role and the employer named in it', () => {
  const slug = 'jane-doe';
  const page = profilePage(slug, { ...painted(slug, 'Jane Doe', 'Chief Technology Officer at Acme Corp'),
    sections: [experience(['Senior Engineer', 'Old Corp', 'https://www.linkedin.com/company/old-corp/', 'Jan 2015 - Dec 2019 · 4 yrs'])] });
  assert.deepEqual(readAs(slug, page), ['Jane', 'Doe', 'Chief Technology Officer', 'Acme Corp']);
  // The rail holds other people with roles, and the card its buttons: neither is read.
  assert.equal(onPage(atProfile(slug), page, () => extractPageLeads()).rows.length, 1);
  // Pronouns after the name are not part of it.
  const withPronouns = profilePage(slug, { ...painted(slug, 'Jane Doe', 'Chief Technology Officer at Acme Corp'),
    card: profileCard(slug, 'Jane Doe', 'Chief Technology Officer at Acme Corp', { pronouns: '(she/her)' }) });
  assert.deepEqual(readAs(slug, withPronouns), ['Jane', 'Doe', 'Chief Technology Officer', 'Acme Corp']);
});

T('profile page: a heading that has not been painted is covered by the page\'s own title, its Open Graph title, or a Person block for this profile', () => {
  // The tab's title, with the unread count a signed-in tab can carry.
  assert.deepEqual(readAs('ronakdesai', profilePage('ronakdesai', {
    title: '(1) Ronak Desai - Chief Executive Officer at Parle | LinkedIn', ogTitle: 'LinkedIn', signedOut: true
  })), ['Ronak', 'Desai', 'Chief Executive Officer', 'Parle']);
  // Only the Open Graph title.
  assert.deepEqual(readAs('navnitpandita', profilePage('navnitpandita', {
    title: 'LinkedIn', ogTitle: 'Navnit Pandita - Managing Director at Parle'
  })), ['Navnit', 'Pandita', 'Managing Director', 'Parle']);
  // Only structured data that states which profile it describes.
  const sanjay = 'sanjay-joshi-parle-products';
  assert.deepEqual(readAs(sanjay, profilePage(sanjay, { title: 'LinkedIn', ogTitle: 'LinkedIn',
    person: { '@type': 'Person', name: 'Sanjay Joshi', jobTitle: 'President at Parle Products', mainEntityOfPage: { '@id': atProfile(sanjay) } }
  })), ['Sanjay', 'Joshi', 'President', 'Parle Products']);
});

T('profile page: a shell, a stranger\'s details and the address itself name nobody', () => {
  const slug = 'sanjay-joshi-parle-products';
  const nobody = (page) => assert.deepEqual(onPage(atProfile(slug), page, () => extractPageLeads()).rows, []);
  // The unpainted page: navigation and loader only.
  nobody(profilePage(slug, shell(slug)));
  // A card whose heading is the sign-in button.
  nobody(profilePage(slug, { title: 'LinkedIn', card: profileCard(slug, 'Sign in', 'Join LinkedIn'), signedOut: true }));
  // A Person block for somebody else, and one with no address at all.
  nobody(profilePage(slug, { title: 'LinkedIn', ogTitle: 'LinkedIn', person: { '@type': 'Person', name: 'Someone Else', url: atProfile('someone-else') } }));
  nobody(profilePage(slug, { title: 'LinkedIn', ogTitle: 'LinkedIn', person: { '@type': 'Person', name: 'A Name Without An Address' } }));
  // A page that declares another profile names nobody here, whatever its title says.
  nobody(profilePage(slug, { title: 'Sanjay Joshi - President at Parle Products | LinkedIn', declared: atProfile('someone-else') }));
  // The address spells a name; the page says nothing. The slug is never a source.
  nobody(profilePage('jane-doe', shell('jane-doe')));
});

T('profile page: one-word names, names in other alphabets and short headlines are read as the page shows them', () => {
  const cases = [
    ['madhuri', 'Madhuri', 'Founder at Madhuri Films', ['Madhuri', '', 'Founder', 'Madhuri Films']],
    ['ronak-desai', 'रोनक देसाई', 'Chief Executive Officer at Parle', ['रोनक', 'देसाई', 'Chief Executive Officer', 'Parle']],
    ['zhang-san', '张三', 'Founder at Alibaba', ['张三', '', 'Founder', 'Alibaba']],
    ['anne-marie', 'Anne-Marie O’Neill', 'CEO', ['Anne-Marie', 'O’Neill', 'CEO', '']],
    ['jose-garcia', 'José García-López', 'Co-Founder and CEO', ['José', 'García-López', 'Co-Founder and CEO', '']],
    // Particles and surnames keep their place: the first word is the first name.
    ['maria', 'María de la Concepción García y López', 'CEO at Banco Sur', ['María', 'de la Concepción García y López', 'CEO', 'Banco Sur']]
  ];
  for (const [slug, name, headline, expected] of cases) {
    assert.deepEqual(readAs(slug, profilePage(slug, painted(slug, name, headline))), expected, name);
  }
});

T('profile page: when the headline names no employer, the topmost Experience entry gives it only while that role is current', () => {
  const slug = 'jane-doe';
  const NEW_CO = 'https://www.linkedin.com/company/new-co/';
  const OLD_CORP = 'https://www.linkedin.com/company/old-corp/';
  // The current company first, an older job under it.
  assert.deepEqual(readAs(slug, profilePage(slug, { title: 'LinkedIn',
    sections: [experience(['Chief Technology Officer', 'New Co', NEW_CO, 'Jan 2020 - Present · 6 yrs'],
      ['Senior Engineer', 'Old Corp', OLD_CORP, 'Jan 2015 - Dec 2019 · 4 yrs'])],
    card: profileCard(slug, 'Jane Doe', 'Chief Technology Officer') })),
  ['Jane', 'Doe', 'Chief Technology Officer', 'New Co']);
  // The top entry has ended: a past role, and no company is claimed.
  assert.deepEqual(readAs(slug, profilePage(slug, { title: 'LinkedIn',
    sections: [experience(['Senior Engineer', 'Old Corp', OLD_CORP, 'Jan 2015 - Dec 2019 · 4 yrs'])],
    card: profileCard(slug, 'Jane Doe', 'Consultant') })), ['Jane', 'Doe', 'Consultant', '']);
  // No headline at all: the current entry gives the role as well.
  assert.deepEqual(readAs(slug, profilePage(slug, { title: 'LinkedIn',
    sections: [experience(['Founder', 'Own Studio', 'https://www.linkedin.com/company/own-studio/', '2022 - Present'])],
    card: profileCard(slug, 'Jane Doe', '') })), ['Jane', 'Doe', 'Founder', 'Own Studio']);
});

T('profile page: the public profile, as a signed-out visitor sees it, is read the same way', () => {
  const slug = 'jane-doe';
  // The headline is a second-level heading, and the employer has no company link:
  // it is named on the line with the kind of job.
  assert.deepEqual(readAs(slug, publicPage(slug, 'Jane Doe', 'Chief Technology Officer',
    ['Chief Technology Officer', 'New Co', 'Full-time', 'Jan 2020 - Present · 6 yrs'],
    ['Senior Engineer', 'Old Corp', 'Full-time', 'Jan 2015 - Dec 2019 · 4 yrs'])), ['Jane', 'Doe', 'Chief Technology Officer', 'New Co']);
  // No kind of job on the line, so no employer is claimed; a one-word name still reads.
  assert.deepEqual(readAs(slug, publicPage(slug, 'Madhuri', 'Founder',
    ['Founder', 'Own Studio', '', '2022 - Present'])), ['Madhuri', '', 'Founder', '']);
  // The name comes from the public page's own title when its heading is not painted.
  assert.deepEqual(readAs(slug, pageDoc({
    title: 'Jane Doe - Chief Technology Officer at New Co | LinkedIn',
    head: [metaTag('og:title', 'Jane Doe'), metaTag('og:url', atProfile(slug) + 'details/experience/'),
      el('link', { rel: 'canonical', href: atProfile(slug) + 'details/experience/' })],
    body: [siteNav(true), el('main', {}, 'Loading')]
  })), ['Jane', 'Doe', 'Chief Technology Officer', 'New Co']);
});

T('profile page state: a wall is known by where LinkedIn sent the tab, and by the page\'s own title', () => {
  const state = (url, title, text = '') =>
    onPage(url, { title, body: { innerText: text } }, () => readProfilePageState()).state;
  // The sign-in wall a profile address is sent to, whatever words the page shows.
  assert.equal(state('https://www.linkedin.com/authwall?trk=bf&sessionRedirect=https%3A%2F%2Fwww.linkedin.com%2Fin%2Fjane-doe', 'LinkedIn'), 'authwall');
  assert.equal(state('https://www.linkedin.com/uas/login?trk=login', 'LinkedIn'), 'authwall');
  assert.equal(state('https://www.linkedin.com/checkpoint/lg/login-two-factor-verification?challengeId=abc', 'LinkedIn'), 'captcha');
  // A sign-in or sign-up page that keeps the profile's address.
  assert.equal(state(atProfile('jane-doe'), 'Sign Up | LinkedIn'), 'authwall');
  assert.equal(state(atProfile('jane-doe'), 'LinkedIn Login, Sign in | LinkedIn'), 'authwall');
  // A security check, and a missing profile.
  assert.equal(state(atProfile('jane-doe'), 'Just a moment...'), 'captcha');
  assert.equal(state(atProfile('jane-doe'), 'Page not found | LinkedIn'), 'not-found');
  // A public profile still shows its own words: signed-out navigation and a
  // sign-in prompt beside the profile are not a wall, and neither is a headline
  // that happens to mention logging in.
  assert.equal(state(atProfile('jane-doe'), 'Jane Doe - Head of Login Systems at Acme | LinkedIn', 'LinkedIn\nHome\nJoin now\nSign in'), 'ok');
});

await TA('worker: a profile that paints its person late is waited for, not reported empty', async () => {
  const slug = 'jane-doe';
  let probes = 0;
  await withWorker({
    respond: profileSite(() => ({ doc: ++probes <= 6
      ? profilePage(slug, shell(slug))
      : profilePage(slug, painted(slug, 'Jane Doe', 'Chief Technology Officer at Acme Corp')) })),
    settings: plainSettings
  }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.profileState, 'read', 'the unpainted page was waited out, not read as a blank');
    assert.equal(comp.people[0].name, 'Jane Doe');
    assert.equal(comp.people[0].designation, 'Chief Technology Officer');
    assert.equal(comp.name, 'Acme Corp');
    assert.ok(probes > 6, 'the page was looked at again until it named someone: ' + probes);
    const row = readCsv(buildCSV(w.store.job.results))[1];
    assert.deepEqual([row[0], row[1], row[2], row[9]], ['Jane', 'Doe', 'Chief Technology Officer', atProfile(slug)]);
  });
});

await TA('worker: a page that never shows the person keeps one honest row — the address held, every other cell blank, the reason and the next step said', async () => {
  // One page that never paints; one whose heading is the sign-in button.
  const quiet = (slug) => profilePage(slug, { title: 'LinkedIn', card: profileCard(slug, 'Sign in', 'Join LinkedIn'), signedOut: true });
  await withWorker({
    respond: profileSite((url) => ({ doc: url.endsWith('/in/junk-h1/') ? quiet('junk-h1') : profilePage('jane-doe', shell('jane-doe')) })),
    settings: plainSettings
  }, async (w) => {
    await w.send({ type: 'start', items: [profileItem('jane-doe'), profileItem('junk-h1')] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.deepEqual(w.store.job.results.map(c => c.profileState), ['unreadable', 'unreadable']);
    for (const comp of w.store.job.results) {
      assert.equal(comp.people.length, 1, 'one row per supplied address');
      assert.equal(comp.people[0].name, '');
      assert.equal(comp.people[0].url, comp.url);
    }
    const table = readCsv(buildCSV(w.store.job.results));
    assert.equal(table.length, 3, 'two rows, plus the header');
    assert.equal(table[0].join(','), CRM_EXPORT_HEADERS.join(','), 'the CSV contract is unchanged');
    for (const row of table.slice(1)) {
      assert.equal(row.length, 10);
      assert.deepEqual(row.slice(0, 9), ['', '', '', '', '', '', '', '', ''], 'no cell holds a guess or the pasted line');
      assert.ok(/^https:\/\/www\.linkedin\.com\/in\//.test(row[9]), row[9]);
    }
    const notes = companyNotices(w.store.job.results);
    assert.deepEqual(notes, [atProfile('jane-doe'), atProfile('junk-h1')].map(url =>
      'The profile page opened but showed no profile details (' + url + ') — the row keeps the address you supplied; ' +
      'its other cells are not verified. Open the address yourself: if LinkedIn asks you to sign in, do that, then Refresh all.'));
    assert.equal(w.store.job.attention, null, 'a page that showed nothing is not a wall for the others');
  });
});

await TA('worker: a tab still showing the previous profile is never read as this person', async () => {
  const previous = 'previous-person';
  const earlier = profilePage(previous, painted(previous, 'Previous Person', 'Chief Executive Officer at Earlier Co'));
  const slug = 'jane-doe';
  let probes = 0;
  await withWorker({
    respond: profileSite(() => (++probes <= 3
      ? { doc: earlier, finalUrl: atProfile(previous) }
      : { doc: profilePage(slug, painted(slug, 'Jane Doe', 'Chief Technology Officer at Acme Corp')) })),
    settings: plainSettings
  }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.profileState, 'read');
    assert.equal(comp.people[0].name, 'Jane Doe');
    assert.equal(comp.name, 'Acme Corp');
    assert.ok(probes > 3, 'the earlier page was looked past: ' + probes);
    assert.equal(JSON.stringify(w.store.job).includes('Previous Person'), false, 'nothing of the earlier page reached the results');
  });
});

await TA('worker: the sign-in wall and the security check are known by where LinkedIn sent the tab, and two stop the rest', async () => {
  const shellDoc = profilePage('x', shell('x'));
  const landing = {
    walled: 'https://www.linkedin.com/authwall?trk=bf&sessionRedirect=https%3A%2F%2Fwww.linkedin.com%2Fin%2Fwalled%2F',
    checked: 'https://www.linkedin.com/checkpoint/lg/login-two-factor-verification?challengeId=abc'
  };
  await withWorker({
    respond: profileSite((url) => {
      const slug = url.split('/in/')[1].replace(/\/$/, '');
      return landing[slug] ? { doc: shellDoc, finalUrl: landing[slug] }
        : { doc: profilePage(slug, painted(slug, 'Jane Doe', 'Chief Technology Officer at Acme Corp')) };
    }),
    settings: plainSettings
  }, async (w) => {
    await w.send({ type: 'start', items: [profileItem('walled'), profileItem('checked'), profileItem('open')] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.deepEqual(w.store.job.results.map(c => c.profileState), ['authwall', 'captcha', 'blocked']);
    assert.match(String(w.store.job.attention), /LinkedIn asked for a security check before showing profiles/);
    const table = readCsv(buildCSV(w.store.job.results));
    assert.equal(table.length, 4, 'one row per supplied address, plus the header');
    for (const row of table.slice(1)) {
      assert.deepEqual(row.slice(0, 9), ['', '', '', '', '', '', '', '', '']);
      assert.ok(/^https:\/\/www\.linkedin\.com\/in\/(walled|checked|open)\/$/.test(row[9]), row[9]);
    }
  });
});

await TA('worker: a missing profile is that address\'s own outcome and does not hold the others back', async () => {
  const gone = { title: 'Page not found | LinkedIn', body: { innerText: 'Page not found' }, querySelector: () => null, querySelectorAll: () => [] };
  await withWorker({
    respond: profileSite((url) => (/\/in\/gone-[12]\//.test(url) ? { doc: gone }
      : { doc: profilePage('jane-doe', painted('jane-doe', 'Jane Doe', 'Chief Technology Officer at Acme Corp')) })),
    settings: plainSettings
  }, async (w) => {
    await w.send({ type: 'start', items: [profileItem('gone-1'), profileItem('gone-2'), profileItem('jane-doe')] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.deepEqual(w.store.job.results.map(c => c.profileState), ['not-found', 'not-found', 'read']);
    assert.equal(w.store.job.results[2].people[0].name, 'Jane Doe', 'the third address is still read');
    assert.equal(w.store.job.attention, null, 'two missing addresses are not a wall');
    assert.equal(w.notes.includes('ls-profile'), false);
    assert.match(companyNotices(w.store.job.results)[0], /^LinkedIn has no profile at this address \(https:\/\/www\.linkedin\.com\/in\/gone-1\/\)/);
  });
});

await TA('worker: a heading that never renders still names the person — from the page\'s own title, its Open Graph title, or its Person block', async () => {
  const read = async (slug, page) => {
    let comp = null;
    await withWorker({ respond: profileSite(() => ({ doc: page })), settings: plainSettings }, async (w) => {
      await w.send({ type: 'start', items: [profileItem(slug)] });
      await waitUntil(() => w.store.job && !w.store.job.running);
      comp = w.store.job.results[0];
    });
    return comp;
  };
  // Only the tab's title names them.
  const byTitle = await read('ronakdesai', profilePage('ronakdesai', {
    title: '(1) Ronak Desai - Chief Executive Officer at Parle | LinkedIn', ogTitle: 'LinkedIn', signedOut: true }));
  assert.equal(byTitle.profileState, 'read');
  assert.equal(byTitle.people[0].name, 'Ronak Desai', 'named by the page\'s own title, never by the slug');
  assert.equal(byTitle.people[0].designation, 'Chief Executive Officer');
  assert.equal(byTitle.name, 'Parle');
  const row = readCsv(buildCSV([byTitle]))[1];
  assert.deepEqual([row[0], row[1], row[2], row[4], row[9]], ['Ronak', 'Desai', 'Chief Executive Officer', 'Parle', atProfile('ronakdesai')]);
  // Only the Open Graph title names them.
  const byOg = await read('navnitpandita', profilePage('navnitpandita', { title: 'LinkedIn', ogTitle: 'Navnit Pandita - Managing Director at Parle' }));
  assert.equal(byOg.profileState, 'read');
  assert.equal(byOg.people[0].name, 'Navnit Pandita');
  // Only a Person block that names this very profile.
  const sanjay = 'sanjay-joshi-parle-products';
  const byData = await read(sanjay, profilePage(sanjay, { title: 'LinkedIn', ogTitle: 'LinkedIn',
    person: { '@type': 'Person', name: 'Sanjay Joshi', jobTitle: 'President at Parle Products', mainEntityOfPage: { '@id': atProfile(sanjay) } } }));
  assert.equal(byData.profileState, 'read');
  assert.equal(byData.people[0].designation, 'President');
  assert.equal(byData.name, 'Parle Products');
  // A Person block for somebody else names nobody here: one row, the address, nothing else.
  const stranger = await read(sanjay, profilePage(sanjay, { title: 'LinkedIn', ogTitle: 'LinkedIn',
    person: { '@type': 'Person', name: 'Someone Else', url: atProfile('someone-else') } }));
  assert.equal(stranger.profileState, 'unreadable', 'a stranger\'s Person block is never this person');
  const blank = readCsv(buildCSV([stranger]));
  assert.equal(blank.length, 2);
  assert.deepEqual(blank[1].slice(0, 9), ['', '', '', '', '', '', '', '', '']);
  assert.equal(blank[1][9], atProfile(sanjay));
});

await TA('worker: a profile may present one name-word, or a name in another alphabet', async () => {
  const read = async (slug, name, headline) => {
    let comp = null;
    await withWorker({ respond: profileSite(() => ({ doc: profilePage(slug, painted(slug, name, headline)) })), settings: plainSettings }, async (w) => {
      await w.send({ type: 'start', items: [profileItem(slug)] });
      await waitUntil(() => w.store.job && !w.store.job.running);
      comp = w.store.job.results[0];
    });
    return [comp, readCsv(buildCSV([comp]))[1]];
  };
  const [madhuri, row] = await read('madhuri', 'Madhuri', 'Founder at Madhuri Films');
  assert.equal(madhuri.profileState, 'read');
  assert.equal(madhuri.people[0].name, 'Madhuri', 'a single-word name is a name');
  assert.deepEqual([row[0], row[1], row[2], row[4]], ['Madhuri', '', 'Founder', 'Madhuri Films']);
  const [ronak, devanagari] = await read('ronak-desai', 'रोनक देसाई', 'Chief Executive Officer at Parle');
  assert.equal(ronak.people[0].name, 'रोनक देसाई', 'a name in any alphabet is a name');
  assert.deepEqual([devanagari[0], devanagari[1]], ['रोनक', 'देसाई']);
});

// ---- v2.9.3: the ten addresses of the field report, and what each page gives ----

const FIELD_SLUGS = ['sanjay-joshi-parle-products', 'ronakdesai', 'navnitpandita', 'sangalrahul', 'yoginder',
  'shivinder-pratap-singh-593155a', 'manas-mehra', 'swastika-johorey-2251228', 'siddharth-shanker-v-46bbb92b', 'rahulpuri1'];
// Pasted out of a chat thread: the scheme's colon and the host's dots escaped, a
// trailing backslash on every line but the last, a nonbreaking space on that one.
const FIELD_PASTE = FIELD_SLUGS.map((slug, i) =>
  'https\\://www\\.linkedin\\.com/in/' + slug + '/' + (i < FIELD_SLUGS.length - 1 ? '\\' : '\u00a0')).join('\n');

T('input: the ten pasted profile addresses of the field report are ten profiles, each once', () => {
  const parsed = parseCompanyInput(FIELD_PASTE);
  assert.deepEqual(inputSummary(parsed), { companies: 0, profiles: 10 });
  assert.equal(parsed.invalid.length, 0, JSON.stringify(parsed.invalid));
  assert.deepEqual(parsed.items.map(i => i.url), FIELD_SLUGS.map(atProfile));
  assert.ok(parsed.items.every(i => i.type === 'profile' && i.companyUrl === null));
  // Pasted again in other forms, beside two companies and one broken line: still ten.
  const again = parseCompanyInput([
    FIELD_PASTE,
    'https://www.linkedin.com/in/ronakdesai',
    'in.linkedin.com/in/ronakdesai/?trk=public',
    'http://www.linkedin.com/in/Yoginder/',
    '| [Rahul Sangal](https://www.linkedin.com/in/sangalrahul/ "LinkedIn") |',
    'Acme Corp',
    'https://www.linkedin.com/company/acme-corp/about/',
    'htps:\\//www.linkedin.com/in/manas-mehra/'
  ].join('\n'));
  assert.deepEqual(inputSummary(again), { companies: 2, profiles: 10 });
  assert.equal(again.invalid.length, 1, JSON.stringify(again.invalid));
  assert.equal(new Set(again.items.filter(i => i.type === 'profile').map(i => i.url)).size, 10);
});

await TA('worker: the ten addresses come back as ten rows, each keeping its address and holding what its page gave', async () => {
  await withWorker({
    respond: profileSite((url) => {
      const slug = url.split('/in/')[1].replace(/\/$/, '');
      // A fictional person per address, named by letters only, as a name is.
      const who = 'Person ' + String.fromCharCode(65 + FIELD_SLUGS.indexOf(slug));
      return { doc: profilePage(slug, painted(slug, who, 'Chief Information Officer at Example ' + who)) };
    }),
    settings: plainSettings
  }, async (w) => {
    await w.send({ type: 'start', items: parseCompanyInput(FIELD_PASTE).items });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const table = readCsv(buildCSV(w.store.job.results));
    assert.equal(table[0].join(','), CRM_EXPORT_HEADERS.join(','), 'the CSV contract is unchanged');
    assert.equal(table.length, 11, 'ten rows, plus the header');
    assert.deepEqual(table.slice(1).map(r => r[9]).sort(), FIELD_SLUGS.map(atProfile).sort());
    for (const row of table.slice(1)) {
      assert.equal(row.length, 10);
      assert.equal(row[2], 'Chief Information Officer', 'a headline that is one phrase is the role');
      assert.ok(/^Example /.test(row[4]), 'the employer the headline names: ' + row[4]);
      assert.deepEqual(row.slice(5, 9), ['', '', '', ''], 'no company page was confirmed, so no company facts');
    }
  });
});

T('profile page: the role is the headline when it is one phrase, else the current Experience title, else the first role the list states — never the whole list', () => {
  const slug = 'ronakdesai';
  const LIST = 'AVP - IT | Chief Information Officer (CIO) | Digital Transformation Leader | SAP S/4HANA | Cybersecurity | AI & Enterprise Architecture';
  // A list: the title of the current entry is the role, and the list stays with the record in full.
  const listed = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Ronak Desai', LIST),
    sections: [experience(['Assistant Vice President - IT', 'Example Bank', 'https://www.linkedin.com/company/example-bank/', 'Jan 2021 - Present · 5 yrs'])] }),
    () => extractPageLeads()).rows[0];
  assert.equal(listed.designation, 'Assistant Vice President - IT');
  assert.equal(listed.headline, LIST);
  assert.equal(listed.company, 'Example Bank');
  assert.equal(listed.companyUrl, 'https://www.linkedin.com/company/example-bank/');
  // The same list with no current entry on the page: its own first stated role,
  // and the whole list stays with the record.
  const bare = onPage(atProfile(slug), profilePage(slug, painted(slug, 'Ronak Desai', LIST)), () => extractPageLeads()).rows[0];
  assert.equal(bare.designation, 'Chief Information Officer (CIO)', 'the first role the list itself states');
  assert.equal(bare.headline, LIST);
  assert.equal(bare.company, '', 'no employer stated');
  // The same list with nothing role-like in it either: blank, never a guess.
  const words = onPage(atProfile(slug), profilePage(slug, painted(slug, 'Ronak Desai', 'SAP S/4HANA | Cybersecurity | AI & Enterprise Architecture')), () => extractPageLeads()).rows[0];
  assert.equal(words.designation, '');
  // An initial stays part of the surname, as published; bars written as " I " are a list too.
  const sanjay = 'sanjay-joshi-parle-products';
  const byList = onPage(atProfile(sanjay), profilePage(sanjay, { ...painted(sanjay, 'Sanjay J. Joshi',
    'CTO I CIO I CDO Head of IT and Digital Transformation (Software, Infrastructure & Security, Data Analytics, Digital Transformation)'),
    sections: [experience(['Chief Technology Officer', 'Parle Products', 'https://www.linkedin.com/company/parle-products/', '2019 - Present'])] }),
    () => extractPageLeads()).rows[0];
  assert.deepEqual([byList.firstName, byList.lastName, byList.designation, byList.company], ['Sanjay', 'J. Joshi', 'Chief Technology Officer', 'Parle Products']);
  const initial = onPage(atProfile('siddharth-shanker-v-46bbb92b'), profilePage('siddharth-shanker-v-46bbb92b',
    painted('siddharth-shanker-v-46bbb92b', 'Siddharth Shanker V.', 'Vice President, Sales')), () => extractPageLeads()).rows[0];
  assert.deepEqual([initial.firstName, initial.lastName, initial.designation], ['Siddharth', 'Shanker V.', 'Vice President, Sales']);
  // A long single phrase that reads as a tagline is not a role either; the name is kept as the profile shows it.
  const rahul = 'rahulpuri1';
  const tagline = 'CIO & CISO enabling AI-led Digital Transformation, Cyber Resilience & Enterprise Scale Operations across F&B Retail & QSR';
  const byTagline = onPage(atProfile(rahul), profilePage(rahul, painted(rahul, 'Rrahul Puuri', tagline)), () => extractPageLeads()).rows[0];
  assert.deepEqual([byTagline.firstName, byTagline.lastName, byTagline.designation, byTagline.headline], ['Rrahul', 'Puuri', '', tagline]);
  // A past entry is never the role; the headline's own stated one stands, and the past employer never does.
  const past = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Ronak Desai', LIST),
    sections: [experience(['Assistant Vice President - IT', 'Example Bank', 'https://www.linkedin.com/company/example-bank/', 'Jan 2015 - Dec 2019 · 4 yrs'])] }),
    () => extractPageLeads()).rows[0];
  assert.deepEqual([past.designation, past.company], ['Chief Information Officer (CIO)', '']);
});

T('profile page: a headline that marks its role as over names neither the role nor the employer — a former employer is never the current one', () => {
  const slug = 'rahulpuri1';
  // "Former Chief Information Officer at Old Corp" is history; the current entry says what is done now.
  const moved = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Rrahul Puuri', 'Former Chief Information Officer at Old Corp'),
    sections: [experience(['Advisor', 'New Co', 'https://www.linkedin.com/company/new-co/', '2023 - Present'])] }), () => extractPageLeads()).rows[0];
  assert.deepEqual([moved.designation, moved.company, moved.companyUrl, moved.headline],
    ['Advisor', 'New Co', 'https://www.linkedin.com/company/new-co/', 'Former Chief Information Officer at Old Corp']);
  // Nothing current on the page: blank, never the former role or its employer.
  const gone = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Rrahul Puuri', 'Former Chief Information Officer at Old Corp'),
    sections: [experience(['Chief Information Officer', 'Old Corp', 'https://www.linkedin.com/company/old-corp/', '2015 - 2022 · 7 yrs'])] }),
    () => extractPageLeads()).rows[0];
  assert.deepEqual([gone.designation, gone.company, gone.companyUrl], ['', '', '']);
  const ex = onPage(atProfile(slug), profilePage(slug, painted(slug, 'Rrahul Puuri', 'Ex-CTO, Old Corp')), () => extractPageLeads()).rows[0];
  assert.deepEqual([ex.designation, ex.company], ['', '']);
  // A company that took a new name is not a former role.
  const renamed = onPage(atProfile(slug), profilePage(slug, painted(slug, 'Rrahul Puuri', 'Chief Information Officer at New Co (formerly Old Corp)')),
    () => extractPageLeads()).rows[0];
  assert.deepEqual([renamed.designation, renamed.company], ['Chief Information Officer', 'New Co (formerly Old Corp)']);
});

T('profile page: an employer the entry names without a link is still the employer, and the card\'s own company link is kept', () => {
  const slug = 'manas-mehra';
  const entry = el('section', { class: 'artdeco-card' }, el('div', { id: 'experience' },
    el('h2', {}, 'Experience'),
    el('ul', {}, el('li', {},
      el('div', {}, el('span', { class: 'visually-hidden' }, 'Title'), el('span', {}, 'Head of Engineering')),
      el('div', {}, el('span', { class: 'visually-hidden' }, 'Company name'), el('span', {}, 'Example Systems')),
      el('div', {}, el('span', { class: 'visually-hidden' }, 'Dates Employed'), el('span', {}, 'Mar 2022 - Present'))))));
  const row = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Manas Mehra', 'Head of Engineering'),
    card: profileCard(slug, 'Manas Mehra', 'Head of Engineering', { companyHref: 'https://www.linkedin.com/company/example-systems/?trk=x', companyName: 'Example Systems' }),
    sections: [entry] }), () => extractPageLeads()).rows[0];
  assert.equal(row.company, 'Example Systems');
  assert.equal(row.companyUrl, 'https://www.linkedin.com/company/example-systems/?trk=x');
  // With neither a labelled name nor a link, the card's company panel names the employer.
  const unlabelled = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Manas Mehra', 'Head of Engineering'),
    card: profileCard(slug, 'Manas Mehra', 'Head of Engineering', { companyHref: '/company/example-systems/', companyName: 'Example Systems' }) }),
    () => extractPageLeads()).rows[0];
  assert.equal(unlabelled.company, 'Example Systems');
  assert.equal(unlabelled.companyUrl, 'https://www.linkedin.com/company/example-systems/');
});

T('profile page: an entry that groups roles under one employer never makes the employer the role', () => {
  const slug = 'sangalrahul';
  const LIST = 'Digital Transformation | E-commerce | CRM | Marketing';
  const COKE = 'https://www.linkedin.com/company/the-coca-cola-company/';
  const section = (entry) => el('section', {}, el('div', { id: 'experience' }, el('h2', {}, 'Experience'), el('ul', {}, entry)));
  const grouped = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Rahul Sangal', LIST),
    sections: [section(groupedEntry(['The Coca-Cola Company', COKE, 'Jan 2019 - Present · 7 yrs'],
      ['Head, Digital', 'Jan 2021 - Present · 5 yrs'], ['Digital Manager', 'Jan 2019 - Dec 2020 · 2 yrs']))] }),
    () => extractPageLeads()).rows[0];
  assert.deepEqual([grouped.designation, grouped.company, grouped.companyUrl], ['Head, Digital', 'The Coca-Cola Company', COKE],
    'the first role under the employer, never the employer itself nor the older role');
  // The same when the employer's heading links nothing and its name is known from the line beside it.
  const named = el('li', {},
    el('h3', {}, 'Example Retail'),
    el('div', {}, el('span', {}, 'Example Retail'), el('span', {}, ' · Full-time')),
    el('div', {}, el('span', { class: 'visually-hidden' }, 'Employment duration'), el('span', {}, '2018 - Present · 8 yrs')),
    el('h4', {}, 'Head of Sales'),
    el('div', {}, el('span', { class: 'visually-hidden' }, 'Dates Employed'), el('span', {}, '2018 - Present · 8 yrs')));
  const plain = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Rahul Sangal', LIST), sections: [section(named)] }),
    () => extractPageLeads()).rows[0];
  assert.deepEqual([plain.designation, plain.company], ['Head of Sales', 'Example Retail']);
});

T('profile page: where the person is stays on the record, apart from the company\'s facts', () => {
  const slug = 'yoginder';
  const page = profilePage(slug, { ...painted(slug, 'Yoginder Grewal', 'Chief Information Officer'),
    card: profileCard(slug, 'Yoginder Grewal', 'Chief Information Officer', { location: 'Gurugram, Haryana, India' }),
    sections: [experience(['Chief Information Officer', 'Hindustan Coca-Cola Beverages Pvt Ltd', 'https://www.linkedin.com/company/hindustan-coca-cola-beverages-pvt-ltd/', '2019 - Present'])] });
  const row = onPage(atProfile(slug), page, () => extractPageLeads()).rows[0];
  assert.equal(row.location, 'Gurugram, Haryana, India');
  assert.equal('country' in row, false, 'a country is the company\'s, and comes from its page');
  // A headline that names a place is not the place line.
  const away = onPage(atProfile(slug), profilePage(slug, painted(slug, 'Yoginder Grewal', 'Sales Director, Singapore & India')), () => extractPageLeads()).rows[0];
  assert.equal(away.location, 'Bengaluru, Karnataka, India');
  assert.equal(away.designation, 'Sales Director, Singapore & India');
});

await TA('worker: a page whose title names the person before its card paints is waited on, and the card is what is read', async () => {
  const slug = 'shivinder-pratap-singh-593155a';
  const titled = profilePage(slug, { title: 'Shivinder Pratap Singh | LinkedIn', ogTitle: 'LinkedIn', signedOut: true });
  const full = profilePage(slug, { ...painted(slug, 'Shivinder Pratap Singh', 'President & CEO'),
    sections: [experience(['President & CEO', 'Example Holdings', 'https://www.linkedin.com/company/example-holdings/', '2018 - Present'])] });
  let probes = 0;
  await withWorker({ respond: profileSite(() => ({ doc: ++probes <= 5 ? titled : full })), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.profileState, 'read');
    assert.equal(comp.people[0].name, 'Shivinder Pratap Singh');
    assert.equal(comp.people[0].designation, 'President & CEO', 'not blank: the card was waited for');
    assert.equal(comp.name, 'Example Holdings', 'the employer came with the Experience section');
    assert.equal(comp.people[0].location, 'Bengaluru, Karnataka, India');
    assert.equal(probes, 6, 'read again as soon as the card painted, and returned at once: ' + probes);
  });
});

await TA('worker: while the employer is still missing the page is read a few rounds more, and what Experience gives is taken', async () => {
  const slug = 'navnitpandita';
  const LIST = 'Global IT Leader | CIO| CDIO | CTO | CISO | Digital Transformation Leader';
  const card = profilePage(slug, painted(slug, 'Navnit Pandita', LIST));
  const withExperience = profilePage(slug, { ...painted(slug, 'Navnit Pandita', LIST),
    sections: [experience(['Chief Information Officer', 'Example Utilities', 'https://www.linkedin.com/company/example-utilities/', '2020 - Present'])] });
  let probes = 0;
  await withWorker({ respond: profileSite(() => ({ doc: ++probes <= 3 ? card : withExperience })), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.people[0].designation, 'Chief Information Officer');
    assert.equal(comp.name, 'Example Utilities');
    assert.ok(probes > 3 && probes <= 6, 'neither returned at the first card nor waited out every round: ' + probes);
  });
});

await TA('worker: an Experience heading that has yet to show its entries is waited on, and once they come they are read', async () => {
  const slug = 'manas-mehra';
  const LIST = 'Sales Leader | Key Account Management | Channel & Distribution';
  const card = profilePage(slug, painted(slug, 'Manas Mehra', LIST));
  const headingOnly = profilePage(slug, { ...painted(slug, 'Manas Mehra', LIST), sections: [experience()] });
  const full = profilePage(slug, { ...painted(slug, 'Manas Mehra', LIST),
    sections: [experience(['Head of Sales', 'Example Retail', 'https://www.linkedin.com/company/example-retail/', '2022 - Present'])] });
  let probes = 0;
  await withWorker({ respond: profileSite(() => ({ doc: ++probes <= 4 ? (probes <= 2 ? card : headingOnly) : full })), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.deepEqual([comp.people[0].designation, comp.name], ['Head of Sales', 'Example Retail'], 'the entries were waited for');
    assert.equal(probes, 6, 'returned as soon as the entries were read: ' + probes);
  });
});

await TA('worker: an Experience heading that never shows its entries is given up on within the usual bound, and nothing is invented', async () => {
  const slug = 'swastika-johorey-2251228';
  const LIST = 'Marketing | Brand Strategy | Communications';
  const card = profilePage(slug, painted(slug, 'Swastika Johorey', LIST));
  const headingOnly = profilePage(slug, { ...painted(slug, 'Swastika Johorey', LIST), sections: [experience()] });
  let probes = 0;
  await withWorker({ respond: profileSite(() => ({ doc: ++probes <= 2 ? card : headingOnly })), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.profileState, 'read');
    assert.deepEqual([comp.people[0].designation, comp.name], ['', '']);
    assert.equal(w.opened.some(u => /bing\.com/.test(u)), false, 'no company, so nothing to look up');
    assert.equal(probes, 12, 'six reads of the card, then the wait ends: ' + probes);
  });
});

await TA('worker: the employer\'s page is the one the profile links, read without a search; COUNTRY is the company\'s, the person\'s location stays apart', async () => {
  const slug = 'sangalrahul';
  const page = profilePage(slug, { ...painted(slug, 'Rahul Sangal', 'Head, Digital at Coca Cola'),
    sections: [experience(['Head, Digital', 'The Coca-Cola Company', 'https://www.linkedin.com/company/the-coca-cola-company/?trk=profile', '2021 - Present'])] });
  const company = { data: { ...LI_COMPANY, name: 'The Coca-Cola Company', industry: 'Beverage Manufacturing', size: '10,001+ employees',
    hq: 'Atlanta, Georgia, United States', website: 'https://www.coca-cola.com/', url: 'https://www.linkedin.com/company/the-coca-cola-company/about/' } };
  await withWorker({ respond: profileSite(() => ({ doc: page }), { company: () => company }), settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', comp.error);
    assert.equal(comp.linkedinState, 'ok');
    assert.deepEqual([comp.name, comp.size, comp.country, comp.industry, comp.website],
      ['The Coca-Cola Company', '10,001+ employees', 'United States', 'Beverage Manufacturing', 'https://www.coca-cola.com/']);
    assert.equal(w.opened.some(u => /bing\.com/.test(u)), false, 'no search was needed');
    assert.deepEqual([comp.people[0].designation, comp.people[0].location], ['Head, Digital', 'Bengaluru, Karnataka, India']);
    assert.equal(comp.people[0].email, '', 'no address was published, so none is written');
    const row = readCsv(buildCSV(w.store.job.results))[1];
    assert.deepEqual(row, ['Rahul', 'Sangal', 'Head, Digital', '', 'The Coca-Cola Company', '10,001+ employees', 'United States',
      'Beverage Manufacturing', 'coca-cola.com', atProfile(slug)]);
    // With "Fill empty cells" on, the one empty cell is the placeholder and nothing else is.
    assert.equal(readCsv(buildCSV(w.store.job.results, { fillMissing: true }))[1][3], 'Not Found');
  });
});

await TA('worker: a page the profile links is used only when its own name fits the company the profile named — never as a different company\'s facts', async () => {
  const slug = 'ronakdesai';
  // The headline names Acme Corp; the current entry links Globex. The two disagree, so the
  // page is evidence only for the company it names, and the row keeps the company it stated.
  const page = profilePage(slug, { ...painted(slug, 'Ronak Desai', 'Chief Technology Officer at Acme Corp'),
    sections: [experience(['Chief Technology Officer', 'Globex', 'https://www.linkedin.com/company/globex/', '2022 - Present'])] });
  const acme = { data: { ...LI_COMPANY, name: 'Acme Corp', industry: 'Software', size: '501-1,000 employees',
    hq: 'Pune, Maharashtra, India', website: 'https://www.acme.example/', url: 'https://www.linkedin.com/company/acme-corp/about/' } };
  const globex = { data: { ...LI_COMPANY, name: 'Globex', size: '10,001+ employees', url: 'https://www.linkedin.com/company/globex/about/' } };
  const bing = bingPage([{ url: 'https://www.linkedin.com/company/acme-corp/', title: 'Acme Corp | LinkedIn', snippet: 'Acme Corp builds software.' }]);
  const asked = [];
  await withWorker({ respond: (url) => {
    if (/linkedin\.com\/company\//.test(url)) { asked.push(url); return /globex/.test(url) ? globex : acme; }
    return profileSite(() => ({ doc: page }), { bing })(url);
  }, settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', comp.error);
    assert.deepEqual([comp.name, comp.size, comp.country, comp.industry], ['Acme Corp', '501-1,000 employees', 'India', 'Software']);
    assert.equal(comp.linkedinState, 'ok', 'the page that fits the name the profile gave was read');
    assert.ok(asked.some(u => /globex/.test(u)), 'the linked page was looked at');
    assert.deepEqual([comp.people[0].designation, comp.people[0].name], ['Chief Technology Officer', 'Ronak Desai']);
    // And when nothing fits that name either, the company stays as the profile stated it and the facts stay blank.
    const bare = profileSite(() => ({ doc: page }), { company: () => globex });
    await withWorker({ respond: bare, settings: plainSettings }, async (w2) => {
      await w2.send({ type: 'start', items: [profileItem(slug)] });
      await waitUntil(() => w2.store.job && !w2.store.job.running);
      const kept = w2.store.job.results[0];
      assert.equal(kept.status, 'done');
      assert.deepEqual([kept.name, kept.size, kept.country, kept.industry, kept.linkedinState], ['Acme Corp', '', '', '', 'mismatch']);
      assert.deepEqual(readCsv(buildCSV(w2.store.job.results))[1].slice(2, 9), ['Chief Technology Officer', '', 'Acme Corp', '', '', '', '']);
    });
  });
});

// ---- v2.9.4: the 18:01 regression — nine names and nothing else ------------
// The card does not always carry the headline itself, and the page's own title
// does; the card and the Experience section are not always <section> and <li>.
// These hold the shapes the field report's pages can take.

T('profile page: the title carries the headline when the card shows none — read whether or not the heading has painted, but only when it names this same person', () => {
  const slug = 'ronakdesai';
  const LIST = 'Global IT Leader | CIO | CDIO | CTO | CISO | Digital Transformation Leader';
  // The card paints the name but no headline line; the Open Graph title holds it.
  const page = (sections) => profilePage(slug, { title: 'Ronak Desai | LinkedIn',
    ogTitle: 'Ronak Desai - ' + LIST + ' | LinkedIn', card: profileCard(slug, 'Ronak Desai', ''), sections });
  const row = onPage(atProfile(slug), page([experience(['Assistant Vice President - IT', 'Example Bank', 'https://www.linkedin.com/company/example-bank/', 'Jan 2021 - Present · 5 yrs'])]), () => extractPageLeads()).rows[0];
  assert.equal(row.headline, LIST, 'the headline the page\'s own title carries');
  assert.equal(row.designation, 'Assistant Vice President - IT', 'Experience is asked before the list is read');
  assert.equal(row.company, 'Example Bank');
  // No Experience on the page either: the first role the list itself states.
  const bare = onPage(atProfile(slug), page([]), () => extractPageLeads()).rows[0];
  assert.deepEqual([bare.headline, bare.designation, bare.company], [LIST, 'Global IT Leader', '']);
  // A title that names somebody else never gives this one a headline.
  const other = onPage(atProfile(slug), profilePage(slug, { title: 'Ronak Desai | LinkedIn',
    ogTitle: 'Someone Else - Chief Marketing Officer at Rival Corp | LinkedIn', card: profileCard(slug, 'Ronak Desai', '') }),
    () => extractPageLeads()).rows[0];
  assert.deepEqual([other.firstName, other.headline, other.designation], ['Ronak', '', '']);
});

T('profile page: a headline set off in bars is read segment by segment, and the segment that names its employer says both', () => {
  const slug = 'yoginder';
  const MIXED = 'Former Chief Information Officer at Old Corp | Advisor at New Co';
  const row = onPage(atProfile(slug), profilePage(slug, painted(slug, 'Yoginder Grewal', MIXED)), () => extractPageLeads()).rows[0];
  assert.deepEqual([row.designation, row.company, row.headline], ['Advisor', 'New Co', MIXED],
    'the former segment is history; the current one names the role and its employer');
  // A bare role listed beside one that carries the employer: the one that says both.
  const both = onPage(atProfile(slug), profilePage(slug, painted(slug, 'Yoginder Grewal', 'Founder | Chief Executive Officer at Example Foods')), () => extractPageLeads()).rows[0];
  assert.deepEqual([both.designation, both.company], ['Chief Executive Officer', 'Example Foods']);
  // A list of nothing but former roles names no current one.
  const gone = onPage(atProfile(slug), profilePage(slug, painted(slug, 'Yoginder Grewal', 'Former CEO at Old Corp | Ex-CTO, Old Corp')), () => extractPageLeads()).rows[0];
  assert.deepEqual([gone.designation, gone.company], ['', '']);
});

T('profile page: a card that is no section at all is still the card — headline, place and company link read from the block that holds them', () => {
  const slug = 'manas-mehra';
  // The card is a plain div tree: no <section> wraps it, and the one section on
  // the page is the Experience below it.
  const top = el('div', { class: 'ph5 pb5' },
    el('div', { class: 'display-flex justify-space-between full-width' },
      el('div', { class: 'pv-text-details__left-panel mt2' },
        el('div', { class: 'text-body-medium break-words t-14' },
          el('h1', { class: 'text-heading-xlarge inline break-words' }, 'Manas Mehra')),
        el('div', { class: 'text-body-medium break-words mt1' }, 'Head of Engineering'),
        el('div', { class: 'text-body-small t-14 t-black--light' },
          el('span', {}, 'Pune, Maharashtra, India'),
          el('span', { 'aria-hidden': 'true' }, ' · '),
          el('span', {}, '500+ connections'),
          el('span', { 'aria-hidden': 'true' }, ' · '),
          el('a', { href: atProfile(slug) }, 'Contact info'))),
      el('div', { class: 'pv-text-details__right-panel mt2' },
        el('a', { class: 'pv-text-details__right-panel-item-container', href: 'https://www.linkedin.com/company/example-systems/?trk=profile' },
          el('span', { class: 'text-body-small t-14--normal t-black--light' }, 'Current company'),
          el('span', { class: 't-14--normal t-black t-bold' }, 'Example Systems')))));
  const past = experience(['Senior Engineer', 'Old Corp', 'https://www.linkedin.com/company/old-corp/', 'Jan 2015 - Dec 2019 · 4 yrs']);
  const row = onPage(atProfile(slug), profilePage(slug, { title: 'Manas Mehra | LinkedIn', card: top, sections: [past] }), () => extractPageLeads()).rows[0];
  assert.deepEqual([row.headline, row.designation], ['Head of Engineering', 'Head of Engineering']);
  assert.equal(row.company, 'Example Systems', 'the panel beside the name, read from the block that is the card');
  assert.equal(row.companyUrl, 'https://www.linkedin.com/company/example-systems/?trk=profile');
  assert.equal(row.location, 'Pune, Maharashtra, India');
});

T('profile page: an Experience section that names itself by a counted heading or by its id, with entries that are not list items, is read all the same', () => {
  const slug = 'siddharth-shanker-v-46bbb92b';
  const ROLE = 'Vice President, Sales';
  const entryBlock = el('div', { class: 'artdeco-list__item' },
    el('div', {}, el('span', { class: 'visually-hidden' }, 'Title'), el('span', {}, ROLE)),
    el('div', {}, el('span', { class: 'visually-hidden' }, 'Company name'), el('span', {}, 'Example Foods')),
    el('div', {}, el('span', { class: 'visually-hidden' }, 'Dates Employed'), el('span', {}, 'Jan 2020 - Present · 6 yrs')));
  // The heading carries a count; the entries are plain blocks, not <li>.
  const counted = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Siddharth Shanker V.', ROLE),
    sections: [el('section', { class: 'artdeco-card' }, el('h2', {}, 'Experience 3'), el('div', { id: 'experience' }, entryBlock))] }),
    () => extractPageLeads()).rows[0];
  assert.deepEqual([counted.designation, counted.company], [ROLE, 'Example Foods']);
  // A section with no heading at all: its own id names it.
  const byId = onPage(atProfile(slug), profilePage(slug, { ...painted(slug, 'Siddharth Shanker V.', ROLE),
    sections: [el('section', { class: 'artdeco-card' }, el('div', { id: 'experience' }, entryBlock))] }),
    () => extractPageLeads()).rows[0];
  assert.deepEqual([byId.designation, byId.company], [ROLE, 'Example Foods']);
});

await TA('worker: the ten escaped addresses come back as ten rows, each holding what its own page evidenced — a row that fails holds nobody back', async () => {
  const items = parseCompanyInput(FIELD_PASTE).items;
  assert.equal(items.length, 10);
  assert.ok(items.every(i => i.type === 'profile'));
  const CO = 'https://www.linkedin.com/company/';
  const LIST_SANJAY = 'CTO I CIO I CDO Head of IT and Digital Transformation (Software, Infrastructure & Security, Data Analytics, Digital Transformation)';
  const LIST_NAVNIT = 'Global IT Leader | CIO| CDIO | CTO | CISO | Digital Transformation Leader';
  // Every person here is fictional; the ten addresses are the owner's own input.
  const doc = (slug) => {
    switch (slug) {
      case 'sanjay-joshi-parle-products':
        return profilePage(slug, { ...painted(slug, 'Sanjay J. Joshi', LIST_SANJAY),
          sections: [experience(['Chief Technology Officer', 'Parle Products', CO + 'parle-products/', '2019 - Present'])] });
      case 'ronakdesai':
        // The card shows the name but no headline: only the page's title carries it.
        return profilePage(slug, { title: 'Ronak Desai | LinkedIn', ogTitle: 'Ronak Desai - ' + LIST_NAVNIT + ' | LinkedIn',
          card: profileCard(slug, 'Ronak Desai', ''),
          sections: [experience(['Assistant Vice President - IT', 'Example Bank', CO + 'example-bank/', 'Jan 2021 - Present · 5 yrs'])] });
      case 'navnitpandita':
        return profilePage(slug, painted(slug, 'Navnit Pandita', LIST_NAVNIT));
      case 'sangalrahul':
        return profilePage(slug, { ...painted(slug, 'Rahul Sangal', 'Head, Digital at Coca Cola'),
          sections: [experience(['Head, Digital', 'The Coca-Cola Company', CO + 'the-coca-cola-company/?trk=profile', '2021 - Present'])] });
      case 'yoginder':
        return profilePage(slug, { ...painted(slug, 'Yoginder Grewal', 'Former Chief Information Officer at Old Corp | Advisor at New Co'),
          sections: [el('section', {}, el('div', { id: 'experience' }, el('h2', {}, 'Experience'), el('ul', {},
            groupedEntry(['New Co', CO + 'new-co/', '2023 - Present · 3 yrs'], ['Advisor', '2023 - Present · 3 yrs']))))] });
      case 'shivinder-pratap-singh-593155a':
        return profilePage(slug, { ...painted(slug, 'Shivinder Pratap Singh', 'President & CEO'),
          sections: [experience(['President & CEO', 'Example Holdings', CO + 'example-holdings/', '2018 - Present'])] });
      case 'manas-mehra':
        // The employer is named but not linked; two pages fit the name.
        return profilePage(slug, { ...painted(slug, 'Manas Mehra', 'Head of Sales at Example Retail'),
          sections: [el('section', { class: 'artdeco-card' }, el('div', { id: 'experience' },
            el('h2', {}, 'Experience'), el('ul', {}, el('li', {},
              el('div', {}, el('span', { class: 'visually-hidden' }, 'Title'), el('span', {}, 'Head of Sales')),
              el('div', {}, el('span', { class: 'visually-hidden' }, 'Company name'), el('span', {}, 'Example Retail')),
              el('div', {}, el('span', { class: 'visually-hidden' }, 'Dates Employed'), el('span', {}, 'Mar 2022 - Present'))))))] });
      case 'swastika-johorey-2251228':
        return profilePage(slug, shell(slug));   // a page that never shows a profile
      case 'siddharth-shanker-v-46bbb92b':
        return profilePage(slug, { ...painted(slug, 'Siddharth Shanker V.', 'Vice President, Sales'),
          sections: [el('section', { class: 'artdeco-card' }, el('div', { id: 'experience' },
            el('h2', {}, 'Experience'), el('ul', {}, el('li', {},
              el('div', {}, el('span', { class: 'visually-hidden' }, 'Title'), el('span', {}, 'Vice President, Sales')),
              el('div', {}, el('span', { class: 'visually-hidden' }, 'Company name'), el('span', {}, 'Example Foods')),
              el('div', {}, el('span', { class: 'visually-hidden' }, 'Dates Employed'), el('span', {}, 'Jan 2020 - Present · 6 yrs'))))))] });
      case 'rahulpuri1':
        return profilePage(slug, painted(slug, 'Rrahul Puuri', 'Chief Information Officer'));
      default:
        return profilePage(slug, shell(slug));
    }
  };
  const companyData = {
    'parle-products': { data: { ...LI_COMPANY, name: 'Parle Products', industry: 'Food & Beverages', size: '10,001+ employees',
      hq: 'Mumbai, Maharashtra, India', website: 'https://www.parleproducts.example/', url: CO + 'parle-products/about/' } },
    'example-bank': { data: { ...LI_COMPANY, name: 'Example Bank', industry: 'Banking', size: '1,001-5,000 employees',
      hq: 'Mumbai, Maharashtra, India', website: 'https://www.examplebank.example/', url: CO + 'example-bank/about/' } },
    'the-coca-cola-company': { data: { ...LI_COMPANY, name: 'The Coca-Cola Company', industry: 'Beverage Manufacturing', size: '10,001+ employees',
      hq: 'Atlanta, Georgia, United States', website: 'https://www.coca-cola.com/', url: CO + 'the-coca-cola-company/about/' } },
    'new-co': { data: { ...LI_COMPANY, name: 'New Co', industry: 'Consulting', size: '51-200 employees',
      hq: 'Mumbai, Maharashtra, India', website: 'https://www.newco.example/', url: CO + 'new-co/about/' } },
    'example-holdings': { data: { ...LI_COMPANY, name: 'Example Holdings', industry: 'Conglomerates', size: '501-1,000 employees',
      hq: 'Mumbai, Maharashtra, India', website: 'https://www.exampleholdings.example/', url: CO + 'example-holdings/about/' } }
  };
  const respond = (url) => {
    if (/bing\.com\/search\?/.test(url)) {
      const q = queryOf(url);
      if (/"Example Foods"/.test(q)) throw new Error('The search tab was closed.');
      if (/"Example Retail"/.test(q)) return bingPage([
        { url: CO + 'example-retail/', title: 'Example Retail | LinkedIn', snippet: 'Example Retail is a retailer.' },
        { url: CO + 'example-retail-india/', title: 'Example Retail India | LinkedIn', snippet: 'Example Retail India is the regional arm of Example Retail.' }]);
      return bingPage(WITHOUT_PROFILES);
    }
    if (/linkedin\.com\/company\//.test(url)) {
      const s = (String(url).match(/company\/([^/?#]+)/) || [])[1];
      return companyData[s] || null;
    }
    if (/linkedin\.com\/in\//.test(url)) {
      const slug = (String(url).match(/linkedin\.com\/in\/([^/?#]+)/) || [])[1];
      return { doc: doc(slug) };
    }
    return null;
  };
  await withWorker({ respond, settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items });
    await waitUntil(() => w.store.job && !w.store.job.running);
    assert.equal(w.store.job.results.length, 10);
    assert.ok(w.store.job.results.every(c => c.status === 'done'), 'every row finishes, whatever its page said');
    const by = Object.fromEntries(w.store.job.results.map(c => [c.url.replace(/^.*\/in\//, '').replace(/\/$/, ''), c]));
    const want = (slug) => by[slug];
    // Read with everything: the role Experience states outranks the list in the headline.
    assert.deepEqual([want('sanjay-joshi-parle-products').people[0].name, want('sanjay-joshi-parle-products').people[0].designation, want('sanjay-joshi-parle-products').name],
      ['Sanjay J. Joshi', 'Chief Technology Officer', 'Parle Products']);
    assert.equal(want('sanjay-joshi-parle-products').country, 'India');
    // The headline only the page's title carries: read, and Experience asked first.
    assert.deepEqual([want('ronakdesai').people[0].headline, want('ronakdesai').people[0].designation, want('ronakdesai').name],
      [LIST_NAVNIT, 'Assistant Vice President - IT', 'Example Bank']);
    // No Experience on the page: the first role the list itself states, and no invented employer.
    assert.deepEqual([want('navnitpandita').people[0].designation, want('navnitpandita').name, want('navnitpandita').country],
      ['Global IT Leader', '', '']);
    // The company's country is its own; where the person is stays apart.
    assert.deepEqual([want('sangalrahul').name, want('sangalrahul').country, want('sangalrahul').people[0].location],
      ['The Coca-Cola Company', 'United States', 'Bengaluru, Karnataka, India']);
    assert.equal(want('sangalrahul').website, 'https://www.coca-cola.com/');
    // A former role in the headline is history; the current one and its employer stand.
    assert.deepEqual([want('yoginder').people[0].designation, want('yoginder').name], ['Advisor', 'New Co']);
    assert.equal(want('shivinder-pratap-singh-593155a').people[0].name, 'Shivinder Pratap Singh');
    // Two pages fit the employer: the company cells stay blank and the note says which.
    assert.deepEqual([want('manas-mehra').name, want('manas-mehra').people[0].designation], ['Example Retail', 'Head of Sales']);
    assert.deepEqual(want('manas-mehra').companyAmbiguous, ['example-retail', 'example-retail-india']);
    assert.deepEqual([want('manas-mehra').size, want('manas-mehra').country, want('manas-mehra').industry], ['', '', '']);
    // A page that never shows a profile: the row keeps the address alone, and the rows after it still finish.
    assert.equal(want('swastika-johorey-2251228').profileState, 'unreadable');
    assert.equal(want('swastika-johorey-2251228').people[0].name, '');
    assert.equal(want('siddharth-shanker-v-46bbb92b').profileState, 'read', 'the row after the unreadable one was read');
    // The lookup failed; the person's own cells are kept and the note names the company.
    assert.deepEqual([want('siddharth-shanker-v-46bbb92b').name, want('siddharth-shanker-v-46bbb92b').people[0].designation],
      ['Example Foods', 'Vice President, Sales']);
    assert.equal(want('siddharth-shanker-v-46bbb92b').linkedinState, 'error');
    // Headline-only evidence: the stated role, no invented employer.
    assert.deepEqual([want('rahulpuri1').people[0].name, want('rahulpuri1').people[0].designation, want('rahulpuri1').name],
      ['Rrahul Puuri', 'Chief Information Officer', '']);
    // The CSV: ten rows, the header, the supplied address in LINKEDIN_URL alone.
    const table = readCsv(buildCSV(w.store.job.results));
    assert.equal(table.length, 11);
    assert.equal(table[0].join(','), CRM_EXPORT_HEADERS.join(','));
    const csvBy = Object.fromEntries(table.slice(1).map(r => [r[9], r]));
    assert.deepEqual(csvBy[atProfile('swastika-johorey-2251228')].slice(0, 9), ['', '', '', '', '', '', '', '', ''], 'no cell holds a guess');
    assert.deepEqual([csvBy[atProfile('sangalrahul')][6], csvBy[atProfile('sangalrahul')][8]], ['United States', 'coca-cola.com']);
    // The optional placeholder, on the same rows, only where the user asked for it.
    const filled = readCsv(buildCSV(w.store.job.results, { fillMissing: true })).find(r => r[9] === atProfile('swastika-johorey-2251228'));
    assert.deepEqual(filled.slice(0, 9), Array(9).fill('Not Found'));
    const notes = companyNotices(w.store.job.results).join(' | ');
    assert.match(notes, /names no current company LeadScout could confirm/);
    assert.match(notes, /fits several LinkedIn pages \(example-retail, example-retail-india\)/);
    assert.match(notes, /The company page for “Example Foods”, the company named on https:\/\/www\.linkedin\.com\/in\/siddharth-shanker-v-46bbb92b\/, could not be opened/);
    assert.match(notes, /showed no profile details/);
    // A search ran only where the profile gave no company page to read. The one
    // whose tab would not answer is not counted here: its row says the failure.
    const bings = w.opened.filter(u => /bing\.com/.test(u)).map(queryOf);
    assert.equal(bings.length, 1, JSON.stringify(bings));
    assert.match(bings[0], /"Example Retail" site:linkedin\.com\/company/);
    assert.match(String(want('siddharth-shanker-v-46bbb92b').companyError), /search tab was closed/i);
  });
});

await TA('worker: a company lookup that fails keeps the profile it was read from, and says why its cells are blank', async () => {
  const slug = 'swastika-johorey-2251228';
  const page = profilePage(slug, painted(slug, 'Swastika Johorey', 'Chief Human Resources Officer at Example Retail'));
  const site = profileSite(() => ({ doc: page }));
  await withWorker({ respond: (url) => { if (/bing\.com/.test(url)) throw new Error('The search tab was closed.'); return site(url); },
    settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', 'a failed lookup is not a failed profile');
    assert.equal(comp.profileState, 'read');
    assert.equal(comp.linkedinState, 'error');
    assert.equal(comp.error, '');
    assert.deepEqual([comp.people[0].name, comp.people[0].designation, comp.name], ['Swastika Johorey', 'Chief Human Resources Officer', 'Example Retail']);
    assert.deepEqual(readCsv(buildCSV(w.store.job.results))[1].slice(2, 9),
      ['Chief Human Resources Officer', '', 'Example Retail', '', '', '', '']);
    const notes = companyNotices(w.store.job.results);
    assert.equal(notes.length, 1, 'the note is about the company, not the profile: ' + notes.join(' | '));
    assert.match(notes[0], /^The company page for “Example Retail”, the company named on https:\/\/www\.linkedin\.com\/in\/swastika-johorey-2251228\/, could not be opened \(Bing result extraction failed after 3 attempts: The search tab was closed\.\), so its facts were left blank\. The person's own cells are kept\. Refresh all tries it again\.$/);
  });
});

await TA('worker: a profile whose employer opens as a different LinkedIn page keeps the name and role, and its note says which company', async () => {
  const slug = 'siddharth-shanker-v-46bbb92b';
  const page = profilePage(slug, { ...painted(slug, 'Siddharth Shanker V.', 'Head of Partnerships at Example Foods'),
    sections: [experience(['Head of Partnerships', 'Example Foods', 'https://www.linkedin.com/company/example-foods/', '2020 - Present'])] });
  // The linked page opens as another company, and the one search that follows finds no single page.
  const elsewhere = { data: { ...LI_COMPANY, name: 'Unrelated Foods', url: 'https://www.linkedin.com/company/unrelated-foods/about/' } };
  const site = profileSite(() => ({ doc: page }), { company: () => elsewhere });
  await withWorker({ respond: site, settings: plainSettings }, async (w) => {
    await w.send({ type: 'start', items: [profileItem(slug)] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.status, 'done', comp.error);
    assert.equal(comp.linkedinState, 'mismatch');
    assert.deepEqual([comp.people[0].name, comp.people[0].designation, comp.name], ['Siddharth Shanker V.', 'Head of Partnerships', 'Example Foods']);
    assert.deepEqual(readCsv(buildCSV(w.store.job.results))[1].slice(2, 9),
      ['Head of Partnerships', '', 'Example Foods', '', '', '', '']);
    const notes = companyNotices(w.store.job.results);
    assert.equal(notes.length, 1, notes.join(' | '));
    assert.match(notes[0], /^LinkedIn opened a different page for “Example Foods”, the company named on https:\/\/www\.linkedin\.com\/in\/siddharth-shanker-v-46bbb92b\/, so its facts were not used\. The person's own cells are kept\. Put the company's own page on the line — https:\/\/www\.linkedin\.com\/in\/siddharth-shanker-v-46bbb92b\/ - https:\/\/www\.linkedin\.com\/company\/… — then Refresh all\.$/);
  });
});

await TA('worker: a stop during a profile read gives the read up at once, and the row says it was stopped', async () => {
  const slug = 'rahulpuri1';
  let probes = 0;
  let stop = () => {};
  await withWorker({ respond: profileSite(() => { if (++probes === 3) stop(); return { doc: profilePage(slug, shell(slug)) }; }),
    settings: plainSettings }, async (w) => {
    stop = () => w.send({ type: 'stop' });
    await w.send({ type: 'start', items: [profileItem(slug), profileItem('ronakdesai')] });
    await waitUntil(() => w.store.job && !w.store.job.running);
    const comp = w.store.job.results[0];
    assert.equal(comp.profileState, 'stopped');
    assert.ok(probes <= 5, 'the read did not wait out its rounds: ' + probes);
    assert.equal(w.store.job.results.length, 1, 'the next profile was not opened after the stop');
    const table = readCsv(buildCSV(w.store.job.results));
    assert.equal(table.length, 2, 'the row is still there');
    assert.equal(table[1][9], atProfile(slug));
    assert.deepEqual(table[1].slice(0, 9), ['', '', '', '', '', '', '', '', '']);
    assert.match(companyNotices(w.store.job.results)[0], /^Research was stopped before this profile was read \(.*\) — the row keeps the address you supplied; its other cells are not verified\. Refresh all reads it again\.$/);
  });
});

await TA('worker: an address the profile publishes is written as published; an estimate only when asked for; a Hunter.io address always', async () => {
  const slug = 'rahulpuri1';
  const company = { data: { ...LI_COMPANY, name: 'Example Foods', industry: 'Restaurants', size: '1,001-5,000 employees',
    hq: 'New Delhi, Delhi, India', website: 'https://www.examplefoods.example/', url: 'https://www.linkedin.com/company/example-foods/about/' } };
  const page = (withMail) => profilePage(slug, { ...painted(slug, 'Rahul Puri', 'Chief Information Officer'),
    sections: [
      ...(withMail ? [el('section', { class: 'artdeco-card' }, el('h2', {}, 'About'), el('div', {}, 'Write to rahul.puri@examplefoods.example for anything urgent.'))] : []),
      experience(['Chief Information Officer', 'Example Foods', 'https://www.linkedin.com/company/example-foods/', '2020 - Present'])
    ] });
  const run = async (doc, settings, fakeFetch) => {
    let comp = null;
    await withWorker({ respond: profileSite(() => ({ doc }), { company: () => company }), settings: { ...plainSettings, ...settings }, fetch: fakeFetch },
      async (w) => {
        await w.send({ type: 'start', items: [profileItem(slug)] });
        await waitUntil(() => w.store.job && !w.store.job.running);
        comp = w.store.job.results[0];
      });
    return comp;
  };
  const hunterKey = { keys: { ...DEFAULT_SETTINGS.keys, hunter: 'hunter-test-key' } };
  // Hunter's own answer, as its domain search gives it: what it knows of each address is in the record.
  const hunterAnswer = async (known = {}) => ({ ok: true, json: async () => ({ data: {
    emails: [{ value: 'rahul.puri@examplefoods.example', first_name: 'Rahul', last_name: 'Puri', ...known }], pattern: '{first}.{last}' } }) });
  // Published: on the profile, and nothing else needed.
  const published = await run(page(true), {}, undefined);
  assert.deepEqual([published.people[0].email, published.people[0].emailStatus], ['rahul.puri@examplefoods.example', 'Published on the LinkedIn profile']);
  // Missing, by default: the domain is known, and no estimate is made.
  const quiet = await run(page(false), {}, undefined);
  assert.deepEqual([quiet.people[0].email, quiet.people[0].emailStatus], ['', '']);
  assert.equal(readCsv(buildCSV([quiet]))[1][3], '');
  assert.equal(readCsv(buildCSV([quiet], { fillMissing: true }))[1][3], 'Not Found');
  assert.equal(unverifiedEmailNote([quiet]), '');
  // Estimated: only with the option on, called unverified, and warned about before export.
  const guessed = await run(page(false), { estimateEmails: true }, undefined);
  assert.deepEqual([guessed.people[0].email, guessed.people[0].emailStatus], ['rahul.puri@examplefoods.example', 'estimated — unverified']);
  assert.equal(unverifiedEmailNote([guessed]), '1 of the 1 email address in this file is an unverified estimate, made from the name and the company\'s domain. ' +
    'Nobody has confirmed it. Export it anyway?');
  assert.equal(isEstimatedEmail(guessed.people[0].emailStatus), true);
  assert.equal(unverifiedEmailNote([published, quiet]), '', 'a published address is not an estimate');
  // Listed by Hunter.io under this name: written even with estimates off, and never over a published one.
  const seen = await run(page(false), hunterKey, hunterAnswer);
  assert.deepEqual([seen.people[0].email, seen.people[0].emailStatus], ['rahul.puri@examplefoods.example',
    'Hunter.io lists this address under this name; its deliverability is unconfirmed']);
  assert.equal(isEstimatedEmail(seen.people[0].emailStatus), false);
  assert.equal(unverifiedEmailNote([seen]), '', 'a listed address is not an estimate');
  // What Hunter itself said of the address is what the status says: its own check, or its own guess.
  const checked = await run(page(false), hunterKey, () => hunterAnswer({ type: 'personal', provenance: 'found', verification: { date: '2026-01-02', status: 'valid' } }));
  assert.equal(checked.people[0].emailStatus, 'Hunter.io lists this address under this name, and verified it as deliverable');
  const huntersGuess = await run(page(false), hunterKey, () => hunterAnswer({ provenance: 'inferred', verification: { status: 'valid' } }));
  assert.deepEqual([huntersGuess.people[0].email, huntersGuess.people[0].emailStatus], ['', ''],
    'an address Hunter inferred from the pattern is an estimate, and estimates are off');
  const huntersGuessOn = await run(page(false), { estimateEmails: true, ...hunterKey }, () => hunterAnswer({ provenance: 'inferred' }));
  assert.equal(isEstimatedEmail(huntersGuessOn.people[0].emailStatus), true);
  const officeWide = await run(page(false), hunterKey, () => hunterAnswer({ type: 'generic' }));
  assert.equal(officeWide.people[0].email, '', 'an office-wide address is nobody\'s own');
  const someoneElse = await run(page(false), hunterKey, () => hunterAnswer({ first_name: 'Rahul', last_name: 'Puriwal' }));
  assert.equal(someoneElse.people[0].email, '', 'a record under another name is not this person\'s address');
  const both = await run(page(true), hunterKey, hunterAnswer);
  assert.equal(both.people[0].emailStatus, 'Published on the LinkedIn profile');
  // A Hunter.io pattern is an estimate too, and says so.
  const patternOnly = await run(page(false), { estimateEmails: true, ...hunterKey }, async () => ({ ok: true, json: async () => ({ data: { emails: [], pattern: '{f}{last}' } }) }));
  assert.deepEqual([patternOnly.people[0].email, patternOnly.people[0].emailStatus], ['rpuri@examplefoods.example', 'pattern from Hunter.io — unverified for this person']);
  assert.equal(isEstimatedEmail(patternOnly.people[0].emailStatus), true);
  // An optional lookup that cannot be reached costs its own field and nothing else.
  const broken = await run(page(false), hunterKey, async () => { throw new Error('offline'); });
  assert.equal(broken.status, 'done');
  assert.deepEqual([broken.people[0].email, broken.people[0].name], ['', 'Rahul Puri']);
});

T('the export warning counts the estimates among the addresses in the file, and nobody else', () => {
  const person = (email, emailStatus) => ({ name: 'A B', designation: 'CTO', email, emailStatus, currentEmployer: 'current' });
  const comps = [{ name: 'X', people: [person('a@x.example', 'Hunter.io lists this address under this name; its deliverability is unconfirmed'), person('b@x.example', 'estimated — unverified'), person('', '')] },
    { name: 'Y', people: [person('c@y.example', 'pattern from Hunter.io — unverified for this person')] }];
  assert.equal(unverifiedEmailNote(comps), '2 of the 3 email addresses in this file are an unverified estimate, made from the name and the company\'s domain. ' +
    'Nobody has confirmed them. Export them anyway?');
  assert.equal(unverifiedEmailNote([{ name: 'Z', people: [person('', '')] }]), '');
  assert.equal(unverifiedEmailNote([]), '');
});

// ---- the table and the file: one row model -------------------------------------

T('table and file: the ten cells on screen are the CSV\'s own, and a supplied profile address is never COMPANY_NAME', () => {
  const url = atProfile('jane-doe');
  const person = { name: 'Jane Doe', designation: 'Chief Technology Officer', url };
  // The profile named no employer LeadScout could confirm: blank, never the address.
  const unnamed = { type: 'profile', input: url, url, name: '', people: [person] };
  assert.equal(crmRowCells(person, unnamed)[4], '');
  // A company record may still fall back to its typed line.
  const typed = { type: 'name', input: 'Acme Corp', name: '', people: [{ name: 'Ann Lee', designation: 'CTO', url: '' }] };
  assert.equal(crmRowCells(typed.people[0], typed)[4], 'Acme Corp');
  // For every record, the cells the grid fills from are the row the CSV writes.
  const confirmed = { ...unnamed, name: 'Acme Corp', size: '51-200 employees', country: 'India', industry: 'Software', website: 'https://www.acme.example/' };
  const mixed = [unnamed, typed, confirmed];
  const sorted = [...mixed].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  assert.deepEqual(sorted.flatMap(c => exportablePeople(c).map(p => crmRowCells(p, c))), readCsv(buildCSV(mixed)).slice(1));
  // A pasted line, whatever its form, never reaches the cell.
  const tableRow = { ...unnamed, input: 'Jane Doe | https://www.linkedin.com/in/jane-doe/' };
  assert.equal(crmRowCells(person, tableRow)[4], '');
});

T('notices: a read profile that named no company says so — its pasted address is never taken for a name', () => {
  const url = atProfile('navnit-pandita');
  const read = { type: 'profile', input: url, url, name: '', status: 'done', profileState: 'read',
    people: [{ name: 'Navnit Pandita', designation: 'Consultant', url }] };
  assert.deepEqual(companyNotices([read]),
    ['The profile at ' + url + ' names no current company LeadScout could confirm, so the company cells are left blank.']);
  const unreadable = { ...read, profileState: 'unreadable', people: [{ name: '', designation: '', url }] };
  assert.match(companyNotices([unreadable])[0], /^The profile page opened but showed no profile details \(/);
});

T('wording: a run of supplied profiles is never called companies', () => {
  const company = { type: 'name' };
  const profile = { type: 'profile' };
  assert.equal(batchLabel([company, company]), 'companies');
  assert.equal(batchLabel([profile, profile, profile]), 'profiles');
  assert.equal(batchLabel([company, profile]), 'items');
  assert.equal(batchLabel([]), 'companies');
});

// ---- designation filter: what a job title names --------------------------------
// One rule feeds the popup, the results page and the workspace. Each test pins
// a reading a person would give the title, so a change to the rule that reads
// a deputy as the role itself, or an aide as the executive, fails here.
const roles = (d) => designationRoles(d).join(' ');
const eachReads = (list, expected) => { for (const d of list) assert.equal(roles(d), expected, d); };

T('designations: a title names every role it holds', () => {
  eachReads(['Founder & CEO', 'Co-Founder and CEO'], 'c-level ceo founder');
  eachReads(['SVP, CTO'], 'c-level cto vp');
  eachReads(['Whole Time Director & CFO'], 'c-level cfo director');
  eachReads(['Head of Sales'], 'head');
  eachReads(['Company Secretary', '', 'Principal Engineer'], 'other');
  eachReads([null, undefined], 'other');
});

T('designations: the short forms read as their titles', () => {
  eachReads(['CTO', 'Chief Technology Officer', 'Chief Technical Officer', 'Chief Technologist', 'Group CTO',
    'Chief Technology and Digital Officer', 'Chief Technology & Innovation Officer'], 'c-level cto');
  eachReads(['VP', 'SVP', 'EVP', 'Vice-President', 'Vice President, Sales', 'VP of Engineering'], 'vp');
  for (const d of ['MD', 'MD & CEO', 'MD, Consumer Business', 'JMD', 'CMD', 'Managing Director & CEO']) {
    assert.ok(designationRoles(d).includes('md'), d);
  }
  eachReads(['CISO', 'Chief Information Security Officer', 'Chief Security Officer'], 'c-level ciso');
  eachReads(['Chief Information & Security Officer'], 'c-level cio ciso');
  eachReads(['CIO', 'Chief Information Officer', 'Chief Investment Officer'], 'c-level cio');
  eachReads(['CAIO', 'CDO', 'Chief Data Officer', 'Chief Digital Officer'], 'c-level cdo');
  eachReads(['CHRO', 'Chief Human Resources Officer', 'Chief People Officer'], 'c-level chro');
  eachReads(['CMO'], 'c-level cmo');
  eachReads(['COO', 'Chief Operations Officer'], 'c-level coo');
  eachReads(['CFO'], 'c-level cfo');
});

T('designations: a second-in-command is not at the top of the role', () => {
  eachReads(['Deputy CTO', 'Deputy CFO', 'Deputy CRO', 'Deputy Chief Technology Officer', 'Assistant Chief Financial Officer',
    'Assistant Vice President', 'Associate Vice President', 'AVP', 'Associate Director', 'Assistant Director', 'Deputy Director',
    'Deputy General Manager', 'Assistant General Manager', 'DGM'], 'other');
  // An acting, interim or shared head is at the top of it.
  eachReads(['Interim CEO', 'Acting CEO', 'Co-CEO'], 'c-level ceo');
  eachReads(['Acting CTO'], 'c-level cto');
  // A role someone has left is not one they hold.
  eachReads(['Former CEO', 'Ex-CTO', 'Former Managing Director', 'Previous CTO, now advisor'], 'other');
});

T('designations: a title that supports an executive does not hold their job', () => {
  eachReads(['Executive Assistant to the CEO', 'Executive Assistant', 'Chief of Staff', 'Chief of Staff to the CEO',
    "CEO's Office", "Chief of Staff, Founder's Office"], 'other');
  // …but the job it does name is kept.
  eachReads(['Strategy Lead, Office of the CEO', "Office Manager, CEO's Office"], 'manager');
});

T('designations: a chief of a craft or a function is not a chief officer', () => {
  eachReads(['Chief Engineer', 'Chief Architect', 'Chief Data Scientist', 'Chief Counsel', 'Chief Audit Executive',
    'Editor-in-Chief', 'Founding Engineer'], 'other');
  eachReads(['Chief General Manager', 'CGM'], 'gm');
  eachReads(['Chief Manager'], 'manager');
  // The other chiefs are C-level, under the entry that does not guess which.
  // "CPO" is among them: it is as often procurement or people as product.
  eachReads(['Chief Medical Officer', 'Chief Legal Officer', 'Chief Strategy Officer', 'Chief Compliance Officer',
    'Chief Growth Officer', 'Chief Customer Officer', 'CPO', 'CCO', 'CRO', 'CSO', 'CLO'], 'c-level other-c');
  eachReads(['Chief Product Officer'], 'c-level cpo');
});

T('designations: an owner of a product is not an owner of the company', () => {
  eachReads(['Product Owner', 'Business Owner, Cards', 'Project Owner'], 'other');
  eachReads(['Owner', 'Co-Owner', 'Proprietor', 'Managing Partner', 'General Partner', 'Partner'], 'owner');
  eachReads(['Partner Development Manager', 'Product Manager', 'Portfolio Manager', 'Team Lead'], 'manager');
  eachReads(['Owner & CEO'], 'c-level ceo owner');
  eachReads(['General Manager', 'GM', 'GM – Sales', 'General Manager Finance'], 'gm');
});

T('designations: seats on the board are kept apart from the managers', () => {
  eachReads(['Independent Director', 'Non-Executive Director', 'Nominee Director', 'Board Member', 'Lead Independent Director',
    'Non-Executive Director & Chair, Audit Committee'], 'board');
  eachReads(['Director', 'Executive Director', 'Director of Product', 'Whole-time Director'], 'director');
  eachReads(['Chairman', 'Chairperson', 'Chair of the Board', 'Chair', 'Co-Chair', 'Non-Executive Chairman'], 'president');
  eachReads(['President & CEO', 'Chairman & CEO'], 'c-level ceo president');
  // A vice chairman is not the chairman, and a committee chair not the board's.
  eachReads(['Vice Chairman', 'Vice Chair', 'Chair, Audit Committee'], 'other');
  eachReads(['Vice Chairman & Managing Director'], 'md');
});

T('designations: case, spacing and punctuation change nothing', () => {
  eachReads(['cTo', '  chief   technology   officer  '], 'c-level cto');
  eachReads(['Cofounder', 'Co Founder'], 'founder');
  assert.equal(roleLabel('cto'), 'CTO');
  assert.equal(roleLabel('c-level'), 'Any C-level');
  assert.equal(roleLabel('other'), 'Other titles');
  assert.equal(roleLabel('no-such-role'), '');
});

T('designations: the list offers only the roles present, with how many name each', () => {
  const people = [
    { designation: 'Chief Technology Officer' }, { designation: 'Founder & CEO' },
    { designation: 'VP of Engineering' }, { designation: 'Company Secretary' }, { designation: '' }
  ];
  assert.deepEqual(roleOptions(people), {
    total: 5,
    groups: [
      { id: 'c', label: 'C-level', roles: [
        { id: 'c-level', label: 'Any C-level', count: 2 }, { id: 'ceo', label: 'CEO', count: 1 }, { id: 'cto', label: 'CTO', count: 1 }] },
      { id: 'f', label: 'Founders & owners', roles: [{ id: 'founder', label: 'Founder / Co-founder', count: 1 }] },
      { id: 'l', label: 'Leadership', roles: [{ id: 'vp', label: 'Vice President', count: 1 }] },
      { id: 'o', label: 'Other', roles: [{ id: 'other', label: 'Other titles', count: 2 }] }
    ]
  });
  // A title that names several roles counts in each, so "Any C-level" (2) is
  // one founder and one CTO — not a third person.
  assert.deepEqual(roleOptions([]), { total: 0, groups: [] });
  assert.deepEqual(roleOptions(null), { total: 0, groups: [] });
  const ids = roleOptions(people).groups.flatMap(g => g.roles.map(r => r.id));
  assert.equal(new Set(ids).size, ids.length);
});

T('designations: a search that is a role finds the role however it is spelled', () => {
  assert.equal(roleForSearch('CTO'), 'cto');
  assert.equal(roleForSearch('  chief   technology  officer '), 'cto');
  assert.equal(roleForSearch('Vice President'), 'vp');
  assert.equal(roleForSearch('c-suite'), 'c-level');
  assert.equal(roleForSearch('Sales'), '');
  assert.equal(roleForSearch(''), '');
  const acme = { name: 'Acme Corp', industry: 'Software' };
  const cto = { kind: 'person', comp: acme, p: { name: 'Jane Doe', designation: 'Chief Technology Officer', cat: 'Engineering' } };
  const vp = { kind: 'person', comp: acme, p: { name: 'José García', designation: 'VP of Engineering', cat: 'Engineering' } };
  assert.equal(rowMatches(cto, 'all', 'cto', ''), true);
  assert.equal(rowMatches(vp, 'all', 'cto', ''), false);
  // A search that is not a role keeps matching letters — name, designation,
  // company, industry — and nothing else.
  assert.equal(rowMatches(cto, 'all', 'technology', ''), true);
  assert.equal(rowMatches(vp, 'all', 'engineering', ''), true);
  assert.equal(rowMatches(vp, 'all', 'acme', ''), true);
  assert.equal(rowMatches(cto, 'all', 'marketing', ''), false);
  assert.equal(rowMatches(cto, 'all', 'lupin', ''), false);
});

T('designations: the chip, the designation and the search all have to hold', () => {
  const acme = { name: 'Acme Corp', industry: 'Software' };
  const cto = { kind: 'person', comp: acme, p: { name: 'Jane Doe', designation: 'CTO', cat: 'Engineering' } };
  const founder = { kind: 'person', comp: acme, p: { name: 'A B', designation: 'Founder & CEO', cat: 'C-Suite', urlVerified: true } };
  const review = { kind: 'review', comp: acme, p: null };
  assert.equal(rowMatches(cto, 'Engineering', '', 'cto'), true);
  assert.equal(rowMatches(cto, 'Product', '', 'cto'), false);
  assert.equal(rowMatches(cto, 'Engineering', '', 'founder'), false);
  assert.equal(rowMatches(founder, 'all', '', 'founder'), true);
  assert.equal(rowMatches(founder, 'all', '', 'cto'), false);
  assert.equal(rowMatches(founder, 'all', '', 'c-level'), true);
  assert.equal(rowMatches(founder, 'C-Suite', 'acme', 'ceo'), true);
  assert.equal(rowMatches(founder, 'C-Suite', 'lupin', 'ceo'), false);
  // A designation lists people: a company with nobody to export stays out of it.
  assert.equal(rowMatches(review, 'all', '', ''), true);
  assert.equal(rowMatches(review, 'all', '', 'cto'), false);
  assert.equal(rowMatches(review, 'review', '', ''), true);
  // The "Unverified" chip and a designation combine.
  assert.equal(rowMatches(cto, 'unverified', '', 'cto'), true);
  assert.equal(rowMatches(founder, 'unverified', '', 'ceo'), false);
  assert.equal(hasRole(cto.p, ''), true);
  assert.equal(hasRole(null, 'cto'), false);
});

T('designations: what the table says when the filters leave nobody', () => {
  assert.equal(filterName('review'), 'Needs review');
  assert.equal(filterName('unverified'), 'Unverified');
  assert.equal(filterName('Product'), 'Product');
  assert.equal(noMatchNote('all', '', ''), 'Nobody to show yet.');
  assert.equal(noMatchNote('all', 'zoho', ''), 'Nobody matches the search "zoho". To see more, clear the search box.');
  assert.equal(noMatchNote('Product', '', ''), 'Nobody matches "Product". To see more, choose "All".');
  assert.equal(noMatchNote('unverified', '', ''), 'Nobody matches "Unverified". To see more, choose "All".');
  assert.equal(noMatchNote('all', '', 'cto'), 'Nobody matches the designation "CTO". To see more, choose "All designations".');
  assert.equal(noMatchNote('all', '', 'c-level'), 'Nobody matches the designation "Any C-level". To see more, choose "All designations".');
  assert.equal(noMatchNote('Product', 'zoho', 'cto'),
    'Nobody matches "Product", the search "zoho" and the designation "CTO". To see more, choose "All", clear the search box or choose "All designations".');
  // A company that needs a review is never a row, so that view says how many
  // there are instead of "nobody matches" — under the chip, or with nothing
  // else on.
  assert.equal(noMatchNote('review', '', '', 1),
    '1 company needs a review before anyone can be exported — Troubleshoot lists each one with its reason.');
  assert.equal(noMatchNote('all', '', '', 3),
    '3 companies need a review before anyone can be exported — Troubleshoot lists each one with its reason.');
  // A search on the full view narrows first: then it is the search that matched nobody.
  assert.equal(noMatchNote('all', 'zoho', '', 3), 'Nobody matches the search "zoho". To see more, clear the search box.');
  assert.equal(noMatchNote('review', 'zoho', '', 0),
    'Nobody matches "Needs review" and the search "zoho". To see more, choose "All" or clear the search box.');
});

T('role list: the select offers what is present, keeps the chosen role and lets a vanished one go', () => {
  // The little DOM the builder needs, so the test runs in plain Node.
  const el = (tag) => {
    const e = {
      tag, children: [], value: '', label: '', text: '', classes: new Set(),
      classList: { toggle(c, on) { if (on) e.classes.add(c); else e.classes.delete(c); } },
      appendChild(c) { e.children.push(c); return c; },
      set textContent(v) { if (v === '') e.children = []; else e.text = v; },
      get textContent() { return e.children.length ? e.children.map(c => c.textContent).join('') : e.text; }
    };
    return e;
  };
  const oldDocument = globalThis.document;
  const hadDocument = 'document' in globalThis;
  globalThis.document = { createElement: el, createDocumentFragment: () => el('#fragment') };
  try {
    const people = [{ designation: 'CTO' }, { designation: 'Founder & CEO' }, null];
    const select = el('select');
    select.appendChild(el('option')); // the one option the page ships with
    const shown = () => select.children[0].children.map(g =>
      g.tag === 'optgroup' ? g.label + ': ' + g.children.map(o => o.textContent).join(' | ') : g.textContent);

    assert.equal(fillRoleSelect(select, people, ''), '');
    assert.deepEqual(shown(), [
      'All designations (2)',
      'C-level: Any C-level (2) | CEO (1) | CTO (1)',
      'Founders & owners: Founder / Co-founder (1)'
    ]);
    assert.equal(select.value, '');
    assert.equal(select.classes.has('on'), false);
    // A chosen role stays chosen while someone on screen still names it…
    assert.equal(fillRoleSelect(select, people, 'cto'), 'cto');
    assert.equal(select.value, 'cto');
    assert.equal(select.classes.has('on'), true);
    // …and is let go when the last person who named it is gone.
    assert.equal(fillRoleSelect(select, [{ designation: 'Founder & CEO' }], 'cto'), '');
    assert.equal(select.value, '');
    assert.equal(select.classes.has('on'), false);
    // Nobody on screen: nothing to offer, and the list says just that.
    fillRoleSelect(select, [], '');
    assert.deepEqual(shown(), ['All designations']);
    // A missing select is not an error; the page has nothing to fill.
    assert.equal(fillRoleSelect(null, people, 'ceo'), 'ceo');
  } finally {
    if (hadDocument) globalThis.document = oldDocument; else delete globalThis.document;
  }
});

// ---- v1.4.1 ESM link check (reproduces Chrome "status code: 15") ----
// Plain node --check is parse-only and cannot see import-binding conflicts
// (e.g. a local function shadowing an imported name). Importing the entry
// files with the real module loader does. Anything other than hitting a
// browser-only global (chrome/document/…) is fatal.
const BENIGN_RE = /\b(chrome|document|window|localStorage|navigator|location|URL|fetch|AbortController|crypto)\s+is not defined\b/i;
const ENTRIES = ['../background.js', '../popup.js', '../results.js', '../sidepanel.js'];

await (async function linkCheck() {
  const name = 'ESM link check: background/popup/results import chains';
  try {
    for (const entry of ENTRIES) {
      const url = new URL(entry, import.meta.url).href;
      try {
        await import(url);
      } catch (e) {
        const msg = String((e && e.message) || e);
        if (!BENIGN_RE.test(msg)) {
          throw new Error(entry + ' → ' + msg.split('\n')[0]);
        }
      }
    }
    passed++;
    console.log('  ok  ' + name);
  } catch (e) {
    failed++;
    console.log('FAIL  ' + name + '  → ' + e.message);
  }
})();

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
