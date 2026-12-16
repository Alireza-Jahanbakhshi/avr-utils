const { spawn } = require("child_process");

/**
 * @param {string} avrdudePath
 * @param {readonly string[] | any[]} args
 * @param {boolean} useSystemAvrdude
 * @param {(chunk: string) => void} [onOutput]
 */
function runAvrdude(avrdudePath, args, useSystemAvrdude, onOutput) {
  return new Promise((resolve, reject) => {
    const child = spawn(avrdudePath, args, {
      shell: useSystemAvrdude,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    let errorOutput = "";
    let settled = false;

    const handle = (data) => {
      const text = data.toString();
      output += text;
      if (onOutput) onOutput(text);
      return text;
    };

    child.stdout.on("data", (data) => {
      handle(data);
    });

    child.stderr.on("data", (data) => {
      errorOutput += handle(data);
    });

    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      const hasError =
        /(^|\n)\s*Error:|expected signature|not in sync|can't open device|initialization failed|target doesn't answer/i.test(
          output
        );
      const isSuccess =
        !hasError &&
        (code === 0 || output.includes("bytes of flash verified"));

      if (isSuccess) {
        resolve({
          output: output,
          errorOutput: errorOutput,
          exitCode: code,
        });
      } else {
        const errorMsg =
          output.trim() ||
          errorOutput.trim() ||
          `avrdude failed with exit code ${code}. No specific error message available.`;
        reject(new Error(errorMsg));
      }
    });

    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      if (useSystemAvrdude && error.name === "ENOENT") {
        reject(new Error("avrdude not found in system PATH"));
      } else {
        reject(new Error(`avrdude execution error: ${error.message}`));
      }
    });
  });
}

module.exports = runAvrdude;
