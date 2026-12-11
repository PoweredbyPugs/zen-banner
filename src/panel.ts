import { ItemView, MarkdownView, TFile, WorkspaceLeaf, setIcon } from "obsidian";
import { stopVideo } from "./banner";
import type ZenBannerPlugin from "../main";
import { Banner, Changes, NUM_PROPS, NumProp, RANGE, Values, clamp, keyFor } from "./metadata";

export const PANEL_VIEW = "zen-banner-panel";

const SLIDERS: Array<{ prop: NumProp; label: string; unit: string }> = [
	{ prop: "height", label: "Height", unit: "px" },
	{ prop: "start", label: "Content start", unit: "px" },
	{ prop: "zoom", label: "Zoom", unit: "%" },
	{ prop: "fade", label: "Fade", unit: "%" },
	{ prop: "transparency", label: "Transparency", unit: "%" },
	{ prop: "radius", label: "Corners", unit: "px" },
];

/** A dockable panel that adjusts the banner of the note you are looking at, live. */
export class BannerPanel extends ItemView {
	private file: TFile | null = null;
	private values: Values;
	private dirty = new Set<NumProp>();
	private dragging = false;
	private saveTimer: number | null = null;
	private built: { path: string; src: string } | null = null;
	private inputs = new Map<NumProp, { range: HTMLInputElement; value: HTMLElement }>();
	private dotEl: HTMLElement | null = null;
	private whereEl: HTMLElement | null = null;

	constructor(leaf: WorkspaceLeaf, private plugin: ZenBannerPlugin) {
		super(leaf);
		this.values = { ...plugin.settings.defaults };
	}

	getViewType(): string { return PANEL_VIEW; }
	getDisplayText(): string { return "Banner"; }
	getIcon(): string { return "image"; }

	async onOpen(): Promise<void> {
		this.contentEl.addClass("zen-panel");
		const { workspace, metadataCache, vault } = this.app;

		this.registerEvent(workspace.on("active-leaf-change", (leaf) => {
			if (leaf?.view instanceof MarkdownView) void this.setFile(leaf.view.file);
		}));
		this.registerEvent(workspace.on("file-open", (file) => {
			if (file && file.extension === "md") void this.setFile(file);
		}));
		this.registerEvent(metadataCache.on("changed", (file) => {
			if (file === this.file) void this.sync();
		}));
		this.registerEvent(vault.on("delete", (file) => {
			if (file === this.file) {
				this.dirty.clear();
				this.file = null;
				void this.sync();
			}
		}));

		const active = workspace.getActiveFile();
		this.file = active && active.extension === "md" ? active : null;
		await this.sync();
	}

	async onClose(): Promise<void> {
		this.dropVideo();
		await this.flush();
	}

	private dropVideo(): void {
		stopVideo(this.contentEl.querySelector<HTMLElement>(".zen-panel-pad > video"));
	}

	private async setFile(file: TFile | null): Promise<void> {
		if (file === this.file) return;
		await this.flush();
		this.file = file;
		await this.sync();
	}

	/** Re-reads the note and brings the panel in line with it. */
	async sync(): Promise<void> {
		if (this.dirty.size || this.dragging) return;
		const file = this.file;
		if (!file) {
			this.renderEmpty("Open a note to adjust its banner.", null);
			return;
		}
		const content = await this.plugin.contentOf(file);
		if (this.file !== file || this.dirty.size || this.dragging) return;

		const banner = this.plugin.store.read(file, content);
		if (!banner.src) {
			this.renderEmpty(banner.target ? `Can't find “${banner.target}”.` : "This note has no banner yet.", file);
			return;
		}
		this.values = { ...banner.values };
		if (!this.built || this.built.path !== file.path || this.built.src !== banner.src) this.build(file, banner);
		this.paintValues();
		this.paintWhere(banner);
	}

	// ───────────────────────── rendering ─────────────────────────

	private renderEmpty(message: string, file: TFile | null): void {
		this.built = null;
		this.inputs.clear();
		this.dotEl = this.whereEl = null;
		const el = this.contentEl;
		this.dropVideo();
		el.empty();
		const box = el.createDiv({ cls: "zen-panel-empty" });
		setIcon(box.createDiv({ cls: "zen-panel-empty-icon" }), "image");
		box.createDiv({ cls: "zen-panel-empty-text", text: message });
		if (file) {
			const button = box.createEl("button", { cls: "mod-cta", text: "Choose image" });
			button.addEventListener("click", () => this.plugin.pickImage(file));
		}
	}

