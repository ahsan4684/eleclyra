import { expect as baseExpect, test, type Page } from '@playwright/test';
import { COMPONENT_CATALOG } from '../../src/engine/catalog.ts';
import { BUILTIN_DEVICE_DEFS } from '../../src/engine/builtinDevices.ts';

interface Debug3D {
  ready: boolean;
  components: number;
  wires: number;
  kinds: Record<string, string>;
  project: (wx: number, wy: number, h?: number) => { x: number; y: number };
  unproject: (clientX: number, clientY: number) => { x: number; y: number } | null;
}

// Software WebGL (SwiftShader) renders on the CPU: the first 3D test alone takes ~50s on an idle machine (cold
// shader compile) and blocks the main thread for seconds, so a loaded machine needs far more than the defaults.
const expect = baseExpect.configure({ timeout: 30_000 });
const SCENE_TIMEOUT = 120_000;

declare global {
  interface Window {
    __ELECLYRA_3D__?: Debug3D;
  }
}

async function boot(page: Page, preset?: string) {
  const consoleErrors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) consoleErrors.push(m.text());
  });
  page.on('pageerror', (e) => consoleErrors.push(String(e)));
  await page.addInitScript(() => {
    window.localStorage.setItem('eleclyra.hideStartupDemos.v1', '1');
    window.localStorage.removeItem('eleclyra.viewMode');
  });
  await page.goto('/?e2e=1');
  await page.waitForFunction(() => Boolean(window.__ELECLYRA_TEST__));
  await page.waitForFunction(
    () => Boolean((window.__ELECLYRA_TEST__!.getCircuitState() as { workerReady?: boolean }).workerReady),
    undefined,
    { timeout: 15_000 },
  );
  if (preset) {
    await page.selectOption('select[aria-label="Load Preset Circuit"]', preset);
  }
  return consoleErrors;
}

async function enter3D(page: Page) {
  await page.getByTestId('view-3d').click();
  await page.waitForFunction(() => window.__ELECLYRA_3D__?.ready === true, undefined, {
    timeout: SCENE_TIMEOUT,
  });
}

/**
 * Screen pixels that are genuinely free board: over the 3D canvas itself (not under a floating panel or the
 * instruments dock) and well away from every placed part, so palette placements never land on UI or on parts.
 */
async function freeBoardSpots(page: Page, count: number): Promise<Array<{ x: number; y: number }>> {
  const spots = await page.evaluate((n) => {
    const dbg = window.__ELECLYRA_3D__!;
    const st = window.__ELECLYRA_TEST__!.getCircuitState() as { components: Array<{ x: number; y: number }> };
    const canvas = document.querySelector('[data-testid="view3d-root"] canvas')!;
    const r = canvas.getBoundingClientRect();
    const found: Array<{ x: number; y: number; wx: number; wy: number }> = [];
    for (let fy = 0.3; fy <= 0.95 && found.length < n; fy += 0.025) {
      for (let fx = 0.2; fx <= 0.8 && found.length < n; fx += 0.03) {
        const x = r.left + r.width * fx;
        const y = r.top + r.height * fy;
        if (document.elementFromPoint(x, y) !== canvas) continue;
        const w = dbg.unproject(x, y);
        if (!w) continue;
        // parts are ≤~80 world units across, so 110 keeps the click (and the later body click) off neighbours
        const clearOfParts = st.components.every((c) => Math.hypot(c.x - w.x, c.y - w.y) > 110);
        const clearOfOthers = found.every((s) => Math.hypot(s.wx - w.x, s.wy - w.y) > 100);
        if (clearOfParts && clearOfOthers) found.push({ x, y, wx: w.x, wy: w.y });
      }
    }
    return found.map(({ x, y }) => ({ x, y }));
  }, count);
  expect(spots.length, 'enough free board area on screen').toBe(count);
  return spots;
}

const state = (page: Page) =>
  page.evaluate(
    () =>
      window.__ELECLYRA_TEST__!.getCircuitState() as {
        components: Array<{ id: string; type: string; x: number; y: number; props: Record<string, unknown> }>;
        selectedCompIds: string[];
        mcuStates: Record<string, { arch?: string; regMap?: Array<{ name: string; value: number }> }>;
      },
  );

