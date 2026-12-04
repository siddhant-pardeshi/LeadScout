// LeadScout — the still picture of the README hero.
//
// assets/hero.svg is a 14-second loop. README shows assets/hero-static.svg
// instead when the visitor's system asks for reduced motion, so the still must
// always be the same drawing. This derives it from the animated file: it takes
// every animation at one moment of the cycle, writes that value into the
// element the animation moves, and removes the animations.
//
//   node tools/hero-static.mjs
//
// Run it after any change to assets/hero.svg.

import fs from 'node:fs';

const SOURCE = new URL('../assets/hero.svg', import.meta.url);
const TARGET = new URL('../assets/hero-static.svg', import.meta.url);

// The length of the hero's loop, which every timed animation shares.
const CYCLE_SECONDS = 14;

// Where in the cycle to stop, as a share of it. 0.69 is the moment the table is
// complete: every row is in, the three profiles that were found have arrived,
// and no filter has been chosen yet.
const STOP_AT = 0.69;

const attrsOf = (text) => Object.fromEntries([...text.matchAll(/([\w:-]+)="([^"]*)"/g)].map(m => [m[1], m[2]]));
// "0;0.3571;1", "0 14" and "1, 0.5" are all lists of numbers.
const num = (v) => v.trim().split(/[;\s,]+/).map(Number);

/** The value an animation holds at `share` of its cycle. */
function valueAt(attrs, share) {
  const values = (attrs.values || '').split(';');
  if (!values.length) return '';
  const times = attrs.keyTimes ? num(attrs.keyTimes) : values.map((_, i) => i / (values.length - 1));
  let i = 0;
  while (i + 1 < times.length && times[i + 1] <= share) i++;
  if (i + 1 >= values.length || attrs.calcMode === 'discrete') return values[i];
  const span = times[i + 1] - times[i];
  const t = span > 0 ? (share - times[i]) / span : 0;
  const a = num(values[i]);
  const b = num(values[i + 1]);
  if (a.length !== b.length || a.some(Number.isNaN)) return values[i];
  return a.map((x, k) => String(Math.round((x + (b[k] - x) * t) * 1000) / 1000)).join(' ');
}

/**
 * The start tag of the element an animation moves: its parent. An animation is
 * always a direct child of that element, so this walks back over the tags
 * between them, over any closed children, to the enclosing start tag.
 */
function parentStartOf(svg, from) {
  const tags = [...svg.slice(0, from).matchAll(/<\/?([a-zA-Z][\w:-]*)\b[^>]*?(\/?)>/g)];
  let depth = 0;
  for (let i = tags.length - 1; i >= 0; i--) {
    const tag = tags[i];
    if (tag[0].startsWith('</')) depth++;
    else if (tag[0].endsWith('/>')) continue;
    else if (depth === 0) return { index: tag.index, length: tag[0].length, text: tag[0] };
    else depth--;
  }
  return null;
}

function setAttr(tag, name, value) {
  const re = new RegExp('\\s' + name + '="[^"]*"');
  return re.test(tag) ? tag.replace(re, ` ${name}="${value}"`) : tag.replace(/\s*\/?>$/, (end) => ` ${name}="${value}"${end}`);
}

let svg = fs.readFileSync(SOURCE, 'utf8');
// One at a time, the last one first, each found again in the text as it is
// now: an edit changes the length, and a remembered position would be stale.
const ANIMATION = /<(animate|animateTransform|animateMotion)\b([^>]*?)\/>/g;
let removed = 0;
for (let match = [...svg.matchAll(ANIMATION)].pop(); match; match = [...svg.matchAll(ANIMATION)].pop()) {
  const [whole, kind, body] = match;
  const attrs = attrsOf(body);
  const parent = parentStartOf(svg, match.index);
  if (!parent) throw new Error('an animation with no element to move: ' + whole.slice(0, 60));
  // Out first: writing the value into the parent changes the text before the
  // animation, and would move it under the knife.
  svg = svg.slice(0, match.index) + svg.slice(match.index + whole.length);
  if (kind !== 'animateMotion') {
    // An animation without keyTimes repeats on its own shorter clock.
    const dur = Number.parseFloat(attrs.dur);
    const value = valueAt(attrs, attrs.keyTimes ? STOP_AT : dur ? (STOP_AT * CYCLE_SECONDS) % dur / dur : 1);
    const tag = setAttr(parent.text,
      kind === 'animateTransform' ? 'transform' : attrs.attributeName,
      kind === 'animateTransform' ? `${attrs.type}(${value})` : value);
    svg = svg.slice(0, parent.index) + tag + svg.slice(parent.index + parent.length);
  }
  removed++;
}

// An animation taken out of the picture leaves its indentation behind on a
// line of its own: those lines are now empty, so they carry nothing.
svg = svg.replace(/^[ \t]+$/gm, '');

// The still has no clock: say so where the file describes itself.
svg = svg.replace(/<desc id="hero-desc">[\s\S]*?<\/desc>/,
  '<desc id="hero-desc">The same demonstration as the animated hero, standing still: three companies researched, ' +
  'five people in the table, and one profile cell left empty because none was found. Fictional demo data.</desc>');

fs.writeFileSync(TARGET, svg);
console.log(`assets/hero-static.svg written from assets/hero.svg: ${removed} animations removed, stopped at ${(STOP_AT * 100).toFixed(0)}% of the cycle.`);
