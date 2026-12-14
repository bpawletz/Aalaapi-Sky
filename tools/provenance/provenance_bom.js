#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// AI-Origin: ai-generated
// AI-Tool: Antigravity
/**
 * Aalaapi Sky — Dual-Standard AI Provenance & License BOM Engine
 *
 * Generates and validates synchronized:
 *   1. ISO/IEC 5962 (SPDX 3.0.1 JSON-LD): docs/ai_provenance.spdx.json
 *   2. ECMA-424 (CycloneDX 1.6 JSON):     docs/ai_provenance.cdx.json
 *   3. Human-readable summary:            docs/AI_PROVENANCE.md
 *
 * Zero external dependencies. Lives outside src/ for zero runtime bundle bloat.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ROOT_DIR = path.resolve(__dirname, '../..');
const DEFAULT_OVERRIDES_PATH = path.join(ROOT_DIR, 'docs/ai_provenance_overrides.json');
const DEFAULT_SPDX_PATH = path.join(ROOT_DIR, 'docs/ai_provenance.spdx.json');
const DEFAULT_CDX_PATH = path.join(ROOT_DIR, 'docs/ai_provenance.cdx.json');
const DEFAULT_MD_PATH = path.join(ROOT_DIR, 'docs/AI_PROVENANCE.md');

const VALID_ORIGINS = new Set(['ai-generated', 'ai-assisted', 'human', 'unclassified']);
const SPDX_CONTEXT = 'https://spdx.org/rdf/3.0.1/spdx-context.jsonld';
const SPDX_SPEC_VERSION = '3.0.1';
const CDX_SCHEMA = 'http://cyclonedx.org/schema/bom-1.6.schema.json';
const CDX_SPEC_VERSION = '1.6';

const SKIP_DIRS = new Set([
  '.git',
  'node_modules',
  '.venv',
  '__pycache__',
  'dist',
  'recordings',
  'videos',
  'error',
  'test-results',
  '.gradle'
]);

function toPosix(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '');
}

/**
 * Convert a glob pattern (*, **, ?) into a RegExp matching POSIX relative paths.
 */
function globToRegex(glob) {
  const normalized = toPosix(glob).trim();
  let out = '^';
  let i = 0;
  while (i < normalized.length) {
    const ch = normalized[i];
    if (ch === '*') {
      if (normalized[i + 1] === '*') {
        if (normalized[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 3;
        } else {
          out += '.*';
          i += 2;
        }
      } else {
        out += '[^/]*';
        i += 1;
      }
    } else if (ch === '?') {
      out += '[^/]';
      i += 1;
    } else if ('\\^$.|+()[]{}'.includes(ch)) {
      out += '\\' + ch;
      i += 1;
    } else {
      out += ch;
      i += 1;
    }
  }
  out += '$';
  return new RegExp(out);
}

function matchesAnyGlob(relPath, patterns) {
  if (!Array.isArray(patterns) || patterns.length === 0) return false;
  const posix = toPosix(relPath);
  for (const pat of patterns) {
    if (globToRegex(pat).test(posix)) return true;
  }
  return false;
}

/**
 * Compute canonical SHA-256 digest of a text source file.
 * Normalizes CRLF -> LF so Windows working trees and Linux CI produce identical hashes.
 */
function computeCanonicalSha256(filePath) {
  const buf = fs.readFileSync(filePath);
  // Normalize CRLF -> LF for UTF-8 text files
  const text = buf.toString('utf8').replace(/\r\n/g, '\n');
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function walkFiles(rootDir, currentDir = rootDir, acc = []) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      const relDir = toPosix(path.relative(rootDir, full));
      if (relDir === 'android/build' || relDir === 'android/app/build') continue;
      walkFiles(rootDir, full, acc);
    } else if (entry.isFile()) {
      acc.push(toPosix(path.relative(rootDir, full)));
    }
  }
  return acc;
}

function loadOverrides(overridesPath = DEFAULT_OVERRIDES_PATH) {
  if (!fs.existsSync(overridesPath)) {
    return {
      schemaVersion: 1,
      defaultOrigin: 'unclassified',
      defaultTool: 'AI-Coding-Agent',
      defaultLicense: 'AGPL-3.0-only',
      copyrightText: 'Copyright (c) Aalaapi Sky Contributors',
      includeGlobs: ['src/**/*.js', 'tools/**/*.js'],
      excludeGlobs: ['node_modules/**', 'dist/**', 'recordings/**'],
      rules: []
    };
  }
  return JSON.parse(fs.readFileSync(overridesPath, 'utf8'));
}

