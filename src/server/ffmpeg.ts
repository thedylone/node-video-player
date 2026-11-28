import FFmpeg from "fluent-ffmpeg";
import * as fs from "fs";
import * as path from "path";
import { DIRECTORY, FFMPEG_PATH, FFPROBE_PATH, THUMBNAIL_AT } from "./config";
import { log } from "./log";

export let ffmpegExists = false;
if (!FFMPEG_PATH || !FFPROBE_PATH) {
    log.info("ffmpeg path not found: thumbnails not generated");
} else {
    FFmpeg.setFfmpegPath(FFMPEG_PATH);
    FFmpeg.setFfprobePath(FFPROBE_PATH);
    ffmpegExists = true;
}

/** seconds before a stuck ffmpeg is killed, so it can't block the queue. */
const TIMEOUT = 120;
/** wait before retrying a failed video, doubled after each failure. */
const RETRY_FIRST = 5 * 60 * 1000;
const RETRY_MAX = 24 * 60 * 60 * 1000;

/** the thumbnail's file name in each title folder. */
export const THUMBNAIL = "tn.png";
/** ffmpeg writes here first, so a failed attempt keeps the old thumbnail. */
export const THUMBNAIL_TMP = "tn.new.png";

/**
 * whether at is a point in a video ffmpeg can take a thumbnail from: a
 * percentage of its length ("25%", up to 100%), seconds ("90", "12.5") or a
 * timestamp ("1:30", "01:02:03.5").
 */
export const isTimemark = (at: string) => {
    if (/^\d+(\.\d+)?%$/.test(at)) return parseFloat(at) <= 100;
    return /^(\d+(\.\d+)?|(\d+:)?\d{1,2}:\d{2}(\.\d+)?)$/.test(at);
};

/** where thumbnails are taken from unless asked otherwise. */
export const DEFAULT_AT = THUMBNAIL_AT ?? "50%";
if (!isTimemark(DEFAULT_AT)) {
    log.error(
        `THUMBNAIL_AT must be a percentage, seconds or a timestamp, ` +
            `not "${DEFAULT_AT}": thumbnails won't be made`
    );
}

/**
 * saves the title's thumbnail from its video vid, at at, replacing the one
 * it has. rejects, keeping the old one, if ffmpeg fails or finds no frame.
 */
export const generateThumbnail = (
    source: string,
    title: string,
    vid: string,
    at: string
) =>
    new Promise<void>((resolve, reject) => {
        const folder = path.join(DIRECTORY, source, title);
        const tmp = path.join(folder, THUMBNAIL_TMP);
        fs.rmSync(tmp, { force: true });
        FFmpeg(path.join(folder, vid), { timeout: TIMEOUT })
            .screenshot(
                {
                    count: 1,
                    timemarks: [at],
                    size: "480x?",
                    filename: THUMBNAIL_TMP,
                },
                folder
            )
            .on("end", () => {
                // ffmpeg ends without a frame when at is past the end
                try {
                    fs.renameSync(tmp, path.join(folder, THUMBNAIL));
                } catch {
                    reject(new Error(`no frame at ${at}`));
                    return;
                }
                resolve();
            })
            .on("error", (err: Error, _stdout: string, stderr: string) => {
                fs.rmSync(tmp, { force: true });
                // the output (also in ffprobe's message) starts with a long
                // banner, so keep the first line and the last few, which say
                // what went wrong
                const lines = (err.message + "\n" + (stderr ?? ""))
                    .split("\n")
                    .map((line) => line.trim())
                    .filter((line) => line);
                const summary = new Set([lines[0], ...lines.slice(-3)]);
                reject(new Error(Array.from(summary).join("\n")));
            });
    });

type Job = {
    source: string;
    title: string;
    vid: string;
    at: string;
};

const queue: Job[] = [];
/** the job ffmpeg is working on. */
let current: Job | undefined;
/** failed videos and when they may be tried again. */
const failures = new Map<string, { count: number; retryAt: number }>();

const sameTitle = (job: Job | undefined, source: string, title: string) =>
    job !== undefined && job.source === source && job.title === title;

const runQueue = async () => {
    while ((current = queue.shift())) {
        const { source, title, vid, at } = current;
        const videoKey = [source, title, vid].join("/");
        try {
            await generateThumbnail(source, title, vid, at);
            failures.delete(videoKey);
            log.info(`thumbnail saved for ${source}/${title}`);
        } catch (error) {
            const count = (failures.get(videoKey)?.count ?? 0) + 1;
            const wait = Math.min(RETRY_FIRST * 2 ** (count - 1), RETRY_MAX);
            failures.set(videoKey, { count, retryAt: Date.now() + wait });
            const minutes = Math.round(wait / 60000);
            log.error(
                `thumbnail for ${videoKey} failed, retrying in ${minutes} min`,
                error instanceof Error ? error.message : error
            );
        }
    }
};

/**
 * queues a thumbnail for the title from its video vid. thumbnails are made
 * one at a time. does nothing without ffmpeg, if the title is already
 * queued or being made, or if this video failed and its retry time hasn't
 * come yet.
 */
export const queueThumbnail = (source: string, title: string, vid: string) => {
    if (!ffmpegExists || !isTimemark(DEFAULT_AT)) return;
    if (sameTitle(current, source, title)) return;
    if (queue.some((job) => sameTitle(job, source, title))) return;
    const failure = failures.get([source, title, vid].join("/"));
    if (failure && Date.now() < failure.retryAt) return;
    queue.push({ source, title, vid, at: DEFAULT_AT });
    if (!current) void runQueue();
};

/**
 * drops queued thumbnails that haven't started. used when the vite dev
 * plugin replaces this module, so two copies don't make the same thumbnails.
 */
export const clearThumbnailQueue = () => {
    queue.length = 0;
};
