import { readDelivery } from './handover-store.js';
import { downloadJSON } from './json-download.js';
import { readableNotices } from './notices.js';
import {
  acceptReceipt, acceptedReceipts, confirmedProjects, createOrder, createReceipt, findOrder,
  holdPendingReceipt, lookupByOrderId, observeMarkup, readOrder, readReceipt, samePublication,
  saveOrder, receiptMatchesOrder, pendingReceipts, removePendingReceipt,
} from './release-smoke-records.js';

const element = id => document.getElementById(`smoke-${id}`);

function setChoices(select, emptyLabel, options) {
  const previous = select.value;
  select.replaceChildren(new Option(emptyLabel, ''), ...options);
  if (options.some(option => option.value === previous)) select.value = previous;
}

function publicNotice(version) {
  return readableNotices().find(notice => notice.version === version);
}

function atSameProject(project) {
  return confirmedProjects().some(candidate => candidate.id === project.id &&
    candidate.label === project.label && candidate.target === project.target && candidate.steps === project.steps);
}

function submit(form, status, action) {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button');
    if (button.disabled) return;
    button.disabled = true;
    status.textContent = '';
    try {
      await action();
    } catch (error) {
      status.textContent = error instanceof SyntaxError ? '选取的文件不是可读取的 JSON。' : error.message;
    } finally {
      button.disabled = false;
    }
  });
}

function coordinator() {
  const projects = element('project');
  const versions = element('version');
  const reader = element('reader');

  function refresh() {
    setChoices(projects, '选择已确认测试', confirmedProjects().map(project =>
      new Option(`${project.label} · ${project.target}`, String(project.id))));
    setChoices(versions, '选择正式简报', readableNotices().map(notice => new Option(notice.version, notice.version)));
    reader.hidden = !versions.value;
    if (versions.value) reader.href = `./release-notice.html?${new URLSearchParams({ version: versions.value })}`;
    element('accepted').replaceChildren(...acceptedReceipts().map(record => {
      const line = document.createElement('li');
      line.textContent = `${record.project} · ${record.version} · ${record.publishedAt} · 实际读到：${record.observedText}`;
      return line;
    }));
    renderPending();
  }

  function renderPending() {
    const list = element('pending');
    list.replaceChildren(...pendingReceipts().map(record => {
      const line = document.createElement('li');
      line.textContent = `${record.id} · ${record.version} · 检查于 ${record.checkedAt} · 待核原因：${record.reason}`;
      const accept = document.createElement('button');
      accept.type = 'button';
      accept.textContent = '核定后当场验收';
      accept.addEventListener('click', async () => {
        const verdict = tryAccept(record.id, record);
        if (!verdict.ok) {
          element('accept-result').textContent = verdict.message;
          return;
        }
        try {
          const accepted = await finalizeAcceptance(verdict.receipt, verdict.order, verdict.notice);
          element('accept-result').textContent = `已验收 ${accepted.project} · ${accepted.version} 的检查回执。`;
        } catch (error) {
          element('accept-result').textContent = error.message;
        }
        refresh();
      });
      const discard = document.createElement('button');
      discard.type = 'button';
      discard.textContent = '退回待核';
      discard.addEventListener('click', () => {
        removePendingReceipt(record.id);
        element('accept-result').textContent = `已退回回执 ${record.id} 的待核登记。`;
        refresh();
      });
      line.append(accept, discard);
      return line;
    }));
  }

  // 完整验收规则；返回 ok=false 时给出原因，供待核箱当场验收复用。
  function validateAcceptance(receipt, order) {
    if (!order || !receiptMatchesOrder(receipt, order)) {
      return { ok: false, reason: '回执与本机发出的检查单不符。' };
    }
    if (!atSameProject(order.project)) return { ok: false, reason: '原测试已变更，请重新发出检查。' };
    const notice = publicNotice(order.version);
    if (!samePublication(notice, order)) return { ok: false, reason: '正式简报已变更，请重新发出检查。' };
    return { ok: true, notice, order };
  }

  async function finalizeAcceptance(receipt, matchedOrder, notice) {
    const expected = await observeMarkup(document.createElement('article'), notice.markup);
    if (receipt.observation.digest !== matchedOrder.digest || expected.digest !== matchedOrder.digest ||
        expected.text !== receipt.observation.text || !expected.text.includes(matchedOrder.expectedText)) {
      throw new Error('回执中的读值与检查单不符。');
    }
    if (!atSameProject(matchedOrder.project) || !samePublication(notice, publicNotice(notice.version))) {
      throw new Error('测试或发布已变更，请重新发出检查。');
    }
    return acceptReceipt(receipt, matchedOrder);
  }

  function tryAccept(id, receiptInput) {
    const receipt = receiptInput ?? (() => { throw new Error('缺少回执。'); })();
    const matchedOrder = findOrder(id);
    const verdict = validateAcceptance(receipt, matchedOrder);
    if (!verdict.ok) return { ok: false, message: verdict.reason };
    return { ok: true, order: matchedOrder, notice: verdict.notice, receipt };
  }

  submit(element('issue'), element('issue-result'), async () => {
    const project = confirmedProjects().find(item => String(item.id) === projects.value);
    const notice = publicNotice(versions.value);
    if (!project || !notice) throw new Error('请重新选择已确认测试与正式简报。');
    const order = await createOrder(project, notice, element('expected').value.trim());
    if (!atSameProject(project) || !samePublication(notice, publicNotice(notice.version))) {
      throw new Error('测试或发布已变更，请重新发出检查。');
    }
    saveOrder(order);
    downloadJSON(order, `smoke-order-${order.id}.json`);
    element('issue-result').textContent = `已发出 ${project.label} 对 ${notice.version} 的检查单。`;
  });

  submit(element('accept'), element('accept-result'), async () => {
    const receipt = readReceipt(await element('receipt-file').files[0].text());
    const order = findOrder(receipt.id);
    const verdict = validateAcceptance(receipt, order);
    if (!verdict.ok) {
      // 接班核对期间迟到、或本机暂未持有对应检查单：先收下待核，不阻断办理。
      holdPendingReceipt(receipt, verdict.reason);
      refresh();
      element('accept-result').textContent = `${verdict.reason} 已收入待核回执箱，核定业务归属后可当场验收。`;
      return;
    }
    const record = await finalizeAcceptance(receipt, verdict.order, verdict.notice);
    refresh();
    element('accept-result').textContent = `已验收 ${record.project} · ${record.version} 的检查回执。`;
  });

  element('lookup').addEventListener('submit', event => {
    event.preventDefault();
    const id = element('lookup-id').value.trim();
    const result = element('lookup-result');
    if (!id) {
      result.textContent = '请输入原检查单号。';
      return;
    }
    const found = lookupByOrderId(id);
    if (found.status === 'accepted') {
      result.textContent = `单号 ${id} 已验收：${found.record.project} · ${found.record.version}，验收时间 ${found.record.acceptedAt}。`;
    } else if (found.status === 'pending') {
      result.textContent = `单号 ${id} 在待核箱中：${found.record.version}，检查于 ${found.record.checkedAt}。`;
    } else if (found.status === 'issued') {
      result.textContent = `单号 ${id} 的检查单已发出，尚未收到回执。`;
    } else {
      result.textContent = `本机查不到单号 ${id}。`;
    }
  });

  window.addEventListener('storage', refresh);
  versions.addEventListener('change', refresh);
  refresh();
}

