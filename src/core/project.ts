// Reading a project from disk: the .uproject descriptor, build targets, modules and plugins. No vscode imports.
import { promises as fs } from 'node:fs';
import type { Dirent } from 'node:fs';
import * as path from 'node:path';
import type { ModuleInfo, PluginInfo, PluginRef, ProjectInfo, TargetInfo, TargetType } from './types';
import { isDirectory, parseJsonLenient } from './util';

const SKIP_DIRS = new Set(['binaries', 'intermediate', 'saved', 'deriveddatacache', 'node_modules', '.git', '.vs', '.vscode']);
const SOURCE_EXT = new Set(['.cpp', '.c', '.cc', '.cxx', '.mm', '.m']);
const HEADER_EXT = new Set(['.h', '.hpp', '.hh', '.inl']);

interface Descriptor {
	EngineAssociation?: string;
	Modules?: { Name?: string; Type?: string; LoadingPhase?: string }[];
	Plugins?: { Name?: string; Enabled?: boolean }[];
	FriendlyName?: string;
	VersionName?: string;
	Category?: string;
	Description?: string;
	EnabledByDefault?: boolean;
	CanContainContent?: boolean;
}

// ---------------------------------------------------------------------------------------------------------------------
// .uproject descriptor
// ---------------------------------------------------------------------------------------------------------------------

export function readEngineAssociation(text: string): string {
	try {
		const json = parseJsonLenient(text) as Descriptor;
		return typeof json.EngineAssociation === 'string' ? json.EngineAssociation : '';
	} catch {
		return '';
	}
}

/**
 * Returns the descriptor text with EngineAssociation set to `value`. Only that one value is touched, so the
 * file keeps its formatting and key order.
 */
export function setEngineAssociation(text: string, value: string): string {
	const literal = JSON.stringify(value);
	const existing = /("EngineAssociation"\s*:\s*)"(?:[^"\\]|\\.)*"/;
	if (existing.test(text)) {
		return text.replace(existing, (_m, prefix: string) => prefix + literal);
	}
	const open = text.indexOf('{');
	if (open < 0) {
		throw new Error('The project file is not a JSON object.');
	}
	const eol = text.includes('\r\n') ? '\r\n' : '\n';
	const rest = text.slice(open + 1);
	const empty = /^\s*}/.test(rest);
	return `${text.slice(0, open + 1)}${eol}\t"EngineAssociation": ${literal}${empty ? eol : ','}${empty ? rest.trimStart() : rest}`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Source parsing
// ---------------------------------------------------------------------------------------------------------------------

