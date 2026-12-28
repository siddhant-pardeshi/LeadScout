// LeadScout — full-page results view.
//
// The grid shows exactly the ten columns the CSV writes, in the same order,
// with each cell reading the way the file does. It shares its row order and
// its cell values with the exporter, so the page cannot drift from the file.

import { DEFAULT_SETTINGS, companyNotices, buildCSV, exportRowCount, exportablePeople, regroupForExport, CRM_EXPORT_HEADERS,
  crmRowCells, unverifiedEmailNote, isEstimatedEmail, blankProfileReason, foundByLabel,
  findMissingView, findMissingNote, findMissingOutcome, lookupSummaryText, lookupTitleText } from './lib/parse.js';
import { extensionContextOk, extensionsUrl } from './lib/platform.js';
import { activeSearchProvider } from './lib/search.js';
import { rowMatches, roleLabel, noMatchNote } from './lib/designations.js';
import { fillRoleSelect } from './lib/role-select.js';
import { openTroubleshoot, closeTroubleshoot } from './lib/troubleshoot.js';

import { installGuard, on, onInput, onChange, missingBindings } from './lib/ui-guard.js';
installGuard('results');
const $ = (id) => document.getElementById(id);
let pageSettings = { fillMissing: false };

let job = null;
const ui = { filter: 'all', search: '', role: '', pollTimer: null };

function toast(msg, ms = 1800) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.add('hidden'), ms);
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

// The worker may still be registering right after the extension reloads.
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

function flashButton(id) {
  const b = $(id);
  if (!b) return;
  b.classList.remove('flash');
  void b.offsetWidth; // restart the animation
  b.classList.add('flash');
  setTimeout(() => b.classList.remove('flash'), 650);
}

// theme lives in settings; keep the page consistent with the popup
(async () => {
  const st = await chrome.storage.local.get(['settings']);
  const theme = (st.settings && st.settings.theme) || 'dark';
  document.documentElement.dataset.theme = theme;
})();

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

function tdText(text, cls) {
  const td = document.createElement('td');
  if (cls) td.className = cls;
  td.textContent = text;
  return td;
}

