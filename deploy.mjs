// Copies the built plugin into a vault's plugin folder. Never touches data.json.
// Target: the first argument, else the path in a local `.deploy-target` file (gitignored).
import { copyFileSync, existsSync, mkdirSync, readFileSync } from "fs";
import { resolve } from "path";

const saved = existsSync(".deploy-target") ? readFileSync(".deploy-target", "utf8").trim() : "";
const where = process.argv[2] ?? saved;
if (!where) {
	console.error("No target. Run `node deploy.mjs /path/to/vault/.obsidian/plugins/zen-banner`,\nor put that path in a file named .deploy-target.");
	process.exit(1);
}

const target = resolve(where);
mkdirSync(target, { recursive: true });
for (const f of ["main.js", "manifest.json", "styles.css"]) {
	copyFileSync(`dist/zen-banner/${f}`, `${target}/${f}`);
}
console.log(`Zen Banner installed to ${target}`);
