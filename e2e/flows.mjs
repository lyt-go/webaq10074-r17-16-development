import path from 'node:path';
import { BASE, assert, setUploadDirectory, waitForDownload } from './lib.mjs';

// ===== 工作台条目登记与动作 =====
export async function registerRow(context, module, values) {
  const page = await context.newPage();
  await page.goto(`${BASE}/${module}`);
  await page.getByTestId('open-create').click();
  for (const [field, value] of Object.entries(values)) {
    await page.getByTestId(`create-${field}`).fill(value);
  }
  await page.getByTestId('submit-create').click();
  await page.waitForTimeout(200);
  const errorNode = await page.locator('.error-text').count();
  if (errorNode) {
    const error = await page.locator('.error-text').textContent();
    await page.close();
    throw new Error(`登记 ${module} 被拒：${error}`);
  }
  await page.waitForSelector('[data-testid="create-modal"]', { state: 'hidden' });
  const ids = await page.$$eval('tbody tr[data-testid]', rows =>
    rows.map(row => row.getAttribute('data-testid').replace('row-', '')));
  await page.close();
  return Number(ids.at(-1));
}

export async function runRowAction(context, module, rowId, action) {
  const page = await context.newPage();
  await page.goto(`${BASE}/${module}`);
  await page.getByTestId(`action-${rowId}-${action}`).click();
  await page.waitForTimeout(200);
  const status = await page.locator(`[data-testid="row-${rowId}"]`).getAttribute('data-status');
  await page.close();
  return status;
}

// ===== 发布包验收并签发公开回执 =====
export async function issuePublicReceipt(context, version, repoRoot) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-audit.html`);
  await setUploadDirectory(page, '#public-directory', path.join(repoRoot, `.release-artifacts/${version}/public`));
  await page.waitForFunction(
    el => el.textContent.includes('已核对'),
    await page.locator('#public-result').elementHandle(),
    { timeout: 20000 },
  );
  await page.locator('#approve').click();
  await page.waitForFunction(
    el => el.textContent.includes('公开验收已签发'),
    await page.locator('#receipt-result').elementHandle(),
  );
  await page.close();
}

// ===== 编辑台发布读者简报 =====
export async function publishNotice(context, version, markup) {
  const page = await context.newPage();
  await page.goto(`${BASE}/desk.html`);
  await page.fill('#draft', markup);
  await page.click('#save');
  await page.selectOption('#receipt-version', version);
  await page.click('#publish-notice');
  await page.waitForFunction(
    el => el.textContent.includes('读者简报已发布'),
    await page.locator('#notice-result').elementHandle(),
  );
  await page.close();
}

// ===== 读者页下载正式交件 =====
export async function downloadDelivery(context, version) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-notice.html?version=${encodeURIComponent(version)}`);
  const file = await waitForDownload(context, () => page.click('#download-handover'));
  await page.close();
  return file;
}

// ===== 协调席发出冒烟检查单 =====
export async function issueSmokeOrder(context, projectLabel, version, expectedText) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-smoke.html`);
  await page.waitForFunction(() => document.querySelectorAll('#smoke-project option').length >= 2);
  await page.selectOption('#smoke-project', { label: projectLabel });
  await page.selectOption('#smoke-version', version);
  await page.fill('#smoke-expected', expectedText);
  const file = await waitForDownload(context, () => page.click('#smoke-issue-button'));
  await page.waitForFunction(
    el => el.textContent.includes('已发出'),
    await page.locator('#smoke-issue-result').elementHandle(),
  );
  await page.close();
  return file;
}

// ===== 独立检查席核读交件并下载回执 =====
export async function checkOrderAndReceipt(checkerContext, orderFile, deliveryFile) {
  const page = await checkerContext.newPage();
  await page.goto(`${BASE}/release-smoke.html?seat=check`);
  await page.setInputFiles('#smoke-order-file', orderFile);
  await page.setInputFiles('#smoke-delivery-file', deliveryFile);
  await page.click('#smoke-check button');
  await page.waitForSelector('#smoke-download-receipt:not([disabled])');
  const file = await waitForDownload(checkerContext, () => page.click('#smoke-download-receipt'));
  await page.close();
  return file;
}

// ===== 协调席验收回执 =====
export async function acceptSmokeReceipt(context, receiptFile) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-smoke.html`);
  await page.setInputFiles('#smoke-receipt-file', receiptFile);
  await page.click('#smoke-accept button');
  await page.waitForFunction(
    el => el.textContent.trim().length > 0,
    await page.locator('#smoke-accept-result').elementHandle(),
  );
  const result = await page.locator('#smoke-accept-result').textContent();
  await page.close();
  return result;
}

