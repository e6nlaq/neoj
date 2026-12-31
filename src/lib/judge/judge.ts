import type { AnsiStyles } from "@/lib/util/ansi";
import { maxValue } from "@/lib/util/numbers";

export const caseVerdicts = ["AC", "WA", "TLE", "MLE", "OLE", "IE", "RE", "UNJUDGED"] as const;

export type CaseVerdict = (typeof caseVerdicts)[number];

export interface ComparisonOptions {
    ignoreTrailingSpace: boolean;
    ignoreTrailingNewline: boolean;
    /**
     * When set, compare whitespace-separated tokens and accept a numeric
     * difference of up to `10 ** -errorExponent` instead of comparing text.
     */
    errorExponent?: number;
}

/** Range accepted by `neoj test --error` and `test.error`. */
export const errorExponentBounds = { min: 0, max: 15 } as const;

/** Round away the noise a logarithm picks up, so 1e-9 stays exactly 9. */
function normalizeErrorExponent(exponent: number): number {
    const rounded = Math.round(exponent * 1e12) / 1e12;
    return rounded === 0 ? 0 : rounded;
}

/**
 * Resolve the `--error` value to the exponent used by the comparison.
 *
 * A whole number is an exponent: 9 means 10^-9. Any other number is the
 * tolerance itself: 1e-9 and 0.000000001 also mean 10^-9, and 2e-9 becomes the
 * equivalent exponent. Returns undefined when neither reading is in range.
 */
export function resolveErrorExponent(value: number): number | undefined {
    const { min, max } = errorExponentBounds;
    if (!Number.isFinite(value)) {
        return undefined;
    }
    if (Number.isInteger(value)) {
        return value >= min && value <= max ? value : undefined;
    }
    if (value <= 0 || value > 1) {
        return undefined;
    }
    const exponent = normalizeErrorExponent(-Math.log10(value));
    return exponent >= min && exponent <= max ? exponent : undefined;
}

/** Background tint used by the comparison report. */
export const diffBackgroundModes = ["dark", "light", "none"] as const;

export type DiffBackgroundMode = (typeof diffBackgroundModes)[number];

/** The pair of numeric tokens behind a tolerance failure, kept for the report. */
export interface NumericMismatch {
    expected: string;
    actual: string;
}

export interface ComparisonResult {
    matched: boolean;
    expectedLines: readonly string[];
    actualLines: readonly string[];
    /** 1-based line number of the first difference, when there is one. */
    firstMismatchLine: number | undefined;
    /** The outputs only disagree on whether the text ends with a newline. */
    trailingNewlineOnly: boolean;
    expectedTrailingNewline: boolean;
    actualTrailingNewline: boolean;
    /** Set when the first difference is two numbers that exceed the tolerance. */
    numericMismatch: NumericMismatch | undefined;
}

export interface ComparisonFormatOptions {
    styles: AnsiStyles;
    columns: number;
    /** Try to place the expected and actual lines next to each other. */
    sideBySide: boolean;
    /** Prefix every row with a right-aligned line number. */
    lineNumbers: boolean;
    /** Tint differing rows for a dark or light terminal; defaults to no tint. */
    background?: DiffBackgroundMode;
}

export interface LinesTableOptions {
    styles: AnsiStyles;
    /** Column header, such as "Input" or "Output". */
    header: string;
    /** Prefix every row with a right-aligned line number. */
    lineNumbers: boolean;
    /** Rows the caller dropped from the end of the table. */
    omitted?: number;
}

const lineNumberHeader = "Line";

interface CellSegment {
    text: string;
    /** Render with bold and the cell color. */
    marked?: boolean;
    /** Render in dim text, for placeholders such as an empty line. */
    dim?: boolean;
}

interface TableCell {
    /** Visible text; `segments` must join into exactly this value. */
    text: string;
    /** Rich rendering used by the comparison table. */
    segments?: readonly CellSegment[];
    /** Color of the marked segments; green is expected, red is actual. */
    color?: "green" | "red";
}

