// Status bar: engine, target, configuration, platform, and a build button that turns into progress + cancel.
import * as vscode from 'vscode';
import type { BuildService } from './build';
import type { Session } from './session';

export class StatusBar implements vscode.Disposable {
	private readonly build: vscode.StatusBarItem;
	private readonly engine: vscode.StatusBarItem;
	private readonly target: vscode.StatusBarItem;
	private readonly configuration: vscode.StatusBarItem;
	private readonly platform: vscode.StatusBarItem;
	private readonly editor: vscode.StatusBarItem;
	private readonly disposables: vscode.Disposable[];

	constructor(
		private readonly session: Session,
		private readonly builds: BuildService,
	) {
		const item = (id: string, name: string, priority: number, command: string): vscode.StatusBarItem => {
			const created = vscode.window.createStatusBarItem(`ueToolkit.${id}`, vscode.StatusBarAlignment.Left, priority);
			created.name = `Unreal: ${name}`;
			created.command = command;
			return created;
		};
		this.engine = item('engine', 'Engine', 50, 'ueToolkit.selectEngine');
		this.target = item('target', 'Target', 49, 'ueToolkit.selectTarget');
		this.configuration = item('configuration', 'Configuration', 48, 'ueToolkit.selectConfiguration');
		this.platform = item('platform', 'Platform', 47, 'ueToolkit.selectPlatform');
		this.build = item('build', 'Build', 46, 'ueToolkit.build');
		this.editor = item('editor', 'Open Editor', 45, 'ueToolkit.openEditor');
		this.editor.text = '$(play)';
		this.editor.tooltip = 'Open Unreal Editor';

		this.disposables = [
			this.build,
			this.engine,
			this.target,
			this.configuration,
			this.platform,
			this.editor,
			session.onDidChange(() => this.update()),
			builds.onDidChangeState(() => this.update()),
			builds.onDidProgress(() => this.updateBuild()),
			vscode.workspace.onDidChangeConfiguration((e) => {
				if (e.affectsConfiguration('ueToolkit.statusBar')) {
					this.update();
				}
			}),
		];
		this.update();
	}

	dispose(): void {
		this.disposables.forEach((d) => d.dispose());
	}

	private update(): void {
		const all = [this.engine, this.target, this.configuration, this.platform, this.build, this.editor];
		const enabled = vscode.workspace.getConfiguration('ueToolkit').get<boolean>('statusBar.enabled', true);
		const { project, activeEngine, selection } = this.session;
		if (!enabled || !project) {
			all.forEach((i) => i.hide());
			return;
		}

		this.engine.text = `$(circuit-board) ${activeEngine ? activeEngine.name : 'No engine'}`;
		this.engine.tooltip = activeEngine ? `Unreal Engine ${activeEngine.versionLabel}\n${activeEngine.root}\nClick to change` : 'Select an Unreal Engine';
		this.engine.backgroundColor =
			!activeEngine || this.session.engineMismatch ? new vscode.ThemeColor('statusBarItem.warningBackground') : undefined;
		if (activeEngine && this.session.engineMismatch) {
			this.engine.tooltip = `${this.engine.tooltip}\n\nThe .uproject is associated with "${project.engineAssociation}".`;
		}
		this.engine.show();

		const buildable = selection.target !== undefined;
		if (buildable) {
			this.target.text = `$(target) ${selection.target}`;
			this.target.tooltip = 'Build target — click to change';
			this.configuration.text = selection.configuration;
			this.configuration.tooltip = 'Build configuration — click to change';
			this.platform.text = selection.platform;
			this.platform.tooltip = 'Platform — click to change';
			[this.target, this.configuration, this.platform, this.build].forEach((i) => i.show());
		} else {
			[this.target, this.configuration, this.platform, this.build].forEach((i) => i.hide());
		}
		this.editor.show();
		this.updateBuild();
	}

	private updateBuild(): void {
		const state = this.builds.state;
		if (!state.running) {
			this.build.text = '$(tools) Build';
			this.build.tooltip = `Build ${this.session.selection.target ?? ''} (Ctrl+Alt+B)`;
			this.build.command = 'ueToolkit.build';
			return;
		}
		const p = state.progress;
		const percent = p && p.total > 0 ? ` ${Math.floor((p.current / p.total) * 100)}%` : '';
		this.build.text = `$(sync~spin)${percent} Cancel`;
		this.build.tooltip = `${state.label}${p ? ` — ${p.current}/${p.total}` : ''}\nClick to cancel`;
		this.build.command = 'ueToolkit.cancelBuild';
	}
}