test.describe('3D view & Register Inspector', () => {
  // generous on purpose: only a hung scene should hit this (see SCENE_TIMEOUT)
  test.describe.configure({ timeout: 240_000 });

  test('2D/3D switch: toolbar, keyboard shortcuts, 2D loop pauses, state survives the round-trip', async ({ page }) => {
    const errors = await boot(page, 'avr-led-pwm-demo');
    const before = (await state(page)).components.length;

    await enter3D(page);
    await expect(page.getByTestId('view3d-root')).toBeVisible();
    await expect(page.getByTestId('view-3d')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('canvas[aria-label="Schematic Circuit Viewport"]')).toBeHidden();

    // global shortcuts ignore key presses that originate from a focused <button>, like Space does
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('2');
    await expect(page.getByTestId('view3d-root')).toHaveCount(0);
    await expect(page.locator('canvas[aria-label="Schematic Circuit Viewport"]')).toBeVisible();
    await page.keyboard.press('3');
    await expect(page.getByTestId('view3d-root')).toBeVisible();

    await page.getByTestId('view-2d').click();
    expect((await state(page)).components.length).toBe(before);
    expect(errors).toEqual([]);
  });

  test('every one of the 88 archetypes + 51 named catalog parts renders a 3D model without errors', async ({ page }) => {
    const errors = await boot(page);
    const comps: Array<Record<string, unknown>> = [];
    let n = 0;
    const place = (type: string, props: Record<string, unknown> = {}) => {
      const col = n % 12;
      const row = Math.floor(n / 12);
      comps.push({
        id: `p${n}`,
        type,
        label: `P${n}`,
        x: 120 + col * 240,
        y: 140 + row * 300,
        rotation: [0, 90, 180, 270][n % 4],
        props,
      });
      n++;
    };
    for (const def of Object.values(COMPONENT_CATALOG)) {
      if (def.type === 'custom_ic') continue; // needs a bundled definition; covered by customIc suite
      place(def.type);
    }
    for (const [id, def] of Object.entries(BUILTIN_DEVICE_DEFS)) {
      place(def.type, { deviceId: id });
    }

    await page.setInputFiles('input[aria-label="Upload .circuit.json file"]', {
      name: 'everything.circuit.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify({ components: comps, wires: [], name: 'Everything' })),
    });
    await expect.poll(async () => (await state(page)).components.length).toBe(n);

    await enter3D(page);
    await page.waitForFunction((count) => window.__ELECLYRA_3D__?.components === count, n, { timeout: SCENE_TIMEOUT });
    const kinds = await page.evaluate(() => window.__ELECLYRA_3D__!.kinds);
    expect(Object.keys(kinds)).toHaveLength(n);
    // Named parts resolve to purpose-built models (not just the generic archetype)
    const kindOf = Object.values(kinds);
    expect(kindOf).toContain('sensor_module');
    expect(kindOf).toContain('board_avr');
    expect(kindOf).toContain('board_mcu');
    expect(kindOf).toContain('seven_seg');
    expect(kindOf).toContain('lcd');

    // let a few frames render the whole scene, then assert nothing blew up
    await page.waitForTimeout(2500);
    expect(errors).toEqual([]);
  });

  test('select, drag-to-move, undo and live LED state in 3D', async ({ page }) => {
    const errors = await boot(page, 'bjt-astable-multivibrator');
    await enter3D(page);

    const s0 = await state(page);
    const r = s0.components.find((c) => c.id === 'rc1')!;
    const p0 = await page.evaluate(([x, y]) => window.__ELECLYRA_3D__!.project(x!, y!, 0.42), [r.x, r.y]);

    await page.mouse.move(p0.x, p0.y);
    await page.mouse.down();
    expect((await state(page)).selectedCompIds).toEqual(['rc1']);
    await page.mouse.move(p0.x + 60, p0.y + 5, { steps: 8 });
    await page.mouse.move(p0.x + 120, p0.y + 10, { steps: 8 });
    await page.mouse.up();

    const moved = (await state(page)).components.find((c) => c.id === 'rc1')!;
    expect(moved.x !== r.x || moved.y !== r.y).toBe(true);

    await page.keyboard.press('Control+z');
    const undone = (await state(page)).components.find((c) => c.id === 'rc1')!;
    expect(undone.x).toBe(r.x);
    expect(undone.y).toBe(r.y);
    expect(errors).toEqual([]);
  });

  test('place a part on the 3D board, then click-toggle a switch and an input bit', async ({ page }) => {
    const errors = await boot(page, 'bjt-astable-multivibrator');
    await enter3D(page);
    const n0 = (await state(page)).components.length;

    // Place a toggle switch from the palette by clicking the board
    const search = page.locator('aside input[aria-label="Search components"]');
    await search.fill('Toggle Switch');
    await page.locator('aside button', { hasText: 'Toggle Switch' }).first().click();
    await search.fill('');
    const [at] = await freeBoardSpots(page, 1);
    await page.mouse.move(at!.x, at!.y);
    await page.mouse.click(at!.x, at!.y);
    await page.keyboard.press('Escape');
    await expect.poll(async () => (await state(page)).components.length).toBe(n0 + 1);

    const sw = (await state(page)).components.find((c) => c.type === 'switch_spst')!;
    const before = Boolean(sw.props.closed);
    // With the sim worker running the scene renders slowly: wait until the 3D scene has really committed the
    // new part before clicking it (the debug hook only lists parts the scene has rendered).
    await page.waitForFunction((id) => window.__ELECLYRA_3D__?.kinds[id] !== undefined, sw.id, { timeout: 45_000 });
    // click the switch body in 3D → toggles `closed`
    const sp = await page.evaluate(([x, y]) => window.__ELECLYRA_3D__!.project(x!, y!, 0.3), [sw.x, sw.y]);
    await page.mouse.click(sp.x, sp.y);
    await expect
      .poll(async () => Boolean((await state(page)).components.find((c) => c.id === sw.id)!.props.closed))
      .toBe(!before);
    expect(errors).toEqual([]);
  });

  test('new second-wave parts are placeable from the palette and get matching 3D models', async ({ page }) => {
    const errors = await boot(page, 'bjt-astable-multivibrator');
    await enter3D(page);
    const search = page.locator('aside input[aria-label="Search components"]');

    const placeFromPalette = async (query: string, nth: number, at: { x: number; y: number }) => {
      await search.fill(query);
      await page.locator('aside button', { hasText: query }).first().click();
      await search.fill('');
      await page.mouse.move(at.x, at.y);
      await page.mouse.click(at.x, at.y);
      await page.keyboard.press('Escape');
      await expect.poll(async () => (await state(page)).components.length).toBe(nth);
    };

    const n0 = (await state(page)).components.length;
    // three well-separated pixels of real, unobstructed board (no panel, dock or existing part underneath)
    const [s1, s2, s3] = await freeBoardSpots(page, 3);
    await placeFromPalette('TMP36GZ', n0 + 1, s1!);
    await placeFromPalette('SPK-8R-3W', n0 + 2, s2!);
    await placeFromPalette('CR2032', n0 + 3, s3!);

    const comps = (await state(page)).components;
    const tmp = comps.find((c) => c.props.deviceId === 'tmp36')!;
    const spk = comps.find((c) => c.props.partStyle === 'speaker')!;
    const cr = comps.find((c) => c.props.chemistry === 'li_primary')!;
    expect(tmp.type).toBe('comparator');
    expect(spk.type).toBe('solenoid');
    expect(cr.type).toBe('battery');
    expect(cr.props.nominalV).toBe(3);

    await page.waitForFunction(
      (ids) => ids.every((id) => window.__ELECLYRA_3D__?.kinds[id] !== undefined),
      [tmp.id, spk.id, cr.id],
      { timeout: 45_000 },
    );
    const kinds = await page.evaluate(() => window.__ELECLYRA_3D__!.kinds);
    expect(kinds[tmp.id]).toBe('to92');
    expect(kinds[spk.id]).toBe('speaker');
    expect(kinds[cr.id]).toBe('battery');
    expect(errors).toEqual([]);
  });

  test('Register Inspector shows live ATmega328P SFRs, decodes bits, searches and switches radix', async ({ page }) => {
    const errors = await boot(page, 'avr-led-pwm-demo');
    await expect.poll(async () => (await state(page)).mcuStates.mcu1?.arch).toBe('avr_atmega328p');

    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.keyboard.press('g');
    const panel = page.getByTestId('register-inspector');
    await expect(panel).toBeVisible();
    await expect(panel).toContainText('avr_atmega328p');
    await expect(panel).toContainText(/\d+ registers/);

    // The demo firmware does `DDRB |= PB5 | PB1` → 0x22
    const ddrb = page.getByTestId('reg-DDRB');
    await expect(ddrb).toContainText('0x0024');
    await expect(ddrb).toContainText('0x22');
    await ddrb.locator('button').click();
    const bits = page.getByTestId('bits-DDRB');
    await expect(bits.locator('> div')).toHaveCount(8);
    await expect(bits.locator('> div').filter({ hasText: 'DDB5' })).toContainText('1');
    await expect(bits.locator('> div').filter({ hasText: 'DDB4' })).toContainText('0');

    await panel.getByRole('button', { name: 'bin' }).click();
    await expect(page.getByTestId('reg-DDRB')).toContainText('00100010');
    await panel.getByRole('button', { name: 'dec' }).click();
    await expect(page.getByTestId('reg-DDRB')).toContainText('34');

    await panel.getByLabel('Search registers').fill('UCSR0');
    await expect(page.getByTestId('reg-UCSR0A')).toBeVisible();
    await expect(page.getByTestId('reg-UCSR0B')).toBeVisible();
    await expect(page.getByTestId('reg-DDRB')).toHaveCount(0);

    await page.keyboard.press('Escape');
    await panel.getByRole('button', { name: 'Close register inspector' }).click();
    await expect(panel).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test('Switching presets swaps the CPU core (AVR demo no longer runs on a stale RV32 core)', async ({ page }) => {
    const errors = await boot(page); // starts on the RV32 preset
    await expect.poll(async () => (await state(page)).mcuStates.mcu1?.arch).toBe('rv32im');
    await page.selectOption('select[aria-label="Load Preset Circuit"]', 'avr-led-pwm-demo');
    await expect.poll(async () => (await state(page)).mcuStates.mcu1?.arch).toBe('avr_atmega328p');
    await page.selectOption('select[aria-label="Load Preset Circuit"]', 'mcu-fpga-spi-demo');
    await expect.poll(async () => (await state(page)).mcuStates.mcu1?.arch ?? 'rv32im').toBe('rv32im');
    expect(errors).toEqual([]);
  });
});
