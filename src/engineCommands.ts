// Commands for choosing, adding and removing engines, and for moving a project to another engine version.
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { engineId, inspectEngine, installIniPath, registerEngine, resolveEngineRoot } from './core/engines';
import type { ManualEngine } from './core/engines';
import { setEngineAssociation } from './core/project';
import type { EngineInstall } from './core/types';
import { cleanBuildArtifacts } from './deepClean';
import type { Session } from './session';

interface EngineItem extends vscode.QuickPickItem {
	engine?: EngineInstall;
	action?: 'add' | 'rescan';
}

const ORIGIN_LABEL: Record<EngineInstall['origin'], string> = {
	launcher: 'Epic Games Launcher',
	registry: 'registered',
	manual: 'added by hand',
	workspace: 'contains this project',
};

function describe(engine: EngineInstall, session: Session): string {
	const parts = [engine.versionLabel, engine.kind === 'source' ? 'source build' : 'installed build', ORIGIN_LABEL[engine.origin]];
	if (engine.id === session.activeEngine?.id) {
		parts.unshift('active');
	}
	if (engine.id === session.associatedEngine?.id) {
		parts.push('used by the .uproject');
	}
	return parts.join(' · ');
}

function engineItems(session: Session, withActions: boolean): EngineItem[] {
	const items: EngineItem[] = session.engines.map((engine) => ({
		label: `${engine.id === session.activeEngine?.id ? '$(check) ' : ''}${engine.name}`,
		description: describe(engine, session),
		detail: engine.root,
		engine,
	}));
	if (withActions) {
		items.push(
			{ label: '', kind: vscode.QuickPickItemKind.Separator },
			{ label: '$(folder-opened) Add engine directory…', action: 'add' },
			{ label: '$(refresh) Rescan installed engines', action: 'rescan' },
		);
	}
	return items;
}

function manualEngines(): ManualEngine[] {
	return [...(vscode.workspace.getConfiguration('ueToolkit').get<ManualEngine[]>('engines') ?? [])];
}

async function saveManualEngines(engines: ManualEngine[]): Promise<void> {
	await vscode.workspace.getConfiguration('ueToolkit').update('engines', engines, vscode.ConfigurationTarget.Global);
}

export async function selectEngine(session: Session): Promise<void> {
	const pick = await vscode.window.showQuickPick(engineItems(session, true), {
		title: 'Select Engine',
		placeHolder: session.engines.length ? 'Engine used to build and launch this project' : 'No engines found — add an engine directory',
		matchOnDescription: true,
		matchOnDetail: true,
	});
	if (pick?.action === 'add') {
		await addEngine(session);
	} else if (pick?.action === 'rescan') {
		await session.refreshEngines();
		await selectEngine(session);
	} else if (pick?.engine) {
		await session.setActiveEngine(pick.engine.id);
	}
}

export async function addEngine(session: Session): Promise<void> {
	const picked = await vscode.window.showOpenDialog({
		canSelectFolders: true,
		canSelectFiles: false,
		canSelectMany: false,
		openLabel: 'Use This Engine',
		title: 'Select the Unreal Engine folder (the one that contains "Engine")',
	});
	if (!picked?.[0]) {
		return;
	}
	const root = await resolveEngineRoot(picked[0].fsPath);
	const engine = root ? await inspectEngine(root, 'manual') : undefined;
	if (!root || !engine) {
		void vscode.window.showErrorMessage(
			`"${picked[0].fsPath}" does not look like an Unreal Engine folder: Engine/Build/Build.version was not found in it or above it.`,
		);
		return;
	}

	const known = session.engines.find((e) => e.id === engine.id);
	if (known) {
		await session.setActiveEngine(known.id);
		void vscode.window.showInformationMessage(`${known.name} was already in the list and is now the active engine.`);
		return;
	}

	const name = await vscode.window.showInputBox({
		title: 'Name this engine',
		value: `UE ${engine.versionLabel}${engine.kind === 'source' ? ' (Source)' : ''}`,
		prompt: root,
		validateInput: (value) => (value.trim() ? undefined : 'Enter a name'),
	});
	if (name === undefined) {
		return;
	}

	await saveManualEngines([...manualEngines().filter((m) => m?.path && engineId(m.path) !== engine.id), { name: name.trim(), path: root }]);
	await session.refreshEngines();

	if (!session.activeEngine) {
		await session.setActiveEngine(engine.id);
		return;
	}
	const choice = await vscode.window.showInformationMessage(`Added ${name.trim()} (${engine.versionLabel}).`, 'Use for This Project');
	if (choice) {
		await session.setActiveEngine(engine.id);
	}
}

