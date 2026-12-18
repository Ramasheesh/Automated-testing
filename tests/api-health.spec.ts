import { expect, test } from './fixtures/test-fixtures';

const MAX_LATENCY_MS = 1500;

async function withNoRuntimeErrors(
  page: import('@playwright/test').Page,
  fn: () => Promise<void>
): Promise<void> {
  const dialogs: string[] = [];
  const pageErrors: string[] = [];
  const onDialog = async (dialog: { message: () => string; dismiss: () => Promise<void> }) => {
    dialogs.push(dialog.message());
    await dialog.dismiss();
  };
  const onPageError = (err: Error) => pageErrors.push(err.message);
  page.on('dialog', onDialog);
  page.on('pageerror', onPageError);
  try {
    await fn();
    expect(dialogs, 'No unexpected alert dialogs').toEqual([]);
    expect(pageErrors, 'No uncaught runtime page errors').toEqual([]);
  } finally {
    page.off('dialog', onDialog);
    page.off('pageerror', onPageError);
  }
}

export function registerApiHealthPublicTests(): void {
  test.describe('API Health, Latency & Rate Limiting (Public Endpoints)', () => {
    test('public and auth-portal status/provider APIs return healthy 2xx JSON under latency threshold', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'API Health & Rate Limiting' });

      const { page, loginPage, apiObserver } = session;
      await loginPage.openVirtualAddressSignIn();
      await apiObserver.flush();

      expect(apiObserver.getServerErrors()).toEqual([]);
      expect(apiObserver.getFailedRequests()).toEqual([]);

      const publicEndpoints = [
        {
          url: `${envConfig.accountBaseUrl}/customer/status`,
          validate: (data: Record<string, unknown>) => {
            expect(data).toHaveProperty('alerts');
            expect(Array.isArray(data.alerts)).toBe(true);
          },
        },
        {
          url: `${envConfig.accountBaseUrl}/customer/auth/providers`,
          validate: (data: Record<string, unknown>) => {
            expect(typeof data.google).toBe('boolean');
          },
        },
      ];

      await page.request.get(`${envConfig.accountBaseUrl}/customer/status`);

      for (const ep of publicEndpoints) {
        const start = performance.now();
        const response = await page.request.get(ep.url);
        const latencyMs = performance.now() - start;

        const record = await apiObserver.recordDirectApiResponse('GET', ep.url, response, latencyMs, {
          workingSmoothly: response.status() === 200 && latencyMs < MAX_LATENCY_MS,
        });

        expect(response.status(), `${ep.url} should return 200`).toBe(200);
        expect(response.headers()['content-type']).toContain('application/json');
        expect(record.isJsonValid).toBe(true);
        expect(
          latencyMs,
          `${ep.url} latency ${latencyMs.toFixed(1)}ms should be < ${MAX_LATENCY_MS}ms`
        ).toBeLessThan(MAX_LATENCY_MS);

        if (record.jsonBody && typeof record.jsonBody === 'object') {
          ep.validate(record.jsonBody as Record<string, unknown>);
        }
      }
    });

    test('controlled burst check verifies rate-limiting behavior on lightweight public endpoint', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'API Health & Rate Limiting' });

      const { page, apiObserver } = session;
      const burstCount = 15;
      const targetUrl = `${envConfig.accountBaseUrl}/customer/status`;

      const statuses: number[] = [];
      const latencies: number[] = [];

      const responses = await Promise.all(
        Array.from({ length: burstCount }, async () => {
          const start = performance.now();
          const res = await page.request.get(targetUrl, { timeout: 30_000 });
          const latencyMs = performance.now() - start;
          return { res, latencyMs };
        })
      );

      let first429Index = -1;
      for (let i = 0; i < responses.length; i += 1) {
        const { res, latencyMs } = responses[i];
        const status = res.status();
        statuses.push(status);
        latencies.push(latencyMs);

        if (status === 429 && first429Index === -1) {
          first429Index = i + 1;
        }

        await apiObserver.recordDirectApiResponse('GET', targetUrl, res, latencyMs, {
          workingSmoothly: status === 200 && latencyMs <= MAX_LATENCY_MS,
          notes:
            status === 429
              ? `Burst request #${i + 1}/${burstCount} enforced 429 Too Many Requests`
              : `Burst request #${i + 1}/${burstCount}`,
        });
      }

      const serverErrorCount = statuses.filter((s) => s >= 500).length;
      expect(serverErrorCount, 'Burst check must not trigger 5xx server crashes').toBe(0);

      const status200Count = statuses.filter((s) => s === 200).length;
      const status429Count = statuses.filter((s) => s === 429).length;
      const avgLatency = (latencies.reduce((a, b) => a + b, 0) / latencies.length).toFixed(1);
      const maxLatency = Math.max(...latencies).toFixed(1);

      const rateLimitNote =
        status429Count > 0
          ? `Rate limiting ENFORCED: 429 triggered at request #${first429Index}/${burstCount} (${status429Count}x 429, ${status200Count}x 200; avg ${avgLatency}ms, max ${maxLatency}ms)`
          : `Rate limit burst (${burstCount} requests to GET account.bainzo.com/customer/status): ${status200Count}/${burstCount} returned 200 OK, 0x 429 (not enforced at ${burstCount} req burst; avg ${avgLatency}ms, max ${maxLatency}ms)`;

      testInfo.annotations.push({
        type: 'rate-limit',
        description: rateLimitNote,
      });
    });
  });
}

