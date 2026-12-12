const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

function addPatternNames(pattern, set) {
  if (!pattern) return;
  if (pattern.type === 'Identifier') set.add(pattern.name);
  else if (pattern.type === 'AssignmentPattern') addPatternNames(pattern.left, set);
  else if (pattern.type === 'RestElement') addPatternNames(pattern.argument, set);
  else if (pattern.type === 'ArrayPattern') pattern.elements.forEach(e => addPatternNames(e, set));
  else if (pattern.type === 'ObjectPattern') pattern.properties.forEach(p => addPatternNames(p.value || p.argument, set));
}

function collectBlockDecls(stmts, set) {
  if (!Array.isArray(stmts)) return;
  for (const s of stmts) {
    if (s.type === 'VariableDeclaration') {
      for (const d of s.declarations) addPatternNames(d.id, set);
    } else if (s.type === 'FunctionDeclaration' && s.id && s.id.name) {
      set.add(s.id.name);
    } else if (s.type === 'ClassDeclaration' && s.id && s.id.name) {
      set.add(s.id.name);
    }
  }
}

function auditModules(srcDir, options = {}) {
  const mainPath = path.join(srcDir, 'main.js');
  const errors = [];
  const crossModuleMutations = [];
  const definedSymbols = new Map();
  const topLevelVars = new Map();
  const parsedAsts = new Map();

  if (!fs.existsSync(mainPath)) {
    errors.push('Error: src/main.js not found');
    return { ok: false, errors, crossModuleMutations, moduleCount: 0, symbolCount: 0 };
  }

  const mainContent = fs.readFileSync(mainPath, 'utf8');
  const importMatches = [...mainContent.matchAll(/^\s*import\s+['"]\.\/([^'"]+)['"]\s*;?/gm)];
  const moduleRelPaths = importMatches.map(m => m[1]);

  // Pass 1: Parse ASTs and index all top-level declarations & variables
  for (const rel of moduleRelPaths) {
    const fullPath = path.join(srcDir, rel);
    if (!fs.existsSync(fullPath)) {
      errors.push(`Missing module file: ${rel}`);
      continue;
    }

    const code = fs.readFileSync(fullPath, 'utf8');
    let ast;
    try {
      ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true });
    } catch (err) {
      errors.push(`Syntax error in ${rel} (Line ${err.loc ? err.loc.line : '?'}, Col ${err.loc ? err.loc.column : '?'}): ${err.message}`);
      continue;
    }

    parsedAsts.set(rel, ast);

    for (const stmt of ast.body) {
      let declNames = [];
      const inner = (stmt.type === 'ExportNamedDeclaration' && stmt.declaration) ? stmt.declaration : stmt;

      if (inner.type === 'FunctionDeclaration' && inner.id && inner.id.name) {
        declNames.push(inner.id.name);
      } else if (inner.type === 'ClassDeclaration' && inner.id && inner.id.name) {
        declNames.push(inner.id.name);
      } else if (inner.type === 'VariableDeclaration') {
        for (const d of inner.declarations) {
          const names = new Set();
          addPatternNames(d.id, names);
          for (const name of names) {
            declNames.push(name);
            if (!topLevelVars.has(name)) {
              topLevelVars.set(name, { mod: rel, kind: inner.kind, line: d.loc ? d.loc.start.line : 0 });
            }
          }
        }
      }

      for (const name of declNames) {
        if (!definedSymbols.has(name)) {
          definedSymbols.set(name, rel);
        }
      }
    }
  }

  // Verify MissionStore is defined when auditing the full app (unless skipped in synthetic tests)
  if (!options.skipMissionStoreCheck && !definedSymbols.has('MissionStore')) {
    errors.push('Missing required MissionStore singleton declaration in src/state/MissionStore.js');
  }

  // Pass 2: Lexical-scope-aware AST walk to detect cross-module direct variable mutations
  for (const [curMod, ast] of parsedAsts.entries()) {
    const walk = (node, scopeSet) => {
      if (!node || typeof node !== 'object') return;
      let newScope = scopeSet;

      if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
        newScope = new Set(scopeSet);
        if (node.id && node.id.name) newScope.add(node.id.name);
        for (const p of node.params || []) addPatternNames(p, newScope);
        if (node.body && node.body.type === 'BlockStatement') {
          collectBlockDecls(node.body.body, newScope);
        }
      } else if (node.type === 'BlockStatement' || node.type === 'ForStatement' || node.type === 'ForInStatement' || node.type === 'ForOfStatement') {
        newScope = new Set(scopeSet);
        if (node.body && Array.isArray(node.body)) collectBlockDecls(node.body, newScope);
        if (node.init && node.init.type === 'VariableDeclaration') {
          for (const d of node.init.declarations) addPatternNames(d.id, newScope);
        }
        if (node.left && node.left.type === 'VariableDeclaration') {
          for (const d of node.left.declarations) addPatternNames(d.id, newScope);
        }
      } else if (node.type === 'CatchClause' && node.param) {
        newScope = new Set(scopeSet);
        addPatternNames(node.param, newScope);
      }

      if (node.type === 'AssignmentExpression' && node.left.type === 'Identifier') {
        const name = node.left.name;
        if (!newScope.has(name) && topLevelVars.has(name)) {
          const declInfo = topLevelVars.get(name);
          if (declInfo.mod !== curMod) {
            crossModuleMutations.push({
              variable: name,
              declaredIn: declInfo.mod,
              mutatedIn: curMod,
              line: node.loc ? node.loc.start.line : 0,
              operator: node.operator
            });
          }
        }
      } else if (node.type === 'UpdateExpression' && node.argument.type === 'Identifier') {
        const name = node.argument.name;
        if (!newScope.has(name) && topLevelVars.has(name)) {
          const declInfo = topLevelVars.get(name);
          if (declInfo.mod !== curMod) {
            crossModuleMutations.push({
              variable: name,
              declaredIn: declInfo.mod,
              mutatedIn: curMod,
              line: node.loc ? node.loc.start.line : 0,
              operator: node.operator
            });
          }
        }
      }

      for (const k of Object.keys(node)) {
        const child = node[k];
        if (Array.isArray(child)) child.forEach(c => walk(c, newScope));
        else if (child && typeof child.type === 'string') walk(child, newScope);
      }
    };

    const topScope = new Set();
    collectBlockDecls(ast.body, topScope);
    walk(ast, topScope);
  }

  for (const m of crossModuleMutations) {
    errors.push(`Cross-module mutation violation in ${m.mutatedIn}:${m.line} — '${m.variable}' (${m.operator}) is declared in ${m.declaredIn}. Encapsulate in MissionStore instead.`);
  }

  return {
    ok: errors.length === 0,
    errors,
    crossModuleMutations,
    moduleCount: moduleRelPaths.length,
    symbolCount: definedSymbols.size
  };
}

if (require.main === module) {
  const rootDir = path.resolve(__dirname, '..', '..');
  const srcDir = path.join(rootDir, 'src');
  const result = auditModules(srcDir);

  console.log(`Auditing ${result.moduleCount} modules referenced in src/main.js...`);
  if (result.errors.length > 0) {
    result.errors.forEach(err => console.error(err));
  }
  console.log(`Audit complete! Verified ${result.moduleCount} modules, ${result.symbolCount} unique symbols indexed, ${result.crossModuleMutations.length} cross-module variable mutations.`);

  if (!result.ok) {
    process.exit(1);
  } else {
    console.log('check_modules: PASS');
    process.exit(0);
  }
}

module.exports = { auditModules };
