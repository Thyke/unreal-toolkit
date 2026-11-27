// "New C++ Class", "New Module" and "New Plugin": ask a few questions, then let core/scaffold write the files.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { LOADING_PHASES, MODULE_TYPES } from './core/descriptor';
import { findHeader } from './core/project';
import { allModules, createClass, createModule, createPlugin, planClass } from './core/scaffold';
import type { ClassRequest } from './core/scaffold';
import { BASE_CLASSES, classPrefix, customBaseClass, splitClassInput, validateIdentifier } from './core/templates';
import type { BaseClass } from './core/templates';
import type { ProjectInfo } from './core/types';
import { exists, isDirectory, isInside } from './core/util';
import type { Session } from './session';

const NO_PROJECT = 'No Unreal project (.uproject) was found in this workspace.';

function offerProjectFiles(message: string, open?: string): void {
	void vscode.window.showInformationMessage(message, 'Regenerate Project Files').then((choice) => {
		if (choice) {
			void vscode.commands.executeCommand('ueToolkit.generateProjectFiles');
		}
	});
	if (open) {
		void vscode.window.showTextDocument(vscode.Uri.file(open));
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// New C++ class
// ---------------------------------------------------------------------------------------------------------------------

interface BaseItem extends vscode.QuickPickItem {
	base?: BaseClass;
}

async function pickBaseClass(project: ProjectInfo): Promise<BaseClass | undefined> {
	const items: BaseItem[] = [
		...BASE_CLASSES.map((base) => ({ label: base.label, description: base.parent || 'no parent class', detail: base.description, base })),
		{ label: '', kind: vscode.QuickPickItemKind.Separator },
		{ label: '$(symbol-class) Another class…', detail: 'Type the name of any class, for example one from this project' },
	];
	const pick = await vscode.window.showQuickPick(items, { title: 'New C++ Class — parent class', placeHolder: 'Choose the parent class', matchOnDescription: true, matchOnDetail: true });
	if (!pick) {
		return undefined;
	}
	if (pick.base) {
		return pick.base;
	}

	const parent = (
		await vscode.window.showInputBox({
			title: 'New C++ Class — parent class',
			prompt: 'Parent class name with its prefix, e.g. AMyBaseCharacter or UMyBaseObject',
			validateInput: (value) => validateIdentifier(value.trim(), 'class'),
		})
	)?.trim();
	if (!parent) {
		return undefined;
	}
	// A project class lives in <Name>.h; work out how to include it and which module it belongs to.
	const modules = allModules(project);
	const fileName = `${/^[AUFIES][A-Z]/.test(parent) ? parent.slice(1) : parent}.h`;
	const header = await findHeader(modules.map((m) => m.dir), fileName);
	if (header) {
		const owner = modules.find((m) => isInside(m.dir, header));
		const rel = owner ? path.relative(owner.dir, header).split(path.sep) : [path.basename(header)];
		const include = /^(public|classes|private)$/i.test(rel[0]) ? rel.slice(1) : rel;
		return customBaseClass(parent, include.join('/'), owner?.name);
	}
	const include = await vscode.window.showInputBox({
		title: 'New C++ Class — parent header',
		prompt: `${fileName} was not found in this project. Which header declares ${parent}?`,
		value: fileName,
	});
	return include === undefined ? undefined : customBaseClass(parent, include.trim() || undefined);
}

export async function newClass(session: Session, arg?: unknown): Promise<void> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage(NO_PROJECT);
		return;
	}
	const modules = allModules(project);
	if (modules.length === 0) {
		void vscode.window.showErrorMessage(`${project.name} has no C++ modules to add a class to. Create a module first.`);
		return;
	}

	// Called from the explorer with a folder, from the dashboard with a module name, or from the palette.
	const directory = arg instanceof vscode.Uri ? arg.fsPath : undefined;
	let module = directory
		? modules.filter((m) => isInside(m.dir, directory)).sort((a, b) => b.dir.length - a.dir.length)[0]
		: modules.find((m) => m.name === arg);
	if (directory && !module) {
		void vscode.window.showErrorMessage('That folder is not inside a C++ module of this project.');
		return;
	}
	if (!module) {
		const pick =
			modules.length === 1
				? { module: modules[0] }
				: await vscode.window.showQuickPick(
						modules.map((m) => ({ label: m.name, description: m.owner === 'project' ? m.type : `plugin ${m.owner}`, module: m })),
						{ title: 'New C++ Class — module', placeHolder: 'Which module gets the class?' },
					);
		module = pick?.module;
	}
	if (!module) {
		return;
	}
	const target = module;

	const base = await pickBaseClass(project);
	if (!base) {
		return;
	}

	let visibility: 'public' | 'private' = 'public';
	if (!directory && (await isDirectory(path.join(target.dir, 'Public'))) && (await isDirectory(path.join(target.dir, 'Private')))) {
		const pick = await vscode.window.showQuickPick(
			[
				{ label: 'Public', description: 'header in Public, source in Private — usable from other modules', value: 'public' as const },
				{ label: 'Private', description: 'both files in Private — only used inside this module', value: 'private' as const },
			],
			{ title: 'New C++ Class — visibility' },
		);
		if (!pick) {
			return;
		}
		visibility = pick.value;
	}

	const prefix = base.kind === 'interface' ? 'I' : classPrefix(base);
	const request = (input: string): ClassRequest => ({ base, ...splitClassInput(input), visibility, directory });
	const input = await vscode.window.showInputBox({
		title: `New C++ Class — name (${base.label} in ${target.name})`,
		prompt: `Name without the ${prefix || 'type'} prefix. Put it in a subfolder by typing a path, e.g. AI/PatrolTask`,
		placeHolder: `My${base.label.replace(/[^A-Za-z]/g, '')}`,
		validateInput: async (value) => {
			const candidate = request(value);
			const problem = validateIdentifier(candidate.name, 'class');
			if (problem) {
				return problem;
			}
			const placement = await planClass(target, candidate);
			if ((await exists(placement.headerPath)) || (await exists(placement.sourcePath))) {
				return `${candidate.name}.h or ${candidate.name}.cpp already exists there`;
			}
			return { message: `Creates ${prefix}${candidate.name} in ${path.relative(project.dir, placement.headerPath)}`, severity: vscode.InputBoxValidationSeverity.Info };
		},
	});
	if (!input) {
		return;
	}

	const created = await createClass(project, target, request(input));
	if (created.missingDependency) {
		void vscode.window
			.showWarningMessage(
				`${base.parent} lives in the ${created.missingDependency} module, which ${target.name} does not depend on yet. Add "${created.missingDependency}" to ${target.name}.Build.cs.`,
				'Open Build.cs',
			)
			.then((choice) => {
				if (choice) {
					void vscode.window.showTextDocument(vscode.Uri.file(target.buildFile));
				}
			});
	}
	offerProjectFiles(`Created ${created.className} in ${target.name}.`, created.headerPath);
}

