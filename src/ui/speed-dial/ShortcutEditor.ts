/*
 * Filename: ShortcutEditor.ts
 * FullPath: modules/projects/fl.ui/src/ui/speed-dial/ShortcutEditor.ts
 * Change date and time: 12.45.00_03.08.2026
 * Reason for changes: Widget span/kind/clock/search fields in the shortcut editor.
 */
import { registerModalDialogBack } from "fl-ui/containers/modal/modal-back";
import { closeDialogWithMotion, startDialogEnter } from "fl-ui/containers/motion";
import {
    ICON_DISPLAY_OPTIONS,
    TILE_SHAPE_OPTIONS,
    isTileShapeValue,
    normalizeIconDisplay,
    type IconDisplayMode
} from "./tile-icon";
import {
    ICON_BITMAP_SCALE_OPTIONS,
    defaultOpenLinkTargetForHref,
    normalizeItemIconBitmapScale
} from "./launcher-state";
import {
    ANDROID_WIDGET_CLICK_ACTION_OPTIONS,
    DEFAULT_WIDGET_SEARCH_ENGINE,
    WIDGET_CLOCK_ACTION_OPTIONS,
    WIDGET_SEARCH_ENGINE_OPTIONS,
    WIDGET_SEARCH_ENTER_KEY_HINT_OPTIONS,
    normalizeAndroidWidgetClickAction,
    normalizeWidgetClockAction,
    normalizeWidgetSearchEngine,
    normalizeWidgetSearchEnterKeyHint
} from "./widgets";
import { attachIconResourcePickButton } from "./icon-resource-picker";
import { getLauncherBridgeForSpeedDial } from "./action-registry";
import { bindColorField, colorFieldMarkup } from "./color-picker";

/** WHY: Match context-menu pin — Settings may not have applied data-theme yet. */
function resolveEditorTheme(): "light" | "dark" {
    const root = document.documentElement;
    const pinned = String(root.getAttribute("data-theme") || "").trim().toLowerCase();
    if (pinned === "light" || pinned === "dark") return pinned;
    const scheme = String(root.getAttribute("data-scheme") || "").trim().toLowerCase();
    if (scheme === "light" || scheme === "dark") return scheme;
    try {
        const stored = String(localStorage.getItem("rs-appearance-theme") || "").trim().toLowerCase();
        if (stored === "light" || stored === "dark") return stored;
    } catch {
        // private mode
    }
    return typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark";
}

