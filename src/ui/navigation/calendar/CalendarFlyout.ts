/*
 * Filename: CalendarFlyout.ts
 * FullPath: modules/projects/fl.ui/src/ui/navigation/calendar/CalendarFlyout.ts
 * Change date and time: 08.30.00_02.08.2026
 * Reason for changes: Win11-like calendar flyout custom element (today header + month grid).
 */
import { defineElement, H } from "@fest-lib/lure";
import { addEvent } from "@fest-lib/dom";
import { preloadStyle, cssTextForAdoptedSheet } from "@fest-lib/style-lib";
import { UIElement } from "fl-ui/base/UIElement";
import "@fest-lib/icon";
import { getSpeedDialViewOpener } from "fl-ui/speed-dial/view-opener";
import {
    ensureOverlayRoot,
    positionFlyout,
    toggleChromeFlyout,
    closeChromeFlyout,
    isChromeFlyoutOpen,
    type ChromeFlyoutController
} from "../flyout/ChromeFlyout";

// @ts-ignore — Vite inline SCSS → adopted stylesheet
import styles from "veela-lib/ui/components/calendar/flyout.scss?inline";
const styled = preloadStyle(styles);

/** Shared exclusivity/positioning kind — see `ChromeFlyout.ts`. */
const FLYOUT_KIND = "calendar" as const;

/** 1 Jan 2023 (UTC) is a Sunday — stable anchor for deriving weekday short-labels per locale. */
const REFERENCE_SUNDAY_UTC = Date.UTC(2023, 0, 1);
const DAY_MS = 86_400_000;
/** Document PiP window geometry — compact month grid, resizable by the user. */
const PIP_WIDTH = 320;
const PIP_HEIGHT = 460;

type DocumentPipApi = {
    requestWindow(options?: {
        width?: number;
        height?: number;
        disallowReturnToOpener?: boolean;
        preferInitialWindowPlacement?: boolean;
    }): Promise<Window>;
};

function getDocumentPipApi(): DocumentPipApi | null {
    const api = (globalThis as unknown as { documentPictureInPicture?: DocumentPipApi }).documentPictureInPicture;
    return typeof api?.requestWindow === "function" ? api : null;
}

export function isCalendarPipSupported(): boolean {
    return getDocumentPipApi() !== null;
}

/**
 * Locale week start, 0 (Sunday) .. 6 (Saturday) — matches `Date#getDay()`.
 * `Intl.Locale` week info is still a staged API; both accessor shapes are probed,
 * with a Sunday-start fallback when unsupported.
 */
function resolveFirstDayOfWeek(locale: string): number {
    try {
        const loc = new Intl.Locale(locale) as Intl.Locale & {
            weekInfo?: { firstDay: number };
            getWeekInfo?: () => { firstDay: number };
        };
        const info = loc.weekInfo ?? loc.getWeekInfo?.();
        const first = info?.firstDay;
        // weekInfo.firstDay: 1 (Monday) .. 7 (Sunday) → JS Date#getDay (0 Sunday .. 6 Saturday)
        if (typeof first === "number" && first >= 1 && first <= 7) return first % 7;
    } catch {
        /* Intl.Locale / weekInfo unsupported — Sunday-start fallback */
    }
    return 0;
}

function weekdayShortLabels(locale: string, startDay: number): string[] {
    const fmt = new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" });
    const labels: string[] = [];
    for (let i = 0; i < 7; i++) {
        const dow = (startDay + i) % 7;
        labels.push(fmt.format(new Date(REFERENCE_SUNDAY_UTC + dow * DAY_MS)));
    }
    return labels;
}