interface TableRow {
    /** 1-based line number shown in the gutter. */
    number: number;
    cells: readonly TableCell[];
}

/** Shown in place of an empty line so a blank row stays visible. */
const emptyLineMarker = "(empty line)";

function emptyLineCell(color?: "green" | "red", marked = false): TableCell {
    if (marked) {
        return {
            text: emptyLineMarker,
            color,
            segments: [{ text: emptyLineMarker, marked: true }],
        };
    }

    return {
        text: emptyLineMarker,
        segments: [{ text: emptyLineMarker, dim: true }],
    };
}

interface VisualChar {
    /** Text shown in place of the source character. */
    visible: string;
    /** True when `visible` stands in for an invisible character. */
    marker: boolean;
    /** Length of the source character in UTF-16 code units. */
    rawLength: number;
}

/** Make invisible characters visible without changing ordinary spacing. */
function visualizeLineChars(text: string): VisualChar[] {
    const chars = [...text];
    return chars.map((char, index) => {
        if (char === " ") {
            const atEdge = index === 0 || index === chars.length - 1;
            const inRun = chars[index - 1] === " " || chars[index + 1] === " ";
            if (atEdge || inRun) {
                return { visible: "␣", marker: true, rawLength: 1 };
            }
            return { visible: char, marker: false, rawLength: 1 };
        }
        if (char === "\t") {
            return { visible: "→", marker: true, rawLength: 1 };
        }

        const codePoint = char.codePointAt(0) ?? 0;
        if (/\p{Cc}/u.test(char)) {
            const visible =
                codePoint === 0x7f
                    ? "␡"
                    : codePoint < 0x20
                      ? String.fromCodePoint(0x2400 + codePoint)
                      : `<U+${codePoint.toString(16).toUpperCase().padStart(4, "0")}>`;
            return { visible, marker: true, rawLength: char.length };
        }
        if (/\p{Cf}/u.test(char)) {
            const padded = codePoint.toString(16).toUpperCase().padStart(4, "0");
            return { visible: `<U+${padded}>`, marker: true, rawLength: char.length };
        }
        if (/\p{Zs}/u.test(char)) {
            return { visible: "␣", marker: true, rawLength: char.length };
        }

        return { visible: char, marker: false, rawLength: char.length };
    });
}

function visibleLineText(entries: readonly VisualChar[]): string {
    return entries.map((entry) => entry.visible).join("");
}

function styledSegmentsFromVisual(
    entries: readonly VisualChar[],
    rawSegments: readonly CellSegment[],
): CellSegment[] {
    const styled: CellSegment[] = [];
    let entryIndex = 0;

    for (const segment of rawSegments) {
        let remaining = segment.text.length;
        const segmentEntries: VisualChar[] = [];
        while (remaining > 0) {
            const entry = entries[entryIndex];
            if (entry === undefined) {
                break;
            }
            segmentEntries.push(entry);
            remaining -= entry.rawLength;
            entryIndex += 1;
        }

        if (segment.marked === true || segment.dim === true) {
            const visible = visibleLineText(segmentEntries);
            if (visible !== "") {
                styled.push({ ...segment, text: visible });
            }
            continue;
        }

        let buffer = "";
        let bufferIsMarker = false;
        const flush = () => {
            if (buffer === "") {
                return;
            }
            styled.push(bufferIsMarker ? { text: buffer, dim: true } : { text: buffer });
            buffer = "";
        };
        for (const entry of segmentEntries) {
            if (buffer !== "" && bufferIsMarker !== entry.marker) {
                flush();
            }
            bufferIsMarker = entry.marker;
            buffer += entry.visible;
        }
        flush();
    }

    return styled;
}

