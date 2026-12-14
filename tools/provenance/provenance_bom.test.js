// SPDX-License-Identifier: AGPL-3.0-only
// AI-Origin: ai-generated
// AI-Tool: Antigravity
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  globToRegex,
  matchesAnyGlob,
  computeCanonicalSha256,
  parseInlineHeader,
  collectFileRecords,
  buildSpdxDocument,
  buildCycloneDxDocument,
  checkPrivacy,
  syncProvenance,
  checkProvenance,
  markFile,
  SPDX_CONTEXT,
  SPDX_SPEC_VERSION,
  CDX_SPEC_VERSION
} = require('./provenance_bom.js');

function makeTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-prov-'));
  fs.mkdirSync(path.join(dir, 'src/core'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'tools/scripts'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'recordings'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'docs'), { recursive: true });

  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'aalaapi-sky', version: '1.281.0' }), 'utf8');
  fs.writeFileSync(
    path.join(dir, 'docs/ai_provenance_overrides.json'),
    JSON.stringify({
      schemaVersion: 1,
      defaultOrigin: 'unclassified',
      defaultTool: 'AI-Coding-Agent',
      defaultLicense: 'AGPL-3.0-only',
      copyrightText: 'Copyright (c) Aalaapi Sky Contributors',
      includeGlobs: ['src/**/*.js', 'tools/**/*.py', 'index_template.html', 'index.css'],
      excludeGlobs: ['recordings/**', 'dist/**', 'node_modules/**'],
      rules: [
        { glob: 'src/**', origin: 'ai-assisted', tool: 'Repo-Rule-Agent', license: 'AGPL-3.0-only' }
      ]
    }, null, 2),
    'utf8'
  );

  // 1. File with explicit inline header (highest precedence)
  fs.writeFileSync(
    path.join(dir, 'src/core/explicit.js'),
    '// SPDX-License-Identifier: MIT\n// AI-Origin: ai-generated\n// AI-Tool: Antigravity\nexport const x = 1;\n',
    'utf8'
  );
  // 2. File matched by glob override rule
  fs.writeFileSync(path.join(dir, 'src/core/ruled.js'), 'export const y = 2;\n', 'utf8');
  // 3. Python file with shebang + hash comment header
  fs.writeFileSync(
    path.join(dir, 'tools/scripts/helper.py'),
    '#!/usr/bin/env python3\n# SPDX-License-Identifier: AGPL-3.0-only\n# AI-Origin: human\nprint("ok")\n',
    'utf8'
  );
  // 4. HTML and CSS files (default fallback)
  fs.writeFileSync(path.join(dir, 'index_template.html'), '<!DOCTYPE html>\n<html><body>Hi</body></html>\n', 'utf8');
  fs.writeFileSync(path.join(dir, 'index.css'), '/* SPDX-License-Identifier: AGPL-3.0-only */\n/* AI-Origin: ai-assisted */\nbody { margin: 0; }\n', 'utf8');
  // 5. Excluded recording artifact (must never appear in BOMs)
  fs.writeFileSync(path.join(dir, 'recordings/demo.js'), '// should be ignored\n', 'utf8');

  return dir;
}

test('globToRegex and matchesAnyGlob handle **, *, ?, and exclusions', () => {
  assert.equal(globToRegex('src/**/*.js').test('src/core/Utils.js'), true);
  assert.equal(globToRegex('src/**/*.js').test('src/main.js'), true);
  assert.equal(globToRegex('src/**/*.js').test('tools/main.js'), false);
  assert.equal(matchesAnyGlob('recordings/demo.webm', ['recordings/**', 'dist/**']), true);
  assert.equal(matchesAnyGlob('android/app/src/main/java/Main.kt', ['android/**/*.kt']), true);
});

test('parseInlineHeader parses JS, Python, CSS, and HTML comment styles', () => {
  const js = parseInlineHeader('// SPDX-License-Identifier: AGPL-3.0-only\n// AI-Origin: ai-generated\n// AI-Tool: Antigravity\n');
  assert.deepEqual(js, { license: 'AGPL-3.0-only', origin: 'ai-generated', tool: 'Antigravity' });

  const py = parseInlineHeader('#!/usr/bin/env python3\n# SPDX-License-Identifier: MIT\n# AI-Origin: human\n');
  assert.deepEqual(py, { license: 'MIT', origin: 'human', tool: null });

  const css = parseInlineHeader('/* SPDX-License-Identifier: AGPL-3.0-only */\n/* AI-Origin: ai-assisted */\n/* AI-Tool: Jules */\n');
  assert.deepEqual(css, { license: 'AGPL-3.0-only', origin: 'ai-assisted', tool: 'Jules' });

  const html = parseInlineHeader('<!DOCTYPE html>\n<!-- SPDX-License-Identifier: AGPL-3.0-only -->\n<!-- AI-Origin: ai-generated -->\n<!-- AI-Tool: Antigravity -->\n');
  assert.deepEqual(html, { license: 'AGPL-3.0-only', origin: 'ai-generated', tool: 'Antigravity' });
});

