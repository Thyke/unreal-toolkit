// Packaging the project (BuildCookRun) and packaging a plugin (BuildPlugin), plus commandlets and engine tasks.
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { BuildService } from './build';
import { configurationsFor, platformsFor } from './core/commands';
import { COMMANDLETS, ENGINE_TASKS, splitArgs } from './core/editorCmd';
import { hostPlatform } from './core/engines';
import { DEFAULT_ARCHIVE_DIRECTORY, defaultProfile, isInsidePlugin, resolveArchiveDirectory } from './core/uat';
import type { PackageProfile } from './core/uat';
import { readProfiles, saveProfile } from './profiles';
import type { Session } from './session';

const NO_PROJECT = 'No Unreal project (.uproject) was found in this workspace.';

// ---------------------------------------------------------------------------------------------------------------------
// Project packaging
// ---------------------------------------------------------------------------------------------------------------------

interface OptionItem extends vscode.QuickPickItem {
	key: 'build' | 'cook' | 'pak' | 'iostore' | 'compressed' | 'prerequisites' | 'debugInfo';
}

/** Asks for the settings of a new profile and saves it. */
export async function newProfile(session: Session): Promise<PackageProfile | undefined> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage(NO_PROJECT);
		return undefined;
	}
	const existing = new Set(readProfiles().map((p) => p.name.toLowerCase()));
	const kind = session.activeEngine?.kind;

	const platform = await vscode.window.showQuickPick(platformsFor('Game', hostPlatform()), { title: 'New Packaging Profile — platform' });
	if (!platform) {
		return undefined;
	}
	const configurations = configurationsFor('Game', kind);
	const configuration = await vscode.window.showQuickPick(
		configurations.map((c) => ({ label: c, description: c === 'Shipping' ? 'final build: no console, no debug tools' : c === 'Development' ? 'for testing' : undefined })),
		{ title: 'New Packaging Profile — configuration' },
	);
	if (!configuration) {
		return undefined;
	}

	// More than one packageable target: ask which. Otherwise AutomationTool finds the only one itself.
	const targets = project.targets.filter((t) => t.type === 'Game' || t.type === 'Client');
	let target = '';
	if (targets.length > 1) {
		const pick = await vscode.window.showQuickPick(
			targets.map((t) => ({ label: t.name, description: t.type })),
			{ title: 'New Packaging Profile — target' },
		);
		if (!pick) {
			return undefined;
		}
		target = pick.label;
	}

	const base = defaultProfile('', platform);
	const options: OptionItem[] = [
		{ key: 'build', label: 'Build', description: 'compile the game first', picked: base.build },
		{ key: 'cook', label: 'Cook content', description: 'off reuses what an earlier run cooked', picked: base.cook },
		{ key: 'pak', label: 'Pak files', description: 'pack content into .pak files', picked: base.pak },
		{ key: 'iostore', label: 'IoStore', description: 'use .utoc / .ucas containers (needs pak files)', picked: base.iostore },
		{ key: 'compressed', label: 'Compress', description: 'smaller build, slower packaging', picked: base.compressed },
		{ key: 'prerequisites', label: 'Prerequisites installer', description: 'include the redistributables installer (Windows)', picked: base.prerequisites },
		{ key: 'debugInfo', label: 'Debug symbols', description: 'keep .pdb / debug files in the build', picked: configuration.label !== 'Shipping' },
	];
	const picked = await vscode.window.showQuickPick(options, { title: 'New Packaging Profile — options', canPickMany: true });
	if (!picked) {
		return undefined;
	}
	const on = (key: OptionItem['key']): boolean => picked.some((p) => p.key === key);

	const name = (
		await vscode.window.showInputBox({
			title: 'New Packaging Profile — name',
			value: `${platform} ${configuration.label}`,
			validateInput: (value) => {
				const candidate = value.trim();
				if (!candidate) {
					return 'Enter a name';
				}
				return existing.has(candidate.toLowerCase()) ? 'A profile with this name exists; saving replaces it' : undefined;
			},
		})
	)?.trim();
	if (!name) {
		return undefined;
	}

	const profile: PackageProfile = {
		...base,
		name,
		configuration: configuration.label,
		target,
		build: on('build'),
		cook: on('cook'),
		pak: on('pak'),
		iostore: on('pak') && on('iostore'),
		compressed: on('compressed'),
		prerequisites: on('prerequisites'),
		debugInfo: on('debugInfo'),
		archiveDirectory: DEFAULT_ARCHIVE_DIRECTORY,
	};
	const folder = await vscode.window.showQuickPick(
		[
			{ label: 'Saved/Packages in the project', description: path.relative(project.dir, resolveArchiveDirectory(profile, project.dir)), custom: false },
			{ label: 'Choose a folder…', custom: true },
		],
		{ title: 'New Packaging Profile — output folder' },
	);
	if (!folder) {
		return undefined;
	}
	if (folder.custom) {
		const chosen = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Package Here', title: 'Folder for the packaged build' });
		if (!chosen?.[0]) {
			return undefined;
		}
		profile.archiveDirectory = chosen[0].fsPath;
	}
	await saveProfile(profile);
	return profile;
}

