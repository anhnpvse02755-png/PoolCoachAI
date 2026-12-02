import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createPlanner } from '../src/planner.mjs';

const bin = process.env.NOTIFY_PLAN_BIN;
const skip = !bin;
const collections = [
  'drill_logs',
  'timer_sessions',
  'schedule_slots',
  'cue_equipment',
  'pool_matches',
  'bu_tests',
  'bu_drill_results',
];

function request() {
  return {
    userId: 'helper-test',
    nowUtc: new Date().toISOString(),
    tz: 'UTC',
    mode: 'due',
    prefs: {
      recommendation: false,
      maintenance: false,
      schedule: false,
      streak: false,
    },
    seen: null,
    sentRecommendations: [],
    data: Object.fromEntries(collections.map(name => [name, []])),
  };
}

test('real helper exposes kinds and collection field lists', { skip }, async () => {
  const planner = createPlanner({ bin });
  try {
    const info = await planner.info();
    assert.equal(info.kinds.length, 4);
    assert.equal(Object.keys(info.fields).length, collections.length);
    assert.ok(info.settingsFields.includes('last_seen_drill_id'));
  } finally {
    planner.close();
  }
});

test('real helper returns an empty valid due plan', { skip }, async () => {
  const planner = createPlanner({ bin });
  try {
    const result = await planner.plan(request());
    assert.equal(result.ok, true);
    assert.deepEqual(result.items, []);
  } finally {
    planner.close();
  }
});

test('real helper is deterministic apart from request ids', { skip }, async () => {
  const planner = createPlanner({ bin });
  try {
    const first = await planner.plan(request());
    const second = await planner.plan(request());
    assert.equal(first.fingerprint, second.fingerprint);
    assert.deepEqual(first.items, second.items);
  } finally {
    planner.close();
  }
});

test('real helper keeps serving after malformed input and exits on stdin close', { skip }, async () => {
  const child = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = [];
  let stdout = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    stdout += chunk;
    for (;;) {
      const newline = stdout.indexOf('\n');
      if (newline < 0) break;
      const line = stdout.slice(0, newline).trim();
      stdout = stdout.slice(newline + 1);
      if (line) lines.push(line);
    }
  });
  child.stdin.write('not-json\n');
  child.stdin.write('{"v":1,"op":"info","reqId":"after-bad"}\n');
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('helper response timeout')), 10_000);
    const check = () => {
      if (lines.length < 2) return;
      clearTimeout(timer);
      resolve();
    };
    child.stdout.on('data', check);
    check();
  });
  assert.equal(JSON.parse(lines[0]).error, 'bad_json');
  assert.equal(JSON.parse(lines[1]).reqId, 'after-bad');
  child.stdin.end();
  const [code] = await once(child, 'exit');
  assert.equal(code, 0);
});
