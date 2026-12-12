// 原有工作台「导出JSON」与「导出CSV清单」保持可用，且导出内容仍含全部模块记录。
import { newProfile, waitForDownload } from './lib.mjs';

const seat = await newProfile('legacy-button');
const page = await seat.newPage();
await page.goto('http://127.0.0.1:5173/source');
const jsonFile = await waitForDownload(seat, () => page.getByTestId('export-json').click());
const { readFile } = await import('node:fs/promises');
const parsed = JSON.parse(await readFile(jsonFile, 'utf8'));
const modules = Object.keys(parsed);
if (modules.length < 18 || !Array.isArray(parsed.source) || parsed.source.length < 5) {
  throw new Error(`原有 JSON 导出内容异常：模块 ${modules.length} 个`);
}
const csvFile = await waitForDownload(seat, () => page.getByTestId('export-csv').click());
const csv = await readFile(csvFile, 'utf8');
if (!csv.startsWith('﻿') || !csv.includes('资源路径')) {
  throw new Error('原有 CSV 导出内容异常');
}
console.log(`==== 原有导出保持可用：JSON ${modules.length} 模块、CSV 表头正常 ====`);
await seat.close();
