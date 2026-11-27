// Writing new classes, modules and plugins to disk. No vscode imports: the wizards collect the answers and
// call these, and the tests call them directly.
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import { addDescriptorModule, addExtraModuleName, moduleBuildsForTarget, renderPluginDescriptor, setPluginEnabled } from './descriptor';
import type { DescriptorModule } from './descriptor';
import { placeClass, readCopyright, renderClass, renderModule } from './templates';
import type { BaseClass, ClassPlacement } from './templates';
import type { ModuleInfo, ProjectInfo } from './types';
import { exists, isDirectory } from './util';

export async function copyrightOf(project: ProjectInfo): Promise<string> {
	try {
		return readCopyright(await fs.readFile(path.join(project.dir, 'Config', 'DefaultGame.ini'), 'utf8'));
	} catch {
		return readCopyright(undefined);
	}
}

/** Writes new files, refusing to overwrite anything. Line endings follow the platform, as the editor's do. */
async function writeNew(files: [string, string][]): Promise<void> {
	for (const [file] of files) {
		if (await exists(file)) {
			throw new Error(`${file} already exists.`);
		}
	}
	const eol = process.platform === 'win32' ? '\r\n' : '\n';
	for (const [file, content] of files) {
		await fs.mkdir(path.dirname(file), { recursive: true });
		await fs.writeFile(file, content.replace(/\r?\n/g, eol), 'utf8');
	}
}

async function edit(file: string, change: (text: string) => string): Promise<void> {
	await fs.writeFile(file, change(await fs.readFile(file, 'utf8')), 'utf8');
}

export function allModules(project: ProjectInfo): ModuleInfo[] {
	return [...project.modules, ...project.plugins.flatMap((p) => p.modules)];
}

// -- classes ----------------------------------------------------------------------------------------------------------

export interface ClassRequest {
	base: BaseClass;
	/** Name without the type prefix. */
	name: string;
	subfolder: string;
	visibility: 'public' | 'private';
	/** A folder inside the module picked by the user; overrides visibility. */
	directory?: string;
}

export async function planClass(module: ModuleInfo, request: ClassRequest): Promise<ClassPlacement> {
	const layout = { hasPublic: await isDirectory(path.join(module.dir, 'Public')), hasPrivate: await isDirectory(path.join(module.dir, 'Private')) };
	return placeClass(path.sep, module.dir, layout, request.visibility, request.subfolder, request.name, request.directory);
}

export interface CreatedClass extends ClassPlacement {
	className: string;
	/** Module the parent class needs that the target module does not depend on yet. */
	missingDependency?: string;
}

export async function createClass(project: ProjectInfo, module: ModuleInfo, request: ClassRequest): Promise<CreatedClass> {
	const placement = await planClass(module, request);
	const rendered = renderClass({
		name: request.name,
		base: request.base,
		moduleName: module.name,
		headerInclude: placement.headerInclude,
		copyright: await copyrightOf(project),
		exported: placement.exported,
	});
	await writeNew([
		[placement.headerPath, rendered.header],
		[placement.sourcePath, rendered.source],
	]);
	const deps = new Set([...module.publicDeps, ...module.privateDeps, module.name]);
	const needed = request.base.module;
	return { ...placement, className: rendered.className, missingDependency: needed && !deps.has(needed) ? needed : undefined };
}

// -- modules ----------------------------------------------------------------------------------------------------------

/** Files of one module below `<sourceDir>/<name>`. */
function moduleFiles(sourceDir: string, name: string, type: string, copyright: string): [string, string][] {
	const rendered = renderModule(name, type, copyright);
	const dir = path.join(sourceDir, name);
	return [
		[path.join(dir, `${name}.Build.cs`), rendered.buildCs],
		[path.join(dir, 'Public', `${name}Module.h`), rendered.header],
		[path.join(dir, 'Private', `${name}Module.cpp`), rendered.source],
	];
}

export interface ModuleOwner {
	/** Folder that holds `Source`: the project folder or a plugin folder. */
	root: string;
	/** The .uproject or .uplugin that lists the module. */
	descriptor: string;
	plugin: boolean;
}

export interface CreatedModule {
	buildFile: string;
	/** Target.cs files that should list the module but could not be edited automatically. */
	skippedTargets: string[];
}

export async function createModule(project: ProjectInfo, owner: ModuleOwner, module: DescriptorModule): Promise<CreatedModule> {
	const sourceDir = path.join(owner.root, 'Source');
	await writeNew(moduleFiles(sourceDir, module.Name, module.Type, await copyrightOf(project)));
	await edit(owner.descriptor, (text) => addDescriptorModule(text, module));

	// A project module is only compiled for targets that list it; plugin modules are picked up on their own.
	const skippedTargets: string[] = [];
	if (!owner.plugin) {
		for (const target of project.targets.filter((t) => moduleBuildsForTarget(module.Type, t.type))) {
			const code = await fs.readFile(target.file, 'utf8');
			const updated = addExtraModuleName(code, module.Name);
			if (updated === undefined) {
				skippedTargets.push(target.file);
			} else if (updated !== code) {
				await fs.writeFile(target.file, updated, 'utf8');
			}
		}
	}
	return { buildFile: path.join(sourceDir, module.Name, `${module.Name}.Build.cs`), skippedTargets };
}

// -- plugins ----------------------------------------------------------------------------------------------------------

export interface PluginRequest {
	name: string;
	/** Module types to create: 'Runtime' gives a module named like the plugin, 'Editor' one named <Plugin>Editor. */
	moduleTypes: string[];
	content: boolean;
}

export interface CreatedPlugin {
	descriptor: string;
	modules: DescriptorModule[];
}

export async function createPlugin(project: ProjectInfo, request: PluginRequest): Promise<CreatedPlugin> {
	const root = path.join(project.dir, 'Plugins', request.name);
	const modules: DescriptorModule[] = request.moduleTypes.map((type) => ({
		Name: type.startsWith('Editor') ? `${request.name}Editor` : request.name,
		Type: type,
		LoadingPhase: 'Default',
	}));
	const descriptor = path.join(root, `${request.name}.uplugin`);
	const copyright = await copyrightOf(project);
	await writeNew([
		[descriptor, renderPluginDescriptor({ friendlyName: request.name, description: '', canContainContent: request.content, modules })],
		...modules.flatMap((m) => moduleFiles(path.join(root, 'Source'), m.Name, m.Type, copyright)),
	]);
	if (request.content) {
		await fs.mkdir(path.join(root, 'Content'), { recursive: true });
	}
	await edit(project.file, (text) => setPluginEnabled(text, request.name, true));
	return { descriptor, modules };
}
