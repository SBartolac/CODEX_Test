import fs from 'node:fs/promises';
import path from 'node:path';

const DEFAULT_FIELD_TAGS = [
  { tag: 'x300a00c2', label: 'Beam Name (300A,00C2)' },
  { tag: 'x3002000c', label: 'RT Image Name (3002,000C)' },
  { tag: 'x300a00b2', label: 'Treatment Machine Name (300A,00B2)' },
  { tag: 'x300a00c0', label: 'Beam Number (300A,00C0)' },
  { tag: 'x00081030', label: 'Study Description (0008,1030)' },
  { tag: 'x0008103e', label: 'Series Description (0008,103E)' }
];

const DICOM_PREAMBLE_OFFSET = 128;
const DICOM_PREFIX = 'DICM';

export function normalizeDicomTag(tag) {
  const cleaned = String(tag ?? '').trim().replace(/[(),\s]/g, '').toLowerCase();
  if (/^x[0-9a-f]{8}$/.test(cleaned)) return cleaned;
  if (/^[0-9a-f]{8}$/.test(cleaned)) return `x${cleaned}`;
  return null;
}

export function sanitizeFileStem(value) {
  return String(value ?? '')
    .trim()
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+/, '')
    .replace(/[._-]+$/, '')
    .slice(0, 120);
}

export function looksLikeDicom(buffer, fileName = '') {
  if (buffer.length >= DICOM_PREAMBLE_OFFSET + DICOM_PREFIX.length) {
    const prefix = buffer.subarray(DICOM_PREAMBLE_OFFSET, DICOM_PREAMBLE_OFFSET + DICOM_PREFIX.length).toString('ascii');
    if (prefix === DICOM_PREFIX) return true;
  }
  return /\.dcm$/i.test(fileName);
}

const LONG_VALUE_VRS = new Set(['OB', 'OD', 'OF', 'OL', 'OV', 'OW', 'SQ', 'SV', 'UC', 'UR', 'UT', 'UN', 'UV']);
const TEXT_VRS = new Set(['AE', 'AS', 'CS', 'DA', 'DS', 'DT', 'IS', 'LO', 'LT', 'PN', 'SH', 'ST', 'TM', 'UC', 'UI', 'UR', 'UT']);
const NUMERIC_VRS = new Set(['FL', 'FD', 'SL', 'SS', 'UL', 'US']);
const ITEM_TAG = 'xfffee000';
const ITEM_DELIMITATION_TAG = 'xfffee00d';
const SEQUENCE_DELIMITATION_TAG = 'xfffee0dd';
const KNOWN_SEQUENCE_TAGS = new Set([
  'x300a00b0', // Beam Sequence
  'x300a0111', // Control Point Sequence
  'x300c0004', // Referenced Beam Sequence
  'x3002000d' // RT Image SID sequence in some exports
]);

function tagAt(buffer, offset) {
  const group = buffer.readUInt16LE(offset).toString(16).padStart(4, '0');
  const element = buffer.readUInt16LE(offset + 2).toString(16).padStart(4, '0');
  return `x${group}${element}`;
}

function isLikelyVr(buffer, offset) {
  if (offset + 1 >= buffer.length) return false;
  const first = buffer[offset];
  const second = buffer[offset + 1];
  return first >= 0x41 && first <= 0x5a && second >= 0x41 && second <= 0x5a;
}

function valueToText(buffer, vr) {
  const trimmed = buffer.toString('utf8').replace(/\0/g, '').trim();
  if (trimmed && (!vr || TEXT_VRS.has(vr))) return trimmed;

  if (!vr || buffer.length === 0) return null;
  if (!NUMERIC_VRS.has(vr)) return null;

  const values = [];
  for (let offset = 0; offset < buffer.length;) {
    if (vr === 'US' && offset + 2 <= buffer.length) {
      values.push(buffer.readUInt16LE(offset));
      offset += 2;
    } else if (vr === 'SS' && offset + 2 <= buffer.length) {
      values.push(buffer.readInt16LE(offset));
      offset += 2;
    } else if (vr === 'UL' && offset + 4 <= buffer.length) {
      values.push(buffer.readUInt32LE(offset));
      offset += 4;
    } else if (vr === 'SL' && offset + 4 <= buffer.length) {
      values.push(buffer.readInt32LE(offset));
      offset += 4;
    } else if (vr === 'FL' && offset + 4 <= buffer.length) {
      values.push(buffer.readFloatLE(offset));
      offset += 4;
    } else if (vr === 'FD' && offset + 8 <= buffer.length) {
      values.push(buffer.readDoubleLE(offset));
      offset += 8;
    } else {
      break;
    }
  }
  return values.length > 0 ? values.join('\\') : null;
}

