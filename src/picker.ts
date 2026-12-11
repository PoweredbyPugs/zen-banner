import { App, Modal, TFile, normalizePath, setIcon } from "obsidian";
import type ZenBannerPlugin from "../main";
import { stopVideo } from "./banner";
import { VIDEO_EXTS, mediaKind } from "./metadata";

// ───────────────────────── thumbnails ─────────────────────────

type ThumbCallback = (url: string) => void;
interface ThumbJob { file: TFile; key: string; callbacks: Set<ThumbCallback>; started: boolean }

/**
 * Small in-memory thumbnails so the grid never holds full-size images.
 * Newest requests are served first, so whatever is on screen right now loads
 * before tiles that were scrolled past.
 */
export class Thumbs {
	private static readonly WIDTH = 420;
	private static readonly PARALLEL = 6;
	private static readonly LIMIT = 4000;

	private cache = new Map<string, string>();
	private pending = new Map<string, ThumbJob>();
	private queue: ThumbJob[] = [];
	private active = 0;

	constructor(private app: App) {}

	load(file: TFile, callback: ThumbCallback): () => void {
		const key = `${file.path}@${file.stat.mtime}`;
		const hit = this.cache.get(key);
		if (hit) {
			callback(hit);
			return () => {};
		}

		let job = this.pending.get(key);
		if (!job) {
			job = { file, key, callbacks: new Set(), started: false };
			this.pending.set(key, job);
			this.queue.push(job);
		}
		const current = job;
		current.callbacks.add(callback);
		this.pump();

		return () => {
			current.callbacks.delete(callback);
			if (!current.started && current.callbacks.size === 0) {
				this.pending.delete(key);
				this.queue.remove(current);
			}
		};
	}

	destroy(): void {
		for (const url of this.cache.values()) this.revoke(url);
		this.cache.clear();
		this.queue = [];
		this.pending.clear();
	}

	private pump(): void {
		while (this.active < Thumbs.PARALLEL && this.queue.length) {
			const job = this.queue.pop() as ThumbJob;
			job.started = true;
			this.active++;
			this.make(job.file)
				.then((url) => {
					this.remember(job.key, url);
					job.callbacks.forEach((cb) => cb(url));
				})
				.finally(() => {
					this.pending.delete(job.key);
					this.active--;
					this.pump();
				});
		}
	}

	private async make(file: TFile): Promise<string> {
		const direct = this.app.vault.getResourcePath(file);
		const ext = file.extension.toLowerCase();
		if (ext === "svg") return direct;
		if (VIDEO_EXTS.has(ext)) {
			// No still could be made: the tile falls back to showing the video's own first frame.
			try { return await this.videoFrame(direct); } catch { return direct; }
		}
		try {
			const data = await this.app.vault.readBinary(file);
			const blob = new Blob([data], { type: `image/${ext === "jpg" ? "jpeg" : ext}` });
			const bitmap = await createImageBitmap(blob, { resizeWidth: Thumbs.WIDTH, resizeQuality: "medium" });
			const canvas = document.createElement("canvas");
			canvas.width = bitmap.width;
			canvas.height = bitmap.height;
			canvas.getContext("2d")?.drawImage(bitmap, 0, 0);
			bitmap.close();
			const thumb = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/webp", 0.82));
			return thumb ? URL.createObjectURL(thumb) : direct;
		} catch {
			return direct;
		}
	}

