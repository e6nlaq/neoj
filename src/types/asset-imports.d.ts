// Modules imported with `with { type: "file" }` expose the path to the file
// contents instead of the parsed file. Bun types only cover a few extensions,
// so declare the ones bundled under `src/assets/`.
declare module "*.cpp" {
    const path: string;
    export = path;
}

declare module "*.gitignore" {
    const path: string;
    export = path;
}

declare module "*.py" {
    const path: string;
    export = path;
}

// Modules imported with `with { type: "text" }` expose the file contents as a
// string. Bun types do not cover `.user.js`, so declare it here.
declare module "*.user.js" {
    const source: string;
    export = source;
}
