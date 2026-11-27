// Hosts the dashboard webview, both as the sidebar view and as a full editor tab.
import { randomBytes } from 'node:crypto';
import * as vscode from 'vscode';
import type { BuildService } from './build';
import type { DashboardState, FromWebview, ToWebview } from './core/types';
import { isInside } from './core/util';
import type { Session } from './session';

/** Commands the webview is allowed to trigger. */
const ALLOWED_COMMANDS = new Set([
	'ueToolkit.build',
	'ueToolkit.rebuild',
	'ueToolkit.clean',
	'ueToolkit.cancelBuild',
	'ueToolkit.buildModule',
	'ueToolkit.generateProjectFiles',
	'ueToolkit.generateCompileCommands',
	'ueToolkit.deepClean',
	'ueToolkit.selectEngine',
	'ueToolkit.addEngine',
	'ueToolkit.removeEngine',
	'ueToolkit.rescanEngines',
	'ueToolkit.revealEngine',
	'ueToolkit.switchEngineVersion',
	'ueToolkit.selectProject',
	'ueToolkit.openEditor',
	'ueToolkit.buildAndOpenEditor',
	'ueToolkit.launchGame',
	'ueToolkit.launchServerAndClient',
	'ueToolkit.refresh',
	'ueToolkit.showLog',
	'ueToolkit.generateHeaders',
	'ueToolkit.debugEditor',
	'ueToolkit.attachDebugger',
	'ueToolkit.newClass',
	'ueToolkit.newModule',
	'ueToolkit.newPlugin',
	'ueToolkit.togglePlugin',
	'ueToolkit.addEnginePlugin',
	'ueToolkit.showProjectLog',
	'ueToolkit.packageProject',
	'ueToolkit.packagePlugin',
	'ueToolkit.runCommandlet',
	'ueToolkit.engineTasks',
	'ueToolkit.liveCodingCompile',
	'ueToolkit.refreshTests',
	'workbench.actions.view.problems',
	'workbench.action.files.openFolder',
]);

export class Dashboard implements vscode.WebviewViewProvider, vscode.Disposable {
	static readonly viewId = 'ueToolkit.dashboard';

	/** How many times a webview finished loading its script and asked for state. */
	readyCount = 0;

	private readonly webviews = new Set<vscode.Webview>();
	private readonly media: vscode.Uri;
	private readonly disposables: vscode.Disposable[];
	private panel: vscode.WebviewPanel | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly session: Session,
		private readonly builds: BuildService,
	) {
		this.media = vscode.Uri.joinPath(context.extensionUri, 'media');
		this.disposables = [
			vscode.window.registerWebviewViewProvider(Dashboard.viewId, this, { webviewOptions: { retainContextWhenHidden: true } }),
			session.onDidChange(() => this.postState()),
			builds.onDidChangeState(() => this.postState()),
			builds.onDidProgress((build) => this.post({ type: 'build', build })),
		];
	}

	dispose(): void {
		this.panel?.dispose();
		this.disposables.forEach((d) => d.dispose());
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.attach(view.webview, 'view');
		view.onDidDispose(() => this.webviews.delete(view.webview));
	}

	openPanel(): void {
		if (this.panel) {
			this.panel.reveal();
			return;
		}
		const panel = vscode.window.createWebviewPanel('ueToolkit.dashboardPanel', 'Unreal', vscode.ViewColumn.Active, {
			enableScripts: true,
			retainContextWhenHidden: true,
			localResourceRoots: [this.media],
		});
		panel.iconPath = vscode.Uri.joinPath(this.context.extensionUri, 'resources', 'unreal.svg');
		this.panel = panel;
		this.attach(panel.webview, 'panel');
		panel.onDidDispose(() => {
			this.webviews.delete(panel.webview);
			this.panel = undefined;
		});
	}

	private attach(webview: vscode.Webview, surface: 'view' | 'panel'): void {
		webview.options = { enableScripts: true, localResourceRoots: [this.media] };
		webview.onDidReceiveMessage((message: FromWebview) => void this.receive(message, webview));
		webview.html = this.html(webview, surface);
		this.webviews.add(webview);
	}

	private state(): DashboardState {
		const s = this.session;
		return {
			hasWorkspace: (vscode.workspace.workspaceFolders?.length ?? 0) > 0,
			project: s.project,
			projectCount: s.projectFiles.length,
			engines: s.engines,
			activeEngineId: s.activeEngine?.id,
			associatedEngineId: s.associatedEngine?.id,
			selection: s.selection,
			configurations: s.configurations,
			platforms: s.platforms,
			build: this.builds.state,
		};
	}

	private post(message: ToWebview, only?: vscode.Webview): void {
		for (const webview of only ? [only] : this.webviews) {
			void webview.postMessage(message);
		}
	}

	private postState(only?: vscode.Webview): void {
		this.post({ type: 'state', state: this.state() }, only);
	}

	/** Files the webview may ask to open: anything in the project or in a known engine. */
	private isKnownPath(target: string): boolean {
		const roots = [this.session.project?.dir, ...this.session.engines.map((e) => e.root)].filter((r): r is string => !!r);
		return roots.some((root) => isInside(root, target));
	}

	private async receive(message: FromWebview, webview: vscode.Webview): Promise<void> {
		switch (message.type) {
			case 'ready':
				this.readyCount++;
				this.postState(webview);
				break;
			case 'command':
				if (ALLOWED_COMMANDS.has(message.command)) {
					await vscode.commands.executeCommand(message.command, ...(message.arg === undefined ? [] : [message.arg]));
				}
				break;
			case 'select':
				if (message.key === 'engine') {
					await this.session.setActiveEngine(message.value);
				} else {
					await this.session.setSelection({ [message.key]: message.value });
				}
				break;
			case 'open':
				if (this.isKnownPath(message.path)) {
					await vscode.window.showTextDocument(vscode.Uri.file(message.path), { preview: true });
				}
				break;
			case 'reveal':
				if (this.isKnownPath(message.path)) {
					await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(message.path));
				}
				break;
		}
	}

	private html(webview: vscode.Webview, surface: 'view' | 'panel'): string {
		const nonce = randomBytes(16).toString('base64');
		const uri = (name: string): string => webview.asWebviewUri(vscode.Uri.joinPath(this.media, name)).toString();
		const csp = [
			`default-src 'none'`,
			`style-src ${webview.cspSource}`,
			`font-src ${webview.cspSource}`,
			`img-src ${webview.cspSource} data:`,
			`script-src 'nonce-${nonce}'`,
		].join('; ');
		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('codicon.css')}">
<link rel="stylesheet" href="${uri('main.css')}">
<title>Unreal</title>
</head>
<body class="surface-${surface}">
<div id="app"></div>
<script nonce="${nonce}" src="${uri('main.js')}"></script>
</body>
</html>`;
	}
}
