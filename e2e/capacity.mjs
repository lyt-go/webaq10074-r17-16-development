import { copyFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ARTIFACTS, assert, newProfile, summarizeTasks, waitForDownload } from './lib.mjs';
import {
  countModuleRows, exportBackup, importBackup, issuePublicReceipt, issueSmokeOrder,
  lookupOrder, publishNotice, registerRow, runRowAction,
} from './flows.mjs';

const BASE = 'http://127.0.0.1:5173';
const REPO = '/workspace/frontend';
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const report = [];
const log = (phase, message) => { const line = `[${phase}] ${message}`; report.push(line); console.log(line); };

// 新建一个受 6 倍 CPU 降速的测量页；先导航再装探针，避免导航清空窗口状态。
async function throttledPage(context, route = '/workbench-backup.html') {
  const page = await context.newPage();
  const session = await context.newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await page.goto(`http://127.0.0.1:5173${route}`);
  await page.evaluate(() => {
    window.__longTasks = [];
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        window.__longTasks.push({ name: entry.name, duration: entry.duration, startTime: entry.startTime });
      }
    }).observe({ entryTypes: ['longtask'] });
  });
  return { page, session, async drain() {
    const tasks = await page.evaluate(() => window.__longTasks.splice(0, window.__longTasks.length));
    return tasks;
  }, async read() {
    return page.evaluate(() => [...window.__longTasks]);
  } };
}

// 把资源清单补到 11505 条，并触发工作台存储层迁移到分片（在非降速页完成，不计入测量）。
async function prepareLargeStore(context) {
  const page = await context.newPage();
  await page.goto(`${BASE}/workbench-backup.html`);
  const result = await page.evaluate(() => {
    const key = 'release-verify-desk:entries';
    const stored = JSON.parse(localStorage.getItem(key));
    const target = 11505;
    const hex = i => i.toString(16).padStart(64, '0');
    for (let n = stored.source.length; n < target; n += 1) {
      stored.source.push({
        id: n + 1,
        status: '已确认',
        pending: false,
        abnormal: false,
        资源路径: `/dist/resource/${n}/chunk-${n}.dat`,
        哈希指纹: hex(n),
        加载顺序: String(n + 1),
        稿件标识: `SRCE-${String(n + 1).padStart(4, '0')}`,
        经手编辑: '容量测试',
        登记日期: '2026-12-12',
        备注: '11505 容量夹具记录',
      });
    }
    localStorage.setItem(key, JSON.stringify(stored));
    return Object.values(stored).reduce((sum, rows) => sum + rows.length, 0);
  });
  await page.goto(`${BASE}/source`);
  await page.getByTestId('action-1-确认清单').click();
  await wait(300);
  const shardCount = await page.evaluate(() => {
    let count = 0;
    for (let i = 0; i < localStorage.length; i += 1) {
      if (localStorage.key(i).startsWith('release-verify-desk:entries::shard-')) count += 1;
    }
    return count;
  });
  assert(shardCount > 0, '大台账应已迁移到分片存储');
  await page.close();
  return { totalEntries: result, shardCount };
}

// 统计 NDJSON 接班文件内某个工作台模块的记录数。
async function countRowsInBackup(file, module) {
  const text = await readFile(file, 'utf8');
  let count = 0;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const message = JSON.parse(line);
    if (message.kind === 'chunk' && message.key === 'release-verify-desk:entries' && message.value[module]) {
      count += message.value[module].length;
    }
  }
  return count;
}