export function registerApiHealthAuthedTests(): void {
  test.describe('API Health, Latency & Rate Limiting (Authenticated Flows)', () => {
    test('all 12 sidebar pages load cleanly and fire healthy 2xx JSON APIs', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'API Health & Rate Limiting' });

      await session.ensureLoggedIn();
      const { page, dashboardPage, apiObserver } = session;

      // Fresh mount with existing session cookies so every module emits fresh API calls without re-login
      await page.goto(envConfig.appBaseUrl, { waitUntil: 'domcontentloaded' });
      await dashboardPage.waitForAuthenticatedState();

      await withNoRuntimeErrors(page, async () => {
        const navStops: Array<{
          link: import('@playwright/test').Locator;
          urlPart: RegExp;
          heading?: RegExp;
        }> = [
          { link: dashboardPage.virtualAddressLink, urlPart: /\/virtual-addresses/, heading: /Virtual addresses/i },
          { link: dashboardPage.exploreStoresLink, urlPart: /\/sellers/, heading: /Popular Stores/i },
          { link: dashboardPage.declareParcelLink, urlPart: /\/declare/, heading: /Declare/i },
          { link: dashboardPage.myLockerLink, urlPart: /\/parcels/, heading: /My Locker/i },
          { link: dashboardPage.shipmentsLink, urlPart: /\/shipments/, heading: /Shipments/i },
          { link: dashboardPage.addressesLink, urlPart: /\/addresses/, heading: /Addresses/i },
          { link: dashboardPage.rateCalculatorLink, urlPart: /\/rate-calculator/, heading: /Rate calculator/i },
          { link: dashboardPage.walletLink, urlPart: /\/wallet/, heading: /Wallet/i },
          { link: dashboardPage.verificationLink, urlPart: /\/kyc/, heading: /KYC/i },
          { link: dashboardPage.referEarnLink, urlPart: /\/refer/, heading: /Refer & earn/i },
          { link: dashboardPage.supportLink, urlPart: /\/support/, heading: /How can we help/i },
        ];

        for (const stop of navStops) {
          await dashboardPage.openSection(stop.link, stop.urlPart, stop.heading);
        }

        await page.goBack();
        await dashboardPage.openSection(dashboardPage.dashboardHomeLink, /https:\/\/app\.bainzo\.com\/?$/);
      });

      await page.waitForTimeout(800);
      await apiObserver.flush();

      expect(apiObserver.getServerErrors(), 'Zero 5xx responses across all 12 sidebar pages').toEqual([]);
      expect(apiObserver.getFailedRequests(), 'Zero failed XHR requests across all 12 pages').toEqual([]);

      const smoothCalls = apiObserver.getSmoothRecords();
      const endpointsSeen = new Set(smoothCalls.map((c) => c.endpoint));

      for (const expectedEndpoint of [
        'app.bainzo.com/customer/me',
        'app.bainzo.com/customer/dashboard',
        'app.bainzo.com/customer/virtual-addresses',
        'app.bainzo.com/customer/declare/counters',
        'app.bainzo.com/customer/maps/config',
        'app.bainzo.com/customer/packages',
        'app.bainzo.com/customer/shipments',
        'app.bainzo.com/customer/addresses',
        'app.bainzo.com/customer/shipping-countries',
        'app.bainzo.com/customer/wallet/list',
        'app.bainzo.com/customer/wallet/transactions',
        'app.bainzo.com/customer/kyc',
        'app.bainzo.com/customer/kyc/requirements',
        'app.bainzo.com/customer/referrals/me',
        'app.bainzo.com/customer/support/tickets',
        'app.bainzo.com/customer/support/articles',
      ]) {
        expect(
          endpointsSeen.has(expectedEndpoint),
          `Expected smooth 2xx API call for ${expectedEndpoint}`
        ).toBe(true);
      }

      for (const call of smoothCalls) {
        expect(call.status).toBeLessThan(400);
        expect(call.isJsonValid, `${call.endpoint} should return valid JSON`).toBe(true);
      }

      testInfo.annotations.push({
        type: 'notes',
        description: `Verified all 12 sidebar pages (${endpointsSeen.size} unique endpoints)`,
      });
    });

    test('Shop & Receive + Header controls exercise every button, input, and sub-API safely', async ({
      session,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'API Health & Rate Limiting' });

      await session.ensureLoggedIn();
      const { page, dashboardPage, apiObserver } = session;

      await withNoRuntimeErrors(page, async () => {
        // 1. Dashboard & Header controls: Copy address, Notifications, Search, Theme switch
        const copyAddressBtn = page.locator('main button', { hasText: /Copy address/i }).first();
        if (await copyAddressBtn.isVisible()) {
          await copyAddressBtn.click();
        }

        await dashboardPage.notificationsButton.click();
        await page.waitForTimeout(400);
        await page.keyboard.press('Escape');

        await dashboardPage.headerSearch.fill('BNZ');
        await expect(dashboardPage.headerSearch).toHaveValue('BNZ');
        await dashboardPage.headerSearch.fill('');

        const initialThemeLabel = (await dashboardPage.themeSwitch.getAttribute('aria-label')) || '';
        await dashboardPage.themeSwitch.click();
        await expect(dashboardPage.themeSwitch).not.toHaveAttribute('aria-label', initialThemeLabel);
        await dashboardPage.themeSwitch.click();
        await expect(dashboardPage.themeSwitch).toHaveAttribute('aria-label', initialThemeLabel);

        // 2. Virtual Addresses: Copy All button -> Back
        await dashboardPage.openSection(
          dashboardPage.virtualAddressLink,
          /\/virtual-addresses/,
          /Virtual addresses/i
        );
        const copyAllBtn = page.locator('main button', { hasText: /Copy All/i }).first();
        if (await copyAllBtn.isVisible()) {
          await copyAllBtn.click();
        }
        await page.goBack();

        // 3. Explore Stores -> Back
        await dashboardPage.openSection(
          dashboardPage.exploreStoresLink,
          /\/sellers/,
          /Popular Stores/i
        );
        await page.goBack();

        // 4. Declare Parcel: Step 1 radios & Continue -> Step 2 all inputs, sub-APIs & Back
        await dashboardPage.openSection(dashboardPage.declareParcelLink, /\/declare/, /Declare/i);
        const reachRadios = page.locator('main input[name="reach"]');
        if ((await reachRadios.count()) > 0) {
          await reachRadios.first().check();
        }
        await page.locator('main button', { hasText: /^Continue$/i }).click();
        await expect(
          page.getByRole('heading', { name: /What's Inside Your Parcel/i })
        ).toBeVisible({ timeout: 15_000 });

        await page.locator('main input[name="trackingNumber"]').fill('QA-TEST-123456');
        await page.locator('main input[name="courierName"]').fill('Blue Dart');
        await page.locator('main input[name="orderId"]').fill('ORD-987654');
        await page.locator('main input[name="marketplace"]').fill('Test Store');
        await page.getByLabel('Item 1', { exact: true }).fill('Cotton Jacket');
        await page.getByLabel('HS code of item 1').fill('620192');
        await page.getByLabel('Quantity of item 1').fill('2');
        await page.getByLabel('Price each of item 1').fill('49.99');
        await page.locator('main input[name="contactPhone"]').fill('+919876543210');
        await page.locator('main textarea[name="remark"]').fill('QA non-destructive field check');

        const addDimensionsBtn = page.locator('main button', { hasText: /Add dimensions/i });
        if (await addDimensionsBtn.isVisible()) {
          await addDimensionsBtn.click();
        }
        const addAnotherBtn = page.locator('main button', { hasText: /Add Another Item/i });
        if (await addAnotherBtn.isVisible()) {
          await addAnotherBtn.click();
        }

        await page.locator('main button', { hasText: /^Back$/i }).click();
        await expect(page.locator('main button', { hasText: /^Continue$/i })).toBeVisible();

        // 5. My Locker: Filter buttons, Copy tracking ID, Search input
        await dashboardPage.openSection(dashboardPage.myLockerLink, /\/parcels/, /My Locker/i);
        const awaitingBtn = page.locator('main button', { hasText: /Awaiting Arrival/i }).first();
        if (await awaitingBtn.isVisible()) {
          await awaitingBtn.click();
        }
        const allBtn = page.locator('main button', { hasText: /^All/i }).first();
        if (await allBtn.isVisible()) {
          await allBtn.click();
        }
        const copyTrackingBtn = page.locator('main button', { hasText: /Copy tracking ID/i }).first();
        if (await copyTrackingBtn.isVisible()) {
          await copyTrackingBtn.click();
        }
        const parcelSearch = page.getByLabel('Search your parcels');
        await parcelSearch.fill('BNZ');
        await expect(parcelSearch).toHaveValue('BNZ');
        await parcelSearch.fill('');
      });

      await apiObserver.flush();
      expect(apiObserver.getServerErrors()).toEqual([]);
      const endpoints = new Set(apiObserver.getSmoothRecords().map((r) => r.endpoint));
      expect(endpoints.has('app.bainzo.com/customer/currencies')).toBe(true);
    });

    test('Shipping & My Account pages exercise every tab, modal, button, input, and sub-API safely', async ({
      session,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'API Health & Rate Limiting' });

      await session.ensureLoggedIn();
      const { page, dashboardPage, apiObserver } = session;

      await withNoRuntimeErrors(page, async () => {
        // 6. Shipments
        await dashboardPage.openSection(dashboardPage.shipmentsLink, /\/shipments/, /Shipments/i);

        // 7. Delivery Addresses: Pickup & Delivery tabs + Add address modal & validation
        await dashboardPage.openSection(dashboardPage.addressesLink, /\/addresses/, /Addresses/i);
        const pickupResPromise = page.waitForResponse(
          (res) => res.url().includes('/customer/addresses?use=PICKUP') && res.status() === 200
        );
        await page.getByRole('tab', { name: 'Pickup' }).click();
        await pickupResPromise;

        await page.getByRole('tab', { name: 'Delivery' }).click();
        const modalCountriesPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/customer/shipping-countries?capability=ships_to') &&
            res.status() === 200
        );
        await page.getByRole('button', { name: 'Add address' }).click();
        await modalCountriesPromise;

        const dialog = page.getByRole('dialog');
        await expect(dialog).toBeVisible();
        await dialog.locator('input[name="label"]').fill('QA Test Home');
        await dialog.locator('input[name="contactName"]').fill('QA Tester');
        await dialog.locator('input[name="contactPhone"]').fill('+919876543210');

        // Verify Save address enforces required country/address fields cleanly without creating fake address
        await dialog.getByRole('button', { name: 'Save address' }).click();
        const modalStillOpen = await dialog.isVisible();
        expect(modalStillOpen).toBe(true);
        await dialog.getByRole('button', { name: 'Cancel' }).click();
        await expect(dialog).toBeHidden();

        // 8. Rate Calculator: all numeric/text inputs, country selectors, Get prices & Clear
        await dashboardPage.openSection(
          dashboardPage.rateCalculatorLink,
          /\/rate-calculator/,
          /Rate calculator/i
        );
        const selects = page.locator('main select');
        if ((await selects.count()) >= 2 && (await selects.nth(0).isVisible())) {
          const originCount = await selects.nth(0).locator('option').count();
          const destCount = await selects.nth(1).locator('option').count();
          if (originCount > 1) await selects.nth(0).selectOption({ index: 1 });
          if (destCount > 1) await selects.nth(1).selectOption({ index: 1 });
        }
        await page.locator('main input[placeholder="1.25"]').fill('1.5');
        await page.getByLabel('Length in centimetres').fill('12');
        await page.getByLabel('Width in centimetres').fill('10');
        await page.getByLabel('Height in centimetres').fill('8');
        await page.locator('main input[name="postcode"]').fill('10001');
        const valueInput = page.locator('main input[placeholder="300"]');
        if (await valueInput.isVisible()) {
          await valueInput.fill('250');
        }
        await page.getByRole('button', { name: 'Get prices' }).click();
        await page.waitForTimeout(1000);
        await page.getByRole('button', { name: 'Clear' }).click();

        // 9. Wallet: amount input validation without triggering payment checkout
        await dashboardPage.openSection(dashboardPage.walletLink, /\/wallet/, /Wallet/i);
        const amountInput = page.locator('main input[name="amount"]');
        await expect(amountInput).toBeVisible();
        await amountInput.fill('');
        await page.locator('main button', { hasText: /Add funds/i }).click();
        const amountMissing = await amountInput.evaluate(
          (el: HTMLInputElement) => !el.checkValidity() && el.validity.valueMissing
        );
        expect(amountMissing).toBe(true);
        await amountInput.fill('100.00');
        await expect(amountInput).toHaveValue('100.00');

        // 10. Verification (KYC)
        await dashboardPage.openSection(dashboardPage.verificationLink, /\/kyc/, /KYC/i);
        await expect(
          page.getByRole('heading', { name: /Verification steps/i })
        ).toBeVisible();

        // 11. Refer & Earn: How rewards work & Details buttons
        await dashboardPage.openSection(dashboardPage.referEarnLink, /\/refer/, /Refer & earn/i);
        await page.getByRole('button', { name: 'How rewards work' }).click();
        await page.waitForTimeout(400);
        await page.keyboard.press('Escape');
        await page.getByRole('button', { name: 'Details' }).click();
        await page.waitForTimeout(400);
        await page.keyboard.press('Escape');

        // 12. Support: Search sub-API (?q=customs) & Help article button
        await dashboardPage.openSection(
          dashboardPage.supportLink,
          /\/support/,
          /How can we help/i
        );
        const articleSearchPromise = page.waitForResponse(
          (res) =>
            res.url().includes('/customer/support/articles') &&
            res.url().includes('q=customs') &&
            res.status() === 200
        );
        const supportSearch = page.getByPlaceholder('Search for an answer');
        await supportSearch.fill('customs');
        await articleSearchPromise;

        const articleBtn = page
          .locator('main button', { hasText: /Understanding customs documentation/i })
          .first();
        if (await articleBtn.isVisible()) {
          await articleBtn.click();
          await page.waitForTimeout(400);
          await page.keyboard.press('Escape');
        }
        await supportSearch.fill('');
      });

      await apiObserver.flush();
      expect(apiObserver.getServerErrors()).toEqual([]);
      const endpoints = new Set(apiObserver.getSmoothRecords().map((r) => r.endpoint));
      expect(endpoints.has('app.bainzo.com/customer/addresses')).toBe(true);
      expect(endpoints.has('app.bainzo.com/customer/support/articles')).toBe(true);
    });

    test('authenticated core APIs return expected schema contracts and smooth latency on direct probe', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'API Health & Rate Limiting' });

      await session.ensureLoggedIn();
      const { page, apiObserver } = session;
      await apiObserver.flush();

      const accessToken = apiObserver.getLatestAccessToken();
      expect(
        accessToken,
        'Should have captured active Bearer accessToken from single login/refresh session'
      ).toBeTruthy();

      const authedEndpoints: Array<{
        path: string;
        check: (body: Record<string, unknown>) => void;
      }> = [
        {
          path: '/customer/me',
          check: (body) => {
            expect(body).toHaveProperty('user');
            expect((body.user as { email?: string }).email).toBe(envConfig.email);
          },
        },
        {
          path: '/customer/dashboard',
          check: (body) => {
            expect(Array.isArray(body.virtualAddresses)).toBe(true);
            expect(typeof body.openPreAlerts).toBe('number');
          },
        },
        {
          path: '/customer/virtual-addresses',
          check: (body) => {
            expect(Array.isArray(body.items)).toBe(true);
          },
        },
        {
          path: '/customer/declare/counters',
          check: (body) => {
            expect(body).toBeTruthy();
          },
        },
        {
          path: '/customer/organizations',
          check: (body) => {
            expect(Array.isArray(body.items)).toBe(true);
          },
        },
        {
          path: '/customer/shipments',
          check: (body) => {
            expect(Array.isArray(body.items)).toBe(true);
          },
        },
        {
          path: '/customer/packages',
          check: (body) => {
            expect(Array.isArray(body.items)).toBe(true);
          },
        },
        {
          path: '/customer/addresses',
          check: (body) => {
            expect(body).toBeTruthy();
          },
        },
        {
          path: '/customer/wallet/list',
          check: (body) => {
            expect(body).toBeTruthy();
          },
        },
        {
          path: '/customer/kyc',
          check: (body) => {
            expect(body).toBeTruthy();
          },
        },
        {
          path: '/customer/referrals/me',
          check: (body) => {
            expect(body).toBeTruthy();
          },
        },
        {
          path: '/customer/support/articles',
          check: (body) => {
            expect(body).toBeTruthy();
          },
        },
      ];

      await page.request.get(`${envConfig.appBaseUrl}/customer/status`);

      for (const item of authedEndpoints) {
        const targetUrl = `${envConfig.appBaseUrl}${item.path}`;
        const start = performance.now();
        const response = await page.request.get(targetUrl, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
          },
        });
        const latencyMs = performance.now() - start;

        const record = await apiObserver.recordDirectApiResponse(
          'GET',
          targetUrl,
          response,
          latencyMs
        );

        expect(response.status(), `${item.path} should return 200`).toBe(200);
        expect(record.isJsonValid, `${item.path} should return valid JSON`).toBe(true);
        expect(
          latencyMs,
          `${item.path} direct API latency ${latencyMs.toFixed(1)}ms should be < ${MAX_LATENCY_MS}ms`
        ).toBeLessThan(MAX_LATENCY_MS);

        if (record.jsonBody && typeof record.jsonBody === 'object') {
          item.check(record.jsonBody as Record<string, unknown>);
        }
      }
    });
  });
}

if (!process.env.PW_SINGLE_FLOW) {
  registerApiHealthPublicTests();
  registerApiHealthAuthedTests();
}
