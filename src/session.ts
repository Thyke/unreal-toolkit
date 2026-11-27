// The extension's live state: known engines, the active engine, the current project and the build selection.
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { configurationsFor, platformsFor } from './core/commands';
import { discoverEngines, engineId, findEngineForAssociation, hostPlatform, resolveEngineRoot } from './core/engines';
import type { ManualEngine } from './core/engines';
import { scanProject } from './core/project';
import type { BuildSelection, EngineInstall, ProjectInfo, TargetInfo } from './core/types';
import { exists } from './core/util';

const KEY_ENGINE = 'ueToolkit.activeEngineId';
const KEY_PROJECT = 'ueToolkit.projectFile';
const KEY_SELECTION = 'ueToolkit.selection';

export class Session implements vscode.Disposable {
	private readonly changed = new vscode.EventEmitter<void>();
	readonly onDidChange = this.changed.event;

	engines: EngineInstall[] = [];
	project: ProjectInfo | undefined;
	projectFiles: string[] = [];
	selection: BuildSelection = { configuration: 'Development', platform: hostPlatform() };

	private activeEngineId: string | undefined;
	private readonly disposables: vscode.Disposable[] = [this.changed];
	private rescanTimer: NodeJS.Timeout | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly log: vscode.LogOutputChannel,
	) {
		this.activeEngineId = context.workspaceState.get<string>(KEY_ENGINE);
		const stored = context.workspaceState.get<BuildSelection>(KEY_SELECTION);
		if (stored) {
			this.selection = { ...this.selection, ...stored };
		}

		const descriptors = vscode.workspace.createFileSystemWatcher('**/*.{uproject,uplugin}');
		const rules = vscode.workspace.createFileSystemWatcher('**/*.{Build,Target}.cs');
		for (const watcher of [descriptors, rules]) {
			this.disposables.push(
				watcher,
				watcher.onDidCreate(() => this.scheduleRescan()),
				watcher.onDidDelete(() => this.scheduleRescan()),
				watcher.onDidChange(() => this.scheduleRescan()),
			);
		}
		this.disposables.push(
			vscode.workspace.onDidChangeWorkspaceFolders(() => void this.refresh()),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('ueToolkit.engines')) {
					void this.refreshEngines();
				} else if (e.affectsConfiguration('ueToolkit.projectFile')) {
					void this.refresh();
				}
			}),
		);
	}

	dispose(): void {
		clearTimeout(this.rescanTimer);
		this.disposables.forEach((d) => d.dispose());
	}

	// -- derived ------------------------------------------------------------------------------------------------------

	get activeEngine(): EngineInstall | undefined {
		return this.engines.find((e) => e.id === this.activeEngineId);
	}

	/** Engine the .uproject's EngineAssociation points at, when it is installed. */
	get associatedEngine(): EngineInstall | undefined {
		if (!this.project) {
			return undefined;
		}
		// An empty association means "the engine this project sits inside".
		return this.project.engineAssociation
			? findEngineForAssociation(this.engines, this.project.engineAssociation)
			: this.engines.find((e) => e.origin === 'workspace');
	}

	/** True when the active engine is not the one the project file asks for. */
	get engineMismatch(): boolean {
		const active = this.activeEngine;
		const association = this.project?.engineAssociation;
		if (!active || !association) {
			return false;
		}
		return active.association?.toLowerCase() !== association.toLowerCase();
	}

	get currentTarget(): TargetInfo | undefined {
		return this.project?.targets.find((t) => t.name === this.selection.target);
	}

	get configurations(): string[] {
		return configurationsFor(this.currentTarget?.type, this.activeEngine?.kind);
	}

	get platforms(): string[] {
		return platformsFor(this.currentTarget?.type, hostPlatform());
	}

	// -- loading ------------------------------------------------------------------------------------------------------

	async refresh(): Promise<void> {
		await this.loadProject();
		await this.loadEngines();
		this.normalize();
		this.changed.fire();
	}

	async refreshEngines(): Promise<void> {
		await this.loadEngines();
		this.normalize();
		this.changed.fire();
	}

	private scheduleRescan(): void {
		clearTimeout(this.rescanTimer);
		this.rescanTimer = setTimeout(() => void this.refresh(), 500);
	}

	private async loadProject(): Promise<void> {
		this.projectFiles = await this.findProjectFiles();
		const stored = this.context.workspaceState.get<string>(KEY_PROJECT);
		const file = this.projectFiles.find((f) => f === stored) ?? this.projectFiles[0];
		if (!file) {
			this.project = undefined;
		} else {
			try {
				this.project = await scanProject(file);
			} catch (error) {
				this.log.error(`Could not read ${file}: ${(error as Error).message}`);
				this.project = undefined;
			}
		}
		void vscode.commands.executeCommand('setContext', 'ueToolkit.hasProject', this.project !== undefined);
	}

	private async findProjectFiles(): Promise<string[]> {
		const folders = vscode.workspace.workspaceFolders ?? [];
		const configured = vscode.workspace.getConfiguration('ueToolkit').get<string>('projectFile')?.trim();
		if (configured) {
			const candidates = path.isAbsolute(configured) ? [configured] : folders.map((f) => path.resolve(f.uri.fsPath, configured));
			for (const candidate of candidates) {
				if (await exists(candidate)) {
					return [candidate];
				}
			}
			this.log.warn(`ueToolkit.projectFile points at "${configured}", which does not exist. Searching the workspace instead.`);
		}

		const found: string[] = [];
		for (const folder of folders) {
			if (folder.uri.scheme !== 'file') {
				continue;
			}
			try {
				for (const name of await fs.readdir(folder.uri.fsPath)) {
					if (/\.uproject$/i.test(name)) {
						found.push(path.join(folder.uri.fsPath, name));
					}
				}
			} catch {
				// unreadable folder
			}
		}
		if (found.length === 0 && folders.length > 0) {
			const uris = await vscode.workspace.findFiles(
				'**/*.uproject',
				'**/{node_modules,Intermediate,Saved,Binaries,DerivedDataCache,Engine,Templates,Samples}/**',
				25,
			);
			found.push(...uris.filter((u) => u.scheme === 'file').map((u) => u.fsPath));
		}
		return found.sort((a, b) => a.localeCompare(b));
	}

	private async loadEngines(): Promise<void> {
		const manual = vscode.workspace.getConfiguration('ueToolkit').get<ManualEngine[]>('engines') ?? [];
		// A project that lives inside an engine tree uses that engine.
		const enclosing = this.project ? await resolveEngineRoot(path.dirname(this.project.dir)) : undefined;
		try {
			this.engines = await discoverEngines(manual, enclosing ? [enclosing] : []);
		} catch (error) {
			this.log.error(`Engine discovery failed: ${(error as Error).message}`);
			this.engines = [];
		}
		this.log.info(`Engines: ${this.engines.map((e) => `${e.name} [${e.root}]`).join(', ') || 'none found'}`);
	}

	/** Makes the stored choices valid for what is actually on disk. */
	private normalize(): void {
		// The stored engine wins; otherwise use the one the project asks for. Never fall back to "some" engine:
		// opening a project with an unrelated engine version can upgrade its assets.
		if (!this.activeEngine) {
			this.activeEngineId = this.associatedEngine?.id;
		}

		const targets = this.project?.targets ?? [];
		if (!targets.some((t) => t.name === this.selection.target)) {
			this.selection.target = (targets.find((t) => t.type === 'Editor') ?? targets[0])?.name;
		}
		const configurations = this.configurations;
		if (!configurations.includes(this.selection.configuration)) {
			this.selection.configuration = configurations.includes('Development') ? 'Development' : configurations[0];
		}
		const platforms = this.platforms;
		if (!platforms.includes(this.selection.platform)) {
			this.selection.platform = platforms[0];
		}
	}

	// -- changes ------------------------------------------------------------------------------------------------------

	async setActiveEngine(idOrRoot: string): Promise<void> {
		const id = this.engines.find((e) => e.id === idOrRoot)?.id ?? engineId(idOrRoot);
		if (!this.engines.some((e) => e.id === id)) {
			return;
		}
		this.activeEngineId = id;
		await this.context.workspaceState.update(KEY_ENGINE, id);
		this.normalize();
		this.changed.fire();
	}

	async setProjectFile(file: string): Promise<void> {
		await this.context.workspaceState.update(KEY_PROJECT, file);
		// A different project may want a different engine; let its association decide again.
		this.activeEngineId = undefined;
		await this.context.workspaceState.update(KEY_ENGINE, undefined);
		await this.refresh();
	}

	async setSelection(partial: Partial<BuildSelection>): Promise<void> {
		this.selection = { ...this.selection, ...partial };
		this.normalize();
		await this.context.workspaceState.update(KEY_SELECTION, this.selection);
		this.changed.fire();
	}
}
