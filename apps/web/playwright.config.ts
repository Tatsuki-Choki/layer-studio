import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.LAYER_STUDIO_E2E_PORT ?? 4311);
const baseURL = `http://127.0.0.1:${port}`;
// CLI連携テストの子プロセスも、同じ隔離サーバーへ接続する。
process.env.CANVAS_SERVER_URL = baseURL;

export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  timeout: 45_000,
  use: {
    baseURL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `pnpm --dir ../.. build && LAYER_STUDIO_PORT=${port} LAYER_STUDIO_DATA_DIR=/tmp/layer-studio-playwright-${process.pid} pnpm --dir ../.. start`,
    url: baseURL,
    reuseExistingServer: false,
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
