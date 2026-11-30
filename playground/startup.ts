// Port 0 asks the system for a free port, so there is no port to name.
export function startupMessage(error: unknown, port?: number): string {
  if (
    port !== undefined &&
    port !== 0 &&
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "EADDRINUSE"
  )
    return `The playground could not start. Check that port ${port} is available.`;
  return `The playground could not start: ${error instanceof Error ? error.message : String(error)}`;
}
