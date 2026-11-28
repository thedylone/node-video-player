import { FC, useEffect, useRef } from "react";
import { Link } from "react-router";
import { Video } from "../shared/schema";
import SourceLabel from "./source";
import { sourceStyle } from "./source-color";
import { TagLink } from "./tag";
import styles from "./video.module.css";
import { watchedText } from "./watched";

type Timers = {
    start?: ReturnType<typeof setTimeout>;
    stop?: ReturnType<typeof setTimeout>;
};

/** plays a preview of vid a second from now, for ten seconds. */
const startPreview = (
    vid: HTMLVideoElement,
    timers: Timers,
    { controls }: { controls: boolean }
) => {
    timers.start = setTimeout(() => {
        vid.controls = controls;
        // e.g. the browser blocks it, or stopPreview's load() interrupts it
        vid.play()?.catch(() => {});
        timers.stop = setTimeout(() => stopPreview(vid, timers), 10000);
    }, 1000);
};

/** stops a preview, or keeps a waiting one from starting. */
const stopPreview = (vid: HTMLVideoElement, timers: Timers) => {
    clearTimeout(timers.start);
    clearTimeout(timers.stop);
    vid.controls = false;
    // back to the poster
    vid.load();
};

/** a screen that can't hover, e.g. a phone or tablet. */
const touchOnly = () =>
    typeof window.matchMedia === "function" &&
    window.matchMedia("(hover: none)").matches;

/** the card previewing on a touch screen. one plays at a time. */
let touchPreview: { stop: () => void } | undefined;

const VideoItem: FC<{ video: Video }> = ({ video }) => {
    // kept across renders, so a re-render can't lose a running timer
    const timers = useRef<Timers>({});
    const videoRef = useRef<HTMLVideoElement>(null);
    useEffect(() => {
        const current = timers.current;
        // don't start or stop a preview after the item is gone
        return () => {
            clearTimeout(current.start);
            clearTimeout(current.stop);
        };
    }, []);
    // without hover, the card in the middle of the screen previews, so
    // scrolling through the gallery shows them in turn. tapping still opens
    // the title (no controls to catch the tap)
    useEffect(() => {
        const vid = videoRef.current;
        if (!vid || !touchOnly() || typeof IntersectionObserver !== "function")
            return;
        const current = timers.current;
        let active = false;
        const self = {
            stop: () => {
                if (active) stopPreview(vid, current);
                active = false;
                if (touchPreview === self) touchPreview = undefined;
            },
        };
        const observer = new IntersectionObserver(
            ([entry]) => {
                if (!entry.isIntersecting) {
                    self.stop();
                    return;
                }
                if (touchPreview !== self) touchPreview?.stop();
                touchPreview = self;
                active = true;
                startPreview(vid, current, { controls: false });
            },
            // a band across the middle fifth of the screen
            { rootMargin: "-40% 0px -40% 0px" }
        );
        observer.observe(vid);
        return () => {
            observer.disconnect();
            if (touchPreview === self) touchPreview = undefined;
        };
    }, []);
    return (
        <article className={styles.card} style={sourceStyle(video.source)}>
            <Link className={styles.link} to={`/watch/${video.id}`}>
                <div className={styles.thumb}>
                    {/* shown until the thumbnail loads, or if it has none */}
                    <span className={styles.initial} aria-hidden="true">
                        {Array.from(video.title)[0]?.toUpperCase()}
                    </span>
                    <video
                        className={styles.preview}
                        src={encodeURI("/api/stream/" + video.id)}
                        poster={encodeURI("/api/thumbnail/" + video.id)}
                        muted
                        preload="none"
                        ref={videoRef}
                        onMouseEnter={(e) =>
                            startPreview(e.currentTarget, timers.current, {
                                controls: true,
                            })
                        }
                        onMouseLeave={(e) =>
                            stopPreview(e.currentTarget, timers.current)
                        }
                    ></video>
                </div>
                <h2 className={styles.title}>{video.title}</h2>
            </Link>
            <div className={styles.meta}>
                <SourceLabel source={video.source} />
                <span className="tabular">{watchedText(video.counter)}</span>
            </div>
            {video.tags.length > 0 && (
                <div className={styles.tags}>
                    {video.tags.map((tag) => (
                        <TagLink key={tag} tag={tag} />
                    ))}
                </div>
            )}
        </article>
    );
};

export default VideoItem;
