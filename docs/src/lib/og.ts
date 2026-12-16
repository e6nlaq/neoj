import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { loadDefaultJapaneseParser } from "budoux";
import satori from "satori";
import sharp from "sharp";

import logoInkSvg from "../assets/logo-ink.svg?raw";

const require = createRequire(import.meta.url);

type NotoChunk = {
    file: string;
    ranges: [number, number][];
};

type NotoWeight = 400 | 600;

type LoadedFont = {
    name: string;
    weight: NotoWeight;
    data: Buffer;
};

export type OgCardOptions = {
    title: string;
    description?: string;
    locale: "en" | "ja";
};

const WIDTH = 1200;
const HEIGHT = 630;

const notoChunks = new Map<NotoWeight, NotoChunk[]>();
const fontCache = new Map<string, Buffer>();
let logoPng: Promise<Buffer> | undefined;

function loadLogoPng(): Promise<Buffer> {
    logoPng ??= sharp(Buffer.from(logoInkSvg)).png({ compressionLevel: 9 }).toBuffer();
    return logoPng;
}

function readFont(filePath: string): Buffer {
    const cached = fontCache.get(filePath);
    if (cached) return cached;
    const data = fs.readFileSync(filePath);
    fontCache.set(filePath, data);
    return data;
}

function packageDir(name: string): string {
    return path.dirname(require.resolve(`${name}/package.json`));
}

function parseUnicodeRange(value: string): [number, number][] {
    return value
        .split(",")
        .map((part) => part.trim().replace(/^U\+/i, ""))
        .filter(Boolean)
        .map((part) => {
            const [start, end] = part.split("-");
            const from = Number.parseInt(start, 16);
            const to = end ? Number.parseInt(end, 16) : from;
            return [from, to] as [number, number];
        });
}

function loadNotoChunks(weight: NotoWeight): NotoChunk[] {
    const cached = notoChunks.get(weight);
    if (cached) return cached;
    const dir = packageDir("@fontsource/noto-sans-jp");
    const css = fs.readFileSync(path.join(dir, `${weight}.css`), "utf8");
    const chunks: NotoChunk[] = [];
    for (const match of css.matchAll(
        /url\(\.\/files\/([^)]+)\)[\s\S]*?unicode-range:\s*([^;]+);/g,
    )) {
        chunks.push({
            file: path.join(dir, "files", match[1]),
            ranges: parseUnicodeRange(match[2]),
        });
    }
    notoChunks.set(weight, chunks);
    return chunks;
}

function neededNotoChunkIndexes(text: string): number[] {
    const chunks = loadNotoChunks(600);
    const needed = new Set<number>();
    for (const character of text) {
        const codePoint = character.codePointAt(0);
        if (codePoint === undefined || codePoint < 0x2e80) continue;
        for (const [index, chunk] of chunks.entries()) {
            if (chunk.ranges.some(([from, to]) => codePoint >= from && codePoint <= to)) {
                needed.add(index);
            }
        }
    }
    return [...needed].sort((a, b) => a - b);
}

function collectNotoFonts(text: string): { family: string[]; fonts: LoadedFont[] } {
    const indexes = neededNotoChunkIndexes(text);
    const family = indexes.map((_, position) => `Noto JP ${position}`);
    const fonts: LoadedFont[] = [];
    for (const weight of [400, 600] as const) {
        const chunks = loadNotoChunks(weight);
        indexes.forEach((chunkIndex, position) => {
            const chunk = chunks[chunkIndex];
            if (!chunk) return;
            fonts.push({
                name: `Noto JP ${position}`,
                weight,
                data: readFont(chunk.file),
            });
        });
    }
    return { family, fonts };
}

const japaneseParser = loadDefaultJapaneseParser();

function visualLength(text: string): number {
    let length = 0;
    for (const character of text) {
        const codePoint = character.codePointAt(0) ?? 0;
        length += codePoint >= 0x2e80 ? 2 : 1;
    }
    return length;
}

function titleSize(title: string): number {
    const length = visualLength(title);
    if (length <= 16) return 84;
    if (length <= 28) return 72;
    if (length <= 44) return 60;
    if (length <= 64) return 50;
    return 42;
}

function node(type: string, style: Record<string, string | number>, children?: unknown): unknown {
    return { type, props: { style, children } };
}