// ---------------------------------------------------------------------------------------------------------------------
// New module
// ---------------------------------------------------------------------------------------------------------------------

const COMMON_TYPES = ['Runtime', 'Editor', 'UncookedOnly', 'DeveloperTool', 'ClientOnly', 'ServerOnly'];

async function pickModuleKind(title: string): Promise<{ type: string; phase: string } | undefined> {
	const types = [...COMMON_TYPES, ...MODULE_TYPES.filter((t) => !COMMON_TYPES.includes(t))];
	const type = await vscode.window.showQuickPick(types, { title: `${title} — type`, placeHolder: 'Where the module is loaded' });
	if (!type) {
		return undefined;
	}
	const phase = await vscode.window.showQuickPick([...LOADING_PHASES], { title: `${title} — loading phase`, placeHolder: 'When the module is loaded; Default suits most modules' });
	return phase ? { type, phase } : undefined;
}

export async function newModule(session: Session): Promise<void> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage(NO_PROJECT);
		return;
	}

	const owners = [
		{ label: project.name, description: 'project module', root: project.dir, descriptor: project.file, plugin: false },
		...project.plugins.map((p) => ({ label: p.friendlyName, description: `plugin ${p.name}`, root: p.dir, descriptor: p.file, plugin: true })),
	];
	const owner = owners.length === 1 ? owners[0] : await vscode.window.showQuickPick(owners, { title: 'New Module — owner', placeHolder: 'Add the module to the project or to a plugin?' });
	if (!owner) {
		return;
	}
	if (!owner.plugin && project.targets.length === 0) {
		void vscode.window.showErrorMessage(
			`${project.name} has no C++ targets yet. Add C++ to it from the Unreal Editor first (Tools → New C++ Class), then create modules here.`,
		);
		return;
	}

	const taken = new Set(allModules(project).map((m) => m.name.toLowerCase()));
	const sourceDir = path.join(owner.root, 'Source');
	const name = (
		await vscode.window.showInputBox({
			title: `New Module — name (in ${owner.label})`,
			prompt: 'Module name, e.g. MyGameEditor',
			validateInput: async (value) => {
				const candidate = value.trim();
				const problem = validateIdentifier(candidate, 'module');
				if (problem) {
					return problem;
				}
				if (taken.has(candidate.toLowerCase()) || (await exists(path.join(sourceDir, candidate)))) {
					return `A module or folder named ${candidate} already exists`;
				}
				return undefined;
			},
		})
	)?.trim();
	if (!name) {
		return;
	}
	const kind = await pickModuleKind('New Module');
	if (!kind) {
		return;
	}

	const created = await createModule(project, owner, { Name: name, Type: kind.type, LoadingPhase: kind.phase });
	await session.refresh();
	if (created.skippedTargets.length > 0) {
		const names = created.skippedTargets.map((f) => path.basename(f)).join(' and ');
		void vscode.window.showWarningMessage(`Add ExtraModuleNames.Add("${name}"); to ${names} by hand: no ExtraModuleNames statement was found there to extend.`);
	}
	offerProjectFiles(`Created module ${name} (${kind.type}) in ${owner.label}.`, created.buildFile);
}

