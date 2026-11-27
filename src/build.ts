// Runs UnrealBuildTool jobs as VS Code tasks: output goes to a task terminal, errors to the Problems panel,
// progress to the dashboard and status bar.
import { existsSync, promises as fs } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { displayCommand, ubtBuildArgs, ubtClangDatabaseArgs, ubtProjectFilesArgs } from './core/commands';
import type { ProjectFileFormat } from './core/commands';
import { COMMANDLETS, ENGINE_TASKS, commandletArgs } from './core/editorCmd';
import { editorCmdCandidates, enginePaths, hostPlatform, uatScript } from './core/engines';
import { parseBuildLine } from './core/output';
import { runProcess } from './core/runner';
import type { RunHandle } from './core/runner';
import type { BuildAction, BuildResult, BuildState, EngineInstall, ProjectInfo } from './core/types';
import { buildCookRunArgs, buildPluginArgs, resolveArchiveDirectory } from './core/uat';
import { exists, formatDuration } from './core/util';
import { readProfiles } from './profiles';
import type { Session } from './session';

export const TASK_TYPE = 'ueToolkit';

export interface UnrealTaskDefinition extends vscode.TaskDefinition {
	action: BuildAction;
	target?: string;
	configuration?: string;
	platform?: string;
	module?: string;
	format?: ProjectFileFormat;
	args?: string[];
	/** package: name of a packaging profile. */
	profile?: string;
	/** packagePlugin: name of a project plugin. */
	plugin?: string;
	/** packagePlugin: folder the packaged plugin is written to. Its contents are replaced. */
	output?: string;
	/** commandlet: id of a built-in commandlet; without it `args` are passed as they are. */
	commandlet?: string;
	/** engineTask: id of a source-engine task. */
	engineTask?: string;
}

/** What `run` accepts: a task definition without the type. */
export type RunRequest = Pick<
	UnrealTaskDefinition,
	'action' | 'target' | 'configuration' | 'platform' | 'module' | 'format' | 'args' | 'profile' | 'plugin' | 'output' | 'commandlet' | 'engineTask'
>;

interface Step {
	title: string;
	script: string;
	args: string[];
	cwd: string;
}

interface Job {
	action: BuildAction;
	label: string;
	steps: Step[];
	engine: EngineInstall;
	/** Absent for tasks that concern only the engine. */
	project?: ProjectInfo;
	/** Folder the job produces, offered for revealing when it succeeds. */
	output?: string;
	/** Runs after every step succeeded; returns lines to print. */
	after?: (startedAt: number) => Promise<string[]>;
}

const ESC = '\x1b[';
const paint = (code: string, text: string): string => `${ESC}${code}m${text}${ESC}0m`;
const ACTION_NAMES: Record<BuildAction, string> = {
	build: 'Build',
	rebuild: 'Rebuild',
	clean: 'Clean',
	headers: 'Generate headers',
	projectFiles: 'Generate project files',
	clangDatabase: 'Generate compile_commands.json',
	package: 'Package',
	packagePlugin: 'Package plugin',
	commandlet: 'Commandlet',
	engineTask: 'Engine task',
};
/** UnrealBuildTool refuses to build while the editor has Live Coding active. */
const LIVE_CODING_BLOCK = 'Unable to build while Live Coding is active';

class UserError extends Error {}

export class BuildService implements vscode.TaskProvider, vscode.Disposable {
	state: BuildState = { running: false, errors: 0, warnings: 0 };

	private readonly stateChanged = new vscode.EventEmitter<BuildState>();
	/** Fires when a job starts or ends. */
	readonly onDidChangeState = this.stateChanged.event;
	private readonly progressed = new vscode.EventEmitter<BuildState>();
	/** Fires (throttled) while a job is running. */
	readonly onDidProgress = this.progressed.event;

	private readonly diagnostics = vscode.languages.createDiagnosticCollection('unreal');
	private readonly disposables: vscode.Disposable[];
	private handle: RunHandle | undefined;
	private cancelled = false;
	private liveCodingBlocked = false;
	/** The last lines the current or most recent job printed; for diagnosing a failure without the terminal. */
	readonly recentOutput: string[] = [];
	private waiters: ((result: BuildResult) => void)[] = [];
	private progressTimer: NodeJS.Timeout | undefined;

