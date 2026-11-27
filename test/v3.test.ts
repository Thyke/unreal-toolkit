// Unit tests for packaging, commandlets, engine tasks, automation tests and Live Coding.
import assert from 'node:assert/strict';
import * as path from 'node:path';
import { describe, it } from 'node:test';
import { buildTree, chunkFilters, exactFilter, listArgs, parseFoundCount, parseListLine, parseReport, parseRunLine, prefixFilter, runArgs } from '../src/core/automation';
import { spawnSpec } from '../src/core/commands';
import { COMMANDLETS, ENGINE_TASKS, HEADLESS_ARGS, commandletArgs, splitArgs } from '../src/core/editorCmd';
import { addInstallIniEntry, editorCmdCandidates, installIniPath, parseInstallIni, uatScript } from '../src/core/engines';
import { LIVE_CODING_CONSOLE, TASKLIST_ARGS, chordScript, isImageListed } from '../src/core/liveCoding';
import { parseBuildLine } from '../src/core/output';
import { buildCookRunArgs, buildPluginArgs, defaultProfile, isInsidePlugin, normalizeProfile, resolveArchiveDirectory } from '../src/core/uat';

describe('packaging', () => {
	const context = { uproject: 'D:\\Game\\Game.uproject', projectDir: 'D:\\Game', engineKind: 'installed' as const };

	it('builds BuildCookRun arguments from a profile', () => {
		const profile = { ...defaultProfile('Win64 Shipping', 'Win64'), configuration: 'Shipping', debugInfo: false, prerequisites: true, archiveDirectory: 'D:\\Out' };
		assert.deepEqual(buildCookRunArgs(profile, context), [
			'BuildCookRun',
			'-project=D:\\Game\\Game.uproject',
			'-noP4',
			'-utf8output',
			'-unattended',
			'-installed',
			'-nocompile',
			'-nocompileuat',
			'-platform=Win64',
			'-clientconfig=Shipping',
			'-build',
			'-cook',
			'-stage',
			'-package',
			'-pak',
			'-iostore',
			'-compressed',
			'-prereqs',
			'-nodebuginfo',
			'-archive',
			`-archivedirectory=${path.resolve('D:\\Game', 'D:\\Out')}`,
		]);
	});

	it('honours the switches that change the pipeline', () => {
		const base = defaultProfile('p', 'Linux');
		const args = (overrides: object, kind: 'installed' | 'source' = 'source') => buildCookRunArgs({ ...base, ...overrides }, { ...context, engineKind: kind });
		assert.ok(!args({}).includes('-installed') && !args({}).includes('-nocompileuat'), 'a source engine builds its own tools');
		assert.ok(args({ cook: false }).includes('-skipcook') && !args({ cook: false }).includes('-cook'));
		assert.ok(!args({ build: false }).includes('-build'));
		assert.ok(!args({ pak: false }).includes('-pak') && !args({ pak: false }).includes('-iostore'), 'iostore needs pak');
		assert.ok(args({ target: 'GameClient' }).includes('-target=GameClient'));
		assert.ok(args({ maps: ['Arena', 'Lobby'] }).includes('-map=Arena+Lobby'));
		const server = args({ server: true });
		assert.ok(server.includes('-server') && server.includes('-serverplatform=Linux') && server.includes('-serverconfig=Development'));
		assert.equal(args({ extraArgs: ['-distribution'] }).at(-1), '-distribution');
	});

	it('resolves the archive folder', () => {
		const sep = path.sep;
		assert.equal(resolveArchiveDirectory({ name: 'Win64: Final?', archiveDirectory: '${projectDir}/Saved/Packages/${profile}' }, path.resolve('/game')), path.resolve('/game', `Saved${sep}Packages${sep}Win64_ Final_`));
		assert.equal(resolveArchiveDirectory({ name: 'a', archiveDirectory: 'Build/Out' }, path.resolve('/game')), path.resolve('/game', 'Build', 'Out'));
		assert.equal(resolveArchiveDirectory({ name: 'a', archiveDirectory: '' }, path.resolve('/game')), path.resolve('/game', 'Saved', 'Packages', 'a'));
	});

	it('fills in hand-written profiles and drops unusable ones', () => {
		assert.equal(normalizeProfile({ platform: 'Win64' }, 'Win64'), undefined, 'no name');
		assert.equal(normalizeProfile('nope', 'Win64'), undefined);
		const p = normalizeProfile({ name: ' Demo ', configuration: 'Shipping', pak: false, maps: ['A', 3], extraArgs: 'x' }, 'Mac');
		assert.deepEqual(p, { ...defaultProfile('Demo', 'Mac'), configuration: 'Shipping', pak: false, maps: ['A'], extraArgs: [] });
	});

	it('builds BuildPlugin arguments and guards the output folder', () => {
		assert.deepEqual(buildPluginArgs('D:\\Game\\Plugins\\Tools\\Tools.uplugin', 'D:\\Out\\Tools', { targetPlatforms: ['Win64', 'Linux'], engineKind: 'installed' }), [
			'BuildPlugin',
			'-Plugin=D:\\Game\\Plugins\\Tools\\Tools.uplugin',
			'-Package=D:\\Out\\Tools',
			'-utf8output',
			'-unattended',
			'-TargetPlatforms=Win64+Linux',
			'-Rocket',
		]);
		const source = buildPluginArgs('p', 'o', { targetPlatforms: [], engineKind: 'source', unversioned: true });
		assert.deepEqual(source, ['BuildPlugin', '-Plugin=p', '-Package=o', '-utf8output', '-unattended', '-Unversioned']);
		const plugin = path.resolve('/game/Plugins/Tools');
		assert.equal(isInsidePlugin(plugin, plugin), true);
		assert.equal(isInsidePlugin(plugin, path.join(plugin, 'Packaged')), true);
		assert.equal(isInsidePlugin(plugin, path.resolve('/game/Saved/PackagedPlugins/Tools')), false);
	});

	it('reads cook progress and editor log errors from the output', () => {
		assert.deepEqual(parseBuildLine('LogCook: Display: Cooked packages 120 Packages Remain 459 Total 579'), { kind: 'progress', current: 120, total: 579, text: 'Cooking — 459 packages remain' });
		assert.deepEqual(parseBuildLine('[2026.11.27-05.30.12:345][  0]LogBlueprint: Error: [AssetLog] BP_Hero: missing pin'), { kind: 'diagnostic', severity: 'error', message: 'LogBlueprint: [AssetLog] BP_Hero: missing pin' });
		assert.deepEqual(parseBuildLine('LogLinker: Warning: Cannot find /Game/Old'), { kind: 'diagnostic', severity: 'warning', message: 'LogLinker: Cannot find /Game/Old' });
		assert.equal(parseBuildLine('LogInit: Display: Success - 0 error(s), 0 warning(s)'), undefined);
		assert.equal(parseBuildLine('LogCook: Display: Cooking /Game/Maps/Arena'), undefined);
	});
});

