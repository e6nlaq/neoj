// ==UserScript==
// @name         neoj submit bridge
// @namespace    https://github.com/e6nlaq/neoj
// @version      1
// @description  Hands a submission prepared by the neoj CLI to the real AtCoder submission form.
// @description:ja neoj CLI が用意した提出を、ブラウザ上の通常の提出フォームへ引き渡します。
// @match        https://atcoder.jp/contests/*/submit*
// @match        https://atcoder.jp/contests/*/submissions*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(function () {
    "use strict";

    const VERSION = 1;
    const PROTOCOL = 1;
    const HANDSHAKE = /^#neoj=(\d{1,5})\.([0-9a-f]{32})$/;
    const PENDING_KEY = "neoj.bridge.pending";
    const SUBMISSIONS_PATH = /^\/contests\/([^/]+)\/submissions(?:\/|$)/;
    const SUBMIT_PATH = /^\/contests\/([^/]+)\/submit\/?$/;
    const TURNSTILE_SELECTOR = 'input[name="cf-turnstile-response"]';
    const TURNSTILE_FIRST_WAIT_MS = 60_000;
    const TURNSTILE_SECOND_WAIT_MS = 50_000;

    const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

    function endpoint(port, path) {
        return `http://127.0.0.1:${port}/v1/atcoder${path}`;
    }

    function headers(token) {
        return {
            Authorization: `Bearer ${token}`,
            "X-Neoj-Userscript": String(VERSION),
        };
    }

    function createPanel() {
        const panel = document.createElement("div");
        panel.style.cssText = [
            "position:fixed",
            "right:16px",
            "bottom:16px",
            "z-index:2147483647",
            "max-width:340px",
            "padding:10px 12px",
            "border-radius:6px",
            "background:#222",
            "color:#fff",
            "font:13px/1.5 system-ui,-apple-system,sans-serif",
            "box-shadow:0 4px 16px rgba(0,0,0,.4)",
            "white-space:pre-wrap",
        ].join(";");

        const status = document.createElement("div");
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.textContent = "中断";
        cancel.style.cssText =
            "margin-top:8px;padding:2px 10px;font:inherit;color:#fff;background:#555;border:1px solid #777;border-radius:4px;cursor:pointer";
        panel.append(status, cancel);
        document.body.append(panel);

        return {
            set(text) {
                status.textContent = text;
            },
            hideCancel() {
                cancel.remove();
            },
            onCancel(handler) {
                cancel.addEventListener("click", handler);
            },
            remove() {
                panel.remove();
            },
        };
    }

    function describePage() {
        const submit = SUBMIT_PATH.exec(location.pathname);
        if (submit !== null) {
            const query = new URLSearchParams(location.search);
            return {
                kind: "submit",
                contestId: submit[1],
                taskScreenName: query.get("taskScreenName") ?? "",
            };
        }

        const submissions = SUBMISSIONS_PATH.exec(location.pathname);
        if (submissions !== null) {
            return { kind: "submissions", contestId: submissions[1] };
        }

        return undefined;
    }

    function readPending() {
        try {
            const raw = sessionStorage.getItem(PENDING_KEY);
            if (raw === null) {
                return undefined;
            }
            const value = JSON.parse(raw);
            if (
                typeof value !== "object" ||
                value === null ||
                !Number.isInteger(value.port) ||
                typeof value.token !== "string" ||
                typeof value.nonce !== "string"
            ) {
                return undefined;
            }
            return { port: value.port, token: value.token, nonce: value.nonce };
        } catch {
            return undefined;
        }
    }

    function writePending(value) {
        try {
            sessionStorage.setItem(PENDING_KEY, JSON.stringify(value));
        } catch {
            // Reporting is best-effort; the CLI verifies the submission itself.
        }
    }

    function clearPending() {
        try {
            sessionStorage.removeItem(PENDING_KEY);
        } catch {
            // Ignore storage failures.
        }
    }

    async function report(port, token, result) {
        try {
            await fetch(endpoint(port, "/result"), {
                method: "POST",
                headers: { ...headers(token), "Content-Type": "application/json" },
                body: JSON.stringify(result),
                cache: "no-store",
            });
        } catch {
            // The CLI may have already stopped waiting; nothing else to do.
        }
    }

    async function requestJob(port, token) {
        const response = await fetch(endpoint(port, "/job"), {
            headers: headers(token),
            cache: "no-store",
        });
        if (response.status === 426) {
            let message = "neoj: このユーザースクリプトは古いため更新が必要です。";
            try {
                const body = await response.json();
                if (typeof body.error === "string") {
                    message = `neoj: ${body.error}`;
                }
            } catch {
                // Keep the generic message.
            }
            throw new Error(message);
        }
        if (!response.ok) {
            throw new Error(
                `neoj: 提出内容を取得できませんでした (HTTP ${response.status})。neoj をもう一度実行してください。`,
            );
        }
        return await response.json();
    }

    function writeSource(source) {
        const editorElement = document.getElementById("editor");
        const textarea = document.getElementById("plain-textarea");
        const ace = window.ace;

        if (
            editorElement !== null &&
            editorElement.style.display !== "none" &&
            ace !== undefined &&
            typeof ace.edit === "function"
        ) {
            try {
                ace.edit("editor").setValue(source);
                return;
            } catch {
                // Fall back to the plain textarea.
            }
        }

        if (textarea !== null) {
            textarea.value = source;
            textarea.dispatchEvent(new Event("input", { bubbles: true }));
        }
    }

    function selectLanguage(languageId) {
        const select = document.querySelector('select[name="data.LanguageId"]');
        if (select === null) {
            throw new Error("neoj: 提出フォームに言語の選択欄が見つかりません。");
        }

        const options = Array.from(select.options);
        if (!options.some((option) => option.value === languageId)) {
            const available = options
                .slice(0, 50)
                .map((option) => `  ${option.value}: ${option.textContent.trim()}`)
                .join("\n");
            throw new Error(
                `neoj: 言語 ID "${languageId}" が提出フォームにありません。languages.<key>.submit.atcoder を次のいずれかに設定してください。\n${available}`,
            );
        }

        select.value = languageId;
        select.dispatchEvent(new Event("change", { bubbles: true }));
    }

    async function waitForTurnstile(timeoutMs, isCancelled) {
        const input = document.querySelector(TURNSTILE_SELECTOR);
        if (input === null) {
            return "absent";
        }

        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (isCancelled()) {
                return "cancelled";
            }
            if (input.value.trim() !== "") {
                return "ready";
            }
            await sleep(200);
        }

        return "timeout";
    }

    async function fillAndSubmit(port, token) {
        const panel = createPanel();
        let cancelled = false;
        let nonce = "";

        panel.set("neoj: 提出内容を取得しています…");
        panel.onCancel(() => {
            cancelled = true;
            panel.set("neoj: 中断しました。");
            panel.hideCancel();
            if (nonce !== "") {
                void report(port, token, {
                    nonce,
                    status: "failed",
                    message: "Cancelled in the browser.",
                });
            }
        });

        try {
            const job = await requestJob(port, token);
            if (job.protocol !== PROTOCOL) {
                throw new Error("neoj: このユーザースクリプトは古いため更新が必要です。");
            }
            nonce = job.nonce;

            const page = describePage();
            if (page === undefined || page.kind !== "submit") {
                throw new Error("neoj: 提出ページではないタブで実行されました。");
            }
            if (job.contestId !== page.contestId || job.taskScreenName !== page.taskScreenName) {
                throw new Error(
                    "neoj: 開いている提出ページが neoj の対象問題と一致しません。もう一度 neoj submit を実行してください。",
                );
            }

            panel.set("neoj: 言語とソースコードを設定しています…");
            selectLanguage(job.languageId);
            writeSource(job.source);

            panel.set("neoj: Turnstile の確認を待っています…");
            let state = await waitForTurnstile(TURNSTILE_FIRST_WAIT_MS, () => cancelled);
            if (state === "timeout") {
                panel.set(
                    "neoj: ブラウザで Turnstile を完了してください。完了すると自動で提出します。",
                );
                void report(port, token, {
                    nonce,
                    status: "needs-interaction",
                    message: "The Turnstile challenge is waiting for the user.",
                });
                state = await waitForTurnstile(TURNSTILE_SECOND_WAIT_MS, () => cancelled);
            }
            if (state === "cancelled") {
                return;
            }
            if (state !== "ready" && state !== "absent") {
                throw new Error("neoj: Turnstile が完了しなかったため、提出しませんでした。");
            }

            const form = document.getElementById("submit")?.form ?? document.querySelector("form");
            if (form === null || form === undefined) {
                throw new Error("neoj: 提出フォームが見つかりません。");
            }

            const data = new FormData(form);
            data.set("data.LanguageId", job.languageId);
            data.set("data.TaskScreenName", job.taskScreenName);
            data.set("sourceCode", job.source);

            panel.set("neoj: 提出しています…");
            writePending({ port, token, nonce });
            const response = await fetch(form.action, {
                method: "POST",
                headers: { "Content-Type": "application/x-www-form-urlencoded" },
                body: new URLSearchParams(data),
                credentials: "same-origin",
            });

            const finalPath = new URL(response.url || form.action, location.origin).pathname;
            if (!response.ok || /\/submit\/?$/u.test(finalPath)) {
                clearPending();
                throw new Error(
                    `neoj: AtCoder が提出を受け付けませんでした (HTTP ${response.status})。`,
                );
            }

            panel.set("neoj: 提出しました。");
            panel.hideCancel();
            location.href = response.url || form.action;
        } catch (error) {
            panel.hideCancel();
            const message = error instanceof Error ? error.message : String(error);
            panel.set(message);
            if (nonce !== "") {
                void report(port, token, { nonce, status: "failed", message });
            }
        }
    }

    async function reportSubmission(pending) {
        clearPending();
        const page = describePage();
        if (page === undefined || page.kind !== "submissions") {
            return;
        }

        let submissionUrl = location.href;
        const ownSubmission = new RegExp(
            `^/contests/${page.contestId}/submissions/\\d+$`,
            "u",
        ).test(location.pathname);
        if (!ownSubmission) {
            const pattern = new RegExp(`^/contests/${page.contestId}/submissions/(\\d+)$`, "u");
            for (const anchor of document.querySelectorAll("a[href]")) {
                const href = anchor.getAttribute("href") ?? "";
                if (pattern.test(href)) {
                    submissionUrl = new URL(href, location.origin).href;
                    break;
                }
            }
        }

        await report(pending.port, pending.token, {
            nonce: pending.nonce,
            status: "submitted",
            submissionUrl,
        });
    }

    async function main() {
        const handshake = HANDSHAKE.exec(location.hash);
        if (handshake !== null) {
            const port = Number(handshake[1]);
            const token = handshake[2];
            history.replaceState(null, "", location.pathname + location.search);
            await fillAndSubmit(port, token);
            return;
        }

        const pending = readPending();
        if (pending !== undefined) {
            await reportSubmission(pending);
        }
    }

    void main();
})();
