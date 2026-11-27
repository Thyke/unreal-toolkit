// Debug configurations for the C++ debuggers VS Code extensions provide. Pure builders, no vscode imports.
import * as path from 'node:path';

/** cppvsdbg / cppdbg come with Microsoft's C/C++ extension, lldb with CodeLLDB. */
export type DebuggerKind = 'cppvsdbg' | 'cppdbg' | 'lldb';

export interface DebugTarget {
	engineRoot: string;
	/** Installed (Launcher) engines were built on Epic's machines; their symbols need a source path mapping. */
	installed: boolean;
	projectDir: string;
	projectName: string;
}

type Config = Record<string, unknown>;

/** Which debugger to use, given the extensions that are installed. */
export function pickDebugger(platform: NodeJS.Platform, has: { cpptools: boolean; codelldb: boolean }, preferred?: string): DebuggerKind | undefined {
	const native: DebuggerKind = platform === 'win32' ? 'cppvsdbg' : 'cppdbg';
	if (preferred === 'lldb') {
		return has.codelldb ? 'lldb' : undefined;
	}
	if (preferred === 'cppvsdbg' || preferred === 'cppdbg') {
		return has.cpptools ? native : undefined;
	}
	return has.cpptools ? native : has.codelldb ? 'lldb' : undefined;
}

function common(kind: DebuggerKind, target: DebugTarget, platform: NodeJS.Platform): Config {
	if (kind === 'cppvsdbg') {
		const config: Config = { visualizerFile: path.join(target.engineRoot, 'Engine', 'Extras', 'VisualStudioDebugging', 'Unreal.natvis') };
		if (target.installed) {
			// The same mappings the engine writes into the launch configurations it generates.
			config.sourceFileMap = {
				'D:\\build\\++UE5\\Sync': target.engineRoot,
				'Z:\\UEVFS\\Root': target.engineRoot,
				[`Z:\\UEVFS\\${target.projectName}`]: target.projectDir,
			};
		}
		return config;
	}
	if (kind === 'cppdbg') {
		return { MIMode: platform === 'darwin' ? 'lldb' : 'gdb' };
	}
	return {};
}

export function launchConfig(name: string, kind: DebuggerKind, program: string, args: string[], target: DebugTarget, platform: NodeJS.Platform = process.platform): Config {
	return { name, type: kind, request: 'launch', program, args, cwd: target.engineRoot, ...common(kind, target, platform) };
}

export function attachConfig(name: string, kind: DebuggerKind, processId: number | string, program: string, target: DebugTarget, platform: NodeJS.Platform = process.platform): Config {
	const base: Config = { name, type: kind, request: 'attach', ...common(kind, target, platform) };
	if (kind === 'lldb') {
		return { ...base, pid: processId };
	}
	if (kind === 'cppdbg') {
		return { ...base, program, processId };
	}
	return { ...base, processId };
}

/**
 * Configurations written into launch.json. They read the engine and project through command variables, so they
 * keep working when another engine is selected in the dashboard.
 */
export function workspaceConfigs(kind: DebuggerKind, target: DebugTarget, gameArgs: string[], platform: NodeJS.Platform = process.platform): Config[] {
	const variable: DebugTarget = { ...target, engineRoot: '${command:ueToolkit.engineRoot}', projectDir: '${command:ueToolkit.projectDir}' };
	const program = '${command:ueToolkit.editorExecutable}';
	const project = '${command:ueToolkit.projectFile}';
	const fix = (config: Config): Config => {
		// path.join would mangle the ${command:…} variables; rebuild the one path that uses them.
		if (config.visualizerFile) {
			config.visualizerFile = '${command:ueToolkit.engineRoot}/Engine/Extras/VisualStudioDebugging/Unreal.natvis';
		}
		return config;
	};
	return [
		fix({ ...launchConfig('Unreal: Debug Editor', kind, program, [project], variable, platform), preLaunchTask: 'Unreal: Build' }),
		fix({ ...launchConfig('Unreal: Debug Standalone Game', kind, program, [project, '-game', ...gameArgs], variable, platform), preLaunchTask: 'Unreal: Build' }),
		fix(attachConfig('Unreal: Attach to Process', kind, '${command:pickProcess}', program, variable, platform)),
	];
}

export interface EditorProcess {
	pid: number;
	name: string;
	commandLine: string;
}

/** Parses `Get-CimInstance Win32_Process | ConvertTo-Json` output (one object or an array). */
export function parseProcessJson(json: string): EditorProcess[] {
	if (!json.trim()) {
		return [];
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(json);
	} catch {
		return [];
	}
	const rows = Array.isArray(parsed) ? parsed : [parsed];
	return rows
		.map((row: Record<string, unknown>) => ({ pid: Number(row.ProcessId), name: String(row.Name ?? ''), commandLine: String(row.CommandLine ?? '') }))
		.filter((p) => Number.isFinite(p.pid) && p.pid > 0);
}

/** Parses `ps -eo pid=,args=` output, keeping Unreal editor processes. */
export function parsePsOutput(output: string): EditorProcess[] {
	const found: EditorProcess[] = [];
	for (const line of output.split('\n')) {
		const m = /^\s*(\d+)\s+(.*)$/.exec(line);
		if (m && /(UnrealEditor|UE4Editor)/.test(m[2])) {
			found.push({ pid: Number(m[1]), name: path.basename(m[2].split(' ')[0]), commandLine: m[2] });
		}
	}
	return found;
}

/** Editor processes that were started for this project come first. */
export function rankProcesses(processes: EditorProcess[], projectFile: string): EditorProcess[] {
	// Split on both separators: path.basename only knows the separator of the system it runs on.
	const needle = (projectFile.split(/[\\/]/).pop() ?? projectFile).toLowerCase();
	const score = (p: EditorProcess): number => (p.commandLine.toLowerCase().includes(needle) ? 0 : 1);
	return [...processes].sort((a, b) => score(a) - score(b) || a.pid - b.pid);
}
