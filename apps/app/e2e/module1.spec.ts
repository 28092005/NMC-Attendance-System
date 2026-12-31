import { expect, test } from '@playwright/test';

test.describe('Module 1 Web E2E', () => {
  test('Login as tenant admin and save timings & rules with toast', async ({ page }) => {
    await page.goto('/login');
    await expect(page.getByText('Campus Smart Attendance')).toBeVisible();
    await page.getByTestId('login-identifier').fill('admin@nmc-campus.local');
    await page.getByTestId('login-password').fill('Admin@2026!');
    await page.getByTestId('login-submit').click();
    await page.waitForURL('**/admin/dashboard', { timeout: 15_000 });

    await page.goto('/admin/settings/timings-rules');
    await expect(page.getByText('School Timings & Working Days')).toBeVisible();
    await page.getByTestId('tab-mwallet').click();
    await expect(page.getByText('m-Wallet, Mess Windows & Payment PIN')).toBeVisible();

    await page.getByTestId('save-settings-btn').click();
    await expect(page.getByTestId('app-toast')).toContainText('Settings Applied Successfully for');
  });
});