function styledLineCell(
    rawText: string,
    color: "green" | "red",
    rawSegments: readonly CellSegment[],
): TableCell {
    const entries = visualizeLineChars(rawText);
    if (!entries.some((entry) => entry.marker)) {
        return { text: rawText, color, segments: rawSegments };
    }

    return {
        text: visibleLineText(entries),
        color,
        segments: styledSegmentsFromVisual(entries, rawSegments),
    };
}

function lineCell(text: string, color?: "green" | "red", marked = false): TableCell {
    if (text === "") {
        return emptyLineCell(color, marked);
    }

    const entries = visualizeLineChars(text);
    const visible = visibleLineText(entries);
    if (marked) {
        return { text: visible, color, segments: [{ text: visible, marked: true }] };
    }
    if (!entries.some((entry) => entry.marker)) {
        return color === undefined ? { text } : { text, color };
    }

    const segments = styledSegmentsFromVisual(entries, [{ text }]);
    return color === undefined ? { text: visible, segments } : { text: visible, color, segments };
}

function toRows(lines: readonly string[]): TableRow[] {
    return lines.map((text, index) => ({ number: index + 1, cells: [lineCell(text)] }));
}

export function normalizeLineEndings(text: string): string {
    return text.replaceAll("\r\n", "\n");
}

function splitOutput(text: string): string[] {
    const lines = text.split("\n");
    if (lines.length > 0 && lines.at(-1) === "") {
        lines.pop();
    }

    return lines;
}

function stripTrailingSpaces(lines: string[]): string[] {
    return lines.map((line) => line.replace(/[ \t\f\v]+$/u, ""));
}

function dropTrailingEmptyLines(lines: string[]): string[] {
    while (lines.length > 0 && lines.at(-1) === "") {
        lines.pop();
    }

    return lines;
}

function sameLines(left: readonly string[], right: readonly string[]): boolean {
    if (left.length !== right.length) {
        return false;
    }

    return left.every((line, index) => line === right[index]);
}

function firstDifferentLine(left: readonly string[], right: readonly string[]): number | undefined {
    const length = Math.max(left.length, right.length);
    for (let index = 0; index < length; index += 1) {
        if (left[index] !== right[index]) {
            return index + 1;
        }
    }

    return undefined;
}

/** Decimal and scientific notation only; hex, `NaN`, and `Infinity` stay text. */
const numericTokenPattern = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/u;

/** ASCII whitespace, which is what judges treat as a token separator. */
function isTokenSeparator(char: string): boolean {
    return (
        char === " " ||
        char === "\t" ||
        char === "\n" ||
        char === "\r" ||
        char === "\f" ||
        char === "\v"
    );
}

interface OutputToken {
    text: string;
    /** 1-based line the token starts on. */
    line: number;
}

function splitTokens(text: string): OutputToken[] {
    const tokens: OutputToken[] = [];
    let line = 1;
    let index = 0;
    while (index < text.length) {
        const char = text[index]!;
        if (char === "\n") {
            line += 1;
            index += 1;
            continue;
        }
        if (isTokenSeparator(char)) {
            index += 1;
            continue;
        }

        let end = index;
        while (end < text.length) {
            const next = text[end]!;
            if (next === "\n" || isTokenSeparator(next)) {
                break;
            }
            end += 1;
        }
        tokens.push({ text: text.slice(index, end), line });
        index = end;
    }

    return tokens;
}

function withinTolerance(actual: number, expected: number, exponent: number): boolean {
    return Math.abs(actual - expected) <= 10 ** -exponent * Math.max(1, Math.abs(expected));
}

interface TokenComparison {
    matched: boolean;
    firstMismatchLine: number | undefined;
    numericMismatch: NumericMismatch | undefined;
}