	constructor(
		private readonly session: Session,
		private readonly log: vscode.LogOutputChannel,
	) {
		this.disposables = [this.stateChanged, this.progressed, this.diagnostics, vscode.tasks.registerTaskProvider(TASK_TYPE, this)];
	}

	dispose(): void {
		this.cancel();
		clearTimeout(this.progressTimer);
		this.disposables.forEach((d) => d.dispose());
	}

	// -- task provider ------------------------------------------------------------------------------------------------

	provideTasks(): vscode.Task[] {
		if (!this.session.project || !this.session.selection.target) {
			return [];
		}
		return (['build', 'rebuild', 'clean'] as const).map((action) => {
			// Short, fixed names so launch.json can refer to them ("preLaunchTask": "Unreal: Build") whatever is selected.
			const task = this.createTask({ type: TASK_TYPE, action }, ACTION_NAMES[action]);
			task.detail = this.describe({ type: TASK_TYPE, action });
			if (action === 'build') {
				task.group = vscode.TaskGroup.Build;
			} else if (action === 'clean') {
				task.group = vscode.TaskGroup.Clean;
			} else {
				task.group = vscode.TaskGroup.Rebuild;
			}
			return task;
		});
	}

	resolveTask(task: vscode.Task): vscode.Task | undefined {
		const definition = task.definition as UnrealTaskDefinition;
		return definition.action ? this.createTask(definition, task.name) : undefined;
	}

	private createTask(definition: UnrealTaskDefinition, name?: string): vscode.Task {
		const task = new vscode.Task(
			definition,
			vscode.TaskScope.Workspace,
			name ?? this.describe(definition),
			'Unreal',
			new vscode.CustomExecution(async (resolved) => new BuildTerminal(this, resolved as UnrealTaskDefinition)),
		);
		const reveal = vscode.workspace.getConfiguration('ueToolkit').get<boolean>('build.revealTerminal', true);
		task.presentationOptions = {
			reveal: reveal ? vscode.TaskRevealKind.Always : vscode.TaskRevealKind.Silent,
			focus: false,
			panel: vscode.TaskPanelKind.Dedicated,
			clear: true,
			showReuseMessage: false,
		};
		return task;
	}

	private describe(definition: UnrealTaskDefinition): string {
		const sel = this.session.selection;
		const name = ACTION_NAMES[definition.action] ?? definition.action;
		switch (definition.action) {
			case 'projectFiles':
				return name;
			case 'package': {
				const profile = readProfiles().find((p) => p.name === definition.profile);
				return profile ? `Package ${profile.name} (${profile.platform} · ${profile.configuration})` : `Package ${definition.profile ?? ''}`.trim();
			}
			case 'packagePlugin':
				return `Package plugin ${definition.plugin ?? ''}`.trim();
			case 'commandlet':
				return COMMANDLETS.find((c) => c.id === definition.commandlet)?.label ?? `Commandlet ${(definition.args ?? [])[0] ?? ''}`.trim();
			case 'engineTask':
				return ENGINE_TASKS.find((t) => t.id === definition.engineTask)?.label ?? name;
		}
		const target = definition.target ?? sel.target ?? '?';
		const where = `${target} · ${definition.platform ?? sel.platform} · ${definition.configuration ?? sel.configuration}`;
		return definition.module ? `${name} module ${definition.module} (${where})` : `${name} ${where}`;
	}

	// -- public API ---------------------------------------------------------------------------------------------------

	/** Starts a job and resolves when it ends. Resolves undefined when it could not be started. */
	async run(definition: RunRequest): Promise<BuildResult | undefined> {
		if (this.state.running) {
			void vscode.window.showWarningMessage(`"${this.state.label}" is still running. Cancel it first or wait for it to finish.`);
			return undefined;
		}
		const full: UnrealTaskDefinition = { type: TASK_TYPE, ...definition };
		try {
			this.createJob(full); // surface configuration problems as a message instead of a dead terminal
		} catch (error) {
			void vscode.window.showErrorMessage((error as Error).message);
			return undefined;
		}
		if (vscode.workspace.getConfiguration('ueToolkit').get<boolean>('build.saveBeforeBuild', true)) {
			await vscode.workspace.saveAll(false);
		}
		const result = new Promise<BuildResult>((resolve) => this.waiters.push(resolve));
		try {
			await vscode.tasks.executeTask(this.createTask(full));
		} catch (error) {
			void vscode.window.showErrorMessage(`Could not start the task: ${(error as Error).message}`);
			this.settle('failed');
		}
		return result;
	}

