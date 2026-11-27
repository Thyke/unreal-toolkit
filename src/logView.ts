// The "Unreal Log" view in the bottom panel: follows Saved/Logs/<Project>.log and shows it filtered.
import { randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { LogTail } from './core/logTail';
import type { Session } from './session';

export type LogToWebview =
	| { type: 'reset'; file: string; skipped: boolean }
	| { type: 'lines'; lines: string[] }
	| { type: 'none'; reason: string };

export type LogFromWebview = { type: 'ready' } | { type: 'pick' } | { type: 'open' } | { type: 'reveal' };

export class LogView implements vscode.WebviewViewProvider, vscode.Disposable {
	static readonly viewId = 'ueToolkit.log';

	/** How many times the webview finished loading and asked for content; used by the tests. */
	readyCount = 0;
	/** Lines sent to the webview since the last reset; used by the tests. */
	linesSent = 0;

	private readonly media: vscode.Uri;
	private readonly disposables: vscode.Disposable[];
	private view: vscode.WebviewView | undefined;
	private tail: LogTail | undefined;
	/** A log chosen by hand; undefined means "the current log of the project". */
	private chosen: string | undefined;
	private projectFile: string | undefined;

	constructor(
		context: vscode.ExtensionContext,
		private readonly session: Session,
	) {
		this.media = vscode.Uri.joinPath(context.extensionUri, 'media');
		this.disposables = [
			vscode.window.registerWebviewViewProvider(LogView.viewId, this, { webviewOptions: { retainContextWhenHidden: true } }),
			session.onDidChange(() => {
				// A different project means a different log.
				if (this.session.project?.file !== this.projectFile) {
					this.chosen = undefined;
					this.restart();
				}
			}),
		];
	}

	dispose(): void {
		this.tail?.stop();
		this.disposables.forEach((d) => d.dispose());
	}

	async show(): Promise<void> {
		await vscode.commands.executeCommand(`${LogView.viewId}.focus`);
	}

	resolveWebviewView(view: vscode.WebviewView): void {
		this.view = view;
		view.webview.options = { enableScripts: true, localResourceRoots: [this.media] };
		view.webview.onDidReceiveMessage((message: LogFromWebview) => void this.receive(message));
		view.webview.html = this.html(view.webview);
		view.onDidDispose(() => {
			this.view = undefined;
			this.tail?.stop();
			this.tail = undefined;
		});
	}

	private logsDir(): string | undefined {
		return this.session.project ? path.join(this.session.project.dir, 'Saved', 'Logs') : undefined;
	}

	private currentFile(): string | undefined {
		const project = this.session.project;
		return this.chosen ?? (project ? path.join(project.dir, 'Saved', 'Logs', `${project.name}.log`) : undefined);
	}

	private post(message: LogToWebview): void {
		void this.view?.webview.postMessage(message);
	}

	/** Stops following the old file and starts on the current one. */
	private restart(): void {
		this.tail?.stop();
		this.tail = undefined;
		this.projectFile = this.session.project?.file;
		if (!this.view) {
			return;
		}
		const file = this.currentFile();
		if (!file) {
			this.post({ type: 'none', reason: 'Open a folder with an Unreal project to see its log here.' });
			return;
		}
		// Shown until the file appears: the editor creates it when it starts.
		this.post({ type: 'reset', file, skipped: false });
		this.linesSent = 0;
		this.tail = new LogTail(file, (event) => {
			if (event.reset) {
				this.linesSent = 0;
				this.post({ type: 'reset', file, skipped: event.skipped });
			}
			if (event.lines.length > 0) {
				this.linesSent += event.lines.length;
				this.post({ type: 'lines', lines: event.lines });
			}
		});
		this.tail.start();
	}

	async pickFile(): Promise<void> {
		const dir = this.logsDir();
		if (!dir) {
			void vscode.window.showErrorMessage('No Unreal project (.uproject) was found in this workspace.');
			return;
		}
		let names: string[] = [];
		try {
			names = (await fs.readdir(dir)).filter((n) => /\.log$/i.test(n));
		} catch {
			// no Saved/Logs yet
		}
		if (names.length === 0) {
			void vscode.window.showInformationMessage('There are no log files yet. The project writes them to Saved/Logs when the editor or the game runs.');
			return;
		}
		const files = await Promise.all(
			names.map(async (name) => {
				const full = path.join(dir, name);
				const stat = await fs.stat(full).catch(() => undefined);
				return { name, full, time: stat?.mtimeMs ?? 0, size: stat?.size ?? 0 };
			}),
		);
		files.sort((a, b) => b.time - a.time);
		const current = `${this.session.project?.name}.log`;
		const pick = await vscode.window.showQuickPick(
			files.map((f) => ({
				label: f.name,
				description: `${f.name === current ? 'current session · ' : ''}${new Date(f.time).toLocaleString()} · ${(f.size / 1024).toFixed(0)} KB`,
				full: f.full,
				isCurrent: f.name === current,
			})),
			{ title: 'Unreal Log — choose a file', placeHolder: 'Newest first' },
		);
		if (pick) {
			this.chosen = pick.isCurrent ? undefined : pick.full;
			await this.show();
			this.restart();
		}
	}

	private async receive(message: LogFromWebview): Promise<void> {
		const file = this.currentFile();
		switch (message.type) {
			case 'ready':
				this.readyCount++;
				this.restart();
				break;
			case 'pick':
				await this.pickFile();
				break;
			case 'open':
				if (file) {
					await vscode.window.showTextDocument(vscode.Uri.file(file)).then(undefined, () =>
						vscode.window.showInformationMessage(`${path.basename(file)} does not exist yet. It is created when the editor or the game starts.`),
					);
				}
				break;
			case 'reveal':
				if (file) {
					await vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(file));
				}
				break;
		}
	}

	private html(webview: vscode.Webview): string {
		const nonce = randomBytes(16).toString('base64');
		const uri = (name: string): string => webview.asWebviewUri(vscode.Uri.joinPath(this.media, name)).toString();
		const csp = [`default-src 'none'`, `style-src ${webview.cspSource}`, `font-src ${webview.cspSource}`, `script-src 'nonce-${nonce}'`].join('; ');
		return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<link rel="stylesheet" href="${uri('codicon.css')}">
<link rel="stylesheet" href="${uri('main.css')}">
<link rel="stylesheet" href="${uri('log.css')}">
<title>Unreal Log</title>
</head>
<body class="surface-log">
<div id="app"></div>
<script nonce="${nonce}" src="${uri('log.js')}"></script>
</body>
</html>`;
	}
}
