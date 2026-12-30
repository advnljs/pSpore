/**
 * Interface marks drawn as inline SVG. Glyphs such as 📌 or ✎ depend on the
 * host's fonts; many Linux installs lack them and show empty boxes instead.
 */
const PATHS = {
    pin: ["M9 4h6", "M10 4v5.5L7 13h10l-3-3.5V4", "M12 13v7"],
    pencil: ["M4 20h4L19 9l-4-4L4 16Z", "M13.5 6.5l4 4"],
    close: ["M6 6l12 12", "M18 6 6 18"],
    child: ["M6 4v7a3 3 0 0 0 3 3h10", "M15 10l4 4-4 4"],
    spawn: ["M5 4v6a3 3 0 0 0 3 3h5", "M17 10v6", "M14 13h6"],
    back: ["M19 12H5", "M11 6l-6 6 6 6"],
    check: ["M5 12.5l4.5 4.5L19 7.5"],
    enter: ["M19 5v6a3 3 0 0 1-3 3H6", "M10 10l-4 4 4 4"],
    external: ["M8 16 16 8", "M9.5 8H16v6.5"],
    chevron: ["M9.5 6l6 6-6 6"],
    clock: ["M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0", "M12 7.5V12l3 2"],
    spinner: ["M21 12a9 9 0 1 1-9-9"],
    alert: ["M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0", "M12 7.5v5", "M12 16v.2"],
    stop: ["M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0", "M6 6l12 12"],
};
export function uiIcon(name) {
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("aria-hidden", "true");
    svg.setAttribute("class", `ui-icon ui-icon-${name}`);
    for (const d of PATHS[name]) {
        const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
        path.setAttribute("d", d);
        svg.append(path);
    }
    return svg;
}
//# sourceMappingURL=icons.js.map