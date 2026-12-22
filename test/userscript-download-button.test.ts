import { describe, expect, it } from "bun:test";
import { runInNewContext } from "node:vm";

import { userscriptSource } from "@/lib/submit-bridge/userscript";

const settingKey = "neoj.downloadButtonVisible";

class FakeElement {
    children: FakeElement[] = [];
    parent: FakeElement | undefined;
    id = "";
    type = "";
    title = "";
    textContent = "";
    innerHTML = "";
    disabled = false;
    style: { cssText: string } = { cssText: "" };
    readonly tagName: string;
    private readonly listeners = new Map<string, Array<(event: unknown) => void>>();

    constructor(tagName: string) {
        this.tagName = tagName.toUpperCase();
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

function createHarness(options: { storage?: Map<string, unknown>; stored?: unknown } = {}) {
    const storage = options.storage ?? new Map<string, unknown>();
    if (options.stored !== undefined) {
        storage.set(settingKey, options.stored);
    }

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
        pathname: "/contests/abc300/tasks/abc300_a",
        href: "https://atcoder.jp/contests/abc300/tasks/abc300_a",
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

    let menuCommand: MenuCommand | undefined;
    const GM = {
        getValue: async (key: string, defaultValue: unknown) =>
            storage.has(key) ? storage.get(key) : defaultValue,
        setValue: async (key: string, value: unknown) => {
            storage.set(key, value);
        },
        registerMenuCommand: (label: string, callback: () => void) => {
            menuCommand = { label, callback };
        },
    };

    const fetchCalls: Array<{ url: string; body: unknown }> = [];
    const fetch = async (url: string, init?: { body?: string }) => {
        fetchCalls.push({
            url,
            body: init?.body === undefined ? undefined : JSON.parse(init.body),
        });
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
        document,
        fetchCalls,
        menuCommand: () => menuCommand,
        pageWindow,
        storage,
    };
}

async function flushPromises(): Promise<void> {
    for (let index = 0; index < 6; index++) {
        await Promise.resolve();
    }
}

describe("userscript download button setting", () => {
    it("shows the button by default", async () => {
        const harness = createHarness();
        await flushPromises();

        expect(harness.document.getElementById("neoj-download-button")).not.toBeNull();
        expect(harness.menuCommand()?.label).toBe("neoj: Show/hide download button");
    });

    it("hides the button when disabled", async () => {
        const harness = createHarness({ stored: false });
        await flushPromises();

        expect(harness.document.getElementById("neoj-download-button")).toBeNull();
    });

    it("toggles immediately and is picked up by other tabs on load or navigation", async () => {
        const storage = new Map<string, unknown>();
        const current = createHarness({ storage });
        const other = createHarness({ storage });
        await flushPromises();

        expect(current.document.getElementById("neoj-download-button")).not.toBeNull();
        expect(other.document.getElementById("neoj-download-button")).not.toBeNull();

        current.menuCommand()?.callback();
        expect(current.document.getElementById("neoj-download-button")).toBeNull();
        await flushPromises();
        expect(storage.get(settingKey)).toBe(false);

        other.pageWindow.dispatch("popstate", {});
        await flushPromises();
        expect(other.document.getElementById("neoj-download-button")).toBeNull();

        current.menuCommand()?.callback();
        await flushPromises();
        expect(current.document.getElementById("neoj-download-button")).not.toBeNull();
        expect(storage.get(settingKey)).toBe(true);

        const reloaded = createHarness({ storage });
        await flushPromises();
        expect(reloaded.document.getElementById("neoj-download-button")).not.toBeNull();
    });
});
