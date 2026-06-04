const form = document.querySelector('#renamer-form');
const folderPath = document.querySelector('#folderPath');
const outputMode = document.querySelector('#outputMode');
const copySubfolder = document.querySelector('#copySubfolder');
const copySubfolderField = document.querySelector('#copySubfolderField');
const preferredTag = document.querySelector('#preferredTag');
const recursive = document.querySelector('#recursive');
const scanButton = document.querySelector('#scanButton');
const applyButton = document.querySelector('#applyButton');
const clearButton = document.querySelector('#clearButton');
const summary = document.querySelector('#summary');
const message = document.querySelector('#message');
const resultsBody = document.querySelector('#resultsBody');

let lastScanHasReadyFiles = false;

function getPayload() {
  return {
    folderPath: folderPath.value,
    outputMode: outputMode.value,
    copySubfolder: copySubfolder.value,
    preferredTag: preferredTag.value,
    recursive: recursive.checked
  };
}

function setBusy(isBusy) {
  scanButton.disabled = isBusy;
  applyButton.disabled = isBusy || !lastScanHasReadyFiles;
  scanButton.textContent = isBusy ? 'Working…' : 'Preview changes';
}

function showMessage(text, isError = false) {
  message.hidden = !text;
  message.textContent = text || '';
  message.classList.toggle('error', isError);
}

function displayPath(value) {
  return value ? `<span class="path">${escapeHtml(value)}</span>` : '—';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"]/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;'
  }[character]));
}

function renderResults(scan) {
  const counts = scan.results.reduce((accumulator, item) => {
    accumulator[item.status] = (accumulator[item.status] || 0) + 1;
    return accumulator;
  }, {});
  lastScanHasReadyFiles = Boolean(counts.ready);
  applyButton.disabled = !lastScanHasReadyFiles;

  const countText = Object.entries(counts)
    .map(([status, count]) => `${count} ${status}`)
    .join(', ') || '0 files';
  summary.textContent = `${scan.results.length} files checked in ${scan.folderPath}. ${countText}.`;

  if (scan.results.length === 0) {
    resultsBody.innerHTML = '<tr><td colspan="5" class="empty">No files found.</td></tr>';
    return;
  }

  resultsBody.innerHTML = scan.results.map((item) => `
    <tr>
      <td><span class="pill ${escapeHtml(item.status)}">${escapeHtml(item.status)}</span>${item.reason ? `<br><small>${escapeHtml(item.reason)}</small>` : ''}</td>
      <td>${escapeHtml(item.fieldId || '—')}</td>
      <td>${displayPath(item.sourcePath)}</td>
      <td>${displayPath(item.destinationPath)}</td>
      <td>${escapeHtml(item.sourceLabel || item.sourceTag || '—')}</td>
    </tr>
  `).join('');
}

async function postJson(url, payload) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

async function scan() {
  showMessage('');
  setBusy(true);
  try {
    const data = await postJson('/api/scan', getPayload());
    renderResults(data);
    showMessage(lastScanHasReadyFiles ? 'Preview complete. Review the table, then apply when ready.' : 'Preview complete, but no files are ready to process.');
  } catch (error) {
    showMessage(error.message, true);
  } finally {
    setBusy(false);
  }
}

outputMode.addEventListener('change', () => {
  copySubfolderField.hidden = outputMode.value === 'rename';
});

scanButton.addEventListener('click', scan);

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  showMessage('');
  setBusy(true);
  try {
    const data = await postJson('/api/apply', getPayload());
    renderResults(data);
    const verb = data.outputMode === 'rename' ? 'renamed' : 'copied';
    showMessage(`Done. Ready files were ${verb}.`);
  } catch (error) {
    showMessage(error.message, true);
  } finally {
    setBusy(false);
  }
});

clearButton.addEventListener('click', () => {
  lastScanHasReadyFiles = false;
  applyButton.disabled = true;
  showMessage('');
  summary.textContent = 'No folder scanned yet.';
  resultsBody.innerHTML = '<tr><td colspan="5" class="empty">Preview results will appear here.</td></tr>';
});
