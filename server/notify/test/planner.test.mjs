import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createPlanner, PlannerError } from '../src/planner.mjs';

function fakeSpawn(responder) {
  const children = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = new EventEmitter();
    child.stdin.write = (line, callback) => {
      const request = JSON.parse(line);
      responder?.(child, request);
      callback?.();
    };
    child.stdin.end = () => child.emit('exit', 0);
    child.kill = () => child.emit('exit', 1);
    children.push(child);
    return child;
  };
  return { spawn, children };
}

test('planner routes replies by reqId and marks healthy', async () => {
  const fake = fakeSpawn((child, request) => {
    setImmediate(() => child.stdout.emit('data', Buffer.from(
      `${JSON.stringify({ reqId: request.reqId, ok: true, kinds: [] })}\n`,
    )));
  });
  const planner = createPlanner({ bin: 'helper', spawn: fake.spawn });
  const info = await planner.info();
  assert.deepEqual(info.kinds, []);
  assert.equal(planner.healthy, true);
  planner.close();
});

test('timeout kills child and the next request respawns', async () => {
  let count = 0;
  const fake = fakeSpawn((child, request) => {
    count++;
    if (count > 1) setImmediate(() => child.stdout.emit(
      'data',
      Buffer.from(`${JSON.stringify({ reqId: request.reqId, ok: true })}\n`),
    ));
  });
  const planner = createPlanner({ bin: 'helper', spawn: fake.spawn, timeoutMs: 10 });
  await assert.rejects(planner.info(), error => error instanceof PlannerError && error.code === 'timeout');
  await planner.info();
  assert.equal(fake.children.length, 2);
  planner.close();
});

test('malformed helper output is logged without leaking the line', async () => {
  const events = [];
  const fake = fakeSpawn((child, request) => {
    setImmediate(() => {
      child.stdout.emit('data', Buffer.from('not-json-with-user-content\n'));
      child.stdout.emit('data', Buffer.from(`${JSON.stringify({ reqId: request.reqId, ok: true })}\n`));
    });
  });
  const planner = createPlanner({ bin: 'helper', spawn: fake.spawn, log: line => events.push(line) });
  await planner.info();
  assert.equal(events.length, 1);
  assert.equal(events[0], JSON.stringify({ event: 'helper_bad_line' }));
  planner.close();
});
