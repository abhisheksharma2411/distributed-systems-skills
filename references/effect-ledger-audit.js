#!/usr/bin/env node
'use strict';

// Compare a ledger of effectful calls with what the provider really did, and
// answer "did this agent double-charge anyone?".
//
//   node effect-ledger-audit.js ledger.jsonl provider.jsonl \
//     --intent issue_refund=order_id,amount_cents [--intent tool=field,...] [--json]
//
// Both files hold one JSON object per line.
//
//   ledger    {"run_id","tool","key","state","args":{...}, "effect_id"?}
//             state: in_progress | succeeded | failed | unknown
//             Several lines for one key are fine: attempts, or state changes.
//   provider  {"tool","effect_id","key"?,"status"?}
//             status "failed" or "canceled" means nothing happened.
//
// --intent names the arguments that define the effect. Leave out free text such
// as `reason`, because the model rewrites it on every attempt.
//
// It only reads the two files. Export the provider side from the provider, not
// from your own tables, and make it cover the whole period of the ledger: an
// effect outside the export looks the same as one that never happened.
//
// Exit code: 0 nothing found, 1 findings, 2 the input could not be audited.
// No dependencies beyond Node itself.

const fs = require('fs');

const STATES = new Set(['in_progress', 'succeeded', 'failed', 'unknown']);
const NO_EFFECT = new Set(['failed', 'canceled']);

/** Bad input. Kept apart from findings, so that it can never read as a clean audit. */
class InputError extends Error {}

function parseJsonLines(text, name) {
  const rows = [];
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      throw new InputError(`${name}:${i + 1}: not valid JSON`);
    }
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      throw new InputError(`${name}:${i + 1}: expected a JSON object`);
    }
    rows.push({ ...row, where: `${name}:${i + 1}` });
  });
  return rows;
}

function requireText(row, fields) {
  for (const field of fields) {
    if (typeof row[field] !== 'string' || row[field] === '') {
      throw new InputError(`${row.where}: "${field}" must be a non-empty string`);
    }
  }
}

/** The arguments that define the effect, with 500 and "500" as the same value. */
function intentOf(row, intents) {
  const fields = intents.get(row.tool);
  if (!fields) throw new InputError(`${row.where}: no --intent given for tool "${row.tool}"`);
  return JSON.stringify(fields.map((field) => {
    const value = row.args?.[field];
    if (typeof value === 'number' && Number.isInteger(value) && !Number.isSafeInteger(value)) {
      // JSON.parse has already rounded it, so two different ids may now be equal.
      throw new InputError(`${row.where}: "${field}" is too large for a number, write it as a string`);
    }
    if (!['string', 'number', 'boolean'].includes(typeof value)) {
      throw new InputError(`${row.where}: args.${field} is missing or not a plain value`);
    }
    return `${field}=${value}`;
  }));
}

