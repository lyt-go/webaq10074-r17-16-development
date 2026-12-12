import { chromium } from 'playwright';
import { mkdir, readFile, readdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

export const BASE = 'http://127.0.0.1:5173';
export const PROFILES = '/workspace/e2e/profiles';
export const ARTIFACTS = '/workspace/e2e/artifacts';
const BROWSER_PATH = '/tmp/s11-tool-cache/playwright/chromium-1259/chrome-linux-arm64/chrome';

let browser;

export async function openBrowser() {
  browser = await chromium.launchPersistentContext(PROFILES, {
    headless: true,
    executablePath: BROWSER_PATH,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    viewport: { width: 1280, height: 900 },
  });
  return browser;
}

export async function closeBrowser() {
  await browser?.close();
}

// 每个席位用互不共享的用户资料目录，模拟新设备/独立检查席/独立站点。
export async function newProfile(name, { throttle = 1 } = {}) {
  const dir = path.join(PROFILES, name);
  await rm(dir, { recursive: true, force: true });
  await mkdir(dir, { recursive: true });
  const downloads = path.join(ARTIFACTS, name, 'downloads');
  await mkdir(downloads, { recursive: true });
  const context = await chromium.launchPersistentContext(dir, {
    headless: true,
    executablePath: BROWSER_PATH,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    viewport: { width: 1280, height: 900 },
    acceptDownloads: true,
  });
  context.setDefaultTimeout(20000);
  context.setDefaultNavigationTimeout(20000);
  if (throttle > 1) {
    const session = await context.newCDPSession(context.pages()[0] ?? await context.newPage());
    await session.send('Emulation.setCPUThrottlingRate', { rate: throttle });
    await session.detach();
  }
  context._downloads = downloads;
  return context;
}

export function pageOf(context, route) {
  return context.newPage().then(async page => {
    await page.goto(BASE + route);
    return page;
  });
}

// 安装主线程长任务记录器。返回读取/清空函数。
export async function installLongTaskProbe(page) {
  await page.evaluate(() => {
    window.__longTasks = [];
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) {
        window.__longTasks.push({ name: entry.name, duration: entry.duration, startTime: entry.startTime });
      }
    });
    observer.observe({ entryTypes: ['longtask'], buffered: true });
  });
  return {
    async drain() {
      const tasks = await page.evaluate(() => window.__longTasks.splice(0, window.__longTasks.length));
      return tasks;
    },
    async read() {
      return page.evaluate(() => [...window.__longTasks]);
    },
  };
}

export async function waitForDownload(context, action) {
  const [download] = await Promise.all([
    context.waitForEvent('download', { timeout: 30000 }),
    action(),
  ]);
  const target = path.join(context._downloads, download.suggestedFilename());
  await download.saveAs(target);
  return target;
}

export async function latestDownload(context) {
  const files = (await readdir(context._downloads)).filter(f => !f.endsWith('.crdownload'));
  files.sort((a, b) => a.localeCompare(b));
  return path.join(context._downloads, files.at(-1));
}

export async function setUpload(page, selector, filePath) {
  await page.setInputFiles(selector, filePath);
}

export async function setUploadDirectory(page, selector, dirPath) {
  // webkitdirectory 输入：Playwright 支持直接传入目录路径，
  // 浏览器给出的 webkitRelativePath 与真实选择目录一致。
  await page.setInputFiles(selector, dirPath);
}

export async function getStorage(context, key) {
  const page = context.pages()[0] ?? await context.newPage();
  return page.evaluate(k => {
    const raw = localStorage.getItem(k);
    return raw ? JSON.parse(raw) : null;
  }, key);
}

export async function setStorage(context, key, value) {
  const page = context.pages()[0] ?? await context.newPage();
  await page.goto(BASE + '/workbench-backup.html');
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [key, JSON.stringify(value)]);
}

export async function saveText(name, fileName, content) {
  const dir = path.join(ARTIFACTS, name);
  await mkdir(dir, { recursive: true });
  const target = path.join(dir, fileName);
  await writeFile(target, content);
  return target;
}

export function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
}

export function summarizeTasks(tasks) {
  if (!tasks.length) return { count: 0, max: 0, over100: 0 };
  const durations = tasks.map(t => t.duration);
  return {
    count: tasks.length,
    max: Math.round(Math.max(...durations) * 10) / 10,
    over100: durations.filter(d => d > 100).length,
  };
}