function stripComments(code: string): string {
	return code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

/** Pulls module dependency names out of a .Build.cs file. */
export function parseBuildCs(code: string): { publicDeps: string[]; privateDeps: string[] } {
	const clean = stripComments(code);
	const publicDeps = new Set<string>();
	const privateDeps = new Set<string>();
	const call = /\b(Public|Private)DependencyModuleNames\s*\.\s*(?:AddRange|Add)\s*\(([\s\S]*?)\)\s*;/g;
	for (let m = call.exec(clean); m; m = call.exec(clean)) {
		const into = m[1] === 'Public' ? publicDeps : privateDeps;
		for (const name of m[2].matchAll(/"([A-Za-z0-9_]+)"/g)) {
			into.add(name[1]);
		}
	}
	for (const name of publicDeps) {
		privateDeps.delete(name);
	}
	return { publicDeps: [...publicDeps], privateDeps: [...privateDeps] };
}

const TARGET_TYPES: TargetType[] = ['Editor', 'Game', 'Client', 'Server', 'Program'];

export function parseTargetType(code: string): TargetType {
	const m = /\bType\s*=\s*TargetType\s*\.\s*(\w+)/.exec(stripComments(code));
	const found = TARGET_TYPES.find((t) => t === m?.[1]);
	return found ?? 'Game';
}

// ---------------------------------------------------------------------------------------------------------------------
// Disk scan
// ---------------------------------------------------------------------------------------------------------------------

async function readDir(dir: string): Promise<Dirent[]> {
	try {
		return await fs.readdir(dir, { withFileTypes: true });
	} catch {
		return [];
	}
}

async function countFiles(dir: string, depth = 0): Promise<{ sourceFiles: number; headerFiles: number }> {
	const total = { sourceFiles: 0, headerFiles: 0 };
	if (depth > 12) {
		return total;
	}
	for (const entry of await readDir(dir)) {
		if (entry.isDirectory()) {
			const sub = await countFiles(path.join(dir, entry.name), depth + 1);
			total.sourceFiles += sub.sourceFiles;
			total.headerFiles += sub.headerFiles;
		} else {
			const ext = path.extname(entry.name).toLowerCase();
			if (SOURCE_EXT.has(ext)) {
				total.sourceFiles++;
			} else if (HEADER_EXT.has(ext)) {
				total.headerFiles++;
			}
		}
	}
	return total;
}

/** Finds every module (a folder holding a *.Build.cs) below a Source directory. */
async function findModules(sourceDir: string, owner: string, descriptor: Descriptor): Promise<ModuleInfo[]> {
	const modules: ModuleInfo[] = [];
	const visit = async (dir: string, depth: number): Promise<void> => {
		const entries = await readDir(dir);
		const buildFile = entries.find((e) => e.isFile() && /\.build\.cs$/i.test(e.name));
		if (buildFile) {
			const name = buildFile.name.replace(/\.build\.cs$/i, '');
			const file = path.join(dir, buildFile.name);
			let deps = { publicDeps: [] as string[], privateDeps: [] as string[] };
			try {
				deps = parseBuildCs(await fs.readFile(file, 'utf8'));
			} catch {
				// unreadable Build.cs: list the module without dependencies
			}
			const listed = descriptor.Modules?.find((m) => m.Name === name);
			modules.push({
				name,
				dir,
				buildFile: file,
				type: listed?.Type,
				loadingPhase: listed?.LoadingPhase,
				...deps,
				...(await countFiles(dir)),
				owner,
			});
			return;
		}
		if (depth >= 5) {
			return;
		}
		for (const entry of entries) {
			if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIP_DIRS.has(entry.name.toLowerCase())) {
				await visit(path.join(dir, entry.name), depth + 1);
			}
		}
	};
	await visit(sourceDir, 0);
	return modules.sort((a, b) => a.name.localeCompare(b.name));
}

async function findTargets(sourceDir: string): Promise<TargetInfo[]> {
	const targets: TargetInfo[] = [];
	for (const entry of await readDir(sourceDir)) {
		if (!entry.isFile() || !/\.target\.cs$/i.test(entry.name)) {
			continue;
		}
		const file = path.join(sourceDir, entry.name);
		let type: TargetType = 'Game';
		try {
			type = parseTargetType(await fs.readFile(file, 'utf8'));
		} catch {
			// keep the default
		}
		targets.push({ name: entry.name.replace(/\.target\.cs$/i, ''), type, file });
	}
	const order: TargetType[] = ['Editor', 'Game', 'Client', 'Server', 'Program'];
	return targets.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.name.localeCompare(b.name));
}

export async function findPluginFiles(pluginsDir: string): Promise<string[]> {
	const files: string[] = [];
	const visit = async (dir: string, depth: number): Promise<void> => {
		const entries = await readDir(dir);
		const descriptor = entries.find((e) => e.isFile() && /\.uplugin$/i.test(e.name));
		if (descriptor) {
			files.push(path.join(dir, descriptor.name));
			return;
		}
		if (depth >= 5) {
			return;
		}
		for (const entry of entries) {
			const lower = entry.name.toLowerCase();
			if (entry.isDirectory() && !lower.startsWith('.') && !SKIP_DIRS.has(lower) && lower !== 'content' && lower !== 'source') {
				await visit(path.join(dir, entry.name), depth + 1);
			}
		}
	};
	await visit(pluginsDir, 0);
	return files;
}