function getProjectVersion(rootDir = ROOT_DIR) {
  const pkgPath = path.join(rootDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return '0.0.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg.version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/**
 * Parse SPDX-License-Identifier, AI-Origin, and AI-Tool from the top 20 lines of a file.
 */
function parseInlineHeader(content) {
  const lines = String(content).replace(/\r\n/g, '\n').split('\n').slice(0, 20);
  const result = { license: null, origin: null, tool: null };

  for (const rawLine of lines) {
    const cleaned = rawLine
      .replace(/^\s*(?:\/\/|#|\/\*+|\*|<!--)\s*/, '')
      .replace(/\s*(?:\*\/|-->)\s*$/, '')
      .trim();

    const licMatch = cleaned.match(/^SPDX-License-Identifier:\s*(.+)$/i);
    if (licMatch && !result.license) {
      result.license = licMatch[1].trim();
      continue;
    }
    const originMatch = cleaned.match(/^AI-Origin:\s*([a-z0-9-]+)$/i);
    if (originMatch && !result.origin) {
      const candidate = originMatch[1].trim().toLowerCase();
      if (VALID_ORIGINS.has(candidate)) {
        result.origin = candidate;
      }
      continue;
    }
    const toolMatch = cleaned.match(/^AI-Tool:\s*(.+)$/i);
    if (toolMatch && !result.tool) {
      result.tool = toolMatch[1].trim();
    }
  }
  return result;
}

/**
 * Batch-extract most recent AI-Origin / AI-Tool Git commit trailers per file.
 * Runs a single git log invocation for speed; gracefully returns empty Map outside git.
 */
function extractGitTrailersByFile(rootDir = ROOT_DIR) {
  const map = new Map();
  try {
    const raw = execFileSync(
      'git',
      ['log', '-n', '200', '--format=__COMMIT__%n%(trailers:only,unfold)__FILES__', '--name-only'],
      { cwd: rootDir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 16 * 1024 * 1024 }
    );
    const blocks = raw.split('__COMMIT__\n').slice(1);
    for (const block of blocks) {
      const idx = block.indexOf('__FILES__');
      if (idx === -1) continue;
      const trailerPart = block.slice(0, idx);
      const filesPart = block.slice(idx + '__FILES__'.length);

      let origin = null;
      let tool = null;
      for (const line of trailerPart.split('\n')) {
        const t = line.trim();
        const om = t.match(/^AI-Origin:\s*([a-z0-9-]+)$/i);
        if (om && VALID_ORIGINS.has(om[1].toLowerCase())) origin = om[1].toLowerCase();
        const tm = t.match(/^AI-Tool:\s*(.+)$/i);
        if (tm) tool = tm[1].trim();
      }
      if (!origin && !tool) continue;

      for (const fLine of filesPart.split('\n')) {
        const rel = toPosix(fLine.trim());
        if (!rel || map.has(rel)) continue;
        map.set(rel, { origin, tool });
      }
    }
  } catch {
    // Not a git repository or git unavailable
  }
  return map;
}

function classifyPurpose(relPath) {
  const p = toPosix(relPath);
  if (/\.test\.[a-z0-9]+$/i.test(p)) return 'test';
  if (/^docs\//i.test(p) || /\.md$/i.test(p)) return 'documentation';
  if (/\.(json|yml|yaml|kts|gradle)$/i.test(p)) return 'configuration';
  return 'source';
}

function sanitizeToolId(toolName) {
  return String(toolName || 'ai-coding-agent')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'ai-coding-agent';
}

/**
 * Resolve provenance records for all matched files in rootDir.
 */
function collectFileRecords(options = {}) {
  const rootDir = options.rootDir || ROOT_DIR;
  const overrides = options.overrides || loadOverrides(options.overridesPath || path.join(rootDir, 'docs/ai_provenance_overrides.json'));
  const gitTrailers = options.skipGit ? new Map() : extractGitTrailersByFile(rootDir);

  const allFiles = walkFiles(rootDir);
  const tracked = allFiles
    .filter((rel) => matchesAnyGlob(rel, overrides.includeGlobs) && !matchesAnyGlob(rel, overrides.excludeGlobs))
    .sort((a, b) => a.localeCompare(b));

  const records = [];
  for (const rel of tracked) {
    const abs = path.join(rootDir, rel);
    const content = fs.readFileSync(abs, 'utf8');
    const sha256 = computeCanonicalSha256(abs);
    const header = parseInlineHeader(content);
    const trailer = gitTrailers.get(rel) || null;

    let matchedRule = null;
    if (Array.isArray(overrides.rules)) {
      for (const rule of overrides.rules) {
        if (rule.glob && globToRegex(rule.glob).test(rel)) {
          matchedRule = rule;
        }
      }
    }

    let origin = overrides.defaultOrigin || 'unclassified';
    let tool = null;
    let source = 'default';

    if (header.origin) {
      origin = header.origin;
      tool = header.tool || (origin === 'human' ? null : overrides.defaultTool || 'AI-Coding-Agent');
      source = 'header';
    } else if (matchedRule && matchedRule.origin) {
      origin = matchedRule.origin;
      tool = header.tool || matchedRule.tool || (origin === 'human' ? null : overrides.defaultTool || 'AI-Coding-Agent');
      source = 'override';
    } else if (trailer && trailer.origin) {
      origin = trailer.origin;
      tool = header.tool || trailer.tool || (origin === 'human' ? null : overrides.defaultTool || 'AI-Coding-Agent');
      source = 'git-trailer';
    } else if (origin === 'ai-generated' || origin === 'ai-assisted') {
      tool = header.tool || overrides.defaultTool || 'AI-Coding-Agent';
    }

    const license =
      header.license ||
      (matchedRule && matchedRule.license) ||
      overrides.defaultLicense ||
      'AGPL-3.0-only';

    records.push({
      path: rel,
      sha256,
      origin,
      tool,
      source,
      license,
      copyrightText: overrides.copyrightText || 'Copyright (c) Aalaapi Sky Contributors',
      purpose: classifyPurpose(rel)
    });
  }

  return { records, overrides };
}

/**
 * Build ISO/IEC 5962 (SPDX 3.0.1 JSON-LD) document from normalized file records.
 */
function buildSpdxDocument(records, options = {}) {
  const version = options.version || getProjectVersion(options.rootDir || ROOT_DIR);
  const created = options.timestamp || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const defaultLicense = options.defaultLicense || 'AGPL-3.0-only';
  const copyrightText = options.copyrightText || 'Copyright (c) Aalaapi Sky Contributors';

  const orgId = 'urn:aalaapi-sky:org:contributors';
  const docCiId = '_:ci_doc';
  const pkgId = `urn:aalaapi-sky:package:aalaapi-sky@${version}`;
  const docId = `urn:aalaapi-sky:spdx-doc:aalaapi-sky@${version}`;

  const graph = [];

  // Root CreationInfo
  graph.push({
    type: 'CreationInfo',
    '@id': docCiId,
    specVersion: SPDX_SPEC_VERSION,
    created,
    createdBy: [orgId],
    createdUsing: ['urn:aalaapi-sky:tool:aalaapi-provenance-bom']
  });

  // Organization (zero PII)
  graph.push({
    type: 'Organization',
    spdxId: orgId,
    creationInfo: docCiId,
    name: 'Aalaapi Sky Contributors'
  });

  // Provenance generator tool
  graph.push({
    type: 'Tool',
    spdxId: 'urn:aalaapi-sky:tool:aalaapi-provenance-bom',
    creationInfo: docCiId,
    name: 'aalaapi-provenance-bom'
  });

  // Collect unique AI tools and create Tool + CreationInfo nodes
  const toolCiMap = new Map();
  const uniqueTools = [...new Set(records.map((r) => r.tool).filter(Boolean))].sort();
  for (const toolName of uniqueTools) {
    const slug = sanitizeToolId(toolName);
    const toolId = `urn:aalaapi-sky:tool:${slug}`;
    const ciId = `_:ci_tool_${slug}`;
    toolCiMap.set(toolName, ciId);

    graph.push({
      type: 'Tool',
      spdxId: toolId,
      creationInfo: docCiId,
      name: toolName
    });
    graph.push({
      type: 'CreationInfo',
      '@id': ciId,
      specVersion: SPDX_SPEC_VERSION,
      created,
      createdBy: [orgId],
      createdUsing: [toolId]
    });
  }

  // Collect unique licenses and emit simplelicensing_LicenseExpression nodes
  const licenseIdMap = new Map();
  const uniqueLicenses = [...new Set([defaultLicense, ...records.map((r) => r.license)])].sort();
  for (const expr of uniqueLicenses) {
    const licId = `urn:aalaapi-sky:license:${encodeURIComponent(expr)}`;
    licenseIdMap.set(expr, licId);
    graph.push({
      type: 'simplelicensing_LicenseExpression',
      spdxId: licId,
      creationInfo: docCiId,
      simplelicensing_licenseExpression: expr
    });
  }

  // Root software_Package
  graph.push({
    type: 'software_Package',
    spdxId: pkgId,
    creationInfo: docCiId,
    name: 'aalaapi-sky',
    software_packageVersion: version,
    software_primaryPurpose: 'application',
    software_copyrightText: copyrightText
  });

  graph.push({
    type: 'Relationship',
    spdxId: 'urn:aalaapi-sky:rel:pkg-declared-license',
    creationInfo: docCiId,
    relationshipType: 'hasDeclaredLicense',
    from: pkgId,
    to: [licenseIdMap.get(defaultLicense)]
  });

  graph.push({
    type: 'Relationship',
    spdxId: 'urn:aalaapi-sky:rel:pkg-concluded-license',
    creationInfo: docCiId,
    relationshipType: 'hasConcludedLicense',
    from: pkgId,
    to: [licenseIdMap.get(defaultLicense)]
  });

  const fileIds = [];
  for (const rec of records) {
    const fileId = `urn:aalaapi-sky:file:${rec.path}`;
    fileIds.push(fileId);
    const fileCi = rec.tool && toolCiMap.has(rec.tool) ? toolCiMap.get(rec.tool) : docCiId;
    const commentParts = [`AI-Origin: ${rec.origin}`];
    if (rec.tool) commentParts.push(`AI-Tool: ${rec.tool}`);
    commentParts.push(`Source: ${rec.source}`);

    graph.push({
      type: 'software_File',
      spdxId: fileId,
      creationInfo: fileCi,
      name: rec.path,
      software_primaryPurpose: rec.purpose,
      software_copyrightText: rec.copyrightText,
      verifiedUsing: [
        {
          type: 'Hash',
          algorithm: 'sha256',
          hashValue: rec.sha256
        }
      ],
      comment: commentParts.join('; ')
    });

    graph.push({
      type: 'Annotation',
      spdxId: `urn:aalaapi-sky:annotation:${rec.path}`,
      creationInfo: docCiId,
      annotationType: 'other',
      subject: fileId,
      statement: `ai-origin=${rec.origin};ai-tool=${rec.tool || 'none'};ai-source=${rec.source}`
    });

    graph.push({
      type: 'Relationship',
      spdxId: `urn:aalaapi-sky:rel:license:${rec.path}`,
      creationInfo: docCiId,
      relationshipType: 'hasDeclaredLicense',
      from: fileId,
      to: [licenseIdMap.get(rec.license)]
    });
  }

  // Package contains all tracked files
  if (fileIds.length > 0) {
    graph.push({
      type: 'Relationship',
      spdxId: 'urn:aalaapi-sky:rel:pkg-contains',
      creationInfo: docCiId,
      relationshipType: 'contains',
      from: pkgId,
      to: fileIds
    });
  }

  // Root SpdxDocument
  graph.unshift({
    type: 'SpdxDocument',
    spdxId: docId,
    creationInfo: docCiId,
    name: `aalaapi-sky-${version}-ai-provenance`,
    profileConformance: ['core', 'software', 'simpleLicensing'],
    rootElement: [pkgId]
  });

  return {
    '@context': SPDX_CONTEXT,
    '@graph': graph
  };
}

/**
 * Build ECMA-424 (CycloneDX 1.6 JSON) BOM from the exact same normalized file records.
 */
function buildCycloneDxDocument(records, options = {}) {
  const version = options.version || getProjectVersion(options.rootDir || ROOT_DIR);
  const timestamp = options.timestamp || new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
  const defaultLicense = options.defaultLicense || 'AGPL-3.0-only';
  const copyrightText = options.copyrightText || 'Copyright (c) Aalaapi Sky Contributors';

  const uniqueTools = [...new Set(records.map((r) => r.tool).filter(Boolean))].sort();
  const rootRef = `pkg:generic/aalaapi-sky@${version}`;

  const toolComponents = [
    {
      type: 'application',
      name: 'aalaapi-provenance-bom',
      version
    },
    ...uniqueTools.map((t) => ({
      type: 'application',
      name: t
    }))
  ];

  const components = records.map((rec) => {
    const props = [
      { name: 'aalaapi:ai-origin', value: rec.origin },
      { name: 'aalaapi:ai-source', value: rec.source },
      { name: 'aalaapi:purpose', value: rec.purpose }
    ];
    if (rec.tool) {
      props.splice(1, 0, { name: 'aalaapi:ai-tool', value: rec.tool });
    }
    return {
      type: 'file',
      'bom-ref': `file:${rec.path}`,
      name: rec.path,
      copyright: rec.copyrightText,
      licenses: [{ expression: rec.license }],
      hashes: [{ alg: 'SHA-256', content: rec.sha256 }],
      properties: props
    };
  });

  return {
    $schema: CDX_SCHEMA,
    bomFormat: 'CycloneDX',
    specVersion: CDX_SPEC_VERSION,
    version: 1,
    metadata: {
      timestamp,
      tools: {
        components: toolComponents
      },
      authors: [
        { name: 'Aalaapi Sky Contributors' }
      ],
      component: {
        type: 'application',
        'bom-ref': rootRef,
        name: 'aalaapi-sky',
        version,
        copyright: copyrightText,
        licenses: [{ expression: defaultLicense }]
      }
    },
    components,
    dependencies: [
      {
        ref: rootRef,
        dependsOn: components.map((c) => c['bom-ref'])
      }
    ]
  };
}

function buildSummaryMarkdown(records, options = {}) {
  const version = options.version || getProjectVersion(options.rootDir || ROOT_DIR);
  const byOrigin = new Map();
  const byLicense = new Map();
  const byTool = new Map();

  for (const r of records) {
    byOrigin.set(r.origin, (byOrigin.get(r.origin) || 0) + 1);
    byLicense.set(r.license, (byLicense.get(r.license) || 0) + 1);
    if (r.tool) byTool.set(r.tool, (byTool.get(r.tool) || 0) + 1);
  }

  const lines = [
    '# Aalaapi Sky — AI Provenance & License BOM Summary',
    '',
    `> Auto-generated by \`tools/provenance/provenance_bom.js\` for **v${version}**. Do not edit manually; run \`npm run provenance:sync\`.`,
    '',
    '## Standards & Machine-Readable Manifests',
    '',
    '- **ISO/IEC 5962 (SPDX 3.0.1 JSON-LD):** [`docs/ai_provenance.spdx.json`](ai_provenance.spdx.json)',
    '- **ECMA-424 (CycloneDX 1.6 JSON):** [`docs/ai_provenance.cdx.json`](ai_provenance.cdx.json)',
    '- **Glob & Override Configuration:** [`docs/ai_provenance_overrides.json`](ai_provenance_overrides.json)',
    '',
    `## Tracked Files Overview (${records.length} files)`,
    '',
    '### By AI Origin',
    '',
    '| AI Origin | File Count |',
    '| :--- | ---: |',
    ...[...byOrigin.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `| \`${k}\` | ${v} |`),
    '',
    '### By License (SPDX Expression)',
    '',
    '| License | File Count |',
    '| :--- | ---: |',
    ...[...byLicense.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `| \`${k}\` | ${v} |`),
    '',
    '### By AI Tool',
    '',
    '| Tool | File Count |',
    '| :--- | ---: |',
    ...(byTool.size > 0
      ? [...byTool.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([k, v]) => `| \`${k}\` | ${v} |`)
      : ['| *(none)* | 0 |']),
    '',
    '## CLI Commands',
    '',
    '```bash',
    'npm run provenance:sync    # Regenerate SPDX 3.0.1, CycloneDX 1.6, and this summary',
    'npm run provenance:check   # Strict CI validation (schemas, parity, privacy, SHA-256 freshness)',
    'npm run provenance:status  # Print coverage summary to terminal',
    'npm run provenance:mark -- <file> --origin <ai-generated|ai-assisted|human> [--tool <name>]',
    '```',
    ''
  ];

  return lines.join('\n');
}

/**
 * Scan serialized BOM text for accidental local host paths or email PII.
 */
function checkPrivacy(serializedText) {
  const issues = [];
  if (/[A-Za-z]:(?:\\{1,2}|\/)Users(?:\\{1,2}|\/)|\/Users\/[^/\s"]+\/|\/home\/[^/\s"]+\//i.test(serializedText)) {
    issues.push('Detected absolute local user path in BOM output');
  }
  if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/.test(serializedText)) {
    issues.push('Detected email address (PII) in BOM output');
  }
  return issues;
}

/**
 * Preserve existing timestamp if the generated BOM data is functionally identical (idempotent sync).
 */
function resolveStableTimestamp(spdxPath, cdxPath, records, version, defaultLicense, copyrightText) {
  if (fs.existsSync(spdxPath) && fs.existsSync(cdxPath)) {
    try {
      const existingSpdx = JSON.parse(fs.readFileSync(spdxPath, 'utf8'));
      const existingCdx = JSON.parse(fs.readFileSync(cdxPath, 'utf8'));
      const existingTs = existingCdx?.metadata?.timestamp;
      if (existingTs) {
        const candidateSpdx = buildSpdxDocument(records, { version, timestamp: existingTs, defaultLicense, copyrightText });
        const candidateCdx = buildCycloneDxDocument(records, { version, timestamp: existingTs, defaultLicense, copyrightText });
        if (
          JSON.stringify(candidateSpdx) === JSON.stringify(existingSpdx) &&
          JSON.stringify(candidateCdx) === JSON.stringify(existingCdx)
        ) {
          return existingTs;
        }
      }
    } catch {
      // Ignore parse errors and generate fresh timestamp
    }
  }
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function syncProvenance(options = {}) {
  const rootDir = options.rootDir || ROOT_DIR;
  const overridesPath = options.overridesPath || path.join(rootDir, 'docs/ai_provenance_overrides.json');
  const spdxPath = options.spdxPath || path.join(rootDir, 'docs/ai_provenance.spdx.json');
  const cdxPath = options.cdxPath || path.join(rootDir, 'docs/ai_provenance.cdx.json');
  const mdPath = options.mdPath || path.join(rootDir, 'docs/AI_PROVENANCE.md');

  const { records, overrides } = collectFileRecords({ rootDir, overridesPath, skipGit: options.skipGit });
  const version = options.version || getProjectVersion(rootDir);
  const timestamp = options.timestamp || resolveStableTimestamp(
    spdxPath,
    cdxPath,
    records,
    version,
    overrides.defaultLicense,
    overrides.copyrightText
  );

  const spdxDoc = buildSpdxDocument(records, {
    rootDir,
    version,
    timestamp,
    defaultLicense: overrides.defaultLicense,
    copyrightText: overrides.copyrightText
  });
  const cdxDoc = buildCycloneDxDocument(records, {
    rootDir,
    version,
    timestamp,
    defaultLicense: overrides.defaultLicense,
    copyrightText: overrides.copyrightText
  });
  const md = buildSummaryMarkdown(records, { rootDir, version });

  fs.mkdirSync(path.dirname(spdxPath), { recursive: true });
  fs.writeFileSync(spdxPath, JSON.stringify(spdxDoc, null, 2) + '\n', 'utf8');
  fs.writeFileSync(cdxPath, JSON.stringify(cdxDoc, null, 2) + '\n', 'utf8');
  fs.writeFileSync(mdPath, md, 'utf8');

  return { records, spdxDoc, cdxDoc, md };
}

/**
 * Strict validator for both SPDX 3.0.1 and CycloneDX 1.6 BOMs.
 */
function checkProvenance(options = {}) {
  const rootDir = options.rootDir || ROOT_DIR;
  const overridesPath = options.overridesPath || path.join(rootDir, 'docs/ai_provenance_overrides.json');
  const spdxPath = options.spdxPath || path.join(rootDir, 'docs/ai_provenance.spdx.json');
  const cdxPath = options.cdxPath || path.join(rootDir, 'docs/ai_provenance.cdx.json');

  const errors = [];

  if (!fs.existsSync(spdxPath)) errors.push(`Missing SPDX 3.0.1 manifest: ${toPosix(path.relative(rootDir, spdxPath))}`);
  if (!fs.existsSync(cdxPath)) errors.push(`Missing CycloneDX 1.6 BOM: ${toPosix(path.relative(rootDir, cdxPath))}`);
  if (errors.length > 0) return { ok: false, errors, fileCount: 0 };

  const spdxRaw = fs.readFileSync(spdxPath, 'utf8');
  const cdxRaw = fs.readFileSync(cdxPath, 'utf8');

  // Privacy guardrails
  for (const pErr of checkPrivacy(spdxRaw)) errors.push(`SPDX privacy check failed: ${pErr}`);
  for (const pErr of checkPrivacy(cdxRaw)) errors.push(`CycloneDX privacy check failed: ${pErr}`);

  let spdx;
  let cdx;
  try {
    spdx = JSON.parse(spdxRaw);
  } catch (err) {
    errors.push(`Invalid JSON in SPDX manifest: ${err.message}`);
  }
  try {
    cdx = JSON.parse(cdxRaw);
  } catch (err) {
    errors.push(`Invalid JSON in CycloneDX BOM: ${err.message}`);
  }
  if (errors.length > 0) return { ok: false, errors, fileCount: 0 };

  // Validate SPDX 3.0.1 structure
  if (spdx['@context'] !== SPDX_CONTEXT) {
    errors.push(`SPDX @context mismatch: expected "${SPDX_CONTEXT}", got "${spdx['@context']}"`);
  }
  if (!Array.isArray(spdx['@graph']) || spdx['@graph'].length === 0) {
    errors.push('SPDX @graph must be a non-empty array');
  } else {
    const hasDoc = spdx['@graph'].some((n) => n.type === 'SpdxDocument');
    const hasCi = spdx['@graph'].some((n) => n.type === 'CreationInfo' && n.specVersion === SPDX_SPEC_VERSION);
    const hasLic = spdx['@graph'].some((n) => n.type === 'simplelicensing_LicenseExpression');
    if (!hasDoc) errors.push('SPDX @graph missing SpdxDocument');
    if (!hasCi) errors.push('SPDX @graph missing CreationInfo with specVersion 3.0.1');
    if (!hasLic) errors.push('SPDX @graph missing simplelicensing_LicenseExpression');
  }

  // Validate CycloneDX 1.6 structure
  if (cdx.bomFormat !== 'CycloneDX') errors.push(`CycloneDX bomFormat mismatch: ${cdx.bomFormat}`);
  if (cdx.specVersion !== CDX_SPEC_VERSION) errors.push(`CycloneDX specVersion mismatch: ${cdx.specVersion}`);
  if (!cdx.metadata || !cdx.metadata.component) errors.push('CycloneDX missing metadata.component');
  if (!Array.isArray(cdx.components)) errors.push('CycloneDX components must be an array');

  if (errors.length > 0) return { ok: false, errors, fileCount: 0 };

  // Compare live disk records against both manifests
  const { records } = collectFileRecords({ rootDir, overridesPath, skipGit: options.skipGit });
  const liveMap = new Map(records.map((r) => [r.path, r]));

  const spdxFiles = new Map();
  for (const node of spdx['@graph']) {
    if (node.type === 'software_File') {
      const hashObj = Array.isArray(node.verifiedUsing)
        ? node.verifiedUsing.find((h) => h.type === 'Hash' && h.algorithm === 'sha256')
        : null;
      spdxFiles.set(node.name, hashObj ? hashObj.hashValue : null);
    }
  }

  const cdxFiles = new Map();
  for (const comp of cdx.components) {
    if (comp.type === 'file') {
      const hashObj = Array.isArray(comp.hashes)
        ? comp.hashes.find((h) => h.alg === 'SHA-256')
        : null;
      cdxFiles.set(comp.name, hashObj ? hashObj.content : null);
    }
  }

  // Check cross-BOM parity & live SHA-256 freshness
  for (const [rel, rec] of liveMap.entries()) {
    if (!spdxFiles.has(rel)) {
      errors.push(`SPDX missing tracked file: ${rel}`);
    } else if (spdxFiles.get(rel) !== rec.sha256) {
      errors.push(`SPDX SHA-256 hash drift for ${rel}`);
    }

    if (!cdxFiles.has(rel)) {
      errors.push(`CycloneDX missing tracked file: ${rel}`);
    } else if (cdxFiles.get(rel) !== rec.sha256) {
      errors.push(`CycloneDX SHA-256 hash drift for ${rel}`);
    }
  }

  for (const rel of spdxFiles.keys()) {
    if (!liveMap.has(rel)) errors.push(`SPDX contains stale/untracked file: ${rel}`);
  }
  for (const rel of cdxFiles.keys()) {
    if (!liveMap.has(rel)) errors.push(`CycloneDX contains stale/untracked file: ${rel}`);
  }

  return { ok: errors.length === 0, errors, fileCount: records.length };
}

function getCommentStyle(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  if (['.py', '.sh', '.ps1', '.yml', '.yaml', '.toml'].includes(ext)) {
    return { kind: 'line', prefix: '# ' };
  }
  if (['.css'].includes(ext)) {
    return { kind: 'block', open: '/* ', close: ' */' };
  }
  if (['.html', '.htm', '.xml', '.md', '.svg'].includes(ext)) {
    return { kind: 'block', open: '<!-- ', close: ' -->' };
  }
  return { kind: 'line', prefix: '// ' };
}

function formatHeaderLine(text, style) {
  if (style.kind === 'block') return `${style.open}${text}${style.close}`;
  return `${style.prefix}${text}`;
}

/**
 * Safely insert or update SPDX-License-Identifier, AI-Origin, and AI-Tool headers in a file.
 * Preserves shebangs (#!/...), <?xml ...?>, and <!DOCTYPE ...>.
 */
function markFile(filePath, opts = {}) {
  const origin = String(opts.origin || '').toLowerCase();
  if (!VALID_ORIGINS.has(origin)) {
    throw new Error(`Invalid --origin "${origin}". Expected one of: ${[...VALID_ORIGINS].join(', ')}`);
  }
  const license = opts.license || 'AGPL-3.0-only';
  const tool = opts.tool || (origin === 'human' ? null : 'Antigravity');

  const raw = fs.readFileSync(filePath, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const style = getCommentStyle(filePath);

  // Preserve leading shebang, XML declaration, or DOCTYPE
  let insertIdx = 0;
  if (lines.length > 0 && (/^#!/.test(lines[0]) || /^<\?xml\b/i.test(lines[0]) || /^<!DOCTYPE\b/i.test(lines[0]))) {
    insertIdx = 1;
  }

  // Strip any existing provenance header lines within the top 10 lines after insertIdx
  const kept = lines.slice(0, insertIdx);
  const rest = lines.slice(insertIdx);
  const cleanedRest = [];
  let scanLimit = 10;
  for (let i = 0; i < rest.length; i++) {
    const line = rest[i];
    if (i < scanLimit) {
      const stripped = line
        .replace(/^\s*(?:\/\/|#|\/\*+|\*|<!--)\s*/, '')
        .replace(/\s*(?:\*\/|-->)\s*$/, '')
        .trim();
      if (/^(?:SPDX-License-Identifier|AI-Origin|AI-Tool):/i.test(stripped)) {
        continue;
      }
    }
    cleanedRest.push(line);
  }

  const headerLines = [
    formatHeaderLine(`SPDX-License-Identifier: ${license}`, style),
    formatHeaderLine(`AI-Origin: ${origin}`, style)
  ];
  if (tool) {
    headerLines.push(formatHeaderLine(`AI-Tool: ${tool}`, style));
  }

  const nextContent = [...kept, ...headerLines, ...cleanedRest].join(eol);
  fs.writeFileSync(filePath, nextContent, 'utf8');
  return { filePath, origin, tool, license };
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  const command = args[0] || 'status';
  const positional = [];
  const flags = {};

  for (let i = 1; i < args.length; i++) {
    const token = args[i];
    if (token.startsWith('--')) {
      const key = token.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(token);
    }
  }
  return { command, positional, flags };
}

function main() {
  const { command, positional, flags } = parseCliArgs(process.argv);

  if (command === 'sync') {
    const { records } = syncProvenance();
    console.log(`Synced AI provenance BOMs (SPDX 3.0.1 + CycloneDX 1.6) for ${records.length} tracked files.`);
    return;
  }

  if (command === 'check') {
    const res = checkProvenance();
    if (!res.ok) {
      console.error(`AI Provenance BOM check FAILED (${res.errors.length} issue(s)):`);
      for (const err of res.errors.slice(0, 25)) {
        console.error(`  - ${err}`);
      }
      if (res.errors.length > 25) {
        console.error(`  ... and ${res.errors.length - 25} more.`);
      }
      console.error('Run "npm run provenance:sync" to regenerate docs/ai_provenance.spdx.json and docs/ai_provenance.cdx.json.');
      process.exit(1);
    }
    console.log(`AI Provenance BOM check PASSED (${res.fileCount} files verified across SPDX 3.0.1 & CycloneDX 1.6).`);
    return;
  }

  if (command === 'status') {
    const { records } = collectFileRecords();
    const counts = new Map();
    for (const r of records) counts.set(r.origin, (counts.get(r.origin) || 0) + 1);
    console.log(`Tracked source files: ${records.length}`);
    for (const [origin, count] of [...counts.entries()].sort()) {
      console.log(`  - ${origin}: ${count}`);
    }
    return;
  }

  if (command === 'mark') {
    const target = positional[0];
    if (!target) {
      console.error('Usage: node tools/provenance/provenance_bom.js mark <file> --origin <ai-generated|ai-assisted|human> [--tool <name>] [--license <expr>]');
      process.exit(1);
    }
    const absTarget = path.resolve(ROOT_DIR, target);
    const res = markFile(absTarget, {
      origin: flags.origin,
      tool: flags.tool,
      license: flags.license
    });
    console.log(`Marked ${toPosix(path.relative(ROOT_DIR, res.filePath))} -> origin=${res.origin}, license=${res.license}${res.tool ? `, tool=${res.tool}` : ''}`);
    return;
  }

  console.error(`Unknown command: ${command}. Expected: sync | check | status | mark`);
  process.exit(1);
}

if (require.main === module) {
  main();
}

module.exports = {
  globToRegex,
  matchesAnyGlob,
  computeCanonicalSha256,
  parseInlineHeader,
  collectFileRecords,
  buildSpdxDocument,
  buildCycloneDxDocument,
  buildSummaryMarkdown,
  checkPrivacy,
  syncProvenance,
  checkProvenance,
  markFile,
  SPDX_CONTEXT,
  SPDX_SPEC_VERSION,
  CDX_SCHEMA,
  CDX_SPEC_VERSION
};
