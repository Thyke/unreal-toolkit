// Unreal automation tests in VS Code's Test Explorer. Tests are listed and run by the command-line editor.
import { existsSync, promises as fs } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { BuildService } from './build';
import { buildTree, chunkFilters, exactFilter, listArgs, parseListLine, parseReport, parseRunLine, prefixFilter, runArgs } from './core/automation';
import type { TestNode, TestResult } from './core/automation';
import { editorCmdCandidates } from './core/engines';
import { runProcess } from './core/runner';
import type { Session } from './session';

const CACHE_KEY = 'ueToolkit.tests';

interface Cache {
	project: string;
	names: string[];
}

export class AutomationTests implements vscode.Disposable {
	readonly controller: vscode.TestController;
	private readonly disposables: vscode.Disposable[];
	private loadedFor: string | undefined;
	/** Outcome of each test in the most recent run, by test path. */
	lastOutcome = new Map<string, { state: 'passed' | 'failed' | 'skipped' | 'errored'; message?: string }>();
	private discovering: Promise<number> | undefined;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly session: Session,
		private readonly builds: BuildService,
		private readonly log: vscode.LogOutputChannel,
	) {
		this.controller = vscode.tests.createTestController('ueToolkit.automation', 'Unreal Automation');
		// Starting the editor to list tests takes a while, so it only happens when asked for (the refresh button).
		this.controller.refreshHandler = async () => {
			await this.discover();
		};
		this.controller.createRunProfile('Run', vscode.TestRunProfileKind.Run, (request, token) => this.run(request, token), true);
		this.disposables = [this.controller, session.onDidChange(() => this.loadCached())];
		this.loadCached();
	}

	dispose(): void {
		this.disposables.forEach((d) => d.dispose());
	}

	// -- discovery ----------------------------------------------------------------------------------------------------

	/** Shows the tests found the last time, so the tree is there without starting the editor. */
	private loadCached(): void {
		const project = this.session.project?.file;
		if (project === this.loadedFor) {
			return;
		}
		this.loadedFor = project;
		const cache = this.context.workspaceState.get<Cache>(CACHE_KEY);
		this.populate(project && cache?.project === project ? cache.names : []);
	}

	private populate(names: string[]): void {
		const add = (nodes: TestNode[], into: vscode.TestItemCollection): void => {
			into.replace(
				nodes.map((node) => {
					const item = this.controller.createTestItem(node.path, node.label);
					item.description = node.isTest && node.children.length > 0 ? 'test' : undefined;
					add(node.children, item.children);
					return item;
				}),
			);
		};
		add(buildTree(names), this.controller.items);
	}

	private editorCmd(): string | undefined {
		const engine = this.session.activeEngine;
		return engine ? editorCmdCandidates(engine, 'Development').find((c) => existsSync(c)) : undefined;
	}

	private extraArgs(): string[] {
		return vscode.workspace.getConfiguration('ueToolkit').get<string[]>('tests.extraArgs') ?? ['-nullrhi'];
	}

	/** Starts the command-line editor to list every automation test. Returns how many were found. */
	discover(): Promise<number> {
		this.discovering ??= this.doDiscover().finally(() => {
			this.discovering = undefined;
		});
		return this.discovering;
	}

	private async doDiscover(): Promise<number> {
		const project = this.session.project;
		const exe = this.editorCmd();
		if (!project || !exe) {
			void vscode.window.showErrorMessage(project ? 'The command-line editor of the selected engine was not found.' : 'No Unreal project (.uproject) was found in this workspace.');
			return 0;
		}
		const names: string[] = [];
		const tail: string[] = [];
		const code = await vscode.window.withProgress(
			{ location: vscode.ProgressLocation.Notification, title: `Listing automation tests of ${project.name}…`, cancellable: true },
			(_progress, token) => {
				const handle = runProcess({
					script: exe,
					args: listArgs(project.file, this.extraArgs()),
					cwd: path.dirname(exe),
					onLine: (line) => {
						const name = parseListLine(line);
						if (name) {
							names.push(name);
						} else {
							tail.push(line);
							if (tail.length > 40) {
								tail.shift();
							}
						}
					},
				});
				token.onCancellationRequested(() => handle.kill());
				return handle.done;
			},
		);
		this.log.info(`Automation List: exit code ${code}, ${names.length} tests`);
		if (names.length === 0) {
			this.log.warn(tail.join('\n'));
			const choice = await vscode.window.showWarningMessage(
				`No automation tests were listed (the editor exited with code ${code}). The project's editor modules may need building first.`,
				'Show Log',
			);
			if (choice) {
				this.log.show();
			}
			return 0;
		}
		await this.context.workspaceState.update(CACHE_KEY, { project: project.file, names } satisfies Cache);
		this.loadedFor = project.file;
		this.populate(names);
		return names.length;
	}

	// -- running ------------------------------------------------------------------------------------------------------

	private async run(request: vscode.TestRunRequest, token: vscode.CancellationToken): Promise<void> {
		const project = this.session.project;
		const exe = this.editorCmd();
		if (!project || !exe) {
			void vscode.window.showErrorMessage(project ? 'The command-line editor of the selected engine was not found.' : 'No Unreal project (.uproject) was found in this workspace.');
			return;
		}

		// Tests live in the project's editor modules, so those have to be up to date.
		const buildFirst = vscode.workspace.getConfiguration('ueToolkit').get<boolean>('tests.buildBeforeRun', true);
		if (buildFirst && project.targets.length > 0 && (await this.builds.buildEditorTarget()) !== 'success') {
			return;
		}

		const excluded = new Set((request.exclude ?? []).map((i) => i.id));
		const roots: vscode.TestItem[] = [];
		if (request.include) {
			roots.push(...request.include);
		} else {
			this.controller.items.forEach((item) => roots.push(item));
		}
		// Every test item below the selection, by id; a node can be both a test and a group.
		const items = new Map<string, vscode.TestItem>();
		const collect = (item: vscode.TestItem): void => {
			if (excluded.has(item.id)) {
				return;
			}
			items.set(item.id, item);
			item.children.forEach(collect);
		};
		roots.forEach(collect);

		// A whole group is passed as one prefix filter; with exclusions that would run too much, so list tests instead.
		// A group can itself be a test when a test's name is the prefix of others; those count as well.
		const leaves = [...items.values()].filter((i) => i.children.size === 0 || i.description === 'test');
		const filters =
			excluded.size > 0
				? leaves.map((i) => exactFilter(i.id))
				: roots.flatMap((i) => (i.children.size > 0 ? [prefixFilter(i.id), ...(i.description === 'test' ? [exactFilter(i.id)] : [])] : [exactFilter(i.id)]));

		const run = this.controller.createTestRun(request, `Unreal Automation — ${project.name}`);
		const outcome = new Map<string, { state: 'passed' | 'failed' | 'skipped' | 'errored'; message?: string }>();
		this.lastOutcome = outcome;
		leaves.forEach((i) => run.enqueued(i));
		const reported = new Set<string>();
		const started = new Map<string, number>();
		const reportRoot = path.join(os.tmpdir(), 'ue-toolkit-reports', String(Date.now()));

		try {
			let index = 0;
			for (const chunk of chunkFilters(filters)) {
				if (token.isCancellationRequested) {
					break;
				}
				const reportDir = path.join(reportRoot, String(index++));
				const handle = runProcess({
					script: exe,
					args: runArgs(project.file, chunk, reportDir, this.extraArgs()),
					cwd: path.dirname(exe),
					onLine: (line) => {
						run.appendOutput(`${line}\r\n`);
						const event = parseRunLine(line);
						const item = event ? items.get(event.path) : undefined;
						if (event?.kind === 'started' && item) {
							started.set(event.path, Date.now());
							run.started(item);
						}
					},
				});
				const cancel = token.onCancellationRequested(() => handle.kill());
				const code = await handle.done;
				cancel.dispose();
				// The editor exits with a non-zero code whenever a test failed; the report is what counts.
				this.log.info(`Automation RunTests: exit code ${code}`);

				let results: TestResult[] = [];
				try {
					results = parseReport(await fs.readFile(path.join(reportDir, 'index.json'), 'utf8'));
				} catch (error) {
					run.appendOutput(`\r\nNo test report was written (${(error as Error).message}).\r\n`);
				}
				for (const result of results) {
					const item = items.get(result.path);
					if (!item) {
						continue;
					}
					reported.add(result.path);
					if (result.state === 'passed') {
						run.passed(item, result.durationMs);
					} else if (result.state === 'skipped') {
						run.skipped(item);
					} else {
						run.failed(item, this.messages(result), result.durationMs);
					}
					outcome.set(result.path, { state: result.state, message: result.messages.find((m) => m.type === 'error')?.message });
				}
			}
			// Whatever was asked for but never showed up in a report did not run.
			for (const item of leaves) {
				if (!reported.has(item.id)) {
					outcome.set(item.id, { state: token.isCancellationRequested ? 'skipped' : 'errored' });
					if (token.isCancellationRequested) {
						run.skipped(item);
					} else {
						run.errored(item, new vscode.TestMessage('The editor did not report a result for this test. See the test output for the editor log.'));
					}
				}
			}
		} finally {
			run.end();
			void fs.rm(reportRoot, { recursive: true, force: true }).catch(() => undefined);
		}
	}

	/** Finds a test item by its path. */
	find(id: string): vscode.TestItem | undefined {
		const search = (items: vscode.TestItemCollection): vscode.TestItem | undefined => {
			let found: vscode.TestItem | undefined;
			items.forEach((item) => {
				found ??= item.id === id ? item : id.startsWith(`${item.id}.`) ? search(item.children) : undefined;
			});
			return found;
		};
		return search(this.controller.items);
	}

	/** Runs the given tests or groups and returns each test's outcome; what the Run button does, without the UI. */
	async runByIds(ids: string[]): Promise<Map<string, { state: string; message?: string }>> {
		const include = ids.map((id) => this.find(id)).filter((i): i is vscode.TestItem => i !== undefined);
		const source = new vscode.CancellationTokenSource();
		try {
			await this.run(new vscode.TestRunRequest(include), source.token);
		} finally {
			source.dispose();
		}
		return this.lastOutcome;
	}

	private messages(result: TestResult): vscode.TestMessage[] {
		const errors = result.messages.filter((m) => m.type === 'error');
		const list = errors.length > 0 ? errors : result.messages;
		if (list.length === 0) {
			return [new vscode.TestMessage('The test failed without a message.')];
		}
		return list.map((m) => {
			const message = new vscode.TestMessage(m.message);
			if (m.file && m.line && existsSync(m.file)) {
				message.location = new vscode.Location(vscode.Uri.file(m.file), new vscode.Position(m.line - 1, 0));
			}
			return message;
		});
	}
}