	/** A still from early in the video, read straight from disk rather than loaded into memory. */
	private videoFrame(src: string): Promise<string> {
		const video = document.createElement("video");
		video.crossOrigin = "anonymous";
		video.muted = true;
		video.preload = "auto";
		let timer = 0;
		return new Promise<string>((resolve, reject) => {
			timer = window.setTimeout(() => reject(new Error("timeout")), 6000);
			video.onerror = () => reject(new Error("unreadable"));
			video.onloadeddata = () => {
				const length = isFinite(video.duration) ? video.duration : 0;
				video.currentTime = Math.max(0.05, Math.min(1, length / 4));
			};
			video.onseeked = () => {
				try {
					if (!video.videoWidth) throw new Error("no picture");
					const canvas = document.createElement("canvas");
					canvas.width = Math.min(Thumbs.WIDTH, video.videoWidth);
					canvas.height = Math.round(canvas.width * video.videoHeight / video.videoWidth);
					canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
					canvas.toBlob((blob) => {
						if (blob) resolve(URL.createObjectURL(blob));
						else reject(new Error("no still"));
					}, "image/webp", 0.82);
				} catch (error) {
					reject(error);
				}
			};
			video.src = src;
		}).finally(() => {
			window.clearTimeout(timer);
			video.onerror = video.onloadeddata = video.onseeked = null;
			stopVideo(video);
		});
	}

	private remember(key: string, url: string): void {
		this.cache.set(key, url);
		if (this.cache.size <= Thumbs.LIMIT) return;
		const oldest = this.cache.keys().next().value as string;
		this.revoke(this.cache.get(oldest));
		this.cache.delete(oldest);
	}

	private revoke(url: string | undefined): void {
		if (url && url.startsWith("blob:")) URL.revokeObjectURL(url);
	}
}

// ───────────────────────── virtual grid ─────────────────────────

type Dispose = (() => void) | void;

/**
 * One scrolling grid for any number of items. Every position is plain arithmetic;
 * only the rows near the viewport exist in the DOM.
 */
class VirtualGrid<T> {
	private static readonly MIN_TILE = 190;
	private static readonly GAP = 10;
	private static readonly RATIO = 16 / 9;

	private inner: HTMLElement;
	private items: T[] = [];
	private mounted = new Map<number, { el: HTMLElement; dispose: Dispose }>();
	private cols = 1;
	private tileW = 0;
	private tileH = 0;
	private frame = 0;
	private resizer: ResizeObserver;

	constructor(private scrollEl: HTMLElement, private renderTile: (item: T, el: HTMLElement) => Dispose) {
		this.inner = scrollEl.createDiv({ cls: "zen-picker-grid" });
		scrollEl.addEventListener("scroll", this.onScroll, { passive: true });
		this.resizer = new ResizeObserver(() => this.layout());
		this.resizer.observe(scrollEl);
	}

	setItems(items: T[]): void {
		this.unmountAll();
		this.items = items;
		this.scrollEl.scrollTop = 0;
		this.layout();
	}

	destroy(): void {
		this.scrollEl.removeEventListener("scroll", this.onScroll);
		this.resizer.disconnect();
		cancelAnimationFrame(this.frame);
		this.unmountAll();
	}

	private onScroll = (): void => {
		cancelAnimationFrame(this.frame);
		this.frame = requestAnimationFrame(() => this.paint());
	};

	private layout(): void {
		const width = this.inner.clientWidth;
		if (!width) return;
		const gap = VirtualGrid.GAP;
		const cols = Math.max(1, Math.floor((width + gap) / (VirtualGrid.MIN_TILE + gap)));
		const tileW = (width - gap * (cols - 1)) / cols;
		if (cols !== this.cols || Math.abs(tileW - this.tileW) > 0.5) {
			this.unmountAll();
			this.cols = cols;
			this.tileW = tileW;
			this.tileH = Math.round(tileW / VirtualGrid.RATIO);
		}
		const rows = Math.ceil(this.items.length / this.cols);
		this.inner.style.height = `${Math.max(0, rows * (this.tileH + gap) - gap)}px`;
		this.paint();
	}