// ---------------------------------------------------------------------------------------------------------------------
// New plugin
// ---------------------------------------------------------------------------------------------------------------------

export async function newPlugin(session: Session): Promise<void> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage(NO_PROJECT);
		return;
	}
	const pluginsDir = path.join(project.dir, 'Plugins');
	const taken = new Set([...project.plugins.map((p) => p.name), ...project.externalPlugins.map((p) => p.name), ...allModules(project).map((m) => m.name)].map((n) => n.toLowerCase()));

	const name = (
		await vscode.window.showInputBox({
			title: 'New Plugin — name',
			prompt: 'Created in the Plugins folder of the project',
			validateInput: async (value) => {
				const candidate = value.trim();
				const problem = validateIdentifier(candidate, 'plugin');
				if (problem) {
					return problem;
				}
				if (taken.has(candidate.toLowerCase()) || (await exists(path.join(pluginsDir, candidate)))) {
					return `A plugin, module or folder named ${candidate} already exists`;
				}
				return undefined;
			},
		})
	)?.trim();
	if (!name) {
		return;
	}

	const template = await vscode.window.showQuickPick(
		[
			{ label: 'Code', description: 'one Runtime module', moduleTypes: ['Runtime'], content: false },
			{ label: 'Code with editor module', description: `Runtime module ${name} and Editor module ${name}Editor`, moduleTypes: ['Runtime', 'Editor'], content: false },
			{ label: 'Code and content', description: 'one Runtime module, and a Content folder', moduleTypes: ['Runtime'], content: true },
			{ label: 'Content only', description: 'no C++ — assets only', moduleTypes: [], content: true },
		],
		{ title: `New Plugin — ${name}`, placeHolder: 'What should the plugin contain?' },
	);
	if (!template) {
		return;
	}

	const created = await createPlugin(project, { name, moduleTypes: template.moduleTypes, content: template.content });
	await session.refresh();
	const message = `Created plugin ${name} and enabled it in ${path.basename(project.file)}.`;
	if (created.modules.length > 0) {
		offerProjectFiles(message, created.descriptor);
	} else {
		void vscode.window.showInformationMessage(message);
		void vscode.window.showTextDocument(vscode.Uri.file(created.descriptor));
	}
}
