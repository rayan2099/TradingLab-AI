import { defineConfig, devices } from '@playwright/test';
/** Needs the platform running: scripts/local.sh (see docs/TESTING.md). Each test signs up its own user. */
export default defineConfig({
  testDir: 'e2e',
  timeout: 150_000,
  expect: { timeout: 20_000 },
  workers: 2,
  reporter: [['list']],
  use: { baseURL: process.env.E2E_URL ?? 'http://localhost:3000', launchOptions: { executablePath: process.env.E2E_CHROMIUM || undefined }, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