function groupBy(rows, keyOf) {
  const groups = new Map();
  for (const row of rows) {
    const key = keyOf(row);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return groups;
}

const distinct = (values) => [...new Set(values)];

/** Findings as `{kind, tool, runs, keys, effects, detail}`. */
function audit(ledger, provider, intents) {
  const rows = ledger.map((row) => {
    requireText(row, ['run_id', 'tool', 'key', 'state']);
    if (!STATES.has(row.state)) throw new InputError(`${row.where}: unknown state "${row.state}"`);
    return { ...row, intent: intentOf(row, intents) };
  });
  provider.forEach((effect) => requireText(effect, ['tool', 'effect_id']));
  const effects = provider.filter((effect) => !NO_EFFECT.has(effect.status));

  const findings = [];
  const add = (kind, group, found, detail) => findings.push({
    kind,
    tool: (group[0] ?? found[0]).tool,
    runs: distinct(group.map((row) => row.run_id)),
    keys: distinct(group.map((row) => row.key)),
    effects: distinct(found.map((effect) => effect.effect_id)),
    detail,
  });
  const belongs = (row, effect) => row.tool === effect.tool
    && (row.key === effect.key || row.effect_id === effect.effect_id);
  const effectsOf = (group) => effects.filter((e) => group.some((row) => belongs(row, e)));

  // The question itself. Grouped by intent and not by key: a key that changes on
  // every attempt is the usual cause, and it makes every attempt look unique.
  for (const group of groupBy(rows, (r) => JSON.stringify([r.run_id, r.tool, r.intent])).values()) {
    const found = effectsOf(group);
    if (distinct(found.map((e) => e.effect_id)).length > 1) {
      add('duplicate-effect', group, found, `one intent, several effects: ${group[0].intent}`);
    }
  }

  for (const group of groupBy(rows, (r) => JSON.stringify([r.tool, r.key])).values()) {
    const found = effectsOf(group);
    if (distinct(group.map((r) => r.run_id)).length > 1) {
      add('key-shared-by-runs', group, found, 'the later run was deduplicated against the earlier one');
    }
    if (distinct(group.map((r) => r.intent)).length > 1) {
      add('key-reused-for-another-intent', group, found, 'one key, different effect-defining arguments');
    }
    // A later replay must not hide an attempt that succeeded.
    const state = group.some((r) => r.state === 'succeeded') ? 'succeeded' : group.at(-1).state;
    if (state === 'succeeded' && !found.length) {
      add('recorded-but-not-found', group, found, 'the ledger says succeeded, the provider export has nothing');
    } else if (state === 'failed' && found.length) {
      add('failed-but-applied', group, found, 'the ledger says failed, the provider did it: a retry repeats it');
    } else if (state === 'unknown' || state === 'in_progress') {
      add('unresolved', group, found, found.length
        ? 'the provider did it: record it as succeeded, do not retry'
        : 'not in the provider export: check with the provider before a retry');
    }
  }

  for (const effect of effects) {
    if (!rows.some((row) => belongs(row, effect))) {
      add('effect-without-ledger-row', [], [effect], 'no key or effect id in the ledger matches it');
    }
  }
  return findings;
}

function parseArgs(argv) {
  const files = [];
  const intents = new Map();
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--json') json = true;
    else if (argv[i] === '--intent') {
      const [, tool, list] = /^([^=]+)=(.+)$/.exec(argv[++i] ?? '') ?? [];
      const fields = (list ?? '').split(',').filter(Boolean);
      if (!fields.length) throw new InputError('--intent needs tool=field,field');
      intents.set(tool, fields);
    } else if (argv[i].startsWith('--')) throw new InputError(`unknown option ${argv[i]}`);
    else files.push(argv[i]);
  }
  if (files.length !== 2) throw new InputError('expected two files: ledger.jsonl provider.jsonl');
  return { files, intents, json };
}

function main(argv) {
  try {
    const { files, intents, json } = parseArgs(argv);
    const [ledger, provider] = files.map((file) => parseJsonLines(fs.readFileSync(file, 'utf8'), file));
    // An empty ledger is far more often a broken export than a quiet agent.
    if (!ledger.length) throw new InputError(`${files[0]}: no ledger rows`);
    const findings = audit(ledger, provider, intents);
    if (json) console.log(JSON.stringify(findings, null, 2));
    else {
      for (const f of findings) {
        console.log(`${f.kind}  ${f.tool}  run=${f.runs.join(',') || '-'}  key=${f.keys.join(',') || '-'}  `
          + `effect=${f.effects.join(',') || '-'}\n  ${f.detail}`);
      }
      console.log(`${ledger.length} ledger rows, ${provider.length} provider records, ${findings.length} findings`);
    }
    return findings.length ? 1 : 0;
  } catch (err) {
    if (!(err instanceof InputError) && !err.code) throw err;
    console.error(`cannot audit: ${err.message}`);
    return 2;
  }
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));

module.exports = { audit, parseJsonLines, InputError };
