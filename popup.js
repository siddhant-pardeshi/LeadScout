// LeadScout — popup controller (part 1: helpers, state, progress)

import { DEFAULT_SETTINGS, parseCompanyInput, describeInputIssues, companyNotices, inputSummary, batchLabel, buildCSV, exportRowCount, fmtEta, exportablePeople, CRM_EXPORT_HEADERS,
  crmRowCells, regroupForExport, unverifiedEmailNote, isEstimatedEmail, blankProfileReason, foundByLabel,
  findMissingView, findMissingNote, findMissingOutcome, lookupSummaryText, lookupTitleText } from './lib/parse.js';
import { KEY_PROVIDERS, KEY_LABELS, normalizeKeyMeta, keyStatus, fmtDate, localDateStr, isDateStr } from './lib/keys.js';
import { activeSearchProvider, SEARCH_PROVIDERS } from './lib/search.js';
import { rowMatches, roleLabel, noMatchNote } from './lib/designations.js';
import { fillRoleSelect } from './lib/role-select.js';
import { extensionContextOk, extensionsUrl } from './lib/platform.js';
import { extractLinkedInCompany } from './lib/extract.js';
import { openTroubleshoot, closeTroubleshoot } from './lib/troubleshoot.js';

import { installGuard, on, onInput, onChange, missingBindings } from './lib/ui-guard.js';
installGuard('popup');
const $ = (id) => document.getElementById(id);
const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const keyInputId = (p) => 'setKey' + cap(p);
const keyExpId = (p) => 'setExp' + cap(p);
const keyStatusId = (p) => 'keyStatus' + cap(p);
// The search providers the profile lookup can use; "bing" is the no-key choice.
const SEARCH_PROVIDER_IDS = Object.keys(SEARCH_PROVIDERS);

let settings = { ...DEFAULT_SETTINGS, keys: { ...DEFAULT_SETTINGS.keys } };
let job = null;
const ui = { filter: 'all', search: '', role: '', pollTimer: null };
const clearArm = { provider: '', timer: null };

function toast(msg, ms = 1800) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.add('hidden'), ms);
}

function flashButton(id) {
  const b = $(id);
  if (!b) return;
  b.classList.remove('flash');
  void b.offsetWidth; // restart the animation
  b.classList.add('flash');
  setTimeout(() => b.classList.remove('flash'), 650);
}

function sendMsg(msg) {
  return new Promise((resolve) => {
    try {
      chrome.runtime.sendMessage(msg, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
        } else {
          resolve(res || { ok: false, error: 'no response' });
        }
      });
    } catch (e) {
      resolve({ ok: false, error: String(e.message || e) });
    }
  });
}

// v1.4.1: the service worker may still be registering right after the
// extension loads/reloads — one retry turns that race into a clean success.
const SW_COLD_RE = /receiving end does not exist|could not establish connection|message port closed/i;
async function sendMsgRetry(msg) {
  const first = await sendMsg(msg);
  if (first.ok || !SW_COLD_RE.test(String(first.error || ''))) return first;
  await new Promise(r => setTimeout(r, 700));
  return sendMsg(msg);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) +
    '-' + p(d.getHours()) + p(d.getMinutes());
}