test('computeCanonicalSha256 normalizes CRLF and LF identically across OSes', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-eol-'));
  try {
    const lfFile = path.join(tmp, 'lf.js');
    const crlfFile = path.join(tmp, 'crlf.js');
    fs.writeFileSync(lfFile, 'const a = 1;\nconst b = 2;\n', 'utf8');
    fs.writeFileSync(crlfFile, 'const a = 1;\r\nconst b = 2;\r\n', 'utf8');
    assert.equal(computeCanonicalSha256(lfFile), computeCanonicalSha256(crlfFile));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('markFile preserves shebang & DOCTYPE and updates headers idempotently', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aalaapi-mark-'));
  try {
    const pyPath = path.join(tmp, 'script.py');
    fs.writeFileSync(pyPath, '#!/usr/bin/env python3\nprint("hello")\n', 'utf8');
    markFile(pyPath, { origin: 'ai-generated', tool: 'Antigravity', license: 'AGPL-3.0-only' });
    markFile(pyPath, { origin: 'ai-assisted', tool: 'Jules', license: 'AGPL-3.0-only' });

    const pyText = fs.readFileSync(pyPath, 'utf8');
    const pyLines = pyText.split('\n');
    assert.equal(pyLines[0], '#!/usr/bin/env python3');
    assert.equal(pyText.match(/AI-Origin:/g).length, 1);
    assert.deepEqual(parseInlineHeader(pyText), { license: 'AGPL-3.0-only', origin: 'ai-assisted', tool: 'Jules' });

    const htmlPath = path.join(tmp, 'page.html');
    fs.writeFileSync(htmlPath, '<!DOCTYPE html>\n<html></html>\n', 'utf8');
    markFile(htmlPath, { origin: 'ai-generated', tool: 'Antigravity' });
    const htmlText = fs.readFileSync(htmlPath, 'utf8');
    assert.ok(htmlText.startsWith('<!DOCTYPE html>\n<!-- SPDX-License-Identifier: AGPL-3.0-only -->'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('syncProvenance generates valid SPDX 3.0.1 and CycloneDX 1.6 BOMs with cross-BOM parity', () => {
  const dir = makeTempRepo();
  try {
    const { records, spdxDoc, cdxDoc } = syncProvenance({ rootDir: dir, skipGit: true, timestamp: '2026-12-14T00:00:00Z' });

    // Excluded recordings/ must not be tracked
    assert.equal(records.some((r) => r.path.startsWith('recordings/')), false);
    assert.equal(records.length, 5);

    // Verify precedence resolution
    const explicit = records.find((r) => r.path === 'src/core/explicit.js');
    assert.equal(explicit.origin, 'ai-generated');
    assert.equal(explicit.tool, 'Antigravity');
    assert.equal(explicit.license, 'MIT');
    assert.equal(explicit.source, 'header');

    const ruled = records.find((r) => r.path === 'src/core/ruled.js');
    assert.equal(ruled.origin, 'ai-assisted');
    assert.equal(ruled.tool, 'Repo-Rule-Agent');
    assert.equal(ruled.source, 'override');

    const human = records.find((r) => r.path === 'tools/scripts/helper.py');
    assert.equal(human.origin, 'human');
    assert.equal(human.tool, null);

    // Validate SPDX 3.0.1 JSON-LD structure
    assert.equal(spdxDoc['@context'], SPDX_CONTEXT);
    const graph = spdxDoc['@graph'];
    assert.ok(graph.some((n) => n.type === 'SpdxDocument'));
    assert.ok(graph.some((n) => n.type === 'CreationInfo' && n.specVersion === SPDX_SPEC_VERSION));
    assert.ok(graph.some((n) => n.type === 'simplelicensing_LicenseExpression' && n.simplelicensing_licenseExpression === 'AGPL-3.0-only'));
    assert.ok(graph.some((n) => n.type === 'simplelicensing_LicenseExpression' && n.simplelicensing_licenseExpression === 'MIT'));
    const spdxFiles = graph.filter((n) => n.type === 'software_File');
    assert.equal(spdxFiles.length, 5);

    // Validate CycloneDX 1.6 JSON structure
    assert.equal(cdxDoc.bomFormat, 'CycloneDX');
    assert.equal(cdxDoc.specVersion, CDX_SPEC_VERSION);
    assert.equal(cdxDoc.components.length, 5);
    assert.equal(cdxDoc.dependencies[0].dependsOn.length, 5);

    // Cross-BOM SHA-256 parity
    for (const f of spdxFiles) {
      const cdxComp = cdxDoc.components.find((c) => c.name === f.name);
      assert.ok(cdxComp, `CycloneDX missing ${f.name}`);
      assert.equal(f.verifiedUsing[0].hashValue, cdxComp.hashes[0].content);
    }

    // Strict check passes on freshly synced repo
    const passCheck = checkProvenance({ rootDir: dir, skipGit: true });
    assert.equal(passCheck.ok, true);
    assert.equal(passCheck.fileCount, 5);

    // Modify a tracked file -> checkProvenance MUST fail with SHA-256 drift
    fs.writeFileSync(path.join(dir, 'src/core/ruled.js'), 'export const y = 999;\n', 'utf8');
    const driftCheck = checkProvenance({ rootDir: dir, skipGit: true });
    assert.equal(driftCheck.ok, false);
    assert.ok(driftCheck.errors.some((e) => e.includes('SPDX SHA-256 hash drift')));
    assert.ok(driftCheck.errors.some((e) => e.includes('CycloneDX SHA-256 hash drift')));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('checkPrivacy rejects local user paths and email PII', () => {
  assert.equal(checkPrivacy('{"name":"src/core/Utils.js"}').length, 0);
  assert.ok(checkPrivacy('{"path":"C:\\\\Users\\\\alice\\\\repo\\\\a.js"}').length > 0);
  assert.ok(checkPrivacy('{"path":"/Users/alice/repo/a.js"}').length > 0);
  assert.ok(checkPrivacy('{"author":"alice@example.com"}').length > 0);
});
