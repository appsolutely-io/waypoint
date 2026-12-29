const tolerancePercent = 5;

try {
  const { measureBudgets } = await import("./size-limits.mjs");
  const { proposals } = measureBudgets(process.cwd(), "npm run size");
  let failed = false;
  console.log(
    "Name | Measured (B) | Reference limit (B) | Over (B) | Over (%) | Status",
  );
  for (const { name, size, currentLimit } of proposals) {
    const over = Math.max(0, size - currentLimit);
    const exceedsTolerance =
      BigInt(size) * 100n >
      BigInt(currentLimit) * BigInt(100 + tolerancePercent);
    failed ||= exceedsTolerance;
    const roundedPercent =
      over === 0 ? "0.00" : ((over / currentLimit) * 100).toFixed(2);
    let percent = `${roundedPercent}%`;
    if (over > 0 && roundedPercent === "0.00") percent = "<0.01%";
    if (exceedsTolerance && Number(roundedPercent) === tolerancePercent)
      percent = `>${tolerancePercent}%`;
    const status = exceedsTolerance ? "FAILED" : over > 0 ? "OVER" : "OK";
    console.log(
      `${name} | ${size} | ${currentLimit} | ${over} | ${percent} | ${status}`,
    );
  }
  process.exitCode = failed ? 1 : 0;
} catch (error) {
  console.error(error.message);
  process.exitCode = 3;
}
