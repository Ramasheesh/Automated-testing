import { defineConfig, devices } from '@playwright/test';
import dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.resolve(__dirname, '.env') });

const hasExplicitSpecArg = process.argv.some(
  (arg) => arg.endsWith('.spec.ts') || arg.endsWith('.test.ts')
);
if (!hasExplicitSpecArg) {
  process.env.PW_SINGLE_FLOW = '1';
}

export default defineConfig({
  testDir: './tests',
  testMatch: hasExplicitSpecArg ? ['**/*.spec.ts'] : ['**/e2e-flow.spec.ts'],
  timeout: 90_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  workers: 1,
  reporter: [
    ['html', { open: 'never' }],
    ['./excel-reporter.ts'],
  ],
  use: {
    baseURL: process.env.BASE_URL || 'https://bainzo.com',
    headless: false,
    launchOptions: {
      slowMo: 800,
    },
    actionTimeout: 15_000,
    navigationTimeout: 30_000,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
});
