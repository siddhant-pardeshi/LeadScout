// LeadScout — real-browser end-to-end check.
//
// Drives the unpacked extension inside a real Chrome (started by tools/e2e.ps1):
// seeds a known research job, opens every extension page, presses the real
// export buttons, and verifies the bytes that come out. Nothing is mocked —
// the real manifest, service worker and pages run in the real browser.
//
//   powershell -ExecutionPolicy Bypass -File tools\e2e.ps1

import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------ expectations ----

const CONTRACT = [
  'PROSPECT_FIRST_NAME', 'PROSPECT_LAST_NAME', 'DESIGNATION', 'EMAIL_ID', 'COMPANY_NAME',
  'COMPANY_SIZE', 'COUNTRY', 'INDUSTRY_TYPE', 'WEBSITE_NAME', 'LINKEDIN_URL'
];

/** A profile address the per-person lookup found for one of the seeded people. */
const FOUND_BY_LOOKUP = 'https://www.linkedin.com/in/jose-garcia-2b7c9d1/';
/** The status of a seeded address Hunter.io lists under the person's name. */
const LISTED_BY_HUNTER = 'Hunter.io lists this address under this name, and verified it as deliverable';

const acme = {
  id: 'c1', input: 'https://www.linkedin.com/company/acme/', type: 'url', slug: 'acme',
  url: 'https://www.linkedin.com/company/acme/', name: 'Acme Corp',
  industry: 'Software Development', size: '201-500 employees', hq: 'Pune, Maharashtra, India',
  website: 'https://www.acme.example/about', country: 'India', factSource: 'linkedin',
  status: 'done', outcome: '', error: '',
  people: [
    { name: 'Jane Doe', designation: 'Chief Technology Officer', url: 'https://www.linkedin.com/in/jane-doe/?trk=public',
      urlVerified: true, currentEmployer: 'current', sourceType: 'linkedin', cat: 'C-Suite',
      pri: 1, score: 110, priority: 'P1', email: 'jane.doe@acme.io', emailStatus: LISTED_BY_HUNTER },
    // Found by the per-person profile lookup: a real address that was not a
    // search-result hit, so it is labelled "found by a profile search".
    { name: 'José García', designation: 'VP of Engineering, Acme', url: FOUND_BY_LOOKUP,
      urlVerified: false, linkedinSource: 'search', resolveState: 'auto',
      currentEmployer: 'official', sourceType: 'official', cat: 'Engineering',
      evidenceUrl: 'https://www.acme.example/leadership', pri: 2, score: 90, priority: 'P2' },
    // A past role is listed in the UI but must never reach the CSV.
    { name: 'Old Hand', designation: 'Former CEO', url: 'https://www.linkedin.com/in/old-hand/',
      urlVerified: true, currentEmployer: 'review-past', cat: 'C-Suite', pri: 1, score: 80, priority: 'P1' },
    // A company page is not a person, so its LINKEDIN_URL must stay blank.
    // The lookup ran for this person and found nothing, which is a final answer.
    { name: 'Bad Link', designation: 'Head of Product', url: 'https://www.linkedin.com/company/acme/',
      urlVerified: false, resolveState: 'no_match', currentEmployer: 'current', cat: 'Product', pri: 2, score: 60, priority: 'P2' }
  ],
  discovery: { resolve: { attempts: 2, resolved: 1, state: 'ok' } }
};

const lupin = {
  id: 'c2', input: 'Lupin limited', type: 'name', slug: 'lupin-limited',
  url: 'https://www.linkedin.com/company/lupin-limited/', name: 'Lupin limited',
  industry: 'Pharmaceuticals', size: '26,000+ employees', hq: 'Mumbai, Maharashtra, India',
  website: 'https://www.lupin.com', country: '', factSource: 'linkedin',
  status: 'done', outcome: '', error: '',
  people: [
    // The lookup searched for this person and Bing returned nothing: a final answer.
    { name: 'Nilesh D Gupta', designation: 'Managing Director', url: '', resolveState: 'no_match',
      urlVerified: false, currentEmployer: 'official', sourceType: 'official', cat: 'C-Suite',
      evidenceUrl: 'https://www.lupin.com/leadership', pri: 1, score: 100, priority: 'P1' }
  ],
  discovery: { resolve: { attempts: 1, resolved: 0, state: 'no_match' } }
};

// A company with no accepted person explains itself in the UI and writes no row.
const empty = {
  id: 'c3', input: 'Empty Co', type: 'name', slug: '', url: '', name: 'Empty Co',
  industry: '', size: '', hq: '', website: '', country: '', factSource: 'none',
  status: 'done', outcome: 'no_profile_results',
  reviewReason: 'No matching LinkedIn profiles were returned by Bing', people: []
};

const SEED_JOB = {
  running: false, paused: false, cursor: 3, doneCount: 3, perCompanyMs: 1400,
  startedAt: 1, finishedAt: 2, updatedAt: 3, attention: null,
  queue: [
    { id: 'c1', type: 'url', slug: 'acme', name: null, input: acme.input, status: 'done', error: '' },
    { id: 'c2', type: 'name', slug: 'lupin-limited', name: 'Lupin limited', input: lupin.input, status: 'done', error: '' },
    { id: 'c3', type: 'name', slug: '', name: 'Empty Co', input: empty.input, status: 'done', error: '' }
  ],
  results: [acme, lupin, empty]
};

const SEED_ROWS = [
  { firstName: 'Asha', lastName: 'Shah', designation: 'Chief Technology Officer', email: 'asha.shah@acme.example',
    company: 'Acme Corp', companySize: '201-500 employees', country: 'India', industry: 'Software Development',
    website: 'acme.example', linkedinUrl: 'https://www.linkedin.com/in/asha-shah/?trk=x', status: 'direct', source: 'test' },
  { firstName: 'Ravi', lastName: 'Kumar Rao', designation: 'Head of AI', email: '',
    company: 'Lupin limited', companySize: '', country: '', industry: '', website: 'lupin.com', linkedinUrl: '', status: '', source: 'test' }
];

// A finished run whose two people have no profile address and have not been
// looked up yet, and a Serper key saved in Settings.
const RHEA_PROFILE = 'https://www.linkedin.com/in/rhea-malhotra-59446516/';
const KEY_JOB = {
  running: false, paused: false, cursor: 1, doneCount: 1, perCompanyMs: 1200,
  startedAt: 1, finishedAt: 2, updatedAt: 3, attention: null, searchKeyError: null,
  queue: [{ id: 'k1', type: 'name', slug: 'meridian-industries-group', name: 'Meridian Industries',
    input: 'Meridian Industries', status: 'done', error: '' }],
  results: [{
    id: 'k1', input: 'Meridian Industries', type: 'name', slug: 'meridian-industries-group',
    url: 'https://www.linkedin.com/company/meridian-industries-group/', name: 'Meridian Industries',
    industry: 'Chemicals', size: '10,001+ employees', hq: 'Mumbai, Maharashtra, India',
    website: 'https://www.meridian.example', country: 'India', factSource: 'linkedin',
    status: 'done', outcome: '', error: '',
    people: [
      { name: 'Rhea Malhotra', designation: 'Chief Financial Officer', url: '', urlVerified: false,
        currentEmployer: 'official', sourceType: 'official', cat: 'C-Suite', pri: 1, score: 100, priority: 'P1',
        evidenceUrl: 'https://www.meridian.example/leadership' },
      { name: 'Arun Nair', designation: 'Chief Operating Officer', url: '', urlVerified: false,
        currentEmployer: 'official', sourceType: 'official', cat: 'C-Suite', pri: 1, score: 90, priority: 'P1',
        evidenceUrl: 'https://www.meridian.example/leadership' }
    ],
    discovery: { resolve: { attempts: 0, resolved: 0, state: 'none' } }
  }]
};
const keySettings = (serper) => ({
  provider: 'none', keys: { groq: '', gemini: '', openrouter: '', custom: '', hunter: '', serper, brave: '' },
  models: { groq: '', gemini: '', openrouter: '', custom: '' }, customBase: '', customModel: '',
  scanMode: 'standard', deepScan: true, resolveProfiles: false, maxResolvePerCompany: 6,
  estimateEmails: false, fillMissing: false, aiAssist: false, bingDelayMs: 2200,
  searchHost: 'www.bing.com', searchProvider: 'serper', theme: 'dark'
});

// A finished run of three pasted profile addresses, as the worker writes it:
// one named an employer whose company page was read, one named none, and one
// showed no profile at all. Everything in it is fictional — sample handles and
// a reserved domain.
const PROFILE_URLS = [
  'https://www.linkedin.com/in/ronak-desai-59446516/',
  'https://www.linkedin.com/in/navnit-pandita-59446516/',
  'https://www.linkedin.com/in/sanjay-joshi-59446516/'
];
const profilePerson = (url, over = {}) => ({
  name: '', designation: '', url, handle: url.split('/in/')[1].replace(/\/$/, ''),
  urlVerified: false, linkedinSource: 'supplied', currentEmployer: 'profile',
  source: 'linkedin-profile', sourceType: 'profile', confidence: 0, cat: 'Other', pri: 5, score: 0,
  profileState: 'read', ...over
});
const profileRecord = (id, url, over = {}) => ({
  id, input: url, type: 'profile', slug: 'in/' + url.split('/in/')[1], url,
  name: '', industry: '', size: '', hq: '', website: '', websiteSource: '', country: '',
  factSource: 'none', aiDropped: 0, status: 'done', error: '', finishedAt: 2,
  discovery: { resolve: { attempts: 0, resolved: 0, state: 'none' } }, outcome: '', reviewReason: '', reviewDetail: '',
  profileState: 'read', companyAmbiguous: null, linkedinState: 'none', people: [], ...over
});
const PROFILE_JOB = {
  running: false, paused: false, cursor: 3, doneCount: 3, perCompanyMs: 900,
  startedAt: 1, finishedAt: 2, updatedAt: 3, attention: null,
  queue: PROFILE_URLS.map((url, i) => ({ id: 'p' + (i + 1), type: 'profile', slug: 'in/' + url.split('/in/')[1],
    name: null, input: url, status: 'done', error: '' })),
  results: [
    profileRecord('p1', PROFILE_URLS[0], {
      name: 'Parle Products', industry: 'Food & Beverages', size: '10,001+ employees', country: 'India',
      website: 'https://www.parle.example', websiteSource: 'linkedin', factSource: 'linkedin', linkedinState: 'ok',
      people: [profilePerson(PROFILE_URLS[0], { name: 'Ronak Desai', designation: 'Chief Executive Officer', confidence: 0.8,
        headline: 'Chief Executive Officer | Board Member | Investor' })]
    }),
    profileRecord('p2', PROFILE_URLS[1], {
      people: [profilePerson(PROFILE_URLS[1], { name: 'Navnit Pandita', designation: 'Consultant', confidence: 0.8 })]
    }),
    profileRecord('p3', PROFILE_URLS[2], {
      profileState: 'unreadable', people: [profilePerson(PROFILE_URLS[2], { profileState: 'unreadable' })]
    })
  ]
};
/** What each profile row must show, keyed by the address it keeps: the pasted line is never COMPANY_NAME. */
const PROFILE_ROWS = {
  [PROFILE_URLS[0]]: ['Ronak', 'Desai', 'Chief Executive Officer', '', 'Parle Products', '10,001+ employees', 'India', 'Food & Beverages', 'parle.example', PROFILE_URLS[0]],
  [PROFILE_URLS[1]]: ['Navnit', 'Pandita', 'Consultant', '', '', '', '', '', '', PROFILE_URLS[1]],
  [PROFILE_URLS[2]]: ['', '', '', '', '', '', '', '', '', PROFILE_URLS[2]]
};
/** The on-screen rows against the CSV's, row for row by the address each keeps. */
const profileRowsMatch = (rows, csvText) => {
  const file = parseCsv(csvText).slice(1);
  return file.length === rows.length &&
    rows.every(r => same(r, PROFILE_ROWS[r[9]]) && same(file.find(f => f[9] === r[9]), r));
};