function checker() {
  element('title').textContent = '发布冒烟检查席';
  element('issue-section').hidden = true;
  element('accept-section').hidden = true;
  element('check-section').hidden = false;

  const checkForm = element('check');
  const result = element('check-result');
  const instructions = element('instructions');
  const reader = element('readback');
  const download = element('download-receipt');
  let receipt;
  let inputRevision = 0;

  function reset() {
    inputRevision++;
    receipt = undefined;
    download.disabled = true;
    reader.replaceChildren();
    instructions.textContent = '';
    result.textContent = '';
  }

  checkForm.addEventListener('change', reset);
  submit(checkForm, result, async () => {
    reset();
    const revision = inputRevision;
    const [orderContent, deliveryContent] = await Promise.all([
      element('order-file').files[0].text(), element('delivery-file').files[0].text(),
    ]);
    if (revision !== inputRevision) return;
    const order = readOrder(orderContent);
    instructions.textContent = `${order.project.label} · ${order.project.target} · ${order.project.steps}`;
    const delivery = readDelivery(deliveryContent);
    if (!samePublication(order, delivery)) throw new Error('这份交件与检查单指定的发布不符。');
    const preview = document.createElement('article');
    const observed = await observeMarkup(preview, delivery.markup);
    if (revision !== inputRevision) return;
    reader.replaceChildren(...preview.childNodes);
    if (observed.digest !== order.digest || !observed.text.includes(order.expectedText)) {
      throw new Error(`读者交件未通过“${order.project.target}”检查。`);
    }
    receipt = createReceipt(order, observed);
    download.disabled = false;
    result.textContent = `${order.project.label} 通过：读到了“${order.expectedText}”。`;
  });

  download.addEventListener('click', () => {
    if (receipt) downloadJSON(receipt, `smoke-receipt-${receipt.id}.json`);
  });
}

if (new URLSearchParams(location.search).get('seat') === 'check') checker();
else coordinator();