async function readPlugin(file: string, project: Descriptor): Promise<PluginInfo> {
	const dir = path.dirname(file);
	const name = path.basename(file).replace(/\.uplugin$/i, '');
	let descriptor: Descriptor = {};
	try {
		descriptor = parseJsonLenient(await fs.readFile(file, 'utf8')) as Descriptor;
	} catch {
		// malformed descriptor: still list the plugin
	}
	const sourceDir = path.join(dir, 'Source');
	const hasSource = await isDirectory(sourceDir);
	const ref = project.Plugins?.find((p) => p.Name === name);
	return {
		name,
		friendlyName: descriptor.FriendlyName?.trim() || name,
		file,
		dir,
		version: descriptor.VersionName,
		category: descriptor.Category,
		description: descriptor.Description,
		enabled: ref?.Enabled ?? descriptor.EnabledByDefault !== false,
		hasContent: descriptor.CanContainContent === true,
		hasSource,
		modules: hasSource ? await findModules(sourceDir, name, descriptor) : [],
	};
}

export async function scanProject(uprojectFile: string): Promise<ProjectInfo> {
	const file = path.resolve(uprojectFile);
	const dir = path.dirname(file);
	const descriptor = parseJsonLenient(await fs.readFile(file, 'utf8')) as Descriptor;

	const sourceDir = path.join(dir, 'Source');
	const hasSource = await isDirectory(sourceDir);
	const [targets, modules, pluginFiles] = await Promise.all([
		hasSource ? findTargets(sourceDir) : Promise.resolve([]),
		hasSource ? findModules(sourceDir, 'project', descriptor) : Promise.resolve([]),
		findPluginFiles(path.join(dir, 'Plugins')),
	]);
	const plugins = (await Promise.all(pluginFiles.map((f) => readPlugin(f, descriptor)))).sort((a, b) =>
		a.friendlyName.localeCompare(b.friendlyName),
	);

	const local = new Set(plugins.map((p) => p.name));
	const externalPlugins: PluginRef[] = (descriptor.Plugins ?? [])
		.filter((p) => p.Name && !local.has(p.Name))
		.map((p) => ({ name: p.Name as string, enabled: p.Enabled !== false }))
		.sort((a, b) => a.name.localeCompare(b.name));

	return {
		name: path.basename(file).replace(/\.uproject$/i, ''),
		file,
		dir,
		engineAssociation: typeof descriptor.EngineAssociation === 'string' ? descriptor.EngineAssociation : '',
		hasSource,
		targets,
		modules,
		plugins,
		externalPlugins,
	};
}

export interface EnginePlugin {
	name: string;
	friendlyName: string;
	category: string;
	description: string;
	enabledByDefault: boolean;
	file: string;
}

/** Every plugin that ships with an engine (Engine/Plugins). A few hundred files; callers should cache. */
export async function listEnginePlugins(engineRoot: string): Promise<EnginePlugin[]> {
	const files = await findPluginFiles(path.join(engineRoot, 'Engine', 'Plugins'));
	const plugins = await Promise.all(
		files.map(async (file): Promise<EnginePlugin> => {
			const name = path.basename(file).replace(/\.uplugin$/i, '');
			let descriptor: Descriptor = {};
			try {
				descriptor = parseJsonLenient(await fs.readFile(file, 'utf8')) as Descriptor;
			} catch {
				// unreadable descriptor: list it by name only
			}
			return {
				name,
				friendlyName: descriptor.FriendlyName?.trim() || name,
				category: descriptor.Category ?? '',
				description: descriptor.Description ?? '',
				enabledByDefault: descriptor.EnabledByDefault === true,
				file,
			};
		}),
	);
	return plugins.sort((a, b) => a.friendlyName.localeCompare(b.friendlyName));
}

/** Finds `<name>.h` below the given folders; used to locate the header of a project class by its name. */
export async function findHeader(roots: string[], fileName: string): Promise<string | undefined> {
	const wanted = fileName.toLowerCase();
	const visit = async (dir: string, depth: number): Promise<string | undefined> => {
		const entries = await readDir(dir);
		const hit = entries.find((e) => e.isFile() && e.name.toLowerCase() === wanted);
		if (hit) {
			return path.join(dir, hit.name);
		}
		if (depth >= 10) {
			return undefined;
		}
		for (const entry of entries) {
			if (entry.isDirectory() && !entry.name.startsWith('.')) {
				const found = await visit(path.join(dir, entry.name), depth + 1);
				if (found) {
					return found;
				}
			}
		}
		return undefined;
	};
	for (const root of roots) {
		const found = await visit(root, 0);
		if (found) {
			return found;
		}
	}
	return undefined;
}
