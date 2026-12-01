#!/usr/bin/env node
'use strict';

// Local validator for this pack. No dependencies beyond Node itself.
//
// Checks, per CONTRIBUTING.md:
//   structure        - frontmatter with exactly `name` and `description`,
//                      kebab-case name matching the directory, third-person
//                      description with a `Use when` trigger, required sections
//   eval cases       - a case file per skill, trigger/eval minimums, fixture
//                      directories that exist
//   cross-references - every `skill-name` reference in a SKILL.md resolves
//   routing          - descriptions distinct enough to route, and no two eval
//                      cases contradicting each other about who owns a prompt
//   plugin manifest  - the Claude Code plugin and marketplace manifests agree
//                      with each other and with the CHANGELOG
//
// Exit code: 1 if any error (or any warning with --strict), 0 otherwise.

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SKILLS_DIR = path.join(ROOT, 'skills');
const CASES_DIR = path.join(ROOT, 'evals', 'cases');
const FIXTURES_DIR = path.join(ROOT, 'evals', 'fixtures');
const README = path.join(ROOT, 'README.md');

const REQUIRED_SECTIONS = [
  'Overview',
  'When to Use',
  'Process',
  'Common Rationalizations',
  'Red Flags',
  'Verification',
];

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;

// Skills outside this pack that a negative trigger may hand a prompt to.
//
// Owners used to be checked for shape alone, so `idempotency-and-exactly-onse`
// was a valid owner: kebab-case, not self-referential, and pointing at nothing.
// The routing regression that trigger exists to catch could then never fire,
// and nothing anywhere said so. Listing the external ones explicitly turns a
// typo back into an error while keeping the ability to name a skill we do not
// ship.
//
// Both of these are skills from the general-purpose packs this one deliberately
// does not duplicate -- see the "Deliberately out of scope" note in the roadmap.
const EXTERNAL_OWNERS = new Set([
  'observability-and-instrumentation',
  'performance-optimization',
]);
const STRICT = process.argv.includes('--strict');

const errors = [];
const warnings = [];
const error = (file, msg) => errors.push(`${file}: ${msg}`);
const warn = (file, msg) => warnings.push(`${file}: ${msg}`);

const rel = (p) => path.relative(ROOT, p);

