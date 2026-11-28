/** entry point of npm run thumbnails. see thumbnails.ts. */
import { run } from "./thumbnails";

const code = await run(process.argv.slice(2));
// exit now rather than when nothing is left to do: fluent-ffmpeg leaves the
// kill timer of each finished ffmpeg (its timeout option) running, which
// would keep the process alive for up to two minutes. flush output first
process.stdout.write("", () => process.exit(code));
