/**
 * Keeper log output. LOG_FORMAT=json emits one JSON object per line for log
 * shippers (Loki, CloudWatch, Datadog); anything else keeps the readable
 * `[timestamp] message` format.
 */
export type Level = "info" | "warn" | "error";

export type Logger = (message: string) => void;

/** Values a JSON line carries next to `msg`, so pipelines needn't parse it. */
export type Fields = Record<string, string | number | boolean>;

export function formatLine(format: string, level: Level, message: string, now: Date, fields?: Fields): string {
  if (format === "json") {
    return JSON.stringify({ time: now.toISOString(), level, msg: message, ...fields });
  }
  return `[${now.toISOString()}] ${level === "info" ? "" : `${level.toUpperCase()} `}${message}`;
}

export function createLogger(format = process.env.LOG_FORMAT ?? "text") {
  const print = (level: Level, line: string) => {
    if (level === "error") console.error(line);
    else console.log(line);
  };
  const write = (level: Level) => (message: string) => print(level, formatLine(format, level, message, new Date()));
  return {
    info: write("info"),
    warn: write("warn"),
    error: write("error"),
    /**
     * One summary entry: in JSON, `msg` is `name` and `fields` sit beside it;
     * in text, the readable sentence alone.
     */
    summary(name: string, text: string, fields: Fields) {
      print("info", formatLine(format, "info", format === "json" ? name : text, new Date(), fields));
    },
  };
}
