const esbuild = require("esbuild");

const watch = process.argv.includes("--watch");
const sourcemap = process.argv.includes("--sourcemap");

/** @type {import('esbuild').BuildOptions} */
const options = {
  entryPoints: ["src/extension.js"],
  bundle: true,
  platform: "node",
  target: "node18",
  outdir: "dist",
  // Keep native / optional serialport modules external so esbuild does not try
  // to bundle .node binaries.
  external: ["vscode", "serialport", "@serialport/*"],
  minify: !process.argv.includes("--no-minify"),
  sourcemap: sourcemap ? "linked" : false,
  legalComments: "none",
  logLevel: "info",
};

async function run() {
  if (watch) {
    const ctx = await esbuild.context(options);
    await ctx.watch();
    return;
  }
  await esbuild.build(options);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
