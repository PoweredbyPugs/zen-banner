import { AbstractInputSuggest, App, PluginSettingTab, Setting, TFolder } from "obsidian";
import type ZenBannerPlugin from "../main";
import { NumProp, RANGE, Values, Where, clamp } from "./metadata";

export interface ZenBannerSettings {
	imageFolder: string;
	recursive: boolean;
	propertyKey: string;
	inlineKey: string;
	saveTo: Where;
	defaults: Values;
	gap: number;
	openPanelOnPick: boolean;
	pickerSort: "name" | "recent";
}

export const DEFAULT_SETTINGS: ZenBannerSettings = {
	imageFolder: "",
	recursive: true,
	propertyKey: "banner",
	inlineKey: "banner",
	saveTo: "frontmatter",
	defaults: { x: 50, y: 50, height: 320, start: 300, zoom: 100, fade: 40, transparency: 0, radius: 12 },
	gap: 12,
	openPanelOnPick: true,
	pickerSort: "name",
};

/** A metadata key is one word-ish token: no colons, no surrounding space. */
export function cleanKey(raw: unknown, fallback: string): string {
	const key = typeof raw === "string" ? raw.replace(/:+\s*$/, "").trim() : "";
	return key || fallback;
}

/** Fills gaps and repairs odd shapes so old or hand-edited data.json files still load. */
export function normalizeSettings(data: unknown): ZenBannerSettings {
	const raw = (data && typeof data === "object" ? data : {}) as Partial<ZenBannerSettings>;
	const s: ZenBannerSettings = { ...DEFAULT_SETTINGS, ...raw, defaults: { ...DEFAULT_SETTINGS.defaults } };

	const savedDefaults = (raw.defaults && typeof raw.defaults === "object" ? raw.defaults : {}) as Partial<Values>;
	for (const prop of Object.keys(RANGE) as NumProp[]) {
		const n = Number(savedDefaults[prop]);
		if (isFinite(n) && savedDefaults[prop] !== undefined) s.defaults[prop] = clamp(prop, n);
	}

	s.imageFolder = typeof s.imageFolder === "string" ? s.imageFolder : "";
	s.propertyKey = cleanKey(s.propertyKey, DEFAULT_SETTINGS.propertyKey);
	s.inlineKey = cleanKey(s.inlineKey, DEFAULT_SETTINGS.inlineKey);
	s.saveTo = s.saveTo === "inline" ? "inline" : "frontmatter";
	s.pickerSort = s.pickerSort === "recent" ? "recent" : "name";
	s.gap = isFinite(Number(s.gap)) ? Math.min(48, Math.max(0, Number(s.gap))) : DEFAULT_SETTINGS.gap;
	s.recursive = s.recursive !== false;
	s.openPanelOnPick = s.openPanelOnPick !== false;
	return s;
}

class FolderSuggest extends AbstractInputSuggest<TFolder> {
	constructor(app: App, input: HTMLInputElement, private onPick: (path: string) => void) {
		super(app, input);
	}

	getSuggestions(query: string): TFolder[] {
		const q = query.toLowerCase();
		return this.app.vault.getAllLoadedFiles()
			.filter((f): f is TFolder => f instanceof TFolder && f.path !== "/" && f.path.toLowerCase().includes(q))
			.slice(0, 50);
	}

	renderSuggestion(folder: TFolder, el: HTMLElement): void {
		el.setText(folder.path);
	}

	selectSuggestion(folder: TFolder): void {
		this.setValue(folder.path);
		this.onPick(folder.path);
		this.close();
	}
}

