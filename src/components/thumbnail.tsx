import { FC, useState } from "react";
import { regenerateThumbnail } from "../api";
import { Video } from "../shared/schema";
import styles from "./thumbnail.module.css";

/**
 * the title's thumbnail, with a way to make it again from another point in
 * its first video.
 */
const ThumbnailEditor: FC<{ video: Video }> = ({ video }) => {
    const [at, setAt] = useState("");
    // bumped after each remake, so the browser fetches the new image
    const [version, setVersion] = useState(0);
    const [missing, setMissing] = useState(false);
    const [status, setStatus] = useState("");
    const [busy, setBusy] = useState(false);
    const remake = async () => {
        setBusy(true);
        setStatus("Making the thumbnail…");
        try {
            await regenerateThumbnail({
                id: video.id,
                at: at.trim() || undefined,
            });
            setMissing(false);
            setVersion((v) => v + 1);
            setStatus("Saved.");
        } catch (error) {
            setStatus(
                "Couldn't make it: " +
                    (error instanceof Error ? error.message : String(error))
            );
        } finally {
            setBusy(false);
        }
    };
    const src =
        "/api/thumbnail/" +
        encodeURIComponent(video.id) +
        (version ? "?v=" + version : "");
    return (
        <section>
            <h2 className="heading">Thumbnail</h2>
            {missing ? (
                <p className={styles.missing}>No thumbnail yet.</p>
            ) : (
                <img
                    className={styles.preview}
                    src={src}
                    alt={`Thumbnail of ${video.title}`}
                    onError={() => setMissing(true)}
                />
            )}
            <div className={styles.row}>
                <input
                    type="text"
                    className={styles.input}
                    placeholder="Where, e.g. 25%, 90 or 1:30"
                    aria-label="Where in the first video to take it from"
                    value={at}
                    disabled={busy}
                    onChange={(e) => {
                        // don't let the surrounding <Form> submit on every key
                        e.stopPropagation();
                        setAt(e.target.value);
                    }}
                    onKeyDown={(e) => {
                        if (e.key !== "Enter") return;
                        e.preventDefault();
                        if (!busy) remake();
                    }}
                />
                <button
                    type="button"
                    className={styles.button}
                    disabled={busy}
                    onClick={remake}
                >
                    Remake
                </button>
            </div>
            <p className={styles.status} role="status">
                {status}
            </p>
        </section>
    );
};

export default ThumbnailEditor;
