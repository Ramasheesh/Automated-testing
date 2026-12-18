import { expect, test } from './fixtures/test-fixtures';

export function registerValidationPublicTests(): void {
  test.describe('Validation & Error Handling (Public & Sign-In Forms)', () => {
    test('sign-in form enforces required fields and rejects malformed emails client-side', async ({
      session,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Validation & Error Handling' });

      const { page, loginPage, apiObserver } = session;
      if (!page.url().includes('account.bainzo.com/sign-in')) {
        await loginPage.openVirtualAddressSignIn();
      }

      let loginPostCount = 0;
      const onRequest = (req: { url: () => string; method: () => string }) => {
        if (req.url().includes('/customer/auth/login') && req.method() === 'POST') {
          loginPostCount += 1;
        }
      };
      page.on('request', onRequest);

      try {
        await loginPage.emailInput.fill('');
        await loginPage.passwordInput.fill('');
        await loginPage.submitButton.click();

        const emptyValidity = await loginPage.emailInput.evaluate((el: HTMLInputElement) => ({
          emailValid: el.checkValidity(),
          valueMissing: el.validity.valueMissing,
          message: el.validationMessage,
        }));
        expect(emptyValidity.emailValid).toBe(false);
        expect(emptyValidity.valueMissing).toBe(true);
        expect(emptyValidity.message.length).toBeGreaterThan(0);

        for (const badEmail of ['plainaddress', 'missing-at.domain.com', 'user@']) {
          await loginPage.emailInput.fill(badEmail);
          await loginPage.passwordInput.fill('ValidPass123!');
          await loginPage.submitButton.click();

          const emailValidity = await loginPage.emailInput.evaluate((el: HTMLInputElement) => ({
            valid: el.checkValidity(),
            typeMismatch: el.validity.typeMismatch,
          }));
          expect(emailValidity.valid, `Email "${badEmail}" should fail validation`).toBe(false);
          expect(emailValidity.typeMismatch).toBe(true);
        }

        expect(loginPostCount, 'Client-side validation should block malformed login POSTs').toBe(0);
      } finally {
        page.off('request', onRequest);
      }

      await apiObserver.flush();
      expect(apiObserver.getServerErrors()).toEqual([]);
    });

    test('sign-in handles XSS, SQLi, and boundary-length inputs without 500 or script execution', async ({
      session,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Validation & Error Handling' });

      const { page, loginPage, apiObserver } = session;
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
        if (!page.url().includes('account.bainzo.com/sign-in')) {
          await loginPage.openVirtualAddressSignIn();
        }

        const payloads = [
          {
            label: 'XSS + SQLi payload',
            email: 'qa.injection@example.com',
            password: `<script>alert('xss')</script>' OR 1=1 --`,
          },
          {
            label: 'Boundary length payload (280 chars)',
            email: `${'a'.repeat(240)}@example.com`,
            password: `${'P@ss1'.repeat(60)}`,
          },
        ];

        for (const payload of payloads) {
          const responsePromise = page.waitForResponse(
            (res) =>
              res.url().includes('/customer/auth/login') && res.request().method() === 'POST',
            { timeout: 15_000 }
          );
          await loginPage.submitCredentials(payload.email, payload.password);
          const res = await responsePromise;
          expect(res.status(), `${payload.label} should not cause 5xx`).toBeLessThan(500);
          expect([400, 401, 422, 429]).toContain(res.status());
        }

        expect(dialogs, 'No alert dialogs should execute from XSS payloads').toEqual([]);
        expect(pageErrors, 'No uncaught page errors during injection/boundary tests').toEqual([]);

        const injectedScripts = await page.locator('script').evaluateAll((nodes) =>
          nodes.filter((n) => (n.textContent || '').includes("alert('xss')")).length
        );
        expect(injectedScripts).toBe(0);
      } finally {
        page.off('dialog', onDialog);
        page.off('pageerror', onPageError);
      }

      await apiObserver.flush();
      expect(apiObserver.getServerErrors()).toEqual([]);
    });

    test('public Contact form validates required fields, malformed email, and XSS/SQLi strings safely', async ({
      session,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Validation & Error Handling' });

      const { page, contactPage, apiObserver } = session;
      const dialogs: string[] = [];
      const pageErrors: string[] = [];
      const onDialog = async (dialog: { message: () => string; dismiss: () => Promise<void> }) => {
        dialogs.push(dialog.message());
        await dialog.dismiss();
      };
      const onPageError = (err: Error) => pageErrors.push(err.message));
      page.on('dialog', onDialog);
      page.on('pageerror', onPageError);

      try {
        await contactPage.goto();

        await expect(contactPage.submitButton).toBeDisabled();
        const requiredMissing = await page.evaluate(() => {
          const ids = ['contact-name', 'contact-email', 'contact-subject', 'contact-message'];
          return ids.every((id) => {
            const el = document.getElementById(id) as HTMLInputElement | HTMLTextAreaElement | null;
            return !!el && !el.checkValidity() && el.validity.valueMissing;
          });
        });
        expect(requiredMissing).toBe(true);

        const xssSqliString = `<script>test</script> ' OR 1=1 --`;
        const longBoundaryMessage = `${xssSqliString} ${'boundary-check '.repeat(60)}`;

        await contactPage.nameInput.fill(xssSqliString);
        await contactPage.emailInput.fill('not-a-valid-email');
        await contactPage.subjectInput.fill(`QA Boundary ${xssSqliString}`);
        await contactPage.messageInput.fill(longBoundaryMessage);

        if (await contactPage.submitButton.isEnabled()) {
          await contactPage.submitButton.click();
        } else {
          await expect(contactPage.submitButton).toBeDisabled();
        }

        const emailInvalid = await contactPage.emailInput.evaluate((el: HTMLInputElement) => ({
          valid: el.checkValidity(),
          typeMismatch: el.validity.typeMismatch,
        }));
        expect(emailInvalid.valid).toBe(false);
        expect(emailInvalid.typeMismatch).toBe(true);

        expect(await contactPage.nameInput.inputValue()).toBe(xssSqliString);
        expect(dialogs).toEqual([]);
        expect(pageErrors).toEqual([]);
      } finally {
        page.off('dialog', onDialog);
        page.off('pageerror', onPageError);
      }

      await apiObserver.flush();
      expect(apiObserver.getServerErrors()).toEqual([]);
    });
  });
}

export function registerValidationAuthedTests(): void {
  test.describe('Validation & Error Handling (Authenticated & 404 Checks)', () => {
    test('authenticated Rate Calculator and search handle empty and injection inputs gracefully', async ({
      session,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Validation & Error Handling' });

      await session.ensureLoggedIn();
      const { page, dashboardPage, apiObserver } = session;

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
        await dashboardPage.openSection(
          dashboardPage.rateCalculatorLink,
          /\/rate-calculator/,
          /Rate calculator/i
        );

        const getPricesBtn = page.getByRole('button', { name: /Get prices/i });
        await expect(getPricesBtn).toBeVisible();
        await getPricesBtn.click();

        const invalidRequiredCount = await page.evaluate(() => {
          const inputs = Array.from(document.querySelectorAll('input[required]')) as HTMLInputElement[];
          return inputs.filter((el) => !el.checkValidity()).length;
        });
        expect(invalidRequiredCount).toBeGreaterThan(0);

        const injectionStr = `<script>test</script> ' OR 1=1 --`;
        const postcodeInput = page.locator('input[name="postcode"]');
        if (await postcodeInput.isVisible()) {
          await postcodeInput.fill(injectionStr);
          expect(await postcodeInput.inputValue()).toBe(injectionStr);
        }

        await dashboardPage.headerSearch.fill(injectionStr);
        await expect(dashboardPage.headerSearch).toHaveValue(injectionStr);

        // Navigate back to dashboard in the same tab
        await page.goBack();
        await dashboardPage.waitForAuthenticatedState();

        expect(dialogs).toEqual([]);
        expect(pageErrors).toEqual([]);
      } finally {
        page.off('dialog', onDialog);
        page.off('pageerror', onPageError);
      }

      await apiObserver.flush();
      expect(apiObserver.getServerErrors()).toEqual([]);
    });

    test('non-existent routes render clean 404 or graceful fallback without 500 crashes', async ({
      session,
      envConfig,
    }, testInfo) => {
      testInfo.annotations.push({ type: 'category', description: 'Validation & Error Handling' });

      await session.ensureLoggedIn();
      const { page, dashboardPage, apiObserver } = session;

      const pageErrors: string[] = [];
      const onPageError = (err: Error) => pageErrors.push(err.message);
      page.on('pageerror', onPageError);

      try {
        const routeChecks: Array<{ label: string; url: string }> = [
          { label: 'Public site', url: `${envConfig.baseUrl}/qa-nonexistent-route-404` },
          { label: 'Account portal', url: `${envConfig.accountBaseUrl}/qa-nonexistent-route-404` },
          { label: 'Authenticated app', url: `${envConfig.appBaseUrl}/qa-nonexistent-route-404` },
        ];

        const observations: string[] = [];
        for (const target of routeChecks) {
          const response = await page.goto(target.url, { waitUntil: 'domcontentloaded' });
          expect(response, `${target.label} should return an HTTP response`).not.toBeNull();
          const status = response!.status();
          expect(status, `${target.label} unknown route must not 5xx`).toBeLessThan(500);

          await page
            .locator('h1, h2, form, main')
            .first()
            .waitFor({ state: 'visible', timeout: 15_000 });
          const text = (await page.locator('body').innerText()).trim();
          expect(
            text.length,
            `${target.label} unknown route should not render blank body`
          ).toBeGreaterThan(50);
          expect(text).not.toMatch(/Internal Server Error|Application error: a client-side exception/i);

          const suffix =
            target.label === 'Authenticated app' ? ` -> ${new URL(page.url()).pathname}` : '';
          const mode = status === 404 ? '404 page' : `HTTP ${status} graceful fallback${suffix}`;
          observations.push(`${target.label}: ${mode}`);
        }

        // Confirm authenticated session stayed intact on app.bainzo.com without re-login
        await dashboardPage.waitForAuthenticatedState();

        testInfo.annotations.push({
          type: 'notes',
          description: observations.join(' | '),
        });

        expect(pageErrors).toEqual([]);
      } finally {
        page.off('pageerror', onPageError);
      }

      await apiObserver.flush();
      expect(apiObserver.getServerErrors()).toEqual([]);
    });
  });
}

if (!process.env.PW_SINGLE_FLOW) {
  registerValidationPublicTests();
  registerValidationAuthedTests();
}
