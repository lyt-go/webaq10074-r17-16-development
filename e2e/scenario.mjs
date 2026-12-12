import { readFile, copyFile } from 'node:fs/promises';
import path from 'node:path';
import {
  ARTIFACTS, assert, newProfile,
} from './lib.mjs';
import {
  acceptPendingFromInbox, acceptSmokeReceipt, checkOrderAndReceipt, countModuleRows,
  currentServiceText, downloadDelivery, exportBackup, importBackup, issuePublicReceipt,
  issueSmokeOrder, lookupOrder, pendingItems, publishNotice, readinessContinueWithSmoke,
  readStationNotice, registerRow, releaseServiceTransfer, runRowAction, stationClaimAndActivate,
} from './flows.mjs';

const REPO = '/workspace/frontend';
const readJson = async file => JSON.parse(await readFile(file, 'utf8'));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const countStoreKeys = async (context, key) => {
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:5173/workbench-backup.html');
  const count = await page.evaluate(k => Object.keys(JSON.parse(localStorage.getItem(k) ?? '{}')).length, key);
  await page.close();
  return count;
};

const report = [];
const log = (phase, message) => {
  const line = `[${phase}] ${message}`;
  report.push(line);
  console.log(line);
};

// 把 A 的资源清单补到 11505 条（利用工作台自己的存储层分片）。
async function padSourceTo11505(context) {
  const page = await context.newPage();
  await page.goto('http://127.0.0.1:5173/workbench-backup.html');
  const result = await page.evaluate(() => new Promise(resolve => {
    const key = 'release-verify-desk:entries';
    const stored = JSON.parse(localStorage.getItem(key));
    const current = stored.source.length;
    const target = 11505;
    const hex = i => i.toString(16).padStart(64, '0');
    for (let n = current; n < target; n += 1) {
      stored.source.push({
        id: n + 1,
        status: '已确认',
        pending: false,
        abnormal: false,
        资源路径: `/dist/resource/${n}/chunk-${n}.dat`,
        哈希指纹: hex(n),
        加载顺序: String(n + 1),
        稿件标识: `SRCE-${String(n + 1).padStart(4, '0')}`,
        经手编辑: '接班测试',
        登记日期: '2026-12-12',
        备注: '全库接班容量夹具记录',
      });
    }
    localStorage.setItem(key, JSON.stringify(stored));
    resolve({ before: current, after: stored.source.length, total: Object.values(stored).reduce((s, rows) => s + rows.length, 0) });
  }));
  // 触发一次工作台写入，让存储层把大台账迁移到分片。
  await page.goto('http://127.0.0.1:5173/source');
  await page.getByTestId('action-1-确认清单').click();
  await wait(300);
  await page.close();
  return result;
}

