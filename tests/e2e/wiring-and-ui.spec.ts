import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

async function prepareCleanWorkbench(page: Page, openDock = false) {
  await page.addInitScript(() => {
    window.localStorage.setItem('eleclyra.hideStartupDemos.v1', '1');
  });
  await page.goto('/?e2e=1');
  await page.waitForFunction(() => Boolean(window.__ELECLYRA_TEST__));
  await page.waitForFunction(
    () => Boolean((window.__ELECLYRA_TEST__!.getCircuitState() as { workerReady?: boolean }).workerReady),
    undefined,
    { timeout: 15_000 },
  );
  await page.waitForSelector('canvas[aria-label="Schematic Circuit Viewport"]');

  // Pause simulation if currently running
  const runPauseBtn = page.locator('button[title*="Simulation (Space)"]');
  const btnText = (await runPauseBtn.innerText()).trim();
  if (btnText === 'Pause') {
    await runPauseBtn.click();
  }

  // Collapse Code Studio IDE & Bottom Dock if open so full central canvas aperture is unobstructed
  if (!openDock) {
    const scopeBtn = page.locator('button[title="Toggle Multi-Channel Oscilloscope Dock"]');
    if (await scopeBtn.evaluate((el) => el.className.includes('border-cyan-400/50'))) {
      await scopeBtn.click();
    }
    const ideBtn = page.locator('header button:has-text("Code")');
    if (await ideBtn.evaluate((el) => el.className.includes('border-purple-400/50'))) {
      await ideBtn.click();
    }
  }

  // Clear preset circuit via Select All + Delete
  const canvas = page.locator('canvas[aria-label="Schematic Circuit Viewport"]');
  await canvas.click({ position: { x: 420, y: 260 } });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');

  await expect
    .poll(async () =>
      page.evaluate(
        () => (window.__ELECLYRA_TEST__!.getCircuitState() as { components: Array<unknown> }).components.length,
      ),
    )
    .toBe(0);
}

async function placePartViaSidebarAndMouse(
  page: Page,
  partName: string,
  screenX: number,
  screenY: number,
): Promise<string> {
  const searchInput = page.locator('aside input[aria-label="Search components"]');
  await searchInput.fill(partName);
  const sidebarBtn = page.locator('aside button', { hasText: partName }).first();
  await sidebarBtn.click();
  await searchInput.fill('');
  await page.mouse.move(screenX, screenY);
  await page.mouse.click(screenX, screenY);
  await page.keyboard.press('Escape');

  const compId = await page.evaluate(() => {
    const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
      components: Array<{ id: string }>;
    };
    return st.components[st.components.length - 1]!.id;
  });
  return compId;
}

async function wireCircuitWithRealMouse(page: Page) {
  const vId = await placePartViaSidebarAndMouse(page, 'DC Voltage Source', 420, 300);
  const rId = await placePartViaSidebarAndMouse(page, 'Resistor', 620, 260);
  const gId = await placePartViaSidebarAndMouse(page, 'Ground Reference', 540, 420);

  // Ensure Wire Tool is active cleanly
  await page.locator('button[title="Draw Wire (W)"]').click();

  const clickPin = async (compId: string, pinName: string) => {
    const pt = await page.evaluate(
      ({ id, pin }) => window.__ELECLYRA_TEST__!.getPinScreenPosition(id, pin),
      { id: compId, pin: pinName },
    );
    expect(pt).not.toBeNull();
    await page.mouse.move(pt!.x, pt!.y);
    await page.mouse.click(pt!.x, pt!.y);
  };

  // Wire 1: V1(+) -> R1(1)
  await clickPin(vId, 'pos');
  await clickPin(rId, 'a');
  // Wire 2: R1(2) -> GND
  await clickPin(rId, 'b');
  await clickPin(gId, 'gnd');
  // Wire 3: V1(-) -> GND
  await clickPin(vId, 'neg');
  await clickPin(gId, 'gnd');

  await page.keyboard.press('Escape');
  return { vId, rId, gId };
}

