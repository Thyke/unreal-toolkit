// Editing .uproject / .uplugin descriptors and Target.cs files. Pure text in, text out.
import { parseJsonLenient } from './util';

export const MODULE_TYPES = [
	'Runtime',
	'RuntimeNoCommandlet',
	'RuntimeAndProgram',
	'CookedOnly',
	'UncookedOnly',
	'Developer',
	'DeveloperTool',
	'Editor',
	'EditorNoCommandlet',
	'EditorAndProgram',
	'Program',
	'ServerOnly',
	'ClientOnly',
	'ClientOnlyNoCommandlet',
] as const;

export const LOADING_PHASES = [
	'Default',
	'PostDefault',
	'PreDefault',
	'EarliestPossible',
	'PostConfigInit',
	'PostSplashScreen',
	'PreEarlyLoadingScreen',
	'PreLoadingScreen',
	'PostEngineInit',
	'None',
] as const;

export interface DescriptorModule {
	Name: string;
	Type: string;
	LoadingPhase: string;
}

type Json = Record<string, unknown>;

/**
 * Writes a descriptor the way the engine does (tab indented, one value per line), keeping the original line
 * endings and trailing newline. A file last written by the editor comes back byte for byte, apart from the edit.
 */
function serialize(value: Json, original: string): string {
	const eol = original.includes('\r\n') ? '\r\n' : '\n';
	const text = JSON.stringify(value, null, '\t').replace(/\n/g, eol);
	return /\r?\n$/.test(original) ? text + eol : text;
}

function parse(text: string): Json {
	const value = parseJsonLenient(text);
	if (typeof value !== 'object' || value === null || Array.isArray(value)) {
		throw new Error('The descriptor is not a JSON object.');
	}
	return value as Json;
}

function arrayOf(json: Json, key: string): Json[] {
	const existing = json[key];
	if (Array.isArray(existing)) {
		return existing as Json[];
	}
	const created: Json[] = [];
	json[key] = created;
	return created;
}

/** Enables or disables a plugin in a .uproject, adding the reference when it is not there yet. */
export function setPluginEnabled(text: string, plugin: string, enabled: boolean): string {
	const json = parse(text);
	const plugins = arrayOf(json, 'Plugins');
	const entry = plugins.find((p) => p.Name === plugin);
	if (entry) {
		entry.Enabled = enabled;
	} else {
		plugins.push({ Name: plugin, Enabled: enabled });
	}
	return serialize(json, text);
}

export function isPluginReferenced(text: string, plugin: string): boolean {
	const plugins = parse(text).Plugins;
	return Array.isArray(plugins) && plugins.some((p: Json) => p.Name === plugin);
}

/** Adds a module to the Modules list of a .uproject or .uplugin. Throws when a module of that name is listed. */
export function addDescriptorModule(text: string, module: DescriptorModule): string {
	const json = parse(text);
	const modules = arrayOf(json, 'Modules');
	if (modules.some((m) => m.Name === module.Name)) {
		throw new Error(`A module named "${module.Name}" is already listed.`);
	}
	modules.push({ Name: module.Name, Type: module.Type, LoadingPhase: module.LoadingPhase });
	return serialize(json, text);
}

export interface PluginDescriptorOptions {
	friendlyName: string;
	description: string;
	canContainContent: boolean;
	modules: DescriptorModule[];
}

/** A new .uplugin with the same fields, in the same order, as one created by the editor's plugin wizard. */
export function renderPluginDescriptor(options: PluginDescriptorOptions): string {
	const descriptor: Json = {
		FileVersion: 3,
		Version: 1,
		VersionName: '1.0',
		FriendlyName: options.friendlyName,
		Description: options.description,
		Category: 'Other',
		CreatedBy: '',
		CreatedByURL: '',
		DocsURL: '',
		MarketplaceURL: '',
		SupportURL: '',
		CanContainContent: options.canContainContent,
		IsBetaVersion: false,
		IsExperimentalVersion: false,
		Installed: false,
	};
	if (options.modules.length > 0) {
		descriptor.Modules = options.modules.map((m) => ({ Name: m.Name, Type: m.Type, LoadingPhase: m.LoadingPhase }));
	}
	return JSON.stringify(descriptor, null, '\t') + '\n';
}

/**
 * Adds `ExtraModuleNames.Add("<name>")` after the last ExtraModuleNames statement of a Target.cs so the module
 * is built for that target. Returns the code unchanged when the name is already mentioned, and undefined when
 * there is no ExtraModuleNames statement to anchor on.
 */
export function addExtraModuleName(code: string, name: string): string | undefined {
	if (code.includes(`"${name}"`)) {
		return code;
	}
	const statement = /ExtraModuleNames\s*\.\s*(?:AddRange|Add)\s*\([\s\S]*?\)\s*;/g;
	let last: RegExpExecArray | undefined;
	for (let m = statement.exec(code); m; m = statement.exec(code)) {
		last = m;
	}
	if (!last) {
		return undefined;
	}
	const end = last.index + last[0].length;
	const lineStart = code.lastIndexOf('\n', last.index) + 1;
	const before = code.slice(lineStart, last.index);
	const addition = `ExtraModuleNames.Add("${name}");`;
	if (before.trim() !== '') {
		// The statement shares its line with other code; stay on that line.
		return `${code.slice(0, end)} ${addition}${code.slice(end)}`;
	}
	const eol = code.includes('\r\n') ? '\r\n' : '\n';
	return `${code.slice(0, end)}${eol}${before}${addition}${code.slice(end)}`;
}

/** Whether a module of this type is compiled into a target of the given type. */
export function moduleBuildsForTarget(moduleType: string, targetType: string): boolean {
	const editorOnly = moduleType.startsWith('Editor') || moduleType === 'UncookedOnly' || moduleType === 'DeveloperTool' || moduleType === 'Developer';
	if (editorOnly) {
		return targetType === 'Editor';
	}
	if (moduleType === 'ServerOnly') {
		return targetType === 'Server' || targetType === 'Editor';
	}
	if (moduleType.startsWith('ClientOnly')) {
		return targetType !== 'Server';
	}
	if (moduleType === 'Program') {
		return targetType === 'Program';
	}
	return true;
}
