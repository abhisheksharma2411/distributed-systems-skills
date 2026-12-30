'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const SCRIPT = path.join(__dirname, '..', 'references', 'effect-ledger-audit.js');
const { audit, InputError } = require(SCRIPT);

const INTENTS = new Map([['issue_refund', ['order_id', 'amount_cents']]]);
const row = (over = {}) => ({
  run_id: 'ticket-1', tool: 'issue_refund', key: 'k1', state: 'succeeded',
  args: { order_id: 'o1', amount_cents: 500 }, where: 'ledger:1', ...over,
});
const effect = (over = {}) => ({
  tool: 'issue_refund', effect_id: 're_1', key: 'k1', where: 'provider:1', ...over,
});
const kinds = (ledger, provider) => audit(ledger, provider, INTENTS).map((f) => f.kind);

/**
 * An agent that refunds, gets a timeout although the refund landed, and asks
 * again in other words. The provider deduplicates on the key it receives.
 */
function runAgent(keyOf) {
  const ledger = [];
  const refunds = new Map();
  const calls = [
    { id: 'toolu_1', input: { order_id: 'o1', amount_cents: 500, reason: 'late delivery' } },
    { id: 'toolu_2', input: { order_id: 'o1', amount_cents: '500', reason: 'arrived late' } },
  ];
  calls.forEach((call, i) => {
    const key = keyOf(call);
    if (!refunds.has(key)) refunds.set(key, effect({ effect_id: `re_${refunds.size + 1}`, key }));
    ledger.push(row({ key, args: call.input, state: i === 0 ? 'unknown' : 'succeeded' }));
  });
  return kinds(ledger, [...refunds.values()]);
}

test('a key made from the tool call id refunds twice, and the audit says so', () => {
  assert.ok(runAgent((call) => call.id).includes('duplicate-effect'));
});

test('a key made from the run and the intent refunds once, and the audit is clean', () => {
  assert.deepEqual(runAgent(({ input }) => `ticket-1:${input.order_id}:${input.amount_cents}`), []);
});

test('the same refund in two runs with their own keys is not a duplicate', () => {
  assert.deepEqual(kinds(
    [row(), row({ run_id: 'ticket-2', key: 'k2' })],
    [effect(), effect({ effect_id: 're_2', key: 'k2' })],
  ), []);
});

test('one key that produced two effects is a duplicate', () => {
  assert.deepEqual(kinds([row()], [effect(), effect({ effect_id: 're_2' })]), ['duplicate-effect']);
});

test('a provider record that failed is not an effect', () => {
  assert.deepEqual(kinds([row()], [effect(), effect({ effect_id: 're_2', status: 'failed' })]), []);
});

test('a key without the run in it is reported when two runs share it', () => {
  assert.deepEqual(kinds([row(), row({ run_id: 'ticket-2' })], [effect()]), ['key-shared-by-runs']);
});

test('one key with two amounts is reported', () => {
  const other = row({ args: { order_id: 'o1', amount_cents: 900 } });
  assert.deepEqual(kinds([row(), other], [effect()]), ['key-reused-for-another-intent']);
});

test('ledger states are checked against the provider', () => {
  assert.deepEqual(kinds([row()], []), ['recorded-but-not-found']);
  assert.deepEqual(kinds([row({ state: 'failed' })], [effect()]), ['failed-but-applied']);
  assert.deepEqual(kinds([row({ state: 'failed' })], []), []);
  assert.deepEqual(kinds([], [effect()]), ['effect-without-ledger-row']);
});

test('an unresolved call says if the provider did it', () => {
  const detail = (provider) => audit([row({ state: 'unknown' })], provider, INTENTS)[0].detail;
  assert.match(detail([effect()]), /do not retry/);
  assert.match(detail([]), /before a retry/);
});

test('an effect id joins a provider record that carries no key', () => {
  assert.deepEqual(kinds([row({ effect_id: 're_1' })], [effect({ key: undefined })]), []);
});

test('input that cannot be compared is refused', () => {
  for (const bad of [
    row({ tool: 'send_email' }),
    row({ args: { order_id: 'o1' } }),
    row({ args: { order_id: 2 ** 53, amount_cents: 500 } }),
    row({ state: 'done' }),
    row({ key: '' }),
  ]) assert.throws(() => audit([bad], [effect()], INTENTS), InputError);
});

test('exit codes: 0 clean, 1 findings, 2 not audited', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'effect-audit-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  const run = (ledger, provider) => {
    const files = [['ledger', ledger], ['provider', provider]].map(([name, text]) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, text);
      return file;
    });
    return spawnSync(process.execPath,
      [SCRIPT, ...files, '--intent', 'issue_refund=order_id,amount_cents', '--json'], { encoding: 'utf8' });
  };
  const ledger = JSON.stringify(row());
  assert.equal(run(ledger, JSON.stringify(effect())).status, 0);
  const found = run(ledger, `${JSON.stringify(effect())}\n${JSON.stringify(effect({ effect_id: 're_2' }))}\n`);
  assert.equal(found.status, 1);
  assert.deepEqual(JSON.parse(found.stdout)[0].effects, ['re_1', 're_2']);
  assert.equal(run('', '').status, 2);
  assert.equal(run('{"run_id":', '').status, 2);
});
