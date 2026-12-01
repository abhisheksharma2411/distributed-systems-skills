#!/usr/bin/env node
'use strict';

// Tests for the pure helpers in validate-skills.js. No dependencies beyond Node's
// own test runner.
//
// These exist because the fence bugs in #19 were all false *negatives*: the
// validator stayed green while silently skipping the rest of a file. A pass/fail
// check on the whole run cannot see that, so the stripper is exercised directly.
//
// Run: node --test scripts/

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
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
  fixtureOwner,
  checkOrphans,
  EXTERNAL_OWNERS,
  checkPluginManifest,
  latestReleasedVersion,
} = require('./validate-skills.js');

// Built rather than written literally so this file does not contain fences that
// confuse the very tooling it is testing — including its own editors.
const B = '`'.repeat(3);
const T = '~'.repeat(3);
const MARKER = 'PROSE-AFTER';

/** Did prose following the block survive the strip? */
const proseSurvives = (lines) => stripFencedCode(lines.join('\n')).includes(MARKER);

test('an ordinary fenced block is stripped and the prose after it survives', () => {
  assert.equal(proseSurvives([B, 'secret-code', B, MARKER]), true);
  assert.equal(stripFencedCode([B, 'secret-code', B, MARKER].join('\n')).includes('secret-code'), false);
});

test('a ``` inside a ~~~ block does not close it (#19)', () => {
  // The desync that made everything after such a block count as fenced, so the
  // cross-reference rule stopped applying for the rest of the file — silently.
  assert.equal(proseSurvives([T, 'inside', B, 'still inside', T, MARKER]), true);
});

test('a ~~~ inside a ``` block does not close it either', () => {
  assert.equal(proseSurvives([B, 'inside', T, 'still inside', B, MARKER]), true);
});

test('a shorter run does not close a longer fence (#20)', () => {
  // ``` cannot close ````. Tracking length fixes this and the mixed-marker case
  // as one rule rather than two special cases.
  assert.equal(proseSurvives(['`'.repeat(4), 'inside', B, 'still inside', '`'.repeat(4), MARKER]), true);
});

test('a longer run does close a shorter fence, per CommonMark', () => {
  assert.equal(proseSurvives([B, 'inside', '`'.repeat(4), MARKER]), true);
});

test('four spaces of indent is an indented code block, not a fence (#20)', () => {
  // Writing an example of what a fence looks like must not open a real one.
  assert.equal(proseSurvives(['    ' + B, '    not really a fence', '', MARKER]), true);
});

test('up to three spaces of indent still opens a fence, per CommonMark', () => {
  for (const indent of ['', ' ', '  ', '   ']) {
    assert.equal(
      stripFencedCode([indent + B, 'secret-code', indent + B, MARKER].join('\n')).includes('secret-code'),
      false,
      `indent of ${indent.length} space(s) should still open a fence`
    );
  }
});

test('an unterminated fence swallows the rest of the file, deliberately', () => {
  // Reading too much as code costs a missed cross-reference; guessing where the
  // author meant it to close could produce a false one.
  assert.equal(proseSurvives([B, 'inside', MARKER]), false);
});

test('info strings on the opening fence are allowed', () => {
  assert.equal(proseSurvives([B + 'js', 'secret-code', B, MARKER]), true);
});

test('parseFrontmatter reads a well-formed header', () => {
  const fields = parseFrontmatter(
    ['---', 'name: some-skill', 'description: Does a thing. Use when you need it.', '---', '', 'Body.'].join('\n'),
    'SKILL.md'
  );
  assert.equal(fields.name, 'some-skill');
  assert.match(fields.description, /Use when/);
});

// -- routing: description collisions ---------------------------------------
//
// The threshold is only defensible if the numbers behind it are pinned. These
// are the four measurements quoted in validate-skills.js; if a change to the
// tokeniser moves them, that shows up here rather than as a threshold someone
// raises to make the build pass.

const FMA =
  'Enumerates the ways an operation can partially fail at design time, before the happy ' +
  'path is written, and specifies deliberate behavior for each one. Use when designing a ' +
  'feature or checkout flow that calls a database, queue, or third-party API. Use when ' +
  'asking what should happen if a dependency times out or is slow. Use when writing a ' +
  'design document or ADR for something with external dependencies. NOT for diagnosing ' +
  'something that is already broken.';

const IDEM =
  'Designs and reviews side-effecting operations so that retries, replays, and concurrent ' +
  'duplicates produce exactly one effect. Use when writing or reviewing code that charges ' +
  'money, sends messages, mutates inventory, or calls a non-transactional external API. ' +
  'Use when adding retries, queue consumers, webhooks, or agent tool calls that mutate ' +
  'state. Use when investigating duplicate charges, double-sent notifications, or drifted ' +
  'balances.';

// A sibling that legitimately overlaps in domain — issue #9 names this exact pair
// as one that "both legitimately match what happens when this dependency goes down".
const RESILIENCE =
  'Applies retry, timeout, circuit-breaker and bulkhead patterns so a failing dependency ' +
  'degrades the caller instead of taking it down. Use when adding retries or timeouts to ' +
  'an outbound call. Use when a slow dependency is causing cascading failures. Use when ' +
  'choosing a backoff strategy or deciding what to do when a circuit opens. NOT for ' +
  'enumerating failure modes at design time.';

