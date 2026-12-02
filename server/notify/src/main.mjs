import http from 'node:http';
import { loadConfig } from './config.mjs';
import { createDirectus } from './directus.mjs';
import { createPlanner } from './planner.mjs';
import { createApp } from './server.mjs';
import { createScheduler } from './scheduler.mjs';
import { createSenders, createWebPushSender } from './webpush.mjs';

function main() {
  let config;
  try { config = loadConfig(process.env); }
  catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exit(1);
  }
  const log = line => process.stdout.write(`${line}\n`);
  const directus = createDirectus({
    url: config.directusUrl,
    serviceToken: config.serviceToken,
  });
  const planner = createPlanner({ bin: config.planBin, log });
  const senders = createSenders({
    web: createWebPushSender({ vapid: config.vapid }),
  });
  const scheduler = createScheduler({ directus, planner, senders, config, log });
  const app = createApp({ config, directus, planner, log });
  const server = http.createServer((req, res) => {
    Promise.resolve(app(req, res)).catch(() => {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'internal' }));
    });
  });
  server.listen(config.port, () => {
    process.stdout.write(JSON.stringify({
      event: 'listening',
      port: config.port,
      enabled: config.enabled,
    }) + '\n');
  });
  scheduler.start();
  const shutdown = () => {
    scheduler.stop();
    planner.close();
    server.close(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

main();
