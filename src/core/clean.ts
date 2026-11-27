// Working out which generated folders of a project can be deleted, measuring them, and deleting them.
import { promises as fs } from 'node:fs';
import * as path from 'node:path';
import type { ProjectInfo } from './types';
import { isDirectory, isInside } from './util';

/** Folder names this module is ever allowed to delete. */
const DELETABLE = new Set(['binaries', 'intermediate', 'deriveddatacache', 'saved', '.vs']);

export interface CleanGroup {
	id: 'binaries' | 'intermediate' | 'ddc' | 'saved' | 'vs' | 'pluginBinaries' | 'pluginIntermediate';
	label: string;
	detail: string;
	/** Ticked by default in the picker. */
	recommended: boolean;
	paths: string[];
}

/**
 * Lists what exists on disk, grouped the way it is offered to the user. Plugins without a Source folder are
 * left alone: their Binaries are shipped, not built, and could not be regenerated.
 */
export async function findCleanGroups(project: ProjectInfo): Promise<CleanGroup[]> {
	const present = async (paths: string[]): Promise<string[]> => {
		const flags = await Promise.all(paths.map(isDirectory));
		return paths.filter((_p, i) => flags[i]);
	};
	const inProject = (name: string): string => path.join(project.dir, name);
	const builtPlugins = project.plugins.filter((p) => p.hasSource);

	const groups: CleanGroup[] = [
		{ id: 'binaries', label: 'Binaries', detail: 'Compiled modules of the project. Rebuilt by the next build.', recommended: true, paths: [inProject('Binaries')] },
		{
			id: 'intermediate',
			label: 'Intermediate',
			detail: 'Object files, generated headers and project files. Rebuilt by the next build.',
			recommended: true,
			paths: [inProject('Intermediate')],
		},
		{
			id: 'pluginBinaries',
			label: 'Plugins: Binaries',
			detail: 'Compiled modules of project plugins that have source code.',
			recommended: true,
			paths: builtPlugins.map((p) => path.join(p.dir, 'Binaries')),
		},
		{
			id: 'pluginIntermediate',
			label: 'Plugins: Intermediate',
			detail: 'Object files and generated headers of project plugins that have source code.',
			recommended: true,
			paths: builtPlugins.map((p) => path.join(p.dir, 'Intermediate')),
		},
		{
			id: 'ddc',
			label: 'DerivedDataCache',
			detail: 'Local cache of cooked asset data. Shaders and assets are re-derived the next time the editor opens.',
			recommended: false,
			paths: [inProject('DerivedDataCache')],
		},
		{
			id: 'saved',
			label: 'Saved',
			detail: 'Logs, autosaves, crash reports, local editor settings and save games. Not regenerated.',
			recommended: false,
			paths: [inProject('Saved')],
		},
		{ id: 'vs', label: '.vs', detail: 'Visual Studio caches.', recommended: false, paths: [inProject('.vs')] },
	];
	for (const group of groups) {
		group.paths = await present(group.paths);
	}
	return groups.filter((g) => g.paths.length > 0);
}

/** Refuses anything that is not one of the known generated folders inside the project. */
export function isSafeToDelete(project: ProjectInfo, target: string): boolean {
	const resolved = path.resolve(target);
	return resolved !== path.resolve(project.dir) && isInside(project.dir, resolved) && DELETABLE.has(path.basename(resolved).toLowerCase());
}

export interface Measured {
	bytes: number;
	/** False when the time budget ran out before everything was counted. */
	complete: boolean;
}

/** Adds up file sizes below the given folders until `deadline` (epoch ms). */
export async function measure(paths: string[], deadline: number): Promise<Measured> {
	const result: Measured = { bytes: 0, complete: true };
	const walk = async (dir: string): Promise<void> => {
		if (Date.now() > deadline) {
			result.complete = false;
			return;
		}
		let entries;
		try {
			entries = await fs.readdir(dir, { withFileTypes: true });
		} catch {
			return;
		}
		const files: string[] = [];
		for (const entry of entries) {
			const full = path.join(dir, entry.name);
			if (entry.isDirectory()) {
				await walk(full);
			} else if (entry.isFile()) {
				files.push(full);
			}
		}
		const sizes = await Promise.all(files.map((f) => fs.stat(f).then((s) => s.size, () => 0)));
		result.bytes += sizes.reduce((a, b) => a + b, 0);
	};
	for (const p of paths) {
		await walk(p);
	}
	return result;
}

export interface DeleteFailure {
	path: string;
	reason: string;
}

export async function deletePaths(project: ProjectInfo, paths: string[], onProgress?: (path: string) => void): Promise<DeleteFailure[]> {
	const failures: DeleteFailure[] = [];
	for (const target of paths) {
		if (!isSafeToDelete(project, target)) {
			failures.push({ path: target, reason: 'not a generated folder of this project' });
			continue;
		}
		onProgress?.(target);
		try {
			await fs.rm(target, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			failures.push({ path: target, reason: code === 'EBUSY' || code === 'EPERM' || code === 'ENOTEMPTY' ? 'in use — close the Unreal Editor and try again' : (error as Error).message });
		}
	}
	return failures;
}
