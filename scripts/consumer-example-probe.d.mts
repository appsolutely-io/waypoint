export function withExampleServer(
  root: string,
  use: (url: string) => void | Promise<void>,
  launcher?: string,
): Promise<void>;
