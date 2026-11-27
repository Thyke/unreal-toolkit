// Debugging the Unreal Editor: launch under a debugger, attach to a running editor, write launch.json entries.
import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import type { BuildService } from './build';
import { editorArgs } from './core/commands';
import { attachConfig, launchConfig, parseProcessJson, parsePsOutput, pickDebugger, rankProcesses, workspaceConfigs } from './core/debug';
import type { DebugTarget, DebuggerKind, EditorProcess } from './core/debug';
import type { EngineInstall, ProjectInfo } from './core/types';
import type { Launcher } from './launch';
import type { Session } from './session';

const CPPTOOLS = 'ms-vscode.cpptools';
const CODELLDB = 'vadimcn.vscode-lldb';

function run(file: string, args: string[]): Promise<string> {
	return new Promise((resolve) => {
		execFile(file, args, { windowsHide: true, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 }, (error, stdout) => resolve(error ? '' : String(stdout)));
	});
}

async function editorProcesses(): Promise<EditorProcess[]> {
	if (process.platform === 'win32') {
		const query = `Get-CimInstance Win32_Process -Filter "Name like 'UnrealEditor%' or Name like 'UE4Editor%'" | Select-Object ProcessId,Name,CommandLine | ConvertTo-Json -Compress`;
		return parseProcessJson(await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query]));
	}
	return parsePsOutput(await run('ps', ['-eo', 'pid=,args=']));
}

export class Debugging {
	constructor(
		private readonly session: Session,
		private readonly launcher: Launcher,
		private readonly builds: BuildService,
		private readonly log: vscode.LogOutputChannel,
	) {}

	/** The debugger to use, or undefined after telling the user that none is installed. */
	private async requireDebugger(): Promise<DebuggerKind | undefined> {
		const preferred = vscode.workspace.getConfiguration('ueToolkit').get<string>('debug.type', 'auto');
		const kind = pickDebugger(
			process.platform,
			{ cpptools: vscode.extensions.getExtension(CPPTOOLS) !== undefined, codelldb: vscode.extensions.getExtension(CODELLDB) !== undefined },
			preferred,
		);
		if (kind) {
			return kind;
		}
		const choice = await vscode.window.showErrorMessage(
			'Debugging needs a C++ debugger extension: C/C++ (ms-vscode.cpptools) or CodeLLDB (vadimcn.vscode-lldb).',
			'Show C/C++ Extension',
		);
		if (choice) {
			await vscode.commands.executeCommand('extension.open', CPPTOOLS);
		}
		return undefined;
	}

	private target(engine: EngineInstall, project: ProjectInfo): DebugTarget {
		return { engineRoot: engine.root, installed: engine.kind === 'installed', projectDir: project.dir, projectName: project.name };
	}

	private folder(project: ProjectInfo): vscode.WorkspaceFolder | undefined {
		return vscode.workspace.getWorkspaceFolder(vscode.Uri.file(project.file)) ?? vscode.workspace.workspaceFolders?.[0];
	}

	async debugEditor(): Promise<boolean> {
		const kind = await this.requireDebugger();
		if (!kind) {
			return false;
		}
		const ready = await this.launcher.prepare();
		if (!ready) {
			return false;
		}
		const buildFirst = vscode.workspace.getConfiguration('ueToolkit').get<boolean>('debug.buildBeforeLaunch', true);
		if (buildFirst && ready.project.targets.length > 0 && (await this.builds.buildEditorTarget()) !== 'success') {
			return false;
		}
		const extra = vscode.workspace.getConfiguration('ueToolkit').get<string[]>('editor.extraArgs') ?? [];
		const config = launchConfig(`Unreal Editor — ${ready.project.name}`, kind, ready.exe, editorArgs(ready.project.file, extra), this.target(ready.engine, ready.project));
		this.log.info(`Debug: ${JSON.stringify(config)}`);
		return vscode.debug.startDebugging(this.folder(ready.project), config as unknown as vscode.DebugConfiguration);
	}

	async attach(): Promise<boolean> {
		const kind = await this.requireDebugger();
		if (!kind) {
			return false;
		}
		const { project, activeEngine: engine } = this.session;
		if (!project || !engine) {
			void vscode.window.showErrorMessage('Attaching needs an Unreal project and a selected engine.');
			return false;
		}

		const processes = rankProcesses(await editorProcesses(), project.file);
		const mine = processes.filter((p) => p.commandLine.toLowerCase().includes(`${project.name.toLowerCase()}.uproject`));
		let processId: number | string | undefined;
		if (mine.length === 1) {
			processId = mine[0].pid;
		} else if (processes.length > 0) {
			const pick = await vscode.window.showQuickPick(
				processes.map((p) => ({ label: `${p.name} (${p.pid})`, detail: p.commandLine, pid: p.pid })),
				{ title: 'Attach Debugger to Unreal Editor', placeHolder: 'Running editor processes', matchOnDetail: true },
			);
			processId = pick?.pid;
		} else {
			const choice = await vscode.window.showInformationMessage('No running Unreal Editor was found.', 'Pick Another Process…');
			processId = choice ? '${command:pickProcess}' : undefined;
		}
		if (processId === undefined) {
			return false;
		}
		const program = this.launcher.editorExecutable() ?? '';
		const config = attachConfig(`Attach — ${project.name}`, kind, processId, program, this.target(engine, project));
		return vscode.debug.startDebugging(this.folder(project), config as unknown as vscode.DebugConfiguration);
	}

	/** Adds "Unreal: …" entries to the workspace folder's launch.json, replacing earlier ones of the same name. */
	async addConfigurations(): Promise<void> {
		if (!this.session.project) {
			void vscode.window.showErrorMessage('No Unreal project (.uproject) was found in this workspace.');
			return;
		}
		const kind = await this.requireDebugger();
		if (!kind) {
			return;
		}
		const written = await this.writeConfigurations(kind);
		if (!written) {
			return;
		}
		const choice = await vscode.window.showInformationMessage(`Added ${written.count} debug configurations to launch.json.`, 'Open launch.json');
		if (choice) {
			await vscode.window.showTextDocument(vscode.Uri.joinPath(written.folder.uri, '.vscode', 'launch.json'));
		}
	}

	/** Writes the configurations for the given debugger; split from the command so it can run without prompts. */
	async writeConfigurations(kind: DebuggerKind): Promise<{ count: number; folder: vscode.WorkspaceFolder } | undefined> {
		const { project, activeEngine: engine } = this.session;
		const folder = project ? this.folder(project) : undefined;
		if (!project || !folder) {
			return undefined;
		}
		const gameArgs = vscode.workspace.getConfiguration('ueToolkit').get<string[]>('game.extraArgs') ?? [];
		const target: DebugTarget = { engineRoot: engine?.root ?? '', installed: engine ? engine.kind === 'installed' : true, projectDir: project.dir, projectName: project.name };
		const ours = workspaceConfigs(kind, target, gameArgs);
		const names = new Set(ours.map((c) => c.name));

		const launch = vscode.workspace.getConfiguration('launch', folder.uri);
		const existing = (launch.inspect<{ name?: string }[]>('configurations')?.workspaceFolderValue ?? []).filter((c) => !names.has(c?.name));
		if (launch.inspect('version')?.workspaceFolderValue === undefined) {
			await launch.update('version', '0.2.0', vscode.ConfigurationTarget.WorkspaceFolder);
		}
		await launch.update('configurations', [...existing, ...ours], vscode.ConfigurationTarget.WorkspaceFolder);
		return { count: ours.length, folder };
	}
}