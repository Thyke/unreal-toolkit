// Runs inside a real VS Code extension host (see run.mjs) against a fake engine whose Build script prints
// UnrealBuildTool-style output. Checks the parts unit tests cannot: tasks, terminals, diagnostics, the webview.
import assert from 'node:assert/strict';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { ExtensionApi } from '../../src/extension';

const engineRoot = process.env.UETK_TEST_ENGINE as string;
const projectDir = process.env.UETK_TEST_PROJECT as string;
const batchDir = path.join(engineRoot, 'Engine', 'Build', 'BatchFiles');

async function waitFor(condition: () => boolean, what: string, timeoutMs = 15_000): Promise<void> {
	const start = Date.now();
	while (!condition()) {
		if (Date.now() - start > timeoutMs) {
			throw new Error(`Timed out waiting for ${what}`);
		}
		await new Promise((r) => setTimeout(r, 50));
	}
}

// What the fake build script was called with. Quotes are dropped: whether an argument needed them depends on the temp path.
const lastArgs = (): string => readFileSync(path.join(batchDir, 'last-args.txt'), 'utf8').trim().replace(/"/g, '');

export async function run(): Promise<void> {
	const steps: [string, () => Promise<void>][] = [];
	const step = (name: string, fn: () => Promise<void>): void => void steps.push([name, fn]);

	const extension = vscode.extensions.getExtension<ExtensionApi>('Thyke.unreal-toolkit');
	assert.ok(extension, 'extension is installed');
	const { session, builds, dashboard, logView, debugging, tests } = await extension.activate();
	if (process.env.UETK_REAL) {
		realEngineSteps(step, { session, builds, dashboard, logView, debugging, tests });
	} else {
		fakeEngineSteps();
	}

	function fakeEngineSteps(): void {

	step('finds the project and its targets, modules and plugins', async () => {
		await waitFor(() => session.project !== undefined, 'the project');
		assert.equal(session.project?.name, 'Game');
		assert.deepEqual(session.project?.targets.map((t) => t.name), ['GameEditor', 'Game']);
		assert.deepEqual(session.project?.modules.map((m) => m.name), ['Game']);
		assert.deepEqual(session.project?.externalPlugins, [{ name: 'Mover', enabled: true }]);
		assert.equal(session.selection.target, 'GameEditor', 'the editor target is the default');
	});

	step('lists the hand-added engine but does not silently pick an engine the project did not ask for', async () => {
		const fake = session.engines.find((e) => e.root === engineRoot);
		assert.ok(fake, `engine from ueToolkit.engines is listed (${session.engines.map((e) => e.root).join(', ')})`);
		assert.equal(fake.name, 'Fake Engine');
		assert.equal(fake.kind, 'installed');
		assert.equal(session.activeEngine, undefined);
		assert.equal(await builds.run({ action: 'build' }), undefined, 'building without an engine is refused');
	});

	step('selecting an engine makes it the active one and limits the configurations', async () => {
		await session.setActiveEngine(engineRoot);
		assert.equal(session.activeEngine?.root, engineRoot);
		assert.equal(session.engineMismatch, true, 'the .uproject asks for 5.4, the fake engine is unregistered');
		assert.deepEqual(session.configurations, ['DebugGame', 'Development']);
	});

	step('contributes build, rebuild and clean tasks', async () => {
		const tasks = await vscode.tasks.fetchTasks({ type: 'ueToolkit' });
		assert.deepEqual(tasks.map((t) => t.definition.action).sort(), ['build', 'clean', 'rebuild']);
	});

	step('build runs the engine script, reports progress and publishes problems', async () => {
		assert.equal(await vscode.commands.executeCommand('ueToolkit.build'), 'success');
		assert.equal(lastArgs().toLowerCase(), `GameEditor Win64 Development -Project=${path.join(projectDir, 'Game.uproject')} -WaitMutex`.toLowerCase());
		const last = builds.state.last;
		assert.equal(last?.result, 'success');
		assert.equal(last?.errors, 1);
		assert.equal(builds.state.running, false);

		const file = vscode.Uri.file(path.join(batchDir, 'Foo.cpp'));
		const problems = vscode.languages.getDiagnostics(file);
		assert.equal(problems.length, 1, 'one problem for Foo.cpp');
		assert.equal(problems[0].severity, vscode.DiagnosticSeverity.Error);
		assert.equal(problems[0].code, 'C2065');
		assert.equal(problems[0].range.start.line, 11);
		assert.equal(problems[0].range.start.character, 4);
		assert.equal(problems[0].source, 'Unreal');
	});

	step('a failing build reports failure', async () => {
		assert.equal(await builds.run({ action: 'build', target: 'FailTarget' }), 'failed');
		assert.equal(builds.state.last?.exitCode, 6);
	});

	step('module build, clean, rebuild and generators pass the right switches', async () => {
		assert.equal(await vscode.commands.executeCommand('ueToolkit.buildModule', 'Game'), undefined);
		assert.match(lastArgs(), /-WaitMutex -Module=Game$/);

		assert.equal(await vscode.commands.executeCommand('ueToolkit.clean'), 'success');
		assert.match(lastArgs(), /^GameEditor Win64 Development .* -WaitMutex -Clean$/);

		assert.equal(await vscode.commands.executeCommand('ueToolkit.rebuild'), 'success');
		assert.match(lastArgs(), /-WaitMutex$/, 'rebuild ends with the build step');

		assert.equal(await vscode.commands.executeCommand('ueToolkit.generateProjectFiles', 'vscode'), undefined);
		assert.match(lastArgs(), /^-ProjectFiles -Project=.*Game\.uproject -Game -Rocket -Progress -ProjectFileFormat=VisualStudioCode$/);
		assert.equal(builds.state.last?.result, 'success');

		// The fake script produces no compile_commands.json, which must be reported as a failure.
		await vscode.commands.executeCommand('ueToolkit.generateCompileCommands');
		assert.match(lastArgs(), /^-Mode=GenerateClangDatabase .* GameEditor Win64 Development -OutputDir=/);
		assert.equal(builds.state.last?.result, 'failed');
	});

	step('cancel stops a running build and kills its process', async () => {
		const pending = builds.run({ action: 'build', target: 'SlowTarget' });
		await waitFor(() => builds.state.running && existsSync(path.join(batchDir, 'slow-started.txt')), 'the slow build to start');
		assert.equal(await builds.run({ action: 'build' }), undefined, 'a second build is refused while one runs');
		const started = Date.now();
		await vscode.commands.executeCommand('ueToolkit.cancelBuild');
		assert.equal(await pending, 'cancelled');
		assert.ok(Date.now() - started < 10_000, 'cancel returned promptly');
		assert.equal(builds.state.running, false);
	});

	step('the dashboard webview loads in the sidebar and as an editor tab', async () => {
		const before = dashboard.readyCount;
		await vscode.commands.executeCommand('ueToolkit.dashboard.focus');
		await waitFor(() => dashboard.readyCount > before, 'the sidebar dashboard to load its script');
		const afterView = dashboard.readyCount;
		await vscode.commands.executeCommand('ueToolkit.openDashboard');
		await waitFor(() => dashboard.readyCount > afterView, 'the dashboard tab to load its script');
	});

	step('changing the selection is remembered and validated', async () => {
		await session.setSelection({ target: 'Game' });
		assert.deepEqual(session.configurations, ['DebugGame', 'Development', 'Shipping']);
		await session.setSelection({ configuration: 'Shipping' });
		await session.setSelection({ target: 'GameEditor' });
		assert.equal(session.selection.configuration, 'Development', 'Shipping does not exist for the editor target');
	});

	// -- v2 -------------------------------------------------------------------------------------------------------

	step('tasks have fixed names that launch.json can refer to', async () => {
		const tasks = await vscode.tasks.fetchTasks({ type: 'ueToolkit' });
		assert.deepEqual(tasks.map((t) => `${t.source}: ${t.name}`).sort(), ['Unreal: Build', 'Unreal: Clean', 'Unreal: Rebuild']);
	});

	step('generate headers runs UnrealBuildTool with -SkipBuild', async () => {
		await vscode.commands.executeCommand('ueToolkit.generateHeaders');
		assert.match(lastArgs(), /^GameEditor Win64 Development .* -WaitMutex -SkipBuild$/);
		assert.equal(builds.state.last?.action, 'headers');
		assert.equal(builds.state.last?.result, 'success');
	});

	step('launch.json variables resolve and debug configurations are written', async () => {
		const exe = await vscode.commands.executeCommand<string>('ueToolkit.editorExecutable');
		assert.equal(exe.toLowerCase(), path.join(engineRoot, 'Engine', 'Binaries', 'Win64', 'UnrealEditor.exe').toLowerCase());
		assert.equal((await vscode.commands.executeCommand<string>('ueToolkit.projectFile')).toLowerCase(), path.join(projectDir, 'Game.uproject').toLowerCase());
		assert.equal((await vscode.commands.executeCommand<string>('ueToolkit.engineRoot')).toLowerCase(), engineRoot.toLowerCase());

		// No debugger extension is installed in the test instance, so write for a named one directly — twice,
		// to check that the entries are replaced rather than duplicated.
		await debugging.writeConfigurations('cppvsdbg');
		const written = await debugging.writeConfigurations('cppvsdbg');
		assert.equal(written?.count, 3);
		const launch = JSON.parse(readFileSync(path.join(projectDir, '.vscode', 'launch.json'), 'utf8'));
		assert.equal(launch.version, '0.2.0');
		assert.deepEqual(launch.configurations.map((c: { name: string }) => c.name), ['Unreal: Debug Editor', 'Unreal: Debug Standalone Game', 'Unreal: Attach to Process']);
		assert.equal(launch.configurations[0].preLaunchTask, 'Unreal: Build');
		assert.equal(launch.configurations[0].program, '${command:ueToolkit.editorExecutable}');
	});

	step('a plugin can be switched off and on in the .uproject', async () => {
		const enabled = (): boolean | undefined => session.project?.externalPlugins.find((p) => p.name === 'Mover')?.enabled;
		assert.equal(enabled(), true);
		await vscode.commands.executeCommand('ueToolkit.togglePlugin', 'Mover');
		assert.equal(enabled(), false);
		assert.equal(JSON.parse(readFileSync(path.join(projectDir, 'Game.uproject'), 'utf8')).Plugins[0].Enabled, false);
		await vscode.commands.executeCommand('ueToolkit.togglePlugin', 'Mover');
		assert.equal(enabled(), true);
	});

	step('descriptor files are validated against the schema', async () => {
		const uri = vscode.Uri.file(path.join(projectDir, 'Broken.uplugin'));
		const document = await vscode.workspace.openTextDocument(uri);
		assert.equal(document.languageId, 'json', '.uplugin opens as JSON');
		await vscode.window.showTextDocument(document);
		await waitFor(() => vscode.languages.getDiagnostics(uri).length > 0, 'a schema diagnostic for the misspelt module type', 20_000);
		const problem = vscode.languages.getDiagnostics(uri)[0];
		assert.equal(document.getText(problem.range), '"Runtim"');
	});

	step('specifiers are completed inside reflection macros', async () => {
		const uri = vscode.Uri.file(path.join(projectDir, 'Source', 'Game', 'Thing.h'));
		const document = await vscode.workspace.openTextDocument(uri);
		const line = document.lineAt(4);
		assert.equal(line.text, '\tUPROPERTY(');
		const list = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, line.range.end);
		const labels = list.items.map((i) => (typeof i.label === 'string' ? i.label : i.label.label));
		assert.ok(labels.includes('EditAnywhere') && labels.includes('ReplicatedUsing') && labels.includes('meta'), `got: ${labels.slice(0, 8).join(', ')} (language ${document.languageId})`);
		const outside = await vscode.commands.executeCommand<vscode.CompletionList>('vscode.executeCompletionItemProvider', uri, new vscode.Position(2, 0));
		assert.ok(!outside.items.some((i) => i.label === 'EditAnywhere'), 'nothing is offered outside a macro');
	});

	step('the log view follows the project log', async () => {
		await vscode.commands.executeCommand('ueToolkit.showProjectLog');
		await waitFor(() => logView.readyCount > 0, 'the log view to load its script');
		await waitFor(() => logView.linesSent >= 2, 'the existing log lines');
		appendFileSync(path.join(projectDir, 'Saved', 'Logs', 'Game.log'), '[2026.11.27-05.30.13:000][  1]LogGame: third\r\n[2026.11.27-05.30.13:001][  1]LogGame: fourth\r\n');
		await waitFor(() => logView.linesSent >= 4, 'the appended log lines');
		assert.equal(logView.linesSent, 4);
	});

	// -- v3 -------------------------------------------------------------------------------------------------------

	step('a packaging profile from the settings runs BuildCookRun', async () => {
		await vscode.commands.executeCommand('ueToolkit.packageProject', 'CI');
		assert.equal(builds.state.last?.action, 'package');
		assert.equal(builds.state.last?.result, 'success');
		assert.equal(builds.state.last?.label, 'Package CI (Win64 · Shipping)');
		const args = readFileSync(path.join(batchDir, 'last-uat-args.txt'), 'utf8').trim().replace(/"/g, '');
		assert.match(args, /^BuildCookRun -project=.*Game\.uproject -noP4 -utf8output -unattended -installed -nocompile -nocompileuat -platform=Win64 -clientconfig=Shipping -build -cook -stage -package -compressed -nodebuginfo -archive -archivedirectory=.*Saved\\Packages\\CI$/i);
	});

	step('a plugin is packaged into the folder it was given', async () => {
		const output = path.join(projectDir, 'Saved', 'PackagedPlugins', 'Gadget');
		assert.equal(await builds.run({ action: 'packagePlugin', plugin: 'Gadget', output }), 'success');
		const args = readFileSync(path.join(batchDir, 'last-uat-args.txt'), 'utf8').trim().replace(/"/g, '');
		assert.match(args, /^BuildPlugin -Plugin=.*Plugins\\Gadget\\Gadget\.uplugin -Package=.*PackagedPlugins\\Gadget -utf8output -unattended -TargetPlatforms=Win64 -Rocket$/i);
		assert.equal(await builds.run({ action: 'packagePlugin', plugin: 'Nope', output }), undefined, 'an unknown plugin is refused');
		assert.equal(await builds.run({ action: 'package', profile: 'Nope' }), undefined, 'an unknown profile is refused');
	});

	step('engine tasks are refused for an installed engine', async () => {
		assert.equal(await builds.run({ action: 'engineTask', engineTask: 'setup' }), undefined);
		assert.equal(builds.state.running, false);
	});

	step('the automation test controller starts empty and finds nothing to run', async () => {
		assert.equal(tests.controller.items.size, 0, 'no tests are listed until asked');
		assert.equal(tests.find('Mini.Math'), undefined);
	});
	}
	const failures: string[] = [];
	for (const [name, fn] of steps) {
		try {
			await fn();
			console.log(`  ok   ${name}`);
		} catch (error) {
			failures.push(name);
			console.log(`  FAIL ${name}\n${(error as Error).stack ?? error}`);
		}
	}
	if (failures.length > 0) {
		throw new Error(`${failures.length} of ${steps.length} integration checks failed: ${failures.join('; ')}`);
	}
	console.log(`  all ${steps.length} integration checks passed`);
}

type Step = (name: string, fn: () => Promise<void>) => void;

/**
 * Checks against a real engine and a real C++ project (UETK_REAL_ENGINE / UETK_REAL_PROJECT). They start the
 * command-line editor several times and take a few minutes.
 */
function realEngineSteps(step: Step, api: ExtensionApi): void {
	const { session, builds, tests } = api;

	step('real: the project is found and the given engine can be selected', async () => {
		await waitFor(() => session.project !== undefined, 'the project');
		const engine = session.engines.find((e) => e.root.toLowerCase() === engineRoot.toLowerCase());
		assert.ok(engine, `engine ${engineRoot} is discovered (${session.engines.map((e) => e.root).join(', ')})`);
		await session.setActiveEngine(engine.id);
		assert.equal(session.activeEngine?.root.toLowerCase(), engineRoot.toLowerCase());
		assert.ok(session.project?.targets.some((t) => t.type === 'Editor'));
	});

	step('real: automation tests are listed into the Test Explorer', async () => {
		const count = await tests.discover();
		assert.ok(count > 1000, `only ${count} tests were listed`);
		const group = tests.find('Mini.Math');
		assert.ok(group, 'the project test group is in the tree');
		const names: string[] = [];
		group.children.forEach((item) => names.push(item.label));
		assert.deepEqual(names.sort(), ['Addition', 'Broken Test']);
	});

	step('real: running a test group builds the editor target, then reports pass and fail', async () => {
		const outcome = await tests.runByIds(['Mini.Math']);
		assert.equal(builds.state.last?.result, 'success', `the editor target was built first: ${JSON.stringify(builds.state.last)}\n${builds.recentOutput.slice(-25).join('\n')}`);
		assert.equal(outcome.get('Mini.Math.Addition')?.state, 'passed');
		assert.equal(outcome.get('Mini.Math.Broken Test')?.state, 'failed');
		assert.match(outcome.get('Mini.Math.Broken Test')?.message ?? '', /two plus two/);
		assert.equal(outcome.size, 2);
	});

	step('real: a single test whose name contains a space runs alone', async () => {
		const outcome = await tests.runByIds(['Mini.Math.Broken Test']);
		assert.deepEqual([...outcome.keys()], ['Mini.Math.Broken Test']);
		assert.equal(outcome.get('Mini.Math.Broken Test')?.state, 'failed');
	});

	step('real: a commandlet runs in the command-line editor', async () => {
		await vscode.commands.executeCommand('ueToolkit.runCommandlet', 'compileAllBlueprints');
		assert.equal(builds.state.last?.action, 'commandlet');
		assert.equal(builds.state.last?.label, 'Compile All Blueprints');
		assert.equal(builds.state.last?.result, 'success');
	});
}
