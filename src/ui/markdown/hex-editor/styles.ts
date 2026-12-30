/**
 * FIND:hex-editor
 * WHY: Shadow `<style>` is the only sheet that paints this tree.
 * INVARIANT: flatten only — no @layer / nesting / @scope / stretch / light-dark.
 * COMPAT: Capacitor WebView drops stretch / cqb / light-dark and the whole declaration.
 */
export const HEX_EDITOR_SHADOW_CSS = `
:host {
    display: flex;
    flex-direction: row;
    box-sizing: border-box;
    width: 100%;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden !important;
    color: var(--view-fg, inherit);
    background-color: var(--view-bg, transparent);
    color-scheme: inherit;
    font-family: var(--font-family-mono, "Fira Code", "Fira Mono", "JetBrains Mono", "Cascadia Mono", "Noto Sans Mono", "DejaVu Sans Mono", "Liberation Mono", "Roboto Mono", "SF Mono", ui-monospace, Menlo, Consolas, monospace);
    --hex-base-font-size: 0.8125rem;
    --hex-zoom: 1;
    font-size: calc(var(--hex-base-font-size) * var(--hex-zoom, 1));
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
    --hex-sel: rgba(0, 122, 204, 0.42);
    --hex-cols: 16;
    --hex-row-h: 1.5em;
    --hex-letter-spacing: 0.08em;
    --hex-col-gap: 0.5ch;
    --addr-chars: 6;
    --addr-w: calc(var(--addr-chars) * 1ch + var(--view-padding, 0.75rem) + 0.35rem);
    z-index: 1;
    pointer-events: auto;
    outline: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
}
:host([hidden]) {
    display: none !important;
    content-visibility: auto;
}
@media (pointer: coarse), (max-width: 640px) {
    :host {
        --hex-base-font-size: 1rem;
        --hex-row-h: 2em;
    }
}
:host([data-keypad="on"]) {
    --hex-base-font-size: 1rem;
    --hex-row-h: 2em;
}
.cw-hex-editor__wrap {
    position: relative;
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr) max-content;
    grid-template-rows: auto minmax(0, 1fr) auto auto;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    box-sizing: border-box;
    container-type: inline-size;
}
.cw-hex-editor__head {
    display: contents;
}
.cw-hex-editor__head-addr {
    grid-column: 1;
    grid-row: 1;
    box-sizing: border-box;
    width: var(--addr-w);
    padding: 0.15rem 0.35rem 0.15rem var(--view-padding, 0.75rem);
    color: var(--view-muted, currentColor);
    opacity: 0.72;
    white-space: nowrap;
    user-select: none;
    pointer-events: none;
    line-height: 1.5;
}
.cw-hex-editor__head-cols {
    grid-column: 2;
    grid-row: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    user-select: none;
    pointer-events: none;
    line-height: 1.5;
    border-bottom: 1px solid rgba(128, 128, 128, 0.2);
}
.cw-hex-editor__head-cols-inner {
    display: grid;
    grid-template-columns: repeat(var(--hex-cols, 16), 3ch);
    column-gap: var(--hex-col-gap);
    width: max-content;
    box-sizing: border-box;
    padding: 0.15rem 0;
    white-space: nowrap;
    color: var(--view-muted, currentColor);
    opacity: 0.78;
    will-change: transform;
}
.cw-hex-editor__head-col {
    display: block;
    width: 3ch;
    white-space: pre;
    text-align: left;
}
.cw-hex-editor__head-ascii {
    grid-column: 3;
    grid-row: 1;
    box-sizing: border-box;
    padding: 0.15rem var(--view-padding, 0.75rem);
    color: var(--view-muted, currentColor);
    opacity: 0.72;
    white-space: nowrap;
    user-select: none;
    pointer-events: none;
    border-left: 1px solid rgba(128, 128, 128, 0.25);
    border-bottom: 1px solid rgba(128, 128, 128, 0.2);
    line-height: 1.5;
}
.cw-hex-editor__chunk {
    display: grid;
    grid-template-columns: var(--addr-w) max-content;
    align-items: start;
    gap: 0;
    row-gap: 0;
    column-gap: 0;
    width: max-content;
    min-width: 100%;
    margin: 0;
    padding: 0;
    content-visibility: auto;
    contain-intrinsic-block-size: auto calc(var(--hex-rows, 1) * var(--hex-row-h, 1.5em));
}
.cw-hex-editor__address-chunk {
    display: grid;
    grid-auto-rows: var(--hex-row-h, 1.5em);
    position: sticky;
    left: 0;
    z-index: 2;
    align-self: start;
    box-sizing: border-box;
    width: var(--addr-w);
    margin: 0;
    padding: 0 0.35rem 0 var(--view-padding, 0.75rem);
    font: inherit;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
    color: var(--view-muted, currentColor);
    opacity: 0.82;
    background-color: var(--view-bg, transparent);
    user-select: none;
    pointer-events: none;
}
.cw-hex-editor__address-row {
    display: block;
    box-sizing: border-box;
    height: var(--hex-row-h, 1.5em);
    margin: 0;
    padding: 0;
    white-space: pre;
    font: inherit;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
    line-height: var(--hex-row-h, 1.5em);
}
.cw-hex-editor__scroll {
    touch-action: pan-x pan-y;
    grid-column: 1 / 3;
    grid-row: 2;
    position: relative;
    box-sizing: border-box;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    padding: var(--view-padding, 0.75rem) var(--view-padding, 0.75rem) 0 0;
    scrollbar-width: thin;
    scrollbar-gutter: stable;
    background: transparent;
    overscroll-behavior: none;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
}
.cw-hex-editor__grid {
    display: grid;
    grid-template-columns: repeat(var(--hex-cols, 16), 3ch);
    grid-auto-rows: var(--hex-row-h, 1.5em);
    align-content: start;
    justify-content: start;
    gap: 0;
    row-gap: 0;
    column-gap: var(--hex-col-gap);
    width: max-content;
    min-width: 100%;
    margin: 0;
    padding: 0;
    font: inherit;
    line-height: 1.5;
    white-space: normal;
}
.cw-hex-editor__byte {
    display: block;
    box-sizing: border-box;
    width: 3ch;
    height: var(--hex-row-h, 1.5em);
    min-height: var(--hex-row-h, 1.5em);
    margin: 0;
    padding: 0;
    border: none;
    white-space: pre;
    text-align: left;
    text-transform: uppercase;
    font: inherit;
    font-variant-numeric: tabular-nums;
    letter-spacing: var(--hex-letter-spacing);
    line-height: var(--hex-row-h, 1.5em);
    color: inherit;
    background-color: transparent;
    background-repeat: no-repeat;
    background-position: 0 0;
    background-size: 0 0;
    user-select: none;
    -webkit-user-select: none;
    -webkit-touch-callout: none;
}
.cw-hex-editor__byte[data-sel="h"],
.cw-hex-editor__byte[data-cur="h"] {
    background-image: linear-gradient(var(--hex-sel), var(--hex-sel));
    background-size: calc(1ch + var(--hex-letter-spacing)) 100%;
    background-position: 0 0;
}
.cw-hex-editor__byte[data-sel="l"],
.cw-hex-editor__byte[data-cur="l"] {
    background-image: linear-gradient(var(--hex-sel), var(--hex-sel));
    background-size: calc(1ch + var(--hex-letter-spacing)) 100%;
    background-position: calc(1ch + var(--hex-letter-spacing)) 0;
}
.cw-hex-editor__byte[data-sel="b"] {
    background-image: linear-gradient(var(--hex-sel), var(--hex-sel));
    background-size: calc(2ch + var(--hex-letter-spacing) * 2) 100%;
    background-position: 0 0;
}
.cw-hex-editor__byte--ghost {
    color: transparent;
    pointer-events: none;
}
.cw-hex-editor__latin1 {
    touch-action: pan-x pan-y;
    grid-column: 3;
    grid-row: 2;
    display: none;
    flex-direction: column;
    box-sizing: border-box;
    min-width: 0;
    min-height: 0;
    max-width: min(48ch, 46vw);
    margin: 0;
    padding: var(--view-padding, 0.75rem);
    overflow: hidden;
    white-space: pre;
    overflow-wrap: normal;
    word-break: normal;
    line-height: var(--hex-row-h, 1.5em);
    text-transform: none;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
    word-spacing: calc(var(--hex-col-gap) / 2);
    border-left: 1px solid rgba(128, 128, 128, 0.35);
    background: var(--view-bg, inherit);
    color: inherit;
    scrollbar-width: none;
}
.cw-hex-editor__latin1-shift {
    display: flex;
    flex-direction: column;
    width: max-content;
    min-width: 100%;
    margin: 0;
    padding: 0;
    will-change: transform;
}
:host([data-latin1]) .cw-hex-editor__latin1 {
    display: flex;
}
:host(:not([data-latin1])) .cw-hex-editor__latin1,
:host(:not([data-latin1])) .cw-hex-editor__head-ascii {
    display: none !important;
}
.cw-hex-editor__latin1-chunk {
    display: block;
    box-sizing: border-box;
    width: max-content;
    min-width: 100%;
    margin: 0;
    padding: 0;
    white-space: pre;
    line-height: var(--hex-row-h, 1.5em);
    content-visibility: auto;
    contain-intrinsic-block-size: auto calc(var(--hex-rows, 1) * var(--hex-row-h, 1.5em));
}
.cw-hex-editor__scroll::after {
    content: "";
    display: block;
    width: 100%;
    height: var(--view-padding, 0.75rem);
    pointer-events: none;
}
.cw-hex-editor__latin1-sel {
    background: rgba(0, 122, 204, 0.38);
    color: inherit;
    padding: 0;
}
.cw-hex-editor__bar {
    grid-column: 1 / -1;
    grid-row: 3;
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 0.35rem 0.5rem;
    box-sizing: border-box;
    padding: 0.3rem 0.5rem;
    border-top: 1px solid rgba(128, 128, 128, 0.25);
    background: color-mix(in oklab, var(--view-bg, transparent) 88%, transparent);
    font-size: 0.72rem;
    line-height: 1.2;
    position: relative;
    z-index: 3;
}
.cw-hex-editor__bar-group {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    gap: 0.35rem;
    min-width: 0;
}
.cw-hex-editor__bar-toggles {
    margin-left: auto;
}
@container (max-inline-size: 640px) {
    .cw-hex-editor__bar-primary {
        flex: 1 1 100%;
    }
}
.cw-hex-editor__bar-primary {
    flex-wrap: wrap;
}
@container (max-inline-size: 360px) {
    .cw-hex-editor__bar {
        column-gap: 0.25rem;
    }
    .cw-hex-editor__bar-group {
        gap: 0.25rem;
    }
    .cw-hex-editor__bar-btn,
    .cw-hex-editor__toggle {
        padding-inline: 0.3rem;
    }
}
@media (max-width: 640px) {
    .cw-hex-editor__bar-primary {
        flex: 1 1 100%;
    }
}
.cw-hex-editor__ctl {
    display: inline-flex;
    align-items: center;
    gap: 0.25rem;
    white-space: nowrap;
    color: var(--view-muted, currentColor);
}
.cw-hex-editor__ctl select {
    font: inherit;
    color: inherit;
    background: transparent;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 0.35rem;
    padding: 0.1rem 0.25rem;
    min-height: 1.5rem;
}
.cw-hex-editor__toggle {
    margin-left: 0;
    padding: 0.1rem 0.45rem;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 0.35rem;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    min-height: 1.5rem;
}
.cw-hex-editor__bar-btn {
    padding: 0.1rem 0.45rem;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 0.35rem;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    min-height: 1.5rem;
}
.cw-hex-editor__bar-btn:disabled,
.cw-hex-editor__toggle:disabled {
    opacity: 0.45;
    cursor: default;
}
.cw-hex-editor__toggle + .cw-hex-editor__toggle {
    margin-left: 0;
}
.cw-hex-editor__toggle[aria-expanded="true"] {
    background: rgba(0, 122, 204, 0.25);
    border-color: rgba(0, 122, 204, 0.65);
}
.cw-hex-editor__keypad-dock {
    display: none;
    grid-column: 1 / -1;
    grid-row: 4;
    box-sizing: border-box;
    flex-direction: column;
    gap: 0.25rem;
    padding: 0.3rem 0.5rem 0.35rem;
    border-top: 1px solid rgba(128, 128, 128, 0.25);
    background: color-mix(in oklab, var(--view-bg, transparent) 88%, transparent);
    position: relative;
    z-index: 3;
}
:host([data-keypad="on"]) .cw-hex-editor__keypad-dock {
    display: flex;
}
.cw-hex-editor__keypad {
    display: grid;
    grid-template-columns: repeat(7, minmax(0, 1fr));
    gap: 0.25rem;
    min-width: 0;
}
.cw-hex-editor__keypad-help {
    font-size: 0.68rem;
    line-height: 1.3;
    color: var(--view-muted, currentColor);
    padding: 0.1rem 0.05rem;
}
.cw-hex-editor__keypad-help[hidden] {
    display: none !important;
}
.cw-hex-editor__key {
    box-sizing: border-box;
    min-height: 2.2rem;
    margin: 0;
    padding: 0;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 0.35rem;
    background: var(--view-bg, transparent);
    color: inherit;
    font: inherit;
    font-size: 0.82rem;
    line-height: 1;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    cursor: pointer;
    touch-action: manipulation;
    user-select: none;
    -webkit-user-select: none;
}
.cw-hex-editor__key:active {
    background: rgba(0, 122, 204, 0.25);
}
.cw-hex-editor__key[aria-pressed="true"],
.cw-hex-editor__key[aria-expanded="true"] {
    background: rgba(0, 122, 204, 0.25);
    border-color: rgba(0, 122, 204, 0.65);
}
.cw-hex-editor__key--action {
    font-size: 0.72rem;
}
.cw-hex-editor__key--icon svg {
    width: 1.15rem;
    height: 1.15rem;
    display: block;
}
.cw-hex-editor__context-menu {
    position: absolute;
    z-index: 30;
    display: flex;
    flex-direction: column;
    align-items: stretch;
    gap: 0.125rem;
    min-width: 10.5rem;
    max-width: min(16rem, calc(100% - 0.5rem));
    max-height: min(70%, 22rem);
    overflow-y: auto;
    padding: 0.25rem;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 0.5rem;
    background: color-mix(in oklab, var(--view-bg, #fff) 94%, var(--view-fg, #111) 6%);
    color: var(--view-fg, inherit);
    box-shadow: 0 10px 28px rgba(0, 0, 0, 0.28);
    font-size: 0.75rem;
    line-height: 1.25;
    box-sizing: border-box;
    scrollbar-width: thin;
}
.cw-hex-editor__context-menu[hidden] {
    display: none !important;
}
.cw-hex-editor__menu-item {
    display: flex;
    align-items: center;
    width: 100%;
    min-height: 1.8rem;
    padding: 0.25rem 0.5rem;
    border: 0;
    border-radius: 0.35rem;
    background: transparent;
    color: inherit;
    font: inherit;
    text-align: left;
    cursor: pointer;
    box-sizing: border-box;
}
.cw-hex-editor__menu-item:hover,
.cw-hex-editor__menu-item:focus-visible {
    background: color-mix(in oklab, var(--color-primary, #007acc) 18%, transparent);
    outline: none;
}
.cw-hex-editor__menu-item:disabled {
    opacity: 0.42;
    cursor: default;
    background: transparent;
}
.cw-hex-editor__menu-label {
    padding: 0.3rem 0.5rem 0.1rem;
    color: var(--view-muted, currentColor);
    font-size: 0.64rem;
    text-transform: uppercase;
    letter-spacing: 0.04em;
    opacity: 0.78;
}
.cw-hex-editor__menu-head {
    display: flex;
    align-items: center;
    gap: 0.25rem;
    padding: 0 0 0.15rem;
    position: sticky;
    top: 0;
    background: inherit;
    z-index: 1;
}
.cw-hex-editor__menu-back {
    width: 1.8rem;
    flex: 0 0 auto;
    justify-content: center;
    padding: 0.25rem 0;
}
.cw-hex-editor__menu-title {
    font-size: 0.72rem;
    font-weight: 600;
}
.cw-hex-editor__menu-sep {
    height: 1px;
    margin: 0.15rem 0.25rem;
    background: rgba(128, 128, 128, 0.35);
}
`;

export const hexEditorShadowCss = (): string => HEX_EDITOR_SHADOW_CSS;