	/**
	 * Builds what the editor needs. When a non-editor target is selected its configuration (e.g. Shipping) may not
	 * exist for the editor, so the editor target is built as Development instead.
	 */
	async buildEditorTarget(): Promise<BuildResult | undefined> {
		const editorTarget = this.session.project?.targets.find((t) => t.type === 'Editor');
		if (this.session.currentTarget?.type === 'Editor' || !editorTarget) {
			return this.run({ action: 'build' });
		}
		return this.run({ action: 'build', target: editorTarget.name, configuration: 'Development', platform: hostPlatform() });
	}

	cancel(): void {
		if (this.state.running) {
			this.cancelled = true;
			this.handle?.kill();
		}
	}

	// -- execution ----------------------------------------------------------------------------------------------------

	/** Called by the task terminal. Returns the exit code for the task. */
	async execute(definition: UnrealTaskDefinition, write: (text: string) => void): Promise<number> {
		const println = (text = ''): void => write(text + '\r\n');
		if (this.state.running) {
			println(paint('31', `"${this.state.label}" is already running.`));
			return 1;
		}

		let job: Job;
		try {
			job = this.createJob(definition);
		} catch (error) {
			println(paint('31', (error as Error).message));
			this.settle('failed');
			return 1;
		}

		const startedAt = Date.now();
		// Jobs that compile code publish to the Problems panel; the others only count errors and warnings.
		const tracksProblems = ['build', 'rebuild', 'headers', 'package', 'packagePlugin', 'engineTask'].includes(job.action);
		const problems = new ProblemCollector(job, this.diagnostics, tracksProblems);
		this.cancelled = false;
		this.liveCodingBlocked = false;
		this.recentOutput.length = 0;
		this.state = { running: true, action: job.action, label: job.label, startedAt, errors: 0, warnings: 0, last: this.state.last };
		void vscode.commands.executeCommand('setContext', 'ueToolkit.building', true);
		this.stateChanged.fire(this.state);
		this.log.info(`${job.label} — engine ${job.engine.root}`);

		println(paint('1;36', `▶ ${job.label}`));
		println(paint('2', `  ${job.engine.name} · ${job.engine.root}`));

		let exitCode = 0;
		for (const step of job.steps) {
			println();
			println(paint('2', `$ ${displayCommand(step.script, step.args)}`));
			this.log.info(`> "${step.script}" ${step.args.join(' ')}`);
			this.handle = runProcess({
				script: step.script,
				args: step.args,
				cwd: step.cwd,
				onLine: (line) => {
					this.recentOutput.push(line);
					if (this.recentOutput.length > 200) {
						this.recentOutput.shift();
					}
					println(this.consume(line, problems));
				},
			});
			exitCode = await this.handle.done;
			this.handle = undefined;
			if (exitCode !== 0 || this.cancelled) {
				break;
			}
		}

		let result: BuildResult = this.cancelled ? 'cancelled' : exitCode === 0 ? 'success' : 'failed';
		if (result === 'success' && job.after) {
			try {
				(await job.after(startedAt)).forEach((line) => println(line));
			} catch (error) {
				println(paint('31', (error as Error).message));
				result = 'failed';
				exitCode = 1;
			}
		}

		const durationMs = Date.now() - startedAt;
		const counts = `${plural(this.state.errors, 'error')}, ${plural(this.state.warnings, 'warning')}`;
		println();
		if (result === 'success') {
			println(paint('1;32', `✔ ${job.label} succeeded in ${formatDuration(durationMs)}`) + paint('2', `  (${counts})`));
		} else if (result === 'cancelled') {
			println(paint('1;33', `■ ${job.label} cancelled after ${formatDuration(durationMs)}`));
		} else {
			println(paint('1;31', `✖ ${job.label} failed with exit code ${exitCode}`) + paint('2', `  (${counts}, ${formatDuration(durationMs)})`));
		}

		clearTimeout(this.progressTimer);
		this.progressTimer = undefined;
		this.state = {
			running: false,
			errors: this.state.errors,
			warnings: this.state.warnings,
			last: {
				action: job.action,
				label: job.label,
				result,
				exitCode,
				durationMs,
				errors: this.state.errors,
				warnings: this.state.warnings,
				finishedAt: Date.now(),
			},
		};
		void vscode.commands.executeCommand('setContext', 'ueToolkit.building', false);
		this.stateChanged.fire(this.state);
		this.log.info(`${job.label}: ${result} (exit code ${exitCode}, ${counts})`);
		this.announce(job, result, counts, tracksProblems);
		this.settle(result);
		return result === 'success' ? 0 : exitCode || 1;
	}

