// Run with Node 22+ after npm ci. Use only a temporary self-signed test pair.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { protect, signDoc } from '../public/pdf-studio/pdf-security.mjs';

const require = createRequire(import.meta.url);
globalThis.PDFLib = require('pdf-lib');
const pdfjs = await import(pathToFileURL(require.resolve('pdfjs-dist/legacy/build/pdf.mjs')));
const { PDFDocument } = PDFLib;
const d = await PDFDocument.create();
d.setTitle('Private test');
d.addPage().drawText('Private text');
d.addPage();
await d.attach(new TextEncoder().encode('test attachment'), 'note.txt');
const original = await d.save();
const source = () => PDFDocument.load(original.slice(), { updateMetadata: false });
const pwd = 'temporary-test-password';
await assert.rejects(protect(await source(), 'too short'));
const encrypted = await protect(await source(), pwd);
const open = password => pdfjs.getDocument({ data: encrypted.slice(), password }).promise;
await assert.rejects(open(), { name: 'PasswordException' });
await assert.rejects(open('incorrect'), { name: 'PasswordException' });
const reopened = await open(pwd);
try {
  assert.equal(reopened.numPages, 2);
  assert.equal((await reopened.getMetadata()).info.Title, 'Private test');
  assert.equal(new TextDecoder().decode((await reopened.getAttachments())['note.txt'].content), 'test attachment');
  assert.equal((await (await reopened.getPage(1)).getTextContent()).items[0].str, 'Private text');
} finally { await reopened.destroy(); }
console.log('Password challenge, text, metadata, attachments and page count passed');

if (process.argv.length === 4) {
  const cert = readFileSync(process.argv[2], 'utf8');
  const key = readFileSync(process.argv[3], 'utf8');
  const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
  await assert.rejects(signDoc(await source(), cert, other.privateKey.export({ type: 'pkcs8', format: 'pem' })), /do not match/);
  const signed = await signDoc(await source(), cert, key);
  const ranges = Buffer.from(signed).toString('latin1').match(/\/ByteRange\s*\[\s*0\s+(\d+)\s+(\d+)\s+(\d+)\s*\]/);
  assert.ok(ranges);
  const [a, b, length] = ranges.slice(1).map(Number);
  assert.equal(b + length, signed.length);
  assert.equal(signed[a], 60);
  assert.equal(signed[b-1], 62);
  await assert.rejects(signDoc(await PDFDocument.load(signed), cert, key), /signature/);
  await assert.rejects(protect(await PDFDocument.load(signed), pwd), /signature/);
  console.log('Key mismatch, byte ranges and signed document guards passed');
}
