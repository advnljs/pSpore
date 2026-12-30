/**
 * Interface marks drawn as inline SVG. Glyphs such as 📌 or ✎ depend on the
 * host's fonts; many Linux installs lack them and show empty boxes instead.
 */
declare const PATHS: {
    readonly pin: readonly ["M9 4h6", "M10 4v5.5L7 13h10l-3-3.5V4", "M12 13v7"];
    readonly pencil: readonly ["M4 20h4L19 9l-4-4L4 16Z", "M13.5 6.5l4 4"];
    readonly close: readonly ["M6 6l12 12", "M18 6 6 18"];
    readonly child: readonly ["M6 4v7a3 3 0 0 0 3 3h10", "M15 10l4 4-4 4"];
    readonly spawn: readonly ["M5 4v6a3 3 0 0 0 3 3h5", "M17 10v6", "M14 13h6"];
    readonly back: readonly ["M19 12H5", "M11 6l-6 6 6 6"];
    readonly check: readonly ["M5 12.5l4.5 4.5L19 7.5"];
    readonly enter: readonly ["M19 5v6a3 3 0 0 1-3 3H6", "M10 10l-4 4 4 4"];
    readonly external: readonly ["M8 16 16 8", "M9.5 8H16v6.5"];
    readonly chevron: readonly ["M9.5 6l6 6-6 6"];
    readonly clock: readonly ["M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0", "M12 7.5V12l3 2"];
    readonly spinner: readonly ["M21 12a9 9 0 1 1-9-9"];
    readonly alert: readonly ["M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0", "M12 7.5v5", "M12 16v.2"];
    readonly stop: readonly ["M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0", "M6 6l12 12"];
};
export type UiIconName = keyof typeof PATHS;
export declare function uiIcon(name: UiIconName): SVGSVGElement;
export {};
//# sourceMappingURL=icons.d.ts.map