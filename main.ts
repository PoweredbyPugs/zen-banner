import { MarkdownView, Notice, Plugin, TFile, debounce } from "obsidian";
import { BannerManager } from "./src/banner";
import { Changes, PROPS, Store } from "./src/metadata";
import { BannerPanel, PANEL_VIEW } from "./src/panel";
import { ImagePicker, Thumbs } from "./src/picker";
import { ZenBannerSettingTab, ZenBannerSettings, normalizeSettings } from "./src/settings";

export default class ZenBannerPlugin extends Plugin {
	settings: ZenBannerSettings;
	store: Store;
	banners: BannerManager;
	thumbs: Thumbs;

	async onload(): Promise<void> {
		this.settings = normalizeSettings(await this.loadData());
		this.store = new Store(this.app, () => this.settings);
		this.banners = new BannerManager(this);
		this.thumbs = new Thumbs(this.app);

		this.registerView(PANEL_VIEW, (leaf) => new BannerPanel(leaf, this));
		this.addSettingTab(new ZenBannerSettingTab(this.app, this));

		this.addCommand({
			id: "choose-image",
			name: "Choose banner image",
			checkCallback: (checking) => this.withNote(checking, (file) => this.pickImage(file)),
		});
		this.addCommand({
			id: "open-panel",
			name: "Open banner panel",
			callback: () => void this.openPanel(),
		});
		this.addCommand({
			id: "remove-banner",
			name: "Remove banner",
			checkCallback: (checking) => this.withNote(checking, (file) => void this.removeBanner(file)),
		});

		this.registerEvent(this.app.workspace.on("file-menu", (menu, file) => {
			if (!(file instanceof TFile) || file.extension !== "md") return;
			menu.addItem((item) => item
				.setTitle("Choose banner image")
				.setIcon("image")
				.onClick(() => this.pickImage(file)));
		}));

		const { workspace, metadataCache, vault } = this.app;
		const soon = debounce(() => this.banners.refreshAll(), 40);
		const typing = debounce((view: unknown) => {
			if (view instanceof MarkdownView) this.banners.refresh(view);
		}, 350, true);

		this.registerEvent(workspace.on("layout-change", soon));
		this.registerEvent(workspace.on("active-leaf-change", soon));
		this.registerEvent(workspace.on("file-open", soon));
		this.registerEvent(workspace.on("editor-change", (_editor, info) => typing(info)));
		this.registerEvent(metadataCache.on("changed", (file) => this.banners.refreshFile(file.path)));
		this.registerEvent(metadataCache.on("resolved", soon));
		this.registerEvent(vault.on("rename", soon));
		workspace.onLayoutReady(() => this.banners.refreshAll());
		this.drawOnLoad();
	}

	/**
	 * Obsidian hands a note's text to its view through `setViewData`. Drawing the banner
	 * right there, before the browser paints, means a note opens with its banner already
	 * in place. Waiting for the workspace events instead shows the text first and then
	 * shoves it down, which is most visible for inline fields since they need the text.
	 */
	private drawOnLoad(): void {
		const proto = MarkdownView.prototype;
		const original = proto.setViewData;
		const banners = this.banners;
		let live = true;
		const patched = function (this: MarkdownView, data: string, clear: boolean): void {
			original.call(this, data, clear);
			if (!live) return;
			try {
				banners.refresh(this, data);
			} catch (error) {
				console.error("Zen Banner: could not draw on load", error);
			}
		};
		proto.setViewData = patched;
		this.register(() => {
			live = false;
			if (proto.setViewData === patched) proto.setViewData = original;
		});
	}

	onunload(): void {
		this.banners.destroy();
		this.thumbs.destroy();
	}

	async saveSettings(): Promise<void> {
		await this.saveData(this.settings);
		this.banners.refreshAll();
		this.syncPanels();
	}

	/** The note's text as it is right now: the open editor if there is one, else the file. */
	async contentOf(file: TFile): Promise<string> {
		let open: string | null = null;
		this.app.workspace.iterateAllLeaves((leaf) => {
			if (open === null && leaf.view instanceof MarkdownView && leaf.view.file === file) {
				open = leaf.view.getViewData();
			}
		});
		return open ?? this.app.vault.cachedRead(file);
	}

	async write(file: TFile, changes: Changes): Promise<void> {
		try {
			await this.store.write(file, await this.contentOf(file), changes);
		} catch (error) {
			console.error("Zen Banner: could not save", error);
			new Notice("Zen Banner couldn't save to this note. See the console for details.");
		}
	}

	pickImage(note: TFile): void {
		void (async () => {
			const current = this.store.read(note, await this.contentOf(note)).file;
			new ImagePicker(this.app, this, current, async (image) => {
				const link = this.app.metadataCache.fileToLinktext(image, note.path);
				await this.write(note, { image: `[[${link}]]` });
				// Inline banners show up from the editor text; properties arrive with the cache.
				window.setTimeout(() => {
					this.banners.refreshFile(note.path);
					this.syncPanels();
				}, 150);
				if (this.settings.openPanelOnPick) await this.openPanel();
			}).open();
		})();
	}

	async removeBanner(note: TFile): Promise<void> {
		const changes: Changes = {};
		for (const prop of PROPS) changes[prop] = null;
		await this.write(note, changes);
		window.setTimeout(() => this.banners.refreshFile(note.path), 150);
	}

	async openPanel(): Promise<void> {
		const { workspace } = this.app;
		let leaf = workspace.getLeavesOfType(PANEL_VIEW)[0];
		if (!leaf) {
			const right = workspace.getRightLeaf(false);
			if (!right) return;
			leaf = right;
			await leaf.setViewState({ type: PANEL_VIEW, active: true });
		}
		await workspace.revealLeaf(leaf);
	}

	private syncPanels(): void {
		for (const leaf of this.app.workspace.getLeavesOfType(PANEL_VIEW)) {
			if (leaf.view instanceof BannerPanel) void leaf.view.sync();
		}
	}

	private withNote(checking: boolean, run: (file: TFile) => void): boolean {
		const file = this.app.workspace.getActiveFile();
		if (!file || file.extension !== "md") return false;
		if (!checking) run(file);
		return true;
	}
}
