import Elk from "elkjs/lib/elk-api.js";
import workerUrl from "elkjs/lib/elk-worker.min.js?url";

// Keep compound layout off the UI thread while a user pans or switches diagrams.
export const elk = new Elk({ workerUrl, algorithms: ["layered"] });
