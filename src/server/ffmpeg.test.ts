import * as fs from "fs";
import * as path from "path";
import request from "supertest";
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

describe("POST /api/thumbnails/regenerate", () => {
    const regenerate = (body: object) =>
        request(server.app)
            .post("/api/thumbnails/regenerate")
            .send(body)
            .then((res) => res);

    beforeEach(async () => {
        await server.updateDatabase();
        await drain();
        ffmpeg.state.jobs.length = 0;
    });

    test("with an id, replaces that thumbnail and responds when saved", async () => {
        fs.writeFileSync(thumbnail("done"), "old");
        const res = regenerate({ id: server.byTitle("done").id, at: "25%" });
        await vi.waitFor(() => expect(ffmpeg.state.jobs).toHaveLength(1));
        expect(lastJob().at).toBe("25%");
        succeed(lastJob());
        expect((await res).status).toBe(200);
        expect(fs.readFileSync(thumbnail("done"), "utf8")).toBe("");
    });

    test("without at, uses THUMBNAIL_AT", async () => {
        const res = regenerate({ id: server.byTitle("b").id });
        await vi.waitFor(() => expect(ffmpeg.state.jobs).toHaveLength(1));
        expect(lastJob().at).toBe("50%");
        succeed(lastJob());
        expect((await res).status).toBe(200);
    });

    test("past the end of the video, keeps the old thumbnail and says why", async () => {
        fs.writeFileSync(thumbnail("done"), "old");
        const res = regenerate({ id: server.byTitle("done").id, at: "9999" });
        await vi.waitFor(() => expect(ffmpeg.state.jobs).toHaveLength(1));
        succeedEmpty(lastJob());
        const { status, body } = await res;
        expect(status).toBe(500);
        expect(body.error).toBe("thumbnail failed: no frame at 9999");
        expect(fs.readFileSync(thumbnail("done"), "utf8")).toBe("old");
    });

    test("without an id, queues every title and responds at once", async () => {
        const res = await regenerate({ at: "10%" });
        expect(res.status).toBe(202);
        expect(res.body).toEqual({ count: 4, at: "10%" });
        await drain();
        expect(jobVideos().sort()).toEqual(
            ["a/2.mp4", "b/1.mp4", "c/1.mp4", "done/1.mp4"].map((x) =>
                path.join("s", x)
            )
        );
        expect(ffmpeg.state.jobs.every((job) => job.at === "10%")).toBe(true);
        expect(ffmpeg.state.mostRunning).toBe(1);
    });

    test("a title still waiting is made once, at the newest point", async () => {
        await regenerate({ at: "10%" });
        // the first title has started; the rest wait
        const res = await regenerate({ at: "90%" });
        expect(res.status).toBe(202);
        await drain();
        const ats = ffmpeg.state.jobs.map((job) => job.at);
        // the first again (it had started at 10%), the others once each
        expect(ats).toEqual(["10%", "90%", "90%", "90%", "90%"]);
    });

    test("tries a title whose last attempt failed straight away", async () => {
        const res = regenerate({ id: server.byTitle("b").id, at: "1%" });
        await vi.waitFor(() => expect(ffmpeg.state.jobs).toHaveLength(1));
        fail(lastJob(), "broken video");
        expect((await res).status).toBe(500);
        const again = regenerate({ id: server.byTitle("b").id, at: "2%" });
        await vi.waitFor(() => expect(ffmpeg.state.jobs).toHaveLength(2));
        succeed(lastJob());
        expect((await again).status).toBe(200);
    });

    test("a failed remake doesn't hold the video back from automatic ones", async () => {
        const b = server.byTitle("b");
        const res = regenerate({ id: b.id, at: "9999" });
        await vi.waitFor(() => expect(ffmpeg.state.jobs).toHaveLength(1));
        succeedEmpty(lastJob());
        expect((await res).status).toBe(500);
        expect(server.log.error).toHaveBeenCalledWith(
            "thumbnail for s/b/1.mp4 at 9999 failed",
            "no frame at 9999"
        );
        fs.rmSync(thumbnail("b"));
        await server.updateDatabase();
        expect(ffmpeg.state.jobs).toHaveLength(2);
    });

    test.each(["", "middle", "101%", "-5", "1:2", 50])(
        "rejects at %j",
        async (at) => {
            const res = await regenerate({ at });
            expect(res.status).toBe(400);
            expect(ffmpeg.state.jobs).toHaveLength(0);
        }
    );

    test.each(["25%", "100%", "12.5%", "90", "0.5", "1:30", "01:02:03.5"])(
        "accepts at %j",
        async (at) => {
            const res = await regenerate({ at });
            expect(res.status).toBe(202);
        }
    );

    test("404s for an unknown id", async () => {
        expect((await regenerate({ id: "nope" })).status).toBe(404);
    });

    test("503s without ffmpeg", async () => {
        server = await loadServer({ files: { "s/a/1.mp4": "" } });
        await server.updateDatabase();
        const res = await regenerate({ id: server.byTitle("a").id });
        expect(res.status).toBe(503);
    });
});
