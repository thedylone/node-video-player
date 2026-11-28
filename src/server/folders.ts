import * as fsp from "fs/promises";
import { DIRECTORY } from "./config";
import { THUMBNAIL } from "./ffmpeg";
import { isVideo } from "./formats";

export type Folder = {
    source: string;
    title: string;
    /** video file names, in natural order (2.mp4 before 10.mp4). */
    vids: string[];
    /** when the folder was created, in ms since 1970. */
    created: number;
    /** whether it has a tn.png. */
    hasThumbnail: boolean;
};

/** lists every title folder in DIRECTORY with its videos. */
export const listFolders = async (): Promise<Folder[]> => {
    const folders: Folder[] = [];
    const sources = (await fsp.readdir(DIRECTORY, { withFileTypes: true }))
        .filter((dirent) => dirent.isDirectory())
        .map((dirent) => dirent.name);
    for (const source of sources) {
        const sourcePath = [DIRECTORY, source].join("/");
        const titles = (await fsp.readdir(sourcePath, { withFileTypes: true }))
            .filter((dirent) => dirent.isDirectory())
            .map((dirent) => dirent.name);
        for (const title of titles) {
            const titlePath = [sourcePath, title].join("/");
            const files = await fsp.readdir(titlePath);
            const stats = await fsp.stat(titlePath);
            // birthtime is 0 where the file system doesn't record it
            const created = stats.birthtimeMs || stats.mtimeMs;
            const vids = files
                .filter(isVideo)
                .sort((a, b) =>
                    a.localeCompare(b, undefined, { numeric: true })
                );
            const hasThumbnail = files.includes(THUMBNAIL);
            folders.push({ source, title, vids, created, hasThumbnail });
        }
    }
    return folders;
};