function readElementHeader(buffer, offset, explicitVr) {
  if (offset + 8 > buffer.length) return null;

  const tag = tagAt(buffer, offset);
  if (tag === ITEM_DELIMITATION_TAG || tag === SEQUENCE_DELIMITATION_TAG) {
    return { tag, vr: null, valueOffset: offset + 8, valueLength: 0, nextOffset: offset + 8 };
  }

  if (explicitVr && isLikelyVr(buffer, offset + 4)) {
    const vr = buffer.toString('ascii', offset + 4, offset + 6);
    if (LONG_VALUE_VRS.has(vr)) {
      if (offset + 12 > buffer.length) return null;
      const valueLength = buffer.readUInt32LE(offset + 8);
      return { tag, vr, valueOffset: offset + 12, valueLength, nextOffset: offset + 12 + valueLength };
    }
    const valueLength = buffer.readUInt16LE(offset + 6);
    return { tag, vr, valueOffset: offset + 8, valueLength, nextOffset: offset + 8 + valueLength };
  }

  const valueLength = buffer.readUInt32LE(offset + 4);
  return { tag, vr: null, valueOffset: offset + 8, valueLength, nextOffset: offset + 8 + valueLength };
}

function collectValues(buffer, wantedTag, options = {}, values = []) {
  const explicitVr = options.explicitVr ?? true;
  const stopAt = options.stopAt ?? buffer.length;
  let offset = options.offset ?? (looksLikeDicom(buffer) ? 132 : 0);

  while (offset + 8 <= stopAt && offset + 8 <= buffer.length) {
    const header = readElementHeader(buffer, offset, explicitVr);
    if (!header) break;
    if (header.tag === ITEM_DELIMITATION_TAG || header.tag === SEQUENCE_DELIMITATION_TAG) break;

    const hasUndefinedLength = header.valueLength === 0xffffffff;
    const valueEnd = hasUndefinedLength ? stopAt : Math.min(header.valueOffset + header.valueLength, stopAt, buffer.length);

    if (header.tag === wantedTag && !hasUndefinedLength) {
      const text = valueToText(buffer.subarray(header.valueOffset, valueEnd), header.vr);
      if (text) values.push(text);
    }

    if (header.vr === 'SQ' || hasUndefinedLength || KNOWN_SEQUENCE_TAGS.has(header.tag)) {
      collectSequenceValues(buffer, wantedTag, header.valueOffset, valueEnd, explicitVr, values);
    }

    if (hasUndefinedLength) {
      const sequenceEnd = findDelimiter(buffer, header.valueOffset, stopAt, SEQUENCE_DELIMITATION_TAG);
      offset = sequenceEnd ? sequenceEnd + 8 : stopAt;
    } else {
      offset = header.nextOffset;
    }
  }

  return values;
}

function collectSequenceValues(buffer, wantedTag, startOffset, endOffset, explicitVr, values) {
  let offset = startOffset;
  while (offset + 8 <= endOffset && offset + 8 <= buffer.length) {
    const itemTag = tagAt(buffer, offset);
    const itemLength = buffer.readUInt32LE(offset + 4);
    if (itemTag === SEQUENCE_DELIMITATION_TAG) break;
    if (itemTag !== ITEM_TAG) {
      offset += 1;
      continue;
    }

    const itemStart = offset + 8;
    const itemEnd = itemLength === 0xffffffff ? endOffset : Math.min(itemStart + itemLength, endOffset, buffer.length);
    collectValues(buffer, wantedTag, { offset: itemStart, stopAt: itemEnd, explicitVr }, values);
    if (itemLength === 0xffffffff) {
      const delimiter = findDelimiter(buffer, itemStart, endOffset, ITEM_DELIMITATION_TAG);
      offset = delimiter ? delimiter + 8 : itemEnd;
    } else {
      offset = itemEnd;
    }
  }
}

function findDelimiter(buffer, startOffset, endOffset, delimiterTag) {
  for (let offset = startOffset; offset + 8 <= endOffset && offset + 8 <= buffer.length; offset += 2) {
    if (tagAt(buffer, offset) === delimiterTag) return offset;
  }
  return null;
}