async function main() {
  // ---------- 两个互不共享资料的协调席 A（原设备）与 B（新设备） ----------
  const seatA = await newProfile('seat-a');
  const seatB = await newProfile('seat-b');
  const checker = await newProfile('checker-c');
  const stationD = await newProfile('station-d');

  // 两个席位各自登记并确认一个数字编号相同、目标不同的冒烟项目。
  const projectAId = await registerRow(seatA, 'test2', {
    测试目标: '甲站读者页接班全流程验证内容',
    测试步骤: '1.打开甲站读者页 2.核读正式正文 3.回传检查回执',
    通过标记: '通过',
    稿件标识: 'TSMK-2001',
  });
  await runRowAction(seatA, 'test2', projectAId, '登记测试');
  const projectBId = await registerRow(seatB, 'test2', {
    测试目标: '乙站读者页独立放行验证内容不同',
    测试步骤: '1.打开乙站读者页 2.核读独立正文 3.完成本站放行',
    通过标记: '通过',
    稿件标识: 'TSMK-2002',
  });
  await runRowAction(seatB, 'test2', projectBId, '登记测试');
  assert(projectAId === projectBId, `两席项目数字编号应相同，实际 ${projectAId} vs ${projectBId}`);
  log('登记', `甲、乙项目数字编号同为 ${projectAId}，测试目标不同`);

  // A：登记发布、真实验收 3.2.0、发布简报。
  await registerRow(seatA, 'release', {
    发布版本: '3.2.0',
    资源清单: '/dist/manifest-3.2.0.json',
    发布时刻: '2026-12-10',
  });
  await issuePublicReceipt(seatA, '3.2.0', REPO);
  await publishNotice(seatA, '3.2.0', '<p>甲站正式正文 北岭步道开放</p>');

  // B：登记发布、真实验收 3.3.0、发布自己的简报。
  await registerRow(seatB, 'release', {
    发布版本: '3.3.0',
    资源清单: '/dist/manifest-3.3.0.json',
    发布时刻: '2026-12-11',
  });
  await issuePublicReceipt(seatB, '3.3.0', REPO);
  await publishNotice(seatB, '3.3.0', '<p>乙站独立正文 南岭服务上线</p>');

  // A 真实发出甲的检查单，独立检查席 C 拿到并回执。
  const orderAFile = await issueSmokeOrder(seatA, 'TSMK-2001 · 甲站读者页接班全流程验证内容', '3.2.0', '北岭步道开放');
  const orderA = await readJson(orderAFile);
  const deliveryA = await downloadDelivery(seatA, '3.2.0');
  const receiptA = await checkOrderAndReceipt(checker, orderAFile, deliveryA);
  const receiptAJson = await readJson(receiptA);
  log('检查单', `A 已发出甲检查单 ${orderA.id}，检查席 C 已按原单回执`);

  // 独立站点 D 在自己设备上对两个公开目录分别完成真实发布包验收（业务既有要求）。
  await registerRow(stationD, 'release', {
    发布版本: '3.3.0',
    资源清单: '/dist/manifest-3.3.0.json',
    发布时刻: '2026-12-11',
  });
  await registerRow(stationD, 'release', {
    发布版本: '3.2.0',
    资源清单: '/dist/manifest-3.2.0.json',
    发布时刻: '2026-12-10',
  });
  await issuePublicReceipt(stationD, '3.3.0', REPO);
  await issuePublicReceipt(stationD, '3.2.0', REPO);

  // B 用自己的乙项目完成另一张检查、验收并放行，站点 D 实际领取并启用。
  const orderBFile = await issueSmokeOrder(seatB, 'TSMK-2002 · 乙站读者页独立放行验证内容不同', '3.3.0', '南岭服务上线');
  const orderB = await readJson(orderBFile);
  const deliveryB = await downloadDelivery(seatB, '3.3.0');
  const receiptB = await checkOrderAndReceipt(checker, orderBFile, deliveryB);
  const acceptBText = await acceptSmokeReceipt(seatB, receiptB);
  assert(acceptBText.includes('已验收'), `乙回执验收失败：${acceptBText}`);
  await readinessContinueWithSmoke(seatB, '3.3.0', orderB.id);
  const transferB = await releaseServiceTransfer(seatB, '乙站');
  const transferBJson = await readJson(transferB);
  const claimB = await stationClaimAndActivate(stationD, '乙站', transferB);
  assert(claimB.includes('正在使用 3.3.0'), `乙站启用异常：${claimB}`);
  const noticeB = await readStationNotice(stationD, '乙站');
  assert(noticeB.article.includes('南岭服务上线'), `乙站现行正文错误：${noticeB.article}`);
  log('乙放行', `B 的乙检查实际验收放行，站点 D 已领取并启用 3.3.0`);

  // 甲的原回执迟到：B 在导入前先收下待核（此时 B 没有这张检查单）。
  const earlyHoldText = await acceptSmokeReceipt(seatB, receiptA);
  assert(earlyHoldText.includes('待核回执箱'), `迟到回执应先入待核箱：${earlyHoldText}`);
  const heldBefore = await pendingItems(seatB);
  assert(heldBefore.includes(orderA.id), '待核箱应包含甲的原回执');
  log('迟到回执', `甲原回执在导入前送达 B，已先收待核：${orderA.id}`);

  // A 补齐容量夹具并导出真实接班文件（含全部办理事实）。
  const padding = await padSourceTo11505(seatA);
  assert(padding.after === 11505, `资源记录应为 11505，实际 ${padding.after}`);
  log('容量夹具', `A 的资源清单 ${padding.before} → ${padding.after}，工作台条目合计 ${padding.total}`);

  const exported = await exportBackup(seatA);
  const backupFile = exported.file;
  await copyFile(backupFile, path.join(ARTIFACTS, 'workbench-full-backup-11505.ndjson'));
  const backupHead = JSON.parse((await readFile(backupFile, 'utf8')).split('\n')[0]);
  assert(backupHead.type === 'release-verify-desk-full-backup', '备份头类型错误');
  log('全库导出', `接班材料已下载：${path.basename(backupFile)}，台账数 ${backupHead.keyCount}`);

  // 备份必须含已发出的检查单、已验收/待核回执等办理事实。
  const backupText = await readFile(backupFile, 'utf8');
  assert(backupText.includes('release-smoke-order'), '备份缺少冒烟检查单');
  assert(backupText.includes('release-verify-desk:smoke-orders'), '备份缺少检查单台账');
  assert(backupText.includes('release-verify-desk:public-receipts'), '备份缺少公开回执台账');
  assert(backupText.includes('release-verify-desk:reader-notices'), '备份缺少读者简报台账');

  // 记录 B 导入前各模块本机记录数，导入后核对合并结果。
  const preImportCounts = {};
  for (const module of ['source', 'test2', 'release']) {
    preImportCounts[module] = await countModuleRows(seatB, module);
  }

  // ---------- B 选入 A 的全库接班材料 ----------
  const imported = await importBackup(seatB, backupFile);
  assert(imported.status.includes('接班完成'), `B 导入失败：${imported.status}`);
  log('全库导入', imported.status);

  // B 原有乙检查与放行保留。
  const serviceAfterImport = await currentServiceText(seatB);
  assert(serviceAfterImport.includes('3.3.0'), `B 原值守丢失：${serviceAfterImport}`);
  assert(serviceAfterImport.includes(orderB.project.label), `B 原冒烟验收丢失：${serviceAfterImport}`);
  const bOwnSource = preImportCounts.source;
  const bSourceRows = await countModuleRows(seatB, 'source');
  assert(bSourceRows === 11505 + bOwnSource,
    `B 合并后资源记录应为 11505+本机 ${bOwnSource}，实际 ${bSourceRows}`);
  // 无重复编号、无丢失。
  const bSourceStats = await (async () => {
    const page = await seatB.newPage();
    await page.goto('http://127.0.0.1:5173/workbench-backup.html');
    const stats = await page.evaluate(async () => {
      const mod = await import('/workbench-storage.js');
      const rows = mod.readStoreValue('release-verify-desk:entries').source;
      return { total: rows.length, uniqueIds: new Set(rows.map(r => r.id)).size };
    });
    await page.close();
    return stats;
  })();
  assert(bSourceStats.uniqueIds === bSourceStats.total, '合并后资源记录出现重复编号');
  log('保留本机', `B 仍值守 3.3.0 并保留乙验收；资源记录合并为 ${bSourceRows}（含本机 ${bOwnSource}），编号无重复`);

  // 待核箱的甲回执在业务归属核定后当场验收。
  const inboxAccept = await acceptPendingFromInbox(seatB, orderA.id);
  assert(inboxAccept.includes('已验收'), `待核箱当场验收失败：${inboxAccept}`);
  const lookupAccepted = await lookupOrder(seatB, orderA.id);
  assert(lookupAccepted.includes('已验收'), `原单号查询失败：${lookupAccepted}`);
  log('当场验收', `甲原回执经待核箱核定后验收，原单号 ${orderA.id} 可查回实际状态`);

  // 再用同一份原回执直接走验收入口：已有签收事实，不需要再选一份回执。
  const secondAccept = await acceptSmokeReceipt(seatB, receiptA);
  assert(secondAccept.includes('已验收'), `重复回执应沿用签收事实：${secondAccept}`);

  // 检查席仍按原单送回（projectId 为 A 的原编号），B 能对上重指后的检查单。
  assert(receiptAJson.projectId === projectAId, '检查席回执应保留 A 的原项目编号');
  const remappedOrder = await lookupOrder(seatB, orderA.id);
  assert(remappedOrder.includes(orderA.id), '原单号应能找回检查单');

  // ---------- 按原甲回执走一次实际冒烟验收下游 ----------
  await readinessContinueWithSmoke(seatB, '3.2.0', orderA.id);
  const transferA = await releaseServiceTransfer(seatB, '甲站');
  const transferAJson = await readJson(transferA);
  assert(transferAJson.smokeId === orderA.id, '甲正式移交件必须指向甲的真实检查');
  assert(transferAJson.project === orderA.project.label, '甲移交件项目名错误');
  assert(transferAJson.delivery.version === '3.2.0', '甲移交件正文必须是 3.2.0');
  assert(transferAJson.transfer === undefined, '正式移交件不应是待放行准备单');
  const claimA = await stationClaimAndActivate(stationD, '甲站', transferA);
  assert(claimA.includes('正在使用 3.2.0'), `甲站启用异常：${claimA}`);
  const noticeA = await readStationNotice(stationD, '甲站');
  assert(noticeA.article.includes('北岭步道开放'), `甲站现行正文错误：${noticeA.article}`);
  log('甲下游', `B 按原甲回执实际接手 3.2.0 服务并放行，站点 D 已领取启用甲站`);

  // ---------- 用 B 自己已通过的乙回执重新办另一站放行 ----------
  // 先切回乙的 3.3.0 值守：重新就绪检查并沿用已通过的乙验收（验收时间不变）。
  const acceptedBTime = await (async () => {
    const page = await seatB.newPage();
    await page.goto('http://127.0.0.1:5173/workbench-backup.html');
    const value = await page.evaluate(id =>
      JSON.parse(localStorage.getItem('release-verify-desk:smoke-accepted') ?? '{}')[id]?.acceptedAt, orderB.id);
    await page.close();
    return value;
  })();
  assert(acceptedBTime, '乙验收时间应已存在');
  await readinessContinueWithSmoke(seatB, '3.3.0', orderB.id);
  const transferB2 = await releaseServiceTransfer(seatB, '乙二站');
  const transferB2Json = await readJson(transferB2);
  assert(transferB2Json.smokeId === orderB.id, '乙移交件必须指向乙的真实检查');
  assert(transferB2Json.project === orderB.project.label, '乙移交件项目名错误');
  assert(transferB2Json.delivery.version === '3.3.0', '乙移交件正文必须是 3.3.0');
  assert(transferB2Json.smokeId !== transferAJson.smokeId, '两件移交不能借用对方检查');
  assert(transferB2Json.delivery.markup !== transferAJson.delivery.markup, '两件移交正文必须不同');
  const acceptedBAfterTime = await (async () => {
    const page = await seatB.newPage();
    await page.goto('http://127.0.0.1:5173/workbench-backup.html');
    const value = await page.evaluate(id =>
      JSON.parse(localStorage.getItem('release-verify-desk:smoke-accepted') ?? '{}')[id]?.acceptedAt, orderB.id);
    await page.close();
    return value;
  })();
  assert(acceptedBAfterTime === acceptedBTime, '乙的原验收时间不应被重新办理改变');
  const claimB2 = await stationClaimAndActivate(stationD, '乙二站', transferB2);
  assert(claimB2.includes('正在使用 3.3.0'), `乙二站启用异常：${claimB2}`);
  log('乙再放行', `乙回执重新放行乙二站，消费自己的目标与原验收时间 ${acceptedBTime}，未借用甲结论`);

  // 两站现行指引并存且各自正确。
  const stationA = await readStationNotice(stationD, '甲站');
  const stationB = await readStationNotice(stationD, '乙站');
  assert(stationA.article.includes('北岭步道开放') && stationB.article.includes('南岭服务上线'),
    '两站现行指引串用');

  // ---------- 刷新后原单号查询 + 重复选入同一份接班材料的幂等性 ----------
  const lookupAfterRefresh = await lookupOrder(seatB, orderA.id);
  assert(lookupAfterRefresh.includes('已验收'), '刷新后甲原单号查询失败');
  const lookupBAfterRefresh = await lookupOrder(seatB, orderB.id);
  assert(lookupBAfterRefresh.includes('已验收'), '刷新后乙原单号查询失败');

  const test2Before = await countModuleRows(seatB, 'test2');
  const sourceBefore = await countModuleRows(seatB, 'source');
  const ordersBefore = await countStoreKeys(seatB, 'release-verify-desk:smoke-orders');
  const acceptedBefore = await countStoreKeys(seatB, 'release-verify-desk:smoke-accepted');
  const serviceBefore = await currentServiceText(seatB);

  await importBackup(seatB, backupFile);
  const test2After = await countModuleRows(seatB, 'test2');
  const sourceAfter = await countModuleRows(seatB, 'source');
  const ordersAfter = await countStoreKeys(seatB, 'release-verify-desk:smoke-orders');
  const acceptedAfter = await countStoreKeys(seatB, 'release-verify-desk:smoke-accepted');
  const serviceAfter = await currentServiceText(seatB);
  assert(test2After === test2Before, `重复导入改变了冒烟项目数：${test2Before}→${test2After}`);
  assert(sourceAfter === sourceBefore, `重复导入改变了资源记录数：${sourceBefore}→${sourceAfter}`);
  assert(ordersAfter === ordersBefore, `重复导入新增了检查单：${ordersBefore}→${ordersAfter}`);
  assert(acceptedAfter === acceptedBefore, `重复导入改变了已验收数：${acceptedBefore}→${acceptedAfter}`);
  assert(serviceAfter === serviceBefore, '重复导入改变了当前值守与验收时间');
  const lookupIdempotentA = await lookupOrder(seatB, orderA.id);
  const lookupIdempotentB = await lookupOrder(seatB, orderB.id);
  assert(lookupIdempotentA.includes('已验收') && lookupIdempotentB.includes('已验收'),
    '重复导入后原单号状态变化');
  log('幂等', '重复选入同一份接班材料，原单号、回执、已签交件与验收时间均未变化');

  // ---------- 没有同号项目的接班设备 E：正常导入并完成实际下游办理 ----------
  const seatE = await newProfile('seat-e');
  // E 先登记若干自有项目，使自己的项目数字编号与 A 的甲项目不同。
  let eProjectId;
  for (const target of ['戊设备自有验证一内容不同', '戊设备自有验证二内容不同']) {
    eProjectId = await registerRow(seatE, 'test2', {
      测试目标: target,
      测试步骤: '1.独立打开读者页 2.核读正文 3.确认本机记录',
      通过标记: '通过',
      稿件标识: target.startsWith('戊设备自有验证一') ? 'TSMK-3001' : 'TSMK-3002',
    });
    await runRowAction(seatE, 'test2', eProjectId, '登记测试');
  }
  assert(eProjectId !== projectAId, `E 的项目编号应与 A 不同（${eProjectId} vs ${projectAId}）`);
  const importE = await importBackup(seatE, backupFile);
  assert(importE.status.includes('接班完成'), `E 导入失败：${importE.status}`);
  // E 没有同号冲突，A 的项目按原编号落地。
  const eLookup = await lookupOrder(seatE, orderA.id);
  assert(eLookup.includes('已验收') || eLookup.includes('待核') || eLookup.includes('已发出'),
    `E 查不到甲检查单实际状态：${eLookup}`);
  // E 用导入的 3.2.0 简报与甲检查单完成一次实际下游办理。
  const eDelivery = await downloadDelivery(seatE, '3.2.0');
  const eReceipt = await checkOrderAndReceipt(checker, orderAFile, eDelivery);
  const eAccept = await acceptSmokeReceipt(seatE, eReceipt);
  assert(eAccept.includes('已验收'), `E 验收甲回执失败：${eAccept}`);
  await readinessContinueWithSmoke(seatE, '3.2.0', orderA.id);
  const eTransfer = await releaseServiceTransfer(seatE, '戊站');
  const eTransferJson = await readJson(eTransfer);
  assert(eTransferJson.smokeId === orderA.id && eTransferJson.delivery.version === '3.2.0',
    'E 的正式移交件指向错误');
  const claimE = await stationClaimAndActivate(stationD, '戊站', eTransfer);
  assert(claimE.includes('正在使用 3.2.0'), `戊站启用异常：${claimE}`);
  log('设备E', '无同号项目的接班设备正常导入，并完成实际验收、放行与站点领取启用');

  return { seatA, seatB, checker, stationD, seatE, backupFile, padding };
}

main().then(async state => {
  console.log('\n==== 业务场景全部通过 ====');
  for (const context of Object.values(state).filter(v => v?._downloads)) await context.close();
  process.exit(0);
}).catch(async error => {
  console.error('\n==== 业务场景失败 ====');
  console.error(error);
  process.exit(1);
});