function download(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function loadState() {
  const st = await chrome.storage.local.get(['settings', 'job']);
  if (st.settings) {
    settings = { ...DEFAULT_SETTINGS, ...st.settings,
      keys: { ...DEFAULT_SETTINGS.keys, ...(st.settings.keys || {}) },
      keyMeta: normalizeKeyMeta(st.settings.keyMeta) };
  }
  job = st.job || null;
}

function startPolling() {
  if (ui.pollTimer) return;
  ui.pollTimer = setInterval(refresh, 800);
}

function stopPolling() {
  if (ui.pollTimer) { clearInterval(ui.pollTimer); ui.pollTimer = null; }
}

async function refresh() {
  const st = await chrome.storage.local.get(['job']);
  job = st.job || job;
  renderProgress();
  renderResults(false);
  // Keep following while research runs, is paused, or a profile lookup is in flight.
  if (!job || (!job.running && !job.paused && !job.finding)) stopPolling();
}

function applyTheme() {
  document.documentElement.dataset.theme = settings.theme || 'dark';
}

// What the box holds right now: the companies that will be researched, and the
// lines that will not — listed under the box, never silently dropped.
const DEPTH_LABEL = { quick: 'Quick', standard: 'Standard', deep: 'Deep' };
const DEPTH_TIME = { quick: '≈ 10 s', standard: '≈ 15–25 s', deep: '≈ 25–40 s' };

function updateAdvNote() {
  const mode = $('optMode').value;
  const prov = $('optProvider').value;
  const note = $('advNote');
  if (note) note.textContent = (DEPTH_LABEL[mode] || 'Standard') + ' depth · AI enrichment ' + (prov === 'none' ? 'off' : prov);
  const hint = $('startHint');
  if (hint) {
    hint.textContent = (DEPTH_LABEL[mode] || 'Standard') + ' ' + (DEPTH_TIME[mode] || DEPTH_TIME.standard) +
      ' per company · Ctrl+Enter starts. Keep this browser window open.';
  }
}

const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
function countText(s) {
  const parts = [];
  if (s.companies) parts.push(plural(s.companies, 'company', 'companies'));
  if (s.profiles) parts.push(plural(s.profiles, 'profile', 'profiles'));
  return parts.join(' \u00B7 ') || '0 companies';
}
/** The one action, named for what the list holds: companies, profiles, or both. */
function startLabel(s) {
  if (s.profiles && s.companies) return '\u25B6\u00A0Research & enrich \u2014 ' + countText(s);
  if (s.profiles) return '\u25B6\u00A0Enrich ' + countText(s);
  return '\u25B6\u00A0Start research' + (s.companies ? ' \u2014 ' + countText(s) : '');
}

function updateInputCount() {
  const parsed = parseCompanyInput($('companyInput').value);
  const summary = inputSummary(parsed);
  const n = parsed.items.length;
  $('inputCount').textContent = countText(summary);
  const issues = describeInputIssues(parsed);
  const box = $('inputIssues');
  box.replaceChildren(...issues.map(text => {
    const p = document.createElement('p');
    p.textContent = text;
    return p;
  }));
  box.classList.toggle('hidden', !issues.length);
  const start = $('btnStart');
  start.disabled = n === 0;
  start.textContent = startLabel(summary);
  start.title = n ? '' : 'Paste at least one company name, a LinkedIn company page or a person\'s profile address';
  updateAdvNote();
  return parsed;
}

function currentProviderKeyReady() {
  const prov = $('optProvider').value;
  if (prov === 'none') return { ready: true };
  if (prov === 'custom') {
    if (settings.customBase && settings.keys && settings.keys.custom) return { ready: true };
    return {
      ready: false,
      hint: 'Custom endpoint needs both a base URL and an API key — add them in Settings (gear icon).'
    };
  }
  const key = (settings.keys && settings.keys[prov]) || '';
  if (key) return { ready: true };
  return {
    ready: false,
    hint: 'No ' + prov + ' API key saved yet — add one in Settings (gear icon), or pick "None (Bing only)".'
  };
}

// ---------------------------------------------------- progress rendering ----

function renderProgress() {
  if (!job) return;
  const hasActivity = job.running || job.paused || (job.queue && job.queue.length);
  const card = $('cardProgress');
  card.classList.toggle('hidden', !hasActivity);
  if (!hasActivity) return;

  const total = job.queue ? job.queue.length : 0;
  const done = (job.queue || []).filter(q => q.status === 'done' || q.status === 'failed').length;
  $('progCount').textContent = done + ' / ' + total;
  $('progBar').style.width = (total ? Math.round((done / total) * 100) : 0) + '%';

  let label = 'Idle';
  if (job.attention) label = 'Needs attention';
  else if (job.paused) label = 'Paused';
  else if (job.running) {
    const cur = (job.queue || [])[job.cursor];
    label = cur && cur.status === 'working'
      ? (cur.type === 'profile'
        ? 'Reading profile: ' + String(cur.url || cur.input || '').replace(/^https?:\/\/(?:www\.)?linkedin\.com\//i, '')
        : 'Researching: ' + (cur.name || cur.input))
      : 'Working\u2026';
  } else if (job.finishedAt) label = 'Finished';
  $('progLabel').textContent = label;

  const remaining = Math.max(0, total - done);
  const etaSec = job.perCompanyMs ? (remaining * job.perCompanyMs) / 1000 : 0;
  $('progEta').textContent = (job.running && remaining > 0)
    ? ('ETA ' + fmtEta(etaSec)) : 'ETA —';

  // live stat tiles — "people" counts exactly those the CSV will contain
  let peopleN = 0, verifiedN = 0;
  for (const c of (job.results || [])) {
    for (const p of exportablePeople(c)) {
      peopleN++;
      if (p.urlVerified) verifiedN++;
    }
  }
  $('statPeople').textContent = String(peopleN);
  $('statVerified').textContent = String(verifiedN);
  // The third tile counts finished queue items and is named for what they are:
  // a pasted profile address is not a company.
  $('statCompanies').textContent = String(done);
  const kindTile = $('statItemsKind');
  if (kindTile) kindTile.textContent = { companies: 'Companies', profiles: 'Profiles', items: 'Items' }[batchLabel(job.queue)];
  $('statRemaining').textContent = String(remaining);

  const banner = $('attentionBanner');
  if (job.attention) {
    banner.textContent = '⚠ ' + job.attention;
    banner.classList.remove('hidden');
  } else {
    banner.classList.add('hidden');
  }

  const doneB = $('doneBanner');
  if (!job.running && !job.paused && job.finishedAt && total > 0) {
    doneB.textContent = '✓ Finished — ' + done + ' of ' + total + ' ' + batchLabel(job.queue) +
      ' · ' + peopleN + ' people (' + verifiedN + ' verified). Export below.';
    doneB.classList.remove('hidden');
  } else {
    doneB.classList.add('hidden');
  }

  renderQueueChips();
  syncProgressButtons();
}

function renderQueueChips() {
  const ql = $('queueList');
  const queue = (job && job.queue) || [];
  if (!queue.length) { ql.replaceChildren(); return; }
  const frag = document.createDocumentFragment();
  for (const q of queue) {
    const el = document.createElement('span');
    el.className = 'q-item ' + (q.status || 'queued');
    let txt = (q.type === 'profile'
      ? String(q.url || q.input || '').replace(/^https?:\/\/(?:www\.)?linkedin\.com\//i, '')
      : String(q.name || q.input || '')).slice(0, 26);
    if (q.status === 'done') txt += ' ✓';
    if (q.status === 'failed') txt += ' ✗';
    el.textContent = txt;
    el.title = (q.name || q.input || '') + (q.error ? ' — ' + q.error : '');
    frag.appendChild(el);
  }
  ql.replaceChildren(frag);
}

function syncProgressButtons() {
  const running = !!(job && job.running);
  const paused = !!(job && job.paused);
  $('btnPause').classList.toggle('hidden', !running || paused);
  $('btnResume').classList.toggle('hidden', !paused);
  $('btnStop').classList.toggle('hidden', !running && !paused);
  const failed = !!(job && job.queue && job.queue.some(q => q.status === 'failed'));
  $('btnRetryFailed').classList.toggle('hidden', !(failed && !running && !paused));
  // v1.4: fresh-data re-run of everything already researched
  const doneN = job && job.queue ? job.queue.filter(q => q.status === 'done').length : 0;
  $('btnRefreshAll').classList.toggle('hidden', !(doneN > 0 && !running && !paused));
}

// ----------------------------------------------------- results rendering ----

// The grid lists exactly the people the CSV writes, in the same order.
function flattenRows() {
  const rows = [];
  if (!job || !job.results) return rows;
  for (const comp of job.results) {
    const people = exportablePeople(comp);
    if (!people.length) {
      rows.push({ comp: comp, p: null, kind: 'review', pastOnly: (comp.people || []).length > 0 });
      continue;
    }
    for (const p of people) rows.push({ comp: comp, p: p, kind: 'person' });
  }
  return rows;
}

/**
 * COMPANY_NAME holds the company's name and nothing else. The shortcut to its
 * LinkedIn page stays clickable but carries no text, so the cell reads exactly
 * like the value written to the CSV.
 *
 * @param name the cell's text, which is the CSV's own (crmRowCells)
 */
function companyCell(comp, name) {
  // A profile record's typed line is a pasted address; the row model never lets
  // it into COMPANY_NAME, and so the cell shows the confirmed current employer
  // or nothing.
  const isProfile = comp.type === 'profile';
  const td = tdText(name, 'co');
  if (isProfile) {
    if (!name) td.title = 'The profile named no company LeadScout could confirm, so this cell is blank.';
    return td;
  }
  if (comp.url && /^https?:\/\//i.test(comp.url)) {
    const link = document.createElement('a');
    link.className = 'co-link';
    link.href = comp.url;
    link.target = '_blank';
    link.rel = 'noreferrer noopener';
    link.title = 'Company LinkedIn page';
    link.setAttribute('aria-label', 'Company LinkedIn page');
    td.appendChild(link);
  }
  return td;
}

/** An empty cell in the CSV. The tooltip says why; the text stays empty. */
function blankCell(reason) {
  const td = tdText('', 'blank');
  td.title = reason;
  return td;
}

// Profile-backfill surfacing: when Bing stalls the per-person lookup, the
// empty LINKEDIN_URL column needs a visible reason, not silence.
function resolveSummary(results) {
  return lookupSummaryText(results);
}

function resolveTitle(comp) {
  return lookupTitleText(comp);
}

/**
 * The "Find missing LinkedIn URLs" control. It is offered only while a press
 * would look someone up, and the line under it states how many are missing,
 * what a press does (cap, pacing) and what stopped the last one.
 */
function renderFindMissing() {
  const button = $('btnFindMissing');
  const note = $('findMissingNote');
  if (!button || !note) return;
  const view = findMissingView(job, settings.maxResolvePerCompany, activeSearchProvider(settings));
  button.classList.toggle('hidden', !view.showButton);
  button.disabled = view.running || !!view.finding;
  const text = findMissingNote(view, job);
  note.textContent = text;
  note.classList.toggle('hidden', !text);
}

async function doFindMissing() {
  const button = $('btnFindMissing');
  if (button) button.disabled = true;
  startPolling();                       // the grid follows the lookup as it goes
  const res = await sendMsgRetry({ type: 'findMissing' });
  await loadState();
  renderProgress();
  renderResults(true);
  toast(findMissingOutcome(res), 6500);
}

function linkEl(href, txt) {
  // v1.4 security: only real web links become anchors — never javascript:/data:
  if (!/^https?:\/\//i.test(String(href || ''))) {
    return document.createTextNode(txt);
  }
  const a = document.createElement('a');
  a.href = href;
  a.target = '_blank';
  a.rel = 'noreferrer noopener';
  a.textContent = txt;
  return a;
}

function tdText(text, cls) {
  const td = document.createElement('td');
  if (cls) td.className = cls;
  td.textContent = text;
  return td;
}

/** @param pastOnly the company had people, but all are flagged as possibly-past roles. */
function reviewDisplay(comp, pastOnly) {
  if (pastOnly) {
    return {
      pill: 'REVIEW',
      text: 'Everyone found here is flagged as a possibly-past role, so none is exported',
      title: 'A past role is never written to the CSV as a current one.',
      cls: 'u'
    };
  }
  const code = comp.outcome || (comp.status === 'failed' ? 'search_error' : 'no_public_match');
  const defaults = {
    search_blocked: ['SEARCH BLOCKED', 'Bing needs attention before research can continue'],
    source_blocked: ['SOURCE BLOCKED', 'Company website blocked automated access'],
    source_error: ['SOURCE ERROR', 'Company website pages could not be read'],
    search_error: ['SEARCH ERROR', 'Search results could not be read'],
    ambiguous: ['REVIEW', 'Several LinkedIn pages match this name — paste the company\'s LinkedIn URL to pin it'],
    no_profile_results: ['NO PROFILES', 'No matching LinkedIn profiles were returned by Bing'],
    candidates_rejected: ['REVIEW', 'Profile candidates did not pass company/current-role checks'],
    no_public_match: ['REVIEW', 'No evidence-backed decision-maker was found']
  };
  const pair = defaults[code] || defaults.no_public_match;
  return {
    pill: pair[0], text: comp.reviewReason || pair[1],
    title: comp.reviewDetail || comp.error || '',
    cls: code === 'search_blocked' || code === 'search_error' || code === 'source_blocked' || code === 'source_error' ? 'est' : 'u'
  };
}

// v1.4 lag fix: the table is expensive to rebuild — only re-render when the
// underlying data actually changed (poll runs every 800 ms).
let lastResultsKey = '';

function renderResults(force) {
  if (!job) return;
  const hasResults = !!(job.results && job.results.length);
  $('cardResults').classList.toggle('hidden', !hasResults);
  if (!hasResults) { lastResultsKey = ''; return; }

  let doneN = 0, peopleN = 0;
  for (const c of job.results) {
    if (c.status === 'done') doneN++;
    peopleN += (c.people || []).length;
  }
  const key = doneN + '|' + peopleN + '|' + (job.finishedAt || 0) + '|' + (job.updatedAt || 0);
  if (!force && key === lastResultsKey) return;
  lastResultsKey = key;

  const rows = flattenRows();
  const peopleCount = rows.filter(r => r.kind === 'person').length;
  const verifiedCount = rows.filter(r => r.kind === 'person' && r.p.urlVerified).length;
  $('resSummary').textContent =
    peopleCount + ' people · ' + verifiedCount + ' verified' + resolveSummary(job.results || []);
  renderFindMissing();
  renderNotices();
  updateExportLabel();
  // The designation list is built from everyone on screen; a role that nobody
  // on screen names any more is let go here.
  ui.role = fillRoleSelect($('resRole'), rows.map(r => r.p), ui.role);

  const visible = rows.filter(r => rowMatches(r, ui.filter, ui.search, ui.role)).slice(0, 300);
  const tbody = $('resBody');
  const frag = document.createDocumentFragment();
  for (const r of visible) {
    const tr = document.createElement('tr');

    if (r.kind !== 'person') continue; // data only — no notice rows

    const p = r.p;
    const c = r.comp;
    // The ten cells are the CSV's own (crmRowCells): what is on screen is what
    // the file holds — a value, or an empty cell.
    const cells = crmRowCells(p, c);

    tr.appendChild(tdText(cells[0], 'nm'));
    tr.appendChild(tdText(cells[1], 'nm'));

    const tdD = document.createElement('td');
    tdD.className = 'ds';
    tdD.textContent = cells[2];
    // A blank role with a headline behind it is said, not left a mystery; a
    // role picked out of a longer published headline can be read against it.
    if (!cells[2] && p.headline) tdD.title = 'The profile states no single current role. Its headline: ' + p.headline;
    else if (cells[2] && c.type === 'profile' && p.headline && p.headline !== cells[2]) tdD.title = 'The profile\'s headline in full: ' + p.headline;
    tr.appendChild(tdD);

    const tdE = document.createElement('td');
    if (cells[3]) {
      // An estimate is marked as one on screen; the cell itself holds the address.
      tdE.className = isEstimatedEmail(p.emailStatus) ? 'est-mail est-unverified' : 'est-mail';
      tdE.textContent = cells[3];
      tdE.title = p.emailStatus || 'Email status unavailable';
    } else {
      tdE.className = 'blank';
      tdE.title = 'No email found for this person — left empty, never guessed';
    }
    tr.appendChild(tdE);

    const tdCo = companyCell(c, cells[4]);
    if (c.type === 'profile' && p.location) tdCo.title = 'Profile location: ' + p.location;
    if (c.aiNote) tdCo.title = c.aiNote;
    const rTitle = resolveTitle(c);
    if (rTitle) tdCo.title = (tdCo.title ? tdCo.title + ' · ' : '') + rTitle;
    tr.appendChild(tdCo);

    tr.appendChild(tdText(cells[5], 'ds'));
    tr.appendChild(tdText(cells[6], 'ds'));
    tr.appendChild(tdText(cells[7], 'ds'));
    tr.appendChild(tdText(cells[8], 'ds'));

    // The cell shows the profile address itself, as the CSV writes it. A blank
    // one says why in its tooltip; it is never filled with a guess.
    const profileUrl = cells[9];
    const tdL = document.createElement('td');
    tdL.className = 'url';
    if (profileUrl) {
      const a = linkEl(profileUrl, profileUrl);
      if (p.linkedinSource === 'official-page') a.title = 'Link published on the company page';
      else if (p.linkedinSource === 'search') a.title = foundByLabel(p);
      else a.title = 'LinkedIn profile';
      tdL.appendChild(a);
    } else {
      tdL.title = blankProfileReason(p);
    }
    tr.appendChild(tdL);

    frag.appendChild(tr);
  }
  // An empty table is a stated outcome, not a blank one.
  if (!frag.childNodes.length) frag.appendChild(noMatchRow(visible));
  tbody.replaceChildren(frag);
}

/** Identity and LinkedIn-page notes for the companies on screen — never a silent gap. */
function renderNotices() {
  const list = $('resNotice');
  if (!list) return;
  const notes = companyNotices((job && job.results) || []);
  list.replaceChildren(...notes.map(text => {
    const li = document.createElement('li');
    li.textContent = text;
    return li;
  }));
  list.classList.toggle('hidden', !notes.length);
}

/** The export button says what the file will hold: every accepted person, or only the rows in view. */
function updateExportLabel() {
  const btn = $('btnDlCsv');
  if (!btn) return;
  const filtering = (ui.filter !== 'all') || !!ui.search || !!ui.role;
  const n = exportRowCount(filteredExportComps());
  btn.textContent = '\u2B07\u00A0 Download CSV \u2014 ' +
    (filtering ? n + (n === 1 ? ' person' : ' people') + ' in view (filters applied)' : 'all ' + n + ' people');
  btn.title = filtering
    ? 'The file follows the filter, the search and the designation chosen — clear them to export everyone'
    : 'The file holds every accepted person in the ten CRM columns';
}

/** The one row shown when the filters leave nobody: what is on, and the way back. */
function noMatchRow(visible) {
  const tr = document.createElement('tr');
  const td = document.createElement('td');
  td.colSpan = CRM_EXPORT_HEADERS.length;
  td.className = 'res-empty';
  td.textContent = noMatchNote(ui.filter, ui.search, ui.role, visible.filter(r => r.kind === 'review').length);
  tr.appendChild(td);
  return tr;
}

// -------------------------------------------------------------- actions ----

async function doStart() {
  const parsed = updateInputCount();
  const items = parsed.items;
  if (!items.length) {
    toast(parsed.invalid.length
      ? 'Nothing to research — the note under the box says why each line was left out'
      : 'Paste at least one LinkedIn company page address or company name', 3200);
    return;
  }
  const prov = $('optProvider').value;
  const keyCheck = currentProviderKeyReady();
  if (!keyCheck.ready) {
    toast(keyCheck.hint, 3200);
    return;
  }

  settings.scanMode = $('optMode').value;
  settings.provider = prov;
  settings.deepScan = $('optDeepScan').checked;
  settings.estimateEmails = $('optEmails').checked;
  settings.resolveProfiles = $('optResolve').checked;
  settings.fillMissing = $('optFillMissing').checked;
  await sendMsgRetry({ type: 'setSettings', settings: settings });

  const res = await sendMsgRetry({ type: 'start', items: items });
  if (!res.ok) {
    toast('Start failed: ' + String(res.error || 'unknown'), 3200);
    return;
  }
  const leftOut = parsed.invalid.length;
  const kind = batchLabel(parsed.items);
  toast((kind === 'companies' ? 'Researching ' : 'Working on ') + res.count + ' ' + kind + '\u2026' + (leftOut
    ? ' ' + leftOut + (leftOut === 1 ? ' line was' : ' lines were') + ' left out \u2014 see the note under the box.' : ''),
    leftOut ? 5000 : 1800);
  await loadState();
  renderProgress();
  renderResults(true);
  startPolling();
}

async function doPause() {
  await sendMsg({ type: 'pause' });
  await loadState();
  renderProgress();
  syncProgressButtons();
}

async function doResume() {
  await sendMsg({ type: 'resume' });
  await loadState();
  renderProgress();
  syncProgressButtons();
  startPolling();
}

async function doStop() {
  await sendMsg({ type: 'stop' });
  await loadState();
  renderProgress();
  syncProgressButtons();
}

async function doRetryFailed() {
  if (!job || !job.queue) return;
  const failed = job.queue.filter(q => q.status === 'failed');
  if (!failed.length) return;
  const requeued = failed.map(q => ({
    type: q.type, slug: q.slug, name: q.name, input: q.input,
    url: q.url || null, companyUrl: q.companyUrl || null,
    status: 'queued', error: ''
  }));
  await sendMsgRetry({ type: 'start', items: requeued });
  toast('Retrying ' + requeued.length + ' failed ' + batchLabel(requeued));
  await loadState();
  startPolling();
}

// v1.4: re-run every researched company so names, roles, facts and emails
// reflect the latest public data (results entries are updated in place).
async function doRefreshAll() {
  if (!job || !job.queue) return;
  const done = job.queue.filter(q => q.status === 'done');
  if (!done.length) return;
  const requeued = done.map(q => ({
    type: q.type, slug: q.slug, name: q.name, input: q.input,
    url: q.url || null, companyUrl: q.companyUrl || null,
    status: 'queued', error: ''
  }));
  await sendMsgRetry({ type: 'start', items: requeued });
  toast('Refreshing ' + requeued.length + ' ' + batchLabel(requeued) + ' with latest data…');
  await loadState();
  startPolling();
}

async function doClearResults() {
  await sendMsg({ type: 'clearResults' });
  await loadState();
  renderProgress();
  renderResults(true);
  toast('Results cleared');
}

async function doAddCurrent() {
  const res = await sendMsg({ type: 'addCurrentPage' });
  if (!res.ok) {
    toast(res.error || 'Could not read the current tab', 2600);
    return;
  }
  const ta = $('companyInput');
  const lines = ta.value.split('\n').map(s => s.trim()).filter(Boolean);
  if (lines.indexOf(res.line) !== -1) {
    toast('Already in the list');
    return;
  }
  ta.value = lines.concat([res.line]).join('\n');
  updateInputCount();
  toast('Added current company');
}

function doSample() {
  $('companyInput').value =
    'https://www.linkedin.com/company/zoho/\n' +
    'Freshworks\n' +
    'Postman - https://www.linkedin.com/company/postman-platform/';
  updateInputCount();
}

// -------------------------------------------------------------- exports ----

function exportTargets() {
  return ((job && job.results) || []).filter(c => c.status === 'done');
}

/**
 * When a filter chip, the designation list or the search box is active, an
 * export writes only the rows in view (grouped back by company). Otherwise it
 * exports everything.
 */
function filteredExportComps() {
  const comps = exportTargets();
  const filtering = (ui.filter !== 'all') || !!ui.search || !!ui.role;
  if (!filtering) return comps;
  return regroupForExport(flattenRows().filter(r => rowMatches(r, ui.filter, ui.search, ui.role)));
}

/**
 * What an export would write right now, or null when it would write nothing.
 * In that case the reason is shown instead of a silent failure.
 */
function selectionForExport() {
  const comps = filteredExportComps();
  if (!comps.length) { toast('No results yet — research some companies first'); return null; }
  if (!exportRowCount(comps)) {
    toast('Nothing to export yet — Troubleshoot explains why');
    openTroubleshootPanel();
    return null;
  }
  // A file that holds estimated addresses does not leave until the user says so.
  const warning = unverifiedEmailNote(comps);
  if (warning && !window.confirm(warning)) { toast('Export cancelled'); return null; }
  return comps;
}

async function doCopy() {
  const comps = selectionForExport();
  if (!comps) return;
  try {
    await navigator.clipboard.writeText(buildCSV(comps, { fillMissing: settings.fillMissing === true }));
    flashButton('btnCopyCsv');
    toast('Copied the 10-column CSV');
  } catch (e) {
    toast('Clipboard blocked — use Download CSV instead');
  }
}

function doDownload() {
  const comps = selectionForExport();
  if (!comps) return;
  // BOM first so Excel reads the UTF-8 names correctly
  download('leadscout-' + stamp() + '.csv',
    '\uFEFF' + buildCSV(comps, { fillMissing: settings.fillMissing === true }),
    'text/csv;charset=utf-8');
  flashButton('btnDlCsv');
  toast('CSV saved — exactly 10 columns, opens straight in Excel');
}

// ---------------------------------------------------------- troubleshoot ----

/** Everything the diagnosis needs, read from this page and the extension. */
async function gatherFacts() {
  let version = '';
  try { version = chrome.runtime.getManifest().version; } catch (e) { /* context gone */ }
  const ping = await sendMsg({ type: 'ping' }).catch(() => ({ ok: false, error: 'no response' }));
  let clipboardOk = false;
  try { clipboardOk = !!(navigator.clipboard && navigator.clipboard.writeText); } catch (e) { clipboardOk = false; }
  const provider = settings.provider || 'none';
  const keys = settings.keys || {};
  const hasKey = provider === 'none' ? false
    : (provider === 'custom' ? !!(settings.customBase && keys.custom) : !!keys[provider]);
  return {
    version: version,
    page: 'popup',
    contextOk: extensionContextOk(),
    worker: ping && ping.ok ? { ok: true, version: ping.version }
      : { ok: false, error: String((ping && ping.error) || 'no response') },
    guardError: (document.getElementById('ls-guard-banner') || {}).textContent || '',
    missingBindings: missingBindings(),
    job: job,
    ui: { filter: ui.filter, search: ui.search, role: roleLabel(ui.role) },
    comps: filteredExportComps(),
    allResults: (job && job.results) || [],
    settings: {
      resolveProfiles: settings.resolveProfiles === true,
      maxResolvePerCompany: settings.maxResolvePerCompany,
      provider: provider,
      hasKey: hasKey,
      hunterKey: !!keys.hunter,
      estimateEmails: settings.estimateEmails === true,
      searchProvider: settings.searchProvider || 'serper',
      searchKey: !!activeSearchProvider(settings)
    },
    clipboardOk: clipboardOk,
    now: Date.now()
  };
}

function resetFilters() {
  setFilterChip('all');
  ui.search = '';
  ui.role = '';
  const search = $('resSearch');
  if (search) search.value = '';
  const role = $('resRole');
  if (role) { role.value = ''; role.classList.remove('on'); }
  renderResults(true);
}

/** Lights the chip for `filter` and makes it the active one. */
function setFilterChip(filter) {
  ui.filter = filter;
  const row = $('filterRow');
  if (!row) return;
  for (const chip of row.querySelectorAll('.chip')) {
    chip.classList.toggle('active', chip.dataset.f === filter);
  }
}

/**
 * Reload the extension in one click. After a reload the browser closes this
 * popup by itself; if the page has already lost its extension context, open
 * the extensions page for the manual reload instead.
 */
function reloadExtension() {
  try {
    if (extensionContextOk()) { chrome.runtime.reload(); return; }
  } catch (e) { /* fall through to the manual route */ }
  try { chrome.tabs.create({ url: extensionsUrl() }); } catch (e) { /* nothing else to try */ }
  toast('On the extensions page, click ↻ on LeadScout', 4000);
}

async function enableResolve() {
  const box = $('optResolve');
  if (box) box.checked = true;
  settings.resolveProfiles = true;
  await sendMsgRetry({ type: 'setSettings', settings: settings });
  toast('Profile lookup is on for new runs — for the results on screen, press Find missing LinkedIn URLs', 4500);
}

function openTroubleshootPanel() {
  openTroubleshoot({
    gather: gatherFacts,
    fixes: {
      'reload-page': () => location.reload(),
      'reload-extension': reloadExtension,
      'reset-filters': resetFilters,
      'resume': doResume,
      'retry-failed': doRetryFailed,
      'refresh-all': doRefreshAll,
      'start-research': () => { closeTroubleshoot(); $('companyInput').focus(); },
      'enable-resolve': enableResolve,
      'open-settings': () => openSettings('search'),
      'find-missing': doFindMissing
    }
  });
}

// ------------------------------------------------------------- settings ----

function shortExpiry(st) {
  if (st.state === 'none') return 'no expiry';
  if (st.state === 'expired') return 'expired ' + fmtDate(st.expiresAt).replace(/ \d{4}$/, '');
  if (st.daysLeft === 0) return 'expires today';
  if (st.state === 'soon') return 'expires ' + fmtDate(st.expiresAt).replace(/ \d{4}$/, '');
  return 'expires ' + fmtDate(st.expiresAt);
}

function renderKeyStatus(provider) {
  const el = $(keyStatusId(provider));
  if (!el) return;
  const key = (settings.keys && settings.keys[provider]) || '';
  const meta = normalizeKeyMeta(settings.keyMeta)[provider];
  if (!key) {
    el.textContent = 'not saved';
    el.className = 'key-status none';
    el.title = 'No key saved yet';
    return;
  }
  const st = keyStatus(meta);
  el.textContent = 'saved · ' + shortExpiry(st);
  el.className = 'key-status ' + st.state;
  let title = 'Saved ' + (meta.savedAt ? fmtDate(meta.savedAt) : '(date not recorded)');
  if (st.expiresAt) title += ' · Expires ' + fmtDate(st.expiresAt) + ' (' + st.label + ')';
  else title += ' · No expiry date set (providers do not publish one)';
  if (meta.lastCheckedAt) {
    title += ' · Last checked ' + fmtDate(meta.lastCheckedAt) + (meta.lastCheckOk ? ' ✓' : ' ✗');
  }
  el.title = title;
}

function renderKeyWarnings() {
  const banner = $('keyBanner');
  if (!banner) return;
  const meta = normalizeKeyMeta(settings.keyMeta);
  const keys = settings.keys || {};
  const issues = [];
  for (const p of KEY_PROVIDERS) {
    if (!keys[p]) continue;
    const st = keyStatus(meta[p]);
    if (st.state === 'expired') {
      issues.push(KEY_LABELS[p] + ' key expired');
    } else if (st.state === 'soon') {
      issues.push(KEY_LABELS[p] + ' key ' + st.label.toLowerCase() +
        (st.expiresAt ? ' (' + fmtDate(st.expiresAt) + ')' : ''));
    }
  }
  if (!issues.length) {
    banner.classList.add('hidden');
    banner.onclick = null;
    return;
  }
  banner.textContent = '⚠ ' + issues.join(' · ') + ' — click to update in Settings.';
  banner.classList.remove('hidden');
  banner.onclick = openSettings;
}

function applyKeyVisibility() {
  const show = !!($('showKeys') && $('showKeys').checked);
  document.querySelectorAll('.key-input').forEach((el) => {
    el.type = show ? 'text' : 'password';
  });
}

function collectFormSettings() {
  const keys = { ...(settings.keys || {}) };
  const meta = normalizeKeyMeta(settings.keyMeta);
  for (const p of KEY_PROVIDERS) {
    const input = $(keyInputId(p));
    if (!input) continue;
    const val = input.value.trim();
    // A blank field means "keep the saved key", never "delete it".
    if (val && val !== (keys[p] || '')) {
      keys[p] = val;
      meta[p].savedAt = localDateStr();
      meta[p].lastCheckedAt = '';
      meta[p].lastCheckOk = null;
    }
    const exp = $(keyExpId(p));
    meta[p].expiresAt = exp && isDateStr(exp.value) ? exp.value : '';
  }
  return {
    ...settings,
    provider: $('setProvider').value,
    keys,
    keyMeta: meta,
    models: {
      groq: $('setModelGroq').value.trim(),
      gemini: $('setModelGemini').value.trim(),
      openrouter: $('setModelOpenrouter').value.trim(),
      custom: ''
    },
    customBase: $('setCustomBase').value.trim(),
    customModel: $('setCustomModel').value.trim(),
    bingDelayMs: Number($('setDelay').value) || 2200,
    searchHost: $('setHost').value,
    searchProvider: $('setSearchProvider').value,
    theme: $('setTheme').value,
    fillMissing: $('optFillMissing').checked
  };
}

async function persistKey(provider, opts = {}) {
  const label = KEY_LABELS[provider] || provider;
  const input = $(keyInputId(provider));
  const raw = input ? input.value.trim() : '';
  if (!raw) {
    if (!opts.silent) toast('Paste a ' + label + ' key first');
    return false;
  }
  const keys = { ...(settings.keys || {}) };
  const meta = normalizeKeyMeta(settings.keyMeta);
  const changed = raw !== (keys[provider] || '');
  keys[provider] = raw;
  if (changed || !meta[provider].savedAt) {
    meta[provider].savedAt = localDateStr();
    meta[provider].lastCheckedAt = '';
    meta[provider].lastCheckOk = null;
  }
  const exp = $(keyExpId(provider));
  meta[provider].expiresAt = exp && isDateStr(exp.value) ? exp.value : '';
  const next = { ...settings, keys, keyMeta: meta };
  const res = await sendMsgRetry({ type: 'setSettings', settings: next });
  if (!res.ok) {
    toast('Could not save ' + label + ' key: ' + String(res.error || 'unknown'), 3200);
    return false;
  }
  settings = next;
  renderKeyStatus(provider);
  renderKeyWarnings();
  if (!opts.silent) toast(label + ' key saved permanently on this device');
  return true;
}

async function clearKey(provider) {
  const label = KEY_LABELS[provider] || provider;
  if (!(settings.keys && settings.keys[provider])) {
    toast('No ' + label + ' key saved');
    return;
  }
  const btn = document.querySelector('[data-key-clear="' + provider + '"]');
  if (clearArm.provider !== provider) {
    clearTimeout(clearArm.timer);
    document.querySelectorAll('[data-key-clear]').forEach((b) => {
      b.textContent = '✕';
      b.title = 'Remove saved key';
    });
    clearArm.provider = provider;
    clearArm.timer = setTimeout(() => {
      clearArm.provider = '';
      if (btn) { btn.textContent = '✕'; btn.title = 'Remove saved key'; }
    }, 3000);
    if (btn) { btn.textContent = '?'; btn.title = 'Click again to remove'; }
    toast('Click ✕ again to remove the ' + label + ' key', 2600);
    return;
  }
  clearTimeout(clearArm.timer);
  clearArm.provider = '';
  if (btn) { btn.textContent = '✕'; btn.title = 'Remove saved key'; }
  const keys = { ...(settings.keys || {}), [provider]: '' };
  const meta = normalizeKeyMeta(settings.keyMeta);
  meta[provider] = { savedAt: '', expiresAt: '', lastCheckedAt: '', lastCheckOk: null };
  const next = { ...settings, keys, keyMeta: meta };
  const res = await sendMsgRetry({ type: 'setSettings', settings: next });
  if (!res.ok) {
    toast('Could not clear ' + label + ' key: ' + String(res.error || 'unknown'), 3200);
    return;
  }
  settings = next;
  const input = $(keyInputId(provider));
  if (input) input.value = '';
  const exp = $(keyExpId(provider));
  if (exp) exp.value = '';
  renderKeyStatus(provider);
  renderKeyWarnings();
  toast(label + ' key removed');
}

function openSettings(focus) {
  $('setProvider').value = settings.provider || 'none';
  settings.keyMeta = normalizeKeyMeta(settings.keyMeta);
  for (const p of KEY_PROVIDERS) {
    $(keyInputId(p)).value = (settings.keys && settings.keys[p]) || '';
    $(keyExpId(p)).value = settings.keyMeta[p].expiresAt || '';
    renderKeyStatus(p);
  }
  $('showKeys').checked = false;
  applyKeyVisibility();
  const models = settings.models || {};
  $('setModelGroq').value = models.groq || '';
  $('setModelGemini').value = models.gemini || '';
  $('setModelOpenrouter').value = models.openrouter || '';
  $('setCustomBase').value = settings.customBase || '';
  $('setCustomModel').value = settings.customModel || '';
  $('setDelay').value = settings.bingDelayMs || 2200;
  $('delayVal').textContent = (settings.bingDelayMs || 2200) + ' ms';
  $('setHost').value = settings.searchHost || 'www.bing.com';
  $('setSearchProvider').value = settings.searchProvider || 'serper';
  $('setTheme').value = settings.theme || 'dark';
  $('customFields').classList.toggle('hidden', $('setProvider').value !== 'custom');
  $('settingsModal').classList.remove('hidden');
  // Sent here by Troubleshoot: show the keys, and the profile search under them.
  if (focus === 'search') {
    $('keyVault').open = true;
    const head = $('profileSearchHead');
    if (head) setTimeout(() => head.scrollIntoView({ block: 'start', behavior: 'smooth' }), 60);
  }
}

/**
 * "Test profile search": one real query through the key of the provider
 * chosen above it, so the answer says whether the lookup will work.
 */
async function testSearch() {
  const el = $('searchTestResult');
  const provider = $('setSearchProvider').value;
  if (!SEARCH_PROVIDER_IDS.includes(provider)) {
    el.textContent = 'Pick a profile search provider first';
    el.className = 'test-result err';
    return;
  }
  const input = $(keyInputId(provider));
  if (input && input.value.trim() && input.value.trim() !== ((settings.keys || {})[provider] || '')) {
    const saved = await persistKey(provider, { silent: true });
    if (!saved) return;
  }
  el.textContent = 'Testing…';
  el.className = 'test-result';
  const res = await sendMsgRetry({ type: 'testSearch', provider });
  // The result of this check is what the key's status pill shows.
  const meta = normalizeKeyMeta(settings.keyMeta);
  meta[provider].lastCheckedAt = localDateStr();
  meta[provider].lastCheckOk = !!res.ok;
  const stored = await sendMsgRetry({ type: 'setSettings', settings: { ...settings, keyMeta: meta } });
  if (stored.ok) settings.keyMeta = meta;
  renderKeyStatus(provider);
  renderKeyWarnings();
  if (res.ok) {
    el.textContent = '✓ ' + res.message;
    el.classList.add('ok');
  } else {
    el.textContent = '✗ ' + String(res.error || 'failed');
    el.classList.add('err');
  }
}

async function saveSettings() {
  const next = collectFormSettings();
  const provider = next.provider;

  if (provider === 'custom' && next.customBase) {
    try {
      const origin = new URL(next.customBase).origin + '/*';
      const granted = await chrome.permissions.request({ origins: [origin] });
      if (!granted) {
        toast('Permission denied for custom endpoint', 3000);
        return;
      }
    } catch (e) {
      toast('Invalid custom base URL', 3000);
      return;
    }
  }

  const res = await sendMsgRetry({ type: 'setSettings', settings: next });
  if (!res.ok) {
    toast('Save failed: ' + String(res.error || 'unknown'), 3000);
    return;
  }
  settings = next;
  applyTheme();
  renderKeyWarnings();
  $('settingsModal').classList.add('hidden');
  toast('Settings saved');
}

async function testKey() {
  const el = $('testResult');
  const provider = $('setProvider').value;
  if (provider === 'none') {
    el.textContent = 'Pick an AI provider first';
    el.className = 'test-result err';
    return;
  }
  const input = $(keyInputId(provider));
  if (input && input.value.trim() && input.value.trim() !== ((settings.keys || {})[provider] || '')) {
    const saved = await persistKey(provider, { silent: true });
    if (!saved) return;
  }
  el.textContent = 'Testing…';
  el.className = 'test-result';
  const res = await sendMsgRetry({ type: 'testAI', provider });
  const meta = normalizeKeyMeta(settings.keyMeta);
  meta[provider].lastCheckedAt = localDateStr();
  meta[provider].lastCheckOk = !!res.ok;
  const stored = await sendMsgRetry({ type: 'setSettings', settings: { ...settings, keyMeta: meta } });
  if (stored.ok) settings.keyMeta = meta;
  renderKeyStatus(provider);
  renderKeyWarnings();
  if (res.ok) {
    el.textContent = '✓ ' + res.message;
    el.classList.add('ok');
  } else {
    el.textContent = '✗ ' + String(res.error || 'failed');
    el.classList.add('err');
  }
}

// ----------------------------------------------------------------- wire ----

function wire() {
  onInput('companyInput', updateInputCount);
  on('btnStart', doStart);
  document.addEventListener('keydown', (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key === 'Enter') {
      ev.preventDefault();
      doStart();
    }
  });
  on('btnAddCurrent', doAddCurrent);
  on('btnSample', doSample);
  on('btnClearInput', () => {
    $('companyInput').value = '';
    updateInputCount();
  });
  onChange('optMode', updateAdvNote);
  onChange('optProvider', updateAdvNote);

  on('btnPause', doPause);
  on('btnResume', doResume);
  on('btnStop', doStop);
  on('btnRetryFailed', doRetryFailed);
  on('btnRefreshAll', doRefreshAll);

  on('filterRow', (ev) => {
    const chip = ev.target.closest('.chip');
    if (!chip) return;
    // "Needs review" lists companies, and a designation lists people: the two
    // cannot be in view at once, so choosing one lets the other go.
    if (chip.dataset.f === 'review' && ui.role) {
      ui.role = '';
      $('resRole').value = '';
      $('resRole').classList.remove('on');
    }
    setFilterChip(chip.dataset.f);
    renderResults(true);
  });
  onChange('resRole', () => {
    ui.role = $('resRole').value;
    $('resRole').classList.toggle('on', !!ui.role);
    if (ui.role && ui.filter === 'review') setFilterChip('all');
    renderResults(true);
  });
  onInput('resSearch', () => {
    ui.search = $('resSearch').value.trim();
    renderResults(true);
  });

  on('btnTroubleshootTop', openTroubleshootPanel);
  on('btnTroubleshoot', openTroubleshootPanel);
  on('btnCopyCsv', doCopy);
  on('btnDlCsv', doDownload);
  on('btnFindMissing', doFindMissing);
  on('btnOpenFull', () => chrome.tabs.create({ url: 'results.html' }));
  on('btnClearResults', doClearResults);

  on('btnSettings', openSettings);
  on('btnCloseSettings', () => $('settingsModal').classList.add('hidden'));
  on('btnSaveSettings', saveSettings);
  on('btnTestKey', testKey);
  on('btnTestSearch', testSearch);
  onChange('setProvider', () => {
    $('customFields').classList.toggle('hidden', $('setProvider').value !== 'custom');
  });
  onInput('setDelay', () => {
    $('delayVal').textContent = $('setDelay').value + ' ms';
  });
  onChange('setTheme', () => {
    document.documentElement.dataset.theme = $('setTheme').value;
  });
  on('btnWorkspace', async () => {
  try {
    if (!chrome.sidePanel || !chrome.sidePanel.open) {
      toast('This browser build has no side panel — use Edge or Chrome 114+.');
      return;
    }
    const win = await chrome.windows.getCurrent();
    await chrome.sidePanel.open({ windowId: win.id });
    window.close();
  } catch (e) {
    toast('Could not open the workspace: ' + (e.message || e));
  }
});

on('btnTheme', toggleTheme);

  on('settingsModal', (ev) => {
    const saveBtn = ev.target.closest('[data-key-save]');
    if (saveBtn) { persistKey(saveBtn.dataset.keySave); return; }
    const clearBtn = ev.target.closest('[data-key-clear]');
    if (clearBtn) { clearKey(clearBtn.dataset.keyClear); return; }
    if (ev.target === $('settingsModal')) {
      $('settingsModal').classList.add('hidden');
    }
  });
  onChange('showKeys', applyKeyVisibility);
}

async function toggleTheme() {
  const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  document.documentElement.dataset.theme = next;
  settings.theme = next;
  await sendMsgRetry({ type: 'setSettings', settings: settings });
}

async function init() {
  if (!extensionContextOk()) {
    const b = $('swBanner');
    b.textContent = '⚠ LeadScout must run as a browser extension. Open it from the Chrome/Edge toolbar, not as a file.';
    b.classList.remove('hidden');
    return;
  }
  await loadState();
  applyTheme();
  $('optMode').value = settings.scanMode || 'standard';
  $('optProvider').value = settings.provider || 'none';
  $('optDeepScan').checked = settings.deepScan !== false;
  $('optEmails').checked = settings.estimateEmails === true;
  $('optResolve').checked = settings.resolveProfiles === true;
  $('optFillMissing').checked = settings.fillMissing === true;
  updateInputCount();
  renderProgress();
  renderResults(true);
  renderKeyWarnings();
  wire();
  // Opened from another page's Troubleshoot ("Open Settings"): start at the profile search.
  if (location.hash === '#search') openSettings('search');
  if (job && (job.running || job.paused || job.finding)) startPolling();
  checkSwHealth();
}

// v1.4.1: detect a dead background worker up front and tell the user exactly
// how to recover — no more silent failures (this is what "status code: 15"
// looked like from the UI: saves and starts just silently failed).
async function checkSwHealth() {
  const res = await sendMsgRetry({ type: 'ping' });
  const banner = $('swBanner');
  if (res && res.ok) {
    banner.classList.add('hidden');
    return;
  }
  banner.textContent = '⚠ Background worker failed to start. Fix: ' + extensionsUrl() + ' → LeadScout → Remove → "Load unpacked" this folder again (a full reinstall replaces any stale/mixed files). Detail: ' + String(res && res.error ? res.error : 'no response');
  banner.classList.remove('hidden');
}

document.addEventListener('DOMContentLoaded', init);
