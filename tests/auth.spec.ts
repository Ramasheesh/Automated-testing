import { expect, test } from './fixtures/test-fixtures';

const STACK_TRACE_PATTERNS = [
  /at\s+[A-Za-z0-9_$.]+\s+\([^)]+:\d+:\d+\)/,
  /node_modules[\\/]/i,
  /TypeError:|ReferenceError:|SyntaxError:/,
  /SQLSTATE\[|psql:|PG::|ORA-\d+|mysql_/i,
  /ECONNREFUSED|ETIMEDOUT/,
  /Traceback \(most recent call last\)/i,
];

export function registerAuthPublicTests(): void {
  test.describe('Authentication & Session (Logged-Out Checks)', () => {
    test('protected routes redirect unauthenticated users to sign-in', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Authentication & Session' });

      const { page, context } = session;
      const protectedPaths = ['/', '/parcels', '/addresses', '/wallet'];

      for (const routePath of protectedPaths) {
        await context.clearCookies();
        await page.evaluate(() => sessionStorage.clear()).catch(() => {});
        await page.goto(`${envConfig.appBaseUrl}${routePath}`, {
          waitUntil: 'domcontentloaded',
        });

        // After 3 unauthenticated redirects in one session, app.bainzo.com may show its loop-guard screen;
        // clearing app-origin storage and clicking "Try again" completes the sign-in redirect in the same tab.
        const signInUrlPattern = /account\.bainzo\.com\/sign-in/;
        await Promise.race([
          page.waitForURL(signInUrlPattern, { timeout: 20_000 }),
          page.getByRole('button', { name: /Try again/i }).waitFor({ state: 'visible', timeout: 20_000 }),
        ]);

        if (!signInUrlPattern.test(page.url())) {
          await page.evaluate(() => {
            sessionStorage.clear();
            localStorage.clear();
          });
          await page.getByRole('button', { name: /Try again/i }).click();
          await page.waitForURL(signInUrlPattern, { timeout: 20_000 });
        }

        await expect(page.locator('#email')).toBeVisible();

        const bodyText = await page.locator('body').innerText();
        expect(bodyText).not.toContain(envConfig.email);
        expect(bodyText).not.toMatch(/Suite BNZ-/i);
      }

      session.markLoggedOut();
      testInfo.annotations.push({
        type: 'notes',
        description: `Verified unauthenticated redirect to sign-in in same tab for ${protectedPaths.length} protected routes`,
      });
    });

    test('invalid password returns 401 and clean error UI without stack trace leaks', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Authentication & Session' });

      const { page, loginPage, apiObserver } = session;
      if (!page.url().includes('account.bainzo.com/sign-in')) {
        await loginPage.openVirtualAddressSignIn();
      }

      const loginResponsePromise = page.waitForResponse(
        (res) =>
          res.url().includes('/customer/auth/login') && res.request().method() === 'POST',
        { timeout: 15_000 }
      );

      await loginPage.submitCredentials(envConfig.email, 'WrongPassword!QaCheck999');
      const loginResponse = await loginResponsePromise;

      expect(loginResponse.status()).toBe(401);
      const body = await loginResponse.json();
      expect(body).toMatchObject({
        statusCode: 401,
        error: 'Unauthorized',
        message: 'INVALID_CREDENTIALS',
      });

      await expect(loginPage.errorMessage).toBeVisible();
      await expect(page).toHaveURL(/account\.bainzo\.com\/sign-in/);

      if (await loginPage.errorDetailsToggle.isVisible()) {
        await loginPage.errorDetailsToggle.click();
      }

      const visibleText = await page.locator('body').innerText();
      for (const pattern of STACK_TRACE_PATTERNS) {
        expect(visibleText, `Should not expose stack trace matching ${pattern}`).not.toMatch(pattern);
      }

      await apiObserver.flush();
      expect(apiObserver.getServerErrors()).toEqual([]);
    });

    test('non-existent email returns generic 401 error without user enumeration', async ({
      session,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Authentication & Session' });

      const { page, loginPage, apiObserver } = session;
      if (!page.url().includes('account.bainzo.com/sign-in')) {
        await loginPage.openVirtualAddressSignIn();
      }

      const loginResponsePromise = page.waitForResponse(
        (res) =>
          res.url().includes('/customer/auth/login') && res.request().method() === 'POST',
        { timeout: 15_000 }
      );

      const fakeEmail = `qa.nonexistent.${Date.now()}@example.com`;
      await loginPage.submitCredentials(fakeEmail, 'SomeInvalidPass123!');
      const loginResponse = await loginResponsePromise;

      expect(loginResponse.status()).toBe(401);
      const body = await loginResponse.json();
      expect(body.message).toBe('INVALID_CREDENTIALS');

      await expect(loginPage.errorMessage).toBeVisible();
      const visibleText = await page.locator('body').innerText();
      expect(visibleText).not.toMatch(/user not found|account does not exist|no such user/i);
      for (const pattern of STACK_TRACE_PATTERNS) {
        expect(visibleText).not.toMatch(pattern);
      }

      await apiObserver.flush();
      expect(apiObserver.getServerErrors()).toEqual([]);
    });
  });
}

