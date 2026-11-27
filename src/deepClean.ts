// The "Deep Clean" command: pick generated folders, confirm, delete.
import * as path from 'node:path';
import * as vscode from 'vscode';
import { deletePaths, findCleanGroups, measure } from './core/clean';
import type { CleanGroup } from './core/clean';
import type { ProjectInfo } from './core/types';
import { formatBytes } from './core/util';
import type { BuildService } from './build';
import type { Session } from './session';

interface GroupItem extends vscode.QuickPickItem {
	group: CleanGroup;
	bytes: number;
}

function folders(count: number): string {
	return `${count} folder${count === 1 ? '' : 's'}`;
}

async function remove(project: ProjectInfo, paths: string[]): Promise<boolean> {
	const failures = await vscode.window.withProgress(
		{ location: vscode.ProgressLocation.Notification, title: 'Deep clean' },
		(progress) => deletePaths(project, paths, (p) => progress.report({ message: path.relative(project.dir, p) })),
	);
	if (failures.length > 0) {
		const lines = failures.map((f) => `${path.relative(project.dir, f.path)}: ${f.reason}`);
		void vscode.window.showErrorMessage(`Could not delete ${folders(failures.length)}.`, { modal: true, detail: lines.join('\n') });
		return false;
	}
	return true;
}

export async function deepClean(session: Session, build: BuildService): Promise<void> {
	const project = session.project;
	if (!project) {
		void vscode.window.showErrorMessage('No Unreal project (.uproject) was found in this workspace.');
		return;
	}
	if (build.state.running) {
		void vscode.window.showWarningMessage('A build is running. Cancel it before cleaning.');
		return;
	}

	const groups = await findCleanGroups(project);
	if (groups.length === 0) {
		void vscode.window.showInformationMessage(`${project.name} has no generated folders to delete.`);
		return;
	}

	const items = await vscode.window.withProgress({ location: vscode.ProgressLocation.Window, title: 'Measuring folders…' }, async () => {
		const deadline = Date.now() + 4000;
		const result: GroupItem[] = [];
		for (const group of groups) {
			const size = await measure(group.paths, deadline);
			const count = group.paths.length > 1 ? ` · ${folders(group.paths.length)}` : '';
			result.push({
				label: group.label,
				description: `${size.complete ? '' : 'more than '}${formatBytes(size.bytes)}${count}`,
				detail: group.detail,
				picked: group.recommended,
				group,
				bytes: size.bytes,
			});
		}
		return result;
	});

	const picked = await vscode.window.showQuickPick(items, {
		canPickMany: true,
		title: `Deep Clean — ${project.name}`,
		placeHolder: 'Choose what to delete',
		matchOnDetail: true,
	});
	if (!picked || picked.length === 0) {
		return;
	}

	const paths = picked.flatMap((i) => i.group.paths);
	const total = formatBytes(picked.reduce((sum, i) => sum + i.bytes, 0));
	const detail = [...picked.map((i) => `• ${i.label}`), '', 'The folders are deleted permanently, not moved to the recycle bin.'].join('\n');
	const choice = await vscode.window.showWarningMessage(
		`Delete ${folders(paths.length)} (about ${total}) from ${project.name}?`,
		{ modal: true, detail },
		'Delete',
	);
	if (choice !== 'Delete') {
		return;
	}
	if (await remove(project, paths)) {
		vscode.window.setStatusBarMessage(`$(check) Deleted ${folders(paths.length)} from ${project.name}`, 6000);
	}
}

/** Deletes Binaries and Intermediate of the project and its source plugins, without asking. */
export async function cleanBuildArtifacts(session: Session): Promise<boolean> {
	const project = session.project;
	if (!project) {
		return false;
	}
	const groups = (await findCleanGroups(project)).filter((g) => g.recommended);
	return remove(project, groups.flatMap((g) => g.paths));
}
