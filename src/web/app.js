// Copyright 2026 Robert G. Patterson.
// SPDX-License-Identifier: MIT

import {
  FORMATS,
  baseName,
  describeFailure,
  diagnosticReport,
  formatBytes,
  isSupportedInputFile,
  outputFileName,
  safeNamePart,
  uniquifyFileNames,
  visibleDiagnostics
} from '__CORE_MODULE_URL__';
import { createZipBlob, supportsCompression } from '__ZIP_MODULE_URL__';
import { createWorkerHost } from '__WORKER_HOST_URL__';
import { normalizeSymbolFonts, readSymbolFonts, saveSymbolFonts } from '__MUS_RESOURCES_URL__';

const ISSUE_URL = 'https://github.com/openmusx/denigma/issues';
const SETTINGS_STORAGE_KEY = 'denigma-online.settings.v1';
const PREVIEW_MODULE_URL = '__PREVIEW_MODULE_URL__';
const canPickSaveFile = 'showSaveFilePicker' in window;
const canPickDirectory = 'showDirectoryPicker' in window;
const canZip = supportsCompression();
const workerHost = createWorkerHost({
  spawn: () => new Worker(new URL('__WORKER_MODULE_URL__', import.meta.url), { type: 'module' }),
  onMessage: handleWorkerMessage,
  readSettings: () => ({ fontOverride, allowDefaults }),
  readInput: async () => ({ fileName: inputFile.name, buffer: await inputFile.arrayBuffer() })
});
workerHost.start();
const elements = Object.fromEntries(Array.from(document.querySelectorAll('[id]'), (element) => [element.id, element]));

let requestId = 0;
let pendingRequest = 0;
let wasmReady = false;
let busy = false;
let inputFile;
let fontOverride;
let allowDefaults = false;
let resourcesBlocked = false;
let legacyInput = false;
let resourceInfo = 'Not used';
try { fontOverride = readSymbolFonts(localStorage); } catch {}
let parts = [];
let scorePageSize;
let outputs = [];
let objectUrls = [];
let diagnostics = [];
let lastConversion;
let activePreview;
let previewSequence = 0;
let previewModulePromise;
let runtime = {
  denigmaVersion: 'unknown',
  denigmaCommit: 'unknown',
  denigmaOnlineCommit: 'unknown',
  buildVersion: 'unknown'
};

function shortCommit(value) {
  return /^[0-9a-f]{8,}$/i.test(value) ? value.slice(0, 7) : value;
}

function setStatus(message, kind = 'info') {
  elements.status.textContent = message;
  elements.status.dataset.kind = kind;
}

function showInputError(message) {
  elements.file.value = '';
  elements.inputError.textContent = message;
  elements.inputError.hidden = false;
  elements.dropZone.classList.add('invalid');
}

function clearInputError() {
  elements.inputError.textContent = '';
  elements.inputError.hidden = true;
  elements.dropZone.classList.remove('invalid');
}

function setBusy(value) {
  busy = value;
  elements.file.disabled = value || !wasmReady;
  elements.convert.disabled = value || !wasmReady || !inputFile || resourcesBlocked || !hasValidSelection();
  elements.symbolFonts.disabled = value || !wasmReady;
  elements.restoreSymbolFonts.disabled = value || !wasmReady || !fontOverride;
  elements.retryResources.disabled = value;
  elements.useDefaults.disabled = value;
  elements.format.disabled = value;
  elements.musicxmlOptions.disabled = value;
  elements.mnxOptions.disabled = value;
  elements.enigmaxmlOptions.disabled = value;
}

function hasValidSelection() {
  if (elements.format.value !== 'musicxml') return true;
  return Boolean(elements.documents.querySelector('input:checked'));
}

function revokeObjectUrls() {
  objectUrls.forEach(URL.revokeObjectURL);
  objectUrls = [];
}

function clearPreview() {
  previewSequence += 1;
  if (activePreview) {
    activePreview.destroy();
    activePreview = undefined;
  }
  elements.previewCanvas.replaceChildren();
  elements.previewStatus.textContent = '';
  elements.previewError.textContent = '';
  elements.previewError.hidden = true;
  elements.printPreview.disabled = true;
  elements.previewScoreLabel.hidden = true;
  elements.previewScore.replaceChildren();
  elements.previewSection.hidden = true;
}