function compareTokens(expected: string, actual: string, exponent: number): TokenComparison {
    const expectedTokens = splitTokens(expected);
    const actualTokens = splitTokens(actual);
    const length = Math.max(expectedTokens.length, actualTokens.length);

    for (let index = 0; index < length; index += 1) {
        const left = expectedTokens[index];
        const right = actualTokens[index];
        if (left === undefined) {
            // The actual output has tokens the expected output never had.
            return {
                matched: false,
                firstMismatchLine: right?.line,
                numericMismatch: undefined,
            };
        }
        if (right === undefined) {
            return { matched: false, firstMismatchLine: left.line, numericMismatch: undefined };
        }
        if (left.text === right.text) {
            continue;
        }

        if (numericTokenPattern.test(left.text) && numericTokenPattern.test(right.text)) {
            const expectedValue = Number(left.text);
            const actualValue = Number(right.text);
            if (
                Number.isFinite(expectedValue) &&
                Number.isFinite(actualValue) &&
                withinTolerance(actualValue, expectedValue, exponent)
            ) {
                continue;
            }

            return {
                matched: false,
                firstMismatchLine: left.line,
                numericMismatch: { expected: left.text, actual: right.text },
            };
        }

        return { matched: false, firstMismatchLine: left.line, numericMismatch: undefined };
    }

    return { matched: true, firstMismatchLine: undefined, numericMismatch: undefined };
}

/**
 * Compare program output with the expected output.
 *
 * CRLF is always normalized; the two leniency switches match `-S` and `-N`.
 */
export function compareOutput(
    expected: string,
    actual: string,
    options: ComparisonOptions,
): ComparisonResult {
    const expectedText = normalizeLineEndings(expected);
    const actualText = normalizeLineEndings(actual);
    const expectedTrailingNewline = expectedText.endsWith("\n");
    const actualTrailingNewline = actualText.endsWith("\n");

    let expectedLines = splitOutput(expectedText);
    let actualLines = splitOutput(actualText);
    if (options.ignoreTrailingSpace) {
        expectedLines = stripTrailingSpaces(expectedLines);
        actualLines = stripTrailingSpaces(actualLines);
    }
    if (options.ignoreTrailingNewline) {
        expectedLines = dropTrailingEmptyLines(expectedLines);
        actualLines = dropTrailingEmptyLines(actualLines);
    }

    if (options.errorExponent !== undefined) {
        const compared = compareTokens(expectedText, actualText, options.errorExponent);
        // Whitespace is a separator, so trailing-newline differences cannot
        // make the output wrong once a tolerance is requested.
        return {
            matched: compared.matched,
            expectedLines,
            actualLines,
            firstMismatchLine: compared.firstMismatchLine,
            trailingNewlineOnly: false,
            expectedTrailingNewline,
            actualTrailingNewline,
            numericMismatch: compared.numericMismatch,
        };
    }

    const contentsEqual = sameLines(expectedLines, actualLines);
    const newlinesEqual =
        options.ignoreTrailingNewline || expectedTrailingNewline === actualTrailingNewline;
    const matched = contentsEqual && newlinesEqual;
    const trailingNewlineOnly = contentsEqual && !newlinesEqual;

    return {
        matched,
        expectedLines,
        actualLines,
        firstMismatchLine: matched
            ? undefined
            : (firstDifferentLine(expectedLines, actualLines) ?? expectedLines.length + 1),
        trailingNewlineOnly,
        expectedTrailingNewline,
        actualTrailingNewline,
        numericMismatch: undefined,
    };
}