async function main() {
  const metrics = {};

  // ===== 大备份：真实点击导出，6 倍 CPU 降速 =====
  const producer = await newProfile('capacity-producer');
  const projectId = await registerRow(producer, 'test2', {
    测试目标: '容量设备真实冒烟检查目标内容',
    测试步骤: '1.打开读者页 2.核读正式正文 3.回传检查回执',
    通过标记: '通过',
    稿件标识: 'TSMK-7001',
  });
  await runRowAction(producer, 'test2', projectId, '登记测试');
  await registerRow(producer, 'release', {
    发布版本: '3.2.0',
    资源清单: '/dist/manifest-cap.json',
    发布时刻: '2026-12-10',
  });
  await issuePublicReceipt(producer, '3.2.0', REPO);
  await publishNotice(producer, '3.2.0', '<p>容量设备正式正文 北岭步道开放</p>');
  const orderFile = await issueSmokeOrder(producer, 'TSMK-7001 · 容量设备真实冒烟检查目标内容', '3.2.0', '北岭步道开放');
  const order = JSON.parse(await readFile(orderFile, 'utf8'));

  const prepared = await prepareLargeStore(producer);
  assert(prepared.totalEntries > 11505, `工作台条目总数应超过 11505，实际 ${prepared.totalEntries}`);
  log('夹具', `资源记录补齐至 11505，工作台条目合计 ${prepared.totalEntries}，分片 ${prepared.shardCount} 个`);

  const exportProbe = await throttledPage(producer);
  await exportProbe.drain();
  const exportStart = performance.now();
  const largeExport = await waitForDownload(producer, () => exportProbe.page.click('#backup-export'));
  await exportProbe.page.waitForFunction(
    el => el.textContent.includes('全库接班材料已下载'),
    await exportProbe.page.locator('#backup-status').elementHandle(),
    { timeout: 120000 },
  );
  const exportElapsed = Math.round(performance.now() - exportStart);
  const exportTasks = await exportProbe.read();
  const exportSummary = summarizeTasks(exportTasks);
  await exportProbe.session.detach();
  await exportProbe.page.close();
  metrics.largeExport = { elapsedMs: exportElapsed, ...exportSummary };
  log('大备份导出', `点击到可下载 ${exportElapsed}ms，长任务 ${exportSummary.count} 个，最长 ${exportSummary.max}ms，超 100ms ${exportSummary.over100} 个`);
  assert(exportSummary.over100 === 0, `大备份导出存在超过 100ms 的主线程任务：${exportSummary.max}ms`);

  const sourceInBackup = await countRowsInBackup(largeExport, 'source');
  assert(sourceInBackup === 11505, `备份内资源记录应为 11505，实际 ${sourceInBackup}`);
  const storedBackup = path.join(ARTIFACTS, 'workbench-full-backup-11505-records.ndjson');
  await copyFile(largeExport, storedBackup);
  log('存档', `含 11505 条资源记录的真实接班文件已保存：${storedBackup}`);

  // ===== 大备份：提交导入，6 倍 CPU 降速 =====
  const receiver = await newProfile('capacity-receiver');
  const importProbe = await throttledPage(receiver);
  await importProbe.page.setInputFiles('#backup-file', largeExport);
  await importProbe.drain();
  const importStart = performance.now();
  await importProbe.page.click('#backup-import');
  await importProbe.page.waitForFunction(
    el => el.textContent.includes('接班完成'),
    await importProbe.page.locator('#backup-status').elementHandle(),
    { timeout: 180000 },
  );
  const importElapsed = Math.round(performance.now() - importStart);
  const importTasks = await importProbe.read();
  const importSummary = summarizeTasks(importTasks);
  const importStatus = await importProbe.page.locator('#backup-status').textContent();
  await importProbe.session.detach();
  await importProbe.page.close();
  metrics.largeImport = { elapsedMs: importElapsed, ...importSummary, status: importStatus };
  log('大备份导入', `提交到明确办理结果 ${importElapsed}ms，长任务 ${importSummary.count} 个，最长 ${importSummary.max}ms，超 100ms ${importSummary.over100} 个`);
  assert(importSummary.over100 === 0, `大备份导入存在超过 100ms 的主线程任务：${importSummary.max}ms`);
  assert(importStatus.includes('接班完成'), `导入结果异常：${importStatus}`);

  // 恢复后核查：11505 条资源记录、检查单事实与业务入口。
  const restoredSource = await countModuleRows(receiver, 'source');
  assert(restoredSource === 11505, `恢复后资源记录应为 11505，实际 ${restoredSource}`);
  const lookup = await lookupOrder(receiver, order.id);
  assert(lookup.includes('已发出') || lookup.includes('已验收') || lookup.includes('待核'),
    `恢复后查不到真实检查单状态：${lookup}`);
  const smokePage = await receiver.newPage();
  await smokePage.goto(`${BASE}/release-smoke.html`);
  const optionCount = await smokePage.locator('#smoke-project option').count();
  assert(optionCount >= 2, '恢复后冒烟检查页面应能读出已确认项目');
  await smokePage.close();
  log('恢复核查', `资源记录 ${restoredSource} 条；原检查单 ${order.id} 状态：${lookup}`);

  // ===== 小备份：正常导出、导入 =====
  const smallProducer = await newProfile('capacity-small-producer');
  const smallExport = await exportBackup(smallProducer);
  const smallReceiver = await newProfile('capacity-small-receiver');
  const smallImport = await importBackup(smallReceiver, smallExport.file);
  assert(smallImport.status.includes('接班完成'), `小备份导入异常：${smallImport.status}`);
  const smallTest2 = await countModuleRows(smallReceiver, 'test2');
  assert(smallTest2 >= 5, `小备份恢复后冒烟记录异常：${smallTest2}`);
  const smallProbe = await throttledPage(smallProducer);
  await smallProbe.drain();
  const smallMeasured = await waitForDownload(smallProducer, () => smallProbe.page.click('#backup-export'));
  await smallProbe.page.waitForFunction(
    el => el.textContent.includes('全库接班材料已下载'),
    await smallProbe.page.locator('#backup-status').elementHandle(),
  );
  const smallTasks = summarizeTasks(await smallProbe.read());
  await smallProbe.session.detach();
  await smallProbe.page.close();
  metrics.smallExport = smallTasks;
  log('小备份', `导出/导入正常，导出长任务最长 ${smallTasks.max}ms（${smallTasks.count} 个）：${path.basename(smallMeasured)}`);
  assert(smallTasks.over100 === 0, '小备份导出出现超长任务');

  await writeFile(path.join(ARTIFACTS, 'capacity-metrics.json'), JSON.stringify({
    cpuThrottle: 6,
    resourceRecords: 11505,
    measuredAt: new Date().toISOString(),
    ...metrics,
  }, null, 2));
  log('指标', `性能指标已写入 capacity-metrics.json`);

  for (const context of [producer, receiver, smallProducer, smallReceiver]) await context.close();
}

main().then(() => {
  console.log('\n==== 容量与长任务测试全部通过 ====');
  process.exit(0);
}).catch(error => {
  console.error('\n==== 容量测试失败 ====');
  console.error(error);
  process.exit(1);
});
