export interface DocEntry {
    label: string;
    ja: string;
    slug: string;
}

export interface DocGroup {
    label: string;
    ja: string;
    items: DocEntry[];
}

/**
 * The documentation tree, shared by the sidebar and the home page index.
 * Sidebar labels are shorter than page titles so they fit the column.
 */
export const docsGroups: DocGroup[] = [
    {
        label: "Start",
        ja: "はじめる",
        items: [
            { label: "About neoj", ja: "neoj の概要", slug: "start/overview" },
            {
                label: "Compare tools",
                ja: "ツールの比較",
                slug: "start/compare-tools",
            },
            { label: "Install neoj", ja: "neoj のインストール", slug: "start/install" },
            { label: "Your first problem", ja: "最初の問題を解く", slug: "start/first-problem" },
        ],
    },
    {
        label: "Workflow",
        ja: "ワークフロー",
        items: [
            {
                label: "Download a problem",
                ja: "問題をダウンロードする",
                slug: "workflow/download-a-problem",
            },
            {
                label: "Workspaces",
                ja: "ワークスペースの構成",
                slug: "workflow/workspace",
            },
            {
                label: "Configure a project",
                ja: "プロジェクトを設定する",
                slug: "workflow/configure-a-project",
            },
            { label: "Sample tests", ja: "サンプルテスト", slug: "workflow/build-and-run-tests" },
            { label: "Run a program", ja: "プログラムを実行する", slug: "workflow/run-a-program" },
            {
                label: "Handmade test cases",
                ja: "手動テストケース",
                slug: "workflow/handmade-test-cases",
            },
            {
                label: "Random test cases",
                ja: "ランダムテストケース",
                slug: "workflow/random-test-cases",
            },
            {
                label: "Judge programs",
                ja: "ジャッジ側プログラム",
                slug: "workflow/judge-programs",
            },
            {
                label: "Submit a solution",
                ja: "解答を提出する",
                slug: "workflow/submit-a-solution",
            },
            {
                label: "Browser userscript",
                ja: "ブラウザ連携用ユーザースクリプト",
                slug: "workflow/userscript",
            },
            {
                label: "Stash and restore",
                ja: "スタッシュと復元",
                slug: "workflow/stash-and-restore",
            },
        ],
    },
    {
        label: "Accounts and platforms",
        ja: "アカウントとプラットフォーム",
        items: [
            {
                label: "Log in and out",
                ja: "ログインとログアウト",
                slug: "accounts/log-in-and-out",
            },
            {
                label: "Sessions and security",
                ja: "セッションとセキュリティ",
                slug: "accounts/sessions-and-security",
            },
            {
                label: "Credential storage",
                ja: "認証情報の保存先",
                slug: "accounts/credential-storage",
            },
            {
                label: "Platforms and integrations",
                ja: "プラットフォームと連携",
                slug: "platforms",
            },
        ],
    },
    {
        label: "Shell and editor",
        ja: "シェルとエディタ",
        items: [
            {
                label: "Shell completions",
                ja: "シェル補完",
                slug: "shell-and-editor/shell-completions",
            },
            {
                label: "Editor completions",
                ja: "エディタ補完",
                slug: "shell-and-editor/editor-completions",
            },
        ],
    },
    {
        label: "Reference",
        ja: "リファレンス",
        items: [
            { label: "CLI reference", ja: "CLI リファレンス", slug: "reference/cli" },
            {
                label: "Configuration reference",
                ja: "設定リファレンス",
                slug: "reference/configuration",
            },
            { label: "API client", ja: "API クライアント", slug: "reference/api-client" },
        ],
    },
    {
        label: "Contributing",
        ja: "プロジェクトへの参加",
        items: [{ label: "Contribute to neoj", ja: "neoj への貢献", slug: "contributing" }],
    },
];

export const sidebar = docsGroups.map((group) => ({
    label: group.label,
    translations: { ja: group.ja },
    items: group.items.map((item) => ({
        label: item.label,
        translations: { ja: item.ja },
        slug: item.slug,
    })),
}));