	private settle(result: BuildResult): void {
		const waiters = this.waiters;
		this.waiters = [];
		waiters.forEach((resolve) => resolve(result));
	}

	private announce(job: Job, result: BuildResult, counts: string, tracksProblems: boolean): void {
		if (result === 'success') {
			const output = job.output;
			if (output) {
				void vscode.window.showInformationMessage(`${job.label} finished. Output: ${output}`, 'Reveal in File Manager').then((choice) => {
					if (choice) {
						void vscode.commands.executeCommand('revealFileInOS', vscode.Uri.file(output));
					}
				});
			} else {
				vscode.window.setStatusBarMessage(`$(check) ${job.label} succeeded`, 6000);
			}
		} else if (result === 'failed' && this.liveCodingBlocked) {
			void vscode.window
				.showErrorMessage(`${job.label} was refused: the Unreal Editor is running with Live Coding active.`, 'Live Coding Compile')
				.then((choice) => {
					if (choice) {
						void vscode.commands.executeCommand('ueToolkit.liveCodingCompile');
					}
				});
		} else if (result === 'failed') {
			const actions = tracksProblems && this.state.errors > 0 ? ['Show Problems'] : [];
			void vscode.window.showErrorMessage(`${job.label} failed (${counts}).`, ...actions).then((choice) => {
				if (choice === 'Show Problems') {
					void vscode.commands.executeCommand('workbench.actions.view.problems');
				}
			});
		}
	}

	/** Updates counters and progress from one output line and returns the line as it should be printed. */
	private consume(line: string, problems: ProblemCollector): string {
		if (line.includes(LIVE_CODING_BLOCK)) {
			this.liveCodingBlocked = true;
		}
		const parsed = parseBuildLine(line);
		if (!parsed) {
			return line;
		}
		if (parsed.kind === 'progress') {
			this.state.progress = { current: parsed.current, total: parsed.total };
			this.state.detail = parsed.text;
			this.scheduleProgress();
			return line.replace(/^\s*\[\d+\/\d+\]/, (m) => paint('36', m));
		}
		if (parsed.severity === 'info') {
			problems.add(parsed);
			return paint('2', line);
		}
		if (problems.add(parsed)) {
			if (parsed.severity === 'error') {
				this.state.errors++;
			} else {
				this.state.warnings++;
			}
			this.scheduleProgress();
		}
		return paint(parsed.severity === 'error' ? '31' : '33', line);
	}

	private scheduleProgress(): void {
		this.progressTimer ??= setTimeout(() => {
			this.progressTimer = undefined;
			if (this.state.running) {
				this.progressed.fire(this.state);
			}
		}, 120);
	}

	// -- job construction ---------------------------------------------------------------------------------------------

