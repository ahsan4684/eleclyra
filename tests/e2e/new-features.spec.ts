import { expect, test, type Page } from '@playwright/test';

async function boot(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.addInitScript(() => window.localStorage.setItem('eleclyra.hideStartupDemos.v1', '1'));
  await page.goto('/?e2e=1');
  await page.waitForFunction(() =>
    Boolean((window.__ELECLYRA_TEST__?.getCircuitState() as { workerReady?: boolean } | undefined)?.workerReady),
  );
  return errors;
}

const partCount = (page: Page) =>
  page.evaluate(() => (window.__ELECLYRA_TEST__!.getCircuitState() as { components: unknown[] }).components.length);

async function openFromMore(page: Page, name: string) {
  await page.getByTestId('more-menu').click();
  await page.getByRole('group', { name: 'More tools' }).getByRole('button', { name }).click();
}

for (const [id, title] of [
  ['micropython-blink', 'MicroPython Blink'],
  ['wire-lcd-hello', 'I2C LCD with Wire'],
  ['serial-input-led', 'Serial Input LED Switch'],
] as const) {
  test(`demo runs: ${title}`, async ({ page }) => {
    const errors = await boot(page);
    await page.getByRole('button', { name: 'Demos', exact: true }).click();
    await page.getByRole('button', { name: new RegExp(title) }).click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const s = window.__ELECLYRA_TEST__!.getCircuitState() as unknown as {
            activePresetId: string;
            running: boolean;
          };
          return `${s.activePresetId} ${s.running}`;
        }),
      )
      .toBe(`${id} true`);
    expect(await partCount(page)).toBeGreaterThan(2);
    expect(errors).toEqual([]);
  });
}

test('AI paste reply with broken code is refused and the board is kept', async ({ page }) => {
  await boot(page);
  const before = await partCount(page);
  await page.getByRole('button', { name: 'AI', exact: true }).click();
  const panel = page.getByRole('complementary', { name: 'AI assistant' });
  await panel.getByRole('radio', { name: /Copy & paste/ }).check();
  await panel.getByLabel("Paste the AI's answer here").fill(
    JSON.stringify({
      circuit: { parts: [{ id: 'mcu1', type: 'mcu_rv32' }], nets: [] },
      code: [{ target: 'mcu1', language: 'c', source: 'void setup( { this is not C' }],
    }),
  );
  await panel.getByRole('button', { name: '3. Read the answer' }).click();
  await expect(panel.getByText('Fix the problems above')).toBeVisible();
  await expect(panel.getByRole('button', { name: /^Apply/ })).toHaveCount(0);
  expect(await partCount(page)).toBe(before);
});

test('breadboard view opens', async ({ page }) => {
  const errors = await boot(page);
  await openFromMore(page, 'Breadboard view');
  await expect(page.getByTestId('breadboard-canvas')).toBeVisible();
  expect(errors).toEqual([]);
});

test('lesson check passes on its own circuit', async ({ page }) => {
  await boot(page);
  await openFromMore(page, 'Lessons');
  await page.getByRole('button', { name: /Light your first LED/ }).click();
  await page.getByRole('button', { name: 'Open circuit' }).click();
  await page.getByRole('button', { name: 'Check my circuit' }).click();
  await expect(page.getByText('It works. Well done.')).toBeVisible({ timeout: 20_000 });
});
