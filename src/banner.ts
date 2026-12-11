import { MarkdownView } from "obsidian";
import type ZenBannerPlugin from "../main";
import type { MediaKind, Values } from "./metadata";

const VARS = ["height", "start", "x", "y", "zoom", "mask", "opacity", "radius", "gap"].map((v) => `--zen-banner-${v}`);

/** How hard the fade bows toward transparent at 100%. 1 would be a straight ramp. */
const FADE_POWER_AT_MAX = 3;
const FADE_STOPS = 12;

/**
 * The mask that melts the banner into the note. The fade covers the bottom `fade`%
 * of the banner, and the larger it is the more the curve bows: around the default
 * it is close to a straight ramp, at 100 the image is mostly gone by the halfway line.
 */
function fadeMask(fade: number): string {
	const f = Math.min(1, Math.max(0, fade / 100));
	if (f === 0) return "none";
	const from = (1 - f) * 100;
	const power = 1 + (FADE_POWER_AT_MAX - 1) * f * f * f;
	const stops = [`#000 ${from.toFixed(2)}%`];
	for (let i = 1; i <= FADE_STOPS; i++) {
		const u = i / FADE_STOPS;
		const alpha = Math.pow(1 - u, power);
		stops.push(`rgba(0, 0, 0, ${alpha.toFixed(4)}) ${(from + u * f * 100).toFixed(2)}%`);
	}
	return `linear-gradient(to bottom, ${stops.join(", ")})`;
}

/** Lets go of a video's decoder and file handle before the element is dropped. */
export function stopVideo(el: HTMLElement | null): void {
	if (!el || el.tagName !== "VIDEO") return;
	const video = el as HTMLVideoElement;
	video.pause();
	video.removeAttribute("src");
	video.load();
}

/**
 * Draws the banner. It lives as a direct child of each view's scroller
 * (`.cm-scroller` in the editor, `.markdown-preview-view` in reading view), so it
 * scrolls with the note but sits outside the sizers whose children Obsidian rebuilds.
 */
export class BannerManager {
	private overrides = new Map<string, { values: Partial<Values>; gen: number }>();
	private observers = new Map<HTMLElement, MutationObserver>();

	constructor(private plugin: ZenBannerPlugin) {}

	refreshAll(): void {
		this.plugin.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView) this.refresh(leaf.view);
		});
		for (const [host, observer] of this.observers) {
			if (!host.isConnected) {
				observer.disconnect();
				this.observers.delete(host);
			}
		}
	}

	refreshFile(path: string): void {
		this.plugin.app.workspace.iterateAllLeaves((leaf) => {
			if (leaf.view instanceof MarkdownView && leaf.view.file?.path === path) this.refresh(leaf.view);
		});
	}

	/** `data` is the note text when the caller already has it (a note being loaded). */
	refresh(view: MarkdownView, data?: string): void {
		const file = view.file;
		const banner = file ? this.plugin.store.read(file, data ?? view.getViewData()) : null;
		const src = banner?.src ?? null;
		const values = banner && file
			? { ...banner.values, ...this.overrides.get(file.path)?.values }
			: null;

		const content = view.contentEl;
		const hosts = [
			content.querySelector<HTMLElement>(":scope > .markdown-source-view .cm-scroller"),
			content.querySelector<HTMLElement>(":scope > .markdown-reading-view > .markdown-preview-view"),
		];
		for (const host of hosts) {
			if (host) this.apply(host, src, banner?.kind ?? "image", values, view);
		}
	}

	/** Live values from the panel, shown before they are saved to the note. */
	setOverride(path: string, values: Partial<Values>): void {
		const gen = (this.overrides.get(path)?.gen ?? 0) + 1;
		this.overrides.set(path, { values: { ...values }, gen });
		this.refreshFile(path);
	}

	/** Drops the override once the saved values have had time to reach the metadata cache. */
	releaseOverride(path: string): void {
		const gen = this.overrides.get(path)?.gen;
		if (gen === undefined) return;
		window.setTimeout(() => {
			if (this.overrides.get(path)?.gen !== gen) return;
			this.overrides.delete(path);
			this.refreshFile(path);
		}, 1500);
	}

	destroy(): void {
		for (const [host, observer] of this.observers) {
			observer.disconnect();
			this.clear(host);
		}
		this.observers.clear();
		this.overrides.clear();
		document.querySelectorAll<HTMLElement>(".zen-banner").forEach((el) => {
			stopVideo(el.querySelector<HTMLElement>(":scope > video"));
			el.remove();
		});
	}

	private apply(host: HTMLElement, src: string | null, kind: MediaKind, values: Values | null, view: MarkdownView): void {
		if (!src || !values) {
			this.clear(host);
			return;
		}

		let el = host.querySelector<HTMLElement>(":scope > .zen-banner");
		if (!el) el = host.createDiv({ cls: "zen-banner" });
		// First child, so the editor's selection layer still paints above the image.
		if (host.firstElementChild !== el) host.prepend(el);

		// tagName rather than instanceof: notes in pop-out windows have their own globals.
		let media = el.querySelector<HTMLElement>(":scope > img, :scope > video");
		if (media && (media.tagName === "VIDEO") !== (kind === "video")) {
			stopVideo(media);
			media.remove();
			media = null;
		}
		if (!media) {
			media = kind === "video"
				? el.createEl("video", { attr: { draggable: "false", playsinline: "", disablepictureinpicture: "" } })
				: el.createEl("img", { attr: { alt: "", draggable: "false", decoding: "async" } });
		}
		if (media.dataset.src !== src) {
			const m = media;
			m.dataset.src = src;
			m.addClass("is-loading");
			const done = () => m.removeClass("is-loading");
			m.onerror = done;
			if (kind === "video") {
				const video = m as HTMLVideoElement;
				video.muted = true;
				video.loop = true;
				video.autoplay = true;
				video.preload = "auto";
				video.onloadeddata = done;
				video.src = src;
				void video.play().catch(() => { /* autoplay refused: the first frame still shows */ });
			} else {
				m.onload = done;
				(m as HTMLImageElement).src = src;
			}
		}

		host.addClass("zen-banner-host");
		const set = (name: string, value: string) => host.style.setProperty(`--zen-banner-${name}`, value);
		set("height", `${values.height}px`);
		set("start", `${values.start}px`);
		set("x", `${values.x}%`);
		set("y", `${values.y}%`);
		set("zoom", String(values.zoom / 100));
		set("mask", fadeMask(values.fade));
		set("opacity", String(1 - values.transparency / 100));
		set("radius", `${values.radius}px`);
		set("gap", `${this.plugin.settings.gap}px`);

		this.watch(host, view);
	}

	private clear(host: HTMLElement): void {
		stopVideo(host.querySelector<HTMLElement>(":scope > .zen-banner > video"));
		host.querySelector(":scope > .zen-banner")?.remove();
		host.removeClass("zen-banner-host");
		for (const v of VARS) host.style.removeProperty(v);
	}

	/** Puts the banner back if something strips it from the scroller. */
	private watch(host: HTMLElement, view: MarkdownView): void {
		if (this.observers.has(host)) return;
		const observer = new MutationObserver(() => {
			if (host.isConnected && host.hasClass("zen-banner-host") && !host.querySelector(":scope > .zen-banner")) {
				this.refresh(view);
			}
		});
		observer.observe(host, { childList: true });
		this.observers.set(host, observer);
	}
}