function listSkillDirs() {
  if (!fs.existsSync(SKILLS_DIR)) {
    error('skills/', 'directory does not exist');
    return [];
  }
  return fs
    .readdirSync(SKILLS_DIR, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
}

// Skills listed in the README roster: the FIRST COLUMN of table rows under the
// `## Skills` heading.
//
// Scoped rather than reading every backticked token in every table row. The
// roster is not the only table in the README — `references/` is another, and its
// rows name skills in the second column and artifacts in the first. Harvesting
// those made `idempotency-checklist` a "planned skill", so any skill body that
// backticked it would have errored with "cross-reference to planned skill" about
// a file that exists and is not a skill. That is not hypothetical: it turned up
// while the references table was being written, and was dodged by un-backticking
// the link text — a README bending around a validator heuristic.
// `readmePath` is a parameter only so the roster scoping can be exercised
// against a fixture README; every production caller uses the default.
/**
 * The roster rows in README's `## Skills` section, in document order.
 *
 * Each entry is the backticked skill name in the first cell and the skill that
 * cell's link points at, or null when the row carries no link — which is how a
 * roster row for a skill nobody has written yet looks.
 *
 * `plannedSkills` and `checkRoster` both read the roster, and both go through
 * here so the two cannot come to different conclusions about what is on it.
 */
function rosterEntries(readmePath = README) {
  const entries = [];
  if (!fs.existsSync(readmePath)) return entries;
  let inRoster = false;
  for (const line of fs.readFileSync(readmePath, 'utf8').split('\n')) {
    const heading = line.match(/^## (.+)$/);
    if (heading) {
      inRoster = heading[1].trim() === 'Skills';
      continue;
    }
    if (!inRoster || !line.trimStart().startsWith('|')) continue;
    // `| cell | cell |` splits to ['', ' cell ', ' cell ', ''] — [1] is the first.
    const firstCell = line.split('|')[1];
    if (firstCell === undefined) continue;
    const m = firstCell.match(/`([a-z0-9-]+)`/);
    if (!m || !KEBAB.test(m[1])) continue;
    const link = firstCell.match(/\]\(skills\/([a-z0-9-]+)\/SKILL\.md\)/);
    entries.push({ name: m[1], target: link ? link[1] : null });
  }
  return entries;
}

function plannedSkills(readmePath = README) {
  return new Set(rosterEntries(readmePath).map((e) => e.name));
}

/**
 * The roster lists every skill that exists, and each row links to itself.
 *
 * Two findings, and the first is the one with teeth beyond documentation. The
 * roster is not only the pack's shop window — `plannedSkills` reads it to
 * decide which names are skills-not-yet-written, which is what makes a
 * cross-reference to one an error. The table is load-bearing for a rule, so a
 * skill that never gets a row is a gap in the catalogue *and* in the thing that
 * polices the catalogue.
 *
 * The second finding is a copy-paste that nothing else can see: a row naming
 * one skill while linking to another. `check-links.js` passes, because both
 * paths exist and both resolve; only a check that compares the name against
 * the target notices that the reader is sent somewhere else.
 *
 * A row with no link is left alone: that is a planned skill, which the roster
 * is meant to carry.
 */
function checkRoster(skills, entries) {
  const found = [];
  const listed = new Set(entries.map((e) => e.name));
  for (const skill of skills) {
    if (!listed.has(skill)) {
      found.push(
        `skill \`${skill}\` exists under skills/ but has no row in the README roster — ` +
          'CONTRIBUTING: add it to the table in ## Skills'
      );
    }
  }
  for (const e of entries) {
    if (e.target !== null && e.target !== e.name) {
      found.push(
        `roster row \`${e.name}\` links to skills/${e.target}/SKILL.md, which is a different skill`
      );
    }
  }
  return found;
}

// Hyphens allowed: "Cross-checks" is third person too, and rejecting it pushed
// descriptions toward worse wording to satisfy the pattern (#17).
function isThirdPerson(firstWord) {
  return /^[A-Z][A-Za-z]*(?:-[A-Za-z]+)*s$/.test(firstWord);
}

// The cross-reference rule, as the only rule CONTRIBUTING actually states: a
// backticked kebab token is an error when it names a roster skill that has not
// been written yet, and is left alone otherwise. Returns the offending refs in
// source order, deduplicated.
//
// There is deliberately no catch-all arm for unknown tokens (#17). In a
// distributed-systems pack that vocabulary IS the subject matter — one true
// sentence about `at-least-once` delivery, a `write-ahead` log and a
// `dead-letter` queue produced three warnings, and `exactly-once`,
// `read-after-write`, `dual-write` and `circuit-breaker` behave the same way.
// Wired into CI under --strict those are build failures, and the fix a
// contributor reaches for is to un-backtick correct technical terms. Unknown
// tokens are prose, upstream skills, or terms of art; none is an error.
function plannedCrossReferences(body, selfName, existing, planned) {
  const found = [];
  const seen = new Set();
  for (const m of body.matchAll(/`([a-z0-9-]+)`/g)) {
    const ref = m[1];
    // `!KEBAB.test(ref)` here is deliberately unkillable, and is not dead code.
    // Nothing below pushes except on `planned.has(ref)`, and `plannedSkills`
    // already KEBAB-filters what goes into that set — so a ref failing KEBAB
    // could not have been in `planned` anyway, and no test can distinguish this
    // arm while that filter holds. It is the second line of defence for it:
    // drop the filter over there and this is what still keeps `caching` out.
    // Pinned there instead, in "a first cell that is not a skill name".
    if (!KEBAB.test(ref) || ref === selfName || seen.has(ref)) continue;
    seen.add(ref);
    if (existing.has(ref)) continue;
    if (planned.has(ref)) found.push(ref);
  }
  return found;
}

// Minimal frontmatter parser: top-level `key: value` scalars only, which is
// all the format allows. Returns null (and records errors) on failure.
function parseFrontmatter(content, file) {
  if (!content.startsWith('---\n')) {
    error(file, 'missing YAML frontmatter');
    return null;
  }
  const end = content.indexOf('\n---', 4);
  if (end === -1) {
    error(file, 'frontmatter is not closed with ---');
    return null;
  }
  const fields = {};
  for (const line of content.slice(4, end).split('\n')) {
    if (line.trim() === '') continue;
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!m) {
      error(file, `frontmatter line does not parse as \`key: value\`: ${line.trim()}`);
      return null;
    }
    fields[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
  }
  return fields;
}

// Remove fenced code blocks so their contents are not read as prose.
//
// Tracks which marker opened the block and how long it was, per CommonMark: a
// fence closes only on the SAME character, repeated at least as many times.
// Toggling on any fence-looking line instead desynchronises the moment a block
// contains the other marker — and a ``` line inside a ~~~ example is an ordinary
// thing to write in a repository of skills about writing markdown. The
// consequence was that everything after such a block counted as fenced, so the
// planned-skill cross-reference rule stopped applying for the rest of the file
// while the run stayed green. A false negative, which is the direction nobody
// notices. See issue #19 for the three reproductions.
//
// At most three spaces of indent, per CommonMark — `^\\s*` was wrong. Four or more spaces is an
// indented code block, not a fence, so a line like `    ```` in an example of what a fence looks
// like opened a real one. It only bites when the indented run is unpaired, which is exactly what
// demonstrating a fence produces, and in a repository of skills about writing markdown that is a
// plausible thing to write. Tabs come out right for free, since CommonMark counts one as four
// columns.
//
// An unterminated fence swallows the remainder of the file. That is deliberate:
// the alternative is guessing where the author meant it to close, and reading
// too much as code only ever costs a missed cross-reference, never a false one.
function stripFencedCode(body) {
  const out = [];
  /** @type {{ marker: string, length: number } | null} */
  let fence = null;
  for (const line of body.split('\n')) {
    const opener = line.match(/^ {0,3}(`{3,}|~{3,})/);
    if (fence) {
      if (opener && opener[1][0] === fence.marker && opener[1].length >= fence.length) {
        fence = null;
      }
      continue;
    }
    if (opener) {
      fence = { marker: opener[1][0], length: opener[1].length };
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

// -- routing --------------------------------------------------------------
//
// Routing failures are the dominant real-world skill bug, and they are quiet:
// nothing errors, the wrong skill just answers. Two flavours, per issue #9 — a
// description missing the vocabulary users actually type (false negative), and
// an over-broad description outranking the right skill (false positive). With
// two skills there is nothing to collide with; the collisions arrive around
// five, which is when nobody is looking for them any more.

// Words carrying no routing signal: ordinary grammar, plus the `Use when` and
// `NOT for` scaffolding every description in this pack shares by construction.
// Leaving those in floats every pair's score by roughly a constant, which
// narrows the gap the threshold has to sit in.
const STOP_WORDS = new Set(
  `a an the and or of to for in on at is are be been being use used when where
   not with that this it its as by from into over under after before if then
   than so do does doing what which who whom whose how why can could should
   would may might must will shall you your we our they their he she his her
   them us me my but also about`.split(/\s+/).filter(Boolean)
);

/** Content words of a description, for overlap comparison. */
function descriptionTokens(text) {
  return new Set(
    String(text)
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP_WORDS.has(w))
  );
}

/** Jaccard overlap of two descriptions: 0 shares nothing, 1 is identical. */
function similarity(a, b) {
  const A = descriptionTokens(a);
  const B = descriptionTokens(b);
  if (A.size === 0 || B.size === 0) return 0;
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared / (A.size + B.size - shared);
}

// Measured on this pack rather than picked, because a threshold nobody can
// justify gets raised the first time it fires:
//
//   failure-mode-analysis vs idempotency-and-exactly-once   0.10  distinct
//   failure-mode-analysis vs a drafted resilience-patterns  0.08  sibling domain
//   failure-mode-analysis vs a deliberately over-broad one  0.48  the bug
//   failure-mode-analysis vs itself, lightly reworded       0.88  duplicate
//
// 0.35 sits in the gap — three times the widest legitimate overlap, and clear
// of the over-broad case. The test suite pins all four numbers, so a change to
// the tokeniser that quietly moves them fails there rather than here.
const COLLISION_THRESHOLD = 0.35;

// Returns findings rather than recording them, so the rule can be exercised
// directly on a table of descriptions. Inferring it from validator output would
// only ever prove the green case, and a collision check that cannot fire is the
// same as no collision check.
function findDescriptionCollisions(descriptions) {
  const found = [];
  const names = Object.keys(descriptions).sort();
  for (let i = 0; i < names.length; i++) {
    for (let j = i + 1; j < names.length; j++) {
      const score = similarity(descriptions[names[i]], descriptions[names[j]]);
      if (score < COLLISION_THRESHOLD) continue;
      found.push({
        skill: names[i],
        other: names[j],
        score,
        message:
          'description overlaps `' + names[j] + '` at ' + score.toFixed(2) +
            ' (limit ' + COLLISION_THRESHOLD + '). Two descriptions this close cannot route ' +
          'reliably — whichever happens to rank higher takes prompts belonging to the ' +
          'other, and nothing errors when it does. Narrow both, and give each a NOT ' +
          'clause naming the other.',
      });
    }
  }
  return found;
}

/** Compare prompts on words alone: punctuation and case are not routing signal. */
function normalizePrompt(prompt) {
  return String(prompt)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// A negative trigger carrying an `owner` is a claim about where a prompt
// routes. Two cases can make contradictory claims, and the contradiction is
// invisible in either file on its own — which is the whole reason to check it
// across the set rather than per file.
function findTriggerConflicts(cases) {
  const found = [];
  const positives = new Map(); // prompt -> [skill]
  const negatives = new Map(); // prompt -> [{ skill, owner }]

  for (const name of Object.keys(cases).sort()) {
    const trigger = cases[name].trigger || {};
    for (const t of Array.isArray(trigger.positive) ? trigger.positive : []) {
      if (!t || typeof t.prompt !== 'string') continue;
      const key = normalizePrompt(t.prompt);
      if (!positives.has(key)) positives.set(key, []);
      positives.get(key).push(name);
    }
    for (const t of Array.isArray(trigger.negative) ? trigger.negative : []) {
      if (!t || typeof t.prompt !== 'string') continue;
      const key = normalizePrompt(t.prompt);
      if (!negatives.has(key)) negatives.set(key, []);
      negatives.get(key).push({ skill: name, owner: t.owner });
    }
  }

  for (const [prompt, claimants] of positives) {
    if (claimants.length < 2) continue;
    found.push({
      skill: claimants[0],
      message:
        'positive trigger "' + prompt + '" is also a positive trigger for `' +
        claimants.slice(1).join('`, `') + '`. Both cannot rank first, so one case is ' +
        'asserting a routing result the other contradicts. Give the prompt to whichever ' +
        'skill should win it, and make it a negative trigger of the others.',
    });
  }

  for (const [prompt, claims] of negatives) {
    const claimants = positives.get(prompt) || [];
    for (const claim of claims) {
      if (claimants.includes(claim.skill)) {
        found.push({
          skill: claim.skill,
          message: '"' + prompt + '" is listed as both a positive and a negative trigger',
        });
      }
      if (typeof claim.owner !== 'string') continue;
      for (const claimant of claimants) {
        if (claimant === claim.owner) continue;
        found.push({
          skill: claim.skill,
          message:
            'negative trigger "' + prompt + '" names `' + claim.owner + '` as its owner, ' +
            'but `' + claimant + '` claims the same prompt as a positive trigger. One of ' +
            'the two cases is wrong about where this prompt routes.',
        });
      }
    }
  }
  return found;
}

// A negative trigger naming an in-pack owner is a claim the owner's own case
// can confirm: the owner carries the prompt as a positive trigger. When it does
// not, the claim is unverified (#43). That is allowed, deliberately. Requiring
// an exact match would either bloat the owner's positives with paraphrases of
// one question, or flatten every skill's negatives into one blessed wording and
// throw away the spread of phrasings, which is a small routing corpus in itself.
// So they are listed in UNCORROBORATED_FILE instead. A new one has to be added
// there by hand, which makes it a reviewed decision rather than an accident, and
// an entry that stops being true has to be removed, so the list only shrinks
// honestly.
const UNCORROBORATED_FILE = path.join(ROOT, 'evals', 'uncorroborated.json');

const uncorroboratedKey = (u) =>
  [u.skill, u.owner, normalizePrompt(u.prompt)].join('\u0000');

/** Negative triggers whose in-pack owner does not carry the prompt as a positive. */
function findUncorroborated(cases) {
  const found = [];
  for (const skill of Object.keys(cases)) {
    const trigger = cases[skill].trigger || {};
    for (const t of Array.isArray(trigger.negative) ? trigger.negative : []) {
      if (!t || typeof t.prompt !== 'string' || typeof t.owner !== 'string') continue;
      // An owner outside the pack has no case here to ask.
      const owner = cases[t.owner];
      if (!owner) continue;
      const positives = (owner.trigger && Array.isArray(owner.trigger.positive))
        ? owner.trigger.positive
        : [];
      const wanted = normalizePrompt(t.prompt);
      if (positives.some((q) => q && typeof q.prompt === 'string' && normalizePrompt(q.prompt) === wanted)) {
        continue;
      }
      found.push({ skill, prompt: t.prompt, owner: t.owner });
    }
  }
  const order = (u) => [u.skill, u.owner, normalizePrompt(u.prompt)].join('\u0000');
  return found.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
}

/** Parse the list file. A broken list is reported, never read as empty. */
function parseUncorroboratedList(text) {
  const problems = [];
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    return { entries: [], problems: [`does not parse as JSON: ${e.message}`] };
  }
  if (!Array.isArray(data)) {
    return { entries: [], problems: ['must be a JSON array of {skill, prompt, owner}'] };
  }
  const entries = [];
  const seen = new Set();
  data.forEach((u, i) => {
    const missing = ['skill', 'prompt', 'owner'].filter(
      (k) => !u || typeof u[k] !== 'string' || u[k].trim() === ''
    );
    if (missing.length) {
      problems.push(`entry ${i} is missing ${missing.join(', ')}`);
      return;
    }
    const key = uncorroboratedKey(u);
    if (seen.has(key)) {
      problems.push(`entry ${i} ("${u.prompt}" in ${u.skill}) is listed twice`);
      return;
    }
    seen.add(key);
    entries.push({ skill: u.skill, prompt: u.prompt, owner: u.owner });
  });
  return { entries, problems };
}

