import { spawn } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildServer } from './server.js';

const appDirectory = resolve(fileURLToPath(new URL('.', import.meta.url)), '../..');
const dataDirectory = process.env.LAYER_STUDIO_DATA_DIR
  ? resolve(process.env.LAYER_STUDIO_DATA_DIR)
  : undefined;
const configuredPort = Number(process.env.LAYER_STUDIO_PORT ?? 4310);
const port = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65_535 ? configuredPort : 4310;
const app = await buildServer({
  logger: true,
  webRoot: resolve(appDirectory, 'web/dist'),
  ...(dataDirectory ? {
    databasePath: resolve(dataDirectory, 'studio.sqlite'),
    assetsDir: resolve(dataDirectory, 'assets'),
  } : {}),
});

const close = async () => {
  await app.close();
  process.exit(0);
};
process.once('SIGINT', close);
process.once('SIGTERM', close);

try {
  await app.listen({ host: '127.0.0.1', port });
  if (process.env.LAYER_STUDIO_OPEN === '1') {
    const url = `http://127.0.0.1:${port}`;
    const [command, args] = process.platform === 'darwin'
      ? ['open', [url]]
      : process.platform === 'win32'
        ? ['cmd', ['/c', 'start', '', url]]
        : ['xdg-open', [url]];
    const opener = spawn(command, args, { detached: true, stdio: 'ignore' });
    opener.unref();
  }
} catch (error) {
  app.log.error(error);
  await app.close();
  process.exit(1);
}