export async function pendingItems(context) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-smoke.html`);
  const items = await page.$$eval('#smoke-pending li', nodes =>
    nodes.map(li => li.firstChild.textContent.trim().split(' ')[0]));
  await page.close();
  return items;
}

// 在待核箱里对指定单号点击“核定后当场验收”。
export async function acceptPendingFromInbox(context, orderId) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-smoke.html`);
  const item = page.locator('#smoke-pending li', { hasText: orderId });
  await item.getByRole('button', { name: '核定后当场验收' }).click();
  await page.waitForFunction(
    el => el.textContent.includes('已验收'),
    await page.locator('#smoke-accept-result').elementHandle(),
  );
  const result = await page.locator('#smoke-accept-result').textContent();
  await page.close();
  return result;
}

export async function lookupOrder(context, orderId) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-smoke.html`);
  await page.fill('#smoke-lookup-id', orderId);
  await page.click('#smoke-lookup button[type="submit"]');
  const result = await page.locator('#smoke-lookup-result').textContent();
  await page.close();
  return result;
}

// ===== 就绪检查并按冒烟验收接手服务 =====
export async function readinessContinueWithSmoke(context, version, orderId) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-readiness.html`);
  await page.waitForFunction(() => document.querySelectorAll('#readiness-release option').length >= 1);
  await page.selectOption('#readiness-release', version);
  await page.click('#readiness-run');
  await page.waitForFunction(
    el => el.textContent.includes('读者已就绪'),
    await page.locator('#readiness-result').elementHandle(),
    { timeout: 20000 },
  );
  await page.waitForFunction(() => document.querySelectorAll('#readiness-smoke option').length >= 2);
  await page.selectOption('#readiness-smoke', orderId);
  await page.click('#readiness-continue-smoke');
  const action = await page.locator('#readiness-action').textContent();
  assert(action.includes('已按冒烟验收接手现场服务'), `接手服务结果异常：${action}`);
  await page.close();
}

// ===== 服务现场放行正式移交件 =====
export async function releaseServiceTransfer(context, site) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-service.html`);
  await page.fill('#service-transfer-site', site);
  await waitForDownload(context, () => page.click('#service-transfer-form button[type="submit"]'));
  await page.waitForFunction(
    el => el.textContent.includes('待放行'),
    await page.locator('#service-transfer-status').elementHandle(),
  );
  const file = await waitForDownload(context, () => page.click('#service-transfer-release'));
  await page.waitForFunction(
    el => el.textContent.includes('已放行'),
    await page.locator('#service-transfer-status').elementHandle(),
  );
  await page.close();
  return file;
}

export async function currentServiceText(context) {
  const page = await context.newPage();
  await page.goto(`${BASE}/release-service.html`);
  const text = await page.locator('#service-state').textContent();
  await page.close();
  return text;
}

// ===== 独立站点领取并启用 =====
export async function stationClaimAndActivate(stationContext, site, transferFile) {
  const page = await stationContext.newPage();
  await page.goto(`${BASE}/release-handover.html`);
  await page.fill('#receiver', site);
  await page.setInputFiles('#delivery', transferFile);
  await page.waitForSelector('#accept-delivery:not([disabled])');
  await page.click('#accept-delivery');
  await page.waitForFunction(
    el => el.textContent.includes('已确认领取'),
    await page.locator('#receive-result').elementHandle(),
  );
  await page.click('#start-notice');
  await page.waitForFunction(
    el => el.textContent.includes('启用时间'),
    await page.locator('#site-notice-status').elementHandle(),
  );
  const status = await page.locator('#site-notice-status').textContent();
  await page.close();
  return status;
}

export async function readStationNotice(stationContext, site) {
  const page = await stationContext.newPage();
  await page.goto(`${BASE}/site-notice.html?site=${encodeURIComponent(site)}`);
  const state = await page.locator('#site-reader-state').textContent();
  const article = await page.locator('#site-reader-notice').textContent();
  await page.close();
  return { state, article };
}

// ===== 全库备份页 =====
export async function exportBackup(context) {
  const page = await context.newPage();
  await page.goto(`${BASE}/workbench-backup.html`);
  const file = await waitForDownload(context, () => page.click('#backup-export'));
  await page.waitForFunction(
    el => el.textContent.includes('全库接班材料已下载'),
    await page.locator('#backup-status').elementHandle(),
    { timeout: 30000 },
  );
  const status = await page.locator('#backup-progress').textContent();
  return { page, file, status };
}

export async function importBackup(context, backupFile) {
  const page = await context.newPage();
  await page.goto(`${BASE}/workbench-backup.html`);
  await page.setInputFiles('#backup-file', backupFile);
  await page.click('#backup-import');
  await page.waitForFunction(
    el => el.textContent.includes('接班完成'),
    await page.locator('#backup-status').elementHandle(),
    { timeout: 60000 },
  );
  const status = await page.locator('#backup-status').textContent();
  return { page, status };
}

export async function countModuleRows(context, module) {
  const page = await context.newPage();
  await page.goto(`${BASE}/${module}`);
  const count = await page.$$eval('tbody tr[data-testid]', rows => rows.length);
  await page.close();
  return count;
}