function isSameDate(a: Date, b: Date): boolean {
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function dateKeyLocal(date: Date): string {
    return `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

type MonthCell = {
    date: Date;
    day: number;
    otherMonth: boolean;
    isToday: boolean;
};

/** Full 6×7 (or shorter, week-complete) grid for `year`/`month`, leading/trailing days included. */
function buildMonthCells(year: number, month: number, startDay: number): MonthCell[] {
    const today = new Date();
    const firstOfMonth = new Date(year, month, 1);
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const leading = (firstOfMonth.getDay() - startDay + 7) % 7;
    const totalCells = Math.ceil((leading + daysInMonth) / 7) * 7;

    const cells: MonthCell[] = [];
    for (let i = 0; i < totalCells; i++) {
        const dayNum = i - leading + 1;
        const date = new Date(year, month, dayNum);
        cells.push({
            date,
            day: date.getDate(),
            otherMonth: date.getMonth() !== month,
            isToday: isSameDate(date, today)
        });
    }
    return cells;
}

/** Update a calendar panel in place — shared by the flyout shadow root and the PiP document. */
function paintCalendarFrame(
    root: ParentNode,
    doc: Document,
    year: number,
    month: number,
    selected: Date | null
): void {
    const locale = doc.defaultView?.navigator?.language ?? (typeof navigator !== "undefined" ? navigator.language : undefined);
    const startDay = resolveFirstDayOfWeek(locale ?? "en-US");
    const today = new Date();

    const todayEl = root.querySelector(".ui-cal-flyout__today");
    if (todayEl) {
        todayEl.textContent = today.toLocaleDateString(locale, {
            weekday: "long",
            month: "long",
            day: "numeric",
            year: "numeric"
        });
    }

    const monthLabelEl = root.querySelector(".ui-cal-flyout__month-label");
    if (monthLabelEl) {
        monthLabelEl.textContent = new Date(year, month, 1).toLocaleDateString(locale, {
            month: "long",
            year: "numeric"
        });
    }

    const weekdaysEl = root.querySelector(".ui-cal-flyout__weekdays");
    if (weekdaysEl) {
        weekdaysEl.replaceChildren(
            ...weekdayShortLabels(locale ?? "en-US", startDay).map((label) => {
                const span = doc.createElement("span");
                span.className = "ui-cal-flyout__weekday";
                span.setAttribute("role", "columnheader");
                span.textContent = label;
                return span;
            })
        );
    }

    const gridEl = root.querySelector(".ui-cal-flyout__grid");
    if (gridEl) {
        const cells = buildMonthCells(year, month, startDay);
        gridEl.replaceChildren(
            ...cells.map((cell) => {
                const btn = doc.createElement("button");
                btn.type = "button";
                btn.className = "ui-cal-flyout__day";
                btn.textContent = String(cell.day);
                btn.dataset.date = cell.date.toISOString();
                btn.setAttribute("role", "gridcell");
                if (cell.otherMonth) btn.setAttribute("data-other-month", "");
                if (cell.isToday) btn.setAttribute("data-today", "");
                if (selected && isSameDate(cell.date, selected)) btn.setAttribute("data-selected", "");
                btn.setAttribute(
                    "aria-label",
                    cell.date.toLocaleDateString(locale, { weekday: "long", month: "long", day: "numeric", year: "numeric" })
                );
                return btn;
            })
        );
    }
}

/**
 * Win11-like calendar flyout: today header + navigable month grid.
 *
 * INVARIANT: instance `open()`/`close()`/`toggle()` only flip local visibility state
 * (`hidden` + `open` attribute) — the shared exclusivity/singleton/positioning contract
 * lives in the module-level {@link toggleCalendarFlyout} / {@link closeCalendarFlyout}
 * helpers, which wrap `ChromeFlyout` (mirrors Quick Settings wiring).
 */
// @ts-ignore
@defineElement("ui-calendar-flyout")
export class CalendarFlyout extends UIElement {
    #year: number;
    #month: number;
    #selected: Date | null = null;
    #unbind: (() => void) | null = null;

    // WHY: UIElement defines `render`/`styles` as instance fields; subclass methods would be shadowed.
    styles = function () { return styled; };
    render = function () {
        return H`<div class="ui-cal-flyout__panel" part="panel">
            <header class="ui-cal-flyout__header" part="header">
                <p class="ui-cal-flyout__today" part="today"></p>
                <button type="button" class="ui-cal-flyout__pip" part="pip" data-cal-pip aria-label="Picture-in-picture" title="Picture-in-picture">
                    <ui-icon icon="picture-in-picture" aria-hidden="true"></ui-icon>
                </button>
            </header>
            <div class="ui-cal-flyout__nav" part="nav">
                <button type="button" class="ui-cal-flyout__nav-btn" data-nav="prev" aria-label="Previous month" title="Previous month">
                    <ui-icon icon="caret-left"></ui-icon>
                </button>
                <div class="ui-cal-flyout__month-label" part="month-label" aria-live="polite"></div>
                <button type="button" class="ui-cal-flyout__nav-btn" data-nav="next" aria-label="Next month" title="Next month">
                    <ui-icon icon="caret-right"></ui-icon>
                </button>
            </div>
            <div class="ui-cal-flyout__weekdays" part="weekdays" role="row"></div>
            <div class="ui-cal-flyout__grid" part="grid" role="grid"></div>
            <button type="button" class="ui-cal-flyout__open" part="open-calendar" data-cal-open>
                <ui-icon icon="calendar-dots" aria-hidden="true"></ui-icon>
                <span>Открыть календарь</span>
            </button>
        </div>`;
    };

    constructor() {
        super();
        const now = new Date();
        this.#year = now.getFullYear();
        this.#month = now.getMonth();
    }

    onRender() {
        super.onRender();
        this.#wire();
        this.#renderFrame();
    }

    disconnectedCallback(): void {
        this.#unbind?.();
        this.#unbind = null;
        super.disconnectedCallback?.();
    }

    /** Bind nav / day-cell clicks once (element persists as a hidden singleton — see module helpers below). */
    #wire(): void {
        const root = this.shadowRoot;
        if (!root || this.#unbind) return;
        const pipBtn = root.querySelector<HTMLElement>("[data-cal-pip]");
        if (pipBtn) pipBtn.hidden = !isCalendarPipSupported();

        const onClick = (ev: Event): void => {
            const t = ev.target as HTMLElement | null;
            if (t?.closest?.("[data-cal-pip]")) {
                void toggleCalendarPip({
                    year: this.#year,
                    month: this.#month,
                    selected: this.#selected,
                    theme: this.dataset.theme || document.documentElement.getAttribute("data-theme")
                });
                return;
            }
            if (t?.closest?.("[data-cal-open]")) {
                this.#openOrganizer();
                return;
            }
            const nav = t?.closest?.("[data-nav]") as HTMLElement | null;
            if (nav) {
                if (nav.dataset.nav === "prev") this.#shiftMonth(-1);
                else if (nav.dataset.nav === "next") this.#shiftMonth(1);
                return;
            }
            const day = t?.closest?.(".ui-cal-flyout__day") as HTMLElement | null;
            if (day) this.#selectDay(day);
        };
        const off = addEvent(root, "click", onClick);
        this.#unbind = () => off?.();
    }

    #shiftMonth(delta: number): void {
        this.#month += delta;
        if (this.#month < 0) { this.#month = 11; this.#year -= 1; } else if (this.#month > 11) { this.#month = 0; this.#year += 1; }
        this.#renderFrame();
    }

    /** Jump the visible grid back to the month containing today (does not touch selection). */
    #goToday(): void {
        const now = new Date();
        this.#year = now.getFullYear();
        this.#month = now.getMonth();
        this.#renderFrame();
    }

    #selectDay(el: HTMLElement): void {
        const iso = el.dataset.date;
        if (!iso) return;
        this.#selected = new Date(iso);
        this.shadowRoot?.querySelectorAll(".ui-cal-flyout__day[data-selected]")?.forEach((n) => n.removeAttribute("data-selected"));
        el.setAttribute("data-selected", "");
        this.dispatchEvent(new CustomEvent("calendar-select", { bubbles: true, composed: true, detail: { date: this.#selected } }));
    }

    /** Re-paint today-header / month-label / weekday-row / day-grid from `#year`/`#month`/`#selected`. */
    #renderFrame(): void {
        const root = this.shadowRoot;
        if (!root) return;
        paintCalendarFrame(root, document, this.#year, this.#month, this.#selected);
    }

    /** Open the full organizer app view (environment window or sibling SKU). */
    #openOrganizer(): void {
        const selected = this.#selected;
        closeCalendarFlyout();
        openCalendarOrganizer(selected);
    }

    open(): void {
        this.#goToday();
        this.removeAttribute("hidden");
        this.hidden = false;
        this.setAttribute("open", "");
    }

    close(): void {
        this.hidden = true;
        this.setAttribute("hidden", "");
        this.removeAttribute("open");
    }

    toggle(anchor?: HTMLElement | null): void {
        void anchor; // reserved — positioning is owned by the module-level chrome helpers below.
        if (this.hasAttribute("open")) this.close();
        else this.open();
    }
}