function addPrintPageRule(pageSize) {
  const width = Number(pageSize?.widthMm);
  const height = Number(pageSize?.heightMm);
  if (!(Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)) return () => {};
  try {
    const sheet = Array.from(document.styleSheets).find((candidate) => candidate.href?.startsWith(location.origin));
    if (!sheet) return () => {};
    const index = sheet.cssRules.length;
    sheet.insertRule(`@page { size: ${width}mm ${height}mm; margin: 0; }`, index);
    return () => sheet.deleteRule(index);
  } catch {
    return () => {};
  }
}

function clearOutputs() {
  clearPreview();
  revokeObjectUrls();
  outputs = [];
  diagnostics = [];
  lastConversion = undefined;
  elements.results.hidden = true;
  elements.outputList.replaceChildren();
  elements.diagnostics.replaceChildren();
  elements.failureActions.hidden = true;
  elements.copyReport.hidden = true;
}

function selectedFormat() {
  return FORMATS[elements.format.value];
}

function showFormatOptions() {
  const format = elements.format.value;
  elements.musicxmlOptions.hidden = format !== 'musicxml';
  elements.mnxOptions.hidden = format !== 'mnx';
  elements.enigmaxmlOptions.hidden = format !== 'enigmaxml';
  setBusy(busy);
}

function settingsSnapshot() {
  return {
    format: elements.format.value,
    musicxmlTempo: elements.musicxmlTempo.checked,
    musicxmlAllFonts: elements.musicxmlAllFonts.checked,
    musicxmlFinaleRestPosition: elements.musicxmlFinaleRestPosition.checked,
    musicxmlDropUnknownArticulations: elements.musicxmlDropUnknownArticulations.checked,
    musicxmlCueLayer: elements.musicxmlCueLayer.value,
    musicxmlPitchDisplay: elements.musicxmlPitchDisplay.value,
    mnxTempo: elements.mnxTempo.checked,
    mnxPretty: elements.mnxPretty.checked,
    mnxValidate: elements.mnxValidate.checked,
    mnxCueLayer: elements.mnxCueLayer.value
  };
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settingsSnapshot()));
  } catch {
    // Storage may be disabled or unavailable in private/embedded contexts.
  }
}

function restoreSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_STORAGE_KEY) || 'null');
    if (!saved || typeof saved !== 'object') return;
    if (Object.hasOwn(FORMATS, saved.format)) elements.format.value = saved.format;
    for (const id of ['musicxmlTempo', 'musicxmlAllFonts', 'musicxmlFinaleRestPosition',
      'musicxmlDropUnknownArticulations', 'mnxTempo', 'mnxPretty', 'mnxValidate']) {
      if (typeof saved[id] === 'boolean') elements[id].checked = saved[id];
    }
    for (const id of ['musicxmlCueLayer', 'musicxmlPitchDisplay', 'mnxCueLayer']) {
      if (typeof saved[id] === 'string' && Array.from(elements[id].options, (option) => option.value).includes(saved[id])) {
        elements[id].value = saved[id];
      }
    }
  } catch {
    // Ignore malformed or unavailable storage and retain the HTML defaults.
  }
}

function makePartControl(part) {
  const label = document.createElement('label');
  label.className = 'check-row';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.name = 'document';
  input.value = String(part.outputIndex);
  input.checked = true;
  const text = document.createElement('span');
  text.textContent = part.name;
  label.append(input, text);
  return label;
}

function updateDocumentControls() {
  const inputs = Array.from(elements.documents.querySelectorAll('input[name="document"]'));
  elements.selectAllDocuments.disabled = inputs.every((input) => input.checked);
  elements.selectNoDocuments.disabled = inputs.every((input) => !input.checked);
}

function setDocumentSelection(checked) {
  for (const input of elements.documents.querySelectorAll('input[name="document"]')) {
    input.checked = checked;
  }
  updateDocumentControls();
  setBusy(busy);
}

function renderParts() {
  elements.linkedParts.replaceChildren(...parts.map(makePartControl));
  elements.noParts.hidden = parts.length !== 0;
  updateDocumentControls();
}

