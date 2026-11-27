import { execFile } from 'node:child_process';
import * as vscode from 'vscode';
import { LIVE_CODING_CONSOLE, TASKLIST_ARGS, chordScript, isImageListed } from './core/liveCoding';

function run(file: string, args: string[]): Promise<{ ok: boolean; stdout: string; stderr: string }> {
	return new Promise((resolve) => {
		execFile(file, args, { windowsHide: true, timeout: 15_000 }, (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr) }));
	});
}

/**
 * Asks the running editor to do a Live Coding compile by pressing its shortcut, Ctrl+Alt+F11. The result is
 * shown by the Live Coding console and the editor, not here.
 */
export async function liveCodingCompile(log: vscode.LogOutputChannel): Promise<boolean> {
	if (process.platform !== 'win32') {
		void vscode.window.showInformationMessage('Live Coding is a Windows feature of the Unreal Editor.');
		return false;
	}
	const listed = await run('tasklist', TASKLIST_ARGS);
	if (!isImageListed(listed.stdout, LIVE_CODING_CONSOLE)) {
		void vscode.window.showWarningMessage(
			'The Live Coding console is not running. Open the project in the Unreal Editor with Live Coding enabled (Editor Preferences → Live Coding), then try again.',
		);
		return false;
	}
	await vscode.workspace.saveAll(false);
	const sent = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', chordScript()]);
	if (!sent.ok) {
		log.error(`Live Coding: could not send the shortcut: ${sent.stderr.trim()}`);
		void vscode.window.showErrorMessage('Could not send Ctrl+Alt+F11 to the Live Coding console. See the extension log.');
		return false;
	}
	vscode.window.setStatusBarMessage('$(zap) Live Coding compile requested — the result appears in the Live Coding console', 8000);
	return true;
}