interface ProfileItem extends vscode.QuickPickItem {
	profile?: PackageProfile;
	action?: 'new' | 'settings';
}

function summary(profile: PackageProfile): string {
	const flags = [profile.cook ? 'cook' : 'no cook', profile.pak ? (profile.iostore ? 'pak + iostore' : 'pak') : 'loose files', profile.compressed ? 'compressed' : '', profile.server ? 'with server' : ''];
	return [profile.platform, profile.configuration, ...flags].filter(Boolean).join(' · ');
}

/** Packages the project with a profile; `arg` names the profile, otherwise the user picks or creates one. */
export async function packageProject(session: Session, builds: BuildService, arg?: string): Promise<void> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage(NO_PROJECT);
		return;
	}
	let profile = readProfiles().find((p) => p.name === arg);
	if (!profile) {
		const items: ProfileItem[] = [
			...readProfiles().map((p) => ({ label: p.name, description: summary(p), detail: resolveArchiveDirectory(p, project.dir), profile: p })),
			{ label: '', kind: vscode.QuickPickItemKind.Separator },
			{ label: '$(add) New profile…', action: 'new' },
			{ label: '$(gear) Edit profiles in settings', action: 'settings' },
		];
		const pick = await vscode.window.showQuickPick(items, { title: `Package ${project.name}`, placeHolder: 'Choose a packaging profile', matchOnDescription: true });
		if (pick?.action === 'settings') {
			await vscode.commands.executeCommand('workbench.action.openWorkspaceSettings', 'ueToolkit.packaging.profiles');
			return;
		}
		profile = pick?.action === 'new' ? await newProfile(session) : pick?.profile;
	}
	if (profile) {
		await builds.run({ action: 'package', profile: profile.name });
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Plugin packaging
// ---------------------------------------------------------------------------------------------------------------------

async function isEmptyOrMissing(dir: string): Promise<boolean> {
	try {
		return (await fs.readdir(dir)).length === 0;
	} catch {
		return true;
	}
}

export async function packagePlugin(session: Session, builds: BuildService, arg?: string): Promise<void> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage(NO_PROJECT);
		return;
	}
	if (project.plugins.length === 0) {
		void vscode.window.showInformationMessage(`${project.name} has no plugins in its Plugins folder.`);
		return;
	}
	let plugin = project.plugins.find((p) => p.name === arg);
	if (!plugin) {
		const pick = await vscode.window.showQuickPick(
			project.plugins.map((p) => ({ label: p.friendlyName, description: [p.name === p.friendlyName ? '' : p.name, p.version].filter(Boolean).join(' · '), plugin: p })),
			{ title: 'Package Plugin', placeHolder: 'Compiles the plugin and copies it, ready to distribute' },
		);
		plugin = pick?.plugin;
	}
	if (!plugin) {
		return;
	}

	const fallback = path.join(project.dir, 'Saved', 'PackagedPlugins');
	const where = await vscode.window.showQuickPick(
		[
			{ label: 'Saved/PackagedPlugins in the project', custom: false },
			{ label: 'Choose a folder…', custom: true },
		],
		{ title: `Package ${plugin.friendlyName} — output folder`, placeHolder: `A "${plugin.name}" folder is created inside the one you choose` },
	);
	if (!where) {
		return;
	}
	let parent = fallback;
	if (where.custom) {
		const chosen = await vscode.window.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, openLabel: 'Package Here', title: `Folder that will receive "${plugin.name}"` });
		if (!chosen?.[0]) {
			return;
		}
		parent = chosen[0].fsPath;
	}
	// BuildPlugin empties its output folder before writing, so it always gets a folder of its own.
	const output = path.join(parent, plugin.name);
	if (isInsidePlugin(plugin.dir, output)) {
		void vscode.window.showErrorMessage('The output folder cannot be inside the plugin itself.');
		return;
	}
	if (!(await isEmptyOrMissing(output))) {
		const choice = await vscode.window.showWarningMessage(
			`${output} is not empty.`,
			{ modal: true, detail: 'Packaging deletes everything in this folder before writing the new build.' },
			'Replace Contents',
		);
		if (choice !== 'Replace Contents') {
			return;
		}
	}
	await builds.run({ action: 'packagePlugin', plugin: plugin.name, output });
}

