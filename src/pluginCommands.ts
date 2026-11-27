// Enabling and disabling plugins in the .uproject, and adding references to plugins that ship with the engine.
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { setPluginEnabled } from './core/descriptor';
import { listEnginePlugins } from './core/project';
import type { EnginePlugin } from './core/project';
import type { Session } from './session';

const enginePluginCache = new Map<string, EnginePlugin[]>();

function restartHint(text: string): void {
	vscode.window.setStatusBarMessage(`$(plug) ${text} Restart the Unreal Editor for it to take effect.`, 8000);
}

/** Flips a plugin's Enabled flag in the .uproject. `arg` is the plugin name; without it the user picks one. */
export async function togglePlugin(session: Session, arg?: string): Promise<void> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage('No Unreal project (.uproject) was found in this workspace.');
		return;
	}
	const known = [
		...project.plugins.map((p) => ({ name: p.name, label: p.friendlyName, enabled: p.enabled, where: 'in this project' })),
		...project.externalPlugins.map((p) => ({ name: p.name, label: p.name, enabled: p.enabled, where: 'engine or Marketplace' })),
	];
	let plugin = known.find((p) => p.name === arg);
	if (!plugin) {
		if (known.length === 0) {
			void vscode.window.showInformationMessage(`${project.name} references no plugins. Use "Unreal: Add Engine Plugin…" to enable one.`);
			return;
		}
		const pick = await vscode.window.showQuickPick(
			known.map((p) => ({ label: `${p.enabled ? '$(pass-filled)' : '$(circle-large-outline)'} ${p.label}`, description: `${p.enabled ? 'enabled' : 'disabled'} · ${p.where}`, plugin: p })),
			{ title: 'Enable or Disable Plugin', placeHolder: 'Pick a plugin to flip its state', matchOnDescription: true },
		);
		plugin = pick?.plugin;
	}
	if (!plugin) {
		return;
	}
	const enable = !plugin.enabled;
	const text = await fs.readFile(project.file, 'utf8');
	await fs.writeFile(project.file, setPluginEnabled(text, plugin.name, enable), 'utf8');
	await session.refresh();
	restartHint(`${plugin.label} ${enable ? 'enabled' : 'disabled'} in ${path.basename(project.file)}.`);
}

/** Lets the user enable plugins that ship with the active engine. */
export async function addEnginePlugin(session: Session): Promise<void> {
	const { project, activeEngine: engine } = session;
	if (!project) {
		void vscode.window.showErrorMessage('No Unreal project (.uproject) was found in this workspace.');
		return;
	}
	if (!engine) {
		void vscode.window.showErrorMessage('Select an engine first: the list of plugins comes from the engine folder.');
		return;
	}

	let plugins = enginePluginCache.get(engine.id);
	if (!plugins) {
		plugins = await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Reading the plugins of ${engine.name}…` }, () => listEnginePlugins(engine.root));
		enginePluginCache.set(engine.id, plugins);
	}

	const enabled = new Set([...project.plugins, ...project.externalPlugins].filter((p) => p.enabled).map((p) => p.name));
	const candidates = plugins.filter((p) => !enabled.has(p.name));
	if (candidates.length === 0) {
		void vscode.window.showInformationMessage(plugins.length === 0 ? `No plugins were found in ${engine.root}.` : 'Every engine plugin is already enabled.');
		return;
	}
	const picked = await vscode.window.showQuickPick(
		candidates.map((p) => ({
			label: p.friendlyName,
			description: [p.friendlyName === p.name ? '' : p.name, p.category, p.enabledByDefault ? 'on by default' : ''].filter(Boolean).join(' · '),
			detail: p.description || undefined,
			plugin: p,
		})),
		{ title: `Add Engine Plugin — ${engine.name}`, placeHolder: `${candidates.length} plugins; type to search`, canPickMany: true, matchOnDescription: true, matchOnDetail: true },
	);
	if (!picked || picked.length === 0) {
		return;
	}

	let text = await fs.readFile(project.file, 'utf8');
	for (const item of picked) {
		text = setPluginEnabled(text, item.plugin.name, true);
	}
	await fs.writeFile(project.file, text, 'utf8');
	await session.refresh();
	restartHint(`Enabled ${picked.map((i) => i.plugin.name).join(', ')} in ${path.basename(project.file)}.`);
}