describe('command-line editor', () => {
	it('prefers the -Cmd executable and falls back to the editor', () => {
		const ue5 = { root: 'C:\\UE', version: { major: 5, minor: 8, patch: 0 } };
		assert.deepEqual(editorCmdCandidates(ue5, 'Development', 'win32').map((p) => path.win32.basename(p)), ['UnrealEditor-Cmd.exe', 'UnrealEditor.exe']);
		assert.deepEqual(editorCmdCandidates(ue5, 'DebugGame', 'win32').map((p) => path.win32.basename(p)), [
			'UnrealEditor-Win64-DebugGame-Cmd.exe',
			'UnrealEditor-Cmd.exe',
			'UnrealEditor-Win64-DebugGame.exe',
			'UnrealEditor.exe',
		]);
		assert.match(editorCmdCandidates(ue5, 'Development', 'linux')[0].replace(/\\/g, '/'), /Binaries\/Linux\/UnrealEditor-Cmd$/);
		assert.match(uatScript(ue5, 'win32'), /RunUAT\.bat$/);
		assert.match(uatScript(ue5, 'darwin'), /RunUAT\.sh$/);
	});

	it('starts executables directly and batch files through cmd.exe', () => {
		const exe = spawnSpec('C:\\UE\\UnrealEditor-Cmd.exe', ['D:\\My Game\\G.uproject', '-ExecCmds=Automation RunTests ^A B$;Quit'], 'win32', 'cmd.exe');
		assert.deepEqual(exe, { command: 'C:\\UE\\UnrealEditor-Cmd.exe', args: ['D:\\My Game\\G.uproject', '-ExecCmds=Automation RunTests ^A B$;Quit'], verbatim: false });
		assert.equal(spawnSpec('C:\\UE\\RunUAT.bat', ['BuildPlugin'], 'win32', 'cmd.exe').command, 'cmd.exe');
		assert.equal(spawnSpec('C:\\UE\\Setup.CMD', [], 'win32', 'cmd.exe').verbatim, true);
	});

	it('describes the built-in commandlets', () => {
		assert.deepEqual(COMMANDLETS.map((c) => [c.id, c.modifiesAssets]), [
			['compileAllBlueprints', false],
			['fixupRedirectors', true],
			['resavePackages', true],
			['fillDerivedDataCache', false],
		]);
		assert.deepEqual(commandletArgs('p.uproject', ['-run=CompileAllBlueprints']), ['p.uproject', '-run=CompileAllBlueprints', ...HEADLESS_ARGS]);
		assert.ok(HEADLESS_ARGS.includes('-unattended') && HEADLESS_ARGS.includes('-stdout'));
	});

	it('splits hand-typed arguments', () => {
		assert.deepEqual(splitArgs('-run=ResavePackages  -MapsOnly'), ['-run=ResavePackages', '-MapsOnly']);
		assert.deepEqual(splitArgs('-run=X -Path="D:\\My Game\\Content" "loose value"'), ['-run=X', '-Path=D:\\My Game\\Content', 'loose value']);
		assert.deepEqual(splitArgs('   '), []);
	});

	it('lists source-engine tasks with per-platform scripts', () => {
		const task = (id: string) => ENGINE_TASKS.find((t) => t.id === id)!;
		assert.equal(task('setup').script('win32'), 'Setup.bat');
		assert.equal(task('setup').script('darwin'), 'Setup.command');
		assert.equal(task('generateProjectFiles').script('linux'), 'GenerateProjectFiles.sh');
		assert.deepEqual(task('buildUnrealEditor').args('win32'), ['UnrealEditor', 'Win64', 'Development', '-WaitMutex']);
		assert.deepEqual(task('buildShaderCompileWorker').args('linux'), ['ShaderCompileWorker', 'Linux', 'Development', '-WaitMutex']);
		assert.match(task('buildUnrealEditor').script('darwin').replace(/\\/g, '/'), /BatchFiles\/Mac\/Build\.sh$/);
		assert.equal(new Set(ENGINE_TASKS.map((t) => t.id)).size, ENGINE_TASKS.length);
	});
});

