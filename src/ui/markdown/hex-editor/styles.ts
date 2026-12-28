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
    font-size: 0.8125rem;
    line-height: 1.5;
    font-variant-numeric: tabular-nums;
    z-index: 1;
    pointer-events: auto;
}
:host([hidden]) {
    display: none !important;
    content-visibility: auto;
}
.cw-hex-editor__wrap {
    display: grid;
    grid-template-columns: max-content minmax(0, 1fr) max-content;
    grid-template-rows: auto minmax(0, 1fr) auto;
    flex: 1 1 auto;
    min-width: 0;
    min-height: 0;
    width: 100%;
    height: 100%;
    overflow: hidden;
    box-sizing: border-box;
}
.cw-hex-editor__head {
    display: contents;
}
.cw-hex-editor__head-addr {
    grid-column: 1;
    grid-row: 1;
    box-sizing: border-box;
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
    display: inline-block;
    box-sizing: border-box;
    padding: 0.15rem 0 0.15rem var(--view-padding, 0.75rem);
    white-space: pre;
    color: var(--view-muted, currentColor);
    opacity: 0.78;
    will-change: transform;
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
.cw-hex-editor__addresses {
    grid-column: 1;
    grid-row: 2;
    box-sizing: border-box;
    margin: 0;
    padding: var(--view-padding, 0.75rem) 0.35rem var(--view-padding, 0.75rem) var(--view-padding, 0.75rem);
    overflow: hidden;
    white-space: pre;
    font: inherit;
    line-height: 1.5;
    color: var(--view-muted, currentColor);
    opacity: 0.82;
    user-select: none;
    pointer-events: none;
    min-width: 0;
    min-height: 0;
}
.cw-hex-editor__address-chunk {
    display: block;
    white-space: pre;
    line-height: 1.5;
    min-height: 1.5em;
}
.cw-hex-editor__scroll {
    grid-column: 2;
    grid-row: 2;
    box-sizing: border-box;
    min-width: 0;
    min-height: 0;
    overflow: auto;
    padding: var(--view-padding, 0.75rem);
    scrollbar-width: thin;
    scrollbar-gutter: stable;
    background: transparent;
    overscroll-behavior: none;
}
.cw-hex-editor__input {
    display: block;
    box-sizing: border-box;
    flex: 0 0 auto;
    width: max-content;
    min-width: 100%;
    height: auto;
    min-height: 0;
    margin: 0;
    padding: 0;
    border: none;
    resize: none;
    outline: none;
    color: inherit;
    background: transparent;
    font: inherit;
    font-variant-numeric: tabular-nums;
    text-transform: uppercase;
    letter-spacing: 0;
    line-height: 1.5;
    white-space: pre;
    overflow-wrap: normal;
    word-break: normal;
    tab-size: 4;
    overflow: hidden;
    field-sizing: content;
    content-visibility: auto;
    contain-intrinsic-size: auto 8rem;
}
:host([data-latin1]) .cw-hex-editor__input {
    content-visibility: visible;
}
.cw-hex-editor__input::placeholder {
    text-transform: none;
}
.cw-hex-editor__latin1 {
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
    overflow: auto;
    white-space: pre;
    overflow-wrap: normal;
    word-break: normal;
    line-height: 1.5;
    text-transform: none;
    font-variant-numeric: tabular-nums;
    letter-spacing: 0;
    border-left: 1px solid rgba(128, 128, 128, 0.35);
    background: var(--view-bg, inherit);
    color: inherit;
    scrollbar-width: none;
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
    line-height: 1.5;
}
.cw-hex-editor__scroll::after,
.cw-hex-editor__latin1::after,
.cw-hex-editor__addresses::after {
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
    gap: 0.35rem 0.6rem;
    box-sizing: border-box;
    padding: 0.3rem 0.5rem;
    border-top: 1px solid rgba(128, 128, 128, 0.25);
    background: color-mix(in oklab, var(--view-bg, transparent) 88%, transparent);
    font-size: 0.72rem;
    line-height: 1.2;
    position: relative;
    z-index: 3;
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
    margin-left: auto;
    padding: 0.1rem 0.45rem;
    border: 1px solid rgba(128, 128, 128, 0.35);
    border-radius: 0.35rem;
    background: transparent;
    color: inherit;
    font: inherit;
    cursor: pointer;
    min-height: 1.5rem;
}
`;

export const hexEditorShadowCss = (): string => HEX_EDITOR_SHADOW_CSS;
