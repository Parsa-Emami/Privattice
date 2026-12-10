import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export default defineConfig({
  testDir: './tests/browser',
  timeout: 30000,
  use: {
    baseURL: 'http://127.0.0.1:4303', browserName: 'chromium', headless: true,
    launchOptions: process.env.WEB_TEST_CHROMIUM ? { executablePath: process.env.WEB_TEST_CHROMIUM, args: ['--no-sandbox'] } : {},
  },
  webServer: process.platform === 'linux' ? {
    command: 'npm start',
    url: 'http://127.0.0.1:4303/readyz',
    reuseExistingServer: false,
    timeout: 60000,
    env: { ...process.env, PRIVATTICE_DATA_DIR: join(tmpdir(), 'privattice-playwright-' + process.pid + '-' + Date.now()) },
  } : undefined,
  reporter: 'list',
});
