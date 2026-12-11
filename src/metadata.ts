import { App, TFile, normalizePath } from "obsidian";
import type { ZenBannerSettings } from "./settings";

export type NumProp = "x" | "y" | "height" | "start" | "zoom" | "fade" | "transparency" | "radius";
export type Prop = "image" | NumProp;
export type Where = "frontmatter" | "inline";
export type Values = Record<NumProp, number>;
export type Changes = Partial<Record<Prop, string | number | null>>;

export const NUM_PROPS: NumProp[] = ["x", "y", "height", "start", "zoom", "fade", "transparency", "radius"];
export const PROPS: Prop[] = ["image", ...NUM_PROPS];

export const RANGE: Record<NumProp, { min: number; max: number }> = {
	x: { min: 0, max: 100 },
	y: { min: 0, max: 100 },
	height: { min: 80, max: 800 },
	start: { min: 0, max: 800 },
	zoom: { min: 100, max: 300 },
	fade: { min: 0, max: 100 },
	transparency: { min: 0, max: 100 },
	radius: { min: 0, max: 48 },
};

export const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "webp", "gif", "avif", "bmp", "svg"]);
export const VIDEO_EXTS = new Set(["mp4", "webm", "m4v", "mov", "ogv"]);

export type MediaKind = "image" | "video";

/** What a file extension can be shown as, or null if it can't be a banner. */
export function mediaKind(ext: string): MediaKind | null {
	const e = ext.toLowerCase();
	return VIDEO_EXTS.has(e) ? "video" : IMAGE_EXTS.has(e) ? "image" : null;
}

/** Pixel Banner's name for the content offset; read so old notes keep working. */
const LEGACY_START = "content-start";

export interface Banner {
	/** What the note points at, whether or not it resolved. */
	target: string | null;
	file: TFile | null;
	src: string | null;
	kind: MediaKind;
	values: Values;
	where: Partial<Record<Prop, Where>>;
}

/** `banner` → `banner`, `banner-y`, `banner-height`, … */
export function keyFor(base: string, prop: Prop): string {
	return prop === "image" ? base : `${base}-${prop}`;
}

export function clamp(prop: NumProp, n: number): number {
	const { min, max } = RANGE[prop];
	return Math.min(max, Math.max(min, n));
}

// ───────────────────────── inline fields ─────────────────────────

// [ \t]* rather than \s*: \s crosses newlines and bleeds an empty field into the next line.
const INLINE_RE = /^([ \t]*(?:>[ \t]*)*(?:[-*+][ \t]+)?)([^:\n]+?)::[ \t]*(.*)$/;
const FENCE_RE = /^[ \t]*(`{3,}|~{3,})[ \t]*(.*)$/;
/** Admonition blocks (```ad-note …) hold note text, not code, so fields inside them count. */
const PROSE_FENCE_RE = /^ad-/i;

interface Fence { char: string; len: number; prose: boolean }

interface InlineHit { line: number; value: string }

function bodyStartLine(lines: string[]): number {
	if (lines.length === 0 || lines[0].trim() !== "---") return 0;
	for (let i = 1; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "---" || t === "...") return i + 1;
	}
	return 0;
}

function scanInline(lines: string[], from: number, base: string): Partial<Record<Prop, InlineHit>> {
	const wanted = new Map<string, Prop>();
	for (const p of PROPS) wanted.set(keyFor(base, p).toLowerCase(), p);

	const hits: Partial<Record<Prop, InlineHit>> = {};
	// Open fences, outermost first. Fields are read at the top level and inside
	// admonition blocks; real code blocks (and ones nested in an admonition) are skipped.
	const open: Fence[] = [];
	for (let i = from; i < lines.length; i++) {
		const line = lines[i];
		const f = FENCE_RE.exec(line);
		if (f) {
			const char = f[1][0];
			const len = f[1].length;
			const info = f[2].trim();
			const top = open[open.length - 1];
			if (!top) {
				open.push({ char, len, prose: PROSE_FENCE_RE.test(info) });
			} else if (char === top.char && len >= top.len && !info) {
				open.pop();
			} else if (top.prose) {
				open.push({ char, len, prose: PROSE_FENCE_RE.test(info) });
			}
			continue;
		}
		if (open.length && !open[open.length - 1].prose) continue;
		if (line.indexOf("::") === -1) continue;
		const m = INLINE_RE.exec(line);
		if (!m) continue;
		const prop = wanted.get(m[2].trim().toLowerCase());
		if (prop && !hits[prop]) hits[prop] = { line: i, value: m[3].trim() };
	}
	return hits;
}