describe('engine registration on macOS and Linux', () => {
	it('adds an entry to Install.ini', () => {
		assert.equal(addInstallIniEntry('', '{A}', '/ue/a'), '[Installations]\n{A}=/ue/a\n');
		const two = addInstallIniEntry('[Installations]\n{A}=/ue/a\n', '{B}', '/ue/b');
		assert.deepEqual(parseInstallIni(two), [
			{ name: '{A}', value: '/ue/a' },
			{ name: '{B}', value: '/ue/b' },
		]);
		const mixed = addInstallIniEntry('[Other]\nX=1\n\n[Installations]\n{A}=/ue/a\n\n[Later]\nY=2\n', '{B}', '/ue/b');
		assert.deepEqual(parseInstallIni(mixed).map((r) => r.name), ['{A}', '{B}']);
		assert.match(mixed, /\{B\}=\/ue\/b\n\n\[Later\]/, 'stays inside its section');
		assert.deepEqual(parseInstallIni(addInstallIniEntry('[Other]\nX=1', '{A}', '/ue/a')), [{ name: '{A}', value: '/ue/a' }]);
	});

	it('knows where the file lives', () => {
		assert.equal(installIniPath('linux', '/home/me').replace(/\\/g, '/'), '/home/me/.config/Epic/UnrealEngine/Install.ini');
		assert.equal(installIniPath('darwin', '/Users/me').replace(/\\/g, '/'), '/Users/me/Library/Application Support/Epic/UnrealEngine/Install.ini');
	});
});