export default CalendarFlyout;

let singleton: CalendarFlyout | null = null;

/** Mount (once) the singleton `<ui-calendar-flyout>` into the shared overlay root. */
function ensureCalendarFlyout(): CalendarFlyout {
    if (singleton?.isConnected) return singleton;
    const overlayRoot = ensureOverlayRoot();
    let el = overlayRoot.querySelector<CalendarFlyout>("ui-calendar-flyout");
    if (!el) {
        el = document.createElement("ui-calendar-flyout") as CalendarFlyout;
        el.hidden = true;
        overlayRoot.appendChild(el);
    }
    singleton = el;
    return el;
}

/** Toggle the shared calendar flyout, wired through `ChromeFlyout`'s exclusive-open contract. */
export function toggleCalendarFlyout(anchor?: HTMLElement | null): void {
    toggleChromeFlyout(FLYOUT_KIND, (): ChromeFlyoutController => {
        const el = ensureCalendarFlyout();
        const pinned = document.documentElement.getAttribute("data-theme");
        if (pinned === "light" || pinned === "dark") {
            el.dataset.theme = pinned;
            el.style.colorScheme = pinned;
        }
        positionFlyout(el, FLYOUT_KIND, { anchor });
        el.open();
        return {
            kind: FLYOUT_KIND,
            el,
            close: () => {
                el.close();
                closeChromeFlyout(FLYOUT_KIND);
            },
            contains: (node) => node instanceof Node && el.contains(node),
            isBackActive: () => !isCalendarPipOpen()
        };
    });
}

