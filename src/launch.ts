// Starting the Unreal Editor, a standalone game, or a dedicated server with a client.
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { clientArgs, editorArgs, gameArgs, serverArgs } from './core/commands';
import { editorExecutableCandidates } from './core/engines';
import type { EngineInstall, ProjectInfo } from './core/types';
import type { Session } from './session';

export class Launcher {
	/** project|engine pairs the user already agreed to open despite a version mismatch. */
	private readonly acknowledged = new Set<string>();

	constructor(
		private readonly session: Session,
		private readonly log: vscode.LogOutputChannel,
	) {}

	async openEditor(): Promise<boolean> {
		const ready = await this.prepare();
		if (!ready) {
			return false;
		}
		const extra = vscode.workspace.getConfiguration('ueToolkit').get<string[]>('editor.extraArgs') ?? [];
		this.start(ready.exe, editorArgs(ready.project.file, extra));
		vscode.window.setStatusBarMessage(`$(rocket) Starting Unreal Editor for ${ready.project.name}…`, 6000);
		return true;
	}

	async launchGame(): Promise<boolean> {
		const ready = await this.prepare();
		if (!ready) {
			return false;
		}
		this.start(ready.exe, gameArgs(ready.project.file, this.gameExtraArgs()));
		vscode.window.setStatusBarMessage(`$(rocket) Starting ${ready.project.name} as a standalone game…`, 6000);
		return true;
	}

	async launchServerAndClient(): Promise<boolean> {
		const ready = await this.prepare();
		if (!ready) {
			return false;
		}
		this.start(ready.exe, serverArgs(ready.project.file));
		// Give the server a moment to open its port before the client tries to connect.
		setTimeout(() => this.start(ready.exe, clientArgs(ready.project.file, this.gameExtraArgs())), 4000);
		vscode.window.setStatusBarMessage(`$(rocket) Starting dedicated server and client for ${ready.project.name}…`, 8000);
		return true;
	}

	private gameExtraArgs(): string[] {
		return vscode.workspace.getConfiguration('ueToolkit').get<string[]>('game.extraArgs') ?? [];
	}

	/** Path of the editor executable for the active engine, or undefined when the engine or the file is missing. */
	editorExecutable(): string | undefined {
		const engine = this.session.activeEngine;
		if (!engine) {
			return undefined;
		}
		const editorTarget = this.session.currentTarget?.type === 'Editor';
		const configuration = editorTarget ? this.session.selection.configuration : 'Development';
		return editorExecutableCandidates(engine, configuration).find((c) => existsSync(c));
	}

	/** Checks that the editor can be started, asking the user to confirm an engine mismatch. */
	async prepare(): Promise<{ exe: string; project: ProjectInfo; engine: EngineInstall } | undefined> {
		const { project, activeEngine: engine } = this.session;
		if (!project) {
			void vscode.window.showErrorMessage('No Unreal project (.uproject) was found in this workspace.');
			return undefined;
		}
		if (!engine) {
			const pick = await vscode.window.showErrorMessage('No engine is selected for this project.', 'Select Engine…');
			if (pick) {
				void vscode.commands.executeCommand('ueToolkit.selectEngine');
			}
			return undefined;
		}

		const editorTarget = this.session.currentTarget?.type === 'Editor';
		const configuration = editorTarget ? this.session.selection.configuration : 'Development';
		const candidates = editorExecutableCandidates(engine, configuration);
		const exe = candidates.find((c) => existsSync(c));
		if (!exe) {
			const hint = engine.kind === 'source' ? ' This is a source engine — build the editor first.' : '';
			void vscode.window.showErrorMessage(`The editor executable was not found: ${candidates[candidates.length - 1]}.${hint}`);
			return undefined;
		}

		if (this.session.engineMismatch) {
			const key = `${project.file}|${engine.id}`;
			if (!this.acknowledged.has(key)) {
				const choice = await vscode.window.showWarningMessage(
					`${project.name} is associated with engine "${project.engineAssociation}", but the active engine is ${engine.name} (${engine.versionLabel}).`,
					{
						modal: true,
						detail: 'Opening a project with a different engine version can re-save its assets in a format the original version cannot read. Make sure the project is under source control or backed up.',
					},
					'Open Anyway',
				);
				if (choice !== 'Open Anyway') {
					return undefined;
				}
				this.acknowledged.add(key);
			}
		}
		return { exe, project, engine };
	}

	private start(exe: string, args: string[]): void {
		this.log.info(`Launch: "${exe}" ${args.join(' ')}`);
		try {
			const child = spawn(exe, args, { cwd: path.dirname(exe), detached: true, stdio: 'ignore' });
			child.on('error', (error) => void vscode.window.showErrorMessage(`Could not start ${path.basename(exe)}: ${error.message}`));
			child.unref();
		} catch (error) {
			void vscode.window.showErrorMessage(`Could not start ${path.basename(exe)}: ${(error as Error).message}`);
		}
	}
}
