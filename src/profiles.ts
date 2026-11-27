// Packaging profiles live in the `ueToolkit.packaging.profiles` workspace setting.
import * as vscode from 'vscode';
import { hostPlatform } from './core/engines';
import { normalizeProfile } from './core/uat';
import type { PackageProfile } from './core/uat';

export function readProfiles(): PackageProfile[] {
	const raw = vscode.workspace.getConfiguration('ueToolkit').get<unknown[]>('packaging.profiles') ?? [];
	return raw.map((entry) => normalizeProfile(entry, hostPlatform())).filter((p): p is PackageProfile => p !== undefined);
}

/** Adds the profile, or replaces the one of the same name. */
export async function saveProfile(profile: PackageProfile): Promise<void> {
	const others = readProfiles().filter((p) => p.name !== profile.name);
	const target = vscode.workspace.workspaceFolders?.length ? vscode.ConfigurationTarget.Workspace : vscode.ConfigurationTarget.Global;
	await vscode.workspace.getConfiguration('ueToolkit').update('packaging.profiles', [...others, profile], target);
}
