// Modules imported with `with { type: "text" }` expose the file contents as a
// string. Bun types do not cover `.user.js`, so declare it here.
declare module "*.user.js" {
    const source: string;
    export = source;
}
