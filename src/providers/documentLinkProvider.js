const vscode = require("vscode");
const path = require("path");
const fs = require("fs");
const { getToolchainIncludesDirectory } = require("../util/toolchain");

const includeRe = /^\s*#\s*include\s*([<"])([^>"]+)[>"]/;

function resolveLocalInclude(document, includePath) {
  const docDir = path.dirname(document.uri.fsPath);
  const localCandidate = path.join(docDir, includePath);
  if (fs.existsSync(localCandidate)) return localCandidate;

  const folder = vscode.workspace.getWorkspaceFolder(document.uri);
  if (folder) {
    const rootCandidate = path.join(folder.uri.fsPath, includePath);
    if (fs.existsSync(rootCandidate)) return rootCandidate;
    return rootCandidate;
  }
  return localCandidate;
}

/**
 * Single document link provider that resolves both `<...>` toolchain headers
 * and `"..."` workspace headers dynamically.
 */
function createLinkProvider(_regex, _directory) {
  return vscode.languages.registerDocumentLinkProvider(
    { language: "avr-c" },
    {
      provideDocumentLinks: (document) => {
        const links = [];
        const toolchainDir = getToolchainIncludesDirectory();
        for (let line = 0; line < document.lineCount; line++) {
          const lineText = document.lineAt(line).text;
          if (lineText.indexOf("include") === -1) continue;
          const match = lineText.match(includeRe);
          if (!match) continue;

          const opening = match[1];
          const includePath = match[2];
          const targetStart = lineText.indexOf(includePath, match.index);
          if (targetStart < 0) continue;

          const targetPath =
            opening === "<"
              ? path.join(toolchainDir, includePath)
              : resolveLocalInclude(document, includePath);

          links.push(
            new vscode.DocumentLink(
              new vscode.Range(
                line,
                targetStart,
                line,
                targetStart + includePath.length
              ),
              vscode.Uri.file(targetPath)
            )
          );
        }
        return links;
      },
    }
  );
}

let _idirProv = createLinkProvider(null, null);

function reset() {
  // Links are resolved dynamically (toolchain path, workspace folders and local
  // files are looked up on each request), so no re-registration is required.
}

module.exports = {
  includeDirProvider: _idirProv,
  createLinkProvider,
  resetIncludeDirectory: reset,
  getIncludeDirProvider: () => _idirProv,
};