export function closeCalendarFlyout(): void {
    closeChromeFlyout(FLYOUT_KIND);
}

export function isCalendarFlyoutOpen(): boolean {
    return isChromeFlyoutOpen(FLYOUT_KIND);
}

/** Open the full organizer app view (environment window or sibling SKU). */
function openCalendarOrganizer(selected: Date | null = null): void {
    const date = selected ? dateKeyLocal(selected) : "";
    const run = (): void => {
        const opener = getSpeedDialViewOpener();
        if (typeof opener === "function") {
            opener("calendar", date ? { date } : {});
            return;
        }
        try {
            window.dispatchEvent(
                new CustomEvent("cwsp:open-view", {
                    bubbles: true,
                    composed: true,
                    detail: { viewId: "calendar", params: date ? { date } : {} }
                })
            );
        } catch {
            /* non-DOM */
        }
    };
    if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
    else setTimeout(run, 0);
}

type CalendarPipSeed = {
    year: number;
    month: number;
    selected: Date | null;
    theme?: string | null;
};

let pipWindow: Window | null = null;
let pipCleanup: (() => void) | null = null;

const PIP_TOKEN_MARKER = /@function\s+--u2-contrast-color|--color-surface-container-low\s*:/;

const PIP_ICON_SVG = {
    left: '<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M160,48V208L80,128Z" opacity="0.2"/><path d="M163.06,40.61a8,8,0,0,0-8.72,1.73l-80,80a8,8,0,0,0,0,11.32l80,80A8,8,0,0,0,168,208V48A8,8,0,0,0,163.06,40.61ZM152,188.69,91.31,128,152,67.31Z"/></svg>',
    right: '<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M176,128,96,208V48Z" opacity="0.2"/><path d="M181.66,122.34l-80-80A8,8,0,0,0,88,48V208a8,8,0,0,0,13.66,5.66l80-80A8,8,0,0,0,181.66,122.34ZM104,188.69V67.31L164.69,128Z"/></svg>',
    calendar: '<svg viewBox="0 0 256 256" fill="currentColor" aria-hidden="true"><path d="M216,48V88H40V48a8,8,0,0,1,8-8H208A8,8,0,0,1,216,48Z" opacity="0.2"/><path d="M208,32H184V24a8,8,0,0,0-16,0v8H88V24a8,8,0,0,0-16,0v8H48A16,16,0,0,0,32,48V208a16,16,0,0,0,16,16H208a16,16,0,0,0,16-16V48A16,16,0,0,0,208,32ZM72,48v8a8,8,0,0,0,16,0V48h80v8a8,8,0,0,0,16,0V48h24V80H48V48ZM208,208H48V96H208V208Zm-68-76a12,12,0,1,1-12-12A12,12,0,0,1,140,132Zm44,0a12,12,0,1,1-12-12A12,12,0,0,1,184,132ZM96,172a12,12,0,1,1-12-12A12,12,0,0,1,96,172Zm44,0a12,12,0,1,1-12-12A12,12,0,0,1,140,172Zm44,0a12,12,0,1,1-12-12A12,12,0,0,1,184,172Z"/></svg>'
} as const;

