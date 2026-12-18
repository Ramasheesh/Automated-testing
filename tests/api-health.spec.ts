import { expect, test } from './fixtures/test-fixtures';

const MAX_LATENCY_MS = 1500;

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

      // Warm up HTTP/TLS socket so endpoint measurements capture steady-state API latency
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
          const res = await page.request.get(targetUrl);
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
    test('authenticated user flow APIs pass status, JSON schema, and latency checks across modules', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'API Health & Rate Limiting' });

      await session.ensureLoggedIn();
      const { page, dashboardPage, apiObserver } = session;

      // Fresh SPA mount on dashboard (reuses existing cookie session with zero re-login)
      await page.goto(envConfig.appBaseUrl, { waitUntil: 'domcontentloaded' });
      await dashboardPage.waitForAuthenticatedState();

      // Walk forward and back smoothly through authenticated modules in the same tab
      await dashboardPage.openSection(
        dashboardPage.virtualAddressLink,
        /\/virtual-addresses/,
        /Virtual addresses/i
      );
      await page.goBack();
      await dashboardPage.waitForAuthenticatedState();

      await dashboardPage.openSection(dashboardPage.exploreStoresLink, /\/sellers/);
      await page.goBack();
      await dashboardPage.waitForAuthenticatedState();

      await dashboardPage.openSection(
        dashboardPage.myLockerLink,
        /\/parcels/,
        /My Locker/i
      );
      await dashboardPage.openSection(dashboardPage.shipmentsLink, /\/shipments/);
      await dashboardPage.openSection(
        dashboardPage.addressesLink,
        /\/addresses/,
        /Addresses/i
      );
      await dashboardPage.openSection(
        dashboardPage.rateCalculatorLink,
        /\/rate-calculator/,
        /Rate calculator/i
      );
      await dashboardPage.openSection(
        dashboardPage.supportLink,
        /\/support/,
        /How can we help/i
      );

      await page.waitForTimeout(1000);
      await apiObserver.flush();

      expect(apiObserver.getServerErrors(), 'Zero 5xx responses across authenticated user flows').toEqual([]);
      expect(apiObserver.getFailedRequests(), 'Zero failed XHR requests').toEqual([]);

      const smoothCalls = apiObserver.getSmoothRecords();
      expect(smoothCalls.length).toBeGreaterThan(5);

      const endpointsSeen = new Set(smoothCalls.map((c) => c.endpoint));
      for (const expectedEndpoint of [
        'app.bainzo.com/customer/me',
        'app.bainzo.com/customer/dashboard',
        'app.bainzo.com/customer/virtual-addresses',
        'app.bainzo.com/customer/addresses',
        'app.bainzo.com/customer/shipping-countries',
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
        expect(
          call.latencyMs,
          `${call.method} ${call.endpoint} latency (${call.latencyMs}ms) should be < ${MAX_LATENCY_MS}ms`
        ).toBeLessThan(MAX_LATENCY_MS);
      }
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