describe('automation tests', () => {
	it('builds the list and run command lines', () => {
		assert.deepEqual(listArgs('p.uproject', ['-nullrhi']), ['p.uproject', '-ExecCmds=Automation List;Quit', ...HEADLESS_ARGS, '-nullrhi']);
		const args = runArgs('p.uproject', [exactFilter('Mini.Math.Broken Test'), prefixFilter('Project.Inventory')], 'C:\\r', ['-nullrhi']);
		assert.equal(args[1], '-ExecCmds=Automation RunTests ^Mini.Math.Broken Test$+StartsWith:Project.Inventory;Quit');
		assert.equal(args[2], '-ReportExportPath=C:\\r');
		assert.ok(args.includes('-testexit=Automation Test Queue Empty'));
	});

	it('reads the lines the editor prints', () => {
		// Lines copied from a real UE 5.8 run.
		assert.equal(parseListLine("[2026.11.27-06.47.17:302][579]LogAutomationCommandLine: Display: \t'Animation.ControlRig.LayerInstance.IgnoresUnrelatedReinstancing'"), 'Animation.ControlRig.LayerInstance.IgnoresUnrelatedReinstancing');
		assert.equal(parseListLine("LogAutomationCommandLine: Display: \t'Mini.Math.Broken Test'"), 'Mini.Math.Broken Test');
		assert.equal(parseListLine('[2026.11.27-06.47.17:302][579]LogAutomationCommandLine: Display: Found 6532 Automation Tests'), undefined);
		assert.equal(parseFoundCount('[2026.11.27-06.47.17:302][579]LogAutomationCommandLine: Display: Found 6532 Automation Tests'), 6532);
		assert.deepEqual(parseRunLine('[2026.11.27-06.47.33:729][600]LogAutomationController: Display: Test Completed. Result={Success} Name={Addition} Path={Mini.Math.Addition}'), {
			kind: 'completed',
			path: 'Mini.Math.Addition',
			state: 'passed',
		});
		assert.deepEqual(parseRunLine('LogAutomationController: Error: Test Completed. Result={Fail} Name={Broken Test} Path={Mini.Math.Broken Test}'), { kind: 'completed', path: 'Mini.Math.Broken Test', state: 'failed' });
		assert.deepEqual(parseRunLine('LogAutomationController: Display: Test Started. Name={Addition} Path={Mini.Math.Addition}'), { kind: 'started', path: 'Mini.Math.Addition' });
		assert.equal(parseRunLine('LogAutomationController: Display: Nothing to see'), undefined);
	});

	it('reads the report', () => {
		const report = JSON.stringify({
			succeeded: 1,
			failed: 1,
			tests: [
				{ testDisplayName: 'Addition', fullTestPath: 'Mini.Math.Addition', state: 'Success', duration: 0.0012, entries: [] },
				{
					testDisplayName: 'Broken Test',
					fullTestPath: 'Mini.Math.Broken Test',
					state: 'Fail',
					duration: 0.057,
					entries: [
						{ event: { type: 'Error', message: "Expected 'two plus two' to be 5, but it was 4." }, filename: 'D:\\G\\MiniTests.cpp', lineNumber: 14 },
						{ event: { type: 'Warning', message: 'a warning' }, filename: '', lineNumber: -1 },
						{ event: { type: 'Info' } },
					],
				},
				{ testDisplayName: 'Later', fullTestPath: 'Mini.Later', state: 'NotRun' },
				{ state: 'Success' },
			],
		});
		const results = parseReport('\uFEFF' + report);
		assert.deepEqual(results.map((r) => [r.path, r.state, r.durationMs]), [
			['Mini.Math.Addition', 'passed', 1],
			['Mini.Math.Broken Test', 'failed', 57],
			['Mini.Later', 'skipped', 0],
		]);
		assert.deepEqual(results[1].messages, [
			{ type: 'error', message: "Expected 'two plus two' to be 5, but it was 4.", file: 'D:\\G\\MiniTests.cpp', line: 14 },
			{ type: 'warning', message: 'a warning', file: undefined, line: undefined },
		]);
		assert.deepEqual(parseReport('{}'), []);
	});

	it('groups test names into a tree', () => {
		const tree = buildTree(['Project.Inventory.Add', 'Project.Inventory.Remove', 'System.Core', 'System.Core.Math', 'Project.Inventory.Add']);
		assert.deepEqual(tree.map((n) => n.label), ['Project', 'System']);
		const inventory = tree[0].children[0];
		assert.deepEqual([inventory.path, inventory.isTest, inventory.children.map((c) => c.label)], ['Project.Inventory', false, ['Add', 'Remove']]);
		assert.equal(inventory.children[0].path, 'Project.Inventory.Add');
		const core = tree[1].children[0];
		assert.deepEqual([core.path, core.isTest, core.children.map((c) => c.path)], ['System.Core', true, ['System.Core.Math']], 'a test can also be a group');
	});

	it('splits a very large selection into several runs', () => {
		const filters = Array.from({ length: 10 }, (_v, i) => `^Group.Test${i}$`);
		const chunks = chunkFilters(filters, 40);
		assert.ok(chunks.length > 1);
		assert.deepEqual(chunks.flat(), filters);
		assert.ok(chunks.every((c) => c.join('+').length <= 40));
		assert.deepEqual(chunkFilters(filters), [filters]);
		assert.deepEqual(chunkFilters(['x'.repeat(100)], 10), [['x'.repeat(100)]], 'an oversized filter still runs, alone');
		assert.deepEqual(chunkFilters([]), []);
	});
});