// The bug: a description broad enough to outrank the skill that should win.
const OVER_BROAD =
  'Reviews any operation that calls a database, queue, or third-party API and specifies ' +
  'what should happen when it partially fails at design time, before the happy path is ' +
  'written. Use when designing a feature or checkout flow. Use when asking what happens ' +
  'if a dependency times out. Use when writing a design document or ADR.';

test('legitimately distinct skills score well under the threshold', () => {
  assert.ok(similarity(FMA, IDEM) < 0.15, `distinct pair scored ${similarity(FMA, IDEM)}`);
  assert.ok(similarity(FMA, RESILIENCE) < 0.15, `sibling pair scored ${similarity(FMA, RESILIENCE)}`);
  assert.ok(similarity(IDEM, RESILIENCE) < 0.15);
});

test('an over-broad description scores above the threshold', () => {
  const score = similarity(FMA, OVER_BROAD);
  assert.ok(score >= COLLISION_THRESHOLD, `over-broad description scored only ${score}`);
});

test('a reworded duplicate scores near 1', () => {
  const reworded = FMA.replace('Enumerates', 'Lists').replace('deliberate behavior', 'intentional behaviour');
  assert.ok(similarity(FMA, reworded) > 0.8);
});

test('the threshold sits in the gap between legitimate overlap and the bug', () => {
  // The property the number has to have. Stated as a test so raising it to
  // silence a real collision breaks something visible.
  const widestLegitimate = Math.max(
    similarity(FMA, IDEM), similarity(FMA, RESILIENCE), similarity(IDEM, RESILIENCE)
  );
  assert.ok(widestLegitimate < COLLISION_THRESHOLD, 'threshold would fail a legitimate pair');
  assert.ok(COLLISION_THRESHOLD < similarity(FMA, OVER_BROAD), 'threshold would miss the bug');
});

test('similarity is symmetric, and 1 only for identical content', () => {
  assert.equal(similarity(FMA, IDEM), similarity(IDEM, FMA));
  assert.equal(similarity(FMA, FMA), 1);
  assert.equal(similarity('', ''), 0);
});

test('shared boilerplate alone does not make two descriptions look alike', () => {
  // Every description in the pack contains `Use when` and `NOT for`. If that
  // scaffolding counted, every pair would float upward and the threshold would
  // have nowhere to sit.
  const a = 'Designs alpha. Use when doing the alpha work. NOT for beta.';
  const b = 'Reviews gamma. Use when doing the gamma task. NOT for delta.';
  assert.equal(similarity(a, b), 0, 'scaffolding alone should share nothing');
});

test('collisions are found between every pair, not just adjacent ones', () => {
  const found = findDescriptionCollisions({ 'a-skill': FMA, 'b-skill': IDEM, 'c-skill': OVER_BROAD });
  // a↔c collide; they are not adjacent once the names are sorted.
  assert.equal(found.length, 1);
  assert.equal(found[0].skill, 'a-skill');
  assert.equal(found[0].other, 'c-skill');
  assert.match(found[0].message, /cannot route/);
});

test('a distinct catalogue produces no collisions', () => {
  assert.deepEqual(findDescriptionCollisions({ fma: FMA, idem: IDEM, res: RESILIENCE }), []);
});

// -- routing: contradictory trigger claims ---------------------------------

const caseFor = (positive, negative) => ({ trigger: { positive, negative } });
const p = (prompt) => ({ prompt, top_k: 3 });

test('two skills claiming the same prompt as positive is a conflict', () => {
  const found = findTriggerConflicts({
    alpha: caseFor([p('charge the customer twice')], []),
    beta: caseFor([p('Charge the customer twice!')], []), // case and punctuation only
  });
  assert.equal(found.length, 1);
  assert.match(found[0].message, /Both cannot rank first/);
});

test('a negative trigger naming an owner that another skill claims is a conflict', () => {
  const found = findTriggerConflicts({
    alpha: caseFor([p('our checkout double charges')], []),
    beta: caseFor([], [{ prompt: 'our checkout double charges', owner: 'gamma' }]),
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].skill, 'beta');
  assert.match(found[0].message, /wrong about where this prompt routes/);
});

test('a negative trigger naming the skill that does claim it is correct, not a conflict', () => {
  // The healthy shape: beta hands the prompt to alpha, and alpha wants it.
  assert.deepEqual(
    findTriggerConflicts({
      alpha: caseFor([p('our checkout double charges')], []),
      beta: caseFor([], [{ prompt: 'our checkout double charges', owner: 'alpha' }]),
    }),
    []
  );
});

test('a prompt listed as both positive and negative for one skill is a conflict', () => {
  const found = findTriggerConflicts({
    alpha: caseFor([p('add retries')], [{ prompt: 'add retries', owner: 'beta' }]),
  });
  assert.ok(found.some((f) => /both a positive and a negative/.test(f.message)));
});

test('an ownerless negative trigger makes no claim, so it cannot contradict one', () => {
  assert.deepEqual(
    findTriggerConflicts({
      alpha: caseFor([p('rename these variables')], []),
      beta: caseFor([], [{ prompt: 'rename these variables' }]),
    }),
    []
  );
});

