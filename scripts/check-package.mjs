import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = relative => fs.readFileSync(path.join(root, relative), 'utf8');
const exists = relative => fs.existsSync(path.join(root, relative));
const bytes = relative => fs.statSync(path.join(root, relative)).size;

const manifest = JSON.parse(read('package.json'));
assert.equal(manifest.name, 'dsh-deepdive');
assert.equal(manifest.version, '1.2.2');
assert.equal(manifest.type, 'module');
assert.equal(manifest.engines?.dsh, '^0.4.0-rc.1');
assert.equal(manifest.dsh?.bundle?.patch, './cordis.patch.yml');
assert.equal(manifest.private, undefined);
assert.equal(manifest.repository?.url, 'https://github.com/jfxia/DeepDive.git');
assert.equal(manifest.homepage, 'https://github.com/jfxia/DeepDive#readme');
assert.equal(manifest.license, 'MIT');
assert.equal(manifest.exports['.'], './index.js');
assert.equal(manifest.exports['./icon'], './icon.svg');
assert.equal(manifest.exports['./locale/*.json'], './locale/*.json');

for (const relative of [
  'index.js', 'cordis.patch.yml', 'icon.svg', 'README.md', 'LICENSE',
  'docs/DETAIL.md', 'docs/DETAIL.zh.md', 'docs/preview.svg', 'docs/BENCHMARK.md',
  'docs/REFERENCE.md', 'docs/REFERENCE.zh.md', 'docs/CASE_STUDY.md', 'docs/CASE_STUDY.zh.md',
  'assets/market-icon.png', 'assets/ocr-windows.ps1', 'marketplace/jfxia__DeepDive.yml', 'marketplace/SUBMISSION.md', 'marketplace/PR_BODY.md',
  'locale/en.json', 'locale/zh.json', 'src/engine.mjs', 'src/plan.mjs',
  'src/program.mjs', 'src/format.mjs', 'src/schema.mjs', 'src/plugin.mjs',
  'src/bridge.mjs', 'src/pilot-engine.mjs', 'src/pilot-host.mjs', 'src/pilot-schema.mjs',
  'test/fixtures/vision-fixture.html',
]) assert.equal(exists(relative), true, `missing packaged resource: ${relative}`);

const patch = read('cordis.patch.yml');
assert.match(patch, /id: deepdive/);
assert.match(patch, /name: 'dsh-deepdive'/);

