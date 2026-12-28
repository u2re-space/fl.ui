/*
 * Filename: rail-menu.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/rail-menu.ts
 * Reason for changes: Rail sidebars expose Open in app for sibling SKU views in PWA/Capacitor.
 */

import { openUnifiedContextMenu } from "fl-ui/explorer/ContextMenu";
import { openSiblingViewInApp } from "./action-registry";

const RAIL_SIBLING_VIEWS = new Set(["viewer", "explorer", "workcenter", "network", "calendar"]);

/** Attach right-click / long-press menu: Open + Open in app for sibling SKU rail entries. */
export function bindRailItemMenu(el: HTMLElement, opts: { view: string; open: () => void }): void {
    el.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const items = [
            {
                id: "open",
                label: "Open",
                icon: "arrow-square-out",
                action: () => opts.open()
            }
        ];
        if (RAIL_SIBLING_VIEWS.has(opts.view)) {
            items.push({
                id: "open-in-app",
                label: "Open in app…",
                icon: "arrow-square-out",
                action: () => {
                    void openSiblingViewInApp(opts.view, { fallback: "new-tab" });
                }
            });
        }
        openUnifiedContextMenu({
            x: ev.clientX,
            y: ev.clientY,
            items,
            compact: true
        });
    });
}
