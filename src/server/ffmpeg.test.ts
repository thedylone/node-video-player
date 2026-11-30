import * as fs from "fs";
import * as path from "path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { loadServer, TestServer } from "./test-server";

/**
 * a fake fluent-ffmpeg. each screenshot becomes a job that stays running
 * until the test finishes it with succeed() or fail().
 */
const ffmpeg = vi.hoisted(() => {
    type Handler = (...args: unknown[]) => void;
    type Job = {
        video: string;
        output: string;
        at: string;
        handlers: { [event: string]: Handler };
    };
    const state = { jobs: [] as Job[], running: 0, mostRunning: 0 };
    const FFmpeg = (video: string) => {
        const job: Job = { video, output: "", at: "", handlers: {} };
        const command = {
            screenshot: (
                options: { filename: string; timemarks: string[] },
                folder: string
            ) => {
                job.output = folder + "/" + options.filename;
                job.at = options.timemarks[0];
                state.jobs.push(job);
                state.running++;
                state.mostRunning = Math.max(state.mostRunning, state.running);
                return command;
            },
            on: (event: string, handler: Handler) => {
                job.handlers[event] = handler;
                return command;
            },
        };
        return command;
    };
    FFmpeg.setFfmpegPath = () => {};
    FFmpeg.setFfprobePath = () => {};
    return { FFmpeg, state };
});

vi.mock("fluent-ffmpeg", () => ({ default: ffmpeg.FFmpeg }));

type Job = (typeof ffmpeg.state.jobs)[number];

/** finishes the job, saving its thumbnail. */
const succeed = (job: Job) => {
    ffmpeg.state.running--;
    fs.writeFileSync(job.output, "");
    job.handlers.end();
};

/** finishes the job without a frame, as ffmpeg does past the end. */
const succeedEmpty = (job: Job) => {
    ffmpeg.state.running--;
    job.handlers.end();
};

/** fails the job with this message. */
const fail = (job: Job, message: string) => {
    ffmpeg.state.running--;
    job.handlers.error(new Error(message), "", "");
};

/** lets the queue move on after a job finishes. */
const settle = () => new Promise((resolve) => setImmediate(resolve));

const lastJob = () => ffmpeg.state.jobs[ffmpeg.state.jobs.length - 1];

const jobVideos = () =>
    ffmpeg.state.jobs.map((job) => path.relative(server.directory, job.video));

let server: TestServer;

beforeEach(async () => {
    Object.assign(ffmpeg.state, { jobs: [], running: 0, mostRunning: 0 });
    vi.useFakeTimers({ toFake: ["Date"] });
    server = await loadServer({
        ffmpeg: true,
        files: {
            "s/a/2.mp4": "",
            "s/a/10.mp4": "",
            "s/b/1.mp4": "",
            "s/c/1.mp4": "",
            "s/done/1.mp4": "",
            "s/done/tn.png": "",
            "s/empty/notes.txt": "",
        },
    });
});

afterEach(() => {
    server.clearThumbnailQueue();
    vi.useRealTimers();
});

