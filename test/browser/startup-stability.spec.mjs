import { expect, test } from '@playwright/test';
import {
  blockRemoteDrive,
  expectRendererLive,
  waitForBoot,
} from './helpers.mjs';

test('saved startup builds once and defers hidden GPU frames until Continue', async ({ page }) => {
  await blockRemoteDrive(page);
  await page.addInitScript(() => {
    const probe = { refreshes: [], suspensionChanges: [] };
    let renderer = null;
    window.__startupProbe = probe;
    Object.defineProperty(window, '_renderer', {
      configurable: true,
      get() { return renderer; },
      set(value) {
        renderer = value;
        const refresh = value.refresh.bind(value);
        value.refresh = (...args) => {
          probe.refreshes.push(performance.now());
          return refresh(...args);
        };
        const setRenderingSuspended = value.setRenderingSuspended.bind(value);
        value.setRenderingSuspended = (suspended) => {
          const result = setRenderingSuspended(suspended);
          probe.suspensionChanges.push(result);
          return result;
        };
      },
    });
  });

  // Make a real active-slot save through the production serializer, then
  // reload onto the title path that previously rebuilt the complete world
  // from init(), the loaded event, and main.js finalization.
  await page.goto('/');
  await waitForBoot(page, 300_000);
  await page.mouse.click(720, 450);
  await expect(page.getByRole('button', { name: 'New Game', exact: true })).toBeVisible();
  await page.evaluate(() => window.game.save());
  await page.reload();
  await waitForBoot(page, 300_000);
  await page.mouse.click(720, 450);
  await expect(page.getByRole('button', { name: 'Continue', exact: true })).toBeVisible();
  await page.waitForFunction(() => (
    window._renderer.usesNativeWebGPU()
      ? !window._renderer.needsInteractiveLodPreparation()
      : !window._renderer.renderingSuspended
  ));

  const covered = await page.evaluate(() => ({
    refreshes: window.__startupProbe.refreshes.length,
    renderingSuspended: window._renderer.renderingSuspended,
    nativeWebGPU: window._renderer.usesNativeWebGPU(),
    drawCalls: window._renderer.renderer.info.render.calls,
  }));
  expect(covered.refreshes, 'init + one final loaded-world build').toBe(2);
  if (covered.nativeWebGPU) {
    expect(covered.renderingSuspended, 'opaque title owns the display').toBe(true);
    expect(covered.drawCalls, 'one prepared final-world frame is available').toBeGreaterThan(0);
  } else {
    expect(covered.renderingSuspended, 'WebGL amortizes synchronous compilation after boot').toBe(false);
  }

  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window._renderer.renderingSuspended)).toBe(false);
  if (covered.nativeWebGPU) {
    await expect.poll(() => page.evaluate(() => window._renderer.renderer.info.render.calls))
      .toBeGreaterThan(covered.drawCalls);
  } else {
    await expectRendererLive(page);
  }

  const transition = await page.evaluate(() => window.__startupProbe.suspensionChanges);
  expect(transition).toContain(false);
});

test('University stays live through close zoom and a visit to Designer', async ({ page }) => {
  await blockRemoteDrive(page);
  await page.goto('/');
  await waitForBoot(page);
  test.skip(!await page.evaluate(() => window._renderer.usesNativeWebGPU()),
    'Exercise hardware WebGPU scene admission on the full campus');
  await page.mouse.click(720, 450);
  await page.getByRole('button', { name: 'New Game', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('.scenario-card[data-id="university"]').click();
  await page.locator('.welcome-go').click();
  await page.locator('[data-speed="4"]').click();
  await page.locator('#lab-toggle').click();
  const origin = await page.evaluate(() => performance.timeOrigin);
  const calls = () => page.evaluate(() => window._renderer.renderer.info.render.calls);
  await page.mouse.move(720, 450);
  for (let i = 0; i < 8; i++) await page.mouse.wheel(0, -100);
  await expect.poll(() => page.evaluate(() => window._renderer.zoom)).toBeGreaterThan(2.15);
  await expect.poll(calls).toBeGreaterThan(await calls() + 30);
  await page.locator('#lab-designer').click();
  await expect(page.locator('#designer-overlay')).toBeVisible();
  const covered = await calls();
  const tick = () => page.evaluate(() => window.game.state.tick);
  await expect.poll(tick).toBeGreaterThan(await tick() + 2);
  expect(await calls(), 'no hidden lab draws during Designer').toBe(covered);
  await page.locator('#dsgn-close').click();
  await expect.poll(calls).toBeGreaterThan(covered + 10);
  expect(await page.evaluate(() => performance.timeOrigin)).toBe(origin);
});

test('University guides research and explains an interrupted practical', async ({ page }) => {
  test.setTimeout(100_000);
  await blockRemoteDrive(page);
  await page.goto('/');
  await waitForBoot(page);
  await page.mouse.click(720, 450);
  await page.getByRole('button', { name: 'New Game', exact: true }).click();
  page.once('dialog', dialog => dialog.accept());
  await page.locator('.scenario-card[data-id="university"]').click();
  await page.locator('.welcome-go').click();
  await page.locator('[data-speed="4"]').click();
  await page.locator('#lab-toggle').click({ timeout: 30000 });
  await page.waitForFunction(() => window.game.state.completedObjectives.includes('campusSample'));
  await page.locator('#btn-research').click();
  await expect(page.locator('.tt-cat-tab.active')).toHaveText('RF Systems');
  await page.locator('.tt-cat-tab[data-category="beamOptics"]').click();
  await page.locator('[data-research-id="beamOptics"]').click();
  await expect(page.locator('#tt-btn-start')).toBeDisabled();
  await expect(page.locator('#tt-start-issue')).toContainText('data');
  const calls = () => page.evaluate(() => window._renderer.renderer.info.render.calls);
  const covered = await calls();
  const tick = await page.evaluate(() => window.game.state.tick);
  await page.waitForFunction(t => window.game.state.tick >= t + 3, tick);
  expect(await calls()).toBe(covered);
  await page.locator('#tt-btn-close').click();
  await page.locator('.tt-cat-tab[data-category="rf"]').click();
  await page.locator('[data-research-id="rfFundamentals"]').click();
  await page.locator('#tt-btn-start').click();
  await page.keyboard.press('Escape');
  await expect(page.locator('#research-overlay')).toBeHidden();
  await expect.poll(calls).toBeGreaterThan(covered);
  await page.waitForFunction(() => window.game.state.completedResearch.includes('rfFundamentals'));
  await expect(page.locator('#lab-kit')).toHaveText('Optics kit');
  await page.locator('[data-lab-view="analyze"]').click();
  await page.locator('#lab-start').click();
  await page.waitForFunction(() => window.game.state.activeExperiment?.elapsed >= 3);
  await page.locator('#lab-toggle').click();
  await expect(page.locator('#lab-requirement')).toContainText('0/30s · Start the beam');
  await page.locator('#lab-toggle').click();
  await page.waitForFunction(() => window.game.state.completedObjectives.includes('campusStability'));
  await expect(page.locator('#lab-contract option[value="campusStability"]')).toHaveCount(0);
  await page.evaluate(() => window.game.save());
  await page.reload();
  await waitForBoot(page);
  await page.mouse.click(720, 450);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(page.locator('#lab-kit')).toHaveText('Optics kit');
  expect(await page.evaluate(() => window.game.state.completedObjectives
    .filter(id => id === 'campusStability'))).toEqual(['campusStability']);
});
