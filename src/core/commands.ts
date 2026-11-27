// Pure builders for UnrealBuildTool / editor command lines and the option lists offered in the UI.
import * as path from 'node:path';
import type { EngineInstall, TargetType } from './types';

export interface Selection {
	target: string;
	platform: string;
	configuration: string;
}

/**
 * Configurations that can actually be built. An installed (Launcher) engine ships no Debug or Test binaries
 * for the engine itself, so those are only offered for source engines.
 */
export function configurationsFor(targetType: TargetType | undefined, engineKind: EngineInstall['kind'] | undefined): string[] {
	const editor = targetType === 'Editor';
	if (engineKind === 'source') {
		return editor ? ['Debug', 'DebugGame', 'Development'] : ['Debug', 'DebugGame', 'Development', 'Test', 'Shipping'];
	}
	return editor ? ['DebugGame', 'Development'] : ['DebugGame', 'Development', 'Shipping'];
}

export function platformsFor(targetType: TargetType | undefined, host: string): string[] {
	if (targetType === 'Editor' || targetType === 'Program') {
		return [host];
	}
	switch (host) {
		case 'Win64':
			return ['Win64', 'Linux', 'LinuxArm64', 'Android'];
		case 'Mac':
			return ['Mac', 'IOS', 'Android'];
		default:
			return ['Linux', 'LinuxArm64', 'Android'];
	}
}

export function ubtBuildArgs(sel: Selection, uproject: string, opts: { clean?: boolean; module?: string; headersOnly?: boolean; extra?: string[] } = {}): string[] {
	const args = [sel.target, sel.platform, sel.configuration, `-Project=${uproject}`, '-WaitMutex'];
	if (opts.headersOnly) {
		// Target setup runs UnrealHeaderTool; -SkipBuild stops before anything is compiled.
		args.push('-SkipBuild');
	}
	if (opts.module) {
		args.push(`-Module=${opts.module}`);
	}
	if (opts.clean) {
		args.push('-Clean');
	}
	return [...args, ...(opts.extra ?? [])];
}

/** `default` leaves the choice to the engine, which follows the editor's Source Code preference. */
export type ProjectFileFormat = 'vscode' | 'visualstudio' | 'default';
export const PROJECT_FILE_FORMATS: ProjectFileFormat[] = ['vscode', 'visualstudio', 'default'];

/**
 * Same switches UnrealVersionSelector uses: `-rocket` for an installed engine, `-engine` for a source build.
 * The format is always spelled out with -ProjectFileFormat, which every engine version understands; the
 * shorthand `-VisualStudio` only exists from 5.7 on.
 */
export function ubtProjectFilesArgs(uproject: string, engineKind: EngineInstall['kind'], format: ProjectFileFormat): string[] {
	const args = ['-ProjectFiles', `-Project=${uproject}`, '-Game', engineKind === 'installed' ? '-Rocket' : '-Engine', '-Progress'];
	if (format === 'vscode') {
		args.push('-ProjectFileFormat=VisualStudioCode');
	} else if (format === 'visualstudio') {
		args.push('-ProjectFileFormat=VisualStudio');
	}
	return args;
}

export function ubtClangDatabaseArgs(sel: Selection, uproject: string, outputDir: string): string[] {
	return ['-Mode=GenerateClangDatabase', `-Project=${uproject}`, sel.target, sel.platform, sel.configuration, `-OutputDir=${outputDir}`];
}

export function editorArgs(uproject: string, extra: string[] = []): string[] {
	return [uproject, ...extra];
}

export function gameArgs(uproject: string, extra: string[] = []): string[] {
	return [uproject, '-game', ...extra];
}

export function serverArgs(uproject: string): string[] {
	return [uproject, '-server', '-log'];
}

export function clientArgs(uproject: string, extra: string[] = []): string[] {
	return [uproject, '127.0.0.1', '-game', ...extra];
}

/** Quotes one argument for cmd.exe. Double quotes cannot be represented safely there, so they are rejected. */
export function quoteCmdArg(arg: string): string {
	if (arg.includes('"')) {
		throw new Error(`Argument contains a double quote and cannot be passed to cmd.exe: ${arg}`);
	}
	return /^[A-Za-z0-9_\-=:.\\/+,]+$/.test(arg) ? arg : `"${arg}"`;
}

export interface SpawnSpec {
	command: string;
	args: string[];
	/** Arguments are already quoted for cmd.exe and must be passed through untouched. */
	verbatim: boolean;
}

/**
 * How to start a build script. Batch files have to go through cmd.exe; the whole command is wrapped in one
 * extra pair of quotes because `cmd /s /c "…"` strips exactly the outer pair. `chcp 65001` makes the tools
 * write UTF-8 so non-ASCII paths and messages survive.
 */
export function spawnSpec(script: string, args: string[], platform: NodeJS.Platform = process.platform, comspec = process.env.ComSpec): SpawnSpec {
	// Only batch files need cmd.exe. Executables are started directly, which also lifts cmd's 8191-character limit.
	if (platform !== 'win32' || !/\.(bat|cmd)$/i.test(script)) {
		return { command: script, args, verbatim: false };
	}
	if (script.includes('"')) {
		throw new Error(`Script path contains a double quote: ${script}`);
	}
	const line = [`"${script}"`, ...args.map(quoteCmdArg)].join(' ');
	return { command: comspec || 'cmd.exe', args: ['/d', '/s', '/c', `"chcp 65001>nul & ${line}"`], verbatim: true };
}

/** Text shown to the user for a command, for the terminal header and logs. */
export function displayCommand(script: string, args: string[]): string {
	return [path.basename(script), ...args.map((a) => (/\s/.test(a) ? `"${a}"` : a))].join(' ');
}
