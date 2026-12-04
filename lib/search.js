// LeadScout — profile search providers (optional key).
//
// The LinkedIn lookup reads public search results. When a search engine is
// limiting automated searches from a network, its results page does not
// refuse: it answers with results for some other query, under the title of the
// one that was asked. No query shape gets a real answer from a page like that
// (measured against Bing: results page and RSS, headless and headed, five
// query shapes; every other public search engine refused from the same
// network). A search API is asked directly instead and answers the same way
// from any network, so with a free key saved the lookup does not depend on
// what Bing thinks of the network.
//
// Pure functions only: the request is built here and performed by the worker,
// so every branch is unit-tested without a network or a key.

import { assertSafeUrl } from './ai.js';
import { linkedinUrlForExport } from './parse.js';

export const SEARCH_PROVIDERS = {
  serper: {
    label: 'Serper',
    note: 'Google results',
    keyUrl: 'https://serper.dev',
    endpoint: 'https://google.serper.dev/search'
  },
  brave: {
    label: 'Brave Search',
    note: 'Brave\u2019s own index',
    keyUrl: 'https://brave.com/search/api/',
    endpoint: 'https://api.search.brave.com/res/v1/web/search'
  }
};

/** The query the Test button sends: a name whose profile every index holds. */
export const SEARCH_TEST_QUERY = 'site:linkedin.com/in "Satya Nadella"';

/**
 * The provider a lookup asks before Bing: the one chosen in Settings when its
 * key is saved, else the other one when only that key is saved, else none —
 * the lookup then reads Bing's results page, as it always did.
 */
export function activeSearchProvider(settings) {
  const s = settings || {};
  const keys = s.keys || {};
  const chosen = s.searchProvider || 'serper';
  // "Bing only" is a choice: a saved key is left alone.
  if (chosen === 'bing') return '';
  if (SEARCH_PROVIDERS[chosen] && keys[chosen]) return chosen;
  return Object.keys(SEARCH_PROVIDERS).find(p => keys[p]) || '';
}

/**
 * One query as a request. The key travels in a header, never in the URL, so
 * it cannot end up in a history list, a log or an error message.
 */
export function searchRequest(provider, apiKey, query, { count = 10 } = {}) {
  const prov = SEARCH_PROVIDERS[provider];
  const q = String(query || '').trim();
  if (!prov) throw new Error('Unknown search provider');
  if (!apiKey) throw new Error('No ' + prov.label + ' key saved');
  if (!q) throw new Error('No search query');
  const n = Math.max(1, Math.min(Number(count) || 10, 20));
  if (provider === 'serper') {
    return {
      url: assertSafeUrl(prov.endpoint),
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-KEY': String(apiKey) },
        body: JSON.stringify({ q, num: n })
      }
    };
  }
  return {
    url: assertSafeUrl(prov.endpoint + '?q=' + encodeURIComponent(q) + '&count=' + n + '&text_decorations=false'),
    init: { method: 'GET', headers: { Accept: 'application/json', 'X-Subscription-Token': String(apiKey) } }
  };
}

// A provider marks the search terms in its text (<b>…</b>, <strong>…</strong>);
// the marks go, the words stay exactly as they were.
const plain = (s) => String(s || '').replace(/<\/?[a-z][^>]*>/gi, '').replace(/\s+/g, ' ').trim();

/** The results in a provider's answer, in the one shape the lookup reads. */
function resultsOf(provider, json) {
  const list = provider === 'serper'
    ? (Array.isArray(json.organic) ? json.organic : [])
    : (json.web && Array.isArray(json.web.results) ? json.web.results : []);
  const seen = new Set();
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const url = String(item.link || item.url || '').trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    out.push({ title: plain(item.title), url, snippet: plain(item.snippet || item.description) });
  }
  return out;
}

/**
 * What a provider's answer means.
 *   ok       its results, possibly none — an honest "nothing indexed"
 *   no-key   the key was not accepted
 *   quota    the free queries are used up, for now or for the month
 *   error    anything else, or an answer that is not the JSON it should be
 * `message` is one plain sentence, safe to show next to the key field.
 *
 * @param {object|null} json the parsed body, or null when it did not parse
 */
export function readSearchAnswer(provider, status, json) {
  const label = (SEARCH_PROVIDERS[provider] || {}).label || 'The search service';
  const code = Number(status) || 0;
  if (code >= 200 && code < 300 && json && typeof json === 'object') {
    return { state: 'ok', results: resultsOf(provider, json), message: '' };
  }
  if (code === 401 || code === 403 || code === 422) {
    return { state: 'no-key', results: [], message: label + ' did not accept the key. Check it in Settings.' };
  }
  if (code === 402 || code === 429) {
    return { state: 'quota', results: [], message: label + ' has no free queries left right now.' };
  }
  return {
    state: 'error', results: [],
    message: label + ' could not be read' + (code ? ' (HTTP ' + code + ')' : '') + '.'
  };
}

/** The one line the Test button shows for a saved search key. */
export function searchTestOutcome(provider, answer) {
  const label = (SEARCH_PROVIDERS[provider] || {}).label || 'The search service';
  if (!answer || answer.state !== 'ok') return { ok: false, error: (answer && answer.message) || (label + ' did not answer.') };
  const profiles = answer.results.filter(r => linkedinUrlForExport(r.url));
  if (!profiles.length) {
    return {
      ok: false,
      error: 'The key was accepted, but the answer held no LinkedIn profile for ' + SEARCH_TEST_QUERY +
        ' (' + answer.results.length + ' results).'
    };
  }
  return {
    ok: true,
    message: 'OK — ' + label + ' returned ' + profiles.length + ' LinkedIn profile' + (profiles.length === 1 ? '' : 's') +
      ' for ' + SEARCH_TEST_QUERY
  };
}