function isWideCharacter(codePoint: number): boolean {
    return (
        (codePoint >= 0x1100 && codePoint <= 0x115f) ||
        (codePoint >= 0x2e80 && codePoint <= 0x303e) ||
        (codePoint >= 0x3041 && codePoint <= 0x33ff) ||
        (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
        (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
        (codePoint >= 0xa000 && codePoint <= 0xa4cf) ||
        (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
        (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
        (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
        (codePoint >= 0xff00 && codePoint <= 0xff60) ||
        (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
        (codePoint >= 0x1f300 && codePoint <= 0x1f64f) ||
        (codePoint >= 0x1f900 && codePoint <= 0x1f9ff) ||
        (codePoint >= 0x20000 && codePoint <= 0x3fffd)
    );
}

/** Approximate terminal cells used by `text`, treating East Asian characters as double width. */
export function displayWidth(text: string): number {
    let width = 0;
    for (const character of text) {
        const codePoint = character.codePointAt(0) ?? 0;
        if (codePoint < 0x20 || codePoint === 0x7f) {
            continue;
        }
        width += isWideCharacter(codePoint) ? 2 : 1;
    }

    return width;
}

/**
 * Render a comparison cell: marked segments are bold and colored, and the cell
 * is padded to the column width so the table stays aligned.
 */
function formatCell(
    cell: TableCell,
    width: number,
    last: boolean,
    styles: AnsiStyles,
    background: DiffBackgroundMode,
): string {
    const color = cell.color;
    const theme = background === "none" ? undefined : background;
    const tinted = theme !== undefined && color !== undefined;
    const padding = " ".repeat(Math.max(0, width - displayWidth(cell.text)));

    if (cell.segments === undefined) {
        if (!tinted) {
            return last ? cell.text : cell.text + padding;
        }
        return styles.paint(cell.text + padding, { bg: color, theme });
    }

    let rendered = "";
    for (const segment of cell.segments) {
        if (segment.marked === true) {
            rendered += styles.paint(
                segment.text,
                tinted
                    ? { fg: color, bg: color, theme, bold: true }
                    : { fg: color ?? "red", bold: true },
            );
        } else if (segment.dim === true) {
            rendered += tinted
                ? styles.paint(segment.text, { bg: color, theme, dim: true })
                : styles.dim(segment.text);
        } else {
            rendered += tinted ? styles.paint(segment.text, { bg: color, theme }) : segment.text;
        }
    }

    return tinted ? rendered + styles.paint(padding, { bg: color, theme }) : rendered + padding;
}

/** Tint the space around a `│` with the adjacent cell's background. */
function separatorSpace(
    color: "green" | "red" | undefined,
    styles: AnsiStyles,
    background: DiffBackgroundMode,
): string {
    if (color === undefined || background === "none") {
        return " ";
    }

    return styles.paint(" ", { bg: color, theme: background });
}

function formatTableRow(
    number: string | undefined,
    cells: readonly TableCell[],
    widths: readonly number[],
    numberWidth: number,
    styles: AnsiStyles,
    background: DiffBackgroundMode,
): string {
    let line = "";
    if (number !== undefined) {
        line += styles.dim(number.padStart(numberWidth));
    }

    let previousTint: "green" | "red" | undefined;
    for (const [index, cell] of cells.entries()) {
        const tint = background === "none" ? undefined : cell.color;
        if (index > 0 || number !== undefined) {
            // The space before the bar belongs to the previous cell and the one
            // after it to this cell, so a tinted row stays one continuous band
            // while the bar itself stays dim. The gutter keeps its own plain
            // margin, so the background starts after the bar.
            line += separatorSpace(previousTint, styles, background);
            line += styles.dim("│");
            line += separatorSpace(tint, styles, background);
        }
        line += formatCell(
            cell,
            widths[index] ?? 0,
            index === cells.length - 1,
            styles,
            background,
        );
        previousTint = tint;
    }

    return line.trimEnd();
}

/**
 * Render a table whose first row names the columns.
 *
 * The line-number gutter is optional; the last column is never padded, so no
 * line ends with whitespace.
 */
function formatTable(
    headers: readonly string[],
    rows: readonly TableRow[],
    styles: AnsiStyles,
    lineNumbers: boolean,
    background: DiffBackgroundMode,
): string[] {
    const numberWidth = lineNumbers
        ? Math.max(lineNumberHeader.length, String(rows.length).length)
        : 0;
    const widths = headers.map((header, index) =>
        maxValue(
            rows.map((row) => displayWidth(row.cells[index]?.text ?? "")),
            displayWidth(header),
        ),
    );

    const lines = [
        styles.dim(
            formatTableRow(
                lineNumbers ? lineNumberHeader.padEnd(numberWidth) : undefined,
                headers.map((header) => ({ text: header })),
                widths,
                numberWidth,
                styles,
                background,
            ),
        ),
    ];
    for (const row of rows) {
        lines.push(
            formatTableRow(
                lineNumbers ? String(row.number) : undefined,
                row.cells,
                widths,
                numberWidth,
                styles,
                background,
            ),
        );
    }

    return lines;
}

function lineDisplayWidth(line: string): number {
    if (line === "") {
        return displayWidth(emptyLineMarker);
    }

    return displayWidth(visibleLineText(visualizeLineChars(line)));
}

function columnWidthsOf(result: ComparisonResult): { left: number; right: number } {
    return {
        left: maxValue(
            result.expectedLines.map((line) => lineDisplayWidth(line)),
            displayWidth("Expected"),
        ),
        right: maxValue(
            result.actualLines.map((line) => lineDisplayWidth(line)),
            displayWidth("Output"),
        ),
    };
}

/** Indent used by the report; the table has to fit next to it. */
const reportIndentWidth = 4;

function fitsSideBySide(result: ComparisonResult, columns: number, lineNumbers: boolean): boolean {
    const lines = [...result.expectedLines, ...result.actualLines];
    if (lines.some((line) => line.includes("\t"))) {
        return false;
    }

    const widths = columnWidthsOf(result);
    const rowCount = Math.max(result.expectedLines.length, result.actualLines.length);
    const numberWidth = lineNumbers
        ? Math.max(lineNumberHeader.length, String(rowCount).length)
        : 0;
    const textWidth = widths.left + 3 + widths.right;
    const gutterWidth = lineNumbers ? numberWidth + 3 : 0;

    return gutterWidth + textWidth + reportIndentWidth <= columns;
}

/** A range of UTF-16 code units inside one output line. */
interface CharacterSpan {
    start: number;
    end: number;
}

/** Code-unit ranges of each code point, so marks never split a surrogate pair. */
function codePointSpans(text: string): CharacterSpan[] {
    const spans: CharacterSpan[] = [];
    let index = 0;
    for (const character of text) {
        spans.push({ start: index, end: index + character.length });
        index += character.length;
    }

    return spans;
}

/** ASCII whitespace runs are separators, matching how judges split tokens. */
function tokenSpans(text: string): CharacterSpan[] {
    const spans: CharacterSpan[] = [];
    let index = 0;
    while (index < text.length) {
        if (isTokenSeparator(text[index]!)) {
            index += 1;
            continue;
        }

        const start = index;
        while (index < text.length && !isTokenSeparator(text[index]!)) {
            index += 1;
        }
        spans.push({ start, end: index });
    }

    return spans;
}

/** Merge adjacent code-point ranges so one run of changes is one segment. */
function mergeSpans(spans: readonly CharacterSpan[]): CharacterSpan[] {
    const merged: CharacterSpan[] = [];
    for (const span of spans) {
        const last = merged.at(-1);
        if (last !== undefined && last.end === span.start) {
            last.end = span.end;
        } else {
            merged.push({ ...span });
        }
    }

    return merged;
}

function segmentsFromSpans(text: string, marked: readonly CharacterSpan[]): CellSegment[] {
    if (text === "") {
        return [];
    }
    if (marked.length === 0) {
        return [{ text }];
    }

    const segments: CellSegment[] = [];
    let cursor = 0;
    for (const span of marked) {
        if (span.start > cursor) {
            segments.push({ text: text.slice(cursor, span.start) });
        }
        segments.push({ text: text.slice(span.start, span.end), marked: true });
        cursor = span.end;
    }
    if (cursor < text.length) {
        segments.push({ text: text.slice(cursor) });
    }

    return segments;
}

function wholeLine(text: string): CellSegment[] {
    return text === "" ? [] : [{ text, marked: true }];
}

function isSameSpanText(
    left: string,
    leftSpan: CharacterSpan,
    right: string,
    rightSpan: CharacterSpan,
): boolean {
    return left.slice(leftSpan.start, leftSpan.end) === right.slice(rightSpan.start, rightSpan.end);
}

interface LineComparison {
    expected: readonly CellSegment[];
    actual: readonly CellSegment[];
}

/** Compare one character at a time, never splitting a surrogate pair. */
function diffCharacters(expected: string, actual: string): LineComparison | undefined {
    const expectedSpans = codePointSpans(expected);
    const actualSpans = codePointSpans(actual);
    if (expectedSpans.length !== actualSpans.length) {
        return undefined;
    }

    const expectedMarked: CharacterSpan[] = [];
    const actualMarked: CharacterSpan[] = [];
    for (let index = 0; index < expectedSpans.length; index += 1) {
        const left = expectedSpans[index]!;
        const right = actualSpans[index]!;
        if (!isSameSpanText(expected, left, actual, right)) {
            expectedMarked.push(left);
            actualMarked.push(right);
        }
    }

    return {
        expected: segmentsFromSpans(expected, mergeSpans(expectedMarked)),
        actual: segmentsFromSpans(actual, mergeSpans(actualMarked)),
    };
}

/**
 * Mark the smallest useful unit of two differing lines.
 *
 * Token counts are compared first; only a single non-numeric token falls back
 * to a character-by-character comparison.
 */
function diffLine(expected: string, actual: string): LineComparison {
    const expectedTokens = tokenSpans(expected);
    const actualTokens = tokenSpans(actual);
    if (expectedTokens.length !== actualTokens.length) {
        return { expected: wholeLine(expected), actual: wholeLine(actual) };
    }

    const tokensMatch = expectedTokens.every((span, index) =>
        isSameSpanText(expected, span, actual, actualTokens[index]!),
    );
    if (tokensMatch) {
        // Only the whitespace differs, so there is no token to point at.
        return { expected: wholeLine(expected), actual: wholeLine(actual) };
    }

    if (expectedTokens.length === 1) {
        const token = expectedTokens[0]!;
        if (!numericTokenPattern.test(expected.slice(token.start, token.end))) {
            const characters = diffCharacters(expected, actual);
            if (characters !== undefined) {
                return characters;
            }

            return { expected: wholeLine(expected), actual: wholeLine(actual) };
        }
    }

    const expectedMarked: CharacterSpan[] = [];
    const actualMarked: CharacterSpan[] = [];
    for (let index = 0; index < expectedTokens.length; index += 1) {
        const left = expectedTokens[index]!;
        const right = actualTokens[index]!;
        if (!isSameSpanText(expected, left, actual, right)) {
            expectedMarked.push(left);
            actualMarked.push(right);
        }
    }

    return {
        expected: segmentsFromSpans(expected, expectedMarked),
        actual: segmentsFromSpans(actual, actualMarked),
    };
}

interface ComparisonCells {
    expected: TableCell;
    actual: TableCell;
}

function comparisonCells(
    expected: string | undefined,
    actual: string | undefined,
): ComparisonCells {
    if (expected === undefined) {
        return {
            expected: { text: "", color: "green" },
            actual: lineCell(actual!, "red", true),
        };
    }
    if (actual === undefined) {
        return {
            expected: lineCell(expected, "green", true),
            actual: { text: "", color: "red" },
        };
    }
    if (expected === actual) {
        return { expected: lineCell(expected), actual: lineCell(actual) };
    }
    if (expected === "" || actual === "") {
        return {
            expected: lineCell(expected, "green", true),
            actual: lineCell(actual, "red", true),
        };
    }

    const diff = diffLine(expected, actual);
    return {
        expected: styledLineCell(expected, "green", diff.expected),
        actual: styledLineCell(actual, "red", diff.actual),
    };
}

/** Explain extra or missing lines when that is where the outputs first diverge. */
function lineCountNote(result: ComparisonResult): string | undefined {
    const firstMismatchLine = result.firstMismatchLine;
    if (firstMismatchLine === undefined) {
        return undefined;
    }

    const expectedCount = result.expectedLines.length;
    const actualCount = result.actualLines.length;
    const actualHasExtra = actualCount > expectedCount;
    const extraCount = actualHasExtra ? actualCount - expectedCount : expectedCount - actualCount;
    if (extraCount <= 0) {
        return undefined;
    }

    const shorterCount = Math.min(expectedCount, actualCount);
    if (firstMismatchLine <= shorterCount) {
        return undefined;
    }

    const extraLines = (actualHasExtra ? result.actualLines : result.expectedLines).slice(
        shorterCount,
    );
    const allEmpty = extraLines.every((line) => line === "");
    const plural = allEmpty ? "empty lines" : "lines";
    const firstLine = shorterCount + 1;
    const lastLine = shorterCount + extraCount;
    const location = extraCount === 1 ? `line ${firstLine}` : `lines ${firstLine}-${lastLine}`;
    const phrase = actualHasExtra
        ? extraCount === 1
            ? `the actual output has an extra ${allEmpty ? "empty line" : "line"}`
            : `the actual output has ${extraCount} extra ${plural}`
        : extraCount === 1
          ? `the actual output is missing ${allEmpty ? "an empty line" : "a line"}`
          : `the actual output is missing ${extraCount} ${plural}`;

    return `(${location}: ${phrase})`;
}

/**
 * Render both outputs as a table: side by side when it fits, otherwise as two
 * stacked tables that keep the headers. Differing details stay highlighted.
 */
export function formatComparison(
    result: ComparisonResult,
    options: ComparisonFormatOptions,
): string[] {
    const { styles, lineNumbers } = options;
    const background = options.background ?? "none";
    const lines: string[] = [];
    const rowCount = Math.max(result.expectedLines.length, result.actualLines.length);
    const pairs: ComparisonCells[] = [];
    for (let index = 0; index < rowCount; index += 1) {
        pairs.push(comparisonCells(result.expectedLines[index], result.actualLines[index]));
    }

    if (options.sideBySide && fitsSideBySide(result, options.columns, lineNumbers)) {
        const rows: TableRow[] = pairs.map((pair, index) => ({
            number: index + 1,
            cells: [pair.expected, pair.actual],
        }));
        lines.push(...formatTable(["Expected", "Output"], rows, styles, lineNumbers, background));
    } else {
        const expectedRows: TableRow[] = pairs
            .slice(0, result.expectedLines.length)
            .map((pair, index) => ({
                number: index + 1,
                cells: [pair.expected],
            }));
        const actualRows: TableRow[] = pairs
            .slice(0, result.actualLines.length)
            .map((pair, index) => ({
                number: index + 1,
                cells: [pair.actual],
            }));
        lines.push(...formatTable(["Expected"], expectedRows, styles, lineNumbers, background));
        lines.push("");
        lines.push(...formatTable(["Output"], actualRows, styles, lineNumbers, background));
    }

    if (result.trailingNewlineOnly) {
        lines.push(
            styles.dim(
                result.expectedTrailingNewline
                    ? "(the actual output has no trailing newline)"
                    : "(the expected output has no trailing newline)",
            ),
        );
    }

    const note = lineCountNote(result);
    if (note !== undefined) {
        lines.push(styles.dim(note));
    }

    return lines;
}

/** Render one block, such as the input or the program's output, as a table. */
export function formatLinesTable(lines: readonly string[], options: LinesTableOptions): string[] {
    const formatted = formatTable(
        [options.header],
        toRows(lines),
        options.styles,
        options.lineNumbers,
        "none",
    );
    const omitted = options.omitted ?? 0;
    if (omitted > 0) {
        formatted.push(options.styles.dim(`… ${omitted} more line(s)`));
    }

    return formatted;
}