const PIP_SURFACE_CSS = `
:host { display: flex; justify-content: center; inline-size: 100%; block-size: 100%; min-inline-size: 0; max-inline-size: none; }
.ui-cal-flyout__panel { inline-size: 100%; max-inline-size: 360px; block-size: 100%; min-block-size: 0; overflow: auto; border: 0; border-radius: 0; box-shadow: none; }
.ui-cal-flyout__icon { display: block; inline-size: 1.25rem; block-size: 1.25rem; flex: 0 0 auto; color: currentColor; }
.ui-cal-flyout__open .ui-cal-flyout__icon { inline-size: 1.1rem; block-size: 1.1rem; }
`;

function resolvePipTheme(theme?: string | null): "light" | "dark" {
    if (theme === "light" || theme === "dark") return theme;
    const rootTheme = document.documentElement.getAttribute("data-theme");
    if (rootTheme === "light" || rootTheme === "dark") return rootTheme;
    try {
        return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
    } catch {
        return "dark";
    }
}

/**
 * A PiP window has an empty document and cannot share constructed stylesheets with the opener.
 * Copy the source token sheet text so `light-dark()`, `@function`, and `--color-*` resolve.
 */
function copyTokenStyles(doc: Document): void {
    const seen = new Set<string>();
    const append = (text: string | null | undefined): void => {
        if (!text || seen.has(text) || !PIP_TOKEN_MARKER.test(text)) return;
        seen.add(text);
        const style = doc.createElement("style");
        style.textContent = text;
        doc.head.appendChild(style);
    };
    const readSheet = (sheet: CSSStyleSheet | null | undefined): void => {
        if (!sheet) return;
        const stored = cssTextForAdoptedSheet(sheet);
        if (stored) {
            append(stored);
            return;
        }
        try {
            append(Array.from(sheet.cssRules).map((rule) => rule.cssText).join("\n"));
        } catch {
            /* cross-origin sheet — not needed for local theme tokens */
        }
    };
    for (const sheet of Array.from(document.adoptedStyleSheets ?? [])) readSheet(sheet);
    for (const sheet of Array.from(document.styleSheets)) readSheet(sheet);
    for (const styleEl of Array.from(document.querySelectorAll("style"))) append(styleEl.textContent);
}