/** An empty cell, exactly as the CSV writes it. The tooltip says why. */
function blankCell(reason) {
  const td = tdText('', 'blank');
  if (reason) td.title = reason;
  return td;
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

// Only a real web address becomes a link — never javascript: or data:.
function linkEl(href, txt) {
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

// Profile-backfill surfacing: the resolver runs per company; without this the
// "no LinkedIn URL" outcome is a silent mystery when Bing stalls it.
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
  const view = findMissingView(job, pageSettings.maxResolvePerCompany, activeSearchProvider(pageSettings));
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
  const st = await chrome.storage.local.get(['job']);
  job = st.job || job;
  render(true);
  toast(findMissingOutcome(res), 6500);
}

// Rebuild the table only when the data actually changed (the poll runs often).
let lastKey = '';

function render(force) {
  if (!job) return;
  let doneN = 0, peopleN = 0;
  for (const c of (job.results || [])) {
    if (c.status === 'done') doneN++;
    peopleN += (c.people || []).length;
  }
  const key = doneN + '|' + peopleN + '|' + (job.running ? 'r' : '') + (job.paused ? 'p' : '') + (job.finishedAt || 0) + '|' + (job.updatedAt || 0);
  if (!force && key === lastKey) return;
  lastKey = key;

  const rows = flattenRows();
  const peopleCount = rows.filter(r => r.kind === 'person').length;
  const verifiedCount = rows.filter(r => r.kind === 'person' && r.p.urlVerified).length;
  // A profile record is not a company; the summary says what the run holds.
  const comps = (job.results || []);
  const companies = comps.filter(c => c.type !== 'profile').length;
  const profiles = comps.length - companies;
  const counts = [];
  if (companies) counts.push(companies + (companies === 1 ? ' company' : ' companies'));
  if (profiles) counts.push(profiles + (profiles === 1 ? ' profile' : ' profiles'));
  let status = '';
  if (job.running) status = ' · running…';
  else if (job.paused) status = ' · paused';
  status += resolveSummary(job.results || []);
  $('resSummary').textContent =
    peopleCount + ' people · ' + verifiedCount + ' verified · ' +
    (counts.join(' · ') || '0 companies') + status;
  renderFindMissing();
  renderNotices();
  updateExportLabel();
  // The designation list is built from everyone on screen; a role that nobody
  // on screen names any more is let go here.
  ui.role = fillRoleSelect($('resRole'), rows.map(r => r.p), ui.role);

  const visible = rows.filter(r => rowMatches(r, ui.filter, ui.search, ui.role));
  const capped = visible.slice(0, 2000);
  const frag = document.createDocumentFragment();

  for (const r of capped) {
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

    if (cells[3]) {
      // An estimate is marked as one on screen; the cell itself holds the address.
      const tdE = tdText(cells[3], isEstimatedEmail(p.emailStatus) ? 'est-mail est-unverified' : 'est-mail');
      tdE.title = p.emailStatus || 'Email status unavailable';
      tr.appendChild(tdE);
    } else {
      tr.appendChild(blankCell('No email found for this person — left empty, never guessed'));
    }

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

    // The cell shows the profile address itself, as the CSV writes it.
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
  if (!frag.childNodes.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = CRM_EXPORT_HEADERS.length;
    td.className = 'res-empty';
    td.textContent = noMatchNote(ui.filter, ui.search, ui.role, visible.filter(r => r.kind === 'review').length);
    tr.appendChild(td);
    frag.appendChild(tr);
  }
  $('resBody').replaceChildren(frag);
  $('truncateNote').textContent = visible.length > capped.length
    ? ('Showing ' + capped.length + ' of ' + visible.length + ' rows — refine filters or export for the full set.')
    : '';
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

function startPolling() {
  if (ui.pollTimer) return;
  ui.pollTimer = setInterval(async () => {
    const st = await chrome.storage.local.get(['job']);
    job = st.job || job;
    render(false);
    // Keep live while running OR paused — a resume elsewhere must not leave
    // this page dead — and while a profile lookup is in flight.
    if (!job || (!job.running && !job.paused && !job.finding)) stopPolling();
  }, 1500);
}

function stopPolling() {
  if (ui.pollTimer) { clearInterval(ui.pollTimer); ui.pollTimer = null; }
}

// -------------------------------------------------------------- exports ----

function exportTargets() {
  return ((job && job.results) || []).filter(c => c.status === 'done');
}

/**
 * When a filter chip, the designation list or the search box is active, an
 * export writes only the rows in view (grouped back by record). Otherwise it
 * writes everything.
 */
function filteredExportComps() {
  const comps = exportTargets();
  const filtering = (ui.filter !== 'all') || !!ui.search || !!ui.role;
  if (!filtering) return comps;
  return regroupForExport(flattenRows().filter(r => r.comp.status === 'done' && rowMatches(r, ui.filter, ui.search, ui.role)));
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
    await navigator.clipboard.writeText(buildCSV(comps, { fillMissing: pageSettings.fillMissing === true }));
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
    '\uFEFF' + buildCSV(comps, { fillMissing: pageSettings.fillMissing === true }),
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
  const st = await chrome.storage.local.get(['settings', 'job']);
  pageSettings = { ...(st.settings || {}) };
  const saved = (st && st.settings) || {};
  const provider = saved.provider || DEFAULT_SETTINGS.provider;
  const keys = saved.keys || {};
  const hasKey = provider === 'none' ? false
    : (provider === 'custom' ? !!(saved.customBase && keys.custom) : !!keys[provider]);
  let clipboardOk = false;
  try { clipboardOk = !!(navigator.clipboard && navigator.clipboard.writeText); } catch (e) { clipboardOk = false; }
  return {
    version: version,
    page: 'results',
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
      resolveProfiles: saved.resolveProfiles === true,
      maxResolvePerCompany: saved.maxResolvePerCompany,
      provider: provider,
      hasKey: hasKey,
      hunterKey: !!keys.hunter,
      estimateEmails: saved.estimateEmails === true,
      searchProvider: saved.searchProvider || 'serper',
      searchKey: !!activeSearchProvider(saved)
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
  render(true);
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
 * Reload the extension in one click. If the page has already lost its
 * extension context, open the extensions page for the manual reload instead.
 */
function reloadExtension() {
  try {
    if (extensionContextOk()) { chrome.runtime.reload(); return; }
  } catch (e) { /* fall through to the manual route */ }
  try { chrome.tabs.create({ url: extensionsUrl() }); } catch (e) { /* nothing else to try */ }
  toast('On the extensions page, click ↻ on LeadScout', 4000);
}

/** Queue the given companies again by sending the worker their original input. */
function requeue(list) {
  return sendMsgRetry({ type: 'start', items: list.map(q => ({
    type: q.type, slug: q.slug, name: q.name, input: q.input,
    url: q.url || null, companyUrl: q.companyUrl || null, status: 'queued', error: ''
  })) }).then(() => { startPolling(); return true; });
}

async function resumeResearch() {
  await sendMsgRetry({ type: 'resume' });
  startPolling();
}

async function enableResolve() {
  const st = await chrome.storage.local.get(['settings']);
  const saved = { ...(st.settings || {}), resolveProfiles: true };
  await sendMsgRetry({ type: 'setSettings', settings: saved });
  toast('Profile lookup is on for new runs — for the results on screen, press Find missing LinkedIn URLs', 4500);
}

function openPopup() {
  chrome.tabs.create({ url: chrome.runtime.getURL('popup.html') });
}

/** Settings live in the popup; "#search" makes it open at the profile search. */
function openSearchSettings() {
  closeTroubleshoot();
  try { chrome.tabs.create({ url: chrome.runtime.getURL('popup.html#search') }); } catch (e) { openPopup(); }
}

function openTroubleshootPanel() {
  const queue = (job && job.queue) || [];
  openTroubleshoot({
    gather: gatherFacts,
    fixes: {
      'reload-page': () => location.reload(),
      'reload-extension': reloadExtension,
      'reset-filters': resetFilters,
      'resume': resumeResearch,
      'retry-failed': () => requeue(queue.filter(q => q.status === 'failed')),
      'refresh-all': () => requeue(queue.filter(q => q.status === 'done')),
      'start-research': () => { closeTroubleshoot(); openPopup(); },
      'enable-resolve': enableResolve,
      'open-settings': openSearchSettings,
      'find-missing': doFindMissing
    }
  });
}

// ----------------------------------------------------------------- wire ----

function wire() {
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
    render(true);
  });
  onChange('resRole', () => {
    ui.role = $('resRole').value;
    $('resRole').classList.toggle('on', !!ui.role);
    if (ui.role && ui.filter === 'review') setFilterChip('all');
    render(true);
  });
  onInput('resSearch', () => {
    ui.search = $('resSearch').value.trim();
    render(true);
  });
  on('btnTroubleshoot', openTroubleshootPanel);
  on('btnCopyCsv', doCopy);
  on('btnDlCsv', doDownload);
  on('btnFindMissing', doFindMissing);
}

async function init() {
  const st = await chrome.storage.local.get(['job', 'settings']);
  job = st.job || null;
  pageSettings = { ...(st.settings || {}) };
  render();
  wire();
  if (job && (job.running || job.paused || job.finding)) startPolling();
}

document.addEventListener('DOMContentLoaded', init);
