import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';

test.describe('Privattice local storage workspace', () => {
  test.skip(process.platform !== 'linux', 'C05 durable local storage is currently Linux-only');

test('workspace, local snapshot validation, navigation and roadmap filters work', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const nonGetRequests: string[] = [];
  page.on('request', request => { if (request.method() !== 'GET') nonGetRequests.push(request.url()); });
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByLabel('Engine status')).toContainText('Engine ready');
  await expect(page.getByLabel('Engine status')).toContainText('durable local snapshot storage');
  await page.getByLabel('Choose JSON file').setInputFiles({ name: 'example.json', mimeType: 'application/json', buffer: Buffer.from('{"review":"synthetic"}') });
  await expect(page.getByRole('status')).toContainText('example.json');
  await expect(page.getByRole('status')).toContainText('1 top-level fields');
  const snapshot = await readFile(new URL('../fixtures/privattice/C03/snapshot-positive.json', import.meta.url));
  await page.getByLabel('Choose JSON file').setInputFiles({ name: 'snapshot.json', mimeType: 'application/json', buffer: snapshot });
  await page.getByRole('button', { name: 'Validate snapshot with local engine' }).click();
  await expect(page.locator('.validation-result')).toContainText('Snapshot valid');
  await expect(page.locator('.validation-result')).toContainText('3 entities');
  await expect(page.locator('.validation-result')).toContainText('sha256:a33e36f6dad16624a62ada7dec0314c1fa8297923f78b16894ca5ab96b13275d');
  await expect(page.locator('.validation-result')).toContainText('not persisted yet');
  await page.getByRole('button', { name: 'Save validated snapshot locally' }).click();
  await expect(page.locator('.validation-result').last()).toContainText('Snapshot saved locally');
  await expect(page.locator('.validation-result').last()).toContainText('Revision 1');
  await expect(page.locator('.validation-result').last()).toContainText('Persisted locally');
  await page.getByRole('button', { name: 'Clear preview' }).click();
  await expect(page.getByRole('status')).toHaveCount(0);
  await page.getByLabel('Choose JSON file').setInputFiles({ name: 'bad.json', mimeType: 'application/json', buffer: Buffer.from('{') });
  await expect(page.getByRole('alert')).toContainText('valid JSON');
  await page.getByRole('link', { name: 'Roadmap', exact: true }).click();
  await page.getByLabel('Search tasks').fill('C40');
  await expect(page.locator('.tasks > li')).toHaveCount(1);
  await expect(page.locator('.tasks')).toContainText('C40');
  await page.setViewportSize({ width: 375, height: 812 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  expect(nonGetRequests).toHaveLength(2);
  const validationUrl = new URL(nonGetRequests[0]);
  const commitUrl = new URL(nonGetRequests[1]);
  expect(validationUrl.origin).toBe(new URL(page.url()).origin);
  expect(validationUrl.pathname).toBe('/api/engine/v1/contracts/validate');
  expect(commitUrl.origin).toBe(new URL(page.url()).origin);
  expect(commitUrl.pathname).toBe('/api/engine/v1/snapshots');
  expect(errors).toEqual([]);
});
test('C07 preserves uploaded duplicate keys and rejects them before save', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Engine status')).toContainText('Engine ready');
  const source = await readFile(new URL('../fixtures/privattice/C03/snapshot-positive.json', import.meta.url), 'utf8');
  const duplicate = source.replace('"schema_version": 1', '"schema_version": 1, "schema_version": 1');
  await page.getByLabel('Choose JSON file').setInputFiles({ name: 'duplicate.json', mimeType: 'application/json', buffer: Buffer.from(duplicate) });
  await page.getByRole('button', { name: 'Validate snapshot with local engine' }).click();
  await expect(page.locator('.validation-result')).toContainText('DUPLICATE_JSON_KEY');
  await expect(page.getByRole('button', { name: 'Save validated snapshot locally' })).toHaveCount(0);
});
test('configuration failure blocks workspace startup', async ({ page }) => {
  await page.route('**/runtime-config.json', route => route.fulfill({ status: 200, contentType: 'application/json', body: '{"engineEnabled":true}' }));
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Workspace unavailable' })).toBeVisible();
  await expect(page.getByLabel('Choose JSON file')).toHaveCount(0);
});
});
