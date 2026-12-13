import { strict as assert } from 'node:assert';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({viewport:{width:1440,height:820}});
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const width = async id => Math.round((await page.locator(id).boundingBox()).width);
  const handle = id => page.locator(id + ' > .panel-resizer');
  async function drag(id, dx) {
    const box = await handle(id).boundingBox();
    const x = box.x + box.width / 2;
    await page.mouse.move(x, 240);
    await page.mouse.down();
    await page.mouse.move(x + dx, 240, {steps:8});
    await page.mouse.up();
  }
  await page.goto(process.env.CODEX_WEBUI_TEST_URL || 'http://127.0.0.1:8899');
  await handle('#sidebar').waitFor();
  await drag('#sidebar', 60);
  assert.equal(await width('#sidebar'),335);
  await page.click('#openPreview');
  await page.waitForTimeout(550);
  await drag('#sidePanel', -140);
  assert.equal(await width('#sidePanel'),480);
  await page.reload();
  await handle('#sidebar').waitFor();
  await page.click('#openPreview');
  await page.waitForTimeout(550);
  assert.equal(await width('#sidebar'),335);
  assert.equal(await width('#sidePanel'),480);
  await drag('#sidePanel', 100);
  assert.equal(await width('#sidePanel'),380);
  await handle('#sidePanel').press('ArrowRight');
  assert.equal(await width('#sidePanel'),370);
  await page.click('#toggleSummaryPanel');
  assert.equal(await width('#summaryPanel'),370);
  await handle('#summaryPanel').dblclick();
  assert.equal(await width('#summaryPanel'),340);
  await page.setViewportSize({width:1000,height:720});
  await page.waitForTimeout(550);
  await drag('#summaryPanel', 60);
  assert.equal(await width('#summaryPanel'),500);
  await page.setViewportSize({width:390,height:720});
  assert.equal(await handle('#summaryPanel').isVisible(),false);
  assert.equal(await width('#summaryPanel'),390);
  assert.deepEqual(errors,[]);
  console.log('Panel drag, reload, keyboard, reset, overlay and mobile checks passed');
} finally {
  await browser.close();
}
