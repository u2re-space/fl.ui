/*
 * Filename: ExplorerMenu.ts
 * FullPath: modules/projects/fl.ui/src/ui/explorer/ExplorerMenu.ts
 * FIND:explorer-menu
 * WHY: Toolbar gear opens a compact dropdown of list options / actions.
 *      Storage + SAF management lives in Settings → Explorer.
 */

import { openUnifiedContextMenu, type ContextMenuEntry } from "./ContextMenu";
import {
    EXPLORER_SORT_OPTIONS,
    peekExplorerSort,
    writeExplorerSort,
    type ExplorerSortBy,
    type SortDirection
} from "./entry-sort";

export const openExplorerMenu = (anchor?: HTMLElement | null): void => {
    const prefs = peekExplorerSort();
    const rect = anchor?.getBoundingClientRect?.();
    const vw = Math.max(320, Number(globalThis.innerWidth || 0) || 360);
    const vh = Math.max(320, Number(globalThis.innerHeight || 0) || 640);
    const menuWidth = Math.min(244, Math.max(188, vw - 16));
    const x = rect
        ? Math.max(8, Math.min(rect.right - menuWidth, vw - menuWidth - 8))
        : Math.max(8, vw - menuWidth - 8);
    const y = rect ? Math.min(rect.bottom + 6, vh - 12) : 48;

    const sortChildren: ContextMenuEntry[] = EXPLORER_SORT_OPTIONS.map(([id, label]) => ({
        id: `sort-by-${id}`,
        label,
        checked: prefs.sortBy === id,
        action: () => {
            writeExplorerSort({ sortBy: id as ExplorerSortBy });
        }
    }));

    const orderChildren: ContextMenuEntry[] = (
        [
            ["asc", "Ascending"],
            ["desc", "Descending"]
        ] as Array<[SortDirection, string]>
    ).map(([id, label]) => ({
        id: `sort-dir-${id}`,
        label,
        checked: prefs.sortDir === id,
        action: () => {
            writeExplorerSort({ sortDir: id });
        }
    }));

    openUnifiedContextMenu({
        x,
        y,
        compact: false,
        items: [
            {
                id: "folders-first",
                label: "Folders first",
                checked: prefs.foldersFirst,
                action: () => {
                    writeExplorerSort({ foldersFirst: !prefs.foldersFirst });
                }
            },
            {
                id: "show-hidden",
                label: "Show hidden files (.dot)",
                checked: prefs.showHidden,
                action: () => {
                    writeExplorerSort({ showHidden: !prefs.showHidden });
                }
            },
            {
                id: "sort-by",
                label: "Sort by",
                icon: "sort-ascending",
                children: sortChildren,
                action: () => {}
            },
            {
                id: "sort-dir",
                label: "Order",
                icon: prefs.sortDir === "desc" ? "sort-descending" : "sort-ascending",
                children: orderChildren,
                action: () => {}
            }
        ]
    });
};

export default openExplorerMenu;
