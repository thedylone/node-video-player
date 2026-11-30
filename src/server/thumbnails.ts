/**
 * remakes thumbnails from the command line (npm run thumbnails), for the
 * person running the server. works on the files directly, so the server can
 * be running or not; it serves the new tn.png at once.
 */
import { DIRECTORY } from "./config";
import {
    DEFAULT_AT,
    ffmpegExists,
    generateThumbnail,
    isTimemark,
} from "./ffmpeg";
import { listFolders } from "./folders";

export const USAGE = `usage: npm run thumbnails -- [--at <point>] [<source>[/<title>] ...]

Makes the thumbnails of every title again, replacing the old ones.

  --at <point>   where in each title's first video: a percentage (25%),
                 seconds (90) or a timestamp (1:30). default: THUMBNAIL_AT
                 from .env, or 50%
  <source>       only the titles in this source folder
  <source/title> only this title

A thumbnail that can't be made (e.g. a point past the end of the video)
keeps the old one.`;

/**
 * runs the command with these arguments, printing progress with print.
 * returns the exit code: 0 if every thumbnail was made, 1 if some failed,
 * 2 if nothing was tried (bad arguments, no ffmpeg, nothing matched).
 */
export const run = async (
    args: string[],
    print: (line: string) => void = console.log
): Promise<number> => {
    let at = DEFAULT_AT;
    const only: string[] = [];
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg === "--help" || arg === "-h") {
            print(USAGE);
            return 0;
        } else if (arg === "--at") {
            at = args[++i] ?? "";
        } else if (arg.startsWith("--at=")) {
            at = arg.slice("--at=".length);
        } else if (arg.startsWith("-")) {
            print(`unknown option ${arg}\n\n${USAGE}`);
            return 2;
        } else {
            // a trailing slash from tab completion is fine
            only.push(arg.replace(/\/+$/, ""));
        }
    }
    if (!isTimemark(at)) {
        print(
            `can't take thumbnails at "${at}": use a percentage (25%), ` +
                "seconds (90) or a timestamp (1:30)"
        );
        return 2;
    }
    if (!ffmpegExists) {
        print(
            "FFMPEG_PATH and FFPROBE_PATH must be set (in .env) to make thumbnails"
        );
        return 2;
    }
    let folders;
    try {
        folders = await listFolders();
    } catch (error) {
        print(`can't read ${DIRECTORY}: ${(error as Error).message}`);
        return 2;
    }
    const titles = folders.filter(
        ({ source, title, vids }) =>
            vids.length > 0 &&
            (only.length === 0 ||
                only.includes(source) ||
                only.includes(`${source}/${title}`))
    );
    if (titles.length === 0) {
        print(
            only.length
                ? `no titles with videos match ${only.join(", ")}`
                : `no titles with videos in ${DIRECTORY}`
        );
        return 2;
    }
    const things = titles.length === 1 ? "thumbnail" : "thumbnails";
    print(`making ${titles.length} ${things} at ${at}`);
    let failed = 0;
    for (const [i, { source, title, vids }] of titles.entries()) {
        const name = `[${i + 1}/${titles.length}] ${source}/${title}`;
        try {
            await generateThumbnail(source, title, vids[0], at);
            print(`${name}: saved`);
        } catch (error) {
            failed++;
            // the first line says what went wrong
            const reason = (error as Error).message.split("\n")[0];
            print(`${name}: failed, kept the old one: ${reason}`);
        }
    }
    print(`done: ${titles.length - failed} saved, ${failed} failed`);
    return failed ? 1 : 0;
};