test.describe('Eleclyra Real Mouse Wiring & Exhaustive UI Suite', () => {
  test('a) Real Mouse Wiring Test: wires DC Source + Resistor + GND into valid nets and simulates non-zero current', async ({
    page,
  }) => {
    await prepareCleanWorkbench(page);
    const { vId, rId, gId } = await wireCircuitWithRealMouse(page);

    // Assert wires snapped & merged into 2 distinct electrical nets (GND=0 and VCC>0)
    const preSimState = await page.evaluate(() => window.__ELECLYRA_TEST__!.getCircuitState() as {
      wires: Array<{ id: string; nodeId: number }>;
      nets: Array<{ nodeId: number; isGround: boolean; pinKeys: string[]; wireIds: string[] }>;
    });

    expect(preSimState.wires.length).toBe(3);
    const vccNet = preSimState.nets.find(
      (n) => n.pinKeys.includes(`${vId}:pos`) && n.pinKeys.includes(`${rId}:a`),
    );
    const gndNet = preSimState.nets.find((n) => n.isGround);

    expect(vccNet).toBeDefined();
    expect(vccNet!.nodeId).toBeGreaterThan(0);
    expect(gndNet).toBeDefined();
    expect(gndNet!.pinKeys).toContain(`${rId}:b`);
    expect(gndNet!.pinKeys).toContain(`${vId}:neg`);
    expect(gndNet!.pinKeys).toContain(`${gId}:gnd`);

    // Click Play button and assert non-zero MNA current flows through Resistor
    await page.locator('button[title*="Simulation (Space)"]').click();

    await expect
      .poll(async () => {
        return page.evaluate((id) => {
          const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
            stepCount: number;
            converged: boolean;
            branchCurrents: { byComponent: Record<string, number[]> };
          };
          const iR = Math.abs(st.branchCurrents.byComponent[id]?.[0] ?? 0);
          return st.stepCount > 0 && st.converged ? iR : 0;
        }, rId);
      })
      .toBeGreaterThan(0.015); // 5V / 220ohm ≈ 0.0227 A
  });

  test('b) Wire Break Test: selects and deletes one live wire via mouse/keyboard and asserts current drops to 0A', async ({
    page,
  }) => {
    await prepareCleanWorkbench(page);
    const { vId, rId } = await wireCircuitWithRealMouse(page);

    // Run simulation and verify active current first
    await page.locator('button[title*="Simulation (Space)"]').click();
    await expect
      .poll(async () =>
        page.evaluate((id) => {
          const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
            branchCurrents: { byComponent: Record<string, number[]> };
          };
          return Math.abs(st.branchCurrents.byComponent[id]?.[0] ?? 0);
        }, rId),
      )
      .toBeGreaterThan(0.015);

    // Locate wire connecting V1:pos -> R1:a midpoint in screen coordinates and click it in Select mode
    const wireScreenMid = await page.evaluate(
      ({ srcId, dstId }) => {
        const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
          wires: Array<{ id: string; points: Array<{ x: number; y: number }> }>;
        };
        const pStart = window.__ELECLYRA_TEST__!.getPinScreenPosition(srcId, 'pos');
        const pEnd = window.__ELECLYRA_TEST__!.getPinScreenPosition(dstId, 'a');
        // Wire 0 starts at V1:pos and ends at R1:a — click midpoint of its first segment
        const w0 = st.wires[0]!;
        const a = w0.points[0]!;
        const b = w0.points[1]!;
        const midWorld = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        return {
          wireId: w0.id,
          mid: window.__ELECLYRA_TEST__!.worldToScreen(midWorld.x, midWorld.y),
          fallbackX: pStart && pEnd ? (pStart.x + pEnd.x) / 2 : 0,
        };
      },
      { srcId: vId, dstId: rId },
    );

    expect(wireScreenMid.mid).not.toBeNull();
    await page.locator('button[title="Select / Drag / Box-Select (V)"]').click();
    await page.mouse.move(wireScreenMid.mid!.x, wireScreenMid.mid!.y);
    await page.mouse.click(wireScreenMid.mid!.x, wireScreenMid.mid!.y);

    await expect
      .poll(async () =>
        page.evaluate(
          () => (window.__ELECLYRA_TEST__!.getCircuitState() as { selectedWireIds: string[] }).selectedWireIds.length,
        ),
      )
      .toBe(1);

    await page.keyboard.press('Delete');

    await expect
      .poll(async () =>
        page.evaluate((id) => {
          const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
            wires: Array<unknown>;
            branchCurrents: { byComponent: Record<string, number[]> };
          };
          return {
            wireCount: st.wires.length,
            iR: Math.abs(st.branchCurrents.byComponent[id]?.[0] ?? 0),
          };
        }, rId),
      )
      .toEqual({ wireCount: 2, iR: expect.any(Number) });

    await expect
      .poll(async () =>
        page.evaluate((id) => {
          const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
            branchCurrents: { byComponent: Record<string, number[]> };
          };
          return Math.abs(st.branchCurrents.byComponent[id]?.[0] ?? 0);
        }, rId),
      )
      .toBeLessThan(1e-6);
  });

  async function runPaletteUiSweepSlice(page: Page, batchIdx: number, batchCount: number) {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });

    await prepareCleanWorkbench(page);

    const allPaletteParts = await page.evaluate(() =>
      window.__ELECLYRA_TEST__!.getComponentRegistry().filter((c) => c.inPalette),
    );
    expect(allPaletteParts.length).toBeGreaterThanOrEqual(80);
    const sliceSize = Math.ceil(allPaletteParts.length / batchCount);
    const paletteParts = allPaletteParts.slice(batchIdx * sliceSize, (batchIdx + 1) * sliceSize);
    const searchInput = page.locator('aside input[aria-label="Search components"]');

    for (const part of paletteParts) {
      await searchInput.fill(part.name);
      await page.locator(`[data-testid="palette-part-arch_${part.type}"]`).click();

      // Place at safe open center aperture
      await page.mouse.click(480, 340);
      await page.keyboard.press('Escape');

      if (part.category === 'programmable') {
        await page.keyboard.press('i');
      }

      // Rotate via R key
      await page.keyboard.press('r');
      const snapAfterRotate = await page.evaluate(() => {
        const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
          components: Array<{ id: string; type: string; x: number; y: number; rotation: number }>;
        };
        const c = st.components[0]!;
        return {
          type: c.type,
          rotation: c.rotation,
          origX: c.x,
          grabPt: window.__ELECLYRA_TEST__!.worldToScreen(c.x, c.y - 15),
        };
      });
      expect(snapAfterRotate.type).toBe(part.type);
      expect(snapAfterRotate.rotation).toBe(90);
      expect(snapAfterRotate.grabPt).not.toBeNull();

      // Drag to move via real mouse
      await page.mouse.move(snapAfterRotate.grabPt!.x, snapAfterRotate.grabPt!.y);
      await page.mouse.down();
      await page.mouse.move(snapAfterRotate.grabPt!.x + 60, snapAfterRotate.grabPt!.y + 40);
      await page.mouse.up();

      const movedX = await page.evaluate(() => {
        const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
          components: Array<{ x: number }>;
        };
        return st.components[0]!.x;
      });
      expect(movedX).not.toBe(snapAfterRotate.origX);

      // Undo -> Redo -> Delete
      await page.keyboard.press('Control+z');
      const undoX = await page.evaluate(() => {
        const st = window.__ELECLYRA_TEST__!.getCircuitState() as { components: Array<{ x: number }> };
        return st.components[0]?.x;
      });
      expect(undoX).toBe(snapAfterRotate.origX);

      await page.keyboard.press('Control+y');
      const redoX = await page.evaluate(() => {
        const st = window.__ELECLYRA_TEST__!.getCircuitState() as { components: Array<{ x: number }> };
        return st.components[0]?.x;
      });
      expect(redoX).toBe(movedX);

      await page.keyboard.press('Delete');
      const countAfterDel = await page.evaluate(
        () => (window.__ELECLYRA_TEST__!.getCircuitState() as { components: Array<unknown> }).components.length,
      );
      expect(countAfterDel).toBe(0);
    }

    await searchInput.fill('');
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  }

  test('c1) Component UI Placement Sweep (Batch 1/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors', async ({
    page,
  }) => {
    await runPaletteUiSweepSlice(page, 0, 6);
  });

  test('c2) Component UI Placement Sweep (Batch 2/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors', async ({
    page,
  }) => {
    await runPaletteUiSweepSlice(page, 1, 6);
  });

  test('c3) Component UI Placement Sweep (Batch 3/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors', async ({
    page,
  }) => {
    await runPaletteUiSweepSlice(page, 2, 6);
  });

  test('c4) Component UI Placement Sweep (Batch 4/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors', async ({
    page,
  }) => {
    await runPaletteUiSweepSlice(page, 3, 6);
  });

  test('c5) Component UI Placement Sweep (Batch 5/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors', async ({
    page,
  }) => {
    await runPaletteUiSweepSlice(page, 4, 6);
  });

  test('c6) Component UI Placement Sweep (Batch 6/6): searches, places, rotates (R), moves, undoes, redoes, and deletes with 0 errors', async ({
    page,
  }) => {
    await runPaletteUiSweepSlice(page, 5, 6);
  });

  test('d1) Simulation Features Check: Oscilloscope probe waveform, Pan/Zoom, MCU/FPGA live execution', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      window.localStorage.setItem('eleclyra.hideStartupDemos.v1', '1');
    });
    await page.goto('/?e2e=1');
    await page.waitForFunction(() => Boolean(window.__ELECLYRA_TEST__));
    await page.waitForFunction(
      () => Boolean((window.__ELECLYRA_TEST__!.getCircuitState() as { workerReady?: boolean }).workerReady),
      undefined,
      { timeout: 15_000 },
    );
    await page.waitForSelector('canvas[aria-label="Schematic Circuit Viewport"]');

    // 1. Oscilloscope Probe attached to live AC/Op-Amp wire -> verify non-flat waveform data
    const ideBtn = page.locator('header button:has-text("Code")');
    if (await ideBtn.evaluate((el) => el.className.includes('border-purple-400/50'))) {
      await ideBtn.click();
    }
    await page.locator('select[aria-label="Load Preset Circuit"]').selectOption('opamp-oscillator-demo');
    await expect
      .poll(async () =>
        page.evaluate(() => (window.__ELECLYRA_TEST__!.getCircuitState() as { activePresetId: string }).activePresetId),
      )
      .toBe('opamp-oscillator-demo');

    // Wait until the auto-fit camera has really settled (React commits the preset, then fit runs in a later
    // animation frame; under load that can land after a fixed two-frame wait and move the wire we click on).
    const readCam = () =>
      page.evaluate(
        () => (window.__ELECLYRA_TEST__!.getCircuitState() as { camera: { panX: number; panY: number; zoom: number } }).camera,
      );
    await expect
      .poll(async () => {
        const a = await readCam();
        await page.waitForTimeout(250);
        const b = await readCam();
        return a.zoom === b.zoom && a.panX === b.panX && a.panY === b.panY;
      })
      .toBe(true);

    // Attach CH1 probe via Probe tool onto live wire `w_rc_op` midpoint (clear of pins/components)
    await page.locator('button[title="Attach Oscilloscope Probe (P)"]').click();
    const liveWireScreen = await page.evaluate(() => {
      const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
        wires: Array<{ id: string; points: Array<{ x: number; y: number }> }>;
      };
      const w = st.wires.find((x) => x.id === 'w_rc_op') ?? st.wires[0]!;
      const mx = (w.points[0]!.x + w.points[1]!.x) / 2;
      const my = (w.points[0]!.y + w.points[1]!.y) / 2;
      return { wireId: w.id, pt: window.__ELECLYRA_TEST__!.worldToScreen(mx, my) };
    });
    await page.mouse.move(liveWireScreen.pt!.x, liveWireScreen.pt!.y);
    await page.mouse.click(liveWireScreen.pt!.x, liveWireScreen.pt!.y);
    await page.keyboard.press('Escape');

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
            scopeStats: Array<{ sampleCount: number; min: number; max: number }>;
            probes: Array<{ targetKey: string | null }>;
          };
          const ch1 = st.scopeStats[0]!;
          return {
            target: st.probes[0]!.targetKey,
            vpp: ch1.max - ch1.min,
            samples: ch1.sampleCount,
          };
        }),
      )
      .toEqual({
        target: `wire:${liveWireScreen.wireId}`,
        vpp: expect.any(Number),
        samples: expect.any(Number),
      });

    await expect
      .poll(async () =>
        page.evaluate(() => {
          const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
            scopeStats: Array<{ min: number; max: number; sampleCount: number }>;
          };
          return st.scopeStats[0]!.sampleCount > 20 ? st.scopeStats[0]!.max - st.scopeStats[0]!.min : 0;
        }),
      )
      .toBeGreaterThan(0.8);

    // 2. Pan & Zoom with real mouse wheel and Space+Drag
    const cam0 = await page.evaluate(
      () => (window.__ELECLYRA_TEST__!.getCircuitState() as { camera: { panX: number; panY: number; zoom: number } }).camera,
    );
    await page.mouse.move(500, 300);
    await page.mouse.wheel(0, -180);
    await page.keyboard.down('Space');
    await page.mouse.down();
    await page.mouse.move(580, 350, { steps: 3 });
    await page.mouse.up();
    await page.keyboard.up('Space');

    const cam1 = await page.evaluate(
      () => (window.__ELECLYRA_TEST__!.getCircuitState() as { camera: { panX: number; panY: number; zoom: number } }).camera,
    );
    expect(cam1.zoom).not.toBe(cam0.zoom);
    expect(cam1.panX).not.toBe(cam0.panX);

    // 3. MCU code compile & run (`mcu_rv32`) + Verilog FPGA RTL execution (`fpga`)
    await page.locator('select[aria-label="Load Preset Circuit"]').selectOption('mcu-pwm-blink');
    await page.locator('header button:has-text("Code")').click();
    await page.locator('button:has-text("Compile & Run")').click();
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
            mcuStates: Record<string, { compiled: boolean; cycles: number }>;
          };
          return Boolean(st.mcuStates.mcu1?.compiled && st.mcuStates.mcu1.cycles > 100);
        }),
      )
      .toBe(true);

    await page.locator('select[aria-label="Load Preset Circuit"]').selectOption('fpga-verilog-counter');
    await page.locator('button:has-text("Synthesize RTL")').click();
    await expect
      .poll(async () =>
        page.evaluate(() => {
          const st = window.__ELECLYRA_TEST__!.getCircuitState() as {
            fpgaStates: Record<string, { compiled: boolean }>;
          };
          return Boolean(st.fpgaStates.fpga1?.compiled);
        }),
      )
      .toBe(true);
  });

  test('d2) Catalog Search (esp32, hc-sr04, 4.7k), 120+ Tree, Custom IC .ic.json, and Save/Reload .circuit.json', async ({
    page,
  }) => {
    // Long multi-step flow (search x3, taxonomy tree, Custom IC export/import, save/clear/reload). It needs ~4 s on an
    // idle machine but passed 20 s on a loaded one (software-rendered headless browser), so give it explicit headroom.
    test.setTimeout(60_000);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'eleclyra-e2e-'));
    await page.addInitScript(() => {
      window.localStorage.setItem('eleclyra.hideStartupDemos.v1', '1');
    });
    await page.goto('/?e2e=1');
    await page.waitForFunction(() => Boolean(window.__ELECLYRA_TEST__));
    await page.waitForFunction(
      () => Boolean((window.__ELECLYRA_TEST__!.getCircuitState() as { workerReady?: boolean }).workerReady),
      undefined,
      { timeout: 15_000 },
    );
    await page.waitForSelector('canvas[aria-label="Schematic Circuit Viewport"]');
    const ideBtn = page.locator('header button:has-text("Code")');
    if (await ideBtn.evaluate((el) => el.className.includes('border-purple-400/50'))) {
      await ideBtn.click();
    }

    // 4. Local Named Parts Search ("esp32", "hc-sr04") + Parametric Search ("4.7k") + 120+ Taxonomy Tree + Custom IC
    const searchInput = page.locator('aside input[aria-label="Search components"]');
    await searchInput.fill('esp32');
    await expect(page.locator('aside button', { hasText: 'ESP32 DevKit V1' }).first()).toBeVisible();
    await expect(page.locator('aside', { hasText: 'No local hits' })).toHaveCount(0);
    await searchInput.fill('hc-sr04');
    await expect(page.locator('aside button', { hasText: 'HC-SR04 Ultrasonic' }).first()).toBeVisible();
    await searchInput.fill('4.7k');
    await expect(page.locator('aside button', { hasText: '4.7kΩ' }).first()).toBeVisible();
    await searchInput.fill('');
    await page.locator('aside button:has-text("120+ Tree")').click();
    await expect(page.locator('aside button', { hasText: 'Circuit Protection' })).toBeVisible();
    await page.locator('aside button:has-text("Parts")').click();

    await page.locator('aside button:has-text("Custom IC")').first().click();
    await page.locator('input[name="chipName"]').fill('E2E Test Timer');
    await page.locator('input[name="shortName"]').fill('E2ETIC');
    await page.locator('button:has-text("Save to Library")').click();

    await expect(page.locator('aside button', { hasText: 'E2E Test Timer' })).toBeVisible();

    const icDownloadPromise = page.waitForEvent('download');
    await page.locator('button[aria-label="Export E2E Test Timer as .ic.json"]').click();
    const icDownload = await icDownloadPromise;
    const icFilePath = path.join(tmpDir, icDownload.suggestedFilename());
    await icDownload.saveAs(icFilePath);
    const icJson = JSON.parse(fs.readFileSync(icFilePath, 'utf8')) as { schema: string; name: string };
    expect(icJson.schema).toBe('eleclyra.ic.v1');
    expect(icJson.name).toBe('E2E Test Timer');

    await page.locator('button[aria-label="Remove E2E Test Timer"]').click();
    await expect(page.locator('aside button', { hasText: 'E2E Test Timer' })).toHaveCount(0);

    await page.locator('input[aria-label="Import .ic.json Custom IC"]').setInputFiles(icFilePath);
    await expect(page.locator('aside button', { hasText: 'E2E Test Timer' })).toBeVisible();

    // 5. Save & Reload `.circuit.json` file
    const circuitDownloadPromise = page.waitForEvent('download');
    await page.getByTestId('more-menu').click();
    await page.locator('button[title="Save / Download .circuit.json"]').click();
    const circuitDownload = await circuitDownloadPromise;
    const circuitFilePath = path.join(tmpDir, circuitDownload.suggestedFilename());
    await circuitDownload.saveAs(circuitFilePath);

    const beforeClearCount = await page.evaluate(
      () => (window.__ELECLYRA_TEST__!.getCircuitState() as { components: Array<unknown> }).components.length,
    );
    expect(beforeClearCount).toBeGreaterThan(2);

    // Clear schematic completely
    const canvas = page.locator('canvas[aria-label="Schematic Circuit Viewport"]');
    await canvas.click({ position: { x: 420, y: 260 } });
    await page.keyboard.press('Control+a');
    await page.keyboard.press('Delete');
    await expect
      .poll(async () =>
        page.evaluate(
          () => (window.__ELECLYRA_TEST__!.getCircuitState() as { components: Array<unknown> }).components.length,
        ),
      )
      .toBe(0);

    // Re-load saved `.circuit.json` via file input and verify exact component restoration
    await page.locator('input[aria-label="Upload .circuit.json file"]').setInputFiles(circuitFilePath);
    await expect
      .poll(async () =>
        page.evaluate(
          () => (window.__ELECLYRA_TEST__!.getCircuitState() as { components: Array<unknown> }).components.length,
        ),
      )
      .toBe(beforeClearCount);

    fs.rmSync(tmpDir, { recursive: true, force: true });
  });
});
