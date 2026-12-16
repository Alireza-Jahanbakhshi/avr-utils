const path = require("path");
const fs = require("fs");
const vscode = require("vscode");
const { devicesAndHeaderFiles } = require("../util/constants");
const { getToolchainIncludesDirectory } = require("../util/toolchain");
const { getSelectedMMCUDevice } = require("../core/deviceManager");

const keywords = new Set([
  "auto", "break", "case", "char", "const", "continue", "default", "do",
  "double", "else", "enum", "extern", "float", "for", "goto", "if", "int",
  "long", "register", "return", "short", "signed", "sizeof", "static",
  "struct", "switch", "typedef", "union", "unsigned", "void", "volatile",
  "while", "uint8_t", "uint16_t", "uint32_t", "int8_t", "int16_t", "int32_t",
]);

/**
 * Cache of parsed header files.
 * @type {Map<string, { mtimeMs: number, symbols: Map<string, { line: number, character: number }> }>}
 */
const headerIndexCache = new Map();

function getHeaderIndex(file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch (_) {
    return null;
  }
  if (!stat.isFile()) return null;

  const cached = headerIndexCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs) {
    return cached;
  }

  let content;
  try {
    content = fs.readFileSync(file, "utf8");
  } catch (_) {
    return null;
  }

  /** @type {Map<string, { line: number, character: number }>} */
  const symbols = new Map();
  const lines = content.split(/\r?\n/);
  const defineRe = /^\s*#\s*define\s+([A-Za-z_]\w*)/;
  const funcRe =
    /^\s*(?:extern\s+|static\s+|inline\s+|const\s+|volatile\s+)*(?:void|int|char|short|long|float|double|signed|unsigned|uint\d+_t|int\d+_t|size_t|[A-Za-z_]\w*_t)\s+\**\s*([A-Za-z_]\w*)\s*\(/;
  const typedefRe = /^\s*typedef\b.*?\b([A-Za-z_]\w*)\s*;/;

  for (let lineNo = 0; lineNo < lines.length; lineNo++) {
    const line = lines[lineNo];
    if (line.indexOf("#") === -1 && line.indexOf("(") === -1 && line.indexOf("typedef") === -1) {
      continue;
    }
    let match = line.match(defineRe);
    if (match) {
      const name = match[1];
      if (!symbols.has(name)) {
        const character = line.indexOf(name);
        symbols.set(name, { line: lineNo, character: character >= 0 ? character : 0 });
      }
      continue;
    }
    match = line.match(funcRe);
    if (match) {
      const name = match[1];
      if (!symbols.has(name)) {
        const character = line.indexOf(name);
        symbols.set(name, { line: lineNo, character: character >= 0 ? character : 0 });
      }
      continue;
    }
    if (line.includes("typedef")) {
      match = line.match(typedefRe);
      if (match) {
        const name = match[1];
        if (!symbols.has(name)) {
          const character = line.lastIndexOf(name);
          symbols.set(name, { line: lineNo, character: character >= 0 ? character : 0 });
        }
      }
    }
  }

  const entry = { mtimeMs: stat.mtimeMs, symbols };
  // Keep the cache bounded.
  if (headerIndexCache.size > 400) {
    headerIndexCache.clear();
  }
  headerIndexCache.set(file, entry);
  return entry;
}

function headerLocations(headerList, word) {
  const locations = [];
  for (const header of headerList) {
    if (!header) continue;
    const index = getHeaderIndex(header);
    if (!index) continue;
    const symbol = index.symbols.get(word);
    if (symbol) {
      locations.push(
        new vscode.Location(
          vscode.Uri.file(header),
          new vscode.Position(symbol.line, symbol.character)
        )
      );
    }
  }
  return locations;
}

function localDocumentLocations(doc, word) {
  const locations = [];
  const defineRe = new RegExp(`^\\s*#\\s*define\\s+${escapeRegExp(word)}\\b`);
  const funcRe = new RegExp(
    `^\\s*(?:static\\s+|inline\\s+|extern\\s+)*[A-Za-z_]\\w*\\s+\\**\\s*${escapeRegExp(word)}\\s*\\(`
  );
  const typedefRe = new RegExp(`\\btypedef\\b.*\\b${escapeRegExp(word)}\\s*;`);
  for (let lineNo = 0; lineNo < doc.lineCount; lineNo++) {
    const lineText = doc.lineAt(lineNo).text;
    if (
      defineRe.test(lineText) ||
      funcRe.test(lineText) ||
      typedefRe.test(lineText)
    ) {
      const pos = lineText.indexOf(word);
      locations.push(
        new vscode.Location(
          doc.uri,
          new vscode.Position(lineNo, pos >= 0 ? pos : 0)
        )
      );
    }
  }
  return locations;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function collectHeaders(doc, pos) {
  const globalHeaders = [];
  const workspaceHeaders = [];

  const device = getSelectedMMCUDevice();
  if (device) {
    const headerFile = devicesAndHeaderFiles()[device];
    if (headerFile) {
      globalHeaders.push(
        path.join(getToolchainIncludesDirectory(), "avr", headerFile)
      );
    }
  }

  const includeAngleRe = /^\s*#\s*include\s*<([^>]+)>/;
  const includeLocalRe = /^\s*#\s*include\s*"([^"]+)"/;
  const folder = vscode.workspace.getWorkspaceFolder(doc.uri);
  const docDir = path.dirname(doc.uri.fsPath);
  const workspaceRoot = folder ? folder.uri.fsPath : null;

  for (let line = 0; line < doc.lineCount; line++) {
    const text = doc.lineAt(line).text;
    if (text.indexOf("#") === -1) continue;
    const matchAngle = text.match(includeAngleRe);
    if (matchAngle) {
      globalHeaders.push(
        path.join(getToolchainIncludesDirectory(), matchAngle[1])
      );
      continue;
    }
    const matchLocal = text.match(includeLocalRe);
    if (matchLocal) {
      const candidates = [path.join(docDir, matchLocal[1])];
      if (workspaceRoot) {
        candidates.push(path.join(workspaceRoot, matchLocal[1]));
      }
      const existing = candidates.find((candidate) => fs.existsSync(candidate));
      workspaceHeaders.push(existing || candidates[0]);
    }
  }

  // Avoid checking the same header twice.
  return {
    globalHeaders: Array.from(new Set(globalHeaders)),
    workspaceHeaders: Array.from(new Set(workspaceHeaders)),
  };
}

const provider = vscode.languages.registerDefinitionProvider(
  { language: "avr-c" },
  {
    provideDefinition: (doc, pos) => {
      const range = doc.getWordRangeAtPosition(pos);
      if (!range) return undefined;
      const word = doc.getText(range);
      if (!word || keywords.has(word) || /^\d/.test(word)) return undefined;

      const { globalHeaders, workspaceHeaders } = collectHeaders(doc, pos);

      let locations = headerLocations(globalHeaders, word);
      if (locations.length === 0) {
        locations = headerLocations(workspaceHeaders, word);
      }
      if (locations.length === 0) {
        locations = localDocumentLocations(doc, word);
      }
      return locations.length ? locations : undefined;
    },
  }
);

module.exports = {
  definitions: provider,
  clearDefinitionCache: () => headerIndexCache.clear(),
};
