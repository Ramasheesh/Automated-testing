import { test as base, expect, type BrowserContext, type Page } from '@playwright/test';
import { ApiObserver } from '../helpers/api-observer';
import { getTestEnvConfig, type TestEnvConfig } from '../helpers/env';
import { ContactPage } from '../pages/contact.page';
import { DashboardPage } from '../pages/dashboard.page';
import { LoginPage } from '../pages/login.page';

export interface SingleTabSession {
  context: BrowserContext;
  page: Page;
  envConfig: TestEnvConfig;
  apiObserver: ApiObserver;
  loginPage: LoginPage;
  dashboardPage: DashboardPage;
  contactPage: ContactPage;
  isLoggedIn: () => boolean;
  markLoggedIn: () => void;
  markLoggedOut: () => void;
  ensureLoggedIn: () => Promise<void>;
}

export interface CustomFixtures {
  envConfig: TestEnvConfig;
  session: SingleTabSession;
}

export interface WorkerFixtures {
  sharedSession: SingleTabSession;
}

export const test = base.extend<CustomFixtures, WorkerFixtures>({
  envConfig: async ({}, use) => {
    await use(getTestEnvConfig());
  },

  sharedSession: [
    async ({ browser }, use) => {
      const envConfig = getTestEnvConfig();
      const context = await browser.newContext();
      const page = await context.newPage();
      const apiObserver = new ApiObserver(page);
      apiObserver.start();

      const loginPage = new LoginPage(page, envConfig);
      const dashboardPage = new DashboardPage(page, envConfig);
      const contactPage = new ContactPage(page);

      let loggedIn = false;
      const appHost = new URL(envConfig.appBaseUrl).hostname;

      const sessionObj: SingleTabSession = {
        context,
        page,
        envConfig,
        apiObserver,
        loginPage,
        dashboardPage,
        contactPage,
        isLoggedIn: () => loggedIn,
        markLoggedIn: () => {
          loggedIn = true;
        },
        markLoggedOut: () => {
          loggedIn = false;
        },
        ensureLoggedIn: async () => {
          if (!loggedIn) {
            await loginPage.loginAsValidUser();
            await dashboardPage.waitForAuthenticatedState();
            loggedIn = true;
            return;
          }

          let currentUrl: URL | null = null;
          try {
            currentUrl = new URL(page.url());
          } catch {
            currentUrl = null;
          }

          if (!currentUrl || currentUrl.hostname !== appHost) {
            await page.goto(envConfig.appBaseUrl, { waitUntil: 'domcontentloaded' });
            await dashboardPage.waitForAuthenticatedState();
            return;
          }

          if (currentUrl.pathname !== '/') {
            if (await dashboardPage.dashboardHomeLink.isVisible()) {
              await dashboardPage.dashboardHomeLink.click();
              await page.waitForURL(`${envConfig.appBaseUrl}/`, { timeout: 15_000 });
            } else {
              await page.goto(envConfig.appBaseUrl, { waitUntil: 'domcontentloaded' });
            }
          }
          await dashboardPage.waitForAuthenticatedState();
        },
      };

      await use(sessionObj);

      apiObserver.stop();
      await context.close();
    },
    { scope: 'worker' },
  ],

  session: async ({ sharedSession }, use, testInfo) => {
    await sharedSession.apiObserver.resetForTest();
    try {
      await use(sharedSession);
    } finally {
      await sharedSession.apiObserver.exportToTestInfo(testInfo);
    }
  },
});

export { expect };