test('the same negative trigger in two cases with the same owner is fine', () => {
  // Both packs agreeing that a prompt belongs elsewhere is the intended usage.
  assert.deepEqual(
    findTriggerConflicts({
      alpha: caseFor([], [{ prompt: 'add logging', owner: 'observability-and-instrumentation' }]),
      beta: caseFor([], [{ prompt: 'add logging', owner: 'observability-and-instrumentation' }]),
    }),
    []
  );
});

test('normalizePrompt compares on words alone', () => {
  assert.equal(normalizePrompt('  Our CHECKOUT is charging, twice! '), 'our checkout is charging twice');
  assert.equal(normalizePrompt('a\tb\nc'), 'a b c');
});

test('descriptionTokens drops grammar and very short words', () => {
  const tokens = descriptionTokens('The quick, brown fox is not a dog');
  assert.deepEqual([...tokens].sort(), ['brown', 'dog', 'fox', 'quick']);
});

// -- the #17 helpers --------------------------------------------------------
//
// Three of the four changes in #17 were *removals* — the cross-reference
// catch-all arm dropped, and the roster harvest narrowed. A green run cannot
// tell a removal that is still in place from one that has been undone, because
// both look like silence, so each is asserted here against the case that
// motivated it and against a control that must still fire.

test('a hyphenated verb is third person (#17)', () => {
  // The reported failure: `Cross-checks` was rejected by /^[A-Z][a-z]+s$/, and
  // the workaround was to reword the description rather than fix the pattern.
  assert.equal(isThirdPerson('Cross-checks'), true);
  assert.equal(isThirdPerson('Read-your-writes'), true);
  assert.equal(isThirdPerson('Designs'), true);
  assert.equal(isThirdPerson('Reviews'), true);
});

test('third person still requires a capital and a trailing s', () => {
  // The control for the case above: widening the pattern for hyphens is only
  // correct if it did not stop rejecting what it exists to reject.
  assert.equal(isThirdPerson('crosschecks'), false);
  assert.equal(isThirdPerson('cross-checks'), false);
  assert.equal(isThirdPerson('Cross-check'), false);
  assert.equal(isThirdPerson('Design'), false);
  assert.equal(isThirdPerson(''), false);
});

test('terms of art are not cross-references (#17)', () => {
  // The sentence that produced three warnings before the catch-all arm was
  // dropped. In a distributed-systems pack this vocabulary is the subject
  // matter, and under CI --strict these warnings would have been build
  // failures whose fix is to un-backtick correct technical terms.
  const body =
    'Delivery is `at-least-once`, so a `write-ahead` log and a ' +
    '`dead-letter` queue are assumed. See also `read-after-write`, ' +
    '`dual-write` and `circuit-breaker`.';
  assert.deepEqual(plannedCrossReferences(body, 'some-skill', new Set(), new Set()), []);
});

test('a genuinely planned skill is still an error', () => {
  // Non-vacuity for the test above: the rule that survived #17 must still fire,
  // or "terms of art are silent" would be satisfied by a helper that reports
  // nothing at all.
  const body = 'See the `resilience-patterns` skill.';
  assert.deepEqual(
    plannedCrossReferences(body, 'some-skill', new Set(), new Set(['resilience-patterns'])),
    ['resilience-patterns']
  );
});

test('a written skill and a self-reference are not planned references', () => {
  const body = 'See `failure-mode-analysis`, and this is `some-skill` itself.';
  assert.deepEqual(
    plannedCrossReferences(
      body,
      'some-skill',
      new Set(['failure-mode-analysis']),
      new Set(['failure-mode-analysis', 'some-skill'])
    ),
    []
  );
});

test('a repeated planned reference is reported once', () => {
  const body = 'First `resilience-patterns`, then `resilience-patterns` again.';
  assert.deepEqual(
    plannedCrossReferences(body, 'some-skill', new Set(), new Set(['resilience-patterns'])),
    ['resilience-patterns']
  );
});