	private paint(): void {
		if (!this.tileH) return;
		const gap = VirtualGrid.GAP;
		const rowH = this.tileH + gap;
		const top = this.scrollEl.scrollTop;
		const overscan = rowH * 2;
		const firstRow = Math.max(0, Math.floor((top - overscan) / rowH));
		const lastRow = Math.floor((top + this.scrollEl.clientHeight + overscan) / rowH);
		const start = firstRow * this.cols;
		const end = Math.min(this.items.length, (lastRow + 1) * this.cols);

		for (const [index, tile] of this.mounted) {
			if (index < start || index >= end) {
				if (tile.dispose) tile.dispose();
				tile.el.remove();
				this.mounted.delete(index);
			}
		}
		for (let i = start; i < end; i++) {
			if (this.mounted.has(i)) continue;
			const el = this.inner.createDiv({ cls: "zen-tile" });
			el.style.width = `${this.tileW}px`;
			el.style.height = `${this.tileH}px`;
			el.style.transform = `translate(${(i % this.cols) * (this.tileW + gap)}px, ${Math.floor(i / this.cols) * rowH}px)`;
			this.mounted.set(i, { el, dispose: this.renderTile(this.items[i], el) });
		}
	}

	private unmountAll(): void {
		for (const tile of this.mounted.values()) {
			if (tile.dispose) tile.dispose();
			tile.el.remove();
		}
		this.mounted.clear();
	}
}

// ───────────────────────── picker ─────────────────────────

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** Every image in the banner folder, in one searchable grid. */
export class ImagePicker extends Modal {
	private root: string;
	private images: TFile[] = [];
	private area = "root";
	private query = "";
	private shown: TFile[] = [];
	private grid: VirtualGrid<TFile> | null = null;
	private countEl: HTMLElement;
	private emptyEl: HTMLElement;
	private scrollEl: HTMLElement;

	constructor(
		app: App,
		private plugin: ZenBannerPlugin,
		private current: TFile | null,
		private onPick: (file: TFile) => void,
	) {
		super(app);
		const folder = normalizePath(plugin.settings.imageFolder.trim());
		this.root = folder === "/" || folder === "." ? "" : folder;
	}

	onOpen(): void {
		const { contentEl, modalEl } = this;
		modalEl.addClass("zen-picker");
		contentEl.empty();

		// The vault's file index is already in memory, so finding every image is one
		// pass over it with no disk access.
		this.images = this.app.vault.getFiles().filter((f) => mediaKind(f.extension) !== null);

		const bar = contentEl.createDiv({ cls: "zen-picker-bar" });
		const search = bar.createEl("input", {
			cls: "zen-picker-search",
			attr: { type: "search", placeholder: "Search images…", spellcheck: "false" },
		});
		const scopeSelect = bar.createEl("select", { cls: "dropdown" });
		const sortSelect = bar.createEl("select", { cls: "dropdown" });
		this.countEl = bar.createSpan({ cls: "zen-picker-count" });

		const inRoot = this.inRoot();
		scopeSelect.createEl("option", { value: "root", text: this.root || "Entire vault" });
		if (this.plugin.settings.recursive) {
			const prefix = this.root ? this.root + "/" : "";
			const folders = new Set<string>();
			for (const f of inRoot) {
				const dir = f.parent?.path ?? "";
				if (dir && dir !== "/" && dir !== this.root) folders.add(dir);
			}
			for (const dir of Array.from(folders).sort(byName.compare)) {
				scopeSelect.createEl("option", { value: `dir:${dir}`, text: "  " + dir.slice(prefix.length) });
			}
		}
		if (this.root) scopeSelect.createEl("option", { value: "vault", text: "Entire vault" });

		sortSelect.createEl("option", { value: "name", text: "Name" });
		sortSelect.createEl("option", { value: "recent", text: "Newest" });
		sortSelect.value = this.plugin.settings.pickerSort;

		const scroll = this.scrollEl = contentEl.createDiv({ cls: "zen-picker-scroll" });
		this.emptyEl = contentEl.createDiv({ cls: "zen-picker-empty" });
		this.grid = new VirtualGrid<TFile>(scroll, (file, el) => this.renderTile(file, el));

		search.addEventListener("input", () => {
			this.query = search.value;
			this.update();
		});
		search.addEventListener("keydown", (e) => {
			if (e.key === "Enter" && this.shown.length) {
				e.preventDefault();
				this.pick(this.shown[0]);
			}
		});
		scopeSelect.addEventListener("change", () => {
			this.area = scopeSelect.value;
			this.update();
		});
		sortSelect.addEventListener("change", () => {
			this.plugin.settings.pickerSort = sortSelect.value === "recent" ? "recent" : "name";
			void this.plugin.saveData(this.plugin.settings);
			this.update();
		});

		this.update();
		search.focus();
	}

