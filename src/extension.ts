import * as vscode from 'vscode';
import { BuildService } from './build';
import { registerCompletion } from './completion';
import { PROJECT_FILE_FORMATS } from './core/commands';
import type { ProjectFileFormat } from './core/commands';
import { Dashboard } from './dashboard';
import { Debugging } from './debug';
import { deepClean } from './deepClean';
import { addEngine, removeEngine, revealEngine, selectEngine, switchEngineVersion } from './engineCommands';
import { Launcher } from './launch';
import { liveCodingCompile } from './liveCoding';
import { LogView } from './logView';
import { newProfile, packagePlugin, packageProject, runCommandlet, runEngineTask } from './packaging';
import { addEnginePlugin, togglePlugin } from './pluginCommands';
import { Session } from './session';
import { StatusBar } from './statusBar';
import { AutomationTests } from './tests';
import { newClass, newModule, newPlugin } from './wizards';

export async function activate(context: vscode.ExtensionContext): Promise<ExtensionApi> {
	const log = vscode.window.createOutputChannel('Unreal Toolkit', { log: true });
	const session = new Session(context, log);
	const builds = new BuildService(session, log);
	const launcher = new Launcher(session, log);
	const dashboard = new Dashboard(context, session, builds);
	const statusBar = new StatusBar(session, builds);
	const debugging = new Debugging(session, launcher, builds, log);
	const logView = new LogView(context, session);
	const tests = new AutomationTests(context, session, builds, log);
	context.subscriptions.push(log, session, builds, dashboard, statusBar, logView, tests, registerCompletion());

	const register = (command: string, handler: (...args: unknown[]) => unknown): void => {
		context.subscriptions.push(
			vscode.commands.registerCommand(command, async (...args: unknown[]) => {
				try {
					return await handler(...args);
				} catch (error) {
					log.error(`${command}: ${(error as Error).stack ?? error}`);
					void vscode.window.showErrorMessage(`Unreal Toolkit: ${(error as Error).message}`);
					return undefined;
				}
			}),
		);
	};
	const text = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);

	// -- build ----------------------------------------------------------------------------------------------------
	register('ueToolkit.build', () => builds.run({ action: 'build' }));
	register('ueToolkit.rebuild', () => builds.run({ action: 'rebuild' }));
	register('ueToolkit.clean', () => builds.run({ action: 'clean' }));
	register('ueToolkit.cancelBuild', () => builds.cancel());
	register('ueToolkit.buildModule', async (arg) => {
		let module = text(arg);
		if (!module) {
			const project = session.project;
			const modules = project ? [...project.modules, ...project.plugins.flatMap((p) => p.modules)] : [];
			if (modules.length === 0) {
				void vscode.window.showInformationMessage('This project has no C++ modules.');
				return;
			}
			const pick = await vscode.window.showQuickPick(
				modules.map((m) => ({ label: m.name, description: m.owner === 'project' ? m.type : `plugin ${m.owner}` })),
				{ title: 'Build Single Module', placeHolder: `Built for ${session.selection.target ?? 'the selected target'}` },
			);
			module = pick?.label;
		}
		if (module) {
			await builds.run({ action: 'build', module });
		}
	});
	register('ueToolkit.generateProjectFiles', async (arg) => {
		let format = (text(arg) ?? vscode.workspace.getConfiguration('ueToolkit').get<string>('projectFiles.format', 'ask')) as ProjectFileFormat | 'ask';
		if (!PROJECT_FILE_FORMATS.includes(format as ProjectFileFormat)) {
			const pick = await vscode.window.showQuickPick(
				[
					{ label: 'VS Code', description: 'workspace file with tasks, launch configurations and IntelliSense settings', format: 'vscode' as const },
					{ label: 'Visual Studio', description: 'solution and project files', format: 'visualstudio' as const },
					{ label: 'Engine default', description: 'whatever is set under Editor Preferences → Source Code', format: 'default' as const },
				],
				{ title: 'Generate Project Files', placeHolder: 'Which format?' },
			);
			if (!pick) {
				return;
			}
			format = pick.format;
		}
		await builds.run({ action: 'projectFiles', format: format as ProjectFileFormat });
	});
	register('ueToolkit.generateCompileCommands', () => builds.run({ action: 'clangDatabase' }));
	register('ueToolkit.deepClean', () => deepClean(session, builds));

	register('ueToolkit.generateHeaders', () => builds.run({ action: 'headers' }));

	// -- debug ----------------------------------------------------------------------------------------------------
	register('ueToolkit.debugEditor', () => debugging.debugEditor());
	register('ueToolkit.attachDebugger', () => debugging.attach());
	register('ueToolkit.addDebugConfigurations', () => debugging.addConfigurations());
	// Used as ${command:…} variables by the generated launch.json entries; each must return a string.
	const need = (value: string | undefined, what: string): string => {
		if (!value) {
			throw new Error(`${what} — check the Unreal dashboard.`);
		}
		return value;
	};
	register('ueToolkit.editorExecutable', () => need(launcher.editorExecutable(), 'The editor executable of the selected engine was not found'));
	register('ueToolkit.projectFile', () => need(session.project?.file, 'No Unreal project was found'));
	register('ueToolkit.projectDir', () => need(session.project?.dir, 'No Unreal project was found'));
	register('ueToolkit.engineRoot', () => need(session.activeEngine?.root, 'No engine is selected'));

	// -- create ---------------------------------------------------------------------------------------------------
	register('ueToolkit.newClass', (arg) => newClass(session, arg));
	register('ueToolkit.newModule', () => newModule(session));
	register('ueToolkit.newPlugin', () => newPlugin(session));
	register('ueToolkit.togglePlugin', (arg) => togglePlugin(session, text(arg)));
	register('ueToolkit.addEnginePlugin', () => addEnginePlugin(session));

	// -- package, commandlets, engine ------------------------------------------------------------------------------
	register('ueToolkit.packageProject', (arg) => packageProject(session, builds, text(arg)));
	register('ueToolkit.newPackagingProfile', () => newProfile(session));
	register('ueToolkit.packagePlugin', (arg) => packagePlugin(session, builds, text(arg)));
	register('ueToolkit.runCommandlet', (arg) => runCommandlet(session, builds, text(arg)));
	register('ueToolkit.engineTasks', (arg) => runEngineTask(session, builds, text(arg)));
	register('ueToolkit.liveCodingCompile', () => liveCodingCompile(log));

	// -- tests ----------------------------------------------------------------------------------------------------
	register('ueToolkit.refreshTests', async () => {
		const count = await tests.discover();
		if (count > 0) {
			await vscode.commands.executeCommand('workbench.view.testing.focus');
			vscode.window.setStatusBarMessage(`$(beaker) ${count} automation tests found`, 6000);
		}
	});
	// -- log ------------------------------------------------------------------------------------------------------
	register('ueToolkit.showProjectLog', () => logView.show());
	register('ueToolkit.pickLogFile', () => logView.pickFile());
	// -- engines --------------------------------------------------------------------------------------------------
	register('ueToolkit.selectEngine', () => selectEngine(session));
	register('ueToolkit.addEngine', () => addEngine(session));
	register('ueToolkit.removeEngine', (arg) => removeEngine(session, text(arg)));
	register('ueToolkit.revealEngine', (arg) => revealEngine(session, text(arg)));
	register('ueToolkit.rescanEngines', () => session.refreshEngines());
	register('ueToolkit.switchEngineVersion', (arg) => switchEngineVersion(session, text(arg)));

	// -- selection ------------------------------------------------------------------------------------------------
	register('ueToolkit.selectProject', async () => {
		if (session.projectFiles.length === 0) {
			void vscode.window.showInformationMessage('No .uproject file was found in this workspace.');
			return;
		}
		const pick = await vscode.window.showQuickPick(
			session.projectFiles.map((file) => ({ label: vscode.workspace.asRelativePath(file), file, description: file === session.project?.file ? 'current' : undefined })),
			{ title: 'Select Project' },
		);
		if (pick) {
			await session.setProjectFile(pick.file);
		}
	});
	register('ueToolkit.selectTarget', async () => {
		const targets = session.project?.targets ?? [];
		if (targets.length === 0) {
			void vscode.window.showInformationMessage('This project has no C++ build targets.');
			return;
		}
		const pick = await vscode.window.showQuickPick(
			targets.map((t) => ({ label: t.name, description: t.type })),
			{ title: 'Select Build Target' },
		);
		if (pick) {
			await session.setSelection({ target: pick.label });
		}
	});
	register('ueToolkit.selectConfiguration', async () => {
		const pick = await vscode.window.showQuickPick(session.configurations, { title: 'Select Build Configuration' });
		if (pick) {
			await session.setSelection({ configuration: pick });
		}
	});
	register('ueToolkit.selectPlatform', async () => {
		const pick = await vscode.window.showQuickPick(session.platforms, { title: 'Select Platform' });
		if (pick) {
			await session.setSelection({ platform: pick });
		}
	});

	// -- launch ---------------------------------------------------------------------------------------------------
	register('ueToolkit.openEditor', () => launcher.openEditor());
	register('ueToolkit.buildAndOpenEditor', async () => {
		// A Blueprint-only project has nothing to compile; go straight to the editor.
		if (!session.selection.target) {
			return launcher.openEditor();
		}
		const result = await builds.buildEditorTarget();
		return result === 'success' ? launcher.openEditor() : false;
	});
	register('ueToolkit.launchGame', () => launcher.launchGame());
	register('ueToolkit.launchServerAndClient', () => launcher.launchServerAndClient());

	// -- misc -----------------------------------------------------------------------------------------------------
	register('ueToolkit.openDashboard', () => dashboard.openPanel());
	register('ueToolkit.refresh', () => session.refresh());
	register('ueToolkit.showLog', () => log.show());
	register('ueToolkit.openProjectFile', async () => {
		if (session.project) {
			await vscode.window.showTextDocument(vscode.Uri.file(session.project.file));
		}
	});

	await session.refresh();
	return { session, builds, dashboard, logView, debugging, tests };
}

/** What `activate` hands back; used by the integration tests. */
export interface ExtensionApi {
	session: Session;
	builds: BuildService;
	dashboard: Dashboard;
	logView: LogView;
	debugging: Debugging;
	tests: AutomationTests;
}

export function deactivate(): void {
	// Everything is disposed through context.subscriptions.
}