function renderDiagnostics(items) {
  const visibleItems = visibleDiagnostics(items);
  elements.diagnostics.replaceChildren();
  if (!visibleItems.length) {
    elements.diagnosticsSection.hidden = true;
    return;
  }
  elements.diagnosticsSection.hidden = false;
  for (const item of visibleItems) {
    const row = document.createElement('li');
    row.className = `diagnostic diagnostic-${item.severity}`;
    const severity = document.createElement('strong');
    severity.textContent = `${item.severity}: `;
    row.append(severity, document.createTextNode(item.message));
    elements.diagnostics.append(row);
  }
}

function conversionOptions() {
  const formatKey = elements.format.value;
  const cueSelect = formatKey === 'musicxml' ? elements.musicxmlCueLayer : elements.mnxCueLayer;
  return {
    format: FORMATS[formatKey].id,
    includeTempo: formatKey === 'musicxml' ? elements.musicxmlTempo.checked : elements.mnxTempo.checked,
    allFontsAvailable: formatKey === 'musicxml' && elements.musicxmlAllFonts.checked,
    useFinaleRestPosition: formatKey === 'musicxml' && elements.musicxmlFinaleRestPosition.checked,
    dropUnknownArticulations: formatKey === 'musicxml' && elements.musicxmlDropUnknownArticulations.checked,
    pitchDisplayMode: formatKey === 'musicxml' ? Number(elements.musicxmlPitchDisplay.value || 0) : 0,
    indentSpaces: formatKey === 'mnx' && elements.mnxPretty.checked ? 2 : -1,
    validate: formatKey === 'mnx' && elements.mnxValidate.checked,
    cueLayer: Number(cueSelect?.value || 0),
    selectedOutputs: formatKey === 'musicxml'
      ? Array.from(elements.documents.querySelectorAll('input:checked'), (input) => Number(input.value))
      : []
  };
}

function reportOptions(options) {
  const formatKey = elements.format.value;
  if (formatKey === 'enigmaxml') return { 'Export options': 'None' };
  const result = {
    'Include playback tempo changes': options.includeTempo,
    'Cue layer': options.cueLayer || 'Automatic'
  };
  if (formatKey === 'musicxml') {
    result['All source fonts are available'] = options.allFontsAvailable;
    result['Use Finale rest positions'] = options.useFinaleRestPosition;
    result['Leave out unrecognized articulations'] = options.dropUnknownArticulations;
    result['Pitch display'] = ['Preserve source setting', 'Written pitch', 'Concert pitch'][options.pitchDisplayMode];
    result.Documents = options.selectedOutputs.join(', ');
  }
  if (formatKey === 'mnx') {
    result['Pretty-print JSON'] = options.indentSpaces >= 0;
    result['Validate MNX output'] = options.validate;
  }
  return result;
}

async function saveOutput(output) {
  try {
    const format = selectedFormat();
    const handle = await window.showSaveFilePicker({
      id: `denigma-${elements.format.value}`,
      suggestedName: output.name,
      types: [{ description: format.label, accept: { [format.mime]: [`.${format.extension}`] } }]
    });
    const writable = await handle.createWritable();
    await writable.write(output.blob);
    await writable.close();
    setStatus(`Saved ${output.name}.`, 'success');
  } catch (error) {
    if (error?.name === 'AbortError') return;
    setStatus(`Could not save ${output.name}: ${error.message || error}`, 'warning');
  }
}

function showPreviewError(error, action = 'Preview') {
  elements.previewError.textContent = `${action} failed: ${error.message || error}`;
  elements.previewError.hidden = false;
  // A failed print leaves the preview itself intact.
  if (action === 'Preview') elements.previewStatus.textContent = '';
}

function showPreviewScores(preview) {
  if (!(preview.scores?.length > 1)) return;
  elements.previewScore.replaceChildren(...preview.scores.map(({ index, name }) => new Option(name || `Score ${index + 1}`, String(index))));
  elements.previewScore.value = String(preview.scoreIndex);
  elements.previewScoreLabel.hidden = false;
}

