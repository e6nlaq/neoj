import type { APIRoute, GetStaticPaths } from "astro";
import { getCollection } from "astro:content";

import { type OgCardOptions, renderOgCard } from "../../lib/og";

export const prerender = true;

export const getStaticPaths = (async () => {
    const entries = await getCollection("docs");
    const pages = entries.map((entry) => {
        const isJa = entry.id === "ja" || entry.id.startsWith("ja/");
        return {
            params: { slug: entry.id },
            props: {
                title: entry.data.hero?.title ?? entry.data.title,
                description: entry.data.description,
                locale: isJa ? "ja" : "en",
            } satisfies OgCardOptions,
        };
    });
    return [
        ...pages,
        {
            params: { slug: "404" },
            props: {
                title: "404",
                description: "Page not found. Check the URL or try using the search bar.",
                locale: "en",
            } satisfies OgCardOptions,
        },
    ];
}) satisfies GetStaticPaths;

export const GET: APIRoute = async ({ props }) => {
    const png = await renderOgCard(props as OgCardOptions);
    return new Response(new Uint8Array(png), {
        headers: {
            "Content-Type": "image/png",
            "Cache-Control": "public, max-age=31536000, immutable",
        },
    });
};