	private build(file: TFile, banner: Banner): void {
		this.built = { path: file.path, src: banner.src ?? "" };
		this.inputs.clear();
		const el = this.contentEl;
		this.dropVideo();
		el.empty();

		// Focal point: drag anywhere on the image.
		const pad = el.createDiv({ cls: "zen-panel-pad", attr: { "aria-label": "Drag to set the focal point" } });
		let img: HTMLElement;
		if (banner.kind === "video") {
			const video = pad.createEl("video", { attr: { draggable: "false", playsinline: "" } });
			video.muted = true;
			video.loop = true;
			video.autoplay = true;
			video.src = banner.src ?? "";
			img = video;
		} else {
			img = pad.createEl("img", { attr: { src: banner.src ?? "", alt: "", draggable: "false" } });
		}
		this.dotEl = pad.createDiv({ cls: "zen-panel-dot" });
		const aim = (e: PointerEvent) => {
			const r = img.getBoundingClientRect();
			if (!r.width || !r.height) return;
			this.touch({
				x: Math.round(((e.clientX - r.left) / r.width) * 100),
				y: Math.round(((e.clientY - r.top) / r.height) * 100),
			});
		};
		pad.addEventListener("pointerdown", (e) => {
			if (e.button !== 0) return;
			pad.setPointerCapture(e.pointerId);
			this.dragging = true;
			aim(e);
		});
		pad.addEventListener("pointermove", (e) => { if (this.dragging) aim(e); });
		const release = () => { this.dragging = false; };
		pad.addEventListener("pointerup", release);
		pad.addEventListener("pointercancel", release);

		const head = el.createDiv({ cls: "zen-panel-head" });
		head.createDiv({ cls: "zen-panel-name", text: banner.file?.basename ?? banner.target ?? "" });
		const change = head.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Change image" } });
		setIcon(change, "images");
		change.addEventListener("click", () => this.plugin.pickImage(file));

		const rows = el.createDiv({ cls: "zen-panel-rows" });
		for (const { prop, label, unit } of SLIDERS) {
			const row = rows.createDiv({ cls: "zen-panel-row" });
			const top = row.createDiv({ cls: "zen-panel-row-top" });
			const name = top.createSpan({ cls: "zen-panel-label", text: label, attr: { "aria-label": "Double-click to reset" } });
			const value = top.createSpan({ cls: "zen-panel-value" });
			value.dataset.unit = unit;
			const range = row.createEl("input", {
				cls: "slider",
				attr: { type: "range", min: RANGE[prop].min, max: RANGE[prop].max, step: 1 },
			});
			range.addEventListener("input", () => this.touch({ [prop]: Number(range.value) }));
			name.addEventListener("dblclick", () => void this.reset([prop]));
			this.inputs.set(prop, { range, value });
		}

		const foot = el.createDiv({ cls: "zen-panel-foot" });
		const reset = foot.createEl("button", { text: "Reset" });
		reset.addEventListener("click", () => void this.reset(NUM_PROPS));
		const remove = foot.createEl("button", { cls: "mod-warning", text: "Remove banner" });
		remove.addEventListener("click", async () => {
			this.dirty.clear();
			await this.plugin.removeBanner(file);
			await this.sync();
		});
		this.whereEl = el.createDiv({ cls: "zen-panel-where" });
	}

	private paintValues(): void {
		for (const [prop, { range, value }] of this.inputs) {
			const v = Math.round(this.values[prop]);
			if (range.value !== String(v)) range.value = String(v);
			value.setText(`${v}${value.dataset.unit ?? ""}`);
		}
		if (this.dotEl) {
			this.dotEl.style.left = `${this.values.x}%`;
			this.dotEl.style.top = `${this.values.y}%`;
		}
	}

	private paintWhere(banner: Banner): void {
		if (!this.whereEl) return;
		const s = this.plugin.settings;
		this.whereEl.setText(banner.where.image === "inline"
			? `Saved inline as ${keyFor(s.inlineKey, "image")}::`
			: `Saved in properties as ${keyFor(s.propertyKey, "image")}`);
	}

	// ───────────────────────── editing ─────────────────────────

	/** Shows a change on the note immediately and saves it a moment later. */
	private touch(changes: Partial<Values>): void {
		const file = this.file;
		if (!file) return;
		for (const prop of NUM_PROPS) {
			const v = changes[prop];
			if (v === undefined) continue;
			this.values[prop] = clamp(prop, v);
			this.dirty.add(prop);
		}
		this.paintValues();
		this.plugin.banners.setOverride(file.path, this.values);
		if (this.saveTimer !== null) window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => void this.flush(), 400);
	}

	private async flush(): Promise<void> {
		if (this.saveTimer !== null) {
			window.clearTimeout(this.saveTimer);
			this.saveTimer = null;
		}
		const file = this.file;
		if (!file || !this.dirty.size) return;
		const changes: Changes = {};
		for (const prop of this.dirty) changes[prop] = Math.round(this.values[prop]);
		this.dirty.clear();
		try {
			await this.plugin.write(file, changes);
		} finally {
			this.plugin.banners.releaseOverride(file.path);
		}
	}

	/** Removes the saved values so the note falls back to the defaults in settings. */
	private async reset(props: NumProp[]): Promise<void> {
		const file = this.file;
		if (!file) return;
		await this.flush();
		const changes: Changes = {};
		for (const prop of props) {
			changes[prop] = null;
			this.values[prop] = this.plugin.settings.defaults[prop];
		}
		this.paintValues();
		this.plugin.banners.setOverride(file.path, this.values);
		try {
			await this.plugin.write(file, changes);
		} finally {
			this.plugin.banners.releaseOverride(file.path);
		}
	}
}
