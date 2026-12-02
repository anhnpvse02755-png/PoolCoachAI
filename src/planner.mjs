import { spawn as nodeSpawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';

export class PlannerError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export function createPlanner({
  bin,
  spawn = nodeSpawn,
  timeoutMs = 10_000,
  log = () => {},
}) {
  let child;
  let healthy = false;
  let closed = false;
  let nextId = 0;
  let stdout = '';
  let decoder = new StringDecoder('utf8');
  const pending = new Map();

  function failPending(code) {
    healthy = false;
    for (const [id, request] of pending) {
      clearTimeout(request.timer);
      request.reject(new PlannerError(code));
      pending.delete(id);
    }
  }

  function stopChild(code) {
    const current = child;
    child = undefined;
    if (current) {
      current.kill();
      failPending(code);
    }
  }

  function onLine(line) {
    let response;
    try {
      response = JSON.parse(line);
    } catch {
      log(JSON.stringify({ event: 'helper_bad_line' }));
      return;
    }
    if (!response || typeof response.reqId !== 'string') return;
    const request = pending.get(response.reqId);
    if (!request) return;
    pending.delete(response.reqId);
    clearTimeout(request.timer);
    if (response.ok === true) {
      healthy = true;
      request.resolve(response);
    } else {
      request.reject(new PlannerError(response.error ?? 'failed'));
    }
  }

  function startChild() {
    if (closed) throw new PlannerError('closed');
    if (child) return child;
    let process;
    try {
      process = spawn(bin, [], { stdio: ['pipe', 'pipe', 'pipe'] });
    } catch {
      healthy = false;
      throw new PlannerError('spawn');
    }
    child = process;
    stdout = '';
    decoder = new StringDecoder('utf8');
    process.stdout.on('data', chunk => {
      stdout += decoder.write(chunk);
      for (;;) {
        const index = stdout.indexOf('\n');
        if (index < 0) break;
        const line = stdout.slice(0, index).replace(/\r$/, '');
        stdout = stdout.slice(index + 1);
        onLine(line);
      }
    });
    process.stderr.on('data', () => log(JSON.stringify({ event: 'helper_stderr' })));
    process.on('error', () => {
      if (child === process) {
        child = undefined;
        failPending('exited');
      }
    });
    process.on('exit', () => {
      if (child === process) {
        child = undefined;
        failPending('exited');
      }
    });
    return process;
  }

  function send(request) {
    const process = startChild();
    const reqId = String(++nextId);
    const line = JSON.stringify({ ...request, reqId });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(reqId);
        reject(new PlannerError('timeout'));
        if (child === process) stopChild('timeout');
      }, timeoutMs);
      pending.set(reqId, { resolve, reject, timer });
      process.stdin.write(`${line}\n`, error => {
        if (!error) return;
        const item = pending.get(reqId);
        if (!item) return;
        pending.delete(reqId);
        clearTimeout(item.timer);
        item.reject(new PlannerError('write'));
      });
    });
  }

  return {
    info() { return send({ v: 1, op: 'info' }); },
    plan(request) { return send({ ...request, v: 1, op: 'plan' }); },
    close() {
      closed = true;
      const current = child;
      child = undefined;
      if (current) current.stdin.end();
      failPending('closed');
    },
    get healthy() { return healthy; },
  };
}