	onClose(): void {
		this.grid?.destroy();
		this.grid = null;
		this.contentEl.empty();
	}

	private inRoot(): TFile[] {
		if (!this.root) return this.images;
		if (this.plugin.settings.recursive) {
			const prefix = this.root + "/";
			return this.images.filter((f) => f.path.startsWith(prefix));
		}
		return this.images.filter((f) => f.parent?.path === this.root);
	}

	private update(): void {
		let list: TFile[];
		if (this.area === "vault") list = this.images;
		else if (this.area.startsWith("dir:")) {
			const dir = this.area.slice(4);
			list = this.images.filter((f) => f.parent?.path === dir);
		} else list = this.inRoot();

		const tokens = this.query.toLowerCase().split(/\s+/).filter(Boolean);
		if (tokens.length) {
			list = list.filter((f) => {
				const path = f.path.toLowerCase();
				return tokens.every((t) => path.includes(t));
			});
		}

		list = list.slice();
		if (this.plugin.settings.pickerSort === "recent") list.sort((a, b) => b.stat.mtime - a.stat.mtime);
		else list.sort((a, b) => byName.compare(a.basename, b.basename));

		this.shown = list;
		this.countEl.setText(`${list.length} ${list.length === 1 ? "image" : "images"}`);
		this.emptyEl.setText(list.length ? "" : tokens.length
			? "Nothing matches that search."
			: `No images in ${this.area === "root" && this.root ? `“${this.root}”` : "this folder"}. You can change the image folder in Zen Banner's settings.`);
		this.emptyEl.toggle(list.length === 0);
		this.scrollEl.toggle(list.length > 0);
		this.grid?.setItems(list);
	}

	private renderTile(file: TFile, el: HTMLElement): () => void {
		el.setAttr("aria-label", file.path);
		el.toggleClass("is-current", file === this.current);
		const img = el.createEl("img", { attr: { alt: "", draggable: "false", decoding: "async" } });
		el.createDiv({ cls: "zen-tile-name", text: file.basename });
		el.addEventListener("click", () => this.pick(file));
		img.onload = () => img.addClass("is-ready");

		// Anything that moves gets a play badge.
		const ext = file.extension.toLowerCase();
		const isVideo = VIDEO_EXTS.has(ext);
		if (isVideo || ext === "gif") {
			const badge = el.createDiv({ cls: "zen-tile-badge" });
			setIcon(badge.createSpan({ cls: "zen-tile-badge-icon" }), "play");
			badge.createSpan({ text: isVideo ? "Video" : "GIF" });
		}

		let video: HTMLVideoElement | null = null;
		const cancel = this.plugin.thumbs.load(file, (url) => {
			if (!isVideo || url.startsWith("blob:")) {
				img.src = url;
				return;
			}
			// No still: let the tile show the file's own first frame.
			const v = video = createEl("video", { attr: { draggable: "false", playsinline: "" } });
			v.muted = true;
			v.preload = "metadata";
			v.onloadeddata = () => v.addClass("is-ready");
			v.src = `${url}#t=0.5`;
			img.replaceWith(v);
		});
		return () => {
			cancel();
			stopVideo(video);
		};
	}

	private pick(file: TFile): void {
		this.close();
		this.onPick(file);
	}
}
