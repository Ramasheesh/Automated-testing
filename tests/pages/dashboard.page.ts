import { expect, type Locator, type Page } from '@playwright/test';
import type { TestEnvConfig } from '../helpers/env';

export class DashboardPage {
  readonly page: Page;
  readonly env: TestEnvConfig;

  readonly headerSearch: Locator;
  readonly notificationsButton: Locator;
  readonly tourButton: Locator;
  readonly themeSwitch: Locator;
  readonly dashboardHeading: Locator;

  readonly dashboardHomeLink: Locator;
  readonly virtualAddressLink: Locator;
  readonly exploreStoresLink: Locator;
  readonly declareParcelLink: Locator;
  readonly myLockerLink: Locator;
  readonly shipmentsLink: Locator;
  readonly addressesLink: Locator;
  readonly rateCalculatorLink: Locator;
  readonly walletLink: Locator;
  readonly verificationLink: Locator;
  readonly referEarnLink: Locator;
  readonly supportLink: Locator;

  constructor(page: Page, env: TestEnvConfig) {
    this.page = page;
    this.env = env;

    this.headerSearch = page.locator('#header-search');
    this.notificationsButton = page.locator('button[aria-label*="Notifications"]').first();
    this.tourButton = page.locator('button[aria-label="Product tour"]').first();
    this.themeSwitch = page.locator('button[role="switch"], [role="switch"]').first();
    this.dashboardHeading = page
      .getByRole('heading', { name: /Virtual Address|Get started/i })
      .first();

    const sidebar = page.locator('nav[aria-label="Sections"]');
    this.dashboardHomeLink = sidebar.locator('a[href="/"]').first();
    this.virtualAddressLink = sidebar.locator('a[href="/virtual-addresses"]').first();
    this.exploreStoresLink = sidebar.locator('a[href="/sellers"]').first();
    this.declareParcelLink = sidebar.locator('a[href="/declare"]').first();
    this.myLockerLink = sidebar.locator('a[href="/parcels"]').first();
    this.shipmentsLink = sidebar.locator('a[href="/shipments"]').first();
    this.addressesLink = sidebar.locator('a[href="/addresses"]').first();
    this.rateCalculatorLink = sidebar.locator('a[href="/rate-calculator"]').first();
    this.walletLink = sidebar.locator('a[href="/wallet"]').first();
    this.verificationLink = sidebar.locator('a[href="/kyc"]').first();
    this.referEarnLink = sidebar.locator('a[href="/refer"]').first();
    this.supportLink = sidebar.locator('a[href="/support"]').first();
  }

  userMenuButton(email: string): Locator {
    return this.page.locator('button', { hasText: email }).first();
  }

  async waitForAuthenticatedState(): Promise<void> {
    await expect(this.userMenuButton(this.env.email)).toBeVisible({ timeout: 35_000 });
    await expect(this.dashboardHeading).toBeVisible({ timeout: 35_000 });
    await expect(this.virtualAddressLink).toBeVisible();
  }

  async openSection(
    link: Locator,
    expectedUrlPart: RegExp,
    expectedHeading?: RegExp
  ): Promise<void> {
    await expect(link).toBeVisible();
    await link.click();
    await this.page.waitForURL(expectedUrlPart, { timeout: 25_000 });
    if (expectedHeading) {
      await expect(
        this.page.getByRole('heading', { name: expectedHeading }).first()
      ).toBeVisible({ timeout: 25_000 });
    }
  }
}