describe('live coding', () => {
	it('recognises the console in tasklist output whatever the system language', () => {
		assert.equal(isImageListed('"LiveCodingConsole.exe","18244","Console","1","41,220 K"\r\n', LIVE_CODING_CONSOLE), true);
		assert.equal(isImageListed('INFO: No tasks are running which match the specified criteria.\r\n', LIVE_CODING_CONSOLE), false);
		assert.equal(isImageListed('BİLGİ: Belirtilen ölçütlere uyan çalışan görev yok.\r\n', LIVE_CODING_CONSOLE), false);
		assert.equal(isImageListed('', LIVE_CODING_CONSOLE), false);
		assert.ok(TASKLIST_ARGS.includes('CSV') && TASKLIST_ARGS.includes('/NH'));
	});

	it('presses Ctrl+Alt+F11 and always releases it', () => {
		const script = chordScript(200);
		const calls = [...script.matchAll(/keybd_event\((\d+), 0, (\d), /g)].map((m) => `${m[1]}:${m[2]}`);
		// 17 = Ctrl, 18 = Alt, 122 = F11; flag 0 = down, 2 = up
		assert.deepEqual(calls, ['17:0', '18:0', '122:0', '122:2', '18:2', '17:2']);
		assert.match(script, /Start-Sleep -Milliseconds 200/);
		assert.ok(script.indexOf('finally') < script.indexOf('122, 0, 2'), 'the release is in a finally block');
	});
});