export function readInline(content: string, base: string): Partial<Record<Prop, string>> {
	const out: Partial<Record<Prop, string>> = {};
	if (!base || content.toLowerCase().indexOf(base.toLowerCase() + "::") === -1
		&& content.toLowerCase().indexOf(base.toLowerCase() + "-") === -1) return out;
	const lines = content.split(/\r?\n/);
	const hits = scanInline(lines, bodyStartLine(lines), base);
	for (const p of PROPS) {
		const h = hits[p];
		if (h) out[p] = h.value;
	}
	return out;
}

/** Sets (string) or removes (null) inline fields, returning the new note text. */
export function writeInline(content: string, base: string, changes: Partial<Record<Prop, string | null>>): string {
	const eol = content.indexOf("\r\n") !== -1 ? "\r\n" : "\n";
	const lines = content.split(/\r?\n/);
	const from = bodyStartLine(lines);
	const hits = scanInline(lines, from, base);

	const remove = new Set<number>();
	const add: string[] = [];
	let touched = false;

	for (const prop of PROPS) {
		if (!(prop in changes)) continue;
		const v = changes[prop];
		const hit = hits[prop];
		if (hit) {
			if (v == null) {
				remove.add(hit.line);
			} else {
				const m = INLINE_RE.exec(lines[hit.line]);
				if (m) lines[hit.line] = `${m[1]}${m[2]}:: ${v}`;
			}
			touched = true;
		} else if (v != null) {
			add.push(`${keyFor(base, prop)}:: ${v}`);
			touched = true;
		}
	}
	if (!touched) return content;

	// New fields go right under the existing banner fields, else at the top of the body.
	let at = from;
	let prefix = "";
	let anchored = false;
	for (const p of PROPS) {
		const h = hits[p];
		if (!h || remove.has(h.line)) continue;
		if (h.line + 1 > at || !anchored) {
			at = Math.max(at, h.line + 1);
			prefix = INLINE_RE.exec(lines[h.line])?.[1] ?? "";
		}
		anchored = true;
	}
	const added = add.map((l) => prefix + l);
	if (added.length && !anchored && lines[at] !== undefined && lines[at].trim() !== "") added.push("");

	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (i === at) out.push(...added);
		if (!remove.has(i)) out.push(lines[i]);
	}
	if (at >= lines.length) out.push(...added);
	return out.join(eol);
}

// ───────────────────────── resolving ─────────────────────────

function hasValue(v: unknown): boolean {
	return v !== undefined && v !== null && v !== "";
}