async function previewOutput(output, button) {
  clearPreview();
  const sequence = previewSequence;
  const isMnx = output.formatKey === 'mnx';
  elements.previewHeading.textContent = `Score preview · ${output.name}`;
  elements.previewGuidanceFormat.textContent = FORMATS[output.formatKey].label.replace(/ \(.*\)$/, '');
  elements.previewLicenseOsmd.hidden = isMnx;
  elements.previewLicenseViritura.hidden = !isMnx;
  elements.previewStatus.textContent = 'Rendering preview…';
  elements.previewSection.hidden = false;
  button.disabled = true;
  button.textContent = 'Rendering…';
  try {
    previewModulePromise ||= import(new URL(PREVIEW_MODULE_URL, import.meta.url).href);
    const { renderMnxPreview, renderMusicXmlPreview } = await previewModulePromise;
    const preview = isMnx
      ? await renderMnxPreview(elements.previewCanvas, output.blob, [
        { name: elements.scoreName.textContent, pageSize: scorePageSize },
        ...parts.map(({ name, pageSize }) => ({ name, pageSize }))
      ], {
        onError(error) {
          if (sequence === previewSequence) showPreviewError(error);
        }
      })
      : await renderMusicXmlPreview(elements.previewCanvas, output.blob, output.pageSize);
    if (sequence !== previewSequence) {
      preview.destroy();
      return;
    }
    activePreview = preview;
    showPreviewScores(preview);
    elements.printPreview.disabled = false;
    elements.previewStatus.textContent = 'Preview ready.';
    elements.previewSection.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    if (sequence !== previewSequence) return;
    showPreviewError(error);
  } finally {
    if (button.isConnected) {
      button.disabled = false;
      button.textContent = 'Preview';
    }
  }
}

function renderOutputs(rawOutputs) {
  revokeObjectUrls();
  const formatKey = elements.format.value;
  const format = selectedFormat();
  const named = rawOutputs.map((output, index) => ({
    name: outputFileName(inputFile.name, formatKey, output.suggestedName, index, rawOutputs.length),
    formatKey,
    data: output.data,
    pageSize: output.outputIndex === 0
      ? scorePageSize
      : parts.find((part) => part.outputIndex === output.outputIndex)?.pageSize
  }));
  outputs = uniquifyFileNames(named).map((output) => {
    const blob = new Blob([output.data], { type: format.mime });
    const url = URL.createObjectURL(blob);
    objectUrls.push(url);
    return { ...output, blob, url };
  });

  elements.outputList.replaceChildren();
  outputs.forEach((output) => {
    const item = document.createElement('li');
    const info = document.createElement('span');
    const link = document.createElement('a');
    link.className = 'output-name';
    link.href = output.url;
    link.download = output.name;
    link.textContent = output.name;
    info.append(link, document.createTextNode(` · ${formatBytes(output.data.byteLength)}`));
    item.append(info);
    const itemActions = document.createElement('div');
    itemActions.className = 'output-item-actions';
    if (formatKey === 'musicxml' || formatKey === 'mnx') {
      const preview = document.createElement('button');
      preview.type = 'button';
      preview.className = 'secondary small';
      preview.textContent = 'Preview';
      preview.addEventListener('click', () => previewOutput(output, preview));
      itemActions.append(preview);
    }
    if (canPickSaveFile) {
      const save = document.createElement('button');
      save.type = 'button';
      save.className = 'secondary small';
      save.textContent = 'Save as…';
      save.addEventListener('click', () => saveOutput(output));
      itemActions.append(save);
    }
    if (itemActions.childElementCount) item.append(itemActions);
    elements.outputList.append(item);
  });
  elements.downloadZip.hidden = !canZip || outputs.length < 2;
  elements.saveAll.hidden = !canPickDirectory || outputs.length < 2;
}

