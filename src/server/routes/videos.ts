import { Router } from "express";
import * as path from "path";
import { DIRECTORY } from "../config";
import {
    DEFAULT_ORDER,
    deleteTitle,
    getVideos,
    SortKey,
    SortOrder,
    sortVideos,
} from "../db";
import {
    DEFAULT_AT,
    ffmpegExists,
    isTimemark,
    regenerateThumbnail,
    THUMBNAIL,
} from "../ffmpeg";
import { HttpError, requireVideo } from "../http";
import { log } from "../log";

export const router = Router();

const isSortKey = (key: unknown): key is SortKey =>
    typeof key === "string" &&
    Object.prototype.hasOwnProperty.call(DEFAULT_ORDER, key);

/**
 * GET list of videos in the database.
 * filters by source and searches for title and tags.
 * sorts by sort (added, name or count; default added) in order (asc or desc;
 * default newest, A-Z and most watched first).
 * access by /api/videos?filter=<source>&search=<search>&sort=<key>&order=<order>
 */
router.get("/videos", (req, res) => {
    const filter = req.query.filter?.toString().split(",");
    const search = req.query.search?.toString().toLowerCase() ?? "";
    const sort = req.query.sort ?? "added";
    if (!isSortKey(sort))
        throw new HttpError(400, "sort must be added, name or count");
    const order = req.query.order;
    if (order !== undefined && order !== "asc" && order !== "desc")
        throw new HttpError(400, "order must be asc or desc");
    const videos = getVideos(search, filter);
    res.json(sortVideos(videos, sort, order as SortOrder | undefined));
});

/**
 * GET video data by id.
 * access by /api/videos/id/<id>
 * returns 404 if id not found.
 */
router.get("/videos/id/:id", (req, res) => {
    res.json(requireVideo(req.params.id));
});

/**
 * DELETE deletes the title's folder from disk and removes it from the
 * database.
 * access by DELETE /api/videos/id/<id>
 * returns 404 if id not found.
 */
router.delete("/videos/id/:id", async (req, res) => {
    await deleteTitle(requireVideo(req.params.id));
    res.status(200).send("200 OK");
});

/**
 * GET list of sources in the database.
 * with a search, only sources with matching videos are listed.
 * access by /api/sources?search=<search>
 */
router.get("/sources", (req, res) => {
    const search = req.query.search?.toString().toLowerCase() ?? "";
    const sources = new Set(getVideos(search).map((x) => x.source));
    res.json(Array.from(sources));
});

/**
 * GET thumbnail png of a title.
 * access by /api/thumbnail/<id>
 * returns 404 if id not found or the title has no thumbnail.
 */
router.get("/thumbnail/:id", (req, res, next) => {
    const video = requireVideo(req.params.id);
    const thumbnail = path.resolve(
        DIRECTORY,
        video.source,
        video.title,
        THUMBNAIL
    );
    // the path comes from the scan, not the request, so dotted folders
    // (e.g. a DIRECTORY inside a hidden folder) are fine
    res.sendFile(thumbnail, { dotfiles: "allow" }, (error) => {
        // headers are already sent if the client went away mid-transfer
        if (!error || res.headersSent) return;
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            next(new HttpError(404));
            return;
        }
        next(error);
    });
});

/**
 * POST makes thumbnails again at at, replacing the ones there are.
 * at is a percentage ("25%"), seconds ("90") or a timestamp ("1:30");
 * default THUMBNAIL_AT. with an id, makes that title's thumbnail and
 * responds when it is saved, or with 500 and why if it failed. without one,
 * queues every title's and responds 202 with how many at once.
 * access by POST /api/thumbnails/regenerate with body of {id?: <id>, at?: <at>}
 */
router.post("/thumbnails/regenerate", async (req, res) => {
    const at = req.body.at ?? DEFAULT_AT;
    if (typeof at !== "string" || !isTimemark(at)) {
        throw new HttpError(
            400,
            "at must be a percentage (25%), seconds (90) or a timestamp (1:30)"
        );
    }
    if (!ffmpegExists) throw new HttpError(503, "ffmpeg is not configured");
    if (req.body.id !== undefined) {
        const video = requireVideo(req.body.id);
        if (!video.vids.length) throw new HttpError(409, "title has no videos");
        try {
            await regenerateThumbnail(
                video.source,
                video.title,
                video.vids[0],
                at
            );
        } catch (error) {
            const reason = error instanceof Error ? error.message : "";
            throw new HttpError(
                500,
                `thumbnail failed: ${reason.split("\n")[0]}`
            );
        }
        res.status(200).send("200 OK");
        return;
    }
    const videos = getVideos("").filter((video) => video.vids.length);
    for (const video of videos) {
        // failures are logged by the queue
        regenerateThumbnail(video.source, video.title, video.vids[0], at).catch(
            () => {}
        );
    }
    log.info(`regenerating ${videos.length} thumbnails at ${at}`);
    res.status(202).json({ count: videos.length, at });
});