export function registerAuthLoginAndSessionTests(): void {
  test.describe('Authentication & Session (Single Login & Persistence)', () => {
    test('valid Virtual Address login authenticates user once and renders dashboard', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Authentication & Session' });

      const { page, loginPage, dashboardPage, apiObserver } = session;

      await loginPage.loginAsValidUser();
      await dashboardPage.waitForAuthenticatedState();
      session.markLoggedIn();

      await expect(page).toHaveURL(
        new RegExp(`^${envConfig.appBaseUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)
      );
      await expect(dashboardPage.dashboardHeading).toBeVisible();
      await expect(dashboardPage.virtualAddressLink).toBeVisible();

      await apiObserver.flush();
      expect(apiObserver.getServerErrors(), 'Zero 5xx server errors during login flow').toEqual([]);

      const smoothEndpoints = apiObserver.getSmoothRecords().map((r) => r.endpoint);
      expect(smoothEndpoints).toContain('account.bainzo.com/customer/auth/login');
      expect(smoothEndpoints).toContain('app.bainzo.com/customer/auth/exchange');
      expect(smoothEndpoints).toContain('app.bainzo.com/customer/me');
      expect(smoothEndpoints).toContain('app.bainzo.com/customer/dashboard');
    });

    test('authenticated session persists across reload, back, and forward navigation without re-login', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Authentication & Session' });

      await session.ensureLoggedIn();
      const { page, dashboardPage, apiObserver } = session;

      await dashboardPage.openSection(
        dashboardPage.virtualAddressLink,
        /\/virtual-addresses/,
        /Virtual addresses/i
      );

      await page.reload({ waitUntil: 'domcontentloaded' });
      await dashboardPage.waitForAuthenticatedState();

      await expect(page).toHaveURL(/https:\/\/app\.bainzo\.com\/virtual-addresses/);
      await expect(page.getByRole('heading', { name: /Virtual addresses/i })).toBeVisible();
      await expect(dashboardPage.userMenuButton(envConfig.email)).toBeVisible();

      // Verify browser Back & Forward navigation stays authenticated in the same tab
      await page.goBack();
      await expect(page).toHaveURL(/https:\/\/app\.bainzo\.com\/?$/);
      await dashboardPage.waitForAuthenticatedState();

      await page.goForward();
      await expect(page).toHaveURL(/https:\/\/app\.bainzo\.com\/virtual-addresses/);
      await expect(page.getByRole('heading', { name: /Virtual addresses/i })).toBeVisible();

      await page.goBack();
      await expect(page).toHaveURL(/https:\/\/app\.bainzo\.com\/?$/);
      await dashboardPage.waitForAuthenticatedState();

      await apiObserver.flush();
      expect(apiObserver.getServerErrors(), 'Zero 5xx errors after session reload').toEqual([]);
      const refreshCalls = apiObserver
        .getRecords()
        .filter((r) => r.endpoint === 'app.bainzo.com/customer/auth/refresh' && r.status === 200);
      expect(refreshCalls.length).toBeGreaterThan(0);
    });
  });
}

if (!process.env.PW_SINGLE_FLOW) {
  registerAuthPublicTests();
  registerAuthLoginAndSessionTests();
}
