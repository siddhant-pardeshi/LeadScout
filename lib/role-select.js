// LeadScout — the designation list a page filters with.
//
// lib/designations.js decides what a job title names. This turns that rule
// into the list on the popup, the results page and the workspace, so all three
// offer the same entries, in the same order, with the same counts — and none
// of them offers a role that nobody on screen holds.

import { roleOptions } from './designations.js';

/**
 * Rebuilds `select` from `people` (everyone on screen, not only the rows the
 * other filters leave) and keeps `chosen` selected while it is still offered.
 *
 * @param {HTMLSelectElement|null} select
 * @param {Array<{designation:string}|null>} people
 * @param {string} chosen   the role id, or '' for every designation
 * @returns {string} the role to keep: `chosen`, or '' when nobody names it now
 */
export function fillRoleSelect(select, people, chosen) {
  if (!select) return chosen || '';
  const list = roleOptions(people);
  const frag = document.createDocumentFragment();
  const all = document.createElement('option');
  all.value = '';
  all.textContent = list.total ? 'All designations (' + list.total + ')' : 'All designations';
  frag.appendChild(all);
  const offered = new Set(['']);
  for (const group of list.groups) {
    const el = document.createElement('optgroup');
    el.label = group.label;
    for (const role of group.roles) {
      offered.add(role.id);
      const o = document.createElement('option');
      o.value = role.id;
      o.textContent = role.label + ' (' + role.count + ')';
      el.appendChild(o);
    }
    frag.appendChild(el);
  }
  select.textContent = '';
  select.appendChild(frag);
  const keep = offered.has(chosen) ? chosen : '';
  select.value = keep;
  select.classList.toggle('on', !!keep);
  return keep;
}
