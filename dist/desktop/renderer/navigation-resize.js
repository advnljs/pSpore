import { MIN_ARTICLE_WIDTH, MIN_CONVERSATION_WIDTH } from "./article-split.js";
const WIDTH_KEY = "pspore.desktop.navigationWidth";
const DEFAULT_WIDTH = 300;
const MIN_WIDTH = 248;
// At 1321px the inline inspector (340px) and chat (500px) also need to fit.
const MAX_WIDTH = 432;
const KEY_STEP = 16;
export function bindNavigationResize(grid, handle, onLayout) {
    let preferred = DEFAULT_WIDTH;
    try {
        const saved = Number(localStorage.getItem(WIDTH_KEY));
        if (saved >= MIN_WIDTH && saved <= MAX_WIDTH)
            preferred = Math.round(saved);
    }
    catch {
        // Storage may be disabled. The sidebar still works for this window.
    }
    let width = 0;
    let maximum = MAX_WIDTH;
    const apply = (value) => {
        const next = Math.max(MIN_WIDTH, Math.min(maximum, Math.round(value)));
        if (next === width)
            return;
        const initial = width === 0;
        width = next;
        grid.style.setProperty("--navigation-width", `${width}px`);
        handle.setAttribute("aria-valuenow", String(width));
        if (!initial)
            onLayout();
    };
    const fit = () => {
        // Leave room for both panes even if the document is opened after the drag.
        // A temporary window constraint must not replace the user's preference.
        const gap = Number.parseFloat(getComputedStyle(grid).columnGap);
        const free = grid.clientWidth - 2 * gap - MIN_CONVERSATION_WIDTH - MIN_ARTICLE_WIDTH;
        maximum = window.innerWidth <= 1_160 ? MAX_WIDTH : Math.max(MIN_WIDTH, Math.min(MAX_WIDTH, Math.floor(free)));
        handle.setAttribute("aria-valuemax", String(maximum));
        apply(preferred);
    };
    const save = () => {
        preferred = width;
        try {
            localStorage.setItem(WIDTH_KEY, String(preferred));
        }
        catch {
            // Keep the in-memory preference when storage is unavailable.
        }
    };
    handle.setAttribute("aria-valuemin", String(MIN_WIDTH));
    fit();
    window.addEventListener("resize", fit);
    let drag;
    handle.addEventListener("pointerdown", (event) => {
        if (drag || event.button !== 0)
            return;
        event.preventDefault();
        handle.setPointerCapture(event.pointerId);
        drag = { id: event.pointerId, x: event.clientX, width };
        grid.dataset["resizing"] = "true";
    });
    handle.addEventListener("pointermove", (event) => {
        if (drag?.id === event.pointerId)
            apply(drag.width + event.clientX - drag.x);
    });
    const finish = (event) => {
        if (drag?.id !== event.pointerId)
            return;
        if (event.type !== "pointerup")
            apply(preferred);
        else if (width !== drag.width)
            save();
        drag = undefined;
        delete grid.dataset["resizing"];
    };
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("lostpointercapture", finish);
    handle.addEventListener("dblclick", () => {
        apply(DEFAULT_WIDTH);
        save();
    });
    handle.addEventListener("keydown", (event) => {
        if (drag)
            return;
        switch (event.key) {
            case "ArrowLeft":
                apply(width - KEY_STEP);
                break;
            case "ArrowRight":
                apply(width + KEY_STEP);
                break;
            case "Home":
                apply(MIN_WIDTH);
                break;
            case "End":
                apply(maximum);
                break;
            case "Enter":
                apply(DEFAULT_WIDTH);
                break;
            default: return;
        }
        event.preventDefault();
        save();
    });
}
//# sourceMappingURL=navigation-resize.js.map