// P3-05
describe("thumbnails", () => {
    test("are made one at a time, from each title's first video", async () => {
        await server.updateDatabase();
        expect(jobVideos()).toEqual([path.join("s", "a", "2.mp4")]);
        while (ffmpeg.state.running) {
            succeed(lastJob());
            await settle();
        }
        expect(jobVideos()).toEqual([
            path.join("s", "a", "2.mp4"),
            path.join("s", "b", "1.mp4"),
            path.join("s", "c", "1.mp4"),
        ]);
        expect(ffmpeg.state.mostRunning).toBe(1);
        expect(fs.existsSync(path.join(server.directory, "s/c/tn.png"))).toBe(
            true
        );
        expect(server.log.info).toHaveBeenCalledWith("thumbnail saved for s/c");
    });

    test("a title isn't queued twice", async () => {
        await server.updateDatabase();
        await server.updateDatabase();
        while (ffmpeg.state.running) {
            succeed(lastJob());
            await settle();
        }
        expect(ffmpeg.state.jobs).toHaveLength(3);
        // every title has tn.png now
        await server.updateDatabase();
        expect(ffmpeg.state.jobs).toHaveLength(3);
    });

    test("a failed video waits 5 minutes, then twice as long each time", async () => {
        fs.rmSync(path.join(server.directory, "s/b"), { recursive: true });
        fs.rmSync(path.join(server.directory, "s/c"), { recursive: true });
        const attempt = async (minutes: number) => {
            vi.setSystemTime(start + minutes * 60 * 1000);
            const before = ffmpeg.state.jobs.length;
            await server.updateDatabase();
            const started = ffmpeg.state.jobs.length > before;
            if (started) {
                fail(lastJob(), "broken video");
                await settle();
            }
            return started;
        };
        const start = Date.now();
        expect(await attempt(0)).toBe(true);
        expect(server.log.error).toHaveBeenCalledWith(
            "thumbnail for s/a/2.mp4 failed, retrying in 5 min",
            expect.stringContaining("broken video")
        );
        expect(await attempt(4)).toBe(false);
        expect(await attempt(5)).toBe(true);
        // 10 minutes after the second failure
        expect(await attempt(14)).toBe(false);
        expect(await attempt(15)).toBe(true);
    });

    test("a new first video is tried at once", async () => {
        fs.rmSync(path.join(server.directory, "s/b"), { recursive: true });
        fs.rmSync(path.join(server.directory, "s/c"), { recursive: true });
        await server.updateDatabase();
        fail(ffmpeg.state.jobs[0], "broken video");
        await settle();
        fs.writeFileSync(path.join(server.directory, "s/a/1.mp4"), "");
        await server.updateDatabase();
        expect(jobVideos()).toEqual([
            path.join("s", "a", "2.mp4"),
            path.join("s", "a", "1.mp4"),
        ]);
    });

    test("clearThumbnailQueue drops jobs that haven't started", async () => {
        await server.updateDatabase();
        server.clearThumbnailQueue();
        succeed(ffmpeg.state.jobs[0]);
        await settle();
        expect(ffmpeg.state.jobs).toHaveLength(1);
        // and they can be queued again
        await server.updateDatabase();
        expect(ffmpeg.state.jobs).toHaveLength(2);
    });
});

/** finishes every job, including ones queued meanwhile. */
const drain = async () => {
    while (ffmpeg.state.running) {
        succeed(lastJob());
        await settle();
    }
};

const thumbnail = (title: string) =>
    path.join(server.directory, "s", title, "tn.png");

describe("THUMBNAIL_AT", () => {
    test("is where thumbnails are taken from", async () => {
        server = await loadServer({
            ffmpeg: true,
            thumbnailAt: "1:30",
            files: { "s/a/1.mp4": "" },
        });
        await server.updateDatabase();
        expect(lastJob().at).toBe("1:30");
    });

    test("defaults to the middle", async () => {
        await server.updateDatabase();
        expect(lastJob().at).toBe("50%");
    });

    test("an invalid one is logged and makes no thumbnails", async () => {
        server = await loadServer({
            ffmpeg: true,
            thumbnailAt: "middle",
            files: { "s/a/1.mp4": "" },
        });
        await server.updateDatabase();
        expect(ffmpeg.state.jobs).toHaveLength(0);
        expect(server.log.error).toHaveBeenCalledWith(
            expect.stringContaining('not "middle"')
        );
    });
});

