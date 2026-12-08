import type { Import, StaticImport } from "es-module-lexer";

/**
 * True for an import statement with a module request: `import ... from`, `import '...'`,
 * `export { ... } from` and `export * from` (es-module-lexer 3.x reports the last as
 * `'reexport-star'`). Excludes dynamic `import()` and `import.meta`.
 */
export function isStaticImport(imp: Import): imp is StaticImport {
    return imp.type === "static" || imp.type === "reexport-star";
}

/** `import './foo'` with no bindings, i.e. imported purely for its side effects. */
export function isBareImport(source: string, imp: StaticImport): boolean {
    // importStart..start covers the statement up to and including the opening quote
    return /^import\s*["']$/.test(source.slice(imp.importStart, imp.start));
}

// A module has side effects if it executes top-level code beyond import/export declarations.
export function hasSideEffects(source: string, imports: readonly Import[]): boolean {
    // Blank out static import statements. Lexer offsets are UTF-16 code units, so slice
    // the string directly instead of spreading it into code points.
    let s = "";
    let last = 0;
    for (const imp of imports) {
        if (!isStaticImport(imp)) continue;
        s += source.slice(last, imp.importStart) + " ".repeat(imp.importEnd - imp.importStart);
        last = imp.importEnd;
    }
    s += source.slice(last);
    const n = s.length;
    let i = 0,
        depth = 0;

    const skipString = (q: string) => {
        while (i < n) {
            if (s[i] === "\\") {
                i += 2;
                continue;
            }
            if (s[i] === q) {
                i++;
                return;
            }
            i++;
        }
    };

    const skipStmt = () => {
        while (i < n) {
            const c = s[i];
            if (c === "/" && s[i + 1] === "/") {
                const e = s.indexOf("\n", i);
                i = e < 0 ? n : e + 1;
                continue;
            }
            if (c === "/" && s[i + 1] === "*") {
                const e = s.indexOf("*/", i + 2);
                i = e < 0 ? n : e + 2;
                continue;
            }
            if (c === '"' || c === "'") {
                const q = c;
                i++;
                skipString(q);
                continue;
            }
            if (c === "`") {
                i++;
                skipString("`");
                continue;
            }
            if (c === "{" || c === "(" || c === "[") {
                depth++;
                i++;
                continue;
            }
            if (c === "}" || c === ")" || c === "]") {
                if (depth === 0) return;
                depth--;
                i++;
                if (depth === 0 && c === "}") return;
                continue;
            }
            if (c === ";" && depth === 0) {
                i++;
                return;
            }
            i++;
        }
    };

    while (i < n) {
        const c = s[i];
        if (c === "/" && s[i + 1] === "/") {
            const e = s.indexOf("\n", i);
            i = e < 0 ? n : e + 1;
            continue;
        }
        if (c === "/" && s[i + 1] === "*") {
            const e = s.indexOf("*/", i + 2);
            i = e < 0 ? n : e + 2;
            continue;
        }
        if (c === '"' || c === "'") {
            const q = c;
            i++;
            skipString(q);
            continue;
        }
        if (c === "`") {
            i++;
            skipString("`");
            continue;
        }
        if (/[ \t\n\r;]/.test(c)) {
            i++;
            continue;
        }
        if (depth === 0) {
            const rest = s.slice(i);
            if (
                /^(export[\s{*]|const\s|let\s|var\s|function[\s*(]|class[\s{]|async\s+function\s|['"]use strict['"])/.test(
                    rest,
                )
            ) {
                skipStmt();
                continue;
            }
            // TypeScript enum/namespace emit populating the preceding `var X;`:
            //   (function (X) { ... })(X || (X = {}));
            const ns = /^\(function \(([\w$]+)\) \{/.exec(rest);
            if (ns) {
                const start = i;
                skipStmt();
                const name = ns[1].replace(/\$/g, "\\$");
                const tail = new RegExp(`\\}\\)\\(${name} \\|\\| \\(${name} = \\{\\}\\)\\);?$`);
                if (tail.test(s.slice(start, i).trimEnd())) continue;
                return true;
            }
            return true;
        }
        if (c === "{" || c === "(" || c === "[") {
            depth++;
            i++;
        } else if (c === "}" || c === ")" || c === "]") {
            depth--;
            i++;
        } else i++;
    }
    return false;
}

// Propagate side effects transitively through bare imports (fixed-point iteration).
// A file that bare-imports (`import './foo'`) a module with side effects is itself marked
// as having side effects. Keys must be consistent between both maps.
export function propagateSideEffects(
    sideEffects: Record<string, boolean>,
    bareImports: Record<string, string[]>,
): void {
    let changed = true;
    while (changed) {
        changed = false;
        for (const [file, bares] of Object.entries(bareImports)) {
            if (!sideEffects[file] && bares.some((b) => sideEffects[b])) {
                sideEffects[file] = true;
                changed = true;
            }
        }
    }
}