function synthesizeViewHref(view: string, openLinkTarget = "inline"): string {
    const id = String(view || "").trim().replace(/^#/, "").replace(/^\/+/, "");
    if (!id) return "";
    const target = String(openLinkTarget || "inline").trim().toLowerCase();
    /* WHY: native=1 only for native-window; inline / new-tab stay in-shell / tab without mono flag. */
    const native = target === "native-window" || target === "native" || target === "window" ? "&native=1" : "";
    return `/${id}?shell=environment${native}&view=${encodeURIComponent(id)}`;
}

/** WHY: Coerce fest refs / odd wrappers into a plain string for form controls. */
function asDraftText(value: unknown, fallback = ""): string {
    if (value == null) return fallback;
    if (typeof value === "object" && value !== null && "value" in (value as object)) {
        const inner = (value as { value: unknown }).value;
        if (inner == null) return fallback;
        return String(inner);
    }
    const text = String(value);
    return text || fallback;
}

function fillTextControl(
    el: HTMLInputElement | HTMLTextAreaElement | null,
    value: string
): void {
    if (!el) return;
    el.value = value;
    /* COMPAT: some UA / CSS paths still paint from the attribute for first paint. */
    if (el instanceof HTMLInputElement) el.setAttribute("value", value);
}

export type ShortcutActionOption = {
    value: string;
    label: string;
};

export type ShortcutViewOption = {
    value: string;
    label: string;
};

export type ShortcutEditorDraft = {
    label: string;
    icon: string;
    action: string;
    view: string;
    href: string;
    description: string;
    /** Tile shape: circle, squircle, square, rounded, blob, hexagon, diamond, star, badge, heart, clover, flower, egg, tear, wavy, shapeless */
    shape: string;
    /** glyph | masked | masked-inverse | colored */
    iconDisplay: IconDisplayMode | string;
    /** Resource for non-glyph modes (URL / data: / android-icon:) */
    iconUrl: string;
    /** Plate background color (#rrggbb or auto). */
    figureColor?: string;
    /** Masked glyph color (#rrggbb or auto). */
    iconColor?: string;
    /**
     * Per-tile bitmap zoom: `auto` | `compact` | `fit` | `fill` | `zoom` | `max` | `ultra` | `extreme`.
     */
    iconScale?: string;
    /** Open link: native immersive vs inline env window (same tab). */
    openLinkTarget: string;
    /** Android package for launch-app tiles — seeds icon picker variants. */
    packageName?: string;
    /** Optional explicit activity for launch-app; blank = app default. */
    componentName?: string;
    /** Optional app shortcut id to launch instead of app default. */
    shortcutId?: string;
    widgetKind?: string;
    spanCols?: number;
    spanRows?: number;
    clockFormat?: string;
    clockAction?: string;
    /** Native Android widget tap action: `native` (default) | `none` (pass to tile). */
    androidWidgetClickAction?: string;
    /** Tile Action executed when native widget tap passes through (requires Tap action = Do nothing). */
    widgetAction?: string;
    /** True when editing an actual widget tile (Action select edits secondary tile Action). */
    widgetTile?: boolean;
    searchEngine?: string;
    searchUrl?: string;
    searchEnterKeyHint?: string;
};

type ShortcutEditorOptions = {
    mode: "create" | "edit";
    initial: ShortcutEditorDraft;
    actionOptions: ShortcutActionOption[];
    viewOptions: ShortcutViewOption[];
    onSave: (draft: ShortcutEditorDraft) => void;
    onDelete?: () => void;
    isViewAction?: (action: string) => boolean;
    isHrefAction?: (action: string) => boolean;
    isWidgetAction?: (action: string) => boolean;
    registerForBackNavigation?: boolean;
};

const isDefaultViewAction = (action: string): boolean => action === "open-view";
const isDefaultHrefAction = (action: string): boolean => action === "open-link";

const setSelectOptions = (
    select: HTMLSelectElement | null,
    options: Array<{ value: string; label: string }>,
    selectedValue: string,
    placeholder?: { value: string; label: string }
): void => {
    if (!select) return;
    select.innerHTML = "";
    if (placeholder) {
        const placeholderOption = document.createElement("option");
        placeholderOption.value = placeholder.value;
        placeholderOption.textContent = placeholder.label;
        placeholderOption.selected = selectedValue === placeholder.value;
        select.append(placeholderOption);
    }
    for (const option of options) {
        const node = document.createElement("option");
        node.value = option.value;
        node.textContent = option.label;
        node.selected = option.value === selectedValue;
        select.append(node);
    }
    if (selectedValue && !options.some((option) => option.value === selectedValue)) {
        const fallbackOption = document.createElement("option");
        fallbackOption.value = selectedValue;
        fallbackOption.textContent = selectedValue;
        fallbackOption.selected = true;
        select.append(fallbackOption);
    }
    /* INVARIANT: selectedIndex must reflect draft even if option.selected races. */
    if (selectedValue) select.value = selectedValue;
};

export const openShortcutEditor = (options: ShortcutEditorOptions): void => {
    const {
        mode,
        initial,
        actionOptions,
        viewOptions,
        onSave,
        onDelete,
        isViewAction = isDefaultViewAction,
        isHrefAction = isDefaultHrefAction,
        isWidgetAction = (action: string) => action === "widget",
        registerForBackNavigation = false
    } = options;

    /*
     * WHY: <dialog>.showModal() promotes to the top layer — beats overlay
     * `pointer-events: none` hosts, shell chrome z-index, and open ui-window frames.
     * Drop `modal-form` so global `.modal-form { contain: strict }` never attaches.
     */
    const modal = document.createElement("dialog");
    modal.className = "speed-dial-editor";
    const theme = resolveEditorTheme();
    modal.dataset.theme = theme;
    /*
     * WHY: global `:where(label) { pointer-events: none }` (fl.ui normalize) makes
     * wrapper <label> fields untouchable — clicks fall through to `.modal-fields`.
     * Use <div class="modal-field"> + <label for> so controls stay hittable.
     */
    modal.innerHTML = `
        <form class="speed-dial-editor__form" data-theme="${theme}" autocomplete="off">
            <header class="modal-header">
                <h2 class="modal-title">${mode === "create" ? "Create shortcut" : "Edit shortcut"}</h2>
                <p class="modal-description">Configure quick access tiles for frequently used views or links.</p>
            </header>
            <div class="modal-fields">
                <div class="modal-field">
                    <label for="sd-edit-label">Label</label>
                    <input id="sd-edit-label" name="label" type="text" minlength="1" required />
                </div>
                <div class="modal-field">
                    <label for="sd-edit-icon-display">Icon display</label>
                    <select id="sd-edit-icon-display" name="iconDisplay">
                        ${ICON_DISPLAY_OPTIONS.map(
                            (o) => `<option value="${o.value}">${o.label}</option>`
                        ).join("")}
                    </select>
                </div>
                <div class="modal-field" data-field="icon-glyph">
                    <label for="sd-edit-icon">Icon (Phosphor name)</label>
                    <input id="sd-edit-icon" name="icon" type="text" placeholder="phosphor icon name" />
                </div>
                <div class="modal-field" data-field="icon-url">
                    <label for="sd-edit-icon-url">Icon resource</label>
                    <div class="sd-icon-resource-row">
                        <input id="sd-edit-icon-url" name="iconUrl" type="text" inputmode="url" autocomplete="off" placeholder="URL, data:, or android-icon:…" />
                        <button type="button" class="btn secondary sd-icon-resource-pick" data-action="pick-icon" title="Pick alternative icon" aria-label="Pick alternative icon">
                            <ui-icon icon="squares-four" icon-style="duotone" aria-hidden="true"></ui-icon>
                        </button>
                        <button type="button" class="btn secondary sd-icon-resource-pick" data-action="pick-photo" title="Use photo / avatar" aria-label="Use photo or avatar">
                            <ui-icon icon="user-circle" icon-style="duotone" aria-hidden="true"></ui-icon>
                        </button>
                    </div>
                </div>
                <div class="modal-field">
                    <label for="sd-edit-shape">Shape</label>
                    <select id="sd-edit-shape" name="shape">
                        ${TILE_SHAPE_OPTIONS.map(
                            (o) => `<option value="${o.value}">${o.label}</option>`
                        ).join("")}
                    </select>
                </div>
                ${colorFieldMarkup({ id: "sd-edit-figure-color", name: "figureColor", label: "Figure background" })}
                ${colorFieldMarkup({ id: "sd-edit-icon-color", name: "iconColor", label: "Masked icon color" })}
                <div class="modal-field">
                    <label for="sd-edit-icon-scale">Icon scale (inside plate)</label>
                    <select id="sd-edit-icon-scale" name="iconScale">
                        ${ICON_BITMAP_SCALE_OPTIONS.map(
                            (o) => `<option value="${o.value}">${o.label}</option>`
                        ).join("")}
                    </select>
                </div>
                <div class="modal-field">
                    <label for="sd-edit-action">Action</label>
                    <select id="sd-edit-action" name="action"></select>
                </div>
                <div class="modal-field" data-field="launch-app-package">
                    <label for="sd-edit-launch-package">App</label>
                    <select id="sd-edit-launch-package" name="packageName"></select>
                </div>
                <div class="modal-field" data-field="launch-app-component">
                    <label for="sd-edit-launch-component">Activity (optional)</label>
                    <input id="sd-edit-launch-component" name="componentName" type="text" autocomplete="off" placeholder="Default app activity" />
                </div>
                <div class="modal-field" data-field="launch-app-shortcut">
                    <label for="sd-edit-launch-shortcut">App shortcut (optional)</label>
                    <select id="sd-edit-launch-shortcut" name="shortcutId"></select>
                </div>
                <div class="modal-field" data-field="view">
                    <label for="sd-edit-view">View</label>
                    <select id="sd-edit-view" name="view"></select>
                </div>
                <div class="modal-field" data-field="href">
                    <label for="sd-edit-href">Link</label>
                    <input id="sd-edit-href" name="href" type="text" inputmode="url" autocomplete="off" placeholder="/sdcard/Download/note.md, /settings, or https://…" />
                </div>
                <div class="modal-field" data-field="open-link-target">
                    <label for="sd-edit-open-target">Open link in</label>
                    <select id="sd-edit-open-target" name="openLinkTarget">
                        <option value="inline">Open Inline (iframe window, same tab)</option>
                        <option value="external-app">Android / system chooser</option>
                        <option value="viewer">Markdown (in this app)</option>
                        <option value="document">CWSP-document</option>
                        <option value="explorer">CWSP-explorer</option>
                        <option value="workcenter">CWSP-process</option>
                        <option value="transfer">CWSP-transfer</option>
                        <option value="native-window">Native window (new browser window)</option>
                        <option value="new-tab">Open in new tab</option>
                    </select>
                </div>
                <div class="modal-field" data-field="widget-kind">
                    <label for="sd-edit-widget-kind">Widget</label>
                    <select id="sd-edit-widget-kind" name="widgetKind">
                        <option value="clock">Clock</option>
                        <option value="search">Search</option>
                        <option value="android">Android</option>
                    </select>
                </div>
                <div class="modal-field" data-field="span">
                    <label for="sd-edit-span-cols">Size (columns × rows)</label>
                    <div class="sd-icon-resource-row">
                        <input id="sd-edit-span-cols" name="spanCols" type="number" min="1" max="8" step="1" />
                        <input id="sd-edit-span-rows" name="spanRows" type="number" min="1" max="8" step="1" />
                    </div>
                </div>
                <div class="modal-field" data-field="clock-format">
                    <label for="sd-edit-clock-format">Clock format</label>
                    <select id="sd-edit-clock-format" name="clockFormat">
                        <option value="24h">24-hour</option>
                        <option value="12h">12-hour</option>
                    </select>
                </div>
                <div class="modal-field" data-field="clock-action">
                    <label for="sd-edit-clock-action">Clock click action</label>
                    <select id="sd-edit-clock-action" name="clockAction">
                        ${WIDGET_CLOCK_ACTION_OPTIONS.map(
                            (o) => `<option value="${o.value}">${o.label}</option>`
                        ).join("")}
                    </select>
                </div>
                <div class="modal-field" data-field="android-widget-click-action">
                    <label for="sd-edit-android-widget-click-action">Tap action</label>
                    <select id="sd-edit-android-widget-click-action" name="androidWidgetClickAction">
                        ${ANDROID_WIDGET_CLICK_ACTION_OPTIONS.map(
                            (o) => `<option value="${o.value}">${o.label}</option>`
                        ).join("")}
                    </select>
                </div>
                <div class="modal-field" data-field="search-engine">
                    <label for="sd-edit-search-engine">Search engine</label>
                    <select id="sd-edit-search-engine" name="searchEngine">
                        ${WIDGET_SEARCH_ENGINE_OPTIONS.map(
                            (o) => `<option value="${o.value}">${o.label}</option>`
                        ).join("")}
                    </select>
                </div>
                <div class="modal-field" data-field="search-url">
                    <label for="sd-edit-search-url">Custom search URL (%s = query)</label>
                    <input id="sd-edit-search-url" name="searchUrl" type="url" placeholder="https://www.google.com/search?q=%s" />
                </div>
                <div class="modal-field" data-field="search-enterkeyhint">
                    <label for="sd-edit-search-enterkeyhint">Enter key hint</label>
                    <select id="sd-edit-search-enterkeyhint" name="searchEnterKeyHint">
                        ${WIDGET_SEARCH_ENTER_KEY_HINT_OPTIONS.map(
                            ([value, label]) => `<option value="${value}">${label}</option>`
                        ).join("")}
                    </select>
                </div>
                <div class="modal-field">
                    <label for="sd-edit-description">Description</label>
                    <textarea id="sd-edit-description" name="description" rows="2" placeholder="Optional description"></textarea>
                </div>
            </div>
            <div class="modal-actions" role="group" aria-label="Shortcut actions">
                ${mode === "edit" ? '<button type="button" data-action="delete" class="btn danger">Delete</button>' : '<span class="modal-actions-spacer" aria-hidden="true"></span>'}
                <button type="button" data-action="cancel" class="btn secondary">Cancel</button>
                <button type="submit" class="btn save">Save</button>
            </div>
        </form>
    `;

    const form = modal.querySelector("form") as HTMLFormElement | null;
    /* WHY: Cap WebView kept stacking left/right wrappers despite CSS nowrap — pin row via grid + inline style. */
    const actions = form?.querySelector(".modal-actions") as HTMLElement | null;
    if (actions) {
        actions.style.setProperty("display", "grid", "important");
        actions.style.setProperty("grid-template-columns", "1fr auto auto", "important");
        actions.style.setProperty("align-items", "center", "important");
        actions.style.setProperty("gap", "0.45rem", "important");
        actions.style.setProperty("flex-wrap", "nowrap", "important");
    }
    const fields = form?.querySelector(".modal-fields") as HTMLElement | null;
    const labelInput = form?.querySelector('input[name="label"]') as HTMLInputElement | null;
    const iconInput = form?.querySelector('input[name="icon"]') as HTMLInputElement | null;
    const iconDisplaySelect = form?.querySelector('select[name="iconDisplay"]') as HTMLSelectElement | null;
    const iconUrlInput = form?.querySelector('input[name="iconUrl"]') as HTMLInputElement | null;
    const shapeSelect = form?.querySelector('select[name="shape"]') as HTMLSelectElement | null;
    const iconScaleSelect = form?.querySelector('select[name="iconScale"]') as HTMLSelectElement | null;
    const figureColorField = form ? bindColorField(form, "figureColor") : null;
    const iconColorField = form ? bindColorField(form, "iconColor") : null;
    const iconColorFieldWrap = form?.querySelector('[data-field="iconColor"]') as HTMLElement | null;
    const actionSelect = form?.querySelector('select[name="action"]') as HTMLSelectElement | null;
    const viewSelect = form?.querySelector('select[name="view"]') as HTMLSelectElement | null;
    const hrefInput = form?.querySelector('input[name="href"]') as HTMLInputElement | null;
    const openLinkTargetSelect = form?.querySelector('select[name="openLinkTarget"]') as HTMLSelectElement | null;
    const descriptionInput = form?.querySelector('textarea[name="description"]') as HTMLTextAreaElement | null;
    const actionField = actionSelect?.closest(".modal-field") as HTMLElement | null;
    const launchAppPackageField = form?.querySelector('[data-field="launch-app-package"]') as HTMLElement | null;
    const launchAppComponentField = form?.querySelector('[data-field="launch-app-component"]') as HTMLElement | null;
    const launchAppShortcutField = form?.querySelector('[data-field="launch-app-shortcut"]') as HTMLElement | null;
    const launchPackageSelect = form?.querySelector('select[name="packageName"]') as HTMLSelectElement | null;
    const launchComponentInput = form?.querySelector('input[name="componentName"]') as HTMLInputElement | null;
    const launchShortcutSelect = form?.querySelector('select[name="shortcutId"]') as HTMLSelectElement | null;
    const viewField = form?.querySelector('[data-field="view"]') as HTMLElement | null;
    const hrefField = form?.querySelector('[data-field="href"]') as HTMLElement | null;
    const openLinkTargetField = form?.querySelector('[data-field="open-link-target"]') as HTMLElement | null;
    const iconGlyphField = form?.querySelector('[data-field="icon-glyph"]') as HTMLElement | null;
    const iconUrlField = form?.querySelector('[data-field="icon-url"]') as HTMLElement | null;
    const widgetKindField = form?.querySelector('[data-field="widget-kind"]') as HTMLElement | null;
    const spanField = form?.querySelector('[data-field="span"]') as HTMLElement | null;
    const clockFormatField = form?.querySelector('[data-field="clock-format"]') as HTMLElement | null;
    const clockActionField = form?.querySelector('[data-field="clock-action"]') as HTMLElement | null;
    const androidWidgetClickActionField = form?.querySelector('[data-field="android-widget-click-action"]') as HTMLElement | null;
    const searchEngineField = form?.querySelector('[data-field="search-engine"]') as HTMLElement | null;
    const searchUrlField = form?.querySelector('[data-field="search-url"]') as HTMLElement | null;
    const searchEnterKeyHintField = form?.querySelector('[data-field="search-enterkeyhint"]') as HTMLElement | null;
    const widgetKindSelect = form?.querySelector('select[name="widgetKind"]') as HTMLSelectElement | null;
    const spanColsInput = form?.querySelector('input[name="spanCols"]') as HTMLInputElement | null;
    const spanRowsInput = form?.querySelector('input[name="spanRows"]') as HTMLInputElement | null;
    const clockFormatSelect = form?.querySelector('select[name="clockFormat"]') as HTMLSelectElement | null;
    const clockActionSelect = form?.querySelector('select[name="clockAction"]') as HTMLSelectElement | null;
    const androidWidgetClickActionSelect = form?.querySelector('select[name="androidWidgetClickAction"]') as HTMLSelectElement | null;
    const searchEngineSelect = form?.querySelector('select[name="searchEngine"]') as HTMLSelectElement | null;
    const searchUrlInput = form?.querySelector('input[name="searchUrl"]') as HTMLInputElement | null;
    const searchEnterKeyHintSelect = form?.querySelector('select[name="searchEnterKeyHint"]') as HTMLSelectElement | null;

    const packageNameOf = (): string => String(initial.packageName || "").trim();
    const pageUrlOf = (): string => {
        const fromHref = String(hrefInput?.value || "").trim();
        if (/^https?:\/\//i.test(fromHref)) return fromHref;
        const fromInitial = String(initial.href || "").trim();
        return /^https?:\/\//i.test(fromInitial) ? fromInitial : "";
    };

    if (iconUrlField && iconUrlInput) {
        attachIconResourcePickButton(iconUrlField, iconUrlInput, {
            packageName: packageNameOf,
            pageUrl: pageUrlOf,
            theme
        });
    }

    const labelValue = asDraftText(initial.label, "New shortcut");
    const iconValue = asDraftText(initial.icon, "sparkle");
    const iconUrlValue = asDraftText(initial.iconUrl, "");
    const hrefValue = asDraftText(initial.href, "");
    const descriptionValue = asDraftText(initial.description, "");
    const actionValue = asDraftText(initial.action, "open-view");
    const packageValue = asDraftText(initial.packageName, "");
    const componentValue = asDraftText(initial.componentName, "");
    const shortcutValue = asDraftText(initial.shortcutId, "");
    const viewValue = asDraftText(initial.view, "");
    const shapeVal = asDraftText(initial.shape, "squircle").toLowerCase();
    const iconDisplayVal = normalizeIconDisplay(initial.iconDisplay) || "glyph";
    const iconScaleVal = normalizeItemIconBitmapScale(initial.iconScale);
    figureColorField?.set(initial.figureColor);
    iconColorField?.set(initial.iconColor);
    const olt = asDraftText(initial.openLinkTarget, defaultOpenLinkTargetForHref(initial.href)).toLowerCase();
    const widgetKindVal = asDraftText(initial.widgetKind, "clock").toLowerCase();
    if (widgetKindSelect) {
        if (widgetKindVal !== "android") {
            widgetKindSelect.querySelector('option[value="android"]')?.remove();
        }
        widgetKindSelect.value = widgetKindVal === "search" || widgetKindVal === "android" ? widgetKindVal : "clock";
    }
    if (spanColsInput) spanColsInput.value = String(Math.max(1, Math.min(8, Number(initial.spanCols) || 1)));
    if (spanRowsInput) spanRowsInput.value = String(Math.max(1, Math.min(8, Number(initial.spanRows) || 1)));
    if (clockFormatSelect) clockFormatSelect.value = String(initial.clockFormat || "24h").toLowerCase() === "12h" ? "12h" : "24h";
    if (clockActionSelect) clockActionSelect.value = normalizeWidgetClockAction(initial.clockAction);
    if (androidWidgetClickActionSelect) {
        androidWidgetClickActionSelect.value = normalizeAndroidWidgetClickAction(initial.androidWidgetClickAction);
    }
    const initialSearchUrl = asDraftText(initial.searchUrl, "");
    if (searchEngineSelect) {
        const explicitEngine = String(initial.searchEngine || "").trim();
        searchEngineSelect.value = explicitEngine
            ? normalizeWidgetSearchEngine(explicitEngine, initialSearchUrl ? "custom" : DEFAULT_WIDGET_SEARCH_ENGINE)
            : initialSearchUrl
              ? "custom"
              : DEFAULT_WIDGET_SEARCH_ENGINE;
    }
    fillTextControl(searchUrlInput, initialSearchUrl);
    if (searchEnterKeyHintSelect) {
        searchEnterKeyHintSelect.value = normalizeWidgetSearchEnterKeyHint(initial.searchEnterKeyHint);
    }

    fillTextControl(labelInput, labelValue);
    fillTextControl(iconInput, iconValue);
    fillTextControl(iconUrlInput, iconUrlValue);
    if (iconDisplaySelect) iconDisplaySelect.value = iconDisplayVal;
    if (shapeSelect) shapeSelect.value = isTileShapeValue(shapeVal) ? shapeVal : "squircle";
    if (iconScaleSelect) iconScaleSelect.value = iconScaleVal;
    if (openLinkTargetSelect) {
        openLinkTargetSelect.value =
            olt === "native-window" || olt === "native" || olt === "window"
                ? "native-window"
                : olt === "new-tab" || olt === "tab" || olt === "browser" || olt === "browser-tab"
                  ? "new-tab"
                  : olt === "external-app" ||
                      olt === "app" ||
                      olt === "chooser" ||
                      olt === "open-with" ||
                      olt === "open-in-app"
                    ? "external-app"
                    : olt === "viewer" || olt === "markdown"
                      ? "viewer"
                      : olt === "document" || olt === "cwsp-document"
                        ? "document"
                        : olt === "explorer" || olt === "files"
                          ? "explorer"
                          : olt === "workcenter" || olt === "process"
                            ? "workcenter"
                            : olt === "transfer" || olt === "cwsp" || olt === "network"
                              ? "transfer"
                              : "inline";
    }
    if (hrefInput) {
        fillTextControl(hrefInput, hrefValue);
        const autoHref = synthesizeViewHref(viewValue, openLinkTargetSelect?.value || olt);
        if (autoHref) hrefInput.placeholder = `Auto: ${autoHref}`;
    }
    fillTextControl(descriptionInput, descriptionValue);
    fillTextControl(launchComponentInput, componentValue);

    setSelectOptions(actionSelect, actionOptions, actionValue);
    setSelectOptions(viewSelect, viewOptions, viewValue, { value: "", label: "Choose view" });
    setSelectOptions(
        launchPackageSelect,
        packageValue ? [{ value: packageValue, label: packageValue }] : [],
        packageValue,
        { value: "", label: "Choose app" }
    );
    setSelectOptions(
        launchShortcutSelect,
        shortcutValue ? [{ value: shortcutValue, label: shortcutValue }] : [],
        shortcutValue,
        { value: "", label: "None — launch app" }
    );

    const widgetLockedOriginal =
        Boolean(initial.widgetTile) || (mode === "edit" && isWidgetAction(actionValue));
    let widgetTile = widgetLockedOriginal;

    let closed = false;
    type LaunchAppOption = { packageName: string; label: string; componentName?: string };
    let launchAppsLoaded = false;
    let launchAppsLoading: Promise<void> | null = null;
    let launchApps: LaunchAppOption[] = [];
    const launchShortcutsCache = new Map<
        string,
        Array<{ packageName: string; shortcutId: string; label: string; enabled?: boolean }>
    >();
    let launchShortcutRequestSeq = 0;

    const defaultComponentForPackage = (pkg: string): string => {
        const app = launchApps.find((entry) => entry.packageName === pkg);
        return String(app?.componentName || "").trim();
    };

    const syncDefaultComponentPlaceholder = (): void => {
        if (!launchComponentInput) return;
        const pkg = String(launchPackageSelect?.value || "").trim();
        const def = defaultComponentForPackage(pkg);
        launchComponentInput.placeholder = def ? `Default: ${def}` : "Default app activity";
    };

    const populateLaunchApps = (): void => {
        if (!launchPackageSelect) return;
        const current = String(launchPackageSelect.value || packageValue || "").trim();
        const rows = launchApps.map((app) => ({
            value: app.packageName,
            label: app.label && app.label !== app.packageName ? `${app.label} — ${app.packageName}` : app.packageName
        }));
        if (current && !rows.some((row) => row.value === current)) {
            rows.unshift({ value: current, label: `${current} (not in app list)` });
        }
        setSelectOptions(launchPackageSelect, rows, current, { value: "", label: "Choose app" });
        syncDefaultComponentPlaceholder();
    };

    const ensureLaunchAppsLoaded = (): void => {
        if (launchAppsLoaded || launchAppsLoading) return;
        launchAppsLoading = (async () => {
            try {
                const bridge = await getLauncherBridgeForSpeedDial();
                if (bridge?.launcherList) {
                    const apps = await bridge.launcherList();
                    launchApps = (apps || [])
                        .map((app) => ({
                            packageName: String(app.packageName || "").trim(),
                            label: String(app.label || app.packageName || "").trim(),
                            componentName: String(app.componentName || "").trim() || undefined
                        }))
                        .filter((app) => app.packageName);
                }
            } catch {
                launchApps = [];
            }
            launchAppsLoaded = true;
            launchAppsLoading = null;
            if (!closed && modal.isConnected) populateLaunchApps();
        })();
    };

    const populateLaunchShortcuts = (pkg: string, selectedId: string): void => {
        if (!launchShortcutSelect) return;
        const rows = (launchShortcutsCache.get(pkg) || []).map((sc) => ({
            value: sc.shortcutId,
            label: `${sc.label || sc.shortcutId}${sc.enabled === false ? " (disabled)" : ""}`
        }));
        if (selectedId && !rows.some((row) => row.value === selectedId)) {
            rows.unshift({ value: selectedId, label: `${selectedId} (not found)` });
        }
        setSelectOptions(launchShortcutSelect, rows, selectedId, {
            value: "",
            label: pkg ? "None — launch app" : "Choose an app first"
        });
    };

    const loadLaunchShortcuts = (pkg: string, selectedId: string): void => {
        const packageName = String(pkg || "").trim();
        const seq = ++launchShortcutRequestSeq;
        if (!packageName) {
            populateLaunchShortcuts("", "");
            return;
        }
        if (launchShortcutsCache.has(packageName)) {
            populateLaunchShortcuts(packageName, selectedId);
            return;
        }
        populateLaunchShortcuts(packageName, selectedId);
        void (async () => {
            let list: Array<{ packageName: string; shortcutId: string; label: string; enabled?: boolean }> = [];
            try {
                const bridge = await getLauncherBridgeForSpeedDial();
                if (bridge?.launcherListShortcuts) {
                    list = (await bridge.launcherListShortcuts(packageName)) || [];
                }
            } catch {
                list = [];
            }
            launchShortcutsCache.set(packageName, list);
            if (seq !== launchShortcutRequestSeq || closed || !modal.isConnected) return;
            if (String(launchPackageSelect?.value || "").trim() !== packageName) return;
            populateLaunchShortcuts(packageName, String(launchShortcutSelect?.value || selectedId || "").trim());
        })();
    };

    const currentOpenTarget = () => String(openLinkTargetSelect?.value || olt || "inline");

    const syncFieldVisibility = () => {
        const action = String(actionSelect?.value || "widget");
        const widgetOn = widgetTile;
        const kind = String(widgetKindSelect?.value || widgetKindVal || "clock");
        const tapAction = normalizeAndroidWidgetClickAction(androidWidgetClickActionSelect?.value);
        const clockClick = normalizeWidgetClockAction(clockActionSelect?.value);
        const canAssignWidgetAction =
            widgetOn &&
            ((kind === "android" && tapAction === "none") ||
                (kind === "clock" && clockClick === "none"));
        const widgetActionLocked = widgetOn && !canAssignWidgetAction && widgetLockedOriginal;
        const effectiveAction = widgetActionLocked ? "widget" : action;
        if (actionSelect) {
            actionSelect.disabled = widgetActionLocked;
            if (actionField) {
                const lockHint =
                    kind === "android"
                        ? "Set Tap action to Do nothing to assign a tile action"
                        : kind === "clock"
                          ? "Set Clock click action to Do nothing to assign a tile action"
                          : "Widget action is fixed for this widget";
                actionField.setAttribute("title", widgetActionLocked ? lockHint : "");
                const actionLabel = actionField.querySelector("label");
                if (actionLabel) {
                    actionLabel.textContent = widgetActionLocked
                        ? kind === "android"
                            ? "Action (Tap action: Do nothing)"
                            : kind === "clock"
                              ? "Action (Clock click action: Do nothing)"
                              : "Action (fixed for widget)"
                        : "Action";
                }
            }
        }
        const launchAppOn = effectiveAction === "launch-app";
        if (viewField) viewField.hidden = !isViewAction(effectiveAction);
        if (hrefField) hrefField.hidden = !isHrefAction(effectiveAction);
        /* Show target mode for Open link (and when Open view also exposes Link). */
        if (openLinkTargetField) {
            openLinkTargetField.hidden = !(
                effectiveAction === "open-link" ||
                effectiveAction === "open-view" ||
                isHrefAction(effectiveAction)
            );
        }
        const toggleField = (node: HTMLElement | null, show: boolean): void => {
            if (!node) return;
            if (show) node.removeAttribute("hidden");
            else node.setAttribute("hidden", "");
        };
        toggleField(widgetKindField, widgetOn);
        toggleField(spanField, widgetOn);
        toggleField(clockFormatField, widgetOn && kind === "clock");
        toggleField(clockActionField, widgetOn && kind === "clock");
        toggleField(androidWidgetClickActionField, widgetOn && kind === "android");
        toggleField(searchEngineField, widgetOn && kind === "search");
        toggleField(searchEnterKeyHintField, widgetOn && kind === "search");
        toggleField(launchAppPackageField, launchAppOn);
        toggleField(launchAppShortcutField, launchAppOn);
        const shortcutSelected = launchAppOn && Boolean(String(launchShortcutSelect?.value || "").trim());
        toggleField(launchAppComponentField, launchAppOn && !shortcutSelected);
        if (launchAppOn) {
            ensureLaunchAppsLoaded();
            const pkg = String(launchPackageSelect?.value || packageValue || "").trim();
            loadLaunchShortcuts(pkg, String(launchShortcutSelect?.value || shortcutValue || "").trim());
        }
        toggleField(
            searchUrlField,
            widgetOn && kind === "search" && String(searchEngineSelect?.value || "") === "custom"
        );
        const display = normalizeIconDisplay(iconDisplaySelect?.value) || "glyph";
        /* WHY: Capacitor WebView sometimes keeps [hidden] stuck with .hidden=false — use attributes. */
        if (iconGlyphField) {
            if (display === "glyph") iconGlyphField.removeAttribute("hidden");
            else iconGlyphField.setAttribute("hidden", "");
        }
        if (iconUrlField) {
            if (display === "glyph") iconUrlField.setAttribute("hidden", "");
            else iconUrlField.removeAttribute("hidden");
        }
        if (iconColorFieldWrap) {
            if (display === "masked" || display === "masked-inverse") iconColorFieldWrap.removeAttribute("hidden");
            else iconColorFieldWrap.setAttribute("hidden", "");
        }
        /* Prefill Open-link from view when switching to link action with empty href. */
        if (effectiveAction === "open-link" && hrefInput && !String(hrefInput.value || "").trim()) {
            const fromView = synthesizeViewHref(String(viewSelect?.value || viewValue || ""), currentOpenTarget());
            if (fromView) hrefInput.value = fromView;
        }
        const autoHref = synthesizeViewHref(String(viewSelect?.value || viewValue || ""), currentOpenTarget());
        if (hrefInput && autoHref) {
            hrefInput.placeholder = `Auto: ${autoHref}`;
        }
    };

    viewSelect?.addEventListener("change", () => {
        const autoHref = synthesizeViewHref(String(viewSelect?.value || ""), currentOpenTarget());
        if (hrefInput && autoHref) hrefInput.placeholder = `Auto: ${autoHref}`;
    });
    openLinkTargetSelect?.addEventListener("change", syncFieldVisibility);

    let unregisterBackNav: (() => void) | null = null;

    const closeModal = () => {
        if (closed) return;
        closed = true;
        unregisterBackNav?.();
        unregisterBackNav = null;
        closeDialogWithMotion(modal, () => {
            try {
                if (modal.open) modal.close();
            } catch {
                // already closed
            }
            modal.remove();
        });
    };

    actionSelect?.addEventListener("change", () => {
        if (!widgetLockedOriginal) {
            const nextAction = String(actionSelect?.value || "");
            if (isWidgetAction(nextAction)) widgetTile = true;
            else if (widgetTile) widgetTile = false;
        }
        syncFieldVisibility();
    });
    widgetKindSelect?.addEventListener("change", syncFieldVisibility);
    androidWidgetClickActionSelect?.addEventListener("change", syncFieldVisibility);
    clockActionSelect?.addEventListener("change", syncFieldVisibility);
    searchEngineSelect?.addEventListener("change", syncFieldVisibility);
    launchPackageSelect?.addEventListener("change", () => {
        if (launchShortcutSelect) launchShortcutSelect.value = "";
        syncDefaultComponentPlaceholder();
        syncFieldVisibility();
    });
    launchShortcutSelect?.addEventListener("change", syncFieldVisibility);
    iconDisplaySelect?.addEventListener("change", () => {
        if (normalizeIconDisplay(iconDisplaySelect.value) === "glyph") {
            const cur = normalizeItemIconBitmapScale(iconScaleSelect?.value);
            if (cur === "auto" && iconScaleSelect) iconScaleSelect.value = "compact";
        }
        syncFieldVisibility();
    });
    syncFieldVisibility();

    modal.addEventListener("cancel", (event) => {
        event.preventDefault();
        closeModal();
    });

    modal.addEventListener("click", (event) => {
        /* Clicks on dialog padding (outside the form panel) dismiss. */
        if (event.target === modal) closeModal();
    });

    /* WHY: keep pointer path inside the panel; never let shell handlers steal focus. */
    form?.addEventListener(
        "pointerdown",
        (event) => {
            event.stopPropagation();
        },
        true
    );

    form?.addEventListener("click", (event) => {
        const target = event.target as HTMLElement | null;
        const action = target?.closest?.("[data-action]")?.getAttribute?.("data-action") || target?.dataset?.action || "";
        if (action === "cancel") {
            event.preventDefault();
            closeModal();
            return;
        }
        if (action === "delete" && mode === "edit") {
            event.preventDefault();
            onDelete?.();
            closeModal();
        }
    });

    form?.addEventListener("submit", (event) => {
        event.preventDefault();
        const selectedAction = String(actionSelect?.value || "widget");
        onSave({
            label: String(labelInput?.value || "").trim() || "Item",
            icon: String(iconInput?.value || "").trim() || "sparkle",
            action: widgetTile ? "widget" : selectedAction || "open-view",
            widgetAction: widgetTile && selectedAction !== "widget" ? selectedAction : "",
            view: String(viewSelect?.value || "").trim(),
            href: String(hrefInput?.value || "").trim(),
            description: String(descriptionInput?.value || "").trim(),
            shape: String(shapeSelect?.value || "squircle").toLowerCase(),
            iconDisplay: normalizeIconDisplay(iconDisplaySelect?.value) || "glyph",
            iconUrl: String(iconUrlInput?.value || "").trim(),
            figureColor: figureColorField?.get() || "auto",
            iconColor: iconColorField?.get() || "auto",
            iconScale: normalizeItemIconBitmapScale(iconScaleSelect?.value),
            packageName: String(launchPackageSelect?.value ?? packageValue ?? "").trim(),
            componentName: String(launchComponentInput?.value ?? componentValue ?? "").trim(),
            shortcutId: String(launchShortcutSelect?.value ?? shortcutValue ?? "").trim(),
            widgetKind: String(widgetKindSelect?.value || "clock"),
            spanCols: Math.max(1, Math.min(8, Number(spanColsInput?.value) || 1)),
            spanRows: Math.max(1, Math.min(8, Number(spanRowsInput?.value) || 1)),
            clockFormat: String(clockFormatSelect?.value || "24h"),
            clockAction: normalizeWidgetClockAction(clockActionSelect?.value),
            androidWidgetClickAction: normalizeAndroidWidgetClickAction(androidWidgetClickActionSelect?.value),
            searchEngine: normalizeWidgetSearchEngine(
                searchEngineSelect?.value,
                String(searchUrlInput?.value || "").trim() ? "custom" : DEFAULT_WIDGET_SEARCH_ENGINE
            ),
            searchUrl: String(searchUrlInput?.value || "").trim(),
            searchEnterKeyHint: normalizeWidgetSearchEnterKeyHint(searchEnterKeyHintSelect?.value),
            openLinkTarget: (() => {
                const v = String(openLinkTargetSelect?.value || defaultOpenLinkTargetForHref(hrefInput?.value)).toLowerCase();
                if (v === "native-window" || v === "native" || v === "window") return "native-window";
                if (v === "new-tab" || v === "tab" || v === "browser") return "new-tab";
                if (
                    v === "external-app" ||
                    v === "app" ||
                    v === "chooser" ||
                    v === "open-with" ||
                    v === "open-in-app"
                ) {
                    return "external-app";
                }
                if (v === "viewer" || v === "markdown") return "viewer";
                if (v === "document" || v === "cwsp-document") return "document";
                if (v === "explorer" || v === "files") return "explorer";
                if (v === "workcenter" || v === "process") return "workcenter";
                if (v === "transfer" || v === "cwsp" || v === "network") return "transfer";
                return "inline";
            })()
        });
        closeModal();
    });

    if (registerForBackNavigation) {
        unregisterBackNav = registerModalDialogBack(modal);
    }

    modal.style.setProperty("color-scheme", theme === "light" ? "light only" : "dark only", "important");
    form?.style.setProperty("color-scheme", theme === "light" ? "light only" : "dark only", "important");
    form?.style.setProperty("pointer-events", "auto", "important");
    form?.style.setProperty("contain", "none", "important");
    form?.style.setProperty("content-visibility", "visible", "important");

    /* WHY: belt-and-suspenders against normalize / shell PE rules on controls. */
    form?.querySelectorAll("input, select, textarea, button").forEach((node) => {
        const el = node as HTMLElement;
        el.style.setProperty("pointer-events", "auto", "important");
        el.style.setProperty("position", "relative", "important");
        el.style.setProperty("z-index", "1", "important");
    });

    /* INVARIANT: body + top layer — do not mount under [data-env-shell-overlays] (pointer-events: none). */
    document.body.append(modal);
    try {
        modal.showModal();
    } catch {
        /* COMPAT: rare environments without dialog API — still show as fixed overlay. */
        modal.setAttribute("open", "");
        modal.style.setProperty("position", "fixed", "important");
        modal.style.setProperty("inset", "0", "important");
        modal.style.setProperty("z-index", "2147483646", "important");
    }
    startDialogEnter(modal);

    requestAnimationFrame(() => {
        if (fields) fields.scrollTop = 0;
        /* Re-assert draft after mount (guards against UA resetting controls). */
        fillTextControl(labelInput, labelValue);
        fillTextControl(iconInput, iconValue);
        fillTextControl(descriptionInput, descriptionValue);
        if (actionSelect && actionValue) actionSelect.value = actionValue;
        if (viewSelect && viewValue) viewSelect.value = viewValue;
        labelInput?.focus({ preventScroll: true });
    });
};