/** Pulls a link target out of `[[a.png]]`, `![[a.png|x]]`, `![](a.png)`, a bare path or a URL. */
export function linkTarget(raw: unknown): string | null {
	// Unquoted `banner: [[a.png]]` in YAML parses as a nested array.
	while (Array.isArray(raw)) raw = raw[0];
	if (typeof raw !== "string") return null;
	let s = raw.trim().replace(/^["']|["']$/g, "").trim();
	if (!s) return null;

	const wiki = /!?\[\[([^\]|#]+)(?:[#|][^\]]*)?\]\]/.exec(s);
	if (wiki) return wiki[1].trim();

	const md = /!?\[[^\]]*\]\(([^)]+)\)/.exec(s);
	if (md) {
		s = md[1].trim().replace(/^<|>$/g, "");
		try { s = decodeURI(s); } catch { /* keep as written */ }
	}
	return s;
}

export class Store {
	constructor(private app: App, private settings: () => ZenBannerSettings) {}

	/** Everything Zen Banner knows about a note: frontmatter first, then inline fields, then defaults. */
	read(file: TFile, content: string | null): Banner {
		const s = this.settings();
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};
		const inline = content ? readInline(content, s.inlineKey) : {};
		const where: Partial<Record<Prop, Where>> = {};

		const pick = (prop: Prop): unknown => {
			const v = fm[keyFor(s.propertyKey, prop)];
			if (hasValue(v)) { where[prop] = "frontmatter"; return v; }
			if (hasValue(inline[prop])) { where[prop] = "inline"; return inline[prop]; }
			if (prop === "start" && hasValue(fm[LEGACY_START])) { where[prop] = "frontmatter"; return fm[LEGACY_START]; }
			return undefined;
		};

		const target = linkTarget(pick("image"));
		const values = {} as Values;
		for (const prop of NUM_PROPS) {
			const raw = pick(prop);
			let n = typeof raw === "number" ? raw : parseFloat(String(raw));
			if (!isFinite(n)) n = s.defaults[prop];
			if (prop === "fade") n = Math.abs(n); // Pixel Banner stored fade as a negative
			values[prop] = clamp(prop, n);
		}

		let imageFile: TFile | null = null;
		let src: string | null = null;
		let kind: MediaKind = "image";
		if (target) {
			if (/^https?:\/\//i.test(target)) {
				src = target;
				const ext = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(target)?.[1] ?? "";
				kind = mediaKind(ext) ?? "image";
			} else {
				const hit = this.app.metadataCache.getFirstLinkpathDest(target, file.path)
					?? this.app.vault.getAbstractFileByPath(normalizePath(target));
				const found = hit instanceof TFile ? mediaKind(hit.extension) : null;
				if (hit instanceof TFile && found) {
					imageFile = hit;
					kind = found;
					src = this.app.vault.getResourcePath(hit);
				}
			}
		}
		return { target, file: imageFile, src, kind, values, where };
	}

	/**
	 * Writes changes where each value already lives. New values follow the image;
	 * a brand-new banner follows the "save new banners as" setting. null removes.
	 */
	async write(file: TFile, content: string, changes: Changes): Promise<void> {
		const s = this.settings();
		const current = this.read(file, content);
		const home: Where = current.where.image ?? s.saveTo;
		const cachedFm = this.app.metadataCache.getFileCache(file)?.frontmatter ?? {};

		const fmSet: Array<[Prop, string | number]> = [];
		const fmDelete: Prop[] = [];
		const inlineChanges: Partial<Record<Prop, string | null>> = {};

		for (const prop of PROPS) {
			if (!(prop in changes)) continue;
			const v = changes[prop];
			if (v === null || v === undefined) {
				fmDelete.push(prop);
				inlineChanges[prop] = null;
			} else if ((current.where[prop] ?? home) === "frontmatter") {
				fmSet.push([prop, v]);
			} else {
				inlineChanges[prop] = String(v);
			}
		}

		const fmHasKey = fmDelete.some((p) =>
			keyFor(s.propertyKey, p) in cachedFm || (p === "start" && LEGACY_START in cachedFm));
		if (fmSet.length || fmHasKey) {
			await this.app.fileManager.processFrontMatter(file, (fm) => {
				for (const [prop, v] of fmSet) {
					fm[keyFor(s.propertyKey, prop)] = v;
					if (prop === "start") delete fm[LEGACY_START];
				}
				for (const prop of fmDelete) {
					delete fm[keyFor(s.propertyKey, prop)];
					if (prop === "start") delete fm[LEGACY_START];
				}
			});
		}

		if (Object.keys(inlineChanges).length) {
			await this.app.vault.process(file, (data) => writeInline(data, s.inlineKey, inlineChanges));
		}
	}
}
