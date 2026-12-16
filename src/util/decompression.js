// @ts-nocheck
const fs = require("fs");
const decompress = require("decompress");
const decompressTargz = require("decompress-targz");
const decompressUnzip = require("decompress-unzip");
const vscode = require("vscode");

/**
 * Extraction for zip / tar.gz files.
 * @param {Object} descriptor
 * @param {string} descriptor.filePath
 * @param {string} descriptor.directory
 * @param {string} [descriptor.decompressSuccessMessage="Extraction Complete!"]
 * @param {decompress.DecompressOptions} [descriptor.decompressOptions]
 * @param {boolean} [descriptor.silent] Skip the keep/delete prompt and remove the archive.
 * @returns {Promise<void>}
 */
async function extractArchive(descriptor) {
  await decompress(descriptor.filePath, descriptor.directory, {
    ...{ strip: 1, plugins: [decompressUnzip(), decompressTargz()] },
    ...descriptor.decompressOptions,
  });

  if (descriptor.silent) {
    try {
      fs.unlinkSync(descriptor.filePath);
    } catch (_) {
      // ignore
    }
    return;
  }

  const result = await vscode.window.showInformationMessage(
    (descriptor.decompressSuccessMessage
      ? descriptor.decompressSuccessMessage + " "
      : "Extraction complete. ") +
      "Do you wish to keep or delete the downloaded file?",
    "Keep",
    "Delete"
  );
  if (result === "Keep") {
    vscode.window.showInformationMessage(
      `The file will be kept at ${descriptor.filePath}.`
    );
  } else if (result === "Delete") {
    vscode.window.showInformationMessage("The file will be deleted.");
    try {
      fs.unlinkSync(descriptor.filePath);
    } catch (_) {
      // ignore
    }
  }
}

module.exports = {
  extractArchive,
};