// The rows the download must contain, in order.
// Rows come out by company name, then by priority and score: P1 before P2.
// The grid lists people only — a company without one writes no row at all.
const EXPECTED_ROWS = [
  ['Jane', 'Doe', 'Chief Technology Officer', 'jane.doe@acme.io', 'Acme Corp', '201-500 employees',
    'India', 'Software Development', 'acme.example', 'https://www.linkedin.com/in/jane-doe/'],
  ['José', 'García', 'VP of Engineering, Acme', '', 'Acme Corp', '201-500 employees',
    'India', 'Software Development', 'acme.example', FOUND_BY_LOOKUP],
  ['Bad', 'Link', 'Head of Product', '', 'Acme Corp', '201-500 employees',
    'India', 'Software Development', 'acme.example', ''],
  ['Nilesh', 'D Gupta', 'Managing Director', '', 'Lupin limited', '26,000+ employees',
    '', 'Pharmaceuticals', 'lupin.com', '']
];

const EXPECTED_WORKSPACE_ROWS = [
  ['Asha', 'Shah', 'Chief Technology Officer', 'asha.shah@acme.example', 'Acme Corp', '201-500 employees',
    'India', 'Software Development', 'acme.example', 'https://www.linkedin.com/in/asha-shah/'],
  ['Ravi', 'Kumar Rao', 'Head of AI', '', 'Lupin limited', '', '', '', 'lupin.com', '']
];

// A finished run for README's pictures. Everything in it is fictional: the
// domains end in .example, which is reserved for examples, and the profile
// addresses are sample handles. The statuses are the ones the extension writes.
const demoPerson = (over) => ({
  urlVerified: false, currentEmployer: 'current', sourceType: 'linkedin', cat: 'C-Suite',
  pri: 1, score: 100, priority: 'P1', ...over
});
// Finished three quarters of an hour ago, so Troubleshoot reads it as fresh.
const DEMO_FINISHED = Date.now() - 45 * 60000;
const DEMO_JOB = {
  running: false, paused: false, cursor: 3, doneCount: 3, perCompanyMs: 1400,
  startedAt: DEMO_FINISHED - 5 * 60000, finishedAt: DEMO_FINISHED, updatedAt: DEMO_FINISHED, attention: null,
  queue: [
    { id: 'd1', type: 'url', slug: 'acme-corp', name: null, input: 'https://www.linkedin.com/company/acme-corp/', status: 'done', error: '' },
    { id: 'd2', type: 'name', slug: 'meridian-industries', name: 'Meridian Industries', input: 'meridian industries', status: 'done', error: '' },
    { id: 'd3', type: 'name', slug: 'northwind-labs', name: 'Northwind Labs', input: 'northwindlabs.io', status: 'done', error: '' }
  ],
  results: [
    { id: 'd1', input: 'https://www.linkedin.com/company/acme-corp/', type: 'url', slug: 'acme-corp',
      url: 'https://www.linkedin.com/company/acme-corp/', name: 'Acme Corp',
      industry: 'Software Development', size: '201-500 employees', hq: 'Pune, Maharashtra, India',
      website: 'https://www.acme-corp.example/about', country: 'India', factSource: 'linkedin',
      status: 'done', outcome: '', error: '',
      people: [
        demoPerson({ name: 'Asha Shah', designation: 'Chief Technology Officer',
          url: 'https://www.linkedin.com/in/asha-shah-9f3k/', urlVerified: true,
          email: 'asha.shah@acme.example', emailStatus: LISTED_BY_HUNTER }),
        demoPerson({ name: 'Meera Iyer', designation: 'Chief Executive Officer', score: 110 })
      ] },
    { id: 'd2', input: 'meridian industries', type: 'name', slug: 'meridian-industries',
      url: 'https://www.linkedin.com/company/meridian-industries/', name: 'Meridian Industries',
      industry: 'Industrial Automation', size: '1,001-5,000 employees', hq: 'Mumbai, Maharashtra, India',
      website: 'https://www.meridian.example', country: 'India', factSource: 'linkedin',
      status: 'done', outcome: '', error: '',
      people: [
        demoPerson({ name: 'Diego Marín', designation: 'VP of Engineering', cat: 'Engineering', pri: 2, score: 90, priority: 'P2',
          currentEmployer: 'official', sourceType: 'official', evidenceUrl: 'https://www.meridian.example/leadership',
          url: 'https://www.linkedin.com/in/diego-marin-4c8t/', linkedinSource: 'search',
          resolveState: 'auto', foundBy: 'serper', searchedBy: 'serper' }),
        demoPerson({ name: 'Lena Fischer', designation: 'CTO', score: 96,
          url: 'https://www.linkedin.com/in/lena-fischer-2m6b/', urlVerified: true })
      ] },
    { id: 'd3', input: 'northwindlabs.io', type: 'name', slug: 'northwind-labs',
      url: 'https://www.linkedin.com/company/northwind-labs/', name: 'Northwind Labs',
      industry: 'Research Services', size: '51-200 employees', hq: 'Bengaluru, Karnataka, India',
      website: 'https://www.northwind.example', country: 'India', factSource: 'linkedin',
      status: 'done', outcome: '', error: '',
      people: [
        demoPerson({ name: 'Priya Kumar', designation: 'Head of AI', cat: 'AI & Automation', pri: 2, score: 92, priority: 'P2',
          email: 'priya@northwind.example', emailStatus: 'estimated — unverified',
          resolveState: 'empty', searchedBy: 'serper' }),
        demoPerson({ name: 'Tom Becker', designation: 'CFO & Co-Founder', score: 88,
          currentEmployer: 'official', sourceType: 'official', evidenceUrl: 'https://www.northwind.example/about',
          url: 'https://www.linkedin.com/in/tom-becker-7q1d/', linkedinSource: 'official-page' })
      ] }
  ]
};

// The same people as workspace rows, for the side panel's picture.
const DEMO_ROWS = [
  ['Asha', 'Shah', 'Chief Technology Officer', 'asha.shah@acme.example', 'Acme Corp', '201-500 employees',
    'India', 'Software Development', 'acme-corp.example', 'https://www.linkedin.com/in/asha-shah-9f3k/', 'direct'],
  ['Meera', 'Iyer', 'Chief Executive Officer', '', 'Acme Corp', '201-500 employees',
    'India', 'Software Development', 'acme-corp.example', '', ''],
  ['Diego', 'Marín', 'VP of Engineering', '', 'Meridian Industries', '1,001-5,000 employees',
    'India', 'Industrial Automation', 'meridian.example', 'https://www.linkedin.com/in/diego-marin-4c8t/', 'auto'],
  ['Lena', 'Fischer', 'CTO', '', 'Meridian Industries', '1,001-5,000 employees',
    'India', 'Industrial Automation', 'meridian.example', 'https://www.linkedin.com/in/lena-fischer-2m6b/', 'auto'],
  ['Priya', 'Kumar', 'Head of AI', 'priya@northwind.example', 'Northwind Labs', '51-200 employees',
    'India', 'Research Services', 'northwind.example', '', 'review'],
  ['Tom', 'Becker', 'CFO & Co-Founder', '', 'Northwind Labs', '51-200 employees',
    'India', 'Research Services', 'northwind.example', 'https://www.linkedin.com/in/tom-becker-7q1d/', 'direct']
].map(([firstName, lastName, designation, email, company, companySize, country, industry, website, linkedinUrl, status]) =>
  ({ firstName, lastName, designation, email, company, companySize, country, industry, website, linkedinUrl, status, source: 'test' }));

// ------------------------------------------------------------------ utils ----

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  return i === -1 ? '' : (process.argv[i + 1] || '');
}
const browserLog = arg('log');
if (!browserLog) {
  console.error('usage: node tools/e2e.mjs --log <browser stderr log>   (normally started by tools/e2e.ps1)');
  process.exit(2);
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, ms, label) {
  const t0 = Date.now();
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() - t0 > ms) throw new Error('timed out waiting for ' + label);
    await sleep(200);
  }
}

/** Minimal Chrome DevTools Protocol client over Node's built-in WebSocket. */
class Cdp {
  constructor(ws) {
    this.ws = ws;
    this.seq = 0;
    this.pending = new Map();
    this.handlers = new Map();
    ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
        return;
      }
      if (msg.method) {
        for (const h of this.handlers.get(msg.method) || []) h(msg.params, msg.sessionId);
      }
    });
  }
  static connect(url) {
    const ws = new WebSocket(url);
    return new Promise((resolve, reject) => {
      ws.addEventListener('open', () => resolve(new Cdp(ws)), { once: true });
      ws.addEventListener('error', () => reject(new Error('cannot reach the browser DevTools socket')), { once: true });
    });
  }
  send(method, params = {}, sessionId) {
    const id = ++this.seq;
    const msg = { id, method, params };
    if (sessionId) msg.sessionId = sessionId;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify(msg));
    });
  }
  on(method, handler) {
    if (!this.handlers.has(method)) this.handlers.set(method, []);
    this.handlers.get(method).push(handler);
  }
  once(method, sessionId) {
    return new Promise((resolve) => {
      const handler = (params, sid) => {
        if (sid !== sessionId) return;
        const list = this.handlers.get(method);
        list.splice(list.indexOf(handler), 1);
        resolve(params);
      };
      this.on(method, handler);
    });
  }
  close() { this.ws.close(); }
}

