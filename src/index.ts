import 'dotenv/config';
import { access, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { loadConfig } from './config.js';
import { StateStore } from './state.js';
import { createTelegramApp } from './telegram/bot.js';

async function main(): Promise<void> {
  const config = loadConfig();
  const store = new StateStore(config.statePath);
  await store.load();

  const stopFilePath = join(dirname(config.statePath), '.stop');
  await unlink(stopFilePath).catch(() => undefined);

  const app = createTelegramApp(config, store);

  let stopping = false;
  let stopWatcher: NodeJS.Timeout | null = null;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    if (stopWatcher) {
      clearInterval(stopWatcher);
      stopWatcher = null;
    }
    await app.stop();
    process.exit(0);
  };

  stopWatcher = setInterval(() => {
    void access(stopFilePath)
      .then(async () => {
        await unlink(stopFilePath).catch(() => undefined);
        await shutdown();
      })
      .catch(() => undefined);
  }, 750);
  stopWatcher.unref();

  process.once('SIGINT', () => void shutdown());
  process.once('SIGTERM', () => void shutdown());
  process.once('SIGBREAK', () => void shutdown());

  await app.start();
}

main().catch((err) => {
  console.error('[Fatal]', err instanceof Error ? err.message : err);
  process.exit(1);
});
