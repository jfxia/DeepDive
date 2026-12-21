/** Read-only sanity check of DeepDive's nested PTC records in a compressed session log. */
import fs from 'node:fs';
import process from 'node:process';
import zlib from 'node:zlib';

const file = process.argv[2];
if (!file) throw new Error('usage: node scripts/inspect-session-log.mjs <session.v4.jsonl.zstd>');

// The backend appends one checksummed Zstandard frame per durable batch.
// Walk the frame headers (without decoding blocks) and decode each frame
// separately, mirroring scanZstdFrames in dsh-session-persistence-jsonl.
const source = fs.readFileSync(file);
const ranges = [];
let offset = 0;
while (offset < source.length) {
  const start = offset;
  if (source.readUInt32LE(offset) !== 0xFD2FB528) throw new Error(`bad Zstandard frame magic at ${offset}`);
  offset += 4;
  const descriptor = source.readUInt8(offset);
  offset += 1;
  const contentSizeFlag = descriptor >>> 6;
  const singleSegment = (descriptor & 0x20) !== 0;
  const checksum = (descriptor & 0x04) !== 0;
  const dictionaryFlag = descriptor & 0x03;
  const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag;
  const contentSizeBytes = contentSizeFlag === 0 ? (singleSegment ? 1 : 0) : 1 << contentSizeFlag;
  offset += (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes;
  for (;;) {
    const blockHeader = source.readUIntLE(offset, 3);
    offset += 3;
    const lastBlock = (blockHeader & 1) !== 0;
    const blockType = (blockHeader >>> 1) & 0x03;
    const blockSize = blockHeader >>> 3;
    if (blockType === 0x03) throw new Error('reserved Zstandard block type');
    offset += blockType === 0x01 ? 1 : blockSize;
    if (lastBlock) break;
  }
  if (checksum) offset += 4;
  ranges.push({ start, end: offset });
}
const text = Buffer.concat(ranges.map(range => zlib.zstdDecompressSync(source.subarray(range.start, range.end)))).toString('utf8');

const events = text.split(/\r?\n/).filter(Boolean).map((line, index) => {
  try { return JSON.parse(line); } catch (error) { throw new Error(`line ${index + 1}: ${error.message}`); }
});
const roots = new Map();
const dispatches = new Map();
const deepdiveCalls = [];
const DEEPDIVE_ROOT_NAMES = new Set(['deepdive_run', 'deepdive_pilot']);
let deepdiveDispatches = 0;
let orphanDispatches = 0;

for (const record of events) {
  const type = record.type;
  const data = record.data ?? record;
  if (type === 'tool/call') {
    roots.set(data.callId, data.name);
    if (DEEPDIVE_ROOT_NAMES.has(data.name)) deepdiveCalls.push({ callId: data.callId, name: data.name });
  }
  if (type === 'tool/ptc-dispatch-start') dispatches.set(data.subCallId, data);
}
for (const record of events) {
  const type = record.type;
  const data = record.data ?? record;
  if (type !== 'tool/ptc-dispatch' && type !== 'tool/ptc-dispatch-start') continue;
  const rootName = roots.get(data.rootCallId);
  if (DEEPDIVE_ROOT_NAMES.has(rootName)) deepdiveDispatches += 1;
  const parent = data.parentCallId;
  const valid = rootName !== undefined && (parent === data.rootCallId || dispatches.has(parent));
  if (!valid) {
    orphanDispatches += 1;
    if (orphanDispatches <= 5) console.log('orphan', { type, rootName, parent, root: data.rootCallId, sub: data.subCallId });
  }
}
const counts = new Map();
for (const record of events) counts.set(record.type, (counts.get(record.type) ?? 0) + 1);
console.log(JSON.stringify({
  events: events.length,
  deepdiveCalls: deepdiveCalls.length,
  deepdiveCallKinds: Object.fromEntries(
    [...new Set(deepdiveCalls.map(call => call.name))].map(name => [name, deepdiveCalls.filter(call => call.name === name).length]),
  ),
  deepdiveDispatches,
  ptcDispatchStarts: dispatches.size,
  orphanDispatches,
  importantEventCounts: Object.fromEntries([...counts].filter(([key]) => ['tool/call', 'tool/result', 'tool/ptc-dispatch-start', 'tool/ptc-dispatch'].includes(key))),
}, null, 2));
if (deepdiveCalls.length === 0) process.exitCode = 2;
if (orphanDispatches > 0) process.exitCode = 3;