function createPipIcon(doc: Document, markup: string): HTMLElement {
    const span = doc.createElement("span");
    span.className = "ui-cal-flyout__icon";
    span.setAttribute("aria-hidden", "true");
    span.innerHTML = markup;
    return span;
}

function buildCalendarPipPanel(doc: Document): HTMLElement {
    const panel = doc.createElement("div");
    panel.className = "ui-cal-flyout__panel";
    panel.setAttribute("part", "panel");

    const header = doc.createElement("header");
    header.className = "ui-cal-flyout__header";
    header.setAttribute("part", "header");
    const today = doc.createElement("p");
    today.className = "ui-cal-flyout__today";
    today.setAttribute("part", "today");
    header.appendChild(today);

    const nav = doc.createElement("div");
    nav.className = "ui-cal-flyout__nav";
    nav.setAttribute("part", "nav");
    const prev = doc.createElement("button");
    prev.type = "button";
    prev.className = "ui-cal-flyout__nav-btn";
    prev.dataset.nav = "prev";
    prev.setAttribute("aria-label", "Previous month");
    prev.title = "Previous month";
    prev.appendChild(createPipIcon(doc, PIP_ICON_SVG.left));
    const monthLabel = doc.createElement("div");
    monthLabel.className = "ui-cal-flyout__month-label";
    monthLabel.setAttribute("part", "month-label");
    monthLabel.setAttribute("aria-live", "polite");
    const next = doc.createElement("button");
    next.type = "button";
    next.className = "ui-cal-flyout__nav-btn";
    next.dataset.nav = "next";
    next.setAttribute("aria-label", "Next month");
    next.title = "Next month";
    next.appendChild(createPipIcon(doc, PIP_ICON_SVG.right));
    nav.append(prev, monthLabel, next);

    const weekdays = doc.createElement("div");
    weekdays.className = "ui-cal-flyout__weekdays";
    weekdays.setAttribute("part", "weekdays");
    weekdays.setAttribute("role", "row");

    const grid = doc.createElement("div");
    grid.className = "ui-cal-flyout__grid";
    grid.setAttribute("part", "grid");
    grid.setAttribute("role", "grid");

    const openBtn = doc.createElement("button");
    openBtn.type = "button";
    openBtn.className = "ui-cal-flyout__open";
    openBtn.setAttribute("part", "open-calendar");
    openBtn.dataset.calOpen = "";
    openBtn.appendChild(createPipIcon(doc, PIP_ICON_SVG.calendar));
    const openLabel = doc.createElement("span");
    openLabel.textContent = "Открыть календарь";
    openBtn.appendChild(openLabel);

    panel.append(header, nav, weekdays, grid, openBtn);
    return panel;
}

