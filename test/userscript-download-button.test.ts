import { describe, expect, it } from "bun:test";
import { runInNewContext } from "node:vm";

import { userscriptSource } from "@/lib/submit-bridge/userscript";

const settingKey = "neoj.downloadButtonVisible";

class FakeElement {
    children: FakeElement[] = [];
    parent: FakeElement | undefined;
    shadowRoot: FakeElement | undefined;
    id = "";
    className = "";
    type = "";
    title = "";
    textContent = "";
    innerHTML = "";
    disabled = false;
    hidden = false;
    style: { cssText: string } = { cssText: "" };
    readonly tagName: string;
    private readonly attributes = new Map<string, string>();
    private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

    constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
    }

    attachShadow(): FakeElement {
        const shadow = new FakeElement("shadow-root");
        this.shadowRoot = shadow;
        return shadow;
    }

    setAttribute(name: string, value: string): void {
        this.attributes.set(name, value);
    }

    getAttribute(name: string): string | null {
        return this.attributes.get(name) ?? null;
    }

    append(...nodes: FakeElement[]): void {
        for (const node of nodes) {
            node.parent = this;
            this.children.push(node);
        }
    }

    remove(): void {
        if (this.parent === undefined) {
            return;
        }
        const index = this.parent.children.indexOf(this);
        if (index >= 0) {
            this.parent.children.splice(index, 1);
        }
        this.parent = undefined;
    }

    addEventListener(type: string, listener: (event: unknown) => void): void {
        const listeners = this.listeners.get(type) ?? [];
        listeners.push(listener);
        this.listeners.set(type, listeners);
    }

    dispatch(type: string, event: unknown): void {
        for (const listener of this.listeners.get(type) ?? []) {
            listener(event);
        }
    }

    querySelectorAll(): FakeElement[] {
        return [];
    }
}

interface MenuCommand {
    label: string;
    callback: () => void;
}

interface HarnessOptions {
    storage?: Map<string, unknown>;
    stored?: unknown;
    pathname?: string;
    failFetch?: boolean;
}

function collectText(node: FakeElement): string[] {
    return [
        ...(node.tagName === "STYLE" || node.textContent === "" ? [] : [node.textContent]),
        ...node.children.flatMap((child) => collectText(child)),
        ...(node.shadowRoot === undefined ? [] : collectText(node.shadowRoot)),
    ];
}

function findElement(
    node: FakeElement,
    predicate: (element: FakeElement) => boolean,
): FakeElement | undefined {
    if (predicate(node)) {
        return node;
    }
    for (const child of node.children) {
        const found = findElement(child, predicate);
        if (found !== undefined) {
            return found;
        }
    }
    if (node.shadowRoot !== undefined) {
        return findElement(node.shadowRoot, predicate);
    }
    return undefined;
}

function queryById(harness: { body: FakeElement }, id: string): FakeElement | undefined {
    return findElement(harness.body, (element) => element.id === id);
}

function findToast(harness: { body: FakeElement }): FakeElement | undefined {
    return findElement(harness.body, (element) => element.className === "neoj-toast");
}

function createHarness(options: HarnessOptions = {}) {
    const storage = options.storage ?? new Map<string, unknown>();
    if (options.stored !== undefined) {
        storage.set(settingKey, options.stored);
    }
    const pathname = options.pathname ?? "/contests/abc300/tasks/abc300_a";

    const body = new FakeElement("body");
    const documentListeners = new Map<string, Array<(event: unknown) => void>>();
    const findById = (node: FakeElement, id: string): FakeElement | undefined => {
        if (node.id === id) {
            return node;
        }
        for (const child of node.children) {
            const found = findById(child, id);
            if (found !== undefined) {
                return found;
            }
        }
        return undefined;
    };
    const document = {
        readyState: "complete",
        body,
        documentElement: { outerHTML: "<html><body>problem</body></html>" },
        createElement: (tagName: string) => new FakeElement(tagName),
        getElementById: (id: string) => findById(body, id) ?? null,
        addEventListener: (type: string, listener: (event: unknown) => void) => {
            const listeners = documentListeners.get(type) ?? [];
            listeners.push(listener);
            documentListeners.set(type, listeners);
        },
        dispatch: (type: string, event: unknown) => {
            for (const listener of documentListeners.get(type) ?? []) {
                listener(event);
            }
        },
    };

    const location = {
        hostname: "atcoder.jp",
        pathname,
        href: `https://atcoder.jp${pathname}`,
        origin: "https://atcoder.jp",
        search: "",
        hash: "",
        assign: () => {},
    };
    const pageWindowListeners = new Map<string, Array<(event: unknown) => void>>();
    const pageWindow = {
        history: {
            pushState: () => {},
            replaceState: () => {},
        },
        addEventListener: (type: string, listener: (event: unknown) => void) => {
            const listeners = pageWindowListeners.get(type) ?? [];
            listeners.push(listener);
            pageWindowListeners.set(type, listeners);
        },
        dispatch: (type: string, event: unknown) => {
            for (const listener of pageWindowListeners.get(type) ?? []) {
                listener(event);
            }
        },
    };

    const menuCommands: MenuCommand[] = [];
    const GM = {
        getValue: async (key: string, defaultValue: unknown) =>
            storage.has(key) ? storage.get(key) : defaultValue,
        setValue: async (key: string, value: unknown) => {
            storage.set(key, value);
        },
        registerMenuCommand: (label: string, callback: () => void) => {
            menuCommands.push({ label, callback });
        },
    };

    const fetchCalls: Array<{ url: string; body: unknown }> = [];
    const fetch = async (url: string, init?: { body?: string }) => {
        fetchCalls.push({
            url,
            body: init?.body === undefined ? undefined : JSON.parse(init.body),
        });
        if (options.failFetch === true) {
            throw new TypeError("Failed to fetch");
        }
        return {
            status: 200,
            ok: true,
            json: async () => ({ ok: true, title: "A - Example", sampleCount: 1 }),
        };
    };

    runInNewContext(userscriptSource, {
        GM,
        Element: FakeElement,
        HTMLButtonElement: FakeElement,
        document,
        fetch,
        location,
        navigator: { platform: "Win32" },
        pageWindow,
        sessionStorage: {
            getItem: () => null,
            setItem: () => {},
            removeItem: () => {},
        },
        setTimeout: () => 0,
        clearTimeout: () => {},
        unsafeWindow: pageWindow,
        window: {},
    });

    return {
        body,
        document,
        fetchCalls,
        menuCommand: (label: string) => menuCommands.find((command) => command.label === label),
        menuCommands,
        pageWindow,
        storage,
    };
}

