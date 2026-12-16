import type { APIRoute } from "astro";
import { getCollection } from "astro:content";

export const prerender = true;

type PageInfo = {
    id: string;
    locale: "en" | "ja";
    path: string;
    key: string;
};

function toPageInfo(id: string): PageInfo {
    let locale: "en" | "ja" = "en";
    let rest = id;
    if (rest === "ja" || rest.startsWith("ja/")) {
        locale = "ja";
        rest = rest === "ja" ? "index" : rest.slice(3);
    }
    if (rest === "index") {
        rest = "";
    } else if (rest.endsWith("/index")) {
        rest = rest.slice(0, -"/index".length);
    }
    const path = locale === "ja" ? (rest ? `ja/${rest}/` : "ja/") : rest ? `${rest}/` : "";
    return { id, locale, path, key: rest };
}

function escapeXml(value: string): string {
    return value
        .replaceAll("&", "&amp;")
        .replaceAll("<", "&lt;")
        .replaceAll(">", "&gt;")
        .replaceAll('"', "&quot;")
        .replaceAll("'", "&apos;");
}

export const GET: APIRoute = async ({ site }) => {
    const origin = site ?? new URL("https://e6nlaq.github.io");
    const base = import.meta.env.BASE_URL.endsWith("/")
        ? import.meta.env.BASE_URL
        : `${import.meta.env.BASE_URL}/`;
    const baseUrl = new URL(base, origin);
    const entries = await getCollection("docs", ({ data }) => data.draft !== true);

    const pages = entries
        .map((entry) => toPageInfo(entry.id))
        .sort((a, b) => a.path.localeCompare(b.path, "en"));
    const groups = new Map<string, PageInfo[]>();
    for (const page of pages) {
        const group = groups.get(page.key) ?? [];
        group.push(page);
        groups.set(page.key, group);
    }

    const urls = pages.map((page) => {
        const loc = escapeXml(new URL(page.path, baseUrl).href);
        const alternates = (groups.get(page.key) ?? [])
            .slice()
            .sort((a, b) => a.locale.localeCompare(b.locale))
            .map(
                (alternate) =>
                    `<xhtml:link rel="alternate" hreflang="${alternate.locale}" href="${escapeXml(
                        new URL(alternate.path, baseUrl).href,
                    )}"/>`,
            )
            .join("");
        return `<url><loc>${loc}</loc>${alternates}</url>`;
    });

    const body = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">',
        ...urls,
        "</urlset>",
    ].join("\n");

    return new Response(body, {
        headers: { "Content-Type": "application/xml; charset=utf-8" },
    });
};
