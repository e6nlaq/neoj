// ==UserScript==
// @name         neoj userscript
// @namespace    https://github.com/e6nlaq/neoj
// @version      0.7.0
// @description  It connects the neoj CLI with the browser to support automation.
// @description:ja neoj CLIとブラウザを連携し、自動化を支援します。
// The supported sites include single-page apps such as MOFE, ShareOJ, and
// AOJ v2, so inject on the whole origin and follow in-page navigation instead
// of relying on a full reload to match a problem URL.
// @match        https://atcoder.jp/*
// @match        https://codeforces.com/*
// @match        https://yukicoder.me/*
// @match        https://judge.u-aizu.ac.jp/*
// @match        https://onlinejudge.u-aizu.ac.jp/*
// @match        https://mofecoder.com/*
// @match        https://www.mofecoder.com/*
// @match        https://www.share-oj.net/*
// @run-at       document-start
// @grant        GM.getValue
// @grant        GM.setValue
// @grant        GM.registerMenuCommand
// @grant        unsafeWindow
// @noframes
// ==/UserScript==

(function () {
    "use strict";

    const VERSION = "0.7.0";
    const PROTOCOL = 1;
    const HANDSHAKE = /^#neoj=(\d{1,5})\.([0-9a-f]{32})$/;
    const PENDING_KEY = "neoj.bridge.pending";
    const TURNSTILE_SELECTOR = 'input[name="cf-turnstile-response"]';
    /**
     * The widget and its loader, which are part of the served HTML.
     *
     * Cloudflare adds the token field above after the page loads, so the
     * selector only finds it once the widget has run.
     */
    const TURNSTILE_WIDGET_SELECTOR = [
        ".cf-turnstile",
        "[data-sitekey]",
        'iframe[src*="challenges.cloudflare.com"]',
        'script[src*="challenges.cloudflare.com/turnstile"]',
    ].join(", ");
    const TURNSTILE_FIRST_WAIT_MS = 60_000;
    const TURNSTILE_SECOND_WAIT_MS = 50_000;
    const USERSCRIPT_PATH = "/v1/userscript.user.js";
    const SERVE_PORT = 38421;
    const SERVE_TOKEN = "__NEOJ_SERVE_TOKEN__";
    const SERVE_DOWNLOAD_PATH = "/v1/download";
    const DOWNLOAD_BUTTON_SETTING_KEY = "neoj.downloadButtonVisible";
    const DOWNLOAD_BUTTON_DEFAULT = true;
    /** How long the panel stays after its status last changed. */
    const PANEL_LIFETIME_MS = 20_000;

    // With userscript-manager grants, `window` is a sandbox wrapper. Page
    // globals such as `ace` and the real History object live on unsafeWindow.
    const pageWindow = typeof unsafeWindow === "undefined" ? window : unsafeWindow;

    /**
     * The neoj wordmark from `docs/src/assets/logo.svg`.
     *
     * The panel runs on a contest page, so it cannot load a local file without a
     * userscript grant; the tiles are inlined instead.
     */
    const LOGO_SVG = [
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 484 120" width="56" height="14" role="img" aria-label="neoj">',
        '<g fill="#fff">',
        '<path transform="translate(10 10)" d="M0 0H100V100H68V30H32V100H0Z"/>',
        '<path transform="translate(134 10)" d="M0 0H100V18H32V41H86V59H32V82H100V100H0Z"/>',
        '<path transform="translate(256 10)" d="M30 0H100V70L70 100H0V30Z"/>',
        '<path transform="translate(374 10)" d="M68 46H100V100H0V78H68Z"/>',
        '<path transform="translate(374 10)" d="M68 0H100V28H68Z"/>',
        "</g>",
        "</svg>",
    ].join("");

    // One script serves every platform with a bridge; the host selects the
    // platform-scoped job and result endpoints and the page adapter below.
    const PLATFORM_BY_HOST = {
        "atcoder.jp": "atcoder",
        "codeforces.com": "codeforces",
    };

    const LANGUAGE_SELECTOR = {
        atcoder: 'select[name="data.LanguageId"]',
        codeforces: 'select[name="programTypeId"]',
    };

    const SUBMIT_PATH = {
        atcoder: /^\/contests\/([^/]+)\/submit\/?$/,
        codeforces: /^\/contest\/(\d+)\/submit\/?$/,
    };

    const SUBMISSIONS_PATH = {
        atcoder: /^\/contests\/([^/]+)\/submissions(?:\/|$)/,
        codeforces: /^\/contest\/(\d+)\/(?:my|submissions)\/?$/,
    };

    const MOFE_PROBLEM_PATH =
        /^\/contests\/[A-Za-z0-9][A-Za-z0-9._-]*\/tasks\/[A-Za-z0-9][A-Za-z0-9._-]*\/?$/u;
    const PROBLEM_PATH_BY_HOST = {
        "atcoder.jp": /^\/contests\/[^/]+\/tasks\/[^/]+\/?$/u,
        "codeforces.com":
            /^\/(?:contest\/\d+\/problem\/[A-Za-z][A-Za-z0-9]*|problemset\/problem\/\d+\/[A-Za-z][A-Za-z0-9]*)\/?$/u,
        "yukicoder.me": /^\/problems\/(?:no\/\d+|\d+)\/?$/u,
        "judge.u-aizu.ac.jp": /^\/onlinejudge\/description\.jsp$/u,
        "onlinejudge.u-aizu.ac.jp":
            /^\/(?:problems\/[A-Za-z0-9][A-Za-z0-9_.-]*|courses\/lesson\/.+)\/?$/u,
        "mofecoder.com": MOFE_PROBLEM_PATH,
        "www.mofecoder.com": MOFE_PROBLEM_PATH,
        "www.share-oj.net": /^\/(?:problems\/[^/]+|contests\/[^/]+\/[A-Z]{1,3})\/?$/u,
    };

    const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

    /** The URL `neoj userscript install` opens, served by the same bridge. */
    function installUrl(port) {
        return `http://127.0.0.1:${port}${USERSCRIPT_PATH}`;
    }

    /** Raised when this script is older than the CLI that started the bridge. */
    class OutdatedUserscriptError extends Error {
        constructor(port) {
            super("neoj: This userscript is out of date. Opening the install page...");
            this.installUrl = installUrl(port);
        }
    }

    function currentPlatform() {
        return PLATFORM_BY_HOST[location.hostname];
    }

    function endpoint(port, platform, path) {
        return `http://127.0.0.1:${port}/v1/${platform}${path}`;
    }

    function headers(token) {
        return {
            Authorization: `Bearer ${token}`,
            "X-Neoj-Userscript": VERSION,
        };
    }

    function createPanel() {
        const panel = document.createElement("div");
        panel.style.cssText = [
            "position:fixed",
            "right:16px",
            "bottom:16px",
            "z-index:2147483647",
            "width:340px",
            "min-height:76px",
            "box-sizing:border-box",
            "padding:10px 12px",
            "border-radius:6px",
            "background:#222",
            "color:#fff",
            "font:13px/1.5 system-ui,-apple-system,sans-serif",
            "box-shadow:0 4px 16px rgba(0,0,0,.4)",
            "white-space:pre-wrap",
            "overflow-wrap:anywhere",
        ].join(";");

        const logo = document.createElement("div");
        logo.style.cssText = "line-height:0;margin-bottom:6px";
        logo.innerHTML = LOGO_SVG;

        const status = document.createElement("div");
        const cancel = document.createElement("button");
        cancel.type = "button";
        cancel.textContent = "Cancel";
        cancel.style.cssText =
            "margin-top:8px;padding:2px 10px;font:inherit;color:#fff;background:#555;border:1px solid #777;border-radius:4px;cursor:pointer";
        panel.append(logo, status, cancel);
        document.body.append(panel);

        let hideTimer = 0;
        const scheduleHide = () => {
            clearTimeout(hideTimer);
            hideTimer = setTimeout(() => panel.remove(), PANEL_LIFETIME_MS);
        };
        scheduleHide();

        return {
            /**
             * Update the status. In-progress statuses pass `{ sticky: true }` so
             * the panel (and its Cancel button) stays while waiting on Turnstile;
             * only terminal states schedule the automatic removal.
             */
            set(text, options = {}) {
                // The logo labels the panel; the shared messages keep the
                // `neoj: ` prefix for terminal output.
                status.textContent = text.replace(/^neoj: /u, "");
                clearTimeout(hideTimer);
                if (options.sticky !== true) {
                    scheduleHide();
                }
            },
            hideCancel() {
                cancel.remove();
            },
            onCancel(handler) {
                cancel.addEventListener("click", handler);
            },
            remove() {
                clearTimeout(hideTimer);
                panel.remove();
            },
        };
    }

    function createDownloadButton() {
        const button = document.createElement("button");
        button.type = "button";
        button.id = "neoj-download-button";
        button.textContent = "Download with neoj";
        button.title = "Download with neoj";
        button.style.cssText = [
            "position:fixed",
            "left:16px",
            "bottom:16px",
            "z-index:2147483646",
            "padding:8px 12px",
            "border-radius:6px",
            "border:1px solid #777",
            "background:#222",
            "color:#fff",
            "font:13px/1.2 system-ui,-apple-system,sans-serif",
            "cursor:pointer",
            "box-shadow:0 4px 16px rgba(0,0,0,.3)",
        ].join(";");
        document.body.append(button);
        return button;
    }

    let downloadInProgress = false;

    function currentDownloadButton() {
        const button = document.getElementById("neoj-download-button");
        return button instanceof HTMLButtonElement ? button : undefined;
    }

    function setDownloadButtonBusy(button, busy) {
        if (!(button instanceof HTMLButtonElement)) {
            return;
        }
        button.disabled = busy;
        button.textContent = busy ? "Downloading..." : "Download with neoj";
    }

    async function downloadCurrentProblem() {
        if (downloadInProgress) {
            return;
        }
        if (!isProblemPage()) {
            const panel = createPanel();
            panel.hideCancel();
            panel.set("neoj: Open a supported problem page first.");
            return;
        }
        downloadInProgress = true;
        setDownloadButtonBusy(currentDownloadButton(), true);
        const panel = createPanel();
        panel.hideCancel();
        panel.set("neoj: Sending the problem to neoj serve...", { sticky: true });

        try {
            let response;
            try {
                response = await fetch(`http://127.0.0.1:${SERVE_PORT}${SERVE_DOWNLOAD_PATH}`, {
                    method: "POST",
                    headers: { ...headers(SERVE_TOKEN), "Content-Type": "application/json" },
                    body: JSON.stringify({
                        url: location.href,
                        html: document.documentElement.outerHTML,
                    }),
                    cache: "no-store",
                });
            } catch {
                throw new Error(
                    'neoj: Could not connect to "neoj serve". Run "neoj serve" in your project and try again.',
                );
            }
            if (response.status === 426) {
                throw new OutdatedUserscriptError(SERVE_PORT);
            }
            let payload;
            try {
                payload = await response.json();
            } catch {
                payload = undefined;
            }
            if (response.status === 401) {
                throw new Error(
                    'neoj: The neoj userscript token does not match. Run "neoj userscript install" again.',
                );
            }
            if (!response.ok) {
                const message =
                    payload !== null &&
                    typeof payload === "object" &&
                    typeof payload.error === "string"
                        ? payload.error
                        : `HTTP ${response.status}`;
                throw new Error(`neoj: ${message}`);
            }
            const title =
                payload !== null && typeof payload === "object" && typeof payload.title === "string"
                    ? payload.title
                    : "";
            const sampleCount =
                payload !== null &&
                typeof payload === "object" &&
                typeof payload.sampleCount === "number"
                    ? payload.sampleCount
                    : 0;
            const label = title === "" ? "" : `: ${title}`;
            panel.set(`neoj: Downloaded ${sampleCount} sample(s)${label}`);
        } catch (error) {
            if (error instanceof OutdatedUserscriptError) {
                panel.set(error.message);
                location.assign(error.installUrl);
                return;
            }
            const message = error instanceof Error ? error.message : String(error);
            panel.set(message);
        } finally {
            downloadInProgress = false;
            setDownloadButtonBusy(currentDownloadButton(), false);
        }
    }

    function isProblemPage() {
        const pattern = PROBLEM_PATH_BY_HOST[location.hostname];
        return pattern !== undefined && pattern.test(location.pathname);
    }

    let downloadButtonVisible = DOWNLOAD_BUTTON_DEFAULT;
    let downloadButtonSettingLoaded = false;
    let downloadButtonSettingRequest = 0;

    function gmApi() {
        return typeof GM === "object" && GM !== null ? GM : undefined;
    }

    async function readDownloadButtonSetting() {
        const gm = gmApi();
        if (gm === undefined || typeof gm.getValue !== "function") {
            return DOWNLOAD_BUTTON_DEFAULT;
        }
        try {
            const stored = await gm.getValue(DOWNLOAD_BUTTON_SETTING_KEY, DOWNLOAD_BUTTON_DEFAULT);
            return typeof stored === "boolean" ? stored : DOWNLOAD_BUTTON_DEFAULT;
        } catch {
            return DOWNLOAD_BUTTON_DEFAULT;
        }
    }

    async function refreshDownloadButtonSetting() {
        const request = ++downloadButtonSettingRequest;
        const visible = await readDownloadButtonSetting();
        if (request !== downloadButtonSettingRequest) {
            return;
        }
        downloadButtonVisible = visible;
        downloadButtonSettingLoaded = true;
        setupDownloadButton();
    }

    async function toggleDownloadButton() {
        const next = !downloadButtonVisible;
        downloadButtonSettingRequest++;
        downloadButtonVisible = next;
        downloadButtonSettingLoaded = true;
        setupDownloadButton();

        const gm = gmApi();
        if (gm === undefined || typeof gm.setValue !== "function") {
            return;
        }
        try {
            await gm.setValue(DOWNLOAD_BUTTON_SETTING_KEY, next);
        } catch {
            // Keep the current-tab state; the next load reads storage again.
        }
    }

    function registerDownloadMenu() {
        const gm = gmApi();
        if (gm === undefined || typeof gm.registerMenuCommand !== "function") {
            return;
        }
        try {
            gm.registerMenuCommand("neoj: Download this problem", () => {
                void downloadCurrentProblem();
            });
            gm.registerMenuCommand("neoj: Show/hide download button", () => {
                void toggleDownloadButton();
            });
        } catch {
            // Some managers do not expose menu commands.
        }
    }

    function setupDownloadButton() {
        const existing = document.getElementById("neoj-download-button");
        if (!isProblemPage()) {
            existing?.remove();
            return;
        }
        if (!downloadButtonSettingLoaded || !downloadButtonVisible) {
            existing?.remove();
            return;
        }
        if (existing !== null || document.body === null) {
            return;
        }

        const button = createDownloadButton();
        button.addEventListener("click", () => {
            void downloadCurrentProblem();
        });
    }

    /**
     * Run `onNavigate` after in-page navigations.
     *
     * Single-page sites update the URL through the History API without a
     * reload, so the download button has to be synced on both `pushState` /
     * `replaceState` and browser back/forward events.
     */
    function watchNavigation(onNavigate) {
        const historyObject = pageWindow.history;
        for (const method of ["pushState", "replaceState"]) {
            const original = historyObject[method];
            if (typeof original !== "function") {
                continue;
            }
            try {
                historyObject[method] = function (...args) {
                    const result = original.apply(this, args);
                    onNavigate();
                    return result;
                };
            } catch {
                // Some sandboxed frames expose a read-only History object.
            }
        }
        pageWindow.addEventListener("popstate", onNavigate);
        pageWindow.addEventListener("hashchange", onNavigate);
        pageWindow.addEventListener("pageshow", onNavigate);
    }

    function describePage() {
        const platform = currentPlatform();
        if (platform === undefined) {
            return undefined;
        }

        const submit = SUBMIT_PATH[platform].exec(location.pathname);
        if (submit !== null) {
            const page = { kind: "submit", contestId: submit[1] };
            if (platform === "atcoder") {
                const query = new URLSearchParams(location.search);
                page.taskScreenName = query.get("taskScreenName") ?? "";
            }
            return page;
        }

        const submissions = SUBMISSIONS_PATH[platform].exec(location.pathname);
        if (submissions !== null) {
            return { kind: "submissions", contestId: submissions[1] };
        }

        return undefined;
    }

    function isValidPort(value) {
        return Number.isInteger(value) && value >= 1 && value <= 65535;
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
                !isValidPort(value.port) ||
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

    async function report(port, platform, token, result) {
        try {
            await fetch(endpoint(port, platform, "/result"), {
                method: "POST",
                headers: { ...headers(token), "Content-Type": "application/json" },
                body: JSON.stringify(result),
                cache: "no-store",
            });
        } catch {
            // The CLI may have already stopped waiting; nothing else to do.
        }
    }

    async function requestJob(port, platform, token) {
        const response = await fetch(endpoint(port, platform, "/job"), {
            headers: headers(token),
            cache: "no-store",
        });
        if (response.status === 426) {
            throw new OutdatedUserscriptError(port);
        }
        if (!response.ok) {
            throw new Error(
                `neoj: Could not fetch the submission job (HTTP ${response.status}). Run "neoj submit" again.`,
            );
        }
        return await response.json();
    }

    function writeAtCoderSource(source) {
        const editorElement = document.getElementById("editor");
        const textarea = document.getElementById("plain-textarea");
        const ace = pageWindow.ace;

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

    function writeCodeforcesSource(source) {
        const textarea = document.querySelector(
            'textarea[name="source"], textarea#sourceCodeTextArea',
        );
        if (textarea === null) {
            return;
        }

        textarea.value = source;
        textarea.dispatchEvent(new Event("input", { bubbles: true }));
    }

    function writeSource(platform, source) {
        if (platform === "atcoder") {
            writeAtCoderSource(source);
        } else {
            writeCodeforcesSource(source);
        }
    }

    function selectLanguage(platform, languageId) {
        const select = document.querySelector(LANGUAGE_SELECTOR[platform]);
        if (select === null) {
            throw new Error("neoj: The submission form has no language selector.");
        }

        selectValue(select, languageId, `languages.<key>.submit.${platform}`);
    }

    function selectProblemIndex(problemIndex) {
        const select = document.querySelector('select[name="submittedProblemIndex"]');
        if (select === null) {
            return;
        }

        selectValue(select, problemIndex, "the problem index");
    }

    function selectValue(select, value, source) {
        const options = Array.from(select.options);
        if (!options.some((option) => option.value === value)) {
            const available = options
                .slice(0, 50)
                .map((option) => `  ${option.value}: ${option.textContent.trim()}`)
                .join("\n");
            throw new Error(
                `neoj: "${value}" is not offered by the submission form's ${select.name} field. Set ${source} to one of:\n${available}`,
            );
        }

        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
    }

    function findForm(platform) {
        if (platform === "atcoder") {
            return document.getElementById("submit")?.form ?? document.querySelector("form");
        }

        return (
            document.querySelector("form.submit-form") ??
            document.querySelector('form[action*="/submit"]') ??
            document.querySelector("form")
        );
    }

    /**
     * Resolve the URL the form posts to.
     *
     * The Codeforces form contains a control named `action`, and the form's
     * named getter shadows the `action` property, so `form.action` would return
     * that `<input>` instead of the URL. Read the attribute to avoid it.
     */
    function formAction(form) {
        const attribute = form.getAttribute("action");
        const target = attribute === null || attribute === "" ? location.href : attribute;
        return new URL(target, location.href).href;
    }

    /**
     * Build the body the form would post.
     *
     * AtCoder accepts a plain `application/x-www-form-urlencoded` copy of its
     * form. Codeforces keeps the source in a file input in the current layout
     * and in a `source` field in the older one, so the Codeforces body sends the
     * text in `source` and drops the empty file part.
     */
    function buildRequestBody(platform, form, job) {
        const data = new FormData(form);
        if (platform === "atcoder") {
            data.set("data.LanguageId", job.languageId);
            data.set("data.TaskScreenName", job.taskScreenName);
            data.set("sourceCode", job.source);
        } else {
            data.set("submittedProblemIndex", job.problemIndex);
            data.set("programTypeId", job.languageId);
            data.set("contestId", job.contestId);
            data.set("source", job.source);
            data.set("sourceCodeConfirmed", "true");
            data.set("action", "submitSolutionFormSubmitted");
            data.delete("sourceFile");
        }

        const body = new URLSearchParams();
        for (const [key, value] of data) {
            if (typeof value === "string") {
                body.append(key, value);
            }
        }

        return body;
    }

    function pageMatchesJob(platform, page, job) {
        if (platform === "atcoder") {
            return job.contestId === page.contestId && job.taskScreenName === page.taskScreenName;
        }

        return job.contestId === page.contestId;
    }

    /** Whether the page has a Turnstile widget, even before it adds its token field. */
    function hasTurnstileWidget() {
        return document.querySelector(TURNSTILE_WIDGET_SELECTOR) !== null;
    }

    /**
     * Wait for the widget's token, or decide that the page has no challenge.
     *
     * `@run-at document-idle` can fire before the Cloudflare script adds
     * `input[name="cf-turnstile-response"]`. Taking the missing field for "no
     * Turnstile" posts the form without a token, and AtCoder answers that with a
     * generic error page, so wait while the widget is on the page.
     */
    async function waitForTurnstile(timeoutMs, isCancelled) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (isCancelled()) {
                return "cancelled";
            }
            const input = document.querySelector(TURNSTILE_SELECTOR);
            if (input !== null) {
                if (input.value.trim() !== "") {
                    return "ready";
                }
            } else if (!hasTurnstileWidget()) {
                return "absent";
            }
            await sleep(200);
        }

        return "timeout";
    }

    /**
     * Read an alert without its dismiss button.
     *
     * AtCoder's alerts carry a `×` control, which `textContent` includes, and
     * they wrap the sentence over several lines.
     */
    function alertText(alert) {
        const copy = alert.cloneNode(true);
        for (const control of copy.querySelectorAll("button, [data-dismiss], .close")) {
            control.remove();
        }
        return (copy.textContent ?? "")
            .replace(/\s+/gu, " ")
            .replace(/^[×✕]\s*/u, "")
            .trim();
    }

    /**
     * Explain why the platform did not accept the submission.
     *
     * A rejected AtCoder submission is the form again with status 200, so the
     * status alone hides the reason. AtCoder puts it in `role="alert"`
     * elements; copy them into the message the panel and the CLI show.
     */
    async function rejectionMessage(platform, response) {
        if (platform === "atcoder") {
            try {
                const page = new DOMParser().parseFromString(await response.text(), "text/html");
                const reasons = Array.from(page.querySelectorAll('div[role="alert"]'))
                    .map(alertText)
                    .filter((text) => text !== "");
                if (reasons.length > 0) {
                    return `neoj: AtCoder rejected the submission: ${reasons.join(" ")}`;
                }
            } catch {
                // Fall back to the status below.
            }
        }

        return `neoj: The platform rejected the submission (HTTP ${response.status}).`;
    }

    /** Whether `pathname` is the submission list for the job's contest. */
    function isSubmissionResultPath(platform, job, pathname) {
        const match = SUBMISSIONS_PATH[platform].exec(pathname);
        return match !== null && match[1] === String(job.contestId);
    }

    async function fillAndSubmit(port, token) {
        const platform = currentPlatform();
        if (platform === undefined) {
            return;
        }

        const panel = createPanel();
        let cancelled = false;
        let nonce = "";
        let cancelReported = false;
        let postStarted = false;

        const reportCancelled = () => {
            if (cancelReported || nonce === "" || postStarted) {
                return;
            }
            cancelReported = true;
            void report(port, platform, token, {
                nonce,
                status: "failed",
                message: "Cancelled in the browser.",
            });
        };

        panel.set("neoj: Reading the submission job...", { sticky: true });
        panel.onCancel(() => {
            cancelled = true;
            panel.set("neoj: Cancelled.");
            panel.hideCancel();
            // Before the job arrives there is no nonce to report yet; the
            // check after requestJob sends the cancellation instead.
            reportCancelled();
        });

        try {
            const job = await requestJob(port, platform, token);
            if (job.protocol !== PROTOCOL || job.platform !== platform) {
                throw new OutdatedUserscriptError(port);
            }
            nonce = job.nonce;
            if (cancelled) {
                reportCancelled();
                return;
            }

            const page = describePage();
            if (page === undefined || page.kind !== "submit") {
                throw new Error("neoj: This tab is not a submission page.");
            }
            if (!pageMatchesJob(platform, page, job)) {
                throw new Error(
                    'neoj: The open submission page does not match the problem neoj prepared. Run "neoj submit" again.',
                );
            }

            panel.set("neoj: Setting the language and source...", { sticky: true });
            if (platform === "codeforces") {
                selectProblemIndex(job.problemIndex);
            }
            selectLanguage(platform, job.languageId);
            writeSource(platform, job.source);

            panel.set("neoj: Waiting for the Turnstile challenge...", { sticky: true });
            let state = await waitForTurnstile(TURNSTILE_FIRST_WAIT_MS, () => cancelled);
            if (state === "timeout") {
                panel.set(
                    "neoj: Complete the Turnstile challenge in the browser. The form is submitted automatically when it finishes.",
                    { sticky: true },
                );
                void report(port, platform, token, {
                    nonce,
                    status: "needs-interaction",
                    message: "The Turnstile challenge is waiting for the user.",
                });
                state = await waitForTurnstile(TURNSTILE_SECOND_WAIT_MS, () => cancelled);
            }
            if (state === "cancelled") {
                reportCancelled();
                return;
            }
            if (state !== "ready" && state !== "absent") {
                throw new Error("neoj: Turnstile was not completed, so nothing was submitted.");
            }

            const form = findForm(platform);
            if (form === null || form === undefined) {
                throw new Error("neoj: The submission form was not found.");
            }
            const body = buildRequestBody(platform, form, job);
            const action = formAction(form);

            if (cancelled) {
                reportCancelled();
                return;
            }
            panel.set("neoj: Submitting...", { sticky: true });
            // Once the POST is sent the browser cannot know whether it created a
            // submission, so hide Cancel instead of reporting a failed attempt
            // that could lead the user to submit twice.
            panel.hideCancel();
            postStarted = true;
            writePending({ port, token, nonce });
            let response;
            try {
                response = await fetch(action, {
                    method: "POST",
                    headers: { "Content-Type": "application/x-www-form-urlencoded" },
                    body,
                    credentials: "same-origin",
                });
            } catch (error) {
                clearPending();
                throw error;
            }

            const finalUrl = new URL(response.url || action, location.origin);
            if (!response.ok || !isSubmissionResultPath(platform, job, finalUrl.pathname)) {
                clearPending();
                if (response.ok && /\/login(?:\/|$)/u.test(finalUrl.pathname)) {
                    throw new Error(
                        'neoj: The browser session is not signed in. Sign in again and run "neoj submit" again.',
                    );
                }
                throw new Error(await rejectionMessage(platform, response));
            }

            panel.set("neoj: Submitted.");
            panel.hideCancel();
            await report(port, platform, token, {
                nonce,
                status: "submitted",
                submissionUrl: finalUrl.href,
            });
            location.href = finalUrl.href;
        } catch (error) {
            clearPending();
            if (error instanceof OutdatedUserscriptError) {
                // Tampermonkey shows its install/update screen for a `.user.js`
                // URL, which is exactly what `neoj userscript install` opens.
                panel.hideCancel();
                panel.set(error.message);
                location.assign(error.installUrl);
                return;
            }
            panel.hideCancel();
            const message = error instanceof Error ? error.message : String(error);
            panel.set(message);
            if (nonce !== "" && !cancelReported) {
                cancelReported = true;
                void report(port, platform, token, { nonce, status: "failed", message });
            }
        }
    }

    function findAtCoderSubmissionUrl(contestId) {
        let submissionUrl = location.href;
        const ownSubmission = new RegExp(`^/contests/${contestId}/submissions/\\d+$`, "u").test(
            location.pathname,
        );
        if (!ownSubmission) {
            const pattern = new RegExp(`^/contests/${contestId}/submissions/(\\d+)$`, "u");
            for (const anchor of document.querySelectorAll("a[href]")) {
                const href = anchor.getAttribute("href") ?? "";
                if (pattern.test(href)) {
                    submissionUrl = new URL(href, location.origin).href;
                    break;
                }
            }
        }

        return submissionUrl;
    }

    function findCodeforcesSubmissionUrl(contestId) {
        const row = document.querySelector("tr[data-submission-id]");
        const id = row?.getAttribute("data-submission-id") ?? "";
        if (/^\d+$/u.test(id)) {
            return `https://codeforces.com/contest/${contestId}/submission/${id}`;
        }

        return location.href;
    }

    async function reportSubmission(pending) {
        clearPending();
        const platform = currentPlatform();
        const page = describePage();
        if (platform === undefined || page === undefined || page.kind !== "submissions") {
            return;
        }

        const submissionUrl =
            platform === "atcoder"
                ? findAtCoderSubmissionUrl(page.contestId)
                : findCodeforcesSubmissionUrl(page.contestId);

        await report(pending.port, platform, pending.token, {
            nonce: pending.nonce,
            status: "submitted",
            submissionUrl,
        });
    }

    function readHandshake() {
        const match = HANDSHAKE.exec(location.hash);
        if (match === null) {
            return undefined;
        }

        // Strip the one-time token before the page's own scripts run: at
        // document-start no same-origin script has seen the fragment yet.
        try {
            pageWindow.history.replaceState(null, "", location.pathname + location.search);
        } catch {
            // Sandboxed frames may forbid replaceState; there is no token left
            // to remove in that case.
        }

        const port = Number(match[1]);
        if (!isValidPort(port)) {
            return undefined;
        }
        return { port, token: match[2] };
    }

    function whenDomReady(callback) {
        if (document.readyState === "loading") {
            document.addEventListener("DOMContentLoaded", callback, { once: true });
        } else {
            callback();
        }
    }

    function main() {
        const handshake = readHandshake();
        if (handshake !== undefined) {
            whenDomReady(() => {
                void fillAndSubmit(handshake.port, handshake.token);
            });
            return;
        }

        registerDownloadMenu();
        watchNavigation(() => {
            setupDownloadButton();
            void refreshDownloadButtonSetting();
        });
        whenDomReady(() => {
            const pending = readPending();
            if (pending !== undefined) {
                void reportSubmission(pending);
            }
            setupDownloadButton();
            void refreshDownloadButtonSetting();
        });
    }

    main();
})();
