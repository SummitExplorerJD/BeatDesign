import { expect, test } from '@playwright/test';

test.use({ locale: 'en-US' });

test('Spanish selection persists across projects and Studio', async ({ page }) => {
  await page.goto('/projects');
  await page.getByRole('button', { name: 'Switch language' }).click();
  await page.getByRole('menuitemradio', { name: 'Español' }).click();
  await expect(page).toHaveURL(/\/es\/projects$/);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'es');
  await page.goto('/projects');
  await expect(page).toHaveURL(/\/es\/projects$/);
  await expect(page.getByRole('button', { name: 'Cambiar idioma' })).toBeVisible();
  await page.getByRole('button', { name: 'Nuevo proyecto', exact: true }).first().click();
  await page.getByRole('button', { name: /^Empezar en Studio/ }).click();
  await expect(page).toHaveURL(/\/es\/studio\/[^/?]+$/);
  await expect(page.getByRole('button', { name: /Configuración de la API/ })).toBeVisible();
  await page.goto('/es/privacy-policy');
  await expect(page.getByRole('heading', { name: 'Política de privacidad de BeatDesign' })).toBeVisible();
});

test.describe('Spanish browser preference', () => {
  test.use({ locale: 'es-MX' });

  test('the saved language takes precedence over the browser', async ({ page }) => {
    await page.goto('/projects');
    await expect(page).toHaveURL(/\/es\/projects$/);
    await page.getByRole('button', { name: 'Cambiar idioma' }).click();
    await page.getByRole('menuitemradio', { name: 'English' }).click();
    await expect(page).toHaveURL(new URL('/projects', page.url()).href);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  });
});