export async function removeEngine(session: Session, id?: string): Promise<void> {
	let engine = session.engines.find((e) => e.id === id && e.removable);
	if (!engine) {
		const removable = session.engines.filter((e) => e.removable);
		if (removable.length === 0) {
			void vscode.window.showInformationMessage('Only engines added by hand can be removed, and there are none.');
			return;
		}
		const pick = await vscode.window.showQuickPick(
			removable.map((e) => ({ label: e.name, description: e.versionLabel, detail: e.root, engine: e })),
			{ title: 'Remove Engine Directory', placeHolder: 'Removes the entry from the list; nothing is deleted from disk' },
		);
		engine = pick?.engine;
	}
	if (!engine) {
		return;
	}
	const removedId = engine.id;
	await saveManualEngines(manualEngines().filter((m) => m?.path && engineId(m.path) !== removedId));
	await session.refreshEngines();
}

export async function revealEngine(session: Session, id?: string): Promise<void> {
	const engine = session.engines.find((e) => e.id === id) ?? session.activeEngine;
	if (engine) {
		await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(path.join(engine.root, 'Engine')));
	}
}

interface StepItem extends vscode.QuickPickItem {
	step: 'association' | 'clean' | 'generate';
}

/**
 * Moves the project to another engine: makes it the active engine and, as the user chooses, rewrites
 * EngineAssociation in the .uproject, deletes build output from the old engine and regenerates project files.
 */
export async function switchEngineVersion(session: Session, presetId?: string): Promise<void> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage('No Unreal project (.uproject) was found in this workspace.');
		return;
	}

	let engine = session.engines.find((e) => e.id === presetId);
	if (!engine) {
		const pick = await vscode.window.showQuickPick(engineItems(session, false), {
			title: `Switch Engine Version — ${project.name}`,
			placeHolder: `Currently associated with "${project.engineAssociation || 'none'}"`,
			matchOnDescription: true,
			matchOnDetail: true,
		});
		engine = pick?.engine;
	}
	if (!engine) {
		return;
	}

	let association = engine.association;
	if (!association && engine.origin !== 'workspace') {
		const choice = await vscode.window.showInformationMessage(
			`${engine.name} is not registered on this machine, so a .uproject cannot refer to it yet.`,
			{
				modal: true,
				detail: `Registering adds one entry for your user account ${process.platform === 'win32' ? 'under HKEY_CURRENT_USER\\Software\\Epic Games\\Unreal Engine\\Builds' : `to ${installIniPath()}`} pointing at:\n${engine.root}\n\nThis is what the engine's own "Switch Unreal Engine version…" does. Skip it to keep the .uproject unchanged and only switch the engine used inside VS Code.`,
			},
			'Register',
			'Skip',
		);
		if (choice === undefined) {
			return;
		}
		if (choice === 'Register') {
			try {
				association = await registerEngine(engine.root);
				await session.refreshEngines();
				engine = session.engines.find((e) => e.id === engine?.id) ?? engine;
			} catch (error) {
				void vscode.window.showErrorMessage(`Could not register the engine: ${(error as Error).message}`);
				return;
			}
		}
	}

	const steps: StepItem[] = [];
	if (association !== undefined && association.toLowerCase() !== project.engineAssociation.toLowerCase()) {
		steps.push({
			step: 'association',
			label: `Update ${path.basename(project.file)}`,
			description: `EngineAssociation: "${project.engineAssociation}" → "${association}"`,
			picked: true,
		});
	}
	if (project.hasSource) {
		steps.push(
			{
				step: 'clean',
				label: 'Delete Binaries and Intermediate',
				description: 'project and source plugins — recommended when the engine version changes',
				picked: false,
			},
			{ step: 'generate', label: 'Regenerate project files', picked: true },
		);
	}

	let chosen: StepItem[] = [];
	if (steps.length > 0) {
		const picked = await vscode.window.showQuickPick(steps, {
			canPickMany: true,
			title: `Switch ${project.name} to ${engine.name} (${engine.versionLabel})`,
			placeHolder: 'Choose what else to do',
		});
		if (!picked) {
			return;
		}
		chosen = picked;
	}

	await session.setActiveEngine(engine.id);

	if (association !== undefined && chosen.some((s) => s.step === 'association')) {
		try {
			const text = await fs.readFile(project.file, 'utf8');
			await fs.writeFile(project.file, setEngineAssociation(text, association), 'utf8');
		} catch (error) {
			void vscode.window.showErrorMessage(`Could not update ${project.file}: ${(error as Error).message}`);
			return;
		}
		await session.refresh();
	}
	if (chosen.some((s) => s.step === 'clean') && !(await cleanBuildArtifacts(session))) {
		return;
	}
	if (chosen.some((s) => s.step === 'generate')) {
		await vscode.commands.executeCommand('ueToolkit.generateProjectFiles');
	}
}