	private createJob(definition: UnrealTaskDefinition): Job {
		const { project, activeEngine: engine, selection } = this.session;
		if (!engine) {
			throw new UserError(
				project?.engineAssociation
					? `No engine is selected. The project asks for engine "${project.engineAssociation}", which was not found — pick an engine with "Unreal: Select Engine…".`
					: 'No engine is selected. Pick one with "Unreal: Select Engine…".',
			);
		}
		const label = this.describe(definition);
		const need = (script: string, what: string): string => {
			if (!existsSync(script)) {
				throw new UserError(`${what} was not found: ${script}`);
			}
			return script;
		};

		// Tasks on the engine itself need no project.
		if (definition.action === 'engineTask') {
			const task = ENGINE_TASKS.find((t) => t.id === definition.engineTask);
			if (!task) {
				throw new UserError(`Unknown engine task "${definition.engineTask}".`);
			}
			if (engine.kind !== 'source') {
				throw new UserError(`${task.label} only applies to an engine built from source; ${engine.name} is an installed build.`);
			}
			const script = need(path.join(engine.root, task.script(process.platform)), 'The engine script');
			return { action: definition.action, label, engine, project, steps: [{ title: task.label, script, args: task.args(process.platform), cwd: path.join(engine.root, task.cwd) }] };
		}

		if (!project) {
			throw new UserError('No Unreal project (.uproject) was found in this workspace.');
		}
		const base = { action: definition.action, label, engine, project };

		if (definition.action === 'package') {
			const profile = readProfiles().find((p) => p.name === definition.profile);
			if (!profile) {
				throw new UserError(`There is no packaging profile named "${definition.profile ?? ''}". Create one with "Unreal: Package Project…".`);
			}
			const script = need(uatScript(engine), "The engine's RunUAT script");
			const output = resolveArchiveDirectory(profile, project.dir);
			const args = buildCookRunArgs(profile, { uproject: project.file, projectDir: project.dir, engineKind: engine.kind });
			return { ...base, output, steps: [{ title: label, script, args, cwd: engine.root }] };
		}

		if (definition.action === 'packagePlugin') {
			const plugin = project.plugins.find((p) => p.name === definition.plugin);
			if (!plugin || !definition.output) {
				throw new UserError(plugin ? 'No output folder was given for the packaged plugin.' : `There is no plugin named "${definition.plugin ?? ''}" in this project.`);
			}
			const script = need(uatScript(engine), "The engine's RunUAT script");
			const args = buildPluginArgs(plugin.file, definition.output, { targetPlatforms: [definition.platform ?? hostPlatform()], engineKind: engine.kind });
			return { ...base, output: definition.output, steps: [{ title: label, script, args, cwd: engine.root }] };
		}

		if (definition.action === 'commandlet') {
			const known = COMMANDLETS.find((c) => c.id === definition.commandlet);
			const args = known ? known.args : (definition.args ?? []);
			if (args.length === 0) {
				throw new UserError('No commandlet was given.');
			}
			const candidates = editorCmdCandidates(engine, 'Development');
			const exe = candidates.find((c) => existsSync(c));
			if (!exe) {
				throw new UserError(`The command-line editor was not found: ${candidates[0]}`);
			}
			return { ...base, steps: [{ title: label, script: exe, args: commandletArgs(project.file, args), cwd: path.dirname(exe) }] };
		}

		const paths = enginePaths(engine);
		need(paths.buildScript, "The engine's build script");
		const step = (title: string, args: string[]): Step => ({ title, script: paths.buildScript, args, cwd: paths.sourceDir });

		if (definition.action === 'projectFiles') {
			const format = definition.format ?? 'default';
			return { ...base, steps: [step('Generate project files', ubtProjectFilesArgs(project.file, engine.kind, format))] };
		}

		const target = definition.target ?? selection.target;
		if (!target) {
			throw new UserError(`${project.name} has no C++ build targets (no Source/*.Target.cs), so there is nothing to build.`);
		}
		const sel = { target, platform: definition.platform ?? selection.platform, configuration: definition.configuration ?? selection.configuration };

		if (definition.action === 'clangDatabase') {
			return {
				...base,
				steps: [step('Generate compile_commands.json', ubtClangDatabaseArgs(sel, project.file, project.dir))],
				after: (startedAt) => collectCompileCommands(engine, project, startedAt),
			};
		}

		const extra = [...(vscode.workspace.getConfiguration('ueToolkit').get<string[]>('build.extraArgs') ?? []), ...(definition.args ?? [])];
		const module = definition.module;
		const clean = step('Clean', ubtBuildArgs(sel, project.file, { clean: true }));
		const build = step('Build', ubtBuildArgs(sel, project.file, { module, extra }));
		if (definition.action === 'headers') {
			return { ...base, steps: [step('Generate headers', ubtBuildArgs(sel, project.file, { headersOnly: true }))] };
		}
		const steps = definition.action === 'clean' ? [clean] : definition.action === 'rebuild' ? [clean, build] : [build];
		return { ...base, steps };
	}
}

/**
 * Older engines ignore -OutputDir and write compile_commands.json into the engine root. When that happened,
 * copy it next to the project so clangd finds it.
 */
