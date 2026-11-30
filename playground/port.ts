// 0 asks the system for a free port, which the test run uses: any fixed
// port inside the Linux ephemeral range can already be held by an outbound
// connection on a shared machine.
export function playgroundPort(value = process.env.PLAYGROUND_PORT): number {
  if (value === undefined) return 43300;
  const port = Number(value);
  if (
    !/^(0|[1-9]\d*)$/.test(value) ||
    !Number.isInteger(port) ||
    (port !== 0 && (port < 1024 || port > 65535))
  )
    throw new Error(
      "PLAYGROUND_PORT must be 0 or an integer from 1024 to 65535",
    );
  return port;
}