export function extractFieldIdFromBuffer(buffer, options = {}) {
  const configuredTags = [
    normalizeDicomTag(options.preferredTag),
    ...DEFAULT_FIELD_TAGS.map(({ tag }) => tag)
  ].filter(Boolean);
  const tags = [...new Set(configuredTags)];

  for (const tag of tags) {
    const values = collectValues(buffer, tag).map((value) => value.trim()).filter(Boolean);
    if (values.length > 0) {
      return {
        fieldId: values[0],
        sourceTag: tag,
        sourceLabel: DEFAULT_FIELD_TAGS.find((candidate) => candidate.tag === tag)?.label ?? tag
      };
    }
  }

  return { fieldId: null, sourceTag: null, sourceLabel: null };
}

async function walkDirectory(dirPath, recursive, files = []) {
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (recursive) await walkDirectory(fullPath, recursive, files);
      continue;
    }
    if (entry.isFile()) files.push(fullPath);
  }
  return files;
}

function makeUniqueDestination({ directory, stem, extension, usedNames }) {
  let candidate = `${stem}${extension}`;
  let counter = 2;
  while (usedNames.has(path.join(directory, candidate).toLowerCase())) {
    candidate = `${stem}_${counter}${extension}`;
    counter += 1;
  }
  const fullPath = path.join(directory, candidate);
  usedNames.add(fullPath.toLowerCase());
  return fullPath;
}

export async function scanDicomFolder(options) {
  const folderPath = path.resolve(options.folderPath ?? '');
  const recursive = Boolean(options.recursive);
  const outputMode = options.outputMode === 'rename' ? 'rename' : 'copy';
  const copySubfolder = sanitizeFileStem(options.copySubfolder || 'renamed_dicoms') || 'renamed_dicoms';
  const preferredTag = normalizeDicomTag(options.preferredTag);

  const stats = await fs.stat(folderPath);
  if (!stats.isDirectory()) {
    throw new Error('The selected path is not a folder.');
  }

  const sourceFiles = await walkDirectory(folderPath, recursive);
  const outputRoot = outputMode === 'copy' ? path.join(folderPath, copySubfolder) : null;
  const usedNames = new Set();
  const results = [];

  for (const sourcePath of sourceFiles) {
    if (outputRoot && (sourcePath === outputRoot || sourcePath.startsWith(`${outputRoot}${path.sep}`))) {
      continue;
    }

    try {
      const buffer = await fs.readFile(sourcePath);
      if (!looksLikeDicom(buffer, sourcePath)) {
        results.push({ sourcePath, status: 'skipped', reason: 'Not a DICOM-looking file' });
        continue;
      }

      const extracted = extractFieldIdFromBuffer(buffer, { preferredTag });
      if (!extracted.fieldId) {
        results.push({ sourcePath, status: 'error', reason: 'No field ID / beam name tag found' });
        continue;
      }

      const safeStem = sanitizeFileStem(extracted.fieldId);
      if (!safeStem) {
        results.push({ sourcePath, status: 'error', reason: 'Field ID produced an empty file name' });
        continue;
      }

      const extension = path.extname(sourcePath) || '.dcm';
      const destinationDirectory = outputMode === 'copy' ? outputRoot : path.dirname(sourcePath);
      const destinationPath = makeUniqueDestination({
        directory: destinationDirectory,
        stem: safeStem,
        extension,
        usedNames
      });

      results.push({
        sourcePath,
        destinationPath,
        fieldId: extracted.fieldId,
        sourceTag: extracted.sourceTag,
        sourceLabel: extracted.sourceLabel,
        status: sourcePath === destinationPath ? 'unchanged' : 'ready'
      });
    } catch (error) {
      results.push({ sourcePath, status: 'error', reason: error.message });
    }
  }

  return {
    folderPath,
    outputMode,
    recursive,
    copySubfolder,
    preferredTag: preferredTag ?? null,
    results
  };
}

export async function applyDicomRename(options) {
  const scan = await scanDicomFolder(options);
  const actionable = scan.results.filter((item) => item.status === 'ready');

  if (scan.outputMode === 'copy') {
    await fs.mkdir(path.join(scan.folderPath, scan.copySubfolder), { recursive: true });
  }

  for (const item of actionable) {
    await fs.mkdir(path.dirname(item.destinationPath), { recursive: true });
    if (scan.outputMode === 'rename') {
      await fs.rename(item.sourcePath, item.destinationPath);
      item.status = 'renamed';
    } else {
      await fs.copyFile(item.sourcePath, item.destinationPath);
      item.status = 'copied';
    }
  }

  return scan;
}

export { DEFAULT_FIELD_TAGS };