async function loadFile(file, useReaderDefaults = false) {
  allowDefaults = useReaderDefaults;
  resourcesBlocked = false;
  resourceInfo = 'Not used';
  elements.resourceFailure.hidden = true;
  setLegacyInput(false);
  elements.scoreName.textContent = 'Score';
  if (!isSupportedInputFile(file)) {
    clearOutputs();
    inputFile = undefined;
    parts = [];
    scorePageSize = undefined;
    renderParts();
    elements.inputSummary.hidden = true;
    const message = 'Choose a Finale file.';
    showInputError(message);
    setStatus('');
    setBusy(false);
    return;
  }
  clearInputError();
  clearOutputs();
  inputFile = file;
  parts = [];
  scorePageSize = undefined;
  renderParts();
  elements.inputName.textContent = file.name;
  elements.inputMeta.textContent = formatBytes(file.size);
  elements.inputSummary.hidden = false;
  setBusy(true);
  setStatus(`Reading ${file.name}…`);
  const buffer = await file.arrayBuffer();
  pendingRequest = ++requestId;
  await workerHost.send({ type: 'inspect', requestId: pendingRequest }, { fileName: file.name, buffer });
}

function handleFailure(message, returnedDiagnostics = []) {
  diagnostics = returnedDiagnostics.length ? returnedDiagnostics : [{ severity: 'error', message }];
  renderDiagnostics(diagnostics);
  elements.results.hidden = false;
  elements.failureActions.hidden = false;
  elements.copyReport.hidden = false;
  setStatus(message, 'error');
  setBusy(false);
}

function handleWorkerMessage(data) {
  if (data.type === 'ready') {
    runtime = data;
    wasmReady = true;
    elements.version.textContent = `Denigma ${data.denigmaVersion} · commit ${shortCommit(data.denigmaCommit)}`;
    setStatus('Ready. Choose a Finale file.');
    setBusy(false);
    return;
  }
  if (data.type === 'load-error') {
    handleFailure(`Unable to load Denigma WebAssembly: ${data.message}`);
    elements.file.disabled = true;
    return;
  }
  if (data.requestId && data.requestId !== pendingRequest) return;
  if (data.type === 'input-kind') {
    setLegacyInput(data.legacyInput);
    if (data.legacyInput) setStatus('Reading the legacy score…');
    return;
  }
  if (data.type === 'resources-unavailable') {
    resourcesBlocked = true;
    resourceInfo = 'Support files unavailable';
    elements.resourceError.textContent = `Unable to prepare legacy conversion: ${data.message}`;
    elements.resourceFailure.hidden = false;
    setStatus('Legacy conversion could not be prepared. Retry or continue with reader defaults.', 'warning');
    setBusy(false);
    return;
  }
  if (data.resourceInfo) resourceInfo = data.resourceInfo;
  if (data.type === 'worker-error') {
    handleFailure(`Conversion failed: ${describeFailure(data.message)}`);
    return;
  }
  if (Array.isArray(data.diagnostics)) {
    data.diagnostics = data.diagnostics.map((item) => ({ ...item, message: describeFailure(item.message) }));
  }
  if (data.type === 'inspected') {
    diagnostics = resourceDiagnostics(data.diagnostics);
    if (!data.success) {
      inputFile = undefined;
      elements.inputSummary.hidden = true;
      showInputError('The selected file could not be read. Check that it is a valid Finale file.');
      handleFailure('The selected file could not be read.', data.diagnostics);
      return;
    }
    elements.scoreName.textContent = data.scoreName || 'Score';
    scorePageSize = data.scorePageSize;
    parts = data.parts;
    renderParts();
    renderDiagnostics(diagnostics);
    if (visibleDiagnostics(diagnostics).length) elements.results.hidden = false;
    setStatus(`${elements.inputName.textContent} is ready. Choose a format and convert.`);
    setBusy(false);
    return;
  }
  if (data.type === 'converted') {
    diagnostics = resourceDiagnostics(data.diagnostics);
    renderDiagnostics(diagnostics);
    elements.results.hidden = false;
    if (!data.success || data.outputs.length === 0) {
      handleFailure('Conversion failed. Review the diagnostics below.', diagnostics);
      return;
    }
    renderOutputs(data.outputs);
    elements.failureActions.hidden = true;
    elements.copyReport.hidden = false;
    const warningCount = diagnostics.filter((item) => item.severity === 'warning').length;
    setStatus(`Conversion complete: ${data.outputs.length} file${data.outputs.length === 1 ? '' : 's'} generated${warningCount ? ` with ${warningCount} warning${warningCount === 1 ? '' : 's'}` : ''}.`, warningCount ? 'warning' : 'success');
    setBusy(false);
  }
}