async function flushPromises(): Promise<void> {
    for (let index = 0; index < 6; index++) {
        await Promise.resolve();
    }
}

describe("userscript download UI", () => {
    it("shows the button in a shadow root and registers menu commands", async () => {
        const harness = createHarness();
        await flushPromises();

        const host = harness.document.getElementById("neoj-userscript-root");
        expect(host?.shadowRoot).toBeDefined();
        expect(queryById(harness, "neoj-download-button")).toBeDefined();
        const style = findElement(
            host?.shadowRoot ?? harness.body,
            (element) => element.tagName === "STYLE",
        );
        expect(style?.textContent).toContain("--background");
        expect(style?.textContent).toContain(".neoj-toast");
        expect(harness.menuCommands.map((command) => command.label)).toEqual([
            "neoj: Download this problem",
            "neoj: Show/hide download button",
        ]);
    });

    it("hides the button when disabled", async () => {
        const harness = createHarness({ stored: false });
        await flushPromises();

        expect(queryById(harness, "neoj-download-button")).toBeUndefined();
    });

    it("downloads from the menu even when the button is hidden", async () => {
        const harness = createHarness({ stored: false });
        await flushPromises();

        harness.menuCommand("neoj: Download this problem")?.callback();
        await flushPromises();

        expect(harness.fetchCalls).toHaveLength(1);
        expect(harness.fetchCalls[0]?.url).toBe("http://127.0.0.1:38421/v1/download");
        expect(harness.fetchCalls[0]?.body).toEqual({
            url: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
            html: "<html><body>problem</body></html>",
        });
        const toast = findToast(harness);
        expect(toast?.getAttribute("data-variant")).toBe("default");
        expect(toast?.getAttribute("data-kind")).toBe("success");
        expect(collectText(harness.body)).toContain("Downloaded 1 sample(s): A - Example");
    });

    it("renders errors as destructive toasts", async () => {
        const harness = createHarness({ failFetch: true });
        await flushPromises();

        harness.menuCommand("neoj: Download this problem")?.callback();
        await flushPromises();

        const toast = findToast(harness);
        expect(toast?.getAttribute("data-variant")).toBe("destructive");
        expect(toast?.getAttribute("data-kind")).toBe("error");
        expect(toast?.getAttribute("role")).toBe("alert");
        expect(
            collectText(harness.body).some((text) => text.includes("Could not connect to")),
        ).toBe(true);
    });

    it("reports when the download menu is used outside a problem page", async () => {
        const harness = createHarness({ pathname: "/" });
        await flushPromises();

        harness.menuCommand("neoj: Download this problem")?.callback();
        await flushPromises();

        expect(harness.fetchCalls).toHaveLength(0);
        expect(collectText(harness.body)).toContain("Open a supported problem page first.");
    });

    it("toggles immediately and is picked up by other tabs on load or navigation", async () => {
        const storage = new Map<string, unknown>();
        const current = createHarness({ storage });
        const other = createHarness({ storage });
        await flushPromises();

        expect(queryById(current, "neoj-download-button")).toBeDefined();
        expect(queryById(other, "neoj-download-button")).toBeDefined();

        current.menuCommand("neoj: Show/hide download button")?.callback();
        expect(queryById(current, "neoj-download-button")).toBeUndefined();
        await flushPromises();
        expect(storage.get(settingKey)).toBe(false);

        other.pageWindow.dispatch("popstate", {});
        await flushPromises();
        expect(queryById(other, "neoj-download-button")).toBeUndefined();

        current.menuCommand("neoj: Show/hide download button")?.callback();
        await flushPromises();
        expect(queryById(current, "neoj-download-button")).toBeDefined();
        expect(storage.get(settingKey)).toBe(true);

        const reloaded = createHarness({ storage });
        await flushPromises();
        expect(queryById(reloaded, "neoj-download-button")).toBeDefined();
    });
});