// ---------------------------------------------------------------------------------------------------------------------
// Commandlets and engine tasks
// ---------------------------------------------------------------------------------------------------------------------

export async function runCommandlet(session: Session, builds: BuildService, arg?: string): Promise<void> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage(NO_PROJECT);
		return;
	}
	let known = COMMANDLETS.find((c) => c.id === arg);
	let custom: string[] | undefined;
	if (!known) {
		const pick = await vscode.window.showQuickPick(
			[
				...COMMANDLETS.map((c) => ({ label: c.label, description: c.modifiesAssets ? 'rewrites assets' : undefined, detail: c.description, id: c.id })),
				{ label: '$(terminal) Other commandlet…', detail: 'Type the arguments yourself, e.g. -run=ResavePackages -MapsOnly', id: '' },
			],
			{ title: 'Run Commandlet', placeHolder: `Runs in the command-line editor on ${project.name}`, matchOnDetail: true },
		);
		if (!pick) {
			return;
		}
		known = COMMANDLETS.find((c) => c.id === pick.id);
		if (!known) {
			const input = await vscode.window.showInputBox({
				title: 'Run Commandlet',
				prompt: 'Arguments after the project file',
				placeHolder: '-run=CommandletName -Option=Value',
				validateInput: (value) => (/-run=\S+/i.test(value) ? undefined : 'Include -run=<CommandletName>'),
			});
			if (!input) {
				return;
			}
			custom = splitArgs(input);
		}
	}

	if (known?.modifiesAssets) {
		const choice = await vscode.window.showWarningMessage(
			`${known.label} re-saves assets of ${project.name}.`,
			{ modal: true, detail: 'It rewrites .uasset and .umap files on disk. Close the Unreal Editor first, and make sure the project is under source control or backed up.' },
			'Run',
		);
		if (choice !== 'Run') {
			return;
		}
	}
	await builds.run(known ? { action: 'commandlet', commandlet: known.id } : { action: 'commandlet', args: custom });
}

export async function runEngineTask(session: Session, builds: BuildService, arg?: string): Promise<void> {
	const engine = session.activeEngine;
	if (!engine) {
		void vscode.window.showErrorMessage('Select an engine first.');
		return;
	}
	if (engine.kind !== 'source') {
		void vscode.window.showInformationMessage(`${engine.name} is an installed build. Engine tasks (Setup, engine project files, building the editor) only apply to an engine built from source.`);
		return;
	}
	let task = ENGINE_TASKS.find((t) => t.id === arg);
	if (!task) {
		const pick = await vscode.window.showQuickPick(
			ENGINE_TASKS.map((t) => ({ label: t.label, detail: t.description, task: t })),
			{ title: `Engine Tasks — ${engine.name}`, placeHolder: engine.root },
		);
		task = pick?.task;
	}
	if (task) {
		await builds.run({ action: 'engineTask', engineTask: task.id });
	}
}