function setLegacyInput(value) {
  legacyInput = value;
  elements.format.querySelector('option[value="enigmaxml"]').disabled = value;
  elements.legacyFormatHint.hidden = !value;
  if (value && elements.format.value === 'enigmaxml') elements.format.value = 'musicxml';
  showFormatOptions();
}

function resourceDiagnostics(items) {
  return legacyInput && allowDefaults
    ? [{ severity: 'warning', message: `Legacy conversion is using reader defaults; playback, percussion, and text fidelity may be reduced. ${resourceInfo}.` }, ...items]
    : items;
}

function showSymbolFontsStatus(note = '') {
  elements.symbolFontsStatus.textContent = `${fontOverride ? `Using custom symbol font list: ${fontOverride.name}.` : 'Using the default symbol font list.'}${note ? ` ${note}` : ''}`;
  setBusy(busy);
}

async function changeSymbolFonts(override) {
  fontOverride = override;
  let note = '';
  try { saveSymbolFonts(localStorage, override); }
  catch { note = 'This change could not be saved and applies only to this session.'; }
  showSymbolFontsStatus(note);
  if (inputFile && legacyInput) await loadFile(inputFile, allowDefaults);
}

showSymbolFontsStatus();
elements.symbolFonts.addEventListener('change', async () => {
  const file = elements.symbolFonts.files?.[0];
  if (!file || busy) return;
  let reinspecting = false;
  setBusy(true);
  try {
    if (file.size > 1024 * 1024) throw new Error('The symbol font list must be smaller than 1 MiB.');
    const bytes = normalizeSymbolFonts(await file.arrayBuffer());
    reinspecting = Boolean(inputFile && legacyInput);
    await changeSymbolFonts({ name: file.name, bytes });
  } catch (error) {
    reinspecting = false;
    showSymbolFontsStatus(`Unable to use that file: ${error.message || error}`);
    setBusy(false);
  } finally {
    elements.symbolFonts.value = '';
    if (!reinspecting) setBusy(false);
  }
});
elements.restoreSymbolFonts.addEventListener('click', () => {
  changeSymbolFonts(undefined).catch((error) => handleFailure(error.message || String(error)));
});
for (const [button, defaults] of [[elements.retryResources, false], [elements.useDefaults, true]]) {
  button.addEventListener('click', () => {
    if (inputFile && !busy) loadFile(inputFile, defaults).catch((error) => handleFailure(error.message || String(error)));
  });
}

elements.file.addEventListener('change', () => {
  const file = elements.file.files?.[0];
  if (file) loadFile(file).catch((error) => {
    inputFile = undefined;
    elements.inputSummary.hidden = true;
    showInputError(`Unable to read the file: ${error.message || error}`);
    handleFailure(`Unable to read the file: ${error.message || error}`);
  });
});

elements.dropZone.addEventListener('dragover', (event) => {
  event.preventDefault();
  if (!busy && wasmReady) elements.dropZone.classList.add('dragging');
});

elements.dropZone.addEventListener('dragleave', () => elements.dropZone.classList.remove('dragging'));
elements.dropZone.addEventListener('drop', (event) => {
  event.preventDefault();
  elements.dropZone.classList.remove('dragging');
  if (busy || !wasmReady) return;
  const file = event.dataTransfer?.files?.[0];
  if (file) loadFile(file).catch((error) => {
    inputFile = undefined;
    elements.inputSummary.hidden = true;
    showInputError(`Unable to read the file: ${error.message || error}`);
    handleFailure(`Unable to read the file: ${error.message || error}`);
  });
});

elements.format.addEventListener('change', () => {
  clearOutputs();
  showFormatOptions();
  saveSettings();
});
elements.musicxmlOptions.addEventListener('change', saveSettings);
elements.mnxOptions.addEventListener('change', saveSettings);

elements.documents.addEventListener('change', ({ target }) => {
  if (!target.matches('input[name="document"]')) return;
  updateDocumentControls();
  setBusy(busy);
});
elements.selectAllDocuments.addEventListener('click', () => setDocumentSelection(true));
elements.selectNoDocuments.addEventListener('click', () => setDocumentSelection(false));