/** What differs between the uncorroborated triggers found and the ones listed. */
function compareUncorroborated(found, listed) {
  const findings = [];
  const listedKeys = new Set(listed.map(uncorroboratedKey));
  const foundKeys = new Set(found.map(uncorroboratedKey));
  for (const u of found) {
    if (listedKeys.has(uncorroboratedKey(u))) continue;
    findings.push({
      skill: u.skill,
      message:
        'negative trigger "' + u.prompt + '" names `' + u.owner + '`, which does not ' +
        'carry it as a positive trigger, and it is not listed in evals/uncorroborated.json. ' +
        'Either make it a positive trigger of `' + u.owner + '`, or add it to the list ' +
        'so the unverified claim is a decision someone reviewed.',
    });
  }
  for (const u of listed) {
    if (foundKeys.has(uncorroboratedKey(u))) continue;
    findings.push({
      skill: u.skill,
      message:
        'evals/uncorroborated.json lists "' + u.prompt + '" (owner `' + u.owner + '`), ' +
        'which is stale: the owner now carries it, or the trigger was reworded or ' +
        'removed. Remove the entry so the list records only real gaps.',
    });
  }
  return findings;
}

function checkSkill(name, existing, planned) {
  const file = rel(path.join(SKILLS_DIR, name, 'SKILL.md'));
  const abs = path.join(SKILLS_DIR, name, 'SKILL.md');
  if (!fs.existsSync(abs)) {
    error(file, 'SKILL.md is missing');
    return null;
  }
  const content = fs.readFileSync(abs, 'utf8');

  // -- frontmatter --------------------------------------------------------
  const fm = parseFrontmatter(content, file);
  const description = fm && typeof fm.description === 'string' ? fm.description : null;
  if (fm) {
    const keys = Object.keys(fm).sort();
    if (keys.join(',') !== 'description,name') {
      error(file, `frontmatter must contain exactly \`name\` and \`description\`, found: ${keys.join(', ') || '(none)'}`);
    }
    if (fm.name !== undefined) {
      if (!KEBAB.test(fm.name)) {
        error(file, `\`name\` is not kebab-case: ${fm.name}`);
      }
      if (fm.name !== name) {
        error(file, `\`name\` (${fm.name}) does not match directory name (${name})`);
      }
    }
    if (fm.description !== undefined) {
      const firstWord = fm.description.split(/\s+/)[0] || '';
      if (!isThirdPerson(firstWord)) {
        error(file, `description must start in third person (e.g. "Designs", "Reviews"), found: "${firstWord}"`);
      }
      if (!/\bUse when\b/.test(fm.description)) {
        error(file, 'description must contain at least one `Use when` trigger');
      }
    }
  }

  // -- required sections --------------------------------------------------
  const headings = new Set(
    [...content.matchAll(/^## (.+)$/gm)].map((m) => m[1].trim())
  );
  for (const section of REQUIRED_SECTIONS) {
    if (!headings.has(section)) {
      error(file, `required section missing: ## ${section}`);
    }
  }

  // -- cross-references ---------------------------------------------------
  // Only the rule CONTRIBUTING actually states: do not cross-reference a skill
  // that is on the roster but not written yet. See `plannedCrossReferences`
  // for why an unknown token is deliberately not reported at all.
  const body = stripFencedCode(content.slice(content.indexOf('\n---') + 4));
  for (const ref of plannedCrossReferences(body, name, existing, planned)) {
    error(file, `cross-reference to planned skill \`${ref}\` — CONTRIBUTING: do not cross-reference a skill that does not exist yet`);
  }

  return description;
}

function checkEvalCase(name, skillCount, knownOwners) {
  const abs = path.join(CASES_DIR, `${name}.json`);
  const file = rel(abs);
  if (!fs.existsSync(abs)) {
    error(file, `missing eval case for skill \`${name}\``);
    return null;
  }
  let data;
  try {
    data = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (e) {
    error(file, `does not parse as JSON: ${e.message}`);
    return null;
  }

  if (data.skill_name !== name) {
    error(file, `skill_name (${data.skill_name}) does not match file name (${name})`);
  }

  const positive = data.trigger && Array.isArray(data.trigger.positive) ? data.trigger.positive : [];
  const negative = data.trigger && Array.isArray(data.trigger.negative) ? data.trigger.negative : [];
  if (positive.length < 3) {
    error(file, `at least 3 positive triggers required, found ${positive.length}`);
  }

  // `top_k` is the whole assertion a positive trigger makes, and it was never
  // checked. A value at or above the size of the pack says "rank somewhere in
  // the list", which every skill satisfies by existing — a trigger that cannot
  // fail, recorded as though it had been verified.
  for (const t of positive) {
    if (!t || typeof t.prompt !== 'string') continue;
    if (!Number.isInteger(t.top_k) || t.top_k < 1) {
      error(file, `positive trigger "${t.prompt}" has top_k=${JSON.stringify(t.top_k)}; it must be an integer >= 1`);
    } else if (t.top_k >= skillCount) {
      error(
        file,
        `positive trigger "${t.prompt}" has top_k=${t.top_k}, which is the whole pack ` +
          `(${skillCount} skills). Every skill satisfies that, so the trigger asserts nothing.`
      );
    }
  }
  if (negative.length < 2) {
    error(file, `at least 2 negative triggers required, found ${negative.length}`);
  }

  // An `owner` is what turns a negative trigger from a vague "not this one" into
  // a routing assertion: it names the skill that should have won, so an
  // over-broad description shows up as a regression against a stated expectation
  // rather than as a complaint nobody can act on. Owners are frequently skills
  // outside this pack, so existence is not checked — only that the claim is
  // well-formed and not self-referential.
  const owned = negative.filter((t) => t && typeof t.owner === 'string' && t.owner.trim() !== '');
  if (owned.length < 2) {
    error(
      file,
      `at least 2 negative triggers must name an \`owner\`, found ${owned.length}. ` +
        'Without one, a negative trigger records that this skill lost a prompt but not ' +
        'who should have won it, which is the half that catches an over-broad description.'
    );
  }
  for (const t of owned) {
    if (!KEBAB.test(t.owner)) {
      error(file, `negative trigger owner is not kebab-case: ${t.owner}`);
    } else if (!knownOwners.has(t.owner)) {
      error(
        file,
        `negative trigger "${t.prompt}" names \`${t.owner}\` as its owner, which is neither ` +
          'a skill in this pack nor one of the external skills in EXTERNAL_OWNERS. A ' +
          'misspelled owner points the routing claim at nothing and passes every other ' +
          'check, so the regression it exists to catch can never fire. Fix the spelling, ' +
          'or add the skill to EXTERNAL_OWNERS with a line saying where it comes from.'
      );
    }
    if (t.owner === name) {
      error(
        file,
        `negative trigger "${t.prompt}" names this skill as its own owner — it cannot ` +
          'both belong here and be a prompt this skill should lose.'
      );
    }
  }

  const evals = Array.isArray(data.evals) ? data.evals : [];
  const behavioral = evals.filter((e) => Array.isArray(e.expectations) && e.expectations.length > 0);
  if (behavioral.length < 1) {
    error(file, 'at least 1 behavioral eval with a populated expectations[] is required');
  }

  for (const ev of evals) {
    for (const fixture of Array.isArray(ev.files) ? ev.files : []) {
      const dir = path.join(FIXTURES_DIR, fixture);
      if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
        error(file, `eval ${ev.id}: files[] entry \`${fixture}\` does not resolve to a directory under evals/fixtures/`);
      } else if (fs.readdirSync(dir).length === 0) {
        warn(file, `eval ${ev.id}: fixture directory \`${fixture}\` is empty`);
      }
    }
  }

  return data;
}

/**
 * Language tags a fixture directory may be suffixed with.
 *
 * Explicit rather than "any suffix": the orphan check exists to catch fixture
 * directories nothing references, and accepting `<skill>-<anything>` would give
 * that up — a directory misspelled once would pass forever.
 */
const FIXTURE_LANGUAGE_SUFFIXES = new Set([
  'go', 'rust', 'java', 'kotlin', 'scala', 'swift', 'elixir', 'ruby', 'php',
  'ts', 'typescript', 'js', 'javascript', 'py', 'python', 'cs', 'csharp',
]);

/**
 * The skill a fixture directory belongs to, or null if nothing claims it.
 *
 * A skill may carry one fixture directory per language: an eval's `files` entry
 * names a directory and the whole directory becomes the workspace, so a second
 * language cannot simply be dropped in beside the first without changing what
 * the eval measures (#8).
 *
 * Overlapping skill names need no ordering rule: the suffix must be a single
 * language tag, so given `money-movement` and `money-movement-correctness`,
 * only the longer one can claim `money-movement-correctness-go` — the shorter
 * would have to accept `correctness-go` as a language. Sorting by length first
 * was in an earlier version of this; a mutation test showed it changed nothing,
 * so it is gone rather than left as decoration.
 */
function fixtureOwner(dirName, skills) {
  if (skills.includes(dirName)) return dirName;
  for (const skill of skills) {
    if (!dirName.startsWith(`${skill}-`)) continue;
    const suffix = dirName.slice(skill.length + 1);
    if (FIXTURE_LANGUAGE_SUFFIXES.has(suffix)) return skill;
  }
  return null;
}

/**
 * Directories are injectable so a test can drive this against a temp tree.
 * Without that, a mutation deleting the fixture branch entirely still passed —
 * `fixtureOwner` was covered, but nothing checked it was wired to anything.
 */
function checkOrphans(skills, { casesDir = CASES_DIR, fixturesDir = FIXTURES_DIR } = {}) {
  const found = [];
  const record = (file, msg) => {
    found.push(`${file}: ${msg}`);
    warn(file, msg);
  };
  if (fs.existsSync(casesDir)) {
    for (const f of fs.readdirSync(casesDir)) {
      if (f.endsWith('.json') && !skills.includes(f.replace(/\.json$/, ''))) {
        record(rel(path.join(casesDir, f)), 'case file has no corresponding skill');
      }
    }
  }
  if (fs.existsSync(fixturesDir)) {
    for (const d of fs.readdirSync(fixturesDir, { withFileTypes: true })) {
      if (d.isDirectory() && !fixtureOwner(d.name, skills)) {
        record(rel(path.join(fixturesDir, d.name)), 'fixture directory has no corresponding skill');
      }
    }
  }
  return found;
}

// The newest released version in a Keep a Changelog file: the first
// `## [x.y.z]` heading, skipping `## [Unreleased]`. Null if there is none.
function latestReleasedVersion(changelogText) {
  for (const line of changelogText.split('\n')) {
    const m = line.match(/^## \[(\d+\.\d+\.\d+)\]/);
    if (m) return m[1];
  }
  return null;
}

const readJson = (file, label, found) => {
  if (!fs.existsSync(file)) {
    found.push(`${label}: missing; the pack installs as a Claude Code plugin from this file`);
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    found.push(`${label}: not valid JSON (${e.message})`);
    return null;
  }
};

/**
 * The plugin manifest, the marketplace entry and the CHANGELOG agree.
 *
 * `claude plugin validate` checks each manifest's shape. It cannot know three
 * things that are specific to how this pack ships, each of which fails without
 * an error anywhere — the plugin installs, and is wrong:
 *
 * - **A pinned version that never moves.** Setting `version` in plugin.json
 *   keeps installed users on it until it changes. A release that bumps the
 *   CHANGELOG and not the manifest never reaches anyone who already installed.
 *   So the manifest version must be the newest released CHANGELOG version.
 * - **A `skills` list on the marketplace entry.** When the entry's source is
 *   the marketplace root, listing skills there loads only those and stops the
 *   `skills/` scan. The next skill added to the pack would silently not ship.
 * - **Two names, or two versions, for one plugin.** `enabledPlugins` uses the
 *   entry's name and components are namespaced under the manifest's; the
 *   manifest's version overrides the entry's. A mismatch is a catalogue that
 *   describes something other than what installs.
 *
 * `root` is injectable so a test can drive this against a temp tree.
 */
function checkPluginManifest(root = ROOT) {
  const found = [];
  const dir = path.join(root, '.claude-plugin');
  const pluginFile = path.join(dir, 'plugin.json');
  const marketFile = path.join(dir, 'marketplace.json');
  const shown = (f) => path.relative(root, f);
  const P = shown(pluginFile);
  const M = shown(marketFile);
  const plugin = readJson(pluginFile, P, found);
  const market = readJson(marketFile, M, found);
  if (!plugin || !market) return found;

  if (typeof plugin.name !== 'string' || !KEBAB.test(plugin.name)) {
    found.push(`${P}: name ${JSON.stringify(plugin.name)} must be kebab-case`);
  }

  const entries = Array.isArray(market.plugins) ? market.plugins : [];
  const entry = entries.find((e) => e && e.name === plugin.name);
  if (!entry) {
    found.push(
      `${M}: no plugin entry is named ${JSON.stringify(plugin.name)}, the name in ${P}. ` +
        'enabledPlugins would use one name and the skills would be namespaced under the other'
    );
  } else {
    if (entry.source !== './' && entry.source !== '.') {
      found.push(
        `${M}: entry ${JSON.stringify(entry.name)} has source ${JSON.stringify(entry.source)}; ` +
          'it must be "./", the directory that holds skills/ and this manifest'
      );
    }
    if (entry.skills !== undefined) {
      found.push(
        `${M}: entry ${JSON.stringify(entry.name)} lists skills. With the marketplace root as ` +
          'source, that loads only the listed ones and stops the skills/ scan, so a skill ' +
          'added later would silently not ship. Remove the list'
      );
    }
    if (entry.version !== undefined && entry.version !== plugin.version) {
      found.push(
        `${M}: entry version ${JSON.stringify(entry.version)} differs from ${P} ` +
          `version ${JSON.stringify(plugin.version)}, which is the one that installs`
      );
    }
  }

  const changelog = path.join(root, 'CHANGELOG.md');
  const released = fs.existsSync(changelog)
    ? latestReleasedVersion(fs.readFileSync(changelog, 'utf8'))
    : null;
  if (typeof plugin.version !== 'string') {
    found.push(`${P}: version is missing; pin it to the newest CHANGELOG release`);
  } else if (released === null) {
    found.push(`${shown(changelog)}: no released version heading to check ${P} against`);
  } else if (plugin.version !== released) {
    found.push(
      `${P}: version ${plugin.version} is not the newest CHANGELOG release ${released}. ` +
        'The version pins installed users, so a release that does not bump it never reaches them'
    );
  }
  return found;
}

function main() {
  const skills = listSkillDirs();
  const existing = new Set(skills);
  const planned = plannedSkills();

  // In-pack skills plus the external ones we deliberately route to.
  const knownOwners = new Set([...skills, ...EXTERNAL_OWNERS]);

  const descriptions = {};
  const cases = {};
  for (const name of skills) {
    const description = checkSkill(name, existing, planned);
    if (description) descriptions[name] = description;
    const data = checkEvalCase(name, skills.length, knownOwners);
    if (data) cases[name] = data;
  }
  // Cross-skill, so they run once over the collected set rather than per skill.
  for (const f of findDescriptionCollisions(descriptions)) {
    error(rel(path.join(SKILLS_DIR, f.skill, 'SKILL.md')), f.message);
  }
  for (const f of findTriggerConflicts(cases)) {
    error(rel(path.join(CASES_DIR, f.skill + '.json')), f.message);
  }
  const list = fs.existsSync(UNCORROBORATED_FILE)
    ? parseUncorroboratedList(fs.readFileSync(UNCORROBORATED_FILE, 'utf8'))
    : { entries: [], problems: [] };
  for (const problem of list.problems) error(rel(UNCORROBORATED_FILE), problem);
  for (const f of compareUncorroborated(findUncorroborated(cases), list.entries)) {
    error(rel(path.join(CASES_DIR, f.skill + '.json')), f.message);
  }
  checkOrphans(skills);
  for (const message of checkRoster(skills, rosterEntries())) {
    error(rel(README), message);
  }
  for (const finding of checkPluginManifest()) {
    errors.push(finding);
  }

  for (const e of errors) console.error(`ERROR ${e}`);
  for (const w of warnings) console.error(`WARN  ${w}`);

  const summary =
    `${skills.length} skill(s) checked: ${errors.length} error(s), ${warnings.length} warning(s), ` +
    `${list.entries.length} listed uncorroborated negative trigger(s)`;
  if (errors.length > 0 || (STRICT && warnings.length > 0)) {
    console.error(summary);
    process.exit(1);
  }
  console.log(summary);
}

// Run only as a CLI. Required as a module (by the test suite) this exports the pure
// helpers instead, so `stripFencedCode` can be exercised directly rather than inferred
// from validator output — the fence bugs in #19 were all false *negatives*, which a
// pass/fail check on the whole run cannot see.
if (require.main === module) {
  main();
} else {
  module.exports = {
    stripFencedCode,
    parseFrontmatter,
    plannedSkills,
    rosterEntries,
    checkRoster,
    isThirdPerson,
    plannedCrossReferences,
    descriptionTokens,
    similarity,
    normalizePrompt,
    findDescriptionCollisions,
    findTriggerConflicts,
    findUncorroborated,
    compareUncorroborated,
    parseUncorroboratedList,
    COLLISION_THRESHOLD,
    EXTERNAL_OWNERS,
    fixtureOwner,
    checkOrphans,
    checkPluginManifest,
    latestReleasedVersion,
  };
}
