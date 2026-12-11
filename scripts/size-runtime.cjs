const sizeNodeMajor = 22;

function checkSizeRuntime(nodeVersion, command = "npm run size") {
  if (Number(nodeVersion.split(".")[0]) !== sizeNodeMajor) {
    throw new Error(
      `Size measurements require Node.js ${sizeNodeMajor} to match CI; found ${nodeVersion}. Switch to Node.js ${sizeNodeMajor} and rerun ${command}.`,
    );
  }
}

if (require.main === module) checkSizeRuntime(process.versions.node);

module.exports = { sizeNodeMajor, checkSizeRuntime };
