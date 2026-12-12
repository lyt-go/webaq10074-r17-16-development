import { exportFullBackup, importFullBackup, BACKUP_TYPE } from './workbench-backup.js';
import { logicalWorkbenchKeys } from './workbench-storage.js';

const PREFIX = 'release-verify-desk:';
const exportButton = document.querySelector('#backup-export');
const importButton = document.querySelector('#backup-import');
const fileInput = document.querySelector('#backup-file');
const status = document.querySelector('#backup-status');
const progress = document.querySelector('#backup-progress');
const summary = document.querySelector('#backup-summary');
const reloadButton = document.querySelector('#backup-reload');

function currentSummary() {
  const keys = logicalWorkbenchKeys(PREFIX);
  summary.textContent = `本机现有 ${keys.length} 个工作台台账：${keys.map(key => key.replace(PREFIX, '')).join('、')}。`;
}

function setProgress(text) {
  progress.textContent = text;
}

function download(blob, backupId) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `workbench-full-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.ndjson`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  status.textContent = `全库接班材料已下载（备份编号 ${backupId}）。`;
}

exportButton.addEventListener('click', async () => {
  exportButton.disabled = true;
  importButton.disabled = true;
  status.textContent = '正在分片整理全库台账。';
  const start = performance.now();
  try {
    const { blob, backupId, keyCount } = await exportFullBackup({
      onProgress: ({ done, total, key }) => {
        setProgress(`导出 ${done}/${total}：${key.replace(PREFIX, '')}`);
      },
    });
    download(blob, backupId);
    setProgress(`导出完成，共 ${keyCount} 个台账，用时 ${Math.round(performance.now() - start)} 毫秒。`);
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : '全库导出失败。';
  } finally {
    exportButton.disabled = false;
    importButton.disabled = false;
  }
});

importButton.addEventListener('click', async () => {
  const file = fileInput.files?.[0];
  if (!file) {
    status.textContent = '请先选入接班材料文件。';
    return;
  }
  exportButton.disabled = true;
  importButton.disabled = true;
  reloadButton.hidden = true;
  status.textContent = '正在分片核对并合并接班材料，本机原有办理记录会保留。';
  const start = performance.now();
  try {
    const result = await importFullBackup(file, {
      onProgress: ({ done, total, key }) => {
        setProgress(`导入 ${done}/${total}：${key.replace(PREFIX, '')}`);
      },
    });
    const mode = result.legacy ? '旧版 JSON' : `${BACKUP_TYPE} 第 1 版`;
    status.textContent = `接班完成：按${mode}合并 ${result.stores} 个台账，工作台条目合计 ${result.entryRows} 条，用时 ${Math.round(performance.now() - start)} 毫秒。`;
    reloadButton.hidden = false;
  } catch (error) {
    status.textContent = error instanceof Error ? error.message : '接班导入失败。';
  } finally {
    exportButton.disabled = false;
    importButton.disabled = false;
    currentSummary();
  }
});

reloadButton.addEventListener('click', () => location.reload());
currentSummary();
