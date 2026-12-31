/** Ephemeral loopback bridge between the Host tool and its sandboxed cua_run_code program. */
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const DEFAULT_MAX_BODY = 1024 * 1024;

function sendJson(response, status, payload) {
  if (response.writableEnded) return;
  const body = Buffer.from(JSON.stringify(payload));
  response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': body.length, 'cache-control': 'no-store' });
  response.end(body);
}

async function readJsonBody(request, maxBytes) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw Object.assign(new Error('Bridge request body is too large'), { statusCode: 413 });
    chunks.push(chunk);
  }
  if (bytes === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    throw Object.assign(new Error('Bridge request body is not valid JSON'), { statusCode: 400 });
  }
}

/**
 * Start an ephemeral HTTP server bound only to 127.0.0.1. The program receives
 * the unguessable URL/token only through the serialized plan; no port, token,
 * or handler is exposed to the user's model arguments.
 */
export async function startLocalBridge(handler, options = {}) {
  const token = randomBytes(24).toString('hex');
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const bodyTimeoutMs = options.bodyTimeoutMs ?? 5000;
  const closeGraceMs = options.closeGraceMs ?? 500;
  const active = new Set();
  const server = http.createServer((request, response) => {
    const controller = new AbortController();
    let settle;
    const entry = { controller, settled: new Promise(resolve => { settle = resolve; }) };
    active.add(entry);
    response.on('close', () => {
      if (!response.writableEnded) controller.abort(new Error('DeepDive bridge client disconnected'));
    });
    void (async () => {
      try {
        if (request.method !== 'POST') {
          sendJson(response, 405, { ok: false, error: { message: 'The DeepDive bridge accepts POST only' } });
          return;
        }
        if (request.headers['x-deepdive-bridge'] !== token) {
          sendJson(response, 403, { ok: false, error: { message: 'Invalid DeepDive bridge token' } });
          return;
        }
        request.setTimeout(bodyTimeoutMs, () => request.destroy(new Error('DeepDive bridge request body timed out')));
        const body = await readJsonBody(request, maxBodyBytes);
        request.setTimeout(0);
        const result = await handler(request.url ?? '/', body, { signal: controller.signal });
        sendJson(response, 200, result ?? { ok: true });
      } catch (error) {
        if (!controller.signal.aborted) {
          const status = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
          sendJson(response, status, { ok: false, error: { message: error?.message ?? String(error), code: error?.code } });
        }
      } finally {
        request.setTimeout(0);
        active.delete(entry);
        settle();
      }
    })();
  });
  await new Promise((resolve, reject) => {
    const failed = error => reject(error);
    server.once('error', failed);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', failed);
      resolve();
    });
  });
  const address = server.address();
  if (address === null || typeof address === 'string') throw new Error('DeepDive bridge did not bind a TCP port');
  return {
    url: `http://127.0.0.1:${address.port}`,
    token,
    port: address.port,
    async close() {
      const closed = new Promise(resolve => server.close(() => resolve()));
      for (const entry of active) entry.controller.abort(new Error('DeepDive bridge closed'));
      server.closeIdleConnections?.();
      server.closeAllConnections?.();
      if (active.size > 0) {
        let drainTimer;
        await Promise.race([
          Promise.allSettled([...active].map(entry => entry.settled)),
          new Promise(resolve => { drainTimer = setTimeout(resolve, closeGraceMs); }),
        ]);
        clearTimeout(drainTimer);
      }
      await new Promise(resolve => {
        const timer = setTimeout(resolve, closeGraceMs);
        timer.unref?.();
        void closed.then(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}

/**
 * Build the Host-side OCR handler. It runs the installed Windows OCR helper
 * on a screenshot already produced by CUA and returns bounded word rectangles.
 */
export function createOcrHandler(options = {}) {
  const scriptPath = options.scriptPath;
  const platform = options.platform ?? process.platform;
  const powershell = options.powershell ?? 'powershell.exe';
  const run = options.execFile ?? execFileAsync;
  if (typeof scriptPath !== 'string' || scriptPath === '') throw new Error('createOcrHandler requires a scriptPath');
  return async (_url, body, context = {}) => {
    if (platform !== 'win32') throw new Error('Windows OCR fallback is only available on Windows');
    const imagePath = body?.path;
    if (typeof imagePath !== 'string' || imagePath === '') throw Object.assign(new Error('Missing screenshot path'), { statusCode: 400 });
    if (!path.isAbsolute(imagePath)) throw Object.assign(new Error('Screenshot path must be absolute'), { statusCode: 400 });
    let stat;
    try {
      stat = await fs.stat(imagePath);
    } catch {
      throw Object.assign(new Error('Screenshot file is not readable by the Host'), { statusCode: 400 });
    }
    if (!stat.isFile()) throw Object.assign(new Error('Screenshot path is not a regular file'), { statusCode: 400 });
    if (stat.size > 25 * 1024 * 1024) throw Object.assign(new Error('Screenshot is too large for OCR'), { statusCode: 413 });
    let stdout;
    try {
      const execOptions = {
        encoding: 'utf8', timeout: 10000, maxBuffer: 8 * 1024 * 1024, windowsHide: true,
        ...(context.signal === undefined ? {} : { signal: context.signal }),
      };
      const result = await run(powershell, [
        '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
        '-File', scriptPath, imagePath,
      ], execOptions);
      stdout = result.stdout;
    } catch (error) {
      throw new Error(`Windows OCR helper failed: ${error?.message ?? String(error)}`);
    }
    const lines = String(outlined(stdout)).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    if (lines.length === 0) throw new Error('Windows OCR helper produced no output');
    let parsed;
    try {
      parsed = JSON.parse(lines[lines.length - 1]);
    } catch {
      throw new Error('Windows OCR helper returned invalid JSON');
    }
    if (parsed?.ok !== true) throw new Error(parsed?.error?.message ?? 'Windows OCR failed');
    if (!Array.isArray(parsed.lines)) parsed.lines = [];
    return parsed;
  };
}

function outlined(value) {
  return value ?? '';
}