function mountCalendarPipSurface(win: Window, seed: CalendarPipSeed): () => void {
    const doc = win.document;
    const theme = resolvePipTheme(seed.theme);
    doc.documentElement.lang = document.documentElement.lang || "en";
    doc.documentElement.setAttribute("data-theme", theme);
    doc.documentElement.style.height = "100%";
    doc.documentElement.style.colorScheme = theme;
    copyTokenStyles(doc);

    /* WallpaperTheme may override the seed inline on the opener root. */
    const sourceStyle = getComputedStyle(document.documentElement);
    for (const token of ["--color-primary", "--base-color", "--base-color-neutralized"]) {
        const value = sourceStyle.getPropertyValue(token).trim();
        if (value) doc.documentElement.style.setProperty(token, value);
    }

    doc.body.style.cssText = [
        "margin:0",
        "padding:0",
        "block-size:100%",
        "overflow:hidden",
        "background:var(--color-surface-container-low)",
        "color:var(--color-on-surface)",
        "font-family:var(--font-family, system-ui, sans-serif)",
        `color-scheme:${theme}`
    ].join(";");

    const host = doc.createElement("div");
    host.className = "ui-cal-flyout ui-cal-flyout--pip";
    host.dataset.theme = theme;
    host.style.cssText = "display:block;inline-size:100%;block-size:100%;";
    host.style.colorScheme = theme;
    doc.body.replaceChildren(host);

    const shadow = host.attachShadow({ mode: "open" });
    const styleEl = doc.createElement("style");
    styleEl.textContent = `${String(styles)}\n${PIP_SURFACE_CSS}`;
    const panel = buildCalendarPipPanel(doc);
    shadow.append(styleEl, panel);

    const state = {
        year: seed.year,
        month: seed.month,
        selected: seed.selected ? new Date(seed.selected.getTime()) : null
    };
    const paint = (): void => paintCalendarFrame(shadow, doc, state.year, state.month, state.selected);

    const onClick = (ev: Event): void => {
        const target = ev.target as HTMLElement | null;
        if (target?.closest?.("[data-cal-open]")) {
            const selected = state.selected;
            closeCalendarPip();
            openCalendarOrganizer(selected);
            return;
        }
        const nav = target?.closest?.("[data-nav]") as HTMLElement | null;
        if (nav) {
            if (nav.dataset.nav === "prev") {
                state.month -= 1;
                if (state.month < 0) {
                    state.month = 11;
                    state.year -= 1;
                }
            } else if (nav.dataset.nav === "next") {
                state.month += 1;
                if (state.month > 11) {
                    state.month = 0;
                    state.year += 1;
                }
            }
            paint();
            return;
        }
        const day = target?.closest?.(".ui-cal-flyout__day") as HTMLElement | null;
        if (!day) return;
        const iso = day.dataset.date;
        if (!iso) return;
        state.selected = new Date(iso);
        shadow.querySelectorAll(".ui-cal-flyout__day[data-selected]").forEach((node) => node.removeAttribute("data-selected"));
        day.setAttribute("data-selected", "");
        const EventCtor = doc.defaultView?.CustomEvent ?? CustomEvent;
        day.dispatchEvent(
            new EventCtor("calendar-select", {
                bubbles: true,
                composed: true,
                detail: { date: state.selected }
            })
        );
    };
    shadow.addEventListener("click", onClick);
    paint();
    return () => shadow.removeEventListener("click", onClick);
}

export function isCalendarPipOpen(): boolean {
    return pipWindow !== null && !pipWindow.closed;
}

export function closeCalendarPip(): void {
    const win = pipWindow;
    pipWindow = null;
    pipCleanup?.();
    pipCleanup = null;
    if (win && !win.closed) {
        try {
            win.close();
        } catch {
            /* ignore */
        }
    }
}

/**
 * Toggle the calendar Document PiP window. MUST be called from a user gesture:
 * `requestWindow()` rejects with NotAllowedError without transient activation.
 */
export async function toggleCalendarPip(seed?: Partial<CalendarPipSeed>): Promise<void> {
    if (isCalendarPipOpen()) {
        closeCalendarPip();
        return;
    }
    const api = getDocumentPipApi();
    if (!api) return;
    const now = new Date();
    const resolvedSeed: CalendarPipSeed = {
        year: seed?.year ?? now.getFullYear(),
        month: seed?.month ?? now.getMonth(),
        selected: seed?.selected ?? null,
        theme: seed?.theme ?? document.documentElement.getAttribute("data-theme")
    };

    let win: Window;
    try {
        win = await api.requestWindow({
            width: PIP_WIDTH,
            height: PIP_HEIGHT,
            disallowReturnToOpener: true,
            preferInitialWindowPlacement: true
        });
    } catch (error) {
        // NotAllowedError without a gesture / NotSupportedError when disabled.
        console.warn("[CalendarFlyout] Document PiP requestWindow rejected", error);
        return;
    }

    /* INVARIANT: opening PiP replaces the anchored flyout; the PiP window owns the visible panel. */
    closeCalendarFlyout();
    pipCleanup = mountCalendarPipSurface(win, resolvedSeed);
    pipWindow = win;
    win.addEventListener(
        "pagehide",
        () => {
            if (pipWindow === win) {
                pipCleanup?.();
                pipCleanup = null;
                pipWindow = null;
            }
        },
        { once: true }
    );
}