elements.convert.addEventListener('click', () => {
  clearOutputs();
  const options = conversionOptions();
  if (elements.format.value === 'musicxml' && options.selectedOutputs.length === 0) {
    setStatus('Select the score or at least one linked part.', 'error');
    return;
  }
  setBusy(true);
  lastConversion = { formatKey: elements.format.value, options, reportOptions: reportOptions(options) };
  setStatus(`Converting to ${selectedFormat().label}…`);
  pendingRequest = ++requestId;
  workerHost.send({ type: 'convert', requestId: pendingRequest, options })
    .catch((error) => handleFailure(`Unable to read the file: ${error.message || error}`));
});

elements.downloadZip.addEventListener('click', async () => {
  elements.downloadZip.disabled = true;
  setStatus('Preparing archive…');
  try {
    const name = `${safeNamePart(baseName(inputFile.name))}.zip`;
    const blob = await createZipBlob(outputs.map((output) => ({ name: output.name, data: output.data })));
    const url = URL.createObjectURL(blob);
    objectUrls.push(url);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setStatus(`Downloaded ${name} (${formatBytes(blob.size)}).`, 'success');
  } catch (error) {
    setStatus(`Could not build the archive: ${error.message || error}`, 'warning');
  } finally {
    elements.downloadZip.disabled = false;
  }
});

elements.saveAll.addEventListener('click', async () => {
  let saved = 0;
  try {
    const directory = await window.showDirectoryPicker({ id: 'denigma-outputs', mode: 'readwrite' });
    for (const output of outputs) {
      const handle = await directory.getFileHandle(output.name, { create: true });
      const writable = await handle.createWritable();
      await writable.write(output.blob);
      await writable.close();
      saved += 1;
    }
    setStatus(`Saved ${saved} files.`, 'success');
  } catch (error) {
    if (error?.name === 'AbortError') return;
    setStatus(`Saved ${saved} of ${outputs.length} files; ${error.message || error}`, 'warning');
  }
});

elements.copyReport.addEventListener('click', async () => {
  const snapshot = lastConversion || {
    formatKey: elements.format.value,
    options: conversionOptions(),
    reportOptions: reportOptions(conversionOptions())
  };
  const report = diagnosticReport({
    ...runtime,
    format: FORMATS[snapshot.formatKey].label,
    options: { ...snapshot.reportOptions, legacyResources: resourceInfo },
    diagnostics
  });
  try {
    await navigator.clipboard.writeText(report);
    elements.copyReport.textContent = 'Copied';
    window.setTimeout(() => { elements.copyReport.textContent = 'Copy diagnostic report'; }, 1500);
  } catch {
    window.prompt('Copy this diagnostic report:', report);
  }
});

elements.closePreview.addEventListener('click', clearPreview);
elements.previewScore.addEventListener('change', () => {
  elements.previewError.hidden = true;
  activePreview?.setScoreIndex?.(Number(elements.previewScore.value));
});
elements.printPreview.addEventListener('click', async () => {
  const preview = activePreview;
  if (!preview) return;
  let removePrintPages = () => {};
  if (preview.preparePrint) {
    elements.printPreview.disabled = true;
    try {
      removePrintPages = await preview.preparePrint();
    } catch (error) {
      if (preview === activePreview) showPreviewError(error, 'Printing');
      return;
    } finally {
      if (preview === activePreview) elements.printPreview.disabled = false;
    }
    if (preview !== activePreview) {
      removePrintPages();
      return;
    }
  }
  const removePageRule = addPrintPageRule(preview.pageSize);
  window.addEventListener('afterprint', () => {
    removePageRule();
    removePrintPages();
  }, { once: true });
  window.print();
});

// Hint bubbles show on hover/focus via CSS; Escape dismisses one opened by keyboard.
document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape') return;
  const toggle = document.activeElement;
  if (toggle instanceof HTMLElement && toggle.classList.contains('hint-toggle')) toggle.blur();
});

elements.reportIssue.href = ISSUE_URL;
elements.failureIssue.href = ISSUE_URL;
elements.aboutIssue.href = ISSUE_URL;
window.addEventListener('pagehide', revokeObjectUrls);
restoreSettings();
showFormatOptions();
setBusy(false);
