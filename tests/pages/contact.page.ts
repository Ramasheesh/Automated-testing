import { expect, type Locator, type Page } from '@playwright/test';

export class ContactPage {
  readonly page: Page;
  readonly nameInput: Locator;
  readonly emailInput: Locator;
  readonly subjectInput: Locator;
  readonly messageInput: Locator;
  readonly submitButton: Locator;

  constructor(page: Page) {
    this.page = page;
    this.nameInput = page.locator('#contact-name');
    this.emailInput = page.locator('#contact-email');
    this.subjectInput = page.locator('#contact-subject');
    this.messageInput = page.locator('#contact-message');
    this.submitButton = page.locator('button[type="submit"]', { hasText: /Send enquiry/i });
  }

  async goto(): Promise<void> {
    await this.page.goto('/contact/', { waitUntil: 'load' });
    await expect(this.nameInput).toBeVisible();
    // ContactForm uses Astro client:visible; scroll into view and wait for hydration (ssr attribute removed)
    await this.nameInput.scrollIntoViewIfNeeded();
    await this.page.waitForFunction(
      () => {
        const island = document.querySelector('astro-island[component-export="ContactForm"]');
        return !island || !island.hasAttribute('ssr');
      },
      { timeout: 15_000 }
    );
  }
}
