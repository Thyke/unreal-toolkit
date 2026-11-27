// Runs a build script as a child process and reports its output line by line.
import { execFile, spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { spawnSpec } from './commands';
import { LineSplitter } from './output';

export interface RunOptions {
	script: string;
	args: string[];
	cwd: string;
	onLine: (line: string) => void;
	env?: NodeJS.ProcessEnv;
}

export interface RunHandle {
	/** Resolves with the exit code; a process that could not be started resolves with -1 after reporting why. */
	done: Promise<number>;
	kill: () => void;
}

/** Ends the process together with everything it started (UnrealBuildTool spawns compilers and linkers). */
function killTree(child: ChildProcess): void {
	if (child.pid === undefined || child.exitCode !== null) {
		return;
	}
	if (process.platform === 'win32') {
		execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => undefined);
	} else {
		try {
			process.kill(-child.pid, 'SIGTERM');
		} catch {
			child.kill('SIGTERM');
		}
	}
}

export function runProcess(options: RunOptions): RunHandle {
	let child: ChildProcess;
	try {
		const spec = spawnSpec(options.script, options.args);
		child = spawn(spec.command, spec.args, {
			cwd: options.cwd,
			env: options.env ?? process.env,
			windowsHide: true,
			windowsVerbatimArguments: spec.verbatim,
			detached: process.platform !== 'win32',
			stdio: ['ignore', 'pipe', 'pipe'],
		});
	} catch (error) {
		options.onLine(`Failed to start ${options.script}: ${(error as Error).message}`);
		return { done: Promise.resolve(-1), kill: () => undefined };
	}

	const done = new Promise<number>((resolve) => {
		const pipes = [child.stdout, child.stderr].map((stream) => {
			const splitter = new LineSplitter();
			stream?.setEncoding('utf8');
			stream?.on('data', (chunk: string) => splitter.push(chunk).forEach(options.onLine));
			return splitter;
		});
		let settled = false;
		const finish = (code: number): void => {
			if (settled) {
				return;
			}
			settled = true;
			pipes.forEach((p) => p.flush().forEach(options.onLine));
			resolve(code);
		};
		child.on('error', (error) => {
			options.onLine(`Failed to start ${options.script}: ${error.message}`);
			finish(-1);
		});
		child.on('close', (code, signal) => finish(code ?? (signal ? 1 : 0)));
	});

	return { done, kill: () => killTree(child) };
}
