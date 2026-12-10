import esbuild from "esbuild";
import process from "process";
import builtins from "builtin-modules";
import { copyFileSync, mkdirSync } from "fs";

// Builds a ready-to-install plugin folder at dist/zen-banner/.
// `npm run deploy` copies that folder into the vault.
const outdir = "dist/zen-banner";
const prod = process.argv[2] === "production";

mkdirSync(outdir, { recursive: true });
const copyStatic = () => {
	for (const f of ["manifest.json", "styles.css"]) copyFileSync(f, `${outdir}/${f}`);
};

const context = await esbuild.context({
	entryPoints: ["main.ts"],
	bundle: true,
	external: [
		"obsidian",
		"electron",
		"@codemirror/autocomplete",
		"@codemirror/collab",
		"@codemirror/commands",
		"@codemirror/language",
		"@codemirror/lint",
		"@codemirror/search",
		"@codemirror/state",
		"@codemirror/view",
		"@lezer/common",
		"@lezer/highlight",
		"@lezer/lr",
		...builtins,
	],
	format: "cjs",
	target: "es2018",
	logLevel: "info",
	sourcemap: prod ? false : "inline",
	treeShaking: true,
	outfile: `${outdir}/main.js`,
	minify: prod,
	plugins: [{
		name: "copy-static",
		setup(build) { build.onEnd(copyStatic); },
	}],
});

if (prod) {
	await context.rebuild();
	process.exit(0);
} else {
	await context.watch();
}