export class ZenBannerSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: ZenBannerPlugin) {
		super(app, plugin);
	}

	display(): void {
		const { containerEl } = this;
		const s = this.plugin.settings;
		const save = () => void this.plugin.saveSettings();
		containerEl.empty();

		new Setting(containerEl)
			.setName("Image folder")
			.setDesc("Where your banner images live. Leave empty to browse every image in the vault.")
			.addText((text) => {
				text.setPlaceholder("Entire vault").setValue(s.imageFolder).onChange((value) => {
					s.imageFolder = value.trim();
					save();
				});
				new FolderSuggest(this.app, text.inputEl, (path) => {
					s.imageFolder = path;
					save();
				});
			});

		new Setting(containerEl)
			.setName("Include subfolders")
			.addToggle((toggle) => toggle.setValue(s.recursive).onChange((value) => {
				s.recursive = value;
				save();
			}));

		new Setting(containerEl).setName("Metadata").setHeading();

		const keyHint = (key: string) => `Adjustments use the same name with a suffix: ${key}-y, ${key}-height, ${key}-fade…`;

		const propertySetting = new Setting(containerEl)
			.setName("Property key")
			.setDesc(`The frontmatter property that holds the banner. ${keyHint(s.propertyKey)}`)
			.addText((text) => text.setPlaceholder("banner").setValue(s.propertyKey).onChange((value) => {
				s.propertyKey = cleanKey(value, DEFAULT_SETTINGS.propertyKey);
				propertySetting.setDesc(`The frontmatter property that holds the banner. ${keyHint(s.propertyKey)}`);
				save();
			}));

		const inlineDesc = () => `The inline field that holds the banner, written in the note body as ${s.inlineKey}:: [[image.jpg]]. ${keyHint(s.inlineKey)}`;
		const inlineSetting = new Setting(containerEl)
			.setName("Inline key")
			.setDesc(inlineDesc())
			.addText((text) => text.setPlaceholder("banner").setValue(s.inlineKey).onChange((value) => {
				s.inlineKey = cleanKey(value, DEFAULT_SETTINGS.inlineKey);
				inlineSetting.setDesc(inlineDesc());
				save();
			}));

		new Setting(containerEl)
			.setName("Save new banners as")
			.setDesc("Notes that already have a banner keep it where it is. If a note has both, the property wins.")
			.addDropdown((dropdown) => dropdown
				.addOption("frontmatter", "Property")
				.addOption("inline", "Inline field")
				.setValue(s.saveTo)
				.onChange((value) => {
					s.saveTo = value === "inline" ? "inline" : "frontmatter";
					save();
				}));

		new Setting(containerEl)
			.setName("Defaults")
			.setDesc("Used by any note that doesn't set its own value.")
			.setHeading();

		const slider = (name: string, desc: string, prop: NumProp) => {
			new Setting(containerEl).setName(name).setDesc(desc).addSlider((sl) => sl
				.setLimits(RANGE[prop].min, RANGE[prop].max, 1)
				.setValue(s.defaults[prop])
				.setDynamicTooltip()
				.onChange((value) => {
					s.defaults[prop] = value;
					save();
				}));
		};
		slider("Height", "Banner height in pixels.", "height");
		slider("Content start", "How far down the note begins. Lower it to let the text rise into the fade.", "start");
		slider("Fade", "How much of the banner melts into the note. 0 is a hard edge.", "fade");
		slider("Transparency", "How see-through the whole banner is. 0 is solid.", "transparency");
		slider("Corners", "Corner radius in pixels.", "radius");
		slider("Vertical focus", "Which part of a tall image shows. 0 is the top, 100 the bottom.", "y");
		slider("Horizontal focus", "Which part of a wide image shows. 0 is the left, 100 the right.", "x");

		new Setting(containerEl)
			.setName("Margin")
			.setDesc("Space around the banner. 0 runs it edge to edge.")
			.addSlider((sl) => sl.setLimits(0, 48, 1).setValue(s.gap).setDynamicTooltip().onChange((value) => {
				s.gap = value;
				save();
			}));

		new Setting(containerEl).setName("Behavior").setHeading();

		new Setting(containerEl)
			.setName("Open the panel after choosing an image")
			.addToggle((toggle) => toggle.setValue(s.openPanelOnPick).onChange((value) => {
				s.openPanelOnPick = value;
				save();
			}));
	}
}