export async function renderOgCard({ title, description, locale }: OgCardOptions): Promise<Buffer> {
    const geistDir = packageDir("@fontsource/geist");
    const monoDir = packageDir("@fontsource/geist-mono");
    const geistRegular = readFont(path.join(geistDir, "files", "geist-latin-400-normal.woff2"));
    const geistSemibold = readFont(path.join(geistDir, "files", "geist-latin-600-normal.woff2"));
    const geistMono = readFont(path.join(monoDir, "files", "geist-mono-latin-400-normal.woff2"));
    const logo = await loadLogoPng();
    const logoDataUri = `data:image/png;base64,${logo.toString("base64")}`;
    const subtitle = description?.trim();
    const japaneseSubtitle = Boolean(subtitle && locale === "ja");
    const subtitleChildren =
        subtitle && japaneseSubtitle
            ? japaneseParser.parse(subtitle).flatMap((phrase) => {
                  const leading = phrase.match(/^\s+/)?.[0] ?? "";
                  const trailing = phrase.match(/\s+$/)?.[0] ?? "";
                  const core = phrase.slice(leading.length, phrase.length - trailing.length);
                  const children: unknown[] = [];
                  if (leading) children.push(" ");
                  children.push(
                      node("span", { display: "inline-block", whiteSpace: "nowrap" }, core),
                  );
                  if (trailing) children.push(" ");
                  return children;
              })
            : subtitle;
    const noto = collectNotoFonts(`${title}\n${subtitle ?? ""}`);
    const textFamily = ["Geist", ...noto.family].join(", ");
    const monoFamily = "Geist Mono";

    const fonts = [
        {
            name: "Geist",
            data: geistRegular,
            weight: 400 as const,
            style: "normal" as const,
        },
        {
            name: "Geist",
            data: geistSemibold,
            weight: 600 as const,
            style: "normal" as const,
        },
        {
            name: "Geist Mono",
            data: geistMono,
            weight: 400 as const,
            style: "normal" as const,
        },
        ...noto.fonts.map(({ name, weight, data }) => ({
            name,
            data,
            weight,
            style: "normal" as const,
        })),
    ];

    const card = node(
        "div",
        {
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            width: "100%",
            height: "100%",
            boxSizing: "border-box",
            padding: "60px 80px 52px",
            borderTop: "12px solid #000000",
            backgroundColor: "#ffffff",
            color: "#000000",
            fontFamily: textFamily,
        },
        [
            node(
                "div",
                {
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                },
                [
                    node("div", { display: "flex", alignItems: "center", gap: 16 }, [
                        {
                            type: "img",
                            props: {
                                src: logoDataUri,
                                width: 158,
                                height: 39,
                            },
                        },
                        node(
                            "span",
                            {
                                fontFamily: monoFamily,
                                fontWeight: 400,
                                fontSize: 22,
                                color: "#767676",
                            },
                            "/ docs",
                        ),
                    ]),
                    node(
                        "div",
                        {
                            display: "flex",
                            alignItems: "center",
                            border: "1px solid #000000",
                            padding: "7px 16px",
                            fontFamily: monoFamily,
                            fontWeight: 400,
                            fontSize: 18,
                            letterSpacing: "0.08em",
                        },
                        locale === "ja" ? "JA" : "EN",
                    ),
                ],
            ),
            node(
                "div",
                {
                    display: "flex",
                    flexDirection: "column",
                    gap: 24,
                    paddingBottom: 8,
                },
                [
                    node(
                        "div",
                        {
                            fontSize: titleSize(title),
                            fontWeight: 600,
                            lineHeight: 1.16,
                            letterSpacing: "-0.03em",
                            overflowWrap: "break-word",
                            lineClamp: 3,
                            overflow: "hidden",
                        },
                        title,
                    ),
                    subtitle
                        ? node(
                              "div",
                              {
                                  display: japaneseSubtitle ? "block" : "flex",
                                  fontSize: 24,
                                  fontWeight: 400,
                                  lineHeight: 1.5,
                                  color: "#565656",
                                  overflowWrap: "break-word",
                                  ...(japaneseSubtitle ? {} : { lineClamp: 2, overflow: "hidden" }),
                              },
                              subtitleChildren,
                          )
                        : null,
                ],
            ),
            node(
                "div",
                {
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    borderTop: "1px solid #d8d8d8",
                    paddingTop: 22,
                    fontFamily: monoFamily,
                    fontWeight: 400,
                    fontSize: 19,
                    color: "#565656",
                },
                [
                    node("span", {}, "e6nlaq.github.io/neoj"),
                    node("span", {}, "Competitive programming CLI"),
                ],
            ),
        ],
    );

    const svg = await satori(card as Parameters<typeof satori>[0], {
        width: WIDTH,
        height: HEIGHT,
        fonts,
    });
    return sharp(Buffer.from(svg)).png({ compressionLevel: 9 }).toBuffer();
}
