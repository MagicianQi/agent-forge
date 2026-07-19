import { startServer } from "./index.js";

function valueAfter(flag: string): string | undefined {
  const index = process.argv.indexOf(flag);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

const port = Number(valueAfter("--port") ?? process.env.PORT ?? 4317);
void startServer({
  host: valueAfter("--host") ?? "127.0.0.1",
  port,
  databasePath: valueAfter("--database"),
  daemon: !process.argv.includes("--no-daemon"),
});
