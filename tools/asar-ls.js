#!/usr/bin/env node
/**
 * Minimal ASAR lister/extractor (no dependencies).
 *
 * Usage:
 *   node asar-ls.js ls  <archive> <dir>        list one directory
 *   node asar-ls.js cat <archive> <file>       print one file to stdout
 *
 * ASAR layout: 8-byte pickle holding the header pickle size, then the header
 * pickle (uint32 JSON length + JSON), then the file data region.
 */
import { readFileSync } from 'node:fs';

const [cmd, archivePath, target] = process.argv.slice(2);
if (!cmd || !archivePath || !target) {
  console.error('usage: asar-ls.js <ls|cat> <archive> <dir|file>');
  process.exit(2);
}

const buf = readFileSync(archivePath);
// layout: [0]=4, [4]=header pickle size, [8]=padded header size, [12]=JSON length, [16..]=JSON
const headerPickleSize = buf.readUInt32LE(4);
const jsonLength = buf.readUInt32LE(12);
const header = JSON.parse(buf.toString('utf8', 16, 16 + jsonLength));
const dataStart = 8 + headerPickleSize;

const parts = target.split('/').filter((p) => p.length > 0 && p !== '.');
let node = header;
for (const part of parts) {
  node = node.files && node.files[part];
  if (!node) {
    console.error(`no such entry: ${target}`);
    process.exit(1);
  }
}

if (cmd === 'ls') {
  if (!node.files) {
    console.error('not a directory');
    process.exit(1);
  }
  for (const [name, entry] of Object.entries(node.files)) {
    const kind = entry.files ? 'dir ' : entry.unpacked ? 'file*' : 'file ';
    console.log(`${kind}\t${entry.size ?? ''}\t${name}`);
  }
} else if (cmd === 'cat') {
  if (node.files) {
    console.error('is a directory');
    process.exit(1);
  }
  if (node.unpacked) {
    console.error('unpacked entry; read it from app.asar.unpacked instead');
    process.exit(1);
  }
  const start = dataStart + Number(node.offset);
  process.stdout.write(buf.subarray(start, start + node.size));
} else {
  console.error(`unknown command: ${cmd}`);
  process.exit(2);
}