// P6-02
describe("npm run thumbnails", () => {
    /** runs the command, finishing each thumbnail with finish. */
    const run = async (
        args: string[],
        finish: (job: Job) => void = succeed
    ) => {
        const { run } = await import("./thumbnails");
        const lines: string[] = [];
        let code: number | undefined;
        const done = run(args, (line) => lines.push(line)).then(
            (c) => (code = c)
        );
        // finish thumbnails as the command starts them, until it ends
        let finished = 0;
        while (code === undefined) {
            await settle();
            for (const job of ffmpeg.state.jobs.slice(finished)) {
                finished++;
                finish(job);
            }
        }
        await done;
        return { code, lines, ats: ffmpeg.state.jobs.map((job) => job.at) };
    };

    beforeEach(async () => {
        // the server's own thumbnails, so only the command's jobs are left
        await server.updateDatabase();
        await drain();
        ffmpeg.state.jobs.length = 0;
    });

    test("remakes every title's thumbnail, one at a time", async () => {
        fs.writeFileSync(thumbnail("done"), "old");
        const { code, lines, ats } = await run([]);
        expect(code).toBe(0);
        expect(jobVideos().sort()).toEqual(
            ["a/2.mp4", "b/1.mp4", "c/1.mp4", "done/1.mp4"].map((x) =>
                path.join("s", x)
            )
        );
        expect(ats).toEqual(["50%", "50%", "50%", "50%"]);
        expect(ffmpeg.state.mostRunning).toBe(1);
        expect(fs.readFileSync(thumbnail("done"), "utf8")).toBe("");
        expect(lines[0]).toBe("making 4 thumbnails at 50%");
        expect(lines).toContain("[4/4] s/done: saved");
        expect(lines[lines.length - 1]).toBe("done: 4 saved, 0 failed");
    });

    test.each([
        [["--at", "25%"], "25%"],
        [["--at=1:30"], "1:30"],
    ])("%j takes them there", async (args, at) => {
        const { code, ats } = await run(args);
        expect(code).toBe(0);
        expect(ats).toEqual([at, at, at, at]);
    });

    test("can be limited to sources and titles", async () => {
        fs.mkdirSync(path.join(server.directory, "t/x"), { recursive: true });
        fs.writeFileSync(path.join(server.directory, "t/x/1.mp4"), "");
        fs.mkdirSync(path.join(server.directory, "t/y"));
        fs.writeFileSync(path.join(server.directory, "t/y/1.mp4"), "");
        const { lines } = await run(["s/b", "t/"]);
        expect(jobVideos().sort()).toEqual(
            ["s/b/1.mp4", "t/x/1.mp4", "t/y/1.mp4"].map((x) =>
                path.join(...x.split("/"))
            )
        );
        expect(lines[0]).toBe("making 3 thumbnails at 50%");
    });

    test("keeps the old one when there is no frame there, and exits 1", async () => {
        fs.writeFileSync(thumbnail("done"), "old");
        const { code, lines } = await run(
            ["--at", "9999", "s/done", "s/b"],
            (job) =>
                job.video.includes("done") ? succeedEmpty(job) : succeed(job)
        );
        expect(code).toBe(1);
        expect(fs.readFileSync(thumbnail("done"), "utf8")).toBe("old");
        expect(lines).toContain(
            "[2/2] s/done: failed, kept the old one: no frame at 9999"
        );
        expect(lines[lines.length - 1]).toBe("done: 1 saved, 1 failed");
    });

    test("doesn't leave the server's queue waiting after a failure", async () => {
        await run([], (job) => fail(job, "broken video"));
        fs.rmSync(thumbnail("b"));
        await server.updateDatabase();
        // the server tries b at once: the command's failures are its own
        expect(jobVideos()).toContain(path.join("s", "b", "1.mp4"));
    });

    test.each([
        [["--at", "middle"], 'can\'t take thumbnails at "middle"'],
        [["--at", "101%"], 'can\'t take thumbnails at "101%"'],
        [["--at"], 'can\'t take thumbnails at ""'],
        [["--all"], "unknown option --all"],
        [["nope"], "no titles with videos match nope"],
        [["s/empty"], "no titles with videos match s/empty"],
    ])("%j exits 2 without making any", async (args, message) => {
        const { code, lines } = await run(args);
        expect(code).toBe(2);
        expect(lines[0]).toContain(message);
        expect(ffmpeg.state.jobs).toHaveLength(0);
    });

    test("--help prints how to use it", async () => {
        const { code, lines } = await run(["--help"]);
        expect(code).toBe(0);
        expect(lines[0]).toMatch(/^usage: npm run thumbnails/);
    });

    test("needs ffmpeg", async () => {
        server = await loadServer({ files: { "s/a/1.mp4": "" } });
        const { code, lines } = await run([]);
        expect(code).toBe(2);
        expect(lines[0]).toContain("FFMPEG_PATH and FFPROBE_PATH must be set");
    });

    test("says when DIRECTORY can't be read", async () => {
        fs.rmSync(server.directory, { recursive: true });
        const { code, lines } = await run([]);
        expect(code).toBe(2);
        expect(lines[0]).toMatch(/^can't read .*videos: ENOENT/);
    });
});
