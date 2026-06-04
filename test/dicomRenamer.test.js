import assert from 'node:assert/strict';
import { test } from 'node:test';
import { looksLikeDicom, normalizeDicomTag, sanitizeFileStem } from '../src/dicomRenamer.js';

test('normalizeDicomTag accepts common DICOM tag formats', () => {
  assert.equal(normalizeDicomTag('(300A,00C2)'), 'x300a00c2');
  assert.equal(normalizeDicomTag('300A00C2'), 'x300a00c2');
  assert.equal(normalizeDicomTag('x300a00c2'), 'x300a00c2');
  assert.equal(normalizeDicomTag('not-a-tag'), null);
});

test('sanitizeFileStem creates safe file-name stems from field IDs', () => {
  assert.equal(sanitizeFileStem(' T0.1 '), 'T0.1');
  assert.equal(sanitizeFileStem('T0/2:bad*name'), 'T0_2_bad_name');
  assert.equal(sanitizeFileStem('../T0.3'), 'T0.3');
});

test('looksLikeDicom detects DICM preamble or dcm extension', () => {
  const buffer = Buffer.alloc(132);
  buffer.write('DICM', 128, 'ascii');
  assert.equal(looksLikeDicom(buffer, 'file.bin'), true);
  assert.equal(looksLikeDicom(Buffer.from('not dicom'), 'file.dcm'), true);
  assert.equal(looksLikeDicom(Buffer.from('not dicom'), 'file.txt'), false);
});

function explicitVrElement(group, element, vr, value) {
  const valueBuffer = Buffer.from(value.length % 2 === 0 ? value : `${value} `, 'ascii');
  const header = Buffer.alloc(8);
  header.writeUInt16LE(group, 0);
  header.writeUInt16LE(element, 2);
  header.write(vr, 4, 2, 'ascii');
  header.writeUInt16LE(valueBuffer.length, 6);
  return Buffer.concat([header, valueBuffer]);
}

test('extractFieldIdFromBuffer reads Beam Name from a DICOM file', async () => {
  const { extractFieldIdFromBuffer } = await import('../src/dicomRenamer.js');
  const preamble = Buffer.alloc(132);
  preamble.write('DICM', 128, 'ascii');
  const dicom = Buffer.concat([
    preamble,
    explicitVrElement(0x300a, 0x00c2, 'LO', 'T0.1')
  ]);

  assert.deepEqual(extractFieldIdFromBuffer(dicom, { preferredTag: '300A00C2' }), {
    fieldId: 'T0.1',
    sourceTag: 'x300a00c2',
    sourceLabel: 'Beam Name (300A,00C2)'
  });
});
