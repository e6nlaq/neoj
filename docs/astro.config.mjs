import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";

import { sidebar } from "./src/data/navigation.ts";
import { neojThemes } from "./src/themes/index.ts";

export default defineConfig({
    site: "https://e6nlaq.github.io",
    base: "/neoj",
    // Keep the native binding resolvable from the real package location during prerendering.
    vite: { ssr: { external: ["satteri"] } },
    integrations: [
        starlight({
            title: "neoj",
            description:
                "A competitive-programming CLI that downloads sample tests, runs solutions against every case, and submits them from the terminal.",
            logo: {
                light: "./src/assets/logo-ink.svg",
                dark: "./src/assets/logo.svg",
                alt: "neoj",
                replacesTitle: true,
            },
            favicon: "/favicon.svg",
            customCss: ["./src/styles/site.css"],
            social: [
                {
                    icon: "github",
                    label: "GitHub",
                    href: "https://github.com/e6nlaq/neoj",
                },
            ],
            editLink: {
                baseUrl: "https://github.com/e6nlaq/neoj/edit/main/docs/",
            },
            lastUpdated: true,
            locales: {
                root: { label: "English", lang: "en" },
                ja: { label: "日本語", lang: "ja" },
            },
            sidebar,
            expressiveCode: {
                themes: neojThemes,
                styleOverrides: {
                    borderRadius: "0",
                    borderWidth: "1px",
                    borderColor: "var(--line)",
                    codeBackground: "var(--paper)",
                    codeForeground: "var(--text)",
                    codeFontFamily: "var(--font-mono)",
                    codeFontSize: "0.8125rem",
                    codeLineHeight: "1.7",
                    codePaddingBlock: "1.1rem",
                    codePaddingInline: "1.2rem",
                    gutterForeground: "var(--faint)",
                    gutterBorderColor: "var(--line)",
                    uiFontFamily: "var(--font-sans)",
                    uiFontSize: "0.75rem",
                    frames: {
                        frameBoxShadowCssValue: "none",
                        editorTabBarBackground: "var(--wash)",
                        editorTabBarBorderColor: "var(--line)",
                        terminalBackground: "var(--paper)",
                        terminalTitlebarBackground: "var(--wash)",
                        terminalTitlebarForeground: "var(--muted)",
                        terminalTitlebarBorderBottomColor: "var(--line)",
                        inlineButtonBackground: "var(--paper)",
                        inlineButtonForeground: "var(--ink)",
                        inlineButtonBorder: "var(--line)",
                        tooltipBackground: "var(--ink)",
                        tooltipForeground: "var(--paper)",
                    },
                },
            },
            components: {
                Head: "./src/components/Head.astro",
                Hero: "./src/components/Hero.astro",
                ThemeSelect: "./src/components/ThemeSelect.astro",
            },
        }),
    ],
});