async function collectCompileCommands(engine: EngineInstall, project: ProjectInfo, startedAt: number): Promise<string[]> {
	const wanted = path.join(project.dir, 'compile_commands.json');
	const fresh = async (file: string): Promise<boolean> => {
		try {
			return (await fs.stat(file)).mtimeMs >= startedAt - 2000;
		} catch {
			return false;
		}
	};
	if (await fresh(wanted)) {
		return [`compile_commands.json written to ${wanted}`];
	}
	const fallback = path.join(engine.root, 'compile_commands.json');
	if (await fresh(fallback)) {
		await fs.copyFile(fallback, wanted);
		return [`compile_commands.json copied from the engine folder to ${wanted}`];
	}
	if (await exists(wanted)) {
		return [`UnrealBuildTool reported success but did not update ${wanted}.`];
	}
	throw new Error('UnrealBuildTool reported success but no compile_commands.json was produced.');
}

function plural(count: number, word: string): string {
	return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** Turns parsed compiler messages into Problems panel entries, dropping repeats of the same message. */
class ProblemCollector {
	private readonly seen = new Set<string>();
	private readonly byFile = new Map<string, vscode.Diagnostic[]>();
	private readonly resolved = new Map<string, string | undefined>();
	private readonly roots: string[];

	constructor(
		job: Job,
		private readonly collection: vscode.DiagnosticCollection,
		private readonly publish: boolean,
	) {
		this.roots = [enginePaths(job.engine).sourceDir, ...(job.project ? [job.project.dir] : [])];
		if (publish) {
			collection.clear();
		}
	}

	/** Returns false when this exact message was already reported. */
	add(d: { file?: string; line?: number; column?: number; severity: 'error' | 'warning' | 'info'; code?: string; message: string }): boolean {
		const file = d.file ? this.resolve(d.file) : undefined;
		const key = `${file ?? d.file ?? ''}|${d.line ?? 0}|${d.column ?? 0}|${d.severity}|${d.code ?? ''}|${d.message}`;
		if (this.seen.has(key)) {
			return false;
		}
		this.seen.add(key);
		if (!this.publish || !file) {
			return true;
		}
		const line = Math.max((d.line ?? 1) - 1, 0);
		const column = Math.max((d.column ?? 1) - 1, 0);
		const severity =
			d.severity === 'error'
				? vscode.DiagnosticSeverity.Error
				: d.severity === 'warning'
					? vscode.DiagnosticSeverity.Warning
					: vscode.DiagnosticSeverity.Information;
		const diagnostic = new vscode.Diagnostic(new vscode.Range(line, column, line, d.column ? column + 1 : 1000), d.message, severity);
		diagnostic.source = 'Unreal';
		diagnostic.code = d.code;
		const list = this.byFile.get(file) ?? [];
		list.push(diagnostic);
		this.byFile.set(file, list);
		this.collection.set(vscode.Uri.file(file), list);
		return true;
	}

	private resolve(file: string): string | undefined {
		if (this.resolved.has(file)) {
			return this.resolved.get(file);
		}
		const candidates = path.isAbsolute(file) ? [file] : this.roots.map((root) => path.resolve(root, file));
		const found = candidates.find((c) => existsSync(c));
		this.resolved.set(file, found);
		return found;
	}
}

/** The terminal a task runs in. Ctrl+C or closing it cancels the job. */
class BuildTerminal implements vscode.Pseudoterminal {
	private readonly writer = new vscode.EventEmitter<string>();
	readonly onDidWrite = this.writer.event;
	private readonly closer = new vscode.EventEmitter<number>();
	readonly onDidClose = this.closer.event;
	private owner = false;

	constructor(
		private readonly service: BuildService,
		private readonly definition: UnrealTaskDefinition,
	) {}

	open(): void {
		this.owner = !this.service.state.running;
		void this.service
			.execute(this.definition, (text) => this.writer.fire(text))
			.then(
				(code) => this.closer.fire(code),
				(error) => {
					this.writer.fire(`${(error as Error).stack ?? error}\r\n`);
					this.closer.fire(1);
				},
			);
	}

	close(): void {
		if (this.owner) {
			this.service.cancel();
		}
	}

	handleInput(data: string): void {
		if (data === '\x03' && this.owner) {
			this.service.cancel();
		}
	}
}