/** RFC-4180 reader, so the check does not trust the exporter's own quoting. */
function parseCsv(text) {
  const s = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// ----------------------------------------------------------------- runner ----

let passed = 0;
let failed = 0;
function check(name, ok, detail) {
  if (ok) { passed++; console.log('  ok  ' + name); }
  else {
    failed++;
    console.log('FAIL  ' + name);
    if (detail !== undefined) console.log('       ' + String(detail).split('\n').join('\n       ').slice(0, 700));
  }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// The browser prints its DevTools socket address on stderr when it starts.
const socketAddress = await waitFor(() => {
  if (!existsSync(browserLog)) return '';
  const m = readFileSync(browserLog, 'utf8').match(/DevTools listening on (ws:\/\/\S+)/);
  return m ? m[1] : '';
}, 25000, 'the browser DevTools socket').catch((e) => { console.error(e.message); process.exit(3); });
const browser = await Cdp.connect(socketAddress);
console.log('browser connected on port ' + socketAddress.split(':')[2].split('/')[0]);

// Leave the browser alone while it starts. Connecting in the first fraction of
// a second after the DevTools port opens coincided with the unpacked extension
// failing to load in roughly half of the launches ("We couldn't install that
// app or extension", with no reason given). A launched browser that was not
// touched for its first second loaded every time.
const SETTLE_MS = Number(process.env.E2E_SETTLE_MS) || 3000;
await sleep(SETTLE_MS);

/**
 * Find this extension's id by asking each extension worker for its manifest
 * name. The id cannot be derived from the folder path portably, and the
 * browser ships its own component extensions, so the name is the only proof
 * that *this* build was loaded.
 */
const seen = [];
const answered = new Map();   // targetId -> manifest name, so each worker is asked once
let targetScans = 0;
let unanswerable = 0;
let lastProbeError = '';
async function findExtension() {
  targetScans++;
  const { targetInfos } = await browser.send('Target.getTargets');
  if (targetScans === 1 && process.env.E2E_DEBUG) {
    console.log('debug: ' + targetInfos.map(t => t.type + ' ' + t.url.slice(0, 60)).join(' || '));
  }
  for (const t of targetInfos) {
    if (!t.url.startsWith('chrome-extension://')) continue;
    let name = answered.get(t.targetId);
    if (name === undefined) {
      try {
        // send() resolves to the protocol result, so the value is one level in.
        const { sessionId } = await browser.send('Target.attachToTarget', { targetId: t.targetId, flatten: true });
        const r = await browser.send('Runtime.evaluate', {
          expression: 'chrome.runtime.getManifest().name', returnByValue: true
        }, sessionId);
        name = r && r.result && typeof r.result.value === 'string' ? r.result.value : '';
        answered.set(t.targetId, name);
      } catch (e) {
        // A worker that is still starting (or already idle) cannot be asked yet.
        unanswerable++;
        lastProbeError = t.url.split('/')[2] + ': ' + (e && e.message);
        continue;
      }
    }
    if (name && !seen.includes(name)) seen.push(name);
    if (/^LeadScout/.test(name)) return { id: t.url.split('/')[2], name };
  }
  return null;
}

// How long to wait for the extension. When it loads it does so in under a
// second; the generous wait only matters for diagnosing a launch that fails.
const LOAD_WAIT_MS = Number(process.env.E2E_LOAD_WAIT_MS) || 45000;
const loadStartedAt = Date.now();

/** The browser's own account of the extension, for when it did not appear. */
function browserLogLines() {
  try {
    return readFileSync(browserLog, 'utf8').split(/\r?\n/)
      .filter(line => /extension|LeadScout|load-extension/i.test(line) && !/fallback_task_provider|ProtocolLaunch/i.test(line))
      .map(line => line.replace(/^\[\d+:\d+:[\d/.]+:/, '').slice(0, 420))
      .filter((line, i, all) => all.indexOf(line) === i)
      .slice(0, 22);
  } catch (e) {
    return ['(browser log not readable: ' + e.message + ')'];
  }
}

const loaded = await waitFor(findExtension, LOAD_WAIT_MS, 'the LeadScout extension').catch(() => null);
check('extension loads and registers its service worker', !!loaded,
  'No LeadScout worker appeared after ' + targetScans + ' target scans over ' +
  Math.round((Date.now() - loadStartedAt) / 1000) + ' s. ' +
  'Extensions this browser did load: ' + (seen.join(' | ') || 'none') + '.\n       ' +
  'Browser log about extensions:\n       ' + browserLogLines().join('\n       '));
if (!loaded) { browser.close(); process.exit(3); }
const extId = loaded.id;
console.log('loaded "' + loaded.name + '" as ' + extId +
  ' (found ' + ((Date.now() - loadStartedAt) / 1000).toFixed(1) + ' s after the first look; ' +
  'the browser was left alone for its first ' + Math.round(SETTLE_MS / 1000) + ' s)');

/** Open one extension page and keep a handle on it. `scale` is the pixel ratio it is drawn and captured at. */
async function openPage(path, width, height, scale = 1) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  await browser.send('Runtime.enable', {}, sessionId);
  await browser.send('Page.enable', {}, sessionId);
  await browser.send('Emulation.setDeviceMetricsOverride',
    { width, height, deviceScaleFactor: scale, mobile: false }, sessionId);
  const errors = [];
  browser.on('Runtime.exceptionThrown', (p, sid) => {
    if (sid === sessionId) errors.push('exception: ' + ((p.exceptionDetails.exception && p.exceptionDetails.exception.description) || p.exceptionDetails.text));
  });
  browser.on('Runtime.consoleAPICalled', (p, sid) => {
    if (sid === sessionId && p.type === 'error') errors.push('console.error: ' + p.args.map(a => a.value || a.description).join(' '));
  });
  const page = {
    errors,
    async go(url) {
      const loaded = browser.once('Page.loadEventFired', sessionId);
      await browser.send('Page.navigate', { url }, sessionId);
      await loaded;
    },
    async reload() {
      const loaded = browser.once('Page.loadEventFired', sessionId);
      await browser.send('Page.reload', {}, sessionId);
      await loaded;
    },
    async eval(expression) {
      const r = await browser.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, sessionId);
      if (r.exceptionDetails) {
        throw new Error('page threw: ' + ((r.exceptionDetails.exception && r.exceptionDetails.exception.description) || r.exceptionDetails.text));
      }
      return r.result.value;
    },
    async shot(file, options = {}) {
      const { data } = await browser.send('Page.captureScreenshot',
        { format: 'png', ...options }, sessionId);
      writeFileSync(file, Buffer.from(data, 'base64'));
    },
    async close() { await browser.send('Target.closeTarget', { targetId }); }
  };
  return page;
}

/** Every email cell of the results table: its text, its class and the status its tooltip gives. */
const EMAIL_CELLS = `(() => [...document.querySelectorAll('.res-table td.est-mail')]
  .map(td => ({ text: td.textContent, cls: td.className, tip: td.title })))()`;

/** Make downloads, clipboard writes and confirmation dialogs observable instead of real. */
const HOOKS = `(() => {
  window.__t = { downloads: [], boms: [], filenames: [], clipboard: [], confirms: [], confirmAnswer: true };
  URL.createObjectURL = (blob) => {
    blob.arrayBuffer().then(buf => {
      const b = new Uint8Array(buf);
      window.__t.boms.push(b[0] === 0xEF && b[1] === 0xBB && b[2] === 0xBF);
      window.__t.downloads.push(new TextDecoder('utf-8', { ignoreBOM: true }).decode(buf));
    });
    return 'blob:test';
  };
  URL.revokeObjectURL = () => {};
  HTMLAnchorElement.prototype.click = function () { window.__t.filenames.push(this.download); };
  if (navigator.clipboard) {
    navigator.clipboard.writeText = (t) => { window.__t.clipboard.push(t); return Promise.resolve(); };
  }
  window.confirm = (message) => { window.__t.confirms.push(String(message)); return window.__t.confirmAnswer; };
  return true;
})()`;

const tableState = `(() => {
  const cell = (el) => el.textContent.replace(/\\s+/g, ' ').trim();
  return {
    guard: (document.getElementById('ls-guard-banner') || {}).textContent || '',
    headers: [...document.querySelectorAll('.res-table thead th')].map(cell),
    rows: [...document.querySelectorAll('.res-table tbody tr')].map(tr => [...tr.children].map(cell)),
    summary: cell(document.getElementById('resSummary')),
    exportButtons: [...document.querySelectorAll('button[id]')].map(b => b.id),
    toast: cell(document.getElementById('toast'))
  };
})()`;

const click = (id) => `(() => { const b = document.getElementById(${JSON.stringify(id)}); if (!b) return 'missing'; b.click(); return 'clicked'; })()`;

/** A second export format, if any button still offers one. ("Full view" opens a page.) */
const isExtraFormatButton = (id) => /tsv|dlfull|fullcsv|copyfull|everyfield/i.test(id);

/** Every button the page asked to connect. An empty list means none was skipped. */
const unboundButtons = (page) => page.eval("import('./lib/ui-guard.js').then(m => m.missingBindings())");

/** What the Troubleshoot panel is showing right now. */
const troubleState = `(() => {
  const panel = document.getElementById('ls-troubleshoot');
  if (!panel) return null;
  const text = (el) => el ? el.textContent.replace(/\\s+/g, ' ').trim() : '';
  return {
    headline: text(panel.querySelector('.ls-ts-headline')),
    chips: [...panel.querySelectorAll('.ls-ts-col')].map(c => c.textContent),
    findings: [...panel.querySelectorAll('.ls-ts-item')].map(li => li.dataset.finding + ':' + li.className.replace('ls-ts-item ', '')),
    fixes: [...panel.querySelectorAll('[data-fix]')].map(b => b.dataset.fix)
  };
})()`;

const findingText = (id) => `(() => {
  const item = document.querySelector('#ls-troubleshoot [data-finding="${id}"]');
  if (!item) return null;
  const button = item.querySelector('[data-fix]');
  return { text: item.textContent.replace(/\\s+/g, ' ').trim(), fix: button ? button.dataset.fix : null };
})()`;

const closePanel = `(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); return !document.getElementById('ls-troubleshoot'); })()`;

const pickFilter = (name) => `(() => { const c = [...document.querySelectorAll('#filterRow .chip')].find(x => x.dataset.f === ${JSON.stringify(name)}); if (!c) return false; c.click(); return true; })()`;
const activeFilter = `((document.querySelector('#filterRow .chip.active') || {}).dataset || {}).f || ''`;

/** The designation list on a page ("resRole" on the popup and the results page, "role" in the workspace). */
const roleList = `(() => {
  const s = document.getElementById('resRole') || document.getElementById('role');
  if (!s) return null;
  const text = (el) => el.textContent.replace(/\\s+/g, ' ').trim();
  return {
    chosen: s.value, lit: s.classList.contains('on'), ariaLabel: s.getAttribute('aria-label'),
    entries: [...s.children].map(g => g.tagName === 'OPTGROUP'
      ? g.label + ': ' + [...g.children].map(text).join(' | ') : text(g))
  };
})()`;

/** Choose a role the way the change reaches the page: set the value, fire "change". */
const pickRole = (id, value) => `(() => { const s = document.getElementById(${JSON.stringify(id)}); if (!s) return false;
  s.value = ${JSON.stringify(value)}; s.dispatchEvent(new Event('change', { bubbles: true })); return s.value === ${JSON.stringify(value)}; })()`;

/** Type into a search box: set the text, fire "input". */
const typeSearch = (id, text) => `(() => { const el = document.getElementById(${JSON.stringify(id)}); if (!el) return false;
  el.value = ${JSON.stringify(text)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;

/** The last cell of every person row: its text, its link (if any) and its tooltip. */
const linkedinCells = `(() => [...document.querySelectorAll('.res-table tbody tr')].map(tr => {
  const td = tr.lastElementChild;
  const a = td.querySelector('a');
  return { name: tr.children[0].textContent + ' ' + tr.children[1].textContent,
    text: td.textContent.trim(), href: a ? a.href : '', title: td.title, hasLink: !!a };
}))()`;

/** The "Find missing LinkedIn URLs" control: is the button offered, and what does the line under it say. */
const findMissingState = `(() => {
  const b = document.getElementById('btnFindMissing');
  const n = document.getElementById('findMissingNote');
  return { there: !!b, button: !!b && !b.classList.contains('hidden'), disabled: !!b && b.disabled,
    note: n ? n.textContent.replace(/\\s+/g, ' ').trim() : '' };
})()`;

/** The tooltip of the link in a person's LINKEDIN_URL cell (its row is found by first name). */
const linkedinLinkTitle = (firstName) => `(() => {
  const tr = [...document.querySelectorAll('.res-table tbody tr')].find(r => r.children[0].textContent.trim() === ${JSON.stringify(firstName)});
  const a = tr && tr.lastElementChild.querySelector('a');
  return a ? a.title : null;
})()`;

/** What the job in storage says about a person, after a lookup. */
const personState = (firstName) => `chrome.storage.local.get('job').then(v => {
  const p = ((v.job.results[0] || {}).people || []).find(x => x.name.split(' ')[0] === ${JSON.stringify(firstName)}) || null;
  return p && { url: p.url, resolveState: p.resolveState, foundBy: p.foundBy, searchedBy: p.searchedBy };
})`;

/**
 * Stand in for the search API on the network. The worker's real fetch() to
 * Serper is answered from here, in the shape Serper documents, and every
 * request is recorded. Call `attach()` after waking the worker: a service
 * worker that was restarted is a new target.
 */
async function standInForSearchApi(extId, bodyFor) {
  const standIn = { calls: [], errors: [], status: 200, sessions: new Set() };
  browser.on('Fetch.requestPaused', (p, sid) => {
    if (!standIn.sessions.has(sid)) return;
    const request = p.request;
    const call = { url: request.url, method: request.method, headers: request.headers, body: JSON.parse(request.postData || '{}') };
    standIn.calls.push(call);
    const body = standIn.status === 200 ? bodyFor(call) : { message: 'not allowed' };
    // The id of the paused request is `requestId` on the event itself. An
    // answer that does not arrive leaves it paused, and the worker's own
    // timeout is what ends the wait — so a failure here is kept, not hidden.
    browser.send('Fetch.fulfillRequest', {
      requestId: p.requestId, responseCode: standIn.status,
      responseHeaders: [{ name: 'Content-Type', value: 'application/json' }],
      body: Buffer.from(JSON.stringify(body)).toString('base64')
    }, sid).catch((e) => { standIn.errors.push(String((e && e.message) || e)); });
  });
  standIn.attach = async () => {
    const { targetInfos } = await browser.send('Target.getTargets');
    const worker = targetInfos.find(t => t.type === 'service_worker' &&
      t.url.startsWith('chrome-extension://' + extId + '/'));
    if (!worker) throw new Error('the service worker is not running');
    if (standIn.workerId === worker.targetId) return;
    const { sessionId } = await browser.send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
    await browser.send('Fetch.enable', { patterns: [{ urlPattern: 'https://google.serper.dev/*' }] }, sessionId);
    standIn.sessions.add(sessionId);
    standIn.workerId = worker.targetId;
  };
  return standIn;
}

/** Serper's answer for the people of KEY_JOB: Rhea's profile is there, Arun has none indexed. */
const serperBody = (call) => {
  const q = call.body.q || '';
  if (q === 'site:linkedin.com/in "Satya Nadella"') {
    return { searchParameters: { q, type: 'search' }, organic: [
      { title: 'Satya Nadella - Microsoft | LinkedIn', link: 'https://www.linkedin.com/in/satyanadella/', snippet: 'Chairman and CEO of Microsoft.', position: 1 }
    ] };
  }
  if (q === 'site:linkedin.com/in "Rhea Malhotra"') {
    return { searchParameters: { q, type: 'search' }, organic: [
      { title: 'Rhea Malhotra - Executive Accountant at Harry Fashion LLP | LinkedIn', link: 'https://www.linkedin.com/in/rhea-malhotra',
        snippet: 'Executive Accountant at Harry Fashion LLP.', position: 1 },
      { title: 'Rhea Malhotra - Chief Financial Officer - Meridian Industries | LinkedIn', link: 'https://in.linkedin.com/in/rhea-malhotra-59446516',
        snippet: 'Chief Financial Officer at Meridian Industries.', position: 2 }
    ] };
  }
  return { searchParameters: { q, type: 'search' }, organic: [] };
};

/**
 * The LINKEDIN_URL column on one page, against the CSV: a found profile is a
 * real link whose address and text are the CSV value; an empty cell has no
 * link and says why; the lookup control is offered only when it could act.
 */
async function checkLinkedinColumn(label, page) {
  const cells = await page.eval(linkedinCells);
  const byName = Object.fromEntries(cells.map(c => [c.name, c]));
  const found = byName['José García'];
  check(label + ': a profile found by the lookup is a real link whose address and text are exactly the CSV value',
    !!found && found.hasLink && found.href === FOUND_BY_LOOKUP && found.text === FOUND_BY_LOOKUP, JSON.stringify(found));
  const hit = byName['Jane Doe'];
  check(label + ': a profile found while researching is the same link, with its tracking removed',
    !!hit && hit.hasLink && hit.href === 'https://www.linkedin.com/in/jane-doe/' && hit.text === 'https://www.linkedin.com/in/jane-doe/',
    JSON.stringify(hit));
  const blank = byName['Nilesh D Gupta'];
  check(label + ': a blank LinkedIn cell holds no link and its tooltip says why it is empty',
    !!blank && !blank.hasLink && blank.text === '' && /Searched for this name/.test(blank.title), JSON.stringify(blank));
  const bad = byName['Bad Link'];
  check(label + ': a company page stored where a person link belongs is neither a link nor text',
    !!bad && !bad.hasLink && bad.text === '', JSON.stringify(bad));
  const control = await page.eval(findMissingState);
  check(label + ': "Find missing LinkedIn URLs" is not offered once everyone has been searched for',
    control.there && control.button === false, JSON.stringify(control));
  check(label + ': the line under the results says the cells are empty because nothing tied these people to the company',
    /2 people have no LinkedIn URL: no profile turned up that ties any of them to their company/.test(control.note), control.note);
}

async function verifyCsv(label, text, expectedRows) {
  const table = parseCsv(text);
  check(label + ': header is exactly the 10-column contract', same(table[0], CONTRACT), JSON.stringify(table[0]));
  check(label + ': every row has exactly 10 fields', table.slice(1).every(r => r.length === CONTRACT.length),
    table.slice(1).filter(r => r.length !== CONTRACT.length).map(r => r.length + ' fields').join(', '));
  check(label + ': rows and order are correct', same(table.slice(1), expectedRows),
    'got ' + JSON.stringify(table.slice(1)) + '\nwant ' + JSON.stringify(expectedRows));
}

const qaDir = join(import.meta.dirname, 'qa');
try { mkdirSync(qaDir, { recursive: true }); } catch (e) { /* screenshots are optional */ }

try {
  // ---------------------------------------------------------- popup page ----
  console.log('\n[popup]');
  const popup = await openPage('popup.html', 470, 620);
  await popup.go('chrome-extension://' + extId + '/popup.html');
  await popup.eval('chrome.storage.local.clear().then(() => chrome.storage.local.set(' +
    JSON.stringify({ job: SEED_JOB }) + '))');
  await popup.reload();
  await sleep(500);

  let s = await popup.eval(tableState);
  check('popup: no error banner is showing', !s.guard, s.guard);
  const ping = await popup.eval('chrome.runtime.sendMessage({ type: "ping" }).then(v => v || null).catch(e => ({ error: String(e) }))');
  const manifestVersion = await popup.eval('chrome.runtime.getManifest().version');
  check('background worker is alive and answers the health probe from the page',
    !!(ping && ping.ok && ping.version === manifestVersion), JSON.stringify(ping));
  check('popup: table header is exactly the 10-column contract', same(s.headers, CONTRACT), JSON.stringify(s.headers));
  check('popup: every on-screen person row reads exactly like its CSV row',
    s.rows.length === 4 && same(s.rows, EXPECTED_ROWS), JSON.stringify(s.rows));
  check('popup: a possibly-past role is not shown as a prospect (it is never exported)',
    s.rows.every(r => r[0] !== 'Old'), JSON.stringify(s.rows.map(r => r[0])));
  check('popup: a company with no accepted person writes no row and no notice row (the grid is data only)',
    s.rows.length === 4 && !s.rows.some(r => r.some(v => /Empty Co/.test(v))), JSON.stringify(s.rows.map(r => r[4])));
  check('popup: no TSV or full-field export button exists anywhere',
    !s.exportButtons.some(isExtraFormatButton), s.exportButtons.join(','));
  const unbound = await unboundButtons(popup);
  check('popup: every button on the page has its handler connected', unbound.length === 0, unbound.join(', '));
  await checkLinkedinColumn('popup', popup);
  await popup.shot(join(qaDir, 'e2e-popup.png'));
  await popup.eval("document.getElementById('cardResults').scrollIntoView({ block: 'start' })");
  await sleep(250);
  await popup.shot(join(qaDir, 'e2e-popup-results.png'));

  // ---- Troubleshoot: opens, checks the real export, and its fixes work ----
  await popup.eval(click('btnTroubleshootTop'));
  await sleep(900);
  const diag = await popup.eval(troubleState);
  check('popup: Troubleshoot opens from the top bar', !!diag, 'no panel appeared');
  if (diag) {
    check('popup: Troubleshoot reports a healthy run as "Everything checks out"', /Everything checks out/.test(diag.headline), diag.headline);
    check('popup: Troubleshoot shows exactly the 10 contract columns', same(diag.chips, CONTRACT), JSON.stringify(diag.chips));
    check('popup: Troubleshoot ran the export check and found it correct (4 rows × 10 columns)',
      diag.findings.includes('export:ok'), JSON.stringify(diag.findings));
    check('popup: Troubleshoot confirms the background worker is alive', diag.findings.includes('worker:ok'),
      JSON.stringify(diag.findings));
  }
  const leftOut = await popup.eval(findingText('past-roles'));
  check('popup: Troubleshoot names the person left out as a possibly-past role',
    !!leftOut && /1 person is left out/.test(leftOut.text), JSON.stringify(leftOut));
  await popup.shot(join(qaDir, 'e2e-troubleshoot.png'));
  check('popup: Troubleshoot closes with Escape', await popup.eval(closePanel));
  // ---- the box says what it will research, and what it will leave out ----
  const inputState = `(() => ({
    count: document.getElementById('inputCount').textContent,
    start: document.getElementById('btnStart').textContent.trim(),
    disabled: document.getElementById('btnStart').disabled,
    issues: [...document.querySelectorAll('#inputIssues p')].map(p => p.textContent),
    issuesHidden: document.getElementById('inputIssues').classList.contains('hidden'),
    advancedOpen: document.getElementById('advancedOptions').open,
    advancedHolds: ['optMode', 'optProvider', 'optDeepScan', 'optEmails', 'optResolve', 'optFillMissing']
      .every(id => !!document.getElementById('advancedOptions').querySelector('#' + id)),
    hint: document.getElementById('startHint').textContent
  }))()`;
  const typeList = (text) => `(() => { const ta = document.getElementById('companyInput'); ta.value = ${JSON.stringify(text)};
    ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`;
  let box = await popup.eval(inputState);
  check('popup: an empty box leaves the one action disabled, and the depth and provider choices sit inside a closed Advanced section',
    box.disabled === true && /Start research$/.test(box.start) && box.advancedOpen === false && box.advancedHolds === true &&
    /Standard .* per company/.test(box.hint) && /Ctrl\+Enter/.test(box.hint), JSON.stringify(box));
  await popup.eval(typeList('https://www.linkedin.com/company/acme-corp/\nAcme Corp\nhttps://www.linkedin.com/in/jane-doe/\nhttps://www.linkedin.com/company/acme-corp/about/\n3M'));
  await sleep(150);
  box = await popup.eval(inputState);
  check('popup: a mixed list is counted by kind without losing a line — a profile address is a profile, a repeat is named once — and the action is named for both',
    box.count === '3 companies \u00B7 1 profile' && box.disabled === false && /Research & enrich \u2014 3 companies \u00B7 1 profile$/.test(box.start) &&
    box.issuesHidden === false && box.issues.length === 1 && /^Line 4 repeats an item/.test(box.issues[0]),
    JSON.stringify(box));
  await popup.eval(typeList(''));
  await sleep(100);
  box = await popup.eval(inputState);
  const disclosure = await popup.eval(`(() => { const s = document.querySelector('#advancedOptions > summary');
    return { focusable: s.tabIndex >= 0, text: s.textContent.replace(/\\s+/g, ' ').trim() }; })()`);
  check('popup: clearing the box hides the notes and disables the action again; the Advanced disclosure is keyboard-operable and says what it holds',
    box.issuesHidden === true && box.disabled === true && disclosure.focusable === true &&
    /Advanced options/.test(disclosure.text) && /depth/.test(disclosure.text), JSON.stringify({ box, disclosure }));
  // ---- v2.9: person-profile addresses, plain and inside a Markdown table ----
  await popup.eval(typeList([
    '| Name | LinkedIn |', '|---|---|',
    '| [https://www.linkedin.com/in/ronakdesai/](https://www.linkedin.com/in/ronakdesai/ "https://www.linkedin.com/in/ronakdesai/") |',
    '| [https://www.linkedin.com/in/navnitpandita/](https://www.linkedin.com/in/navnitpandita/ "https://www.linkedin.com/in/navnitpandita/") |',
    'https://www.linkedin.com/in/ronakdesai/',
    'https://www.linkedin.com/company/parle-products/'
  ].join('\n')));
  await sleep(150);
  box = await popup.eval(inputState);
  check('popup: a Markdown table of profile links in a mixed list is counted as 1 company and 2 profiles — the repeat counts once, the table rows are said to be skipped — and the action is named for both',
    box.count === '1 company \u00B7 2 profiles' && /Research & enrich \u2014 1 company \u00B7 2 profiles$/.test(box.start) &&
    box.disabled === false && box.issues.length === 2 &&
    box.issues.some(t => /Lines 1, 2 are table rows without a link/.test(t)) && box.issues.some(t => /^Line 5 repeats an item/.test(t)),
    JSON.stringify(box));
  await popup.eval(typeList('https://www.linkedin.com/in/ronakdesai/\nwww.linkedin.com/in/navnitpandita'));
  await sleep(150);
  box = await popup.eval(inputState);
  check('popup: a list of only profile addresses is counted as profiles and the one action says Enrich',
    box.count === '2 profiles' && /Enrich 2 profiles$/.test(box.start) && box.issuesHidden === true && box.disabled === false,
    JSON.stringify(box));
  await popup.eval(typeList(''));
  await sleep(100);



  await popup.eval(HOOKS);
  await popup.eval(click('btnDlCsv'));
  await sleep(400);
  let t = await popup.eval('window.__t');
  check('popup: Download CSV produces one file', t.downloads.length === 1 && t.filenames.length === 1,
    JSON.stringify(t) + '\ntoast: ' + (await popup.eval(tableState)).toast);
  if (t.downloads[0]) {
    check('popup: download is named .csv', /\.csv$/.test(t.filenames[0]), t.filenames[0]);
    check('popup: download starts with a UTF-8 byte-order mark (Excel needs it for names like José)', t.boms[0] === true);
    await verifyCsv('popup download', t.downloads[0], EXPECTED_ROWS);
  }

  await popup.eval(click('btnCopyCsv'));
  await sleep(300);
  t = await popup.eval('window.__t');
  check('popup: Copy CSV puts the CSV on the clipboard', t.clipboard.length === 1,
    'toast: ' + (await popup.eval(tableState)).toast);
  if (t.clipboard[0]) await verifyCsv('popup copy', t.clipboard[0], EXPECTED_ROWS);

  // An active filter narrows the export to the rows on screen.
  await popup.eval(pickFilter('Product'));
  await sleep(200);
  await popup.eval(click('btnDlCsv'));
  await sleep(400);
  t = await popup.eval('window.__t');
  // "Bad Link" is the one Product-category person; the others are filtered out.
  if (t.downloads[1]) await verifyCsv('popup download with the Product filter', t.downloads[1], [EXPECTED_ROWS[2]]);
  else check('popup: filtered download produces a file', false, 'no second download');

  // Troubleshoot both explains the smaller file and clears the filter for you.
  await popup.eval(click('btnTroubleshootTop'));
  await sleep(900);
  const filterFinding = await popup.eval(findingText('filter'));
  check('popup: with a filter on, Troubleshoot explains that the CSV will be smaller',
    !!filterFinding && /export follows the active filter/.test(filterFinding.text) &&
    /contain 1 of 4 people/.test(filterFinding.text), JSON.stringify(filterFinding));
  await popup.eval(`(() => { const b = document.querySelector('#ls-troubleshoot [data-finding="filter"] [data-fix]'); if (b) b.click(); return true; })()`);
  await sleep(1300); // the panel checks again by itself after a fix
  const afterFix = await popup.eval(`({ active: ${activeFilter}, stillWarned: !!document.querySelector('#ls-troubleshoot [data-finding="filter"]') })`);
  check('popup: the "Show everything again" fix really clears the filter',
    afterFix.active === 'all' && afterFix.stillWarned === false, JSON.stringify(afterFix));
  await popup.eval(closePanel);

  // ---- the designation list: pick a role, and the table and the CSV follow ----
  // Old Hand ("Former CEO") is a possibly-past role, so the list never offers CEO.
  const list = await popup.eval(roleList);
  const roleEntries = [
    'All designations (4)',
    'C-level: Any C-level (1) | CTO (1)',
    'Leadership: Managing Director (1) | Vice President (1) | Head of a function (1)'
  ];
  check('popup: the designation list offers exactly the roles on screen, grouped and counted',
    !!list && same(list.entries, roleEntries), JSON.stringify(list));
  check('popup: the list is named for assistive technology', !!list && list.ariaLabel === 'Filter by designation', JSON.stringify(list));
  check('popup: choosing "CTO" takes', await popup.eval(pickRole('resRole', 'cto')));
  await sleep(250);
  s = await popup.eval(tableState);
  check('popup: with "CTO" chosen the table holds only the CTO', s.rows.length === 1 && s.rows[0][0] === 'Jane', JSON.stringify(s.rows));
  const lit = await popup.eval(roleList);
  check('popup: the list shows the chosen role as on', lit.chosen === 'cto' && lit.lit === true, JSON.stringify(lit));
  await popup.eval("document.getElementById('cardResults').scrollIntoView({ block: 'start' })");
  await sleep(250);
  await popup.shot(join(qaDir, 'e2e-popup-role.png'));
  await popup.eval(click('btnDlCsv'));
  await sleep(400);
  t = await popup.eval('window.__t');
  check('popup: with "CTO" chosen, Download CSV writes one file', t.downloads.length === 3, JSON.stringify(t.filenames));
  if (t.downloads[2]) await verifyCsv('popup download with the CTO designation', t.downloads[2], [EXPECTED_ROWS[0]]);
  await popup.eval(click('btnTroubleshootTop'));
  await sleep(900);
  const roleFinding = await popup.eval(findingText('filter'));
  check('popup: with a designation chosen, Troubleshoot names it in the explanation of the smaller CSV',
    !!roleFinding && /the designation "CTO"/.test(roleFinding.text) && /contain 1 of 4 people/.test(roleFinding.text) &&
    roleFinding.fix === 'reset-filters', JSON.stringify(roleFinding));
  await popup.eval(`(() => { const b = document.querySelector('#ls-troubleshoot [data-finding="filter"] [data-fix]'); if (b) b.click(); return true; })()`);
  await sleep(1300); // the panel checks again by itself after a fix
  const afterRoleFix = await popup.eval(roleList);
  s = await popup.eval(tableState);
  check('popup: "Show everything again" clears the designation too, and the four people are back',
    afterRoleFix.chosen === '' && afterRoleFix.lit === false && s.rows.length === 4, JSON.stringify(afterRoleFix) + ' rows ' + s.rows.length);
  await popup.eval(closePanel);

  // The search box finds a role however the title spells it.
  await popup.eval(typeSearch('resSearch', 'vice president'));
  await sleep(250);
  s = await popup.eval(tableState);
  check('popup: typing "vice president" finds "VP of Engineering", which has none of those letters',
    s.rows.length === 1 && s.rows[0][0] === 'José', JSON.stringify(s.rows));
  await popup.eval(typeSearch('resSearch', 'nobodybythisname'));
  await sleep(250);
  s = await popup.eval(tableState);
  check('popup: a search that matches nobody is said in the table, not left blank',
    s.rows.length === 1 && s.rows[0].length === 1 && /^Nobody matches the search "nobodybythisname"\. To see more, clear the search box\.$/.test(s.rows[0][0]),
    JSON.stringify(s.rows));
  await popup.eval(typeSearch('resSearch', ''));

  // A chip and a designation combine; when they leave nobody, both are named.
  await popup.eval(pickRole('resRole', 'c-level'));
  await popup.eval(pickFilter('Product'));
  await sleep(250);
  s = await popup.eval(tableState);
  check('popup: a chip and a designation combine, and an empty table names both',
    s.rows.length === 1 && s.rows[0].length === 1 &&
    /^Nobody matches "Product" and the designation "Any C-level"\. To see more, choose "All" or choose "All designations"\./.test(s.rows[0][0]),
    JSON.stringify(s.rows));
  // "Needs review" lists companies and a designation lists people: choosing it lets the designation go.
  await popup.eval(pickFilter('review'));
  await sleep(250);
  const reviewView = await popup.eval(`(() => ({ role: (document.getElementById('resRole') || {}).value,
    rows: [...document.querySelectorAll('.res-table tbody tr')].map(tr => tr.textContent.replace(/\\s+/g, ' ').trim()) }))()`);
  check('popup: the "Needs review" view lets the designation go, and says how many companies need a review',
    reviewView.role === '' && reviewView.rows.length === 1 && /^1 company needs a review before anyone can be exported/.test(reviewView.rows[0]),
    JSON.stringify(reviewView));
  await popup.eval(pickFilter('all'));
  await sleep(250);

  // ---- when nothing can be exported: no file, and the reason on screen ----
  const stuckJob = JSON.parse(JSON.stringify(SEED_JOB));
  for (const c of stuckJob.results) for (const p of c.people || []) p.currentEmployer = 'review-past';
  await popup.eval('chrome.storage.local.set(' + JSON.stringify({ job: stuckJob }) + ')');
  await popup.reload();
  await sleep(500);
  await popup.eval(HOOKS);
  await popup.eval(click('btnDlCsv'));
  await sleep(900);
  const stuck = await popup.eval(`({ downloads: window.__t.downloads.length, panel: !!document.getElementById('ls-troubleshoot') })`);
  const stuckWhy = await popup.eval(findingText('export'));
  check('popup: when nothing can be exported, no file is written and Troubleshoot opens with the reason',
    stuck.downloads === 0 && stuck.panel && !!stuckWhy && /possibly-past role/.test(stuckWhy.text),
    JSON.stringify(stuck) + ' ' + JSON.stringify(stuckWhy));
  await popup.shot(join(qaDir, 'e2e-troubleshoot-stuck.png'));
  await popup.eval(closePanel);
  // Put the normal job back for the pages that follow.
  await popup.eval('chrome.storage.local.set(' + JSON.stringify({ job: SEED_JOB }) + ')');
  await popup.reload();
  await sleep(400);

  check('popup: the research job in storage was not altered by exporting',
    same((await popup.eval('chrome.storage.local.get("job").then(v => v.job.results.length)')), 3));

  // ---- a run of pasted profile addresses: the grid never shows one as a company ----
  await popup.eval('chrome.storage.local.set(' + JSON.stringify({ job: PROFILE_JOB }) + ')');
  await popup.reload();
  await sleep(500);
  s = await popup.eval(tableState);
  const profileChrome = await popup.eval(`(() => ({
    done: document.getElementById('doneBanner').textContent.replace(/\\s+/g, ' ').trim(),
    tile: document.getElementById('statItemsKind').textContent,
    notices: [...document.querySelectorAll('#resNotice li')].map(li => li.textContent)
  }))()`);
  check('popup: a profile run is finished as "3 of 3 profiles" and its tile is named for what it counts',
    /Finished — 3 of 3 profiles · 3 people \(0 verified\)/.test(profileChrome.done) && profileChrome.tile === 'Profiles' &&
    !/compan/i.test(profileChrome.done + s.summary + profileChrome.tile),
    JSON.stringify(profileChrome) + '\nsummary: ' + s.summary);
  check('popup: each profile row keeps its address and holds only what was evidenced — a pasted line is never COMPANY_NAME',
    s.rows.length === 3 && s.rows.every(r => same(r, PROFILE_ROWS[r[9]])) && s.rows.every(r => !/linkedin\.com\/in\//.test(r[4])),
    JSON.stringify(s.rows) + '\ncompanies: ' + JSON.stringify(s.rows.map(r => r[4])));
  check('popup: the profile that named no company says so, and the unreadable one says what to do next',
    profileChrome.notices.some(n => /names no current company LeadScout could confirm/.test(n) && n.includes(PROFILE_URLS[1])) &&
    profileChrome.notices.some(n => n.startsWith('The profile page opened but showed no profile details (' + PROFILE_URLS[2] + ')') &&
      /if LinkedIn asks you to sign in, do that, then Refresh all\./.test(n)),
    JSON.stringify(profileChrome.notices));
  const headlineTip = await popup.eval(`(() => {
    const row = [...document.querySelectorAll('.res-table tbody tr')].find(tr => tr.children[0].textContent.trim() === 'Ronak');
    const td = row && row.querySelector('td.ds');
    return td ? td.title : '';
  })()`);
  check('popup: a role picked out of a longer headline shows the full headline on hover',
    headlineTip === "The profile's headline in full: Chief Executive Officer | Board Member | Investor", JSON.stringify(headlineTip));
  await popup.shot(join(qaDir, 'e2e-popup-profiles.png'));
  await popup.eval(HOOKS);
  await popup.eval(click('btnDlCsv'));
  await sleep(400);
  t = await popup.eval('window.__t');
  check('popup: the profile CSV holds exactly the rows on screen, ten cells each',
    t.downloads.length === 1 && profileRowsMatch(s.rows, t.downloads[0]), JSON.stringify(t.downloads));

  // ---- a search narrows the export to the rows in view, and they stay profiles ----
  await popup.eval(typeSearch('resSearch', 'desai'));
  await sleep(300);
  const narrowed = await popup.eval(tableState);
  check('popup: with a search on, the profile rows in view still read like their CSV rows, and no pasted address is a company',
    narrowed.rows.length === 1 && same(narrowed.rows[0], PROFILE_ROWS[PROFILE_URLS[0]]), JSON.stringify(narrowed.rows));
  await popup.eval(click('btnDlCsv'));
  await sleep(400);
  t = await popup.eval('window.__t');
  check('popup: a filtered export of a profile run writes the rows in view, COMPANY_NAME as on screen',
    t.downloads.length === 2 && t.confirms.length === 0 && profileRowsMatch(narrowed.rows, t.downloads[1]), JSON.stringify(t.downloads));
  await popup.eval(typeSearch('resSearch', ''));

  // ---- an estimated address is warned about before it leaves the browser ----
  const guessedJob = JSON.parse(JSON.stringify(PROFILE_JOB));
  guessedJob.results[0].people[0].email = 'ronak.desai@parle.example';
  guessedJob.results[0].people[0].emailStatus = 'estimated — unverified';
  await popup.eval('chrome.storage.local.set(' + JSON.stringify({ job: guessedJob }) + ')');
  await popup.reload();
  await sleep(500);
  await popup.eval(HOOKS);
  await popup.eval('window.__t.confirmAnswer = false');
  await popup.eval(click('btnDlCsv'));
  await sleep(400);
  t = await popup.eval('window.__t');
  check('popup: a file holding an estimated address is not written until the user agrees, and the warning says how many',
    t.downloads.length === 0 && t.confirms.length === 1 &&
    /^1 of the 1 email address in this file is an unverified estimate, made from the name and the company's domain\. Nobody has confirmed it\. Export it anyway\?$/.test(t.confirms[0]),
    JSON.stringify(t));
  await popup.eval('window.__t.confirmAnswer = true');
  await popup.eval(click('btnDlCsv'));
  await sleep(400);
  t = await popup.eval('window.__t');
  check('popup: once agreed, the file is written with the estimate in it',
    t.downloads.length === 1 && t.confirms.length === 2 &&
    parseCsv(t.downloads[0]).slice(1).some(r => r[3] === 'ronak.desai@parle.example'),
    JSON.stringify(t.downloads));
  const marked = await popup.eval(EMAIL_CELLS);
  check('popup: the estimated address alone is marked unverified on screen, with its status on hover',
    marked.length === 1 && marked[0].text === 'ronak.desai@parle.example' &&
    marked[0].cls === 'est-mail est-unverified' && marked[0].tip === 'estimated — unverified', JSON.stringify(marked));
  const emailSwitch = await popup.eval(`(() => { const b = document.getElementById('optEmails');
    return { checked: b.checked, label: b.parentElement.textContent.replace(/\\s+/g, ' ').trim() }; })()`);
  check('popup: estimated emails are off unless the user turns them on, and the switch says what it does',
    emailSwitch.checked === false && /estimates/.test(emailSwitch.label) && /unverified/.test(emailSwitch.label) &&
    /a page published or Hunter\.io lists for that person/.test(emailSwitch.label) && /marked on screen/.test(emailSwitch.label), JSON.stringify(emailSwitch));
  // Put the company job back for the pages that follow.
  await popup.eval('chrome.storage.local.set(' + JSON.stringify({ job: SEED_JOB }) + ')');
  await popup.reload();
  await sleep(400);
  const confirmed = await popup.eval(EMAIL_CELLS);
  check('popup: a confirmed address is shown without the estimate mark',
    confirmed.some(td => td.text === 'jane.doe@acme.io') && !confirmed.some(td => /est-unverified/.test(td.cls)), JSON.stringify(confirmed));
  check('popup: no uncaught page errors', popup.errors.length === 0, popup.errors.join('\n'));
  await popup.close();

  // -------------------------------------------------------- results page ----
  console.log('\n[results page]');
  const results = await openPage('results.html', 1400, 900);
  await results.go('chrome-extension://' + extId + '/results.html');
  await sleep(400);
  s = await results.eval(tableState);
  check('results: no error banner is showing', !s.guard, s.guard);
  check('results: table header is exactly the 10-column contract', same(s.headers, CONTRACT), JSON.stringify(s.headers));
  check('results: every on-screen person row reads exactly like its CSV row',
    s.rows.length === 4 && same(s.rows, EXPECTED_ROWS), JSON.stringify(s.rows));
  check('results: no TSV or full-field export button exists anywhere',
    !s.exportButtons.some(isExtraFormatButton), s.exportButtons.join(','));
  const resultsUnbound = await unboundButtons(results);
  check('results: every button on the page has its handler connected', resultsUnbound.length === 0, resultsUnbound.join(', '));
  await checkLinkedinColumn('results', results);
  await results.shot(join(qaDir, 'e2e-results.png'));

  await results.eval(HOOKS);
  await results.eval(click('btnDlCsv'));
  await sleep(400);
  t = await results.eval('window.__t');
  check('results: Download CSV produces one file', t.downloads.length === 1 && t.filenames.length === 1,
    JSON.stringify(t) + '\ntoast: ' + (await results.eval(tableState)).toast);
  if (t.downloads[0]) await verifyCsv('results download', t.downloads[0], EXPECTED_ROWS);

  await results.eval(click('btnCopyCsv'));
  await sleep(300);
  t = await results.eval('window.__t');
  check('results: Copy CSV puts the CSV on the clipboard', t.clipboard.length === 1,
    'toast: ' + (await results.eval(tableState)).toast);
  if (t.clipboard[0]) await verifyCsv('results copy', t.clipboard[0], EXPECTED_ROWS);

  await results.eval(click('btnTroubleshoot'));
  await sleep(900);
  const resultsPanel = await results.eval(troubleState);
  check('results: Troubleshoot opens and passes the export check on this page too',
    !!resultsPanel && /Everything checks out/.test(resultsPanel.headline) && resultsPanel.findings.includes('export:ok'),
    JSON.stringify(resultsPanel));
  await results.eval(closePanel);

  // ---- the designation list on this page: the same list, the same rule ----
  const rlist = await results.eval(roleList);
  check('results: the designation list is the same as the popup\'s, for the same people',
    !!rlist && same(rlist.entries, roleEntries), JSON.stringify(rlist));
  check('results: choosing "Head of a function" takes', await results.eval(pickRole('resRole', 'head')));
  await sleep(300);
  s = await results.eval(tableState);
  check('results: with "Head of a function" chosen the table holds only Bad Link',
    s.rows.length === 1 && s.rows[0][0] === 'Bad', JSON.stringify(s.rows));
  await results.shot(join(qaDir, 'e2e-results-role.png'));
  await results.eval(click('btnDlCsv'));
  await sleep(400);
  t = await results.eval('window.__t');
  check('results: with the designation chosen, Download CSV writes only that person',
    t.downloads.length === 2 && same(parseCsv(t.downloads[1]).slice(1), [EXPECTED_ROWS[2]]), JSON.stringify(t.filenames));
  await results.eval(click('btnTroubleshoot'));
  await sleep(900);
  const rFinding = await results.eval(findingText('filter'));
  check('results: Troubleshoot names the designation and offers to show everything again',
    !!rFinding && /the designation "Head of a function"/.test(rFinding.text) && rFinding.fix === 'reset-filters',
    JSON.stringify(rFinding));
  await results.eval(`(() => { const b = document.querySelector('#ls-troubleshoot [data-finding="filter"] [data-fix]'); if (b) b.click(); return true; })()`);
  await sleep(1300); // the panel checks again by itself after a fix
  const rAfter = await results.eval(roleList);
  s = await results.eval(tableState);
  check('results: "Show everything again" clears the designation, and the four people are back',
    rAfter.chosen === '' && rAfter.lit === false && s.rows.length === 4, JSON.stringify(rAfter) + ' rows ' + s.rows.length);
  await results.eval(closePanel);

  // ---- the lookup control follows the job in storage, without a reload ----
  // Someone not searched for yet: the control appears and states what a press does.
  const openJob = JSON.parse(JSON.stringify(SEED_JOB));
  delete openJob.results[1].people[0].resolveState;      // Nilesh D Gupta
  await results.eval('chrome.storage.local.set(' + JSON.stringify({ job: { ...openJob, updatedAt: 50 } }) + ')');
  await results.reload();
  await sleep(400);
  let control = await results.eval(findMissingState);
  check('results: "Find missing LinkedIn URLs" appears for a person not searched yet, and states the cap, the pacing and the Bing stop',
    control.button === true && control.disabled === false &&
    /2 people have no LinkedIn URL; 1 of them has not been searched for yet\. Looks this person up on Bing/.test(control.note) &&
    /up to 6 per company per press/.test(control.note) &&
    /about 2 seconds apart/.test(control.note) &&
    /stops if Bing asks for a human check/.test(control.note), JSON.stringify(control));
  await results.shot(join(qaDir, 'e2e-results-find-missing.png'));

  // A lookup in flight: the button is not offered again and the line shows progress.
  const busyJob = JSON.parse(JSON.stringify(openJob));
  busyJob.finding = { total: 1, done: 0 };
  await results.eval('chrome.storage.local.set(' + JSON.stringify({ job: { ...busyJob, updatedAt: 60 } }) + ')');
  await results.reload();
  await sleep(400);
  control = await results.eval(findMissingState);
  check('results: while a lookup runs the control is not offered again and the line shows its progress',
    control.button === false && /Looking up LinkedIn profiles — 0 of 1/.test(control.note), JSON.stringify(control));
  // The worker reports through storage; the open page follows it by itself.
  await results.eval('chrome.storage.local.set(' + JSON.stringify({ job: { ...SEED_JOB, updatedAt: 70 } }) + ')');
  await waitFor(async () => /2 people have no LinkedIn URL/.test((await results.eval(findMissingState)).note), 6000,
    'the page to follow the end of the lookup');
  control = await results.eval(findMissingState);
  check('results: when the lookup ends the open page follows storage by itself',
    control.button === false && /2 people have no LinkedIn URL/.test(control.note), JSON.stringify(control));

  // ---- the same run of pasted profile addresses on this page ----
  // A finished run is read when the page opens; nothing polls for one.
  await results.eval('chrome.storage.local.set(' + JSON.stringify({ job: PROFILE_JOB }) + ')');
  await results.reload();
  await sleep(500);
  s = await results.eval(tableState);
  const resultsNotices = await results.eval(`[...document.querySelectorAll('#resNotice li')].map(li => li.textContent)`);
  check('results: a profile run is summarised as people and profiles, never as companies, and each row reads like its CSV row',
    s.rows.length === 3 && s.rows.every(r => same(r, PROFILE_ROWS[r[9]])) && /^3 people · 0 verified · 3 profiles$/.test(s.summary),
    JSON.stringify(s.rows) + '\nsummary: ' + s.summary);
  check('results: the profile without a company and the unreadable one each say why, with the next step',
    resultsNotices.some(n => /names no current company LeadScout could confirm/.test(n) && n.includes(PROFILE_URLS[1])) &&
    resultsNotices.some(n => n.startsWith('The profile page opened but showed no profile details (' + PROFILE_URLS[2] + ')') &&
      /if LinkedIn asks you to sign in, do that, then Refresh all\./.test(n)),
    JSON.stringify(resultsNotices));
  const resultsHeadlineTip = await results.eval(`(() => {
    const row = [...document.querySelectorAll('.res-table tbody tr')].find(tr => tr.children[0].textContent.trim() === 'Ronak');
    const td = row && row.querySelector('td.ds');
    return td ? td.title : '';
  })()`);
  check('results: a role picked out of a longer headline shows the full headline on hover',
    resultsHeadlineTip === "The profile's headline in full: Chief Executive Officer | Board Member | Investor", JSON.stringify(resultsHeadlineTip));
  await results.shot(join(qaDir, 'e2e-results-profiles.png'));
  await results.eval(HOOKS);
  await results.eval(click('btnDlCsv'));
  await sleep(400);
  t = await results.eval('window.__t');
  check('results: the profile CSV holds exactly the rows on screen, and no pasted address sits in COMPANY_NAME',
    t.downloads.length === 1 && profileRowsMatch(s.rows, t.downloads[0]), JSON.stringify(t.downloads));

  // ---- a designation narrows the export to the rows in view, and they stay profiles ----
  await results.eval(pickRole('resRole', 'c-level'));
  await sleep(300);
  const narrowedResults = await results.eval(tableState);
  check('results: with a designation chosen, the profile row in view reads like its CSV row and names the employer, not the address',
    narrowedResults.rows.length === 1 && same(narrowedResults.rows[0], PROFILE_ROWS[PROFILE_URLS[0]]), JSON.stringify(narrowedResults.rows));
  await results.eval(click('btnDlCsv'));
  await sleep(400);
  t = await results.eval('window.__t');
  check('results: a filtered export of a profile run writes the rows in view, COMPANY_NAME as on screen',
    t.downloads.length === 2 && t.confirms.length === 0 && profileRowsMatch(narrowedResults.rows, t.downloads[1]), JSON.stringify(t.downloads));

  // ---- an estimated address is warned about before it is copied ----
  const guessedResults = JSON.parse(JSON.stringify(PROFILE_JOB));
  guessedResults.results[0].people[0].email = 'ronak.desai@parle.example';
  guessedResults.results[0].people[0].emailStatus = 'estimated — unverified';
  await results.eval('chrome.storage.local.set(' + JSON.stringify({ job: guessedResults }) + ')');
  await results.reload();
  await sleep(500);
  await results.eval(HOOKS);
  await results.eval('window.__t.confirmAnswer = false');
  await results.eval(click('btnCopyCsv'));
  await sleep(300);
  t = await results.eval('window.__t');
  check('results: a copy holding an estimated address is not made until the user agrees, and the warning says how many',
    t.clipboard.length === 0 && t.confirms.length === 1 &&
    /^1 of the 1 email address in this file is an unverified estimate, made from the name and the company's domain\. Nobody has confirmed it\. Export it anyway\?$/.test(t.confirms[0]),
    JSON.stringify(t));
  await results.eval('window.__t.confirmAnswer = true');
  await results.eval(click('btnCopyCsv'));
  await sleep(300);
  t = await results.eval('window.__t');
  check('results: once agreed, the copy is made with the estimate in it',
    t.clipboard.length === 1 && t.confirms.length === 2 &&
    parseCsv(t.clipboard[0]).slice(1).some(r => r[3] === 'ronak.desai@parle.example'),
    JSON.stringify(t.clipboard));
  const markedResults = await results.eval(EMAIL_CELLS);
  check('results: the estimated address alone is marked unverified on screen, with its status on hover',
    markedResults.length === 1 && markedResults[0].text === 'ronak.desai@parle.example' &&
    markedResults[0].cls === 'est-mail est-unverified' && markedResults[0].tip === 'estimated — unverified', JSON.stringify(markedResults));

  check('results: no uncaught page errors', results.errors.length === 0, results.errors.join('\n'));
  await results.close();

  // ------------------------------------------------- profile search key ----
  // The lookup through a saved key, in the real browser: the real button, the
  // real service worker and its real fetch(). Only the search API's answer on
  // the network is substituted, in Serper's documented shape.
  console.log('\n[profile search key]');
  const api = await standInForSearchApi(extId, serperBody);
  const keyPage = await openPage('results.html', 1400, 900);
  await keyPage.go('chrome-extension://' + extId + '/results.html');
  await keyPage.eval('chrome.storage.local.set(' + JSON.stringify({ settings: keySettings('e2e-key'), job: KEY_JOB }) + ')');
  await keyPage.reload();
  await sleep(400);
  // Wake the worker, then stand in for the API it will call.
  await keyPage.eval('chrome.runtime.sendMessage({ type: "ping" }).then(() => true)');
  await sleep(300);
  await api.attach();

  const keyControl = await keyPage.eval(findMissingState);
  check('key: "Find missing LinkedIn URLs" is offered for two people not searched yet',
    keyControl.button === true && /2 people have no LinkedIn URL yet\./.test(keyControl.note) &&
    /up through Serper — up to 6 per company per press/.test(keyControl.note), JSON.stringify(keyControl));
  const bingTabsBefore = await keyPage.eval('chrome.tabs.query({ url: "https://www.bing.com/*" }).then(t => t.length)');
  await keyPage.eval(click('btnFindMissing'));
  let looked = '';
  try {
    looked = await waitFor(async () => {
      const state = await keyPage.eval(personState('Arun'));
      return state && state.resolveState ? state : '';
    }, 25000, 'the lookup through the key');
  } catch (e) {
    // Say where it stopped, so a failure here is a finding and not a guess.
    const jobNow = await keyPage.eval('chrome.storage.local.get("job").then(v => v.job)');
    const tabsNow = await keyPage.eval('chrome.tabs.query({}).then(t => t.map(x => String(x.url || "").slice(0, 90)))');
    check('key: the lookup through the key finished', false, e.message +
      '\nAPI calls: ' + JSON.stringify(api.calls.map(c => [c.method, c.url, c.body])) +
      '\nAPI errors: ' + JSON.stringify(api.errors) +
      '\njob: ' + JSON.stringify({ finding: jobNow.finding, attention: jobNow.attention, searchKeyError: jobNow.searchKeyError,
        people: (jobNow.results[0].people || []).map(p => [p.name, p.resolveState, p.url]) }) +
      '\ntabs: ' + JSON.stringify(tabsNow));
    await keyPage.close();
    throw e;
  }
  await sleep(600);

  check('key: the worker asked the search API itself, once per query, with the saved key in a header',
    api.calls.length === 3 &&
    api.calls.every(c => c.url === 'https://google.serper.dev/search' && c.method === 'POST' &&
      Object.entries(c.headers).some(([k, v]) => k.toLowerCase() === 'x-api-key' && v === 'e2e-key')) &&
    same(api.calls.map(c => c.body.q), [
      'site:linkedin.com/in "Rhea Malhotra"', 'site:linkedin.com/in "Arun Nair"',
      'site:linkedin.com/in "Arun Nair" Meridian Industries'
    ]),
    JSON.stringify(api.calls.map(c => [c.method, c.url, c.body])));
  const bingTabsAfter = await keyPage.eval('chrome.tabs.query({ url: "https://www.bing.com/*" }).then(t => t.length)');
  check('key: Bing was not asked — no search tab was opened for the lookup', bingTabsAfter === bingTabsBefore,
    bingTabsBefore + ' → ' + bingTabsAfter + ' Bing tabs');
  const rhea = await keyPage.eval(personState('Rhea'));
  check('key: the worker kept the profile that names this person at this company, not the same-name stranger',
    same([rhea.url, rhea.resolveState, rhea.foundBy, rhea.searchedBy],
      [RHEA_PROFILE, 'auto', 'serper', 'serper']), JSON.stringify(rhea));
  check('key: an honest empty answer is kept as that, from the index that gave it',
    same([looked.url, looked.resolveState, looked.searchedBy], ['', 'empty', 'serper']), JSON.stringify(looked));

  const cells = await keyPage.eval(linkedinCells);
  const byName = Object.fromEntries(cells.map(c => [c.name, c]));
  const rheaCell = byName['Rhea Malhotra'];
  check('key: the cell holds that address as a real link, and its tooltip says where it came from',
    !!rheaCell && rheaCell.hasLink && rheaCell.href === RHEA_PROFILE && rheaCell.text === RHEA_PROFILE &&
    (await keyPage.eval(linkedinLinkTitle('Rhea'))) === 'Found by a profile search through Serper', JSON.stringify(rheaCell));
  const arunCell = byName['Arun Nair'];
  check('key: the person not in that index stays an empty cell whose tooltip names the index that was asked',
    !!arunCell && !arunCell.hasLink && arunCell.text === '' &&
    /Searched for this name through Serper: Serper has no results for it at all/.test(arunCell.title), JSON.stringify(arunCell));
  const after = await keyPage.eval(tableState);
  check('key: the toast reports the real outcome of the press', /Looked up 2 people: found 1 profile\./.test(after.toast), after.toast);
  await keyPage.shot(join(qaDir, 'e2e-key-results.png'));

  await keyPage.eval(HOOKS);
  await keyPage.eval(click('btnDlCsv'));
  await sleep(400);
  t = await keyPage.eval('window.__t');
  if (t.downloads[0]) {
    const table = parseCsv(t.downloads[0]);
    const rowOf = (first) => table.slice(1).find(r => r[0] === first);
    check('key: the CSV holds exactly the address on screen, and an empty last cell for the person not found',
      same(table[0], CONTRACT) && table.slice(1).length === 2 && rowOf('Rhea')[9] === RHEA_PROFILE && rowOf('Arun')[9] === '',
      JSON.stringify(table.slice(1)));
  } else check('key: Download CSV produces a file', false, 'no download');

  // Troubleshoot knows the key is there and working.
  await keyPage.eval(click('btnTroubleshoot'));
  await sleep(900);
  const keyDiag = await keyPage.eval(troubleState);
  const keyFinding = await keyPage.eval(findingText('setting-search'));
  check('key: Troubleshoot notes the saved, working key and no longer suggests one',
    !!keyDiag && keyDiag.findings.includes('setting-search:info') && !!keyFinding &&
    /Profile search: Serper \(key saved\)/.test(keyFinding.text) && keyFinding.fix === null,
    JSON.stringify(keyDiag) + ' ' + JSON.stringify(keyFinding));
  await keyPage.eval(closePanel);
  check('key: no uncaught page errors', keyPage.errors.length === 0, keyPage.errors.join('\n'));
  await keyPage.close();

  // ---- the real Settings: the key's row, the provider, and "Test profile search"
  const keyPopup = await openPage('popup.html', 470, 760);
  await keyPopup.go('chrome-extension://' + extId + '/popup.html');
  await sleep(400);
  await keyPopup.eval(click('btnSettings'));
  await sleep(300);
  const vault = await keyPopup.eval(`(() => ({
    provider: document.getElementById('setSearchProvider').value,
    serperKey: document.getElementById('setKeySerper').value,
    serperStatus: document.getElementById('keyStatusSerper').textContent,
    braveStatus: document.getElementById('keyStatusBrave').textContent,
    open: !document.getElementById('settingsModal').classList.contains('hidden')
  }))()`);
  check('key: Settings holds the Serper key in its own vault row, with its status, used for the chosen provider',
    vault && vault.open && same([vault.provider, vault.serperKey, vault.serperStatus, vault.braveStatus],
      ['serper', 'e2e-key', 'saved · no expiry', 'not saved']), JSON.stringify(vault));
  const keyPopupUnbound = await unboundButtons(keyPopup);
  check('key: every button in Settings has its handler connected, the new Test button included',
    keyPopupUnbound.length === 0, keyPopupUnbound.join(', '));

  await keyPopup.eval('chrome.runtime.sendMessage({ type: "ping" }).then(() => true)');
  await sleep(300);
  await api.attach();
  const testLine = () => keyPopup.eval("document.getElementById('searchTestResult').textContent");
  await keyPopup.eval(click('btnTestSearch'));
  const tested = await waitFor(async () => (/^[✓✗]/.test(await testLine()) ? (await testLine()) : ''), 15000, 'the test of the key');
  check('key: "Test profile search" sends one real query and reports that the key answers',
    tested === '✓ OK — Serper returned 1 LinkedIn profile for site:linkedin.com/in "Satya Nadella"' &&
    api.calls[api.calls.length - 1].body.q === 'site:linkedin.com/in "Satya Nadella"', tested);
  // A picture of the new section, for the README and for a quick look.
  await keyPopup.eval("document.getElementById('profileSearchHead').scrollIntoView({ block: 'start' })");
  await sleep(300);
  await keyPopup.eval("(() => { const el = document.getElementById('searchTestResult'); el.className = 'test-result'; el.textContent = ''; return true; })()");
  await keyPopup.shot(join(qaDir, 'e2e-key-settings-search.png'));
  await keyPopup.eval("document.getElementById('setKeySerper').scrollIntoView({ block: 'center' })");
  await sleep(300);
  await keyPopup.shot(join(qaDir, 'e2e-key-settings-keys.png'));

  // The same button reports a key the service does not accept.
  api.status = 403;
  await keyPopup.eval(click('btnTestSearch'));
  const rejected = await waitFor(async () => (/^✗/.test(await testLine()) ? (await testLine()) : ''), 15000, 'the rejected key');
  check('key: a key the service does not accept is reported as exactly that',
    rejected === '✗ Serper did not accept the key. Check it in Settings.', rejected);
  api.status = 200;

  // Troubleshoot's "Open Settings" lands on the profile search section, from the results page.
  await keyPopup.eval('chrome.storage.local.set(' + JSON.stringify({ settings: keySettings('') }) + ')');
  await keyPopup.close();
  const noKeyPage = await openPage('results.html', 1400, 900);
  await noKeyPage.go('chrome-extension://' + extId + '/results.html');
  await noKeyPage.eval('chrome.storage.local.set(' + JSON.stringify({ job: KEY_JOB }) + ')');
  await noKeyPage.reload();
  await sleep(400);
  await noKeyPage.eval(click('btnTroubleshoot'));
  await sleep(900);
  const noKeyDiag = await noKeyPage.eval(troubleState);
  check('key: with no key saved and people without an address, Troubleshoot says the lookup depends on Bing alone and offers Settings',
    !!noKeyDiag && noKeyDiag.findings.includes('setting-search:info') && noKeyDiag.fixes.includes('open-settings'),
    JSON.stringify(noKeyDiag));
  await noKeyPage.eval(`(() => { const b = document.querySelector('#ls-troubleshoot [data-finding="setting-search"] [data-fix]'); if (b) b.click(); return !!b; })()`);
  const settingsTab = await waitFor(async () => {
    const { targetInfos } = await browser.send('Target.getTargets');
    const hit = targetInfos.find(tg => tg.type === 'page' && tg.url.endsWith('/popup.html#search'));
    return hit ? hit : '';
  }, 8000, 'the Settings page to open');
  check('key: the "Open Settings" fix opens the popup at its hash for the profile search', !!settingsTab, 'no popup.html#search page appeared');
  if (settingsTab) {
    const { sessionId: sid } = await browser.send('Target.attachToTarget', { targetId: settingsTab.targetId, flatten: true });
    const opened = await waitFor(async () => {
      const r = await browser.send('Runtime.evaluate', { returnByValue: true, expression:
        "(() => { const m = document.getElementById('settingsModal'); return m && !m.classList.contains('hidden') ? " +
        "{ vault: document.getElementById('keyVault').open, provider: document.getElementById('setSearchProvider').value } : ''; })()" }, sid);
      return r && r.result && r.result.value;
    }, 8000, 'Settings to open at the profile search');
    check('key: that page has Settings open, the key vault unfolded and the profile search chosen',
      !!opened && opened.vault === true && opened.provider === 'serper', JSON.stringify(opened));
    await browser.send('Target.closeTarget', { targetId: settingsTab.targetId });
  }
  await noKeyPage.close();

  // ---------------------------------------------------------- side panel ----
  console.log('\n[side panel]');
  const panel = await openPage('sidepanel.html', 900, 700);
  await panel.go('chrome-extension://' + extId + '/sidepanel.html');
  await panel.eval('chrome.storage.local.set(' + JSON.stringify({ 'workspace.rows': SEED_ROWS }) + ')');
  await panel.reload();
  await sleep(400);
  const panelState = await panel.eval(`(() => {
    const cell = (el) => el.textContent.replace(/\\s+/g, ' ').trim();
    return {
      guard: (document.getElementById('ls-guard-banner') || {}).textContent || '',
      headers: [...document.querySelectorAll('thead th')].map(cell),
      rowWidths: [...document.querySelectorAll('tbody tr')].map(tr => tr.children.length),
      buttons: [...document.querySelectorAll('button')].filter(b => b.id).map(b => b.id)
    };
  })()`);
  check('side panel: no error banner is showing', !panelState.guard, panelState.guard);
  check('side panel: table header is exactly the 10-column contract', same(panelState.headers, CONTRACT),
    JSON.stringify(panelState.headers));
  check('side panel: every row has exactly 10 cells — no actions column',
    panelState.rowWidths.length === 2 && panelState.rowWidths.every(n => n === CONTRACT.length),
    JSON.stringify(panelState.rowWidths));
  check('side panel: no TSV button exists', !panelState.buttons.some(id => /tsv/i.test(id)), panelState.buttons.join(', '));
  await panel.shot(join(qaDir, 'e2e-sidepanel.png'));

  await panel.eval(HOOKS);
  await panel.eval(click('btnCsv'));
  await sleep(400);
  t = await panel.eval('window.__t');
  check('side panel: CSV produces one file', t.downloads.length === 1 && /\.csv$/.test(t.filenames[0] || ''),
    JSON.stringify(t) + '\ntoast: ' + (await panel.eval('document.getElementById("toast").textContent')));
  if (t.downloads[0]) await verifyCsv('side panel download', t.downloads[0], EXPECTED_WORKSPACE_ROWS);

  // ---- the designation list in the workspace: rows on screen, and the CSV, follow it ----
  const plist = await panel.eval(roleList);
  check('side panel: the designation list offers the roles in the workspace rows',
    !!plist && same(plist.entries, ['All designations (2)', 'C-level: Any C-level (1) | CTO (1)', 'Leadership: Head of a function (1)']),
    JSON.stringify(plist));
  check('side panel: choosing "CTO" takes', await panel.eval(pickRole('role', 'cto')));
  await sleep(300);
  const prows = await panel.eval(`(() => ({ names: [...document.querySelectorAll('tbody tr')].map(tr => tr.children[0].textContent.trim()),
    lit: document.getElementById('role').classList.contains('on') }))()`);
  check('side panel: with "CTO" chosen only Asha Shah is on screen, and the list is lit',
    same(prows, { names: ['Asha'], lit: true }), JSON.stringify(prows));
  await panel.shot(join(qaDir, 'e2e-sidepanel-role.png'));
  await panel.eval(click('btnCsv'));
  await sleep(400);
  t = await panel.eval('window.__t');
  check('side panel: the CSV follows the designation',
    t.downloads.length === 2 && same(parseCsv(t.downloads[1]).slice(1), [EXPECTED_WORKSPACE_ROWS[0]]), JSON.stringify(t.filenames));
  // Together with the filter box it can leave nobody; that is said, with the way back.
  await panel.eval(typeSearch('search', 'lupin'));
  await sleep(300);
  const pnone = await panel.eval(`(() => { const e = document.getElementById('empty');
    return { rows: document.querySelectorAll('tbody tr').length, shown: e.style.display !== 'none',
      text: e.textContent.replace(/\\s+/g, ' ').trim() }; })()`);
  check('side panel: when the designation and the filter box leave nobody, it says so and how to get back',
    pnone.rows === 0 && pnone.shown && /Choose "All designations" and clear the filter box to see all 2 rows\./.test(pnone.text),
    JSON.stringify(pnone));
  await panel.eval(click('btnTroubleshoot'));
  await sleep(900);
  const pFinding = await panel.eval(findingText('filter'));
  check('side panel: Troubleshoot names the filter box and the designation',
    !!pFinding && /the search "lupin" and the designation "CTO"/.test(pFinding.text) && pFinding.fix === 'reset-filters',
    JSON.stringify(pFinding));
  await panel.eval(`(() => { const b = document.querySelector('#ls-troubleshoot [data-finding="filter"] [data-fix]'); if (b) b.click(); return true; })()`);
  await sleep(1300); // the panel checks again by itself after a fix
  const pAfter = await panel.eval(`(() => ({ rows: document.querySelectorAll('tbody tr').length,
    chosen: document.getElementById('role').value, q: document.getElementById('search').value }))()`);
  check('side panel: "Show everything again" clears the designation and the filter box',
    same(pAfter, { rows: 2, chosen: '', q: '' }), JSON.stringify(pAfter));
  await panel.eval(closePanel);

  // Deleting a row must still work now that there is no actions column.
  await panel.eval(`(() => { const b = document.querySelector('tbody tr .rowdel'); if (!b) return false; b.click(); return true; })()`);
  await sleep(300);
  const afterDelete = await panel.eval('document.querySelectorAll("tbody tr").length');
  check('side panel: a row can still be deleted from inside the last cell', afterDelete === 1, afterDelete + ' rows left');

  const panelUnbound = await unboundButtons(panel);
  check('side panel: every button on the page has its handler connected', panelUnbound.length === 0, panelUnbound.join(', '));
  await panel.eval(click('btnTroubleshoot'));
  await sleep(900);
  const panelDiag = await panel.eval(troubleState);
  check('side panel: Troubleshoot opens and checks the workspace export',
    !!panelDiag && panelDiag.findings.includes('export:ok'), JSON.stringify(panelDiag));
  check('side panel: no uncaught page errors', panel.errors.length === 0, panel.errors.join('\n'));
  await panel.close();

  // ------------------------------------------------------- README pictures ----
  // The real pages with the fictional job, for README. Off unless asked for:
  //   $env:E2E_SHOTS=1; powershell -ExecutionPolicy Bypass -File tools\e2e.ps1
  if (process.env.E2E_SHOTS) {
    console.log('\n[README pictures]');
    const screens = join(import.meta.dirname, '..', 'assets', 'screens');
    mkdirSync(screens, { recursive: true });
    const JPEG = { format: 'jpeg', quality: 90 };
    const written = [];
    const picture = async (page, name) => {
      const file = join(screens, name + '.jpg');
      await page.shot(file, JPEG);
      written.push(name + '.jpg  ' + Math.round(statSync(file).size / 1024) + ' KB');
    };
    // A capture without the scrollbar, which the picture's edge would cut.
    const hideScrollbars = (page, extra = '') => page.eval(`(() => {
      const s = document.createElement('style');
      s.textContent = '::-webkit-scrollbar{display:none!important}*{scrollbar-width:none!important}' + ${JSON.stringify(extra)};
      document.head.appendChild(s); return true; })()`);
    const settle = async (page, ms = 1000) => { await sleep(ms); await page.eval('document.fonts.ready.then(() => true)'); await sleep(200); };

    // The popup is as tall as its content in the picture, so the Start button is whole.
    const popupPage = await openPage('popup.html', 470, 664, 2);
    await popupPage.go('chrome-extension://' + extId + '/popup.html');
    await popupPage.eval('chrome.storage.local.clear().then(() => chrome.storage.local.set(' + JSON.stringify({ job: DEMO_JOB }) + '))');
    await popupPage.reload();
    await hideScrollbars(popupPage, 'body{max-height:none!important;overflow:hidden!important}');
    await settle(popupPage);
    await popupPage.eval(`(() => { const ta = document.getElementById('companyInput');
      ta.value = ${JSON.stringify('https://www.linkedin.com/company/acme-corp/\nmeridian industries\nnorthwindlabs.io')};
      ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await settle(popupPage, 400);
    await picture(popupPage, 'popup');
    await popupPage.close();

    const popupResultsPage = await openPage('popup.html', 470, 600, 2);
    await popupResultsPage.go('chrome-extension://' + extId + '/popup.html');
    await hideScrollbars(popupResultsPage);
    await settle(popupResultsPage, 700);
    await popupResultsPage.eval("document.getElementById('cardResults').scrollIntoView({ block: 'start' })");
    await settle(popupResultsPage, 500);
    await picture(popupResultsPage, 'popup-results');
    await popupResultsPage.close();

    const resultsPage = await openPage('results.html', 1280, 940, 2);
    await resultsPage.go('chrome-extension://' + extId + '/results.html');
    await hideScrollbars(resultsPage);
    await settle(resultsPage);
    // What is below the card is empty page: both pictures are cut to the card.
    const cardClip = () => resultsPage.eval(`(() => {
      const c = document.querySelector('.results-main .card').getBoundingClientRect();
      return { x: 0, y: 0, width: 1280, height: Math.ceil(c.bottom + 24), scale: 1 };
    })()`);
    const cardPicture = async (name) => {
      const file = join(screens, name + '.jpg');
      await resultsPage.shot(file, { ...JPEG, clip: await cardClip() });
      written.push(name + '.jpg  ' + Math.round(statSync(file).size / 1024) + ' KB');
    };
    await cardPicture('results');
    await resultsPage.eval(pickRole('resRole', 'cto'));
    await settle(resultsPage, 500);
    await cardPicture('results-cto');
    await resultsPage.eval(pickRole('resRole', ''));
    await resultsPage.eval(click('btnTroubleshoot'));
    await settle(resultsPage, 1300);
    await picture(resultsPage, 'troubleshoot');
    await resultsPage.close();

    // The profile-search section of Settings, cut to the section.
    const settingsPage = await openPage('popup.html', 470, 760, 2);
    await settingsPage.go('chrome-extension://' + extId + '/popup.html#search');
    await hideScrollbars(settingsPage);
    await settle(settingsPage, 1300);
    const section = await settingsPage.eval(`(() => {
      const head = document.getElementById('profileSearchHead').getBoundingClientRect();
      const test = document.getElementById('btnTestSearch').getBoundingClientRect();
      return { x: 0, y: Math.max(0, Math.floor(head.top) - 22), width: 470, height: Math.ceil(test.bottom - head.top + 30), scale: 1 };
    })()`);
    const settingsFile = join(screens, 'settings-search.jpg');
    await settingsPage.shot(settingsFile, { ...JPEG, clip: section });
    written.push('settings-search.jpg  ' + Math.round(statSync(settingsFile).size / 1024) + ' KB');
    await settingsPage.close();

    // Ten fixed columns, 1216 px of table: the picture has to be that wide.
    const workspacePage = await openPage('sidepanel.html', 1260, 470, 2);
    await workspacePage.go('chrome-extension://' + extId + '/sidepanel.html');
    await workspacePage.eval('chrome.storage.local.set(' + JSON.stringify({ 'workspace.rows': DEMO_ROWS }) + ')');
    await workspacePage.reload();
    await hideScrollbars(workspacePage);
    await settle(workspacePage);
    await picture(workspacePage, 'workspace');
    await workspacePage.close();

    for (const line of written) console.log('  ' + line);
    check('README pictures were written', written.length === 7, written.join('; '));
  }
} catch (e) {
  check('the run completed without a harness error', false, e && e.message);
} finally {
  browser.close();
}

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
