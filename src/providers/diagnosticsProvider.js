const vscode = require("vscode");
const path = require("path");
const { getWorkspace } = require("../core/workspaceManager");

/**
 * Parse avr-gcc / avr-as / linker output into diagnostics.
 * Handles both `file:line:col: error: msg` and `file:line: error: msg`.
 * @param {string} fullErrorMessageOutput
 * @returns {{ file: string, position: vscode.Position, severity: vscode.DiagnosticSeverity, message: string, snippet: string }[]}
 */
function parseErrors(fullErrorMessageOutput) {
  const errorPattern =
    /^(.+?):(\d+)(?::(\d+))?:\s+(fatal error|error|warning|note):\s+(.*)$/;
  const errors = [];
  const lines = String(fullErrorMessageOutput || "").split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(errorPattern);
    if (!match) continue;

    const file = match[1].trim();
    const lineNumber = Math.max(0, parseInt(match[2], 10) - 1);
    const characterIndex = Math.max(0, parseInt(match[3] || "1", 10) - 1);
    const kind = match[4];
    const message = match[5];

    let severity = vscode.DiagnosticSeverity.Error;
    if (kind === "warning") severity = vscode.DiagnosticSeverity.Warning;
    else if (kind === "note") severity = vscode.DiagnosticSeverity.Information;

    errors.push({
      file,
      position: new vscode.Position(lineNumber, characterIndex),
      severity,
      message,
      snippet: "",
    });
  }

  return errors;
}

/**
 * @type {Map<string, Array<vscode.Diagnostic>>}
 */
let filesWithDiagnotics = new Map();

/**
 * @type {vscode.DiagnosticCollection}
 */
let globalDiagnostics = vscode.languages.createDiagnosticCollection("AVR Utils");

function resolveFileUri(file) {
  if (path.isAbsolute(file)) {
    return vscode.Uri.file(file);
  }
  try {
    const workspace = getWorkspace();
    if (workspace) {
      return vscode.Uri.file(path.resolve(workspace.uri.fsPath, file));
    }
  } catch (_) {
    // ignore
  }
  return vscode.Uri.file(file);
}

/**
 * @param {string} key
 * @param {vscode.Diagnostic} diagnostic
 */
function pushDiagnostic(key, diagnostic) {
  let oldvalue = filesWithDiagnotics.get(key);
  if (oldvalue) {
    oldvalue.push(diagnostic);
  } else {
    filesWithDiagnotics.set(key, [diagnostic]);
  }
}

/**
 * Adds diagnostics to the "Problems" panel.
 * @param {{ file: string, position: vscode.Position, severity?: vscode.DiagnosticSeverity, message: string, snippet?: string }[]} errors
 */
function addDiagnostics(errors) {
  filesWithDiagnotics.clear();

  errors.forEach((error) => {
    const range = new vscode.Range(error.position, error.position.translate(0, 1));

    const diagnostic = new vscode.Diagnostic(
      range,
      error.message,
      error.severity === undefined
        ? vscode.DiagnosticSeverity.Error
        : error.severity
    );
    diagnostic.source = "AVR Utils";
    pushDiagnostic(error.file, diagnostic);
  });
  filesWithDiagnotics.forEach((value, key) => {
    globalDiagnostics.set(resolveFileUri(key), value);
  });
}

/**
 * @param {string} fullErrorMessage
 */
function generateDiagnostics(fullErrorMessage) {
  clearDiagnostics();
  const parsed = parseErrors(fullErrorMessage);
  addDiagnostics(parsed);
}

function clearDiagnostics() {
  filesWithDiagnotics.clear();
  globalDiagnostics.clear();
}

module.exports = {
  generateDiagnostics,
  clearDiagnostics,
  parseErrors,
  diagnosticsCollection: globalDiagnostics,
};
