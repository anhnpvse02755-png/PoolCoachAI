import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

async function loadWorker() {
  const source = await readFile(
    fileURLToPath(new URL('../../../web/push/sw.js', import.meta.url)),
    'utf8',
  );
  const handlers = new Map();
  const shown = [];
  const posted = [];
  const requests = [];
  const channels = [];
  const clients = [{
    postMessage: value => posted.push(value),
    focus: async () => {},
  }];
  const self = {
    addEventListener: (name, handler) => handlers.set(name, handler),
    skipWaiting: async () => {},
    clients: {
      claim: async () => {},
      matchAll: async () => clients,
      openWindow: async () => {},
    },
    registration: {
      showNotification: async (title, options) => shown.push({ title, options }),
      pushManager: {
        getSubscription: async () => ({ endpoint: 'https://push.example/device' }),
      },
    },
  };
  class BroadcastChannel {
    constructor(name) { this.name = name; channels.push(this); }
    postMessage(value) { this.message = value; }
    close() {}
  }
  const context = {
    self,
    BroadcastChannel,
    fetch: async (...args) => { requests.push(args); return { ok: true }; },
    Date,
    JSON,
    String,
    encodeURIComponent,
  };
  vm.runInNewContext(source, context);
  return { handlers, shown, posted, requests, channels };
}

test('push shows a notification, acknowledges it, and broadcasts shown state', async () => {
  const worker = await loadWorker();
  let completed;
  worker.handlers.get('push')({
    data: {
      json: () => ({
        v: 1,
        deliveryId: 'delivery-1',
        notificationId: 7,
        kind: 'schedule',
        key: 'slot:1',
        title: 'Tập luyện',
        body: 'Đã đến giờ',
        payload: 'v2|u1|schedule|slot:1',
        ackUrl: 'https://notify.example/push/ack',
      }),
    },
    waitUntil: promise => { completed = promise; },
  });
  await completed;
  assert.equal(worker.shown[0].title, 'Tập luyện');
  assert.equal(worker.shown[0].options.tag, '7');
  assert.equal(worker.requests[0][0], 'https://notify.example/push/ack');
  assert.deepEqual(JSON.parse(worker.requests[0][1].body), {
    endpoint: 'https://push.example/device',
    deliveryId: 'delivery-1',
  });
  assert.equal(worker.channels[0].message.type, 'shown');
  assert.equal(worker.posted[0].type, 'shown');
});

test('notification click focuses a client and forwards the payload', async () => {
  const worker = await loadWorker();
  let completed;
  let closed = false;
  worker.handlers.get('notificationclick')({
    notification: {
      data: { payload: 'v2|u1|schedule|slot:1' },
      close: () => { closed = true; },
    },
    waitUntil: promise => { completed = promise; },
  });
  await completed;
  assert.equal(closed, true);
  assert.equal(worker.posted[0].type, 'tap');
});
