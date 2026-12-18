import { expect, type Locator, type Page } from '@playwright/test';
import type { TestEnvConfig } from '../helpers/env';

export class LoginPage {
  readonly page: Page;
  readonly env: TestEnvConfig;

  readonly virtualAddressLoginLink: Locator;
  readonly businessLoginLink: Locator;
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly submitButton: Locator;
  readonly errorMessage: Locator;
  readonly errorDetailsToggle: Locator;

  constructor(page: Page, env: TestEnvConfig) {
    this.page = page;
    this.env = env;

    this.virtualAddressLoginLink = page.locator('a[href*="app.bainzo.com/sign-in"]:visible').first();
    this.businessLoginLink = page.locator('a[href*="business.bainzo.com/sign-in"]:visible').first();
    this.emailInput = page.locator('#email');
    this.passwordInput = page.locator('#password');
    this.submitButton = page.locator('button[type="submit"]');
    this.errorMessage = page.getByText(/Incorrect email or password/i);
    this.errorDetailsToggle = page.getByRole('button', { name: /View error details/i });
  }

  async gotoLoginPortal(): Promise<void> {
    await this.page.goto(this.env.loginUrl, { waitUntil: 'domcontentloaded' });
    await expect(this.virtualAddressLoginLink).toBeVisible();
  }

  async openVirtualAddressSignIn(): Promise<void> {
    await this.gotoLoginPortal();
    await this.virtualAddressLoginLink.click();
    await this.page.waitForURL(/account\.bainzo\.com\/sign-in/, { timeout: 30_000 });
    await expect(this.emailInput).toBeVisible();
    await expect(this.passwordInput).toBeVisible();
  }

  async submitCredentials(email: string, password: string): Promise<void> {
    await this.emailInput.fill(email);
    await this.passwordInput.fill(password);
    await this.submitButton.click();
  }

  async loginAsValidUser(): Promise<void> {
    await this.openVirtualAddressSignIn();
    await this.submitCredentials(this.env.email, this.env.password);

    const appHost = new URL(this.env.appBaseUrl).hostname;
    await this.page.waitForURL(
      (url) =>
        url.hostname === appHost &&
        !url.pathname.startsWith('/auth/continue') &&
        !url.pathname.startsWith('/sign-in'),
      { timeout: 45_000 }
    );
  }
}
