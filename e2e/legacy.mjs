// 旧版工作台 JSON（{模块: [行]}，原“导出JSON”产物）仍能在全库接班入口导入，
// 且不覆盖本机记录、可重复导入。
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ARTIFACTS, assert, newProfile } from './lib.mjs';
import { countModuleRows, exportBackup, importBackup } from './flows.mjs';

const legacyFile = path.join(ARTIFACTS, 'legacy-workbench-export.json');
const legacyPayload = {
  test2: [
    {
      id: 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      测试目标: '旧备份里的冒烟验证目标内容',
      测试步骤: '1.打开页面 2.核读正文 3.确认结果',
      通过标记: '通过',
      稿件标识: 'TSMK-9001',
      经手编辑: '旧设备',
      登记日期: '2026-12-01',
      备注: '旧格式接班材料',
    },
  ],
  source: [
    {
      id: 1,
      status: '已确认',
      pending: false,
      abnormal: false,
      资源路径: '/dist/legacy/chunk.js',
      哈希指纹: 'a'.repeat(64),
      加载顺序: '1',
      稿件标识: 'SRCE-9001',
      经手编辑: '旧设备',
      登记日期: '2026-12-01',
      备注: '旧格式资源记录',
    },
  ],
};
await writeFile(legacyFile, JSON.stringify(legacyPayload, null, 2));

const seat = await newProfile('legacy-receiver');
const beforeTest2 = await countModuleRows(seat, 'test2');
const beforeSource = await countModuleRows(seat, 'source');

const first = await importBackup(seat, legacyFile);
assert(first.status.includes('旧版 JSON'), `应识别为旧版格式：${first.status}`);
const afterTest2 = await countModuleRows(seat, 'test2');
const afterSource = await countModuleRows(seat, 'source');
assert(afterTest2 === beforeTest2 + 1, `旧备份冒烟记录应追加：${beforeTest2}→${afterTest2}`);
assert(afterSource === beforeSource + 1, `旧备份资源记录应追加：${beforeSource}→${afterSource}`);

// 重复导入同一份旧文件不产生重复行。
const second = await importBackup(seat, legacyFile);
assert(second.status.includes('旧版 JSON'), `二次导入识别异常：${second.status}`);
assert(await countModuleRows(seat, 'test2') === afterTest2, '旧格式重复导入产生了重复冒烟记录');
assert(await countModuleRows(seat, 'source') === afterSource, '旧格式重复导入产生了重复资源记录');

// 旧格式导入后仍可正常导出全库接班材料。
const exported = await exportBackup(seat);
assert(exported.file.endsWith('.ndjson'), '全库导出文件名异常');
console.log('==== 旧版 JSON 兼容导入与幂等检查通过 ====');
await seat.close();