const marketIcon = fs.readFileSync(path.join(root, 'assets/market-icon.png'));
assert.deepEqual([...marketIcon.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
assert.equal(marketIcon.readUInt32BE(16), 180);
assert.equal(marketIcon.readUInt32BE(20), 180);
assert.ok(marketIcon.length > 2000 && marketIcon.length < 256 * 1024);

const entry = read('marketplace/jfxia__DeepDive.yml');
assert.match(entry, /^url: https:\/\/github\.com\/jfxia\/DeepDive$/m);
assert.match(entry, /^name: jfxia\/DeepDive$/m);
assert.match(entry, /^category: workflow$/m);
assert.match(entry, /^icon: https:\/\/raw\.githubusercontent\.com\/jfxia\/DeepDive\/main\/assets\/market-icon\.png$/m);
assert.match(entry, /^tarball: https:\/\/github\.com\/jfxia\/DeepDive\/releases\/download\/v1\.2\.2\/dsh-deepdive-1\.2\.2\.tgz$/m);
assert.equal(/^\s*#/m.test(entry), false);

for (const locale of ['en', 'zh']) {
  const messages = JSON.parse(read(`locale/${locale}.json`));
  assert.equal(messages.meta.title, 'DeepDive');
  assert.ok(messages.meta.description.length > 180);
  assert.ok(messages.meta.description.length < 2200);
  assert.match(messages.meta.detail, /^docs\/DETAIL(\.zh)?\.md$/);
  assert.match(messages.meta.description, /deepdive_pilot/);
  assert.match(messages.meta.description, /OCR/);
  if (locale === 'en') assert.match(messages.meta.description, /multi-window/);
  if (locale === 'zh') assert.match(messages.meta.description, /命名窗口/);
  const detail = read(messages.meta.detail);
  const imageLines = detail.trim().split(/\r?\n/).filter(line => line.trim() !== '');
  assert.equal(imageLines.length, 1, `${locale} detail must contain exactly one image line`);
  assert.match(imageLines[0], /^!\[.+\]\(preview\.svg\)$/);
  assert.equal(exists('docs/preview.svg'), true);
  assert.doesNotMatch(messages.meta.description, /TODO|TBD|template/i);
}

for (const [relative, width, height] of [['icon.svg', 36, 36], ['docs/preview.svg', 640, 300]]) {
  const svg = read(relative);
  assert.ok(svg.includes(`width="${width}"`), `${relative} width`);
  assert.ok(svg.includes(`height="${height}"`), `${relative} height`);
  assert.ok(svg.includes(`viewBox="0 0 ${width} ${height}"`), `${relative} viewBox`);
  for (const forbidden of ['<script', '<foreignObject', '<style', '<image', '<text', 'onload=', 'onclick=']) {
    assert.equal(svg.includes(forbidden), false, `${relative} contains forbidden ${forbidden}`);
  }
  assert.ok(bytes(relative) <= (relative === 'icon.svg' ? 256 * 1024 : 5 * 1024 * 1024));
}
assert.ok(bytes('icon.svg') < 4096);
assert.ok(bytes('docs/preview.svg') + bytes('docs/preview.svg') < 1024 * 1024);

const allowLoopbackFetch = new Set(['src/engine.mjs', 'src/pilot-engine.mjs']);
for (const relative of [
  'index.js', 'src/engine.mjs', 'src/plan.mjs', 'src/program.mjs', 'src/format.mjs', 'src/schema.mjs', 'src/plugin.mjs',
  'src/bridge.mjs', 'src/pilot-engine.mjs', 'src/pilot-host.mjs', 'src/pilot-schema.mjs',
]) {
  const source = read(relative);
  for (const match of source.matchAll(/(?:from|import)\s*\(?['"]([^'"]+)['"]/g)) {
    const specifier = match[1];
    if (specifier.startsWith('node:')) continue;
    assert.ok(specifier.startsWith('.'), `${relative} has an unexpected runtime dependency: ${specifier}`);
  }
  if (relative === 'src/bridge.mjs') continue;
  if (allowLoopbackFetch.has(relative)) {
    assert.doesNotMatch(source, /\b(XMLHttpRequest|WebSocket|child_process|execSync|spawnSync)\b/, `${relative} must not add non-loopback or process side channels`);
    assert.match(source, /plan\.(?:visionBridge|bridge)\.url/, `${relative} may only fetch its injected loopback bridge`);
  } else {
    assert.doesNotMatch(source, /\b(fetch|XMLHttpRequest|WebSocket|child_process|execSync|spawnSync)\b/, `${relative} must not add network or process side channels`);
  }
}
assert.ok(read('src/bridge.mjs').includes("server.listen(0, '127.0.0.1'"));
assert.ok(read('src/bridge.mjs').includes("request.headers['x-deepdive-bridge']"));

assert.ok(read('README.md').includes('docs/BENCHMARK.md'));
assert.ok(read('README.md').includes('https://github.com/jfxia/DeepDive'));
assert.ok(read('README.zh.md').includes('docs/BENCHMARK.md'));
assert.ok(read('README.zh.md').includes('https://github.com/jfxia/DeepDive'));
assert.ok(read('README.md').includes('docs/REFERENCE.md'));
assert.ok(read('README.zh.md').includes('docs/REFERENCE.zh.md'));
assert.ok(read('README.md').includes('docs/CASE_STUDY.md'));
assert.ok(read('README.zh.md').includes('docs/CASE_STUDY.zh.md'));
assert.ok(read('README.md').includes('assets/market-icon.png'));
assert.ok(read('README.zh.md').includes('assets/market-icon.png'));
assert.match(read('README.md'), /DSH plugin marketplace:.*\*\*DeepDive\*\*/);
assert.match(read('README.zh.md'), /DSH 插件市场：.*\*\*DeepDive\*\*/);
assert.ok(read('docs/BENCHMARK.md').length > 200);
assert.ok(bytes('README.md') < 100 * 1024);
assert.match(read('src/schema.mjs'), /Never put passwords/);
assert.match(read('locale/en.json'), /passwords or secrets/i);
assert.match(read('locale/zh.json'), /密码/);
assert.match(read('src/schema.mjs'), /FILL_UNVERIFIED/);
assert.match(read('src/schema.mjs'), /keyboard macro/);
assert.match(read('src/schema.mjs'), /showDiff/);
assert.match(read('src/schema.mjs'), /Windows OCR/);
assert.match(read('src/pilot-schema.mjs'), /deepdive_pilot/);
assert.match(read('docs/BENCHMARK.md'), /47 mock-based tests/);
assert.match(read('docs/BENCHMARK.md'), /DeepDive 1\.2\.0 P1 measurements/);
assert.match(read('marketplace/RELEASE_NOTES.md'), /^# DeepDive 1\.2\.2$/m);
assert.match(read('marketplace/PR_BODY.md'), /v1\.2\.2/);
assert.ok(read('README.md').includes('https://github.com/jfxia/DeepDive/releases'));
assert.match(read('src/engine.mjs'), /normalized: true/);
assert.doesNotMatch(read('src/engine.mjs'), /relative: true/);
assert.ok(read('README.md').includes('^0.4.0-rc.1'));
assert.ok(read('README.zh.md').includes('^0.4.0-rc.1'));

console.log(`DeepDive package OK: ${manifest.name}@${manifest.version}`);
console.log(`Locales: en, zh; icon ${bytes('icon.svg')} B; preview ${bytes('docs/preview.svg')} B; runtime modules 10.`);
