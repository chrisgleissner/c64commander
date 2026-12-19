import { expect, type Locator, type Page } from "@playwright/test";

export const getOpenToast = (page: Page, text: string): Locator =>
  page.locator('[data-testid="app-toast"][data-state="open"]').filter({ hasText: text }).first();

export const expectOpenToast = async (page: Page, text: string) => {
  await expect(getOpenToast(page, text)).toBeVisible();
};

/** Closes the toasts that have a Close button, then waits for the notices that close themselves to go. */
export const clearToasts = async (page: Page) => {
  await expect
    .poll(
      async () => {
        const closes = page.getByTestId("app-toast-close");
        if ((await closes.count()) > 0)
          await closes.first().evaluate((button) => (button as HTMLButtonElement).click());
        return page.getByTestId("app-toast").count();
      },
      { message: "every toast has been closed or has closed itself", timeout: 20_000 },
    )
    .toBe(0);
};