/** Write a README fixture and read its roster back. */
const rosterOf = (readme) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-roster-'));
  try {
    const file = path.join(dir, 'README.md');
    fs.writeFileSync(file, readme);
    return [...plannedSkills(file)].sort();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

test('the roster is the first column of the Skills table (#17)', () => {
  assert.deepEqual(
    rosterOf(
      [
        '## Skills',
        '',
        '| Skill | Status | Covers |',
        '| --- | --- | --- |',
        '| `idempotency-and-exactly-once` | ready | `read-after-write` |',
        '| `resilience-patterns` | planned | `circuit-breaker` |',
        '',
      ].join('\n')
    ),
    ['idempotency-and-exactly-once', 'resilience-patterns']
  );
});

test('a backticked term in a later column is not a planned skill (#17)', () => {
  // `Covers` spells these out unbackticked today, so backticking one later
  // would have silently promoted it to a planned skill and turned every body
  // mentioning it into an error.
  //
  // The second row is what gives this test teeth. With a first-column-only
  // harvest it contributes nothing; with a whole-row harvest it contributes
  // `read-after-write`. A row whose first cell is *also* backticked cannot
  // tell the two apart, because a single `line.match` returns the first token
  // either way — an earlier version of this test used only such a row and
  // passed under the very regression it was written to catch.
  const roster = rosterOf(
    [
      '## Skills',
      '',
      '| Skill | Covers |',
      '| --- | --- |',
      '| `resilience-patterns` | `circuit-breaker`, `dual-write` |',
      '| caching and staleness | `read-after-write` |',
      '',
    ].join('\n')
  );
  assert.deepEqual(roster, ['resilience-patterns']);
});

test('a table under another heading is not the roster (#17)', () => {
  // The live case: the references table links `idempotency-checklist`, a file
  // that exists and is not a skill. Harvesting it made a correct README into a
  // validator error, and the README was bent to dodge it.
  assert.deepEqual(
    rosterOf(
      [
        '## Skills',
        '',
        '| Skill | Status |',
        '| --- | --- |',
        '| `resilience-patterns` | planned |',
        '',
        '## References',
        '',
        '| Reference | Purpose |',
        '| --- | --- |',
        '| [`idempotency-checklist`](references/idempotency-checklist.md) | review aid |',
        '',
      ].join('\n')
    ),
    ['resilience-patterns']
  );
});

test('a first cell that is not a skill name is not harvested (#24 review)', () => {
  // The fourth change from #17 — the `KEBAB.test` filter on the harvest — was
  // the one my mutation table missed: dropping it left all 37 tests green.
  //
  // It is not inert. The cell pattern /`([a-z0-9-]+)`/ is looser than KEBAB,
  // which requires at least one internal hyphen, so a one-word entry or a
  // stray leading hyphen sails straight through without it:
  //
  //   with the filter    : []
  //   with it dropped    : ['caching', '-leading-']
  //
  // A one-word roster entry is an ordinary thing to write, and the consequence
  // is #17's failure mode exactly: `caching` becomes a "planned skill", and
  // then every SKILL.md body that backticks that very ordinary word is a hard
  // error under --strict.
  assert.deepEqual(
    rosterOf(
      [
        '## Skills',
        '',
        '| Skill | Status |',
        '| --- | --- |',
        '| `caching` | planned |',
        '| `-leading-` | planned |',
        '| `resilience-patterns` | planned |',
        '',
      ].join('\n')
    ),
    ['resilience-patterns']
  );
});

test('a subheading inside the Skills section does not end the roster', () => {
  // Safe by construction rather than by intent: the literal space in /^## (.+)$/
  // means a `###` line is not a heading match at all, so `inRoster` survives it.
  // Pinned because the next edit to that regex could quietly change it.
  assert.deepEqual(
    rosterOf(
      [
        '## Skills',
        '',
        '### Ready',
        '',
        '| Skill | Status |',
        '| --- | --- |',
        '| `resilience-patterns` | planned |',
        '',
      ].join('\n')
    ),
    ['resilience-patterns']
  );
});

test('a missing README is an empty roster, not a crash', () => {
  assert.deepEqual([...plannedSkills(path.join(os.tmpdir(), 'dss-no-such-readme.md'))], []);
});

// ─── Language-variant fixture directories (#8) ───────────────────────────────

const SKILLS = ['idempotency-and-exactly-once', 'money-movement-correctness'];

test('a fixture directory named exactly after a skill belongs to it', () => {
  assert.equal(fixtureOwner('idempotency-and-exactly-once', SKILLS), 'idempotency-and-exactly-once');
});

test('a language-suffixed fixture directory belongs to the skill it names', () => {
  // The eval workspace is the whole directory, so a second language needs its
  // own directory rather than a file dropped beside the Python one. Without
  // this, CI (--strict) fails a contributor for a layout the design requires.
  for (const lang of ['go', 'ts', 'typescript', 'java', 'rust']) {
    assert.equal(
      fixtureOwner(`idempotency-and-exactly-once-${lang}`, SKILLS),
      'idempotency-and-exactly-once',
      `-${lang} must resolve to its skill`
    );
  }
});

test('an unknown suffix is still orphaned, so a typo is not silently accepted', () => {
  // The point of the orphan check is catching directories nothing references.
  // Accepting any `<skill>-<anything>` would give that up entirely.
  assert.equal(fixtureOwner('idempotency-and-exactly-once-typo', SKILLS), null);
  assert.equal(fixtureOwner('idempotency-and-exactly-once-', SKILLS), null);
});

test('a directory that matches no skill is orphaned', () => {
  assert.equal(fixtureOwner('not-a-skill', SKILLS), null);
  assert.equal(fixtureOwner('not-a-skill-go', SKILLS), null);
});

test('overlapping skill names resolve to the right owner', () => {
  // The shorter name cannot claim it: that would require `correctness-go` to be
  // a language tag. No ordering rule needed, and this pins that.
  const overlapping = ['money-movement', 'money-movement-correctness'];
  assert.equal(fixtureOwner('money-movement-correctness-go', overlapping), 'money-movement-correctness');
});

test('the orphan check is actually wired to fixtureOwner', () => {
  // `fixtureOwner` being correct proves nothing if nothing calls it: deleting
  // the fixture branch outright left every other test in this file green.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-orphans-'));
  try {
    const fixtures = path.join(dir, 'fixtures');
    for (const name of [
      'idempotency-and-exactly-once',      // exact match  -> no warning
      'idempotency-and-exactly-once-go',   // language variant -> no warning
      'idempotency-and-exactly-once-typo', // unknown suffix -> warned
      'nothing-claims-this',               // no skill at all -> warned
    ]) {
      fs.mkdirSync(path.join(fixtures, name), { recursive: true });
    }

    const found = checkOrphans(['idempotency-and-exactly-once'], {
      casesDir: path.join(dir, 'no-cases'),
      fixturesDir: fixtures,
    });

    const warned = found.map((line) => line.split(':')[0].split(path.sep).pop()).sort();
    assert.deepEqual(warned, ['idempotency-and-exactly-once-typo', 'nothing-claims-this']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// -- routing: the two claims that used to pass unchecked ---------------------

// Both of these are assertions a case file makes about routing, and neither was
// verified. They are tested through the validator's own output rather than a
// helper, because what broke in both cases was that nothing called anything.

test('a top_k spanning the whole pack is rejected as asserting nothing', () => {
  const run = runValidatorOn((c) => {
    c.trigger.positive[0].top_k = 99;
  });
  assert.match(run, /asserts nothing/);
});

test('a top_k below 1 is rejected', () => {
  for (const bad of [0, -1, 1.5, '3', null, undefined]) {
    const run = runValidatorOn((c) => {
      c.trigger.positive[0].top_k = bad;
    });
    assert.match(run, /must be an integer >= 1/, `top_k=${JSON.stringify(bad)} should be rejected`);
  }
});

test('a valid top_k is left alone', () => {
  const run = runValidatorOn((c) => {
    c.trigger.positive[0].top_k = 1;
  });
  assert.doesNotMatch(run, /top_k/);
});

test('an owner naming no real skill is rejected', () => {
  // The spelling is one letter out. Every other check passes it: kebab-case,
  // not this skill, well-formed.
  const run = runValidatorOn((c) => {
    c.trigger.negative[0].owner = 'idempotency-and-exactly-onse';
  });
  assert.match(run, /neither a skill in this pack nor one of the external skills/);
});

test('an owner outside the pack is allowed when it is on the allowlist', () => {
  assert.ok(EXTERNAL_OWNERS.size > 0, 'the allowlist exists to be used');
  for (const owner of EXTERNAL_OWNERS) {
    const run = runValidatorOn((c) => {
      c.trigger.negative[0].owner = owner;
    });
    assert.doesNotMatch(run, /neither a skill in this pack/, `${owner} should be accepted`);
  }
});

test('an in-pack owner is allowed', () => {
  const run = runValidatorOn((c) => {
    c.trigger.negative[0].owner = 'resilience-patterns';
  });
  assert.doesNotMatch(run, /neither a skill in this pack/);
});

// Runs the real validator over the real repository with one case file edited,
// then puts it back. Driving the whole binary is the point: these two checks
// are about wiring, and a unit test of a helper would have passed throughout.
function runValidatorOn(mutate) {
  const { execFileSync } = require('node:child_process');
  const casePath = path.join(__dirname, '..', 'evals', 'cases', 'caching-and-staleness.json');
  const original = fs.readFileSync(casePath, 'utf8');
  try {
    const data = JSON.parse(original);
    mutate(data);
    fs.writeFileSync(casePath, JSON.stringify(data, null, 2) + '\n');
    try {
      return execFileSync('node', [path.join(__dirname, 'validate-skills.js')], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      // a non-zero exit is the expected path for the rejection tests
      return `${err.stdout || ''}${err.stderr || ''}`;
    }
  } finally {
    fs.writeFileSync(casePath, original);
  }
}

// -- routing: owners that never claim the prompt (#43) -----------------------
//
// A negative trigger says "this prompt belongs to that skill". When that skill
// is in this pack, its own case can say whether it agrees. When it does not
// carry the prompt as a positive, the claim is unverified. Those are allowed,
// because forcing them to match would either bloat the owner's positives with
// paraphrases or flatten every skill's negatives into one wording. They are
// listed in evals/uncorroborated.json instead, so adding one is a visible,
// reviewed decision and the list can only shrink honestly.

test('a negative whose in-pack owner does not carry the prompt is uncorroborated', () => {
  assert.deepEqual(
    findUncorroborated({
      alpha: caseFor([p('our checkout double charges')], []),
      beta: caseFor([], [{ prompt: 'customers got charged twice', owner: 'alpha' }]),
    }),
    [{ skill: 'beta', prompt: 'customers got charged twice', owner: 'alpha' }]
  );
});

test('a negative the owner carries as a positive is corroborated, punctuation aside', () => {
  assert.deepEqual(
    findUncorroborated({
      alpha: caseFor([p('Our checkout double-charges!')], []),
      beta: caseFor([], [{ prompt: 'our checkout double charges', owner: 'alpha' }]),
    }),
    []
  );
});

test('owners outside the pack, and ownerless negatives, cannot be corroborated here', () => {
  // Nothing in this repository can say whether an external skill would take the
  // prompt, and an ownerless negative makes no claim to check.
  assert.deepEqual(
    findUncorroborated({
      alpha: caseFor([], [
        { prompt: 'add logging', owner: 'observability-and-instrumentation' },
        { prompt: 'rename these variables' },
      ]),
    }),
    []
  );
});

test('uncorroborated triggers come back in a stable order', () => {
  const found = findUncorroborated({
    zeta: caseFor([], [{ prompt: 'b prompt', owner: 'alpha' }, { prompt: 'a prompt', owner: 'alpha' }]),
    alpha: caseFor([p('something else')], []),
    beta: caseFor([], [{ prompt: 'c prompt', owner: 'alpha' }]),
  });
  assert.deepEqual(
    found.map((f) => `${f.skill}/${f.prompt}`),
    ['beta/c prompt', 'zeta/a prompt', 'zeta/b prompt']
  );
});

const U = (skill, prompt, owner) => ({ skill, prompt, owner });

test('an uncorroborated trigger nobody listed is reported against its case', () => {
  const findings = compareUncorroborated([U('beta', 'charged twice', 'alpha')], []);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].skill, 'beta');
  assert.match(findings[0].message, /not listed in evals\/uncorroborated\.json/);
  assert.match(findings[0].message, /positive trigger of `alpha`/);
});

test('a listed uncorroborated trigger is accepted, matched on words alone', () => {
  assert.deepEqual(
    compareUncorroborated([U('beta', 'Charged twice!', 'alpha')], [U('beta', 'charged twice', 'alpha')]),
    []
  );
});

test('a listed entry that is no longer uncorroborated is stale', () => {
  // The owner took the prompt, or the trigger was reworded or removed. Either
  // way the list now records a gap that is not there, so it has to shrink.
  const findings = compareUncorroborated([], [U('beta', 'charged twice', 'alpha')]);
  assert.equal(findings.length, 1);
  assert.equal(findings[0].skill, 'beta');
  assert.match(findings[0].message, /stale/);
});

test('the same trigger under a different owner is not the listed one', () => {
  const findings = compareUncorroborated(
    [U('beta', 'charged twice', 'gamma')],
    [U('beta', 'charged twice', 'alpha')]
  );
  assert.equal(findings.length, 2);
});

test('the list file must be an array of {skill, prompt, owner} with no duplicates', () => {
  assert.deepEqual(parseUncorroboratedList('[]'), { entries: [], problems: [] });
  assert.equal(parseUncorroboratedList('{').problems.length, 1);
  assert.match(parseUncorroboratedList('{}').problems[0], /must be a JSON array/);
  assert.match(parseUncorroboratedList('[{"skill": "a", "prompt": "x"}]').problems[0], /owner/);
  const dup = parseUncorroboratedList(
    JSON.stringify([U('a', 'Charged twice', 'b'), U('a', 'charged twice!', 'b')])
  );
  assert.equal(dup.entries.length, 1);
  assert.match(dup.problems[0], /listed twice/);
});

test('the repository list is exactly the current uncorroborated set', () => {
  // Checked directly as well as through the run: the run being green is what
  // CI sees, this is what makes a drift between the two impossible to miss.
  const dir = path.join(__dirname, '..', 'evals', 'cases');
  const cases = {};
  for (const f of fs.readdirSync(dir)) {
    cases[f.replace(/\.json$/, '')] = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
  }
  const listed = parseUncorroboratedList(
    fs.readFileSync(path.join(__dirname, '..', 'evals', 'uncorroborated.json'), 'utf8')
  );
  assert.deepEqual(listed.problems, []);
  assert.deepEqual(compareUncorroborated(findUncorroborated(cases), listed.entries), []);
});

test('the uncorroborated check is wired into the validator run', () => {
  // Reword a listed negative: it becomes a new unlisted trigger, and its old
  // entry becomes stale. Both have to surface, or one half is not called.
  const run = runValidatorOn((c) => {
    const t = c.trigger.negative.find((n) => n.owner === 'idempotency-and-exactly-once');
    t.prompt = 'A retry in the cache warmer charged a customer twice';
  });
  assert.match(run, /A retry in the cache warmer charged a customer twice.*not listed in evals\/uncorroborated\.json/);
  assert.match(run, /stale/);
});

test('a broken list file is reported by the run, not read as empty', () => {
  // A duplicated entry leaves the list complete, so the only error is the one
  // about the file itself. If the run dropped list problems, it would pass.
  const { spawnSync } = require('node:child_process');
  const repo = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-uncorroborated-'));
  try {
    for (const entry of ['scripts', 'skills', 'evals', '.claude-plugin', 'README.md', 'CHANGELOG.md']) {
      fs.cpSync(path.join(repo, entry), path.join(dir, entry), { recursive: true });
    }
    const listFile = path.join(dir, 'evals', 'uncorroborated.json');
    const list = JSON.parse(fs.readFileSync(listFile, 'utf8'));
    fs.writeFileSync(listFile, JSON.stringify([...list, list[0]], null, 2));
    const run = spawnSync(process.execPath, [path.join(dir, 'scripts', 'validate-skills.js')], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /uncorroborated\.json: entry \d+ .* is listed twice/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('the validator summary reports how many uncorroborated triggers are listed', () => {
  const run = runValidatorOn(() => {});
  assert.match(run, /\d+ listed uncorroborated negative trigger\(s\)/);
});

// -- roster integrity -------------------------------------------------------
//
// The roster is load-bearing: `plannedSkills` reads it to decide which names
// are skills-not-yet-written, which is what makes a cross-reference to one an
// error. A skill with no row is therefore a gap in the catalogue and in the
// check that polices it.

/** Parse a roster from a README written to a temp file. */
const entriesOf = (readme) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-roster-'));
  try {
    const file = path.join(dir, 'README.md');
    fs.writeFileSync(file, readme.join('\n'));
    return rosterEntries(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
};

const ROSTER_HEAD = ['## Skills', '', '| Skill | Covers | Status |', '| --- | --- | --- |'];

test('a roster row carries the skill it links to', () => {
  assert.deepEqual(
    entriesOf([...ROSTER_HEAD, '| [`alpha-one`](skills/alpha-one/SKILL.md) | x | Ready |']),
    [{ name: 'alpha-one', target: 'alpha-one' }]
  );
});

test('a roster row with no link is a planned skill, not a broken one', () => {
  assert.deepEqual(entriesOf([...ROSTER_HEAD, '| `beta-two` | x | Planned |']), [
    { name: 'beta-two', target: null },
  ]);
  assert.deepEqual(checkRoster([], entriesOf([...ROSTER_HEAD, '| `beta-two` | x | Planned |'])), []);
});

test('a skill with no roster row is reported', () => {
  const entries = entriesOf([...ROSTER_HEAD, '| [`alpha-one`](skills/alpha-one/SKILL.md) | x | Ready |']);
  const found = checkRoster(['alpha-one', 'gamma-three'], entries);
  assert.equal(found.length, 1);
  assert.match(found[0], /gamma-three/);
  assert.doesNotMatch(found[0], /alpha-one/);
});

test('a complete roster reports nothing', () => {
  const entries = entriesOf([
    ...ROSTER_HEAD,
    '| [`alpha-one`](skills/alpha-one/SKILL.md) | x | Ready |',
    '| [`gamma-three`](skills/gamma-three/SKILL.md) | x | Ready |',
  ]);
  assert.deepEqual(checkRoster(['alpha-one', 'gamma-three'], entries), []);
});

test('a row that links to a different skill is reported', () => {
  // The copy-paste `check-links.js` cannot see: both paths exist, both resolve,
  // and the reader is sent to the wrong skill.
  const entries = entriesOf([
    ...ROSTER_HEAD,
    '| [`alpha-one`](skills/gamma-three/SKILL.md) | x | Ready |',
    '| [`gamma-three`](skills/gamma-three/SKILL.md) | x | Ready |',
  ]);
  const found = checkRoster(['alpha-one', 'gamma-three'], entries);
  assert.equal(found.length, 1);
  assert.match(found[0], /alpha-one.*gamma-three/);
});

test('the roster only covers the Skills section', () => {
  // A table under a later `## ` heading is not the roster, and a skill named
  // there must not count as listed.
  const entries = entriesOf([
    ...ROSTER_HEAD,
    '| [`alpha-one`](skills/alpha-one/SKILL.md) | x | Ready |',
    '',
    '## References',
    '',
    '| Reference | From |',
    '| --- | --- |',
    '| [checklist](references/c.md) | [`gamma-three`](skills/gamma-three/SKILL.md) |',
  ]);
  assert.deepEqual(entries, [{ name: 'alpha-one', target: 'alpha-one' }]);
  assert.equal(checkRoster(['alpha-one', 'gamma-three'], entries).length, 1);
});

test('subsections of Skills are still the roster', () => {
  // The real README groups the roster into `### ` subsections, so a `###` must
  // not end it the way a `##` does.
  const entries = entriesOf([
    ...ROSTER_HEAD,
    '| [`alpha-one`](skills/alpha-one/SKILL.md) | x | Ready |',
    '',
    '### Coordination',
    '',
    '| Skill | Covers | Status |',
    '| --- | --- | --- |',
    '| [`gamma-three`](skills/gamma-three/SKILL.md) | x | Ready |',
  ]);
  assert.deepEqual(entries.map((e) => e.name), ['alpha-one', 'gamma-three']);
});

test('plannedSkills and the roster cannot disagree about what is listed', () => {
  // They share a parser so that this stays true; asserted rather than assumed,
  // because the bug this prevents is silent on both sides.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-roster-'));
  try {
    const file = path.join(dir, 'README.md');
    fs.writeFileSync(
      file,
      [...ROSTER_HEAD, '| [`alpha-one`](skills/alpha-one/SKILL.md) | x | Ready |', '| `beta-two` | x | Planned |'].join('\n')
    );
    assert.deepEqual([...plannedSkills(file)].sort(), ['alpha-one', 'beta-two']);
    assert.deepEqual(
      rosterEntries(file).map((e) => e.name).sort(),
      ['alpha-one', 'beta-two']
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// -- plugin manifest ----------------------------------------------------------

// Each case starts from a tree that passes and breaks one thing, so a finding
// is attributable to that one thing rather than to a fixture that was wrong in
// several ways at once.

const GOOD_PLUGIN = { name: 'distributed-systems-skills', version: '0.2.0' };
const GOOD_ENTRY = { name: 'distributed-systems-skills', source: './' };
const GOOD_CHANGELOG = '# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2026-11-30\n\n## [0.1.0] - 2026-08-21\n';

function pluginTree({ plugin = GOOD_PLUGIN, entry = GOOD_ENTRY, changelog = GOOD_CHANGELOG, omit = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-plugin-'));
  fs.mkdirSync(path.join(dir, '.claude-plugin'));
  const write = (name, body) => {
    if (!omit.includes(name)) fs.writeFileSync(path.join(dir, name), body);
  };
  write('.claude-plugin/plugin.json', typeof plugin === 'string' ? plugin : JSON.stringify(plugin));
  write('.claude-plugin/marketplace.json', JSON.stringify({ name: 'm', owner: { name: 'o' }, plugins: [entry] }));
  write('CHANGELOG.md', changelog);
  return dir;
}

function manifestFindings(options) {
  const dir = pluginTree(options);
  try {
    return checkPluginManifest(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('a consistent plugin, entry and changelog report nothing', () => {
  assert.deepEqual(manifestFindings(), []);
});

test('the repository itself passes the plugin check', () => {
  assert.deepEqual(checkPluginManifest(), []);
});

test('the newest released version skips Unreleased', () => {
  assert.equal(latestReleasedVersion(GOOD_CHANGELOG), '0.2.0');
  assert.equal(latestReleasedVersion('# Changelog\n\n## [Unreleased]\n'), null);
});

test('a release the manifest was not bumped for is reported', () => {
  // The silent one: installed users stay pinned to the old version and never
  // see the release, while every manifest is individually valid.
  const found = manifestFindings({ plugin: { ...GOOD_PLUGIN, version: '0.1.0' } });
  assert.equal(found.length, 1);
  assert.match(found[0], /version 0\.1\.0 is not the newest CHANGELOG release 0\.2\.0/);
});

test('a manifest with no version is reported, since nothing then pins it to a release', () => {
  const found = manifestFindings({ plugin: { name: GOOD_PLUGIN.name } });
  assert.equal(found.length, 1);
  assert.match(found[0], /version is missing/);
});

test('a changelog with no release to compare against is reported', () => {
  const found = manifestFindings({ changelog: '# Changelog\n\n## [Unreleased]\n' });
  assert.equal(found.length, 1);
  assert.match(found[0], /no released version heading/);
});

test('a skills list on the marketplace entry is reported', () => {
  // It turns the skills/ scan off: the next skill added would not ship.
  const found = manifestFindings({ entry: { ...GOOD_ENTRY, skills: ['./skills/caching-and-staleness'] } });
  assert.equal(found.length, 1);
  assert.match(found[0], /lists skills/);
});

test('an entry pointing anywhere but the root is reported', () => {
  const found = manifestFindings({ entry: { ...GOOD_ENTRY, source: './skills' } });
  assert.equal(found.length, 1);
  assert.match(found[0], /must be "\.\/"/);
  assert.deepEqual(manifestFindings({ entry: { ...GOOD_ENTRY, source: '.' } }), [], '"." is the root too');
});

test('an entry version that disagrees with the manifest is reported', () => {
  const found = manifestFindings({ entry: { ...GOOD_ENTRY, version: '0.1.0' } });
  assert.equal(found.length, 1);
  assert.match(found[0], /entry version "0\.1\.0" differs/);
  assert.deepEqual(manifestFindings({ entry: { ...GOOD_ENTRY, version: '0.2.0' } }), []);
});

test('an entry under a different name than the manifest is reported', () => {
  const found = manifestFindings({ entry: { ...GOOD_ENTRY, name: 'dss' } });
  assert.equal(found.length, 1);
  assert.match(found[0], /no plugin entry is named "distributed-systems-skills"/);
});

test('a manifest name that is not kebab-case is reported', () => {
  const found = manifestFindings({
    plugin: { ...GOOD_PLUGIN, name: 'Distributed Skills' },
    entry: { ...GOOD_ENTRY, name: 'Distributed Skills' },
  });
  assert.equal(found.length, 1);
  assert.match(found[0], /must be kebab-case/);
});

test('a missing or unparseable manifest is reported, not skipped', () => {
  const missing = manifestFindings({ omit: ['.claude-plugin/marketplace.json'] });
  assert.equal(missing.length, 1);
  assert.match(missing[0], /^\.claude-plugin\/marketplace\.json: missing/);

  const broken = manifestFindings({ plugin: '{"name": ' });
  assert.equal(broken.length, 1);
  assert.match(broken[0], /^\.claude-plugin\/plugin\.json: not valid JSON/);
});

test('the plugin check is wired into the validator run', () => {
  // checkPluginManifest being right proves nothing if main() never calls it.
  // Run the real CLI over a copy of the pack with the manifest one release behind.
  const { spawnSync } = require('node:child_process');
  const repo = path.resolve(__dirname, '..');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-wired-'));
  try {
    for (const entry of ['scripts', 'skills', 'evals', '.claude-plugin', 'README.md', 'CHANGELOG.md']) {
      fs.cpSync(path.join(repo, entry), path.join(dir, entry), { recursive: true });
    }
    const manifest = path.join(dir, '.claude-plugin', 'plugin.json');
    const plugin = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    fs.writeFileSync(manifest, JSON.stringify({ ...plugin, version: '0.0.1' }));

    const run = spawnSync(process.execPath, [path.join(dir, 'scripts', 'validate-skills.js')], {
      encoding: 'utf8',
    });
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /plugin\.json: version 0\.0\.1 is not the newest CHANGELOG release/